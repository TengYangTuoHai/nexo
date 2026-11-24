//! Resolve and verify a daemon release locally, without sending credentials to the
//! remote machine.
//!
//! A build that carries the daemon for the remote platform uses that binary. This is
//! the common case for a machine of the same OS and CPU as the app. A different
//! platform uses a matching archive staged locally or fetches the private GitHub
//! release with `gh`.

use crate::bootstrap;
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const REPOSITORY: &str = "TengYangTuoHai/nexo-nsh";
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(240);
const MAX_ARCHIVE: u64 = 64 * 1024 * 1024;
const MAX_BINARY: u64 = 128 * 1024 * 1024;

#[derive(Debug)]
pub struct DownloadedDaemon {
    _directory: tempfile::TempDir,
    pub binary: PathBuf,
    pub sha256: String,
}

/// Accept only an exact release version and the platforms we actually publish.
pub fn validate_version(version: &str) -> Result<(), String> {
    let parsed = semver::Version::parse(version)
        .map_err(|_| "RELEASE_VERSION: the bundled daemon version is invalid".to_owned())?;
    if parsed.to_string() != version {
        return Err(
            "RELEASE_VERSION: the bundled daemon version is not an exact version".to_owned(),
        );
    }
    Ok(())
}

pub fn asset_name(version: &str, os: &str, arch: &str) -> Result<String, String> {
    validate_version(version)?;
    let platform = match os {
        "Darwin" => "macos",
        "Linux" => "linux",
        _ => return Err(format!("UNSUPPORTED_PLATFORM: no daemon release for {os}")),
    };
    let arch = match arch {
        "arm64" | "aarch64" => "arm64",
        "x86_64" | "amd64" => "x86_64",
        _ => return Err(format!("UNSUPPORTED_ARCH: no daemon release for {arch}")),
    };
    Ok(format!("nexo-daemon-{platform}-{arch}.tar.gz"))
}

pub fn resolve(
    version: &str,
    os: &str,
    arch: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<DownloadedDaemon, String> {
    let asset = asset_name(version, os, arch)?;
    if cancelled() {
        return Err("CANCELLED: the environment was disconnected".to_owned());
    }
    if let Some(daemon) = bundled_daemon(version, &asset)? {
        return Ok(daemon);
    }
    let releases = bootstrap::state_dir()?.join("runtime/releases");
    if let Some(daemon) = local_release(&releases, version, &asset)? {
        return Ok(daemon);
    }
    download_release(version, &asset, cancelled)
}

fn local_release(releases: &Path, version: &str, asset: &str) -> Result<Option<DownloadedDaemon>, String> {
    let directory = releases.join(format!("daemon-v{version}"));
    match directory.join(asset).try_exists() {
        Ok(false) => return Ok(None),
        Ok(true) => {}
        Err(error) => return Err(format!("RELEASE_INVALID: {error}")),
    }
    let staging = tempfile::Builder::new().prefix("nexo-daemon-local-").tempdir()
        .map_err(|error| format!("RELEASE_INVALID: {error}"))?;
    let binary = staging.path().join("daemon");
    let sha256 = verify_and_extract(&directory, asset, &binary)?;
    Ok(Some(DownloadedDaemon { _directory: staging, binary, sha256 }))
}

/// The daemon this build carries, when it was built for the remote platform.
fn bundled_daemon(version: &str, target_asset: &str) -> Result<Option<DownloadedDaemon>, String> {
    if !platform_matches(
        version,
        target_asset,
        std::env::consts::OS,
        std::env::consts::ARCH,
    ) {
        return Ok(None);
    }
    let Some(source) = bootstrap::helper_path() else {
        return Ok(None);
    };
    package_bundled(&source).map(Some)
}

fn platform_matches(version: &str, target_asset: &str, os: &str, arch: &str) -> bool {
    let os = match os {
        "macos" => "Darwin",
        "linux" => "Linux",
        _ => return false,
    };
    let arch = match arch {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        _ => return false,
    };
    asset_name(version, os, arch).is_ok_and(|asset| asset == target_asset)
}

fn package_bundled(source: &Path) -> Result<DownloadedDaemon, String> {
    let dir = tempfile::Builder::new()
        .prefix("nexo-daemon-bundled-")
        .tempdir()
        .map_err(|error| {
            format!("RELEASE_BUNDLED: could not create a temporary directory: {error}")
        })?;
    let metadata = fs::metadata(source).map_err(|error| format!("RELEASE_BUNDLED: {error}"))?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_BINARY {
        return Err("RELEASE_BUNDLED: the bundled daemon has an invalid size".to_owned());
    }
    let binary = dir.path().join("daemon");
    let mut input = File::open(source).map_err(|error| format!("RELEASE_BUNDLED: {error}"))?;
    let mut output = File::create(&binary).map_err(|error| format!("RELEASE_BUNDLED: {error}"))?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let read = input
            .read(&mut buffer)
            .map_err(|error| format!("RELEASE_BUNDLED: {error}"))?;
        if read == 0 {
            break;
        }
        total += read as u64;
        if total > MAX_BINARY {
            return Err("RELEASE_BUNDLED: the bundled daemon is too large".to_owned());
        }
        output
            .write_all(&buffer[..read])
            .map_err(|error| format!("RELEASE_BUNDLED: {error}"))?;
        digest.update(&buffer[..read]);
    }
    output
        .flush()
        .map_err(|error| format!("RELEASE_BUNDLED: {error}"))?;
    Ok(DownloadedDaemon {
        _directory: dir,
        binary,
        sha256: format!("{:x}", digest.finalize()),
    })
}

fn download_release(
    version: &str,
    asset: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<DownloadedDaemon, String> {
    let dir = tempfile::Builder::new()
        .prefix("nexo-daemon-release-")
        .tempdir()
        .map_err(|error| {
            format!("RELEASE_DOWNLOAD: could not create a temporary directory: {error}")
        })?;
    let mut stderr = tempfile::tempfile().map_err(|error| format!("RELEASE_DOWNLOAD: {error}"))?;
    let stderr_child = stderr
        .try_clone()
        .map_err(|error| format!("RELEASE_DOWNLOAD: {error}"))?;
    let mut command = Command::new("gh");
    command
        .args([
            "release",
            "download",
            &format!("daemon-v{version}"),
            "--repo",
            REPOSITORY,
            "--pattern",
            asset,
            "--pattern",
            &format!("{asset}.sha256"),
            "--dir",
        ])
        .arg(dir.path())
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::from(stderr_child));
    // Finder-launched apps often lack the usual Homebrew and user bin paths.
    let mut search: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    if let Some(home) = std::env::var_os("HOME") {
        search.push(PathBuf::from(home).join(".local/bin"));
    }
    search.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    if let Ok(path) = std::env::join_paths(search) {
        command.env("PATH", path);
    }
    if cancelled() {
        return Err("CANCELLED: the environment was disconnected".to_owned());
    }
    let mut child = command.spawn().map_err(|error| format!(
        "RELEASE_DOWNLOAD: could not start GitHub CLI ({error}); install gh and run gh auth login"))?;
    let deadline = Instant::now() + DOWNLOAD_TIMEOUT;
    let status = loop {
        if cancelled() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("CANCELLED: the environment was disconnected".to_owned());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("RELEASE_DOWNLOAD: GitHub download timed out".to_owned());
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("RELEASE_DOWNLOAD: could not wait for gh: {error}"));
            }
        }
    };
    if !status.success() {
        // gh's diagnostics contain no token; bound them before showing them in the UI.
        let mut message = String::new();
        let _ = stderr.rewind();
        let _ = stderr.take(8192).read_to_string(&mut message);
        return Err(format!(
            "RELEASE_DOWNLOAD: could not download daemon-v{version}; check gh authentication and release access: {}",
            message.trim()
        ));
    }
    let binary = dir.path().join("daemon");
    let sha256 = verify_and_extract(dir.path(), asset, &binary)?;
    Ok(DownloadedDaemon {
        _directory: dir,
        binary,
        sha256,
    })
}

fn verify_and_extract(directory: &Path, name: &str, destination: &Path) -> Result<String, String> {
    let failure = |detail: String| format!("RELEASE_INVALID: {detail}");
    let archive_path = directory.join(name);
    let metadata = fs::metadata(&archive_path).map_err(|error| failure(error.to_string()))?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_ARCHIVE {
        return Err(failure("release archive has an invalid size".to_owned()));
    }
    let checksum_path = directory.join(format!("{name}.sha256"));
    if fs::metadata(&checksum_path)
        .map_err(|error| failure(error.to_string()))?
        .len()
        > 4096
    {
        return Err(failure("checksum file is too large".to_owned()));
    }
    let checksum = fs::read_to_string(checksum_path).map_err(|error| failure(error.to_string()))?;
    let mut fields = checksum.split_whitespace();
    let expected = fields.next().unwrap_or("");
    let listed = fields.next().unwrap_or("").trim_start_matches('*');
    if expected.len() != 64
        || !expected.bytes().all(|c| c.is_ascii_hexdigit())
        || listed != name
        || fields.next().is_some()
    {
        return Err(failure(
            "checksum file does not describe the expected archive".to_owned(),
        ));
    }
    let mut archive = File::open(&archive_path).map_err(|error| failure(error.to_string()))?;
    let mut hash = Sha256::new();
    io::copy(&mut archive, &mut hash).map_err(|error| failure(error.to_string()))?;
    if format!("{:x}", hash.finalize()) != expected.to_ascii_lowercase() {
        return Err(failure("archive checksum does not match".to_owned()));
    }
    archive.rewind().map_err(|error| failure(error.to_string()))?;
    let mut tar = tar::Archive::new(GzDecoder::new(archive));
    let mut binary_digest = None;
    let entries = tar.entries().map_err(|error| failure(error.to_string()))?;
    for entry in entries {
        let mut entry = entry.map_err(|error| failure(error.to_string()))?;
        let path = entry.path().map_err(|error| failure(error.to_string()))?;
        if path.as_ref() != Path::new("nexo-daemon")
            || !entry.header().entry_type().is_file()
            || binary_digest.is_some()
        {
            return Err(failure(
                "archive must contain only the nexo-daemon executable".to_owned(),
            ));
        }
        let size = entry.size();
        if size == 0 || size > MAX_BINARY {
            return Err(failure("daemon executable has an invalid size".to_owned()));
        }
        let mut output = File::create(destination).map_err(|error| failure(error.to_string()))?;
        let mut digest = Sha256::new();
        let mut buffer = [0u8; 64 * 1024];
        let mut total = 0u64;
        loop {
            let n = entry
                .read(&mut buffer)
                .map_err(|error| failure(error.to_string()))?;
            if n == 0 {
                break;
            }
            total += n as u64;
            if total > MAX_BINARY {
                return Err(failure("daemon executable is too large".to_owned()));
            }
            output
                .write_all(&buffer[..n])
                .map_err(|error| failure(error.to_string()))?;
            digest.update(&buffer[..n]);
        }
        if total != size {
            return Err(failure("daemon executable is truncated".to_owned()));
        }
        output.flush().map_err(|error| failure(error.to_string()))?;
        // The digest accompanies the bytes over SSH and is checked again there.
        binary_digest = Some(format!("{:x}", digest.finalize()));
    }
    binary_digest.ok_or_else(|| failure("archive has no daemon executable".to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};

    fn archive(directory: &Path, name: &str, entries: &[(&str, &[u8])]) {
        let output = File::create(directory.join(name)).unwrap();
        let gzip = GzEncoder::new(output, Compression::fast());
        let mut tar = tar::Builder::new(gzip);
        for (path, content) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_size(content.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            tar.append_data(&mut header, path, *content).unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap();
        let data = fs::read(directory.join(name)).unwrap();
        let digest = format!("{:x}", Sha256::digest(&data));
        fs::write(
            directory.join(format!("{name}.sha256")),
            format!("{digest}  {name}\n"),
        )
        .unwrap();
    }

    #[test]
    fn release_asset_requires_a_supported_platform_and_exact_version() {
        assert_eq!(
            asset_name("0.1.0", "Darwin", "aarch64").unwrap(),
            "nexo-daemon-macos-arm64.tar.gz"
        );
        assert_eq!(
            asset_name("0.1.0", "Linux", "amd64").unwrap(),
            "nexo-daemon-linux-x86_64.tar.gz"
        );
        assert!(asset_name("../0.1.0", "Linux", "amd64").is_err());
        assert!(asset_name("latest", "Linux", "amd64").is_err());
        assert!(asset_name("0.1.0", "Windows", "amd64").is_err());
        assert!(asset_name("0.1.0", "Linux", "riscv64").is_err());
    }

    #[test]
    fn verified_archive_extracts_only_the_expected_daemon() {
        let directory = tempfile::tempdir().unwrap();
        let name = "nexo-daemon-linux-arm64.tar.gz";
        archive(directory.path(), name, &[("nexo-daemon", b"daemon bytes")]);
        let binary = directory.path().join("binary");
        let hash = verify_and_extract(directory.path(), name, &binary).unwrap();
        assert_eq!(fs::read(binary).unwrap(), b"daemon bytes");
        assert_eq!(hash, format!("{:x}", Sha256::digest(b"daemon bytes")));
    }

    #[test]
    fn offline_install_uses_the_exact_release_and_requires_its_checksum() {
        let releases = tempfile::tempdir().unwrap();
        let directory = releases.path().join("daemon-v0.1.2");
        fs::create_dir(&directory).unwrap();
        let name = "nexo-daemon-linux-x86_64.tar.gz";
        archive(&directory, name, &[("nexo-daemon", b"linux helper")]);
        assert!(local_release(releases.path(), "0.1.1", name).unwrap().is_none());
        let daemon = local_release(releases.path(), "0.1.2", name).unwrap().unwrap();
        assert_eq!(fs::read(daemon.binary).unwrap(), b"linux helper");
        fs::remove_file(directory.join(format!("{name}.sha256"))).unwrap();
        assert!(local_release(releases.path(), "0.1.2", name).is_err());
    }

    #[test]
    fn a_bundled_daemon_is_copied_and_hashed() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("nexo-daemon");
        fs::write(&source, b"bundled daemon bytes").unwrap();

        let daemon = package_bundled(&source).unwrap();
        assert_eq!(fs::read(&daemon.binary).unwrap(), b"bundled daemon bytes");
        assert_eq!(
            daemon.sha256,
            format!("{:x}", Sha256::digest(b"bundled daemon bytes"))
        );
    }

    #[test]
    fn an_empty_bundled_daemon_is_refused() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("nexo-daemon");
        fs::write(&source, []).unwrap();
        assert!(
            package_bundled(&source)
                .unwrap_err()
                .contains("invalid size")
        );
    }

    #[test]
    fn only_the_platform_this_build_targets_uses_the_bundled_daemon() {
        assert!(platform_matches(
            "0.1.1",
            "nexo-daemon-linux-x86_64.tar.gz",
            "linux",
            "x86_64"
        ));
        assert!(platform_matches(
            "0.1.1",
            "nexo-daemon-macos-arm64.tar.gz",
            "macos",
            "aarch64"
        ));
        assert!(!platform_matches(
            "0.1.1",
            "nexo-daemon-linux-x86_64.tar.gz",
            "macos",
            "aarch64"
        ));
        assert!(!platform_matches(
            "0.1.1",
            "nexo-daemon-linux-x86_64.tar.gz",
            "windows",
            "x86_64"
        ));
    }

    #[test]
    fn tampering_and_extra_archive_entries_are_refused() {
        let directory = tempfile::tempdir().unwrap();
        let name = "nexo-daemon-linux-arm64.tar.gz";
        archive(directory.path(), name, &[("nexo-daemon", b"daemon")]);
        fs::write(
            directory.path().join(format!("{name}.sha256")),
            format!("{}  {name}\n", "0".repeat(64)),
        )
        .unwrap();
        assert!(
            verify_and_extract(directory.path(), name, &directory.path().join("binary"))
                .unwrap_err()
                .contains("checksum")
        );
        archive(
            directory.path(),
            name,
            &[("nexo-daemon", b"daemon"), ("extra", b"unexpected")],
        );
        assert!(
            verify_and_extract(directory.path(), name, &directory.path().join("binary"))
                .unwrap_err()
                .contains("only")
        );
    }
}
