use crate::process::{Captured, capture, capture_with_input};
use crate::workspace_changes::{ReadError, read_git_command, repository_root, valid_path};
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

const OUTPUT_LIMIT: usize = 1024 * 1024;

#[derive(Default)]
pub struct GitDelivery {
    active: Mutex<HashSet<PathBuf>>,
    network: Mutex<()>,
}

struct DeliveryPermit<'a> {
    active: &'a Mutex<HashSet<PathBuf>>,
    root: PathBuf,
}

impl Drop for DeliveryPermit<'_> {
    fn drop(&mut self) {
        self.active
            .lock()
            .expect("git delivery table")
            .remove(&self.root);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryStatus {
    head: String,
    branch: Option<String>,
    remote: Option<String>,
    upstream: Option<String>,
}

#[derive(Serialize)]
pub struct CommitAnswer {
    pub head: String,
    pub output: String,
}

impl GitDelivery {
    pub fn status(&self, checkout: &Path) -> Result<DeliveryStatus, String> {
        let deadline = Instant::now() + Duration::from_secs(8);
        let root = root(checkout, deadline)?;
        status(&root, deadline)
    }

    fn reserve<'a>(&'a self, root: PathBuf) -> Result<DeliveryPermit<'a>, String> {
        let mut active = self.active.lock().expect("git delivery table");
        if active.len() >= 4 || !active.insert(root.clone()) {
            return Err(
                "A Git delivery operation is already running, or the environment is busy.".into(),
            );
        }
        Ok(DeliveryPermit {
            active: &self.active,
            root,
        })
    }

    fn network_slot(&self) -> Result<MutexGuard<'_, ()>, String> {
        self.network
            .try_lock()
            .map_err(|_| "This environment is already checking a pull request.".into())
    }

    pub fn commit(
        &self,
        checkout: &Path,
        paths: &[String],
        message: &str,
        expected_head: &str,
        expected_branch: Option<&str>,
    ) -> Result<CommitAnswer, String> {
        if paths.is_empty() || paths.len() > 1_000 || paths.iter().any(|path| !valid_path(path)) {
            return Err("Select up to 1,000 workspace-relative files.".into());
        }
        if message.trim().is_empty() || message.len() > 16_384 || message.contains('\0') {
            return Err("Enter a commit message of up to 16,384 bytes.".into());
        }

        let deadline = Instant::now() + Duration::from_secs(60);
        let permit = self.reserve(root(checkout, deadline)?)?;
        let root = &permit.root;
        let current = status(root, deadline)?;
        if current.head != expected_head || current.branch.as_deref() != expected_branch {
            return Err(
                "HEAD or the branch changed. Refresh workspace changes before committing.".into(),
            );
        }
        for state in [
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-merge",
            "rebase-apply",
            "sequencer",
        ] {
            let git_path = required_git(root, &["rev-parse", "--git-path", state], deadline)?;
            if root.join(git_path).exists() {
                return Err("Finish the merge, cherry-pick, revert or rebase in Git before committing here.".into());
            }
        }
        let selected = paths
            .iter()
            .map(|path| path.as_bytes())
            .collect::<HashSet<_>>();
        if paths.iter().any(|path| {
            root.join(path)
                .symlink_metadata()
                .is_ok_and(|metadata| metadata.is_dir())
        }) {
            return Err(
                "Select individual files. Directory and submodule commits can be made in Git."
                    .into(),
            );
        }
        let staged = git_paths(
            root,
            &[
                "diff",
                "--cached",
                "--name-only",
                "-z",
                "--no-renames",
                "--",
            ],
            deadline,
        )?;
        let unstaged = git_paths(
            root,
            &["diff", "--name-only", "-z", "--no-renames", "--"],
            deadline,
        )?;
        if selected
            .iter()
            .any(|path| staged.contains(*path) && unstaged.contains(*path))
        {
            return Err("A selected file has both staged and unstaged edits. Resolve its staging before committing.".into());
        }
        let untracked = git_paths(
            root,
            &["ls-files", "--others", "--exclude-standard", "-z", "--"],
            deadline,
        )?;
        if paths.iter().any(|path| {
            !staged.contains(path.as_bytes())
                && !unstaged.contains(path.as_bytes())
                && !untracked.contains(path.as_bytes())
        }) {
            return Err(
                "A selected file changed or was removed. Refresh workspace changes.".into(),
            );
        }
        let new_files = pathspecs(
            selected
                .iter()
                .copied()
                .filter(|path| untracked.contains(*path)),
        );
        if !new_files.is_empty() {
            let mut command = read_git_command(root);
            command.args(["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"]);
            checked(
                capture_with_input(&mut command, OUTPUT_LIMIT, deadline, true, Some(new_files))
                    .map_err(|error| format!("Could not stage the selected files: {error}"))?,
                "Git add",
            )?;
        }

        let current = status(root, deadline)?;
        if current.head != expected_head || current.branch.as_deref() != expected_branch {
            return Err(
                "The index or HEAD changed during staging. Refresh and review the staged files."
                    .into(),
            );
        }
        let mut command = read_git_command(root);
        command.args([
            "commit",
            "--only",
            "-m",
            message,
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
        ]);
        let result = capture_with_input(
            &mut command,
            OUTPUT_LIMIT,
            deadline,
            true,
            Some(pathspecs(selected.into_iter())),
        )
        .map_err(|error| format!("Could not finish the commit: {error}"))?;
        let result = checked(result, "Git commit")
            .map_err(|error| format!("{error}\nReview the staged files before trying again."))?;
        let head = required_git(
            root,
            &["rev-parse", "HEAD"],
            Instant::now() + Duration::from_secs(3),
        )?;
        Ok(CommitAnswer {
            head,
            output: command_output(&result),
        })
    }

    pub fn push(
        &self,
        checkout: &Path,
        expected_head: &str,
        expected_branch: &str,
        expected_remote: &str,
    ) -> Result<String, String> {
        let deadline = Instant::now() + Duration::from_secs(75);
        let permit = self.reserve(root(checkout, deadline)?)?;
        let status = status(&permit.root, deadline)?;
        if status.head != expected_head
            || status.branch.as_deref() != Some(expected_branch)
            || status.remote.as_deref() != Some(expected_remote)
        {
            return Err("The branch, HEAD or remote changed. Refresh before pushing.".into());
        }
        if status.head.is_empty() {
            return Err("Commit changes before pushing this branch.".into());
        }
        let upstream = format!("{expected_remote}/{expected_branch}");
        if status
            .upstream
            .as_ref()
            .is_some_and(|name| name != &upstream)
        {
            return Err("This branch tracks a differently named ref. Push to its configured upstream using Git.".into());
        }
        let urls = required_git(
            &permit.root,
            &[
                "remote",
                "get-url",
                "--push",
                "--all",
                "--",
                expected_remote,
            ],
            deadline,
        )?;
        if urls.lines().count() != 1 {
            return Err("Push from Git when the remote has multiple push URLs.".into());
        }
        let destination = format!("{}:refs/heads/{expected_branch}", status.head);
        let disable_mirror = format!("remote.{expected_remote}.mirror=false");
        let mut output = required_git(
            &permit.root,
            &[
                "-c",
                &disable_mirror,
                "push",
                "--no-force",
                "--no-follow-tags",
                "--recurse-submodules=no",
                "--",
                expected_remote,
                &destination,
            ],
            deadline,
        )?;
        if status.upstream.is_none() {
            let configured = required_git(
                &permit.root,
                &[
                    "branch",
                    &format!("--set-upstream-to={upstream}"),
                    "--",
                    expected_branch,
                ],
                Instant::now() + Duration::from_secs(3),
            )
            .unwrap_or_else(|error| {
                format!("Pushed the branch. Could not configure its upstream: {error}")
            });
            output.push('\n');
            output.push_str(&configured);
        }
        Ok(output)
    }

    pub fn pull_request(
        &self,
        checkout: &Path,
        expected_branch: &str,
        path: &str,
    ) -> Result<serde_json::Value, String> {
        let _permit = self.network_slot()?;
        let deadline = Instant::now() + Duration::from_secs(18);
        let root = root(checkout, deadline)?;
        let current = status(&root, deadline)?;
        if current.branch.as_deref() != Some(expected_branch) {
            return Err("The branch changed. Refresh before looking up its pull request.".into());
        }
        let remote = current.remote.ok_or("This branch has no Git remote.")?;
        let url = required_git(
            &root,
            &["remote", "get-url", "--push", "--", &remote],
            deadline,
        )?;
        let repository = github_repository(&url)
            .ok_or("Pull request status is available for GitHub remotes.")?;
        let query = "query($owner:String!, $name:String!, $head:String!) { repository(owner:$owner, name:$name) { pullRequests(first:8, headRefName:$head, orderBy:{field:UPDATED_AT,direction:DESC}) { nodes { number title state isDraft url mergeStateStatus headRepository { nameWithOwner } } } } }";
        let (owner, repo) = repository
            .split_once('/')
            .expect("GitHub repository has an owner");
        let mut command = Command::new("gh");
        command
            .args([
                "api",
                "graphql",
                "--hostname",
                "github.com",
                "-f",
                &format!("query={query}"),
                "-f",
                &format!("owner={owner}"),
                "-f",
                &format!("name={repo}"),
                "-f",
                &format!("head={expected_branch}"),
            ])
            .current_dir(root)
            .env("PATH", path)
            .env("GH_PROMPT_DISABLED", "1")
            .env("GH_PAGER", "cat");
        let result = capture(&mut command, OUTPUT_LIMIT, deadline, true).map_err(|error| {
            format!("Could not check the pull request with GitHub CLI: {error}")
        })?;
        let result = checked(result, "GitHub CLI")?;
        if result.truncated {
            return Err(
                "GitHub CLI returned more pull-request data than this build can read.".into(),
            );
        }
        let data: serde_json::Value = serde_json::from_slice(&result.stdout)
            .map_err(|error| format!("Could not read GitHub's pull-request status: {error}"))?;
        let rows = data
            .pointer("/data/repository/pullRequests/nodes")
            .and_then(serde_json::Value::as_array)
            .ok_or("GitHub did not return pull requests for this repository.")?;
        let matches = |row: &&serde_json::Value| {
            row.pointer("/headRepository/nameWithOwner")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|name| name.eq_ignore_ascii_case(&repository))
        };
        Ok(rows
            .iter()
            .filter(matches)
            .find(|row| row["state"] == "OPEN")
            .or_else(|| rows.iter().find(matches))
            .cloned()
            .unwrap_or(serde_json::Value::Null))
    }
}

fn pathspecs<'a>(paths: impl Iterator<Item = &'a [u8]>) -> Vec<u8> {
    let mut input = Vec::new();
    for path in paths {
        input.extend_from_slice(path);
        input.push(0);
    }
    input
}

fn github_repository(url: &str) -> Option<String> {
    let path = url
        .strip_prefix("https://github.com/")
        .or_else(|| url.strip_prefix("git@github.com:"))
        .or_else(|| url.strip_prefix("ssh://git@github.com/"))?;
    let path = path.trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let (owner, repo) = path.split_once('/')?;
    let valid = |part: &str| {
        !part.is_empty()
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    };
    (valid(owner) && valid(repo) && !matches!(owner, "." | "..") && !matches!(repo, "." | ".."))
        .then(|| format!("{owner}/{repo}"))
}

fn root(checkout: &Path, deadline: Instant) -> Result<PathBuf, String> {
    repository_root(checkout, deadline)
        .map_err(|error| match error {
            ReadError::Git(message) => message,
            _ => "Could not resolve this thread's Git checkout.".into(),
        })?
        .ok_or_else(|| "The thread's checkout is outside a Git repository.".into())
}

fn status(root: &Path, deadline: Instant) -> Result<DeliveryStatus, String> {
    let head =
        optional_git(root, &["rev-parse", "--verify", "-q", "HEAD"], deadline)?.unwrap_or_default();
    let branch = optional_git(
        root,
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
        deadline,
    )?;
    let upstream = optional_git(
        root,
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{upstream}",
        ],
        deadline,
    )?;
    let remotes = required_git(root, &["remote"], deadline)?;
    let configured = match &branch {
        Some(branch) => optional_git(
            root,
            &["config", "--get", &format!("branch.{branch}.remote")],
            deadline,
        )?,
        None => None,
    };
    let remote = configured
        .filter(|name| remotes.lines().any(|remote| remote == name))
        .or_else(|| {
            remotes
                .lines()
                .any(|remote| remote == "origin")
                .then(|| "origin".to_owned())
        })
        .or_else(|| {
            let mut lines = remotes.lines();
            let first = lines.next()?;
            lines.next().is_none().then(|| first.to_owned())
        });
    Ok(DeliveryStatus {
        head,
        branch,
        remote,
        upstream,
    })
}

fn git_paths(root: &Path, args: &[&str], deadline: Instant) -> Result<HashSet<Vec<u8>>, String> {
    let result = checked(git(root, args, deadline)?, "Git")?;
    if result.truncated {
        return Err("There are more paths than this build can verify in one commit.".into());
    }
    Ok(result
        .stdout
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .map(<[u8]>::to_vec)
        .collect())
}

fn git(root: &Path, args: &[&str], deadline: Instant) -> Result<Captured, String> {
    capture(
        read_git_command(root).args(args),
        OUTPUT_LIMIT,
        deadline,
        true,
    )
    .map_err(|error| format!("Could not finish Git: {error}"))
}

fn optional_git(root: &Path, args: &[&str], deadline: Instant) -> Result<Option<String>, String> {
    let result = git(root, args, deadline)?;
    Ok(result
        .status
        .success()
        .then(|| String::from_utf8_lossy(&result.stdout).trim().to_owned()))
}

fn required_git(root: &Path, args: &[&str], deadline: Instant) -> Result<String, String> {
    let result = checked(git(root, args, deadline)?, "Git")?;
    Ok(command_output(&result))
}

fn command_output(result: &Captured) -> String {
    let text = if result.stdout.is_empty() {
        &result.stderr
    } else {
        &result.stdout
    };
    String::from_utf8_lossy(text).trim().to_owned()
}

fn checked(result: Captured, label: &str) -> Result<Captured, String> {
    if result.status.success() {
        return Ok(result);
    }
    let detail = if result.stderr.is_empty() {
        &result.stdout
    } else {
        &result.stderr
    };
    Err(format!(
        "{label} {}: {}",
        result.status,
        String::from_utf8_lossy(detail).trim()
    ))
}
