use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[cfg(unix)]
use std::ffi::OsString;
#[cfg(unix)]
use std::os::unix::ffi::OsStringExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

const MAX_READERS: usize = 4;
const MAX_FILES: usize = 1_000;
const MAX_LIST_BYTES: usize = 256 * 1024;
const MAX_PATCH_BYTES: usize = 128 * 1024;
const MAX_UNTRACKED_BYTES: u64 = 8 * 1024 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKind {
    Staged,
    Unstaged,
    Untracked,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    path: String,
    kind: ChangeKind,
    added: Option<u64>,
    removed: Option<u64>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    is_git_repo: bool,
    files: Vec<Change>,
    truncated: bool,
}

#[derive(Serialize)]
pub struct Patch {
    text: String,
    truncated: bool,
}

#[derive(Debug)]
pub enum ReadError {
    Busy,
    InvalidPath,
    Git(String),
}

#[derive(Default)]
pub struct WorkspaceChanges {
    readers: AtomicUsize,
}

struct Reader<'a>(&'a AtomicUsize);

impl Drop for Reader<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

impl WorkspaceChanges {
    fn reader(&self) -> Result<Reader<'_>, ReadError> {
        self.readers
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |active| {
                (active < MAX_READERS).then_some(active + 1)
            })
            .map_err(|_| ReadError::Busy)?;
        Ok(Reader(&self.readers))
    }

    pub fn changes(&self, checkout: &Path) -> Result<Changes, ReadError> {
        let _reader = self.reader()?;
        let deadline = Instant::now() + READ_TIMEOUT;
        let Some(root) = repository_root(checkout, deadline)? else {
            return Ok(Changes::default());
        };
        let mut changes = Changes {
            is_git_repo: true,
            ..Changes::default()
        };
        for kind in [
            ChangeKind::Staged,
            ChangeKind::Unstaged,
            ChangeKind::Untracked,
        ] {
            let output = match kind {
                ChangeKind::Untracked => git(
                    &root,
                    &["ls-files", "--others", "--exclude-standard", "-z", "--"],
                    MAX_LIST_BYTES,
                    deadline,
                )?,
                _ => {
                    let mut args = tracked_diff(kind);
                    args.extend(["--numstat", "-z", "--"]);
                    git(&root, &args, MAX_LIST_BYTES, deadline)?
                }
            };
            let truncated = output.truncated;
            let bytes = output.data(false)?;
            changes.truncated |= truncated;
            collect_changes(&mut changes, kind, &bytes);
        }
        Ok(changes)
    }

    pub fn patch(&self, checkout: &Path, kind: ChangeKind, path: &str) -> Result<Patch, ReadError> {
        if !valid_path(path) {
            return Err(ReadError::InvalidPath);
        }
        let _reader = self.reader()?;
        let deadline = Instant::now() + READ_TIMEOUT;
        let Some(root) = repository_root(checkout, deadline)? else {
            return Err(ReadError::Git(
                "This checkout is not a Git working tree.".into(),
            ));
        };
        let output = match kind {
            ChangeKind::Untracked => {
                let listed = git(
                    &root,
                    &[
                        "ls-files",
                        "--others",
                        "--exclude-standard",
                        "-z",
                        "--",
                        path,
                    ],
                    MAX_LIST_BYTES,
                    deadline,
                )?
                .data(false)?;
                if listed.strip_suffix(&[0]) != Some(path.as_bytes()) {
                    return Err(ReadError::Git(
                        "This file is no longer untracked. Refresh workspace changes.".into(),
                    ));
                }
                let file = root.join(path);
                let parent = file.parent().and_then(|parent| parent.canonicalize().ok());
                if parent.as_deref() != file.parent() {
                    return Err(ReadError::InvalidPath);
                }
                let metadata = std::fs::symlink_metadata(file).map_err(git_error)?;
                if !metadata.is_file() && !metadata.is_symlink() {
                    return Err(ReadError::InvalidPath);
                }
                if metadata.len() > MAX_UNTRACKED_BYTES {
                    return Ok(Patch {
                        text: String::new(),
                        truncated: true,
                    });
                }
                let relative = format!("./{path}");
                git(
                    &root,
                    &[
                        "diff",
                        "--no-index",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--no-color",
                        "--",
                        "/dev/null",
                        &relative,
                    ],
                    MAX_PATCH_BYTES,
                    deadline,
                )?
            }
            _ => {
                let mut args = tracked_diff(kind);
                args.extend(["--patch", "--", path]);
                git(&root, &args, MAX_PATCH_BYTES, deadline)?
            }
        };
        let truncated = output.truncated;
        let bytes = output.data(matches!(kind, ChangeKind::Untracked))?;
        Ok(Patch {
            text: String::from_utf8_lossy(&bytes).into_owned(),
            truncated,
        })
    }
}

fn tracked_diff(kind: ChangeKind) -> Vec<&'static str> {
    let mut args = vec![
        "diff",
        "--no-renames",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=dirty",
    ];
    if matches!(kind, ChangeKind::Staged) {
        args.push("--cached");
    }
    args
}

/// A workspace-relative Git path that stays inside the repository. A path with
/// a backslash or a colon is not a valid Git path on Windows — it reads as a
/// separator or a drive prefix there — so those are refused while Windows is
/// the host; on Unix they can be literal filename characters.
pub(crate) fn valid_path(path: &str) -> bool {
    valid_path_for(path, cfg!(windows))
}

fn valid_path_for(path: &str, windows: bool) -> bool {
    if path.is_empty() || path.contains('\0') {
        return false;
    }
    if windows && (path.contains('\\') || path.contains(':')) {
        return false;
    }
    if path.starts_with('/') {
        return false;
    }
    path.split('/')
        .all(|part| !matches!(part, "" | "." | ".." | ".git"))
}

fn collect_changes(changes: &mut Changes, kind: ChangeKind, bytes: &[u8]) {
    let mut rows = BTreeMap::new();
    for record in bytes.split_inclusive(|byte| *byte == 0) {
        let Some(record) = record.strip_suffix(&[0]) else {
            break;
        };
        let Ok(record) = std::str::from_utf8(record) else {
            changes.truncated = true;
            continue;
        };
        let (path, added, removed) = match kind {
            ChangeKind::Untracked => (record, None, None),
            _ => {
                let mut fields = record.splitn(3, '\t');
                let (Some(added), Some(removed), Some(path)) =
                    (fields.next(), fields.next(), fields.next())
                else {
                    changes.truncated = true;
                    continue;
                };
                (path, added.parse().ok(), removed.parse().ok())
            }
        };
        if !valid_path(path)
            || (changes.files.len() + rows.len() >= MAX_FILES && !rows.contains_key(path))
        {
            changes.truncated = true;
            continue;
        }
        rows.insert(
            path,
            Change {
                path: path.into(),
                kind,
                added,
                removed,
            },
        );
    }
    changes.files.extend(rows.into_values());
}

pub(crate) fn repository_root(
    checkout: &Path,
    deadline: Instant,
) -> Result<Option<PathBuf>, ReadError> {
    if !checkout.is_dir() {
        return Err(ReadError::Git(format!(
            "This checkout is unavailable: {}",
            checkout.display()
        )));
    }
    let output = git(checkout, &["rev-parse", "--show-toplevel"], 8192, deadline)?;
    if !output.status.success()
        && (output.error.contains("not a git repository")
            || output.error.contains("must be run in a work tree"))
    {
        return Ok(None);
    }
    let bytes = output.data(false)?;
    let bytes = bytes.strip_suffix(b"\n").unwrap_or(&bytes);
    // Git prints repository-relative paths as bytes; Unix keeps them as bytes so a
    // path that is not UTF-8 still names the same file, while Windows paths come to
    // Git as UTF-8 text.
    #[cfg(unix)]
    let path = PathBuf::from(OsString::from_vec(bytes.to_vec()));
    #[cfg(not(unix))]
    let path = PathBuf::from(String::from_utf8_lossy(bytes).into_owned());
    path.canonicalize().map(Some).map_err(git_error)
}

struct GitOutput {
    status: ExitStatus,
    bytes: Vec<u8>,
    error: String,
    truncated: bool,
}

impl GitOutput {
    fn data(self, allow_difference: bool) -> Result<Vec<u8>, ReadError> {
        if self.status.success()
            || self.truncated
            || (allow_difference && self.status.code() == Some(1))
        {
            return Ok(self.bytes);
        }
        Err(ReadError::Git(if self.error.is_empty() {
            format!("Git could not read workspace changes ({})", self.status)
        } else {
            self.error
        }))
    }
}

pub(crate) fn read_git_command(root: &Path) -> Command {
    let mut command = Command::new("git");
    command
        .args([
            "--no-pager",
            "--no-optional-locks",
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.bigFileThreshold=8m",
        ])
        .current_dir(root)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1");
    command
}

fn git(
    root: &Path,
    args: &[&str],
    limit: usize,
    deadline: Instant,
) -> Result<GitOutput, ReadError> {
    let mut command = read_git_command(root);
    command.args(args);
    let output =
        crate::process::capture(&mut command, limit, deadline, false).map_err(git_error)?;
    Ok(GitOutput {
        status: output.status,
        bytes: output.stdout,
        error: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        truncated: output.truncated,
    })
}

fn git_error(error: impl std::fmt::Display) -> ReadError {
    ReadError::Git(format!("Could not read workspace changes: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::Scratch;
    use std::fs;

    #[test]
    fn bounds_large_lists_and_patches() {
        let scratch = Scratch::new("workspace-changes-limits");
        let root = scratch.path();
        assert!(
            Command::new("git")
                .arg("init")
                .arg("-q")
                .current_dir(root)
                .status()
                .unwrap()
                .success()
        );
        for index in 0..MAX_FILES + 500 {
            fs::write(root.join(format!("file-{index:04}.txt")), "untracked\n").unwrap();
        }
        fs::write(
            root.join("large.txt"),
            "the line is long enough to make a large patch\n".repeat(10_000),
        )
        .unwrap();
        let reader = WorkspaceChanges::default();
        let started = Instant::now();
        let changes = reader.changes(root).unwrap();
        let list_time = started.elapsed();
        assert!(changes.truncated);
        assert_eq!(changes.files.len(), MAX_FILES);
        let started = Instant::now();
        let patch = reader
            .patch(root, ChangeKind::Untracked, "large.txt")
            .unwrap();
        assert!(patch.truncated);
        assert_eq!(patch.text.len(), MAX_PATCH_BYTES);
        eprintln!(
            "1,501 untracked files: summary {list_time:?}, capped patch {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn a_workspace_path_stays_inside_the_repository() {
        assert!(valid_path("src/main.rs"));
        assert!(valid_path("docs/two words.md"));
        for bad in [
            "",
            "/etc/passwd",
            "../secret",
            "a/../b",
            "./a",
            "a/.git/config",
            "a//b",
            "a/",
            "a\0b",
        ] {
            assert!(!valid_path(bad), "{bad:?} should be refused as a workspace path");
        }
        /* Windows treats a backslash as a separator and a drive prefix as
         * absolute; neither may reach `root.join(path)`. A Unix file name may
         * carry either character literally. */
        assert!(!valid_path_for("dir\\file", true));
        assert!(!valid_path_for("C:/Windows/win.ini", true));
        assert!(!valid_path_for("C:relative", true));
        assert!(valid_path_for("dir\\file", false));
    }
}
