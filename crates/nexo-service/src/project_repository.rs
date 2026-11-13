//! Resolve a checkout's repository identity on the machine that owns it.
//! The result is derived from Git, never from a folder or project label.
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const OUTPUT_LIMIT: u64 = 256 * 1024;
const TIMEOUT: Duration = Duration::from_secs(3);

/// Read fetch remotes without accessing the network. Origin is the grouping key
/// when present, matching T3's handling of forks; upstream and other remotes are
/// fallbacks. Local paths never identify a repository across machines.
pub(crate) fn repository_key(path: &str) -> Option<String> {
    let mut child = Command::new("git")
        .args(["-C", path, "remote", "-v"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stdout.take(OUTPUT_LIMIT + 1).read_to_end(&mut bytes);
        bytes
    });
    let started = Instant::now();
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if started.elapsed() < TIMEOUT => {
                std::thread::sleep(Duration::from_millis(10))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let bytes = reader.join().ok()?;
    if !success || bytes.len() as u64 > OUTPUT_LIMIT {
        return None;
    }
    let output = String::from_utf8(bytes).ok()?;
    key_from_remote_list(&output)
}

fn key_from_remote_list(output: &str) -> Option<String> {
    let mut remotes = std::collections::BTreeMap::new();
    for line in output.lines() {
        let mut fields = line.split_whitespace();
        let (Some(name), Some(url), Some("(fetch)")) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        if let Some(key) = normalize_remote(url) {
            remotes.insert(name, key);
        }
    }
    remotes
        .get("origin")
        .or_else(|| remotes.get("upstream"))
        .or_else(|| remotes.values().next())
        .cloned()
}

fn normalize_remote(remote: &str) -> Option<String> {
    let (host, path) = if remote.contains("://") {
        let parsed = url::Url::parse(remote).ok()?;
        if !matches!(parsed.scheme(), "http" | "https" | "ssh" | "git") {
            return None;
        }
        (
            parsed.host_str()?.to_owned(),
            parsed.path().trim_start_matches('/').to_owned(),
        )
    } else {
        let (authority, path) = remote.split_once(':')?;
        let host = authority.rsplit('@').next()?;
        if host.len() <= 1
            || host.contains('/')
            || host.contains('\\')
            || host.chars().any(char::is_whitespace)
        {
            return None;
        }
        (host.to_owned(), path.trim_start_matches('/').to_owned())
    };
    let path = path.trim_end_matches('/');
    let path = if path.to_ascii_lowercase().ends_with(".git") {
        &path[..path.len() - 4]
    } else {
        path
    };
    if host.is_empty() || path.split('/').filter(|part| !part.is_empty()).count() < 2 {
        return None;
    }
    let key = format!("{}/{}", host, path).to_lowercase();
    let parts: Vec<&str> = key.split('/').collect();
    match parts.as_slice() {
        ["ssh.dev.azure.com", "v3", org, project, repo] => Some(format!("dev.azure.com/{org}/{project}/_git/{repo}")),
        ["vs-ssh.visualstudio.com", "v3", org, project, repo] => Some(format!("{org}.visualstudio.com/{project}/_git/{repo}")),
        _ => Some(key),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonicalizes_network_remotes_and_refuses_local_paths() {
        for remote in [
            "git@github.com:Owner/Repo.git",
            "ssh://git@github.com:22/Owner/Repo.git",
            "https://name@github.com/Owner/Repo.git/",
        ] {
            assert_eq!(
                normalize_remote(remote).as_deref(),
                Some("github.com/owner/repo")
            );
        }
        assert_eq!(normalize_remote("git@ssh.dev.azure.com:v3/org/proj/repo").as_deref(), Some("dev.azure.com/org/proj/_git/repo"));
        for remote in [
            "/tmp/owner/repo",
            "file:///tmp/owner/repo",
            "C:\\owner\\repo",
            "../owner/repo",
        ] {
            assert_eq!(normalize_remote(remote), None);
        }
    }

    #[test]
    fn resolves_real_checkout_and_subdirectory_without_network() {
        let root =
            std::env::temp_dir().join(format!("nexo-repository-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("nested")).unwrap();
        assert!(Command::new("git")
            .args(["-C", root.to_str().unwrap(), "init", "-q"])
            .status()
            .unwrap()
            .success());
        assert!(Command::new("git")
            .args([
                "-C",
                root.to_str().unwrap(),
                "remote",
                "add",
                "origin",
                "https://github.com/team/example.git"
            ])
            .status()
            .unwrap()
            .success());
        assert_eq!(
            repository_key(root.join("nested").to_str().unwrap()).as_deref(),
            Some("github.com/team/example")
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn picks_origin_and_falls_back_to_upstream() {
        let both =
            "upstream github.com:team/repo.git (fetch)\norigin github.com:me/fork.git (fetch)\n";
        assert_eq!(
            key_from_remote_list(both).as_deref(),
            Some("github.com/me/fork")
        );
        assert_eq!(
            key_from_remote_list(
                "origin /tmp/x (fetch)\nupstream git@github.com:team/repo (fetch)\n"
            )
            .as_deref(),
            Some("github.com/team/repo")
        );
    }
}
