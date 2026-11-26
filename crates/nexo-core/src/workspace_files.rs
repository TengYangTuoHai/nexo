//! The paths a thread's checkout carries, for a composer that offers files.
//!
//! `@` in the composer is a picker over the thread's own checkout: the paths Git
//! would carry — tracked ones, plus untracked ones `.gitignore` does not exclude —
//! read under the same deadline and byte budget as the workspace panel's diff,
//! because both spawn Git from a command the window is waiting on.
//!
//! The list is capped rather than complete: a repository past the cap still
//! completes on the paths it kept, and the answer says it was cut so the client
//! never presents a partial list as the whole checkout.

use crate::process::capture;
use crate::workspace_changes::{ReadError, read_git_command, repository_root, valid_path};
use serde::Serialize;
use std::path::Path;
use std::time::{Duration, Instant};

/// Past this, the list is longer than anyone scrolls. A monorepo keeps the first
/// ten thousand paths Git prints, which is still most of what a query matches.
const MAX_FILES: usize = 10_000;
const MAX_LIST_BYTES: usize = 512 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Files {
    is_git_repo: bool,
    /// Repository-relative and sorted, so the composer's rows stay put while its
    /// query narrows.
    files: Vec<String>,
    truncated: bool,
}

impl Files {
    /// Reads the checkout's paths. A directory outside a Git repository has none:
    /// that is an empty list, not a failure — the composer simply offers nothing.
    pub fn read(checkout: &Path) -> Result<Files, ReadError> {
        let deadline = Instant::now() + READ_TIMEOUT;
        let Some(root) = repository_root(checkout, deadline)? else {
            return Ok(Files::default());
        };
        let output = capture(
            read_git_command(&root).args([
                "ls-files",
                "--cached",
                "--others",
                "--exclude-standard",
                "-z",
                "--",
            ]),
            MAX_LIST_BYTES,
            deadline,
            false,
        )
        .map_err(|error| ReadError::Git(format!("Could not read the workspace's files: {error}")))?;
        if !output.status.success() && !output.truncated {
            let problem = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            return Err(ReadError::Git(if problem.is_empty() {
                "Git could not list the workspace's files.".to_owned()
            } else {
                problem
            }));
        }
        let mut files = Files {
            is_git_repo: true,
            files: Vec::new(),
            truncated: output.truncated,
        };
        for record in output.stdout.split_inclusive(|byte| *byte == 0) {
            let Some(record) = record.strip_suffix(&[0]) else {
                break;
            };
            if files.files.len() == MAX_FILES {
                files.truncated = true;
                break;
            }
            // A path the composer cannot put in a prompt is not a choice it can
            // offer: undecodable bytes and `.git`'s own entries are left out.
            let Ok(path) = std::str::from_utf8(record) else {
                continue;
            };
            if valid_path(path) {
                files.files.push(path.to_owned());
            }
        }
        files.files.sort_unstable();
        files.files.dedup();
        Ok(files)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::Scratch;
    use std::fs;
    use std::process::Command;

    #[test]
    fn lists_tracked_and_untracked_paths_but_not_ignored_ones() {
        let scratch = Scratch::new("workspace-files");
        let root = scratch.path();
        let git = |args: &[&str]| {
            assert!(
                Command::new("git")
                    .args(args)
                    .current_dir(root)
                    .status()
                    .unwrap()
                    .success()
            );
        };
        git(&["init", "-q"]);
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("ignored")).unwrap();
        fs::write(root.join(".gitignore"), "ignored/\n").unwrap();
        fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        fs::write(root.join("notes.txt"), "scratch\n").unwrap();
        fs::write(root.join("ignored/build.txt"), "junk\n").unwrap();
        git(&["add", "src/main.rs", "notes.txt"]);

        let listed = Files::read(root).unwrap();
        assert!(listed.is_git_repo);
        assert!(!listed.truncated);
        assert_eq!(listed.files, [".gitignore", "notes.txt", "src/main.rs"]);
    }

    #[test]
    fn a_directory_outside_a_repository_offers_nothing() {
        let scratch = Scratch::new("workspace-files-unversioned");
        let listed = Files::read(scratch.path()).unwrap();
        assert!(!listed.is_git_repo);
        assert!(listed.files.is_empty());
    }
}
