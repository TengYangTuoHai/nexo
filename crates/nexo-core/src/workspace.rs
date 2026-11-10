//! A thread's git workspace: which checkout it runs in, and the managed
//! worktrees nexo can create, list and remove.
//!
//! Progress arrives as events rather than as a return value, so a long checkout
//! never blocks the UI — the way T3 Code's setup tracker streams whole snapshots
//! instead of reporting once at the end. Each snapshot carries every stage, so a
//! reader that missed the earlier ones still sees the full picture.
//!
//! Ownership: this service owns no process. Each git call runs to completion on
//! its own, and a setup runs on one thread that ends when the setup ends.

use crate::events::{self, EventQueue};
use crate::now_ms;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};
use std::thread;

/// A workspace service, storing managed checkouts where nexo keeps them.
pub struct WorkspaceService {
    events: EventQueue,
    sequence: u64,
    worktrees_dir: PathBuf,
}

impl Default for WorkspaceService {
    fn default() -> Self {
        Self::new()
    }
}

impl WorkspaceService {
    /// Creates a service; it runs git against whichever directory it is asked about.
    pub fn new() -> Self {
        Self {
            events: events::new_queue(),
            sequence: 0,
            worktrees_dir: PathBuf::from(worktrees_directory()),
        }
    }

    /// A service whose managed checkouts live in `worktrees_dir`. The daemon will
    /// point this at its state directory; the tests use it to stay out of `~/.nexo`.
    pub fn with_worktrees_dir(worktrees_dir: impl AsRef<Path>) -> Self {
        Self {
            events: events::new_queue(),
            sequence: 0,
            worktrees_dir: worktrees_dir.as_ref().to_path_buf(),
        }
    }

    /// Describes the workspace of `directory`: repository root, current branch,
    /// remote, and the checkouts already registered for it.
    pub fn probe(&mut self, directory: &str) -> Value {
        let directory = directory.trim().to_owned();
        let directory = if directory.is_empty() {
            std::env::current_dir()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_default()
        } else {
            directory
        };
        let worktrees_dir = self.worktrees_dir.to_string_lossy().into_owned();
        let Some(root) = repo_root(&directory) else {
            return json!({
                "isGitRepo": false,
                "repoRoot": directory,
                "branch": null,
                "hasOrigin": false,
                "worktreesDir": worktrees_dir,
                "worktrees": [],
            });
        };
        let branch = git_run(&root, &["rev-parse", "--abbrev-ref", "HEAD"])
            .ok()
            .filter(|name| name != "HEAD")
            .filter(|name| !name.is_empty());
        let has_origin = git_run(&root, &["remote", "get-url", "origin"]).is_ok();
        json!({
            "isGitRepo": true,
            "repoRoot": root.clone(),
            "branch": branch,
            "hasOrigin": has_origin,
            "worktreesDir": worktrees_dir,
            "worktrees": list_worktrees(&root),
        })
    }

    /// Local branch names, for the base-branch picker.
    pub fn branches(&mut self, directory: &str) -> Vec<String> {
        let Some(root) = repo_root(directory.trim()).or_else(|| {
            std::env::current_dir()
                .ok()
                .and_then(|path| repo_root(&path.to_string_lossy()))
        }) else {
            return Vec::new();
        };
        git_run(&root, &["branch", "--format=%(refname:short)"])
            .unwrap_or_default()
            .lines()
            .map(|line| line.trim().to_owned())
            .filter(|line| !line.is_empty())
            .collect()
    }

    /// Creates a worktree of `repo_dir` for `branch`, off `base_ref`, in the
    /// background. Progress is reported as `worktree_setup` events carrying the
    /// whole snapshot, the way T3 Code's setup tracker publishes one.
    pub fn create_worktree(
        &mut self,
        repo_dir: &str,
        base_ref: &str,
        branch: &str,
        start_from_origin: bool,
        thread_id: &str,
    ) -> Result<(), String> {
        let Some(root) = repo_root(repo_dir.trim()) else {
            return Err(
                "That workspace is not a Git repository, so a worktree cannot be created.".to_owned(),
            );
        };
        let branch = branch.trim().to_owned();
        if branch.is_empty() {
            return Err("A new worktree needs a branch name.".to_owned());
        }
        let base_ref = base_ref.trim().to_owned();
        let common_dir = git_run(&root, &["rev-parse", "--git-common-dir"])
            .unwrap_or_else(|_| ".git".to_owned());
        let common_dir = if common_dir.starts_with('/') {
            common_dir
        } else {
            PathBuf::from(&root)
                .join(&common_dir)
                .to_string_lossy()
                .into_owned()
        };
        let path = managed_worktree_path(&root, &branch, &common_dir, &self.worktrees_dir);
        let should_fetch = start_from_origin
            && git_run(&root, &["remote", "get-url", "origin"]).is_ok();

        self.sequence += 1;
        let sequence = self.sequence;
        let started_at = now_ms();
        publish_to(
            &self.events,
            thread_id,
            sequence,
            started_at,
            "running",
            initial_stages(should_fetch),
            None,
            None,
            &branch,
            &base_ref,
        );

        let queue = events::EventQueue::clone(&self.events);
        let thread_id = thread_id.to_owned();
        let result = thread::Builder::new()
            .name("nexo-worktree-setup".to_owned())
            .spawn(move || {
                let publish = |phase: &str,
                               stages: Vec<Value>,
                               worktree_path: Option<String>,
                               error: Option<String>| {
                    publish_to(
                        &queue,
                        &thread_id,
                        sequence,
                        started_at,
                        phase,
                        stages,
                        worktree_path,
                        error,
                        &branch,
                        &base_ref,
                    );
                };
                let mut stages = initial_stages(should_fetch);

                // fetch: start from the base branch's remote tip when asked, so a
                // new checkout does not begin from a stale local branch.
                let mut start_ref = base_ref.clone();
                if should_fetch {
                    match git_run(&root, &["fetch", "--quiet", "origin", &base_ref]) {
                        Ok(_) => {
                            if let Ok(sha) = git_run(&root, &["rev-parse", "FETCH_HEAD"])
                                && !sha.is_empty()
                            {
                                start_ref = sha;
                            }
                            stages[0] = stage("fetch", "done", None);
                        }
                        Err(detail) => {
                            stages[0] = stage("fetch", "warning", Some(stage_detail(&detail)))
                        }
                    }
                    publish("running", stages.clone(), None, None);
                }

                // checkout: a new branch at the start point, or the branch itself
                // when it already exists.
                stages[1] = stage("checkout", "running", None);
                publish("running", stages.clone(), None, None);
                let exists =
                    git_run(&root, &["rev-parse", "--verify", &format!("refs/heads/{branch}")])
                        .is_ok();
                let checkout = if exists {
                    git_run(&root, &["worktree", "add", "--", &path, &branch])
                } else {
                    git_run(&root, &["worktree", "add", "-b", &branch, "--", &path, &start_ref])
                };
                if let Err(detail) = checkout {
                    stages[1] = stage("checkout", "failed", Some(stage_detail(&detail)));
                    publish("failed", stages, None, Some(stage_detail(&detail)));
                    return;
                }
                stages[1] = stage("checkout", "done", None);
                publish("running", stages.clone(), Some(path.clone()), None);

                // agent: the app resumes this thread's session in the new checkout.
                stages[2] = stage("agent", "running", None);
                publish("running", stages.clone(), Some(path.clone()), None);
                stages[2] = stage("agent", "done", None);
                publish("done", stages, Some(path), None);
            });
        match result {
            Ok(_) => Ok(()),
            Err(error) => Err(format!("Could not start the worktree setup: {error}")),
        }
    }

    /// Removes one managed checkout. The caller decides when a worktree is
    /// orphaned, as T3 Code does: only the last thread on a path may delete it.
    pub fn remove_worktree(&mut self, repo_dir: &str, path: &str) -> Result<(), String> {
        let Some(root) = repo_root(repo_dir.trim()) else {
            return Err("That workspace is not a Git repository.".to_owned());
        };
        let path = path.trim().to_owned();
        if path.is_empty() || path == root {
            return Err("That thread has no managed worktree to remove.".to_owned());
        }
        match git_run(&root, &["worktree", "remove", "--force", "--", &path]) {
            Ok(_) => {
                let _ = git_run(&root, &["worktree", "prune"]);
                Ok(())
            }
            Err(detail) => Err(detail),
        }
    }

    /// Takes every pending workspace event.
    pub fn poll(&mut self) -> Vec<Value> {
        events::drain(&self.events)
    }

    /// Waits for one thread's worktree setup to reach a terminal phase, and
    /// returns the checkout it produced.
    ///
    /// A daemon cannot start a runtime in a directory that may not exist yet, so
    /// the caller needs the outcome rather than a stream to watch. Events for
    /// other threads are dropped here; the daemon owns its own service instance,
    /// so nothing else is reading the same queue.
    pub fn wait_for_setup(&mut self, thread_id: &str, timeout: Duration) -> Result<String, String> {
        let deadline = Instant::now() + timeout;
        loop {
            for event in self.poll() {
                if event["type"] != "worktree_setup" || event["threadId"] != thread_id {
                    continue;
                }
                match event["phase"].as_str().unwrap_or("") {
                    "done" => {
                        return event["worktreePath"]
                            .as_str()
                            .map(str::to_owned)
                            .ok_or_else(|| "the worktree finished without a path".to_owned());
                    }
                    "failed" => {
                        return Err(event["error"]
                            .as_str()
                            .unwrap_or("the worktree could not be created")
                            .to_owned());
                    }
                    _ => {}
                }
            }
            if Instant::now() >= deadline {
                return Err("the worktree did not finish in time".to_owned());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

/// Publishes one whole setup snapshot, the way T3 Code's tracker republishes the
/// snapshot rather than deltas, so a late subscriber still sees every stage.
#[allow(clippy::too_many_arguments)]
fn publish_to(
    queue: &EventQueue,
    thread_id: &str,
    sequence: u64,
    started_at: f64,
    phase: &str,
    stages: Vec<Value>,
    worktree_path: Option<String>,
    error: Option<String>,
    branch: &str,
    base_ref: &str,
) {
    events::push(
        queue,
        json!({
            "type": "worktree_setup",
            "threadId": thread_id,
            "sequence": sequence,
            "phase": phase,
            "startedAtMs": started_at,
            "endedAtMs": if phase == "running" { Value::Null } else { json!(now_ms()) },
            "branch": branch,
            "baseRef": base_ref,
            "worktreePath": worktree_path,
            "stages": stages,
            "error": error,
        }),
    );
}

/// Runs one git command and returns its stdout, or git's own stderr as the error.
fn git_run(cwd: &str, args: &[&str]) -> Result<String, String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .output()
        .map_err(|error| format!("Could not run git: {error}"))?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned());
    }
    Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
}

/// The repository root containing `directory`, empty when it is not in one.
fn repo_root(directory: &str) -> Option<String> {
    git_run(directory, &["rev-parse", "--show-toplevel"])
        .ok()
        .filter(|root| !root.is_empty())
}

/// Where nexo keeps its managed checkouts, mirroring T3 Code's server-owned
/// `worktrees/` folder rather than a directory inside the repository.
fn worktrees_directory() -> String {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_owned());
    worktrees_dir_from(&home, std::env::var("NEXO_WORKTREES_DIR").ok().as_deref())
        .to_string_lossy()
        .into_owned()
}

/// The checkout folder for a `HOME` and an optional override. A blank override
/// means no override rather than "store them nowhere".
fn worktrees_dir_from(home: &str, configured: Option<&str>) -> PathBuf {
    if let Some(custom) = configured.map(str::trim).filter(|custom| !custom.is_empty()) {
        return PathBuf::from(custom);
    }
    PathBuf::from(home).join(".nexo").join("worktrees")
}

/// FNV-1a, enough to keep two checkouts of same-named branches apart.
fn fnv1a64(text: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
    hash
}

/// `<worktreesDir>/<repo>/<branch-slug>-<hash16>`, the layout T3 Code uses so a
/// path is never guessed at by a caller and never collides across repositories.
fn managed_worktree_path(root: &str, branch: &str, common_dir: &str, worktrees_dir: &Path) -> String {
    let repo_name = PathBuf::from(root)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "repo".to_owned());
    let slug: String = branch.chars().map(|c| if c == '/' { '-' } else { c }).collect();
    let slug: String = slug.chars().take(23).collect();
    let hash = format!("{:016x}", fnv1a64(&format!("{common_dir}\u{0}{branch}")));
    worktrees_dir
        .join(repo_name)
        .join(format!("{slug}-{hash}"))
        .to_string_lossy()
        .into_owned()
}

/// `git worktree list --porcelain` into `{path, branch}` rows.
fn list_worktrees(root: &str) -> Vec<Value> {
    let Ok(text) = git_run(root, &["worktree", "list", "--porcelain"]) else {
        return Vec::new();
    };
    parse_worktrees(&text)
}

/// The porcelain rows, with each branch name shortened to its last segment so a
/// remote-tracking branch reads the same as a local one.
fn parse_worktrees(text: &str) -> Vec<Value> {
    let mut rows: Vec<Value> = Vec::new();
    let mut path: Option<String> = None;
    let mut branch: Option<String> = None;
    for line in text.lines() {
        if let Some(value) = line.strip_prefix("worktree ") {
            if path.is_some() {
                rows.push(json!({ "path": path.take(), "branch": branch.take() }));
            }
            path = Some(value.to_owned());
            branch = None;
        } else if let Some(value) = line.strip_prefix("branch ") {
            branch = Some(value.rsplit('/').next().unwrap_or(value).to_owned());
        }
    }
    if path.is_some() {
        rows.push(json!({ "path": path.take(), "branch": branch.take() }));
    }
    rows
}

/// One stage of a worktree setup, as T3 Code's `WorktreeSetupStage` is.
fn stage(id: &str, status: &str, detail: Option<String>) -> Value {
    json!({ "id": id, "status": status, "detail": detail })
}

/// nexo has no project setup scripts yet, so it runs T3 Code's three stages that
/// mean something here: fetch, checkout, agent. A repository with no remote skips
/// the fetch rather than failing it, as T3 Code's `shouldFetch` does.
fn initial_stages(should_fetch: bool) -> Vec<Value> {
    vec![
        stage("fetch", if should_fetch { "running" } else { "skipped" }, None),
        stage("checkout", "pending", None),
        stage("agent", "pending", None),
    ]
}

/// Git's stderr in the one line a stage row can show: T3 Code clamps a stage's
/// detail to 200 characters, and a multi-line fatal reads as noise.
fn stage_detail(stderr: &str) -> String {
    let line = stderr
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("")
        .trim_end_matches('.');
    if line.chars().count() <= 200 {
        return line.to_owned();
    }
    line.chars().take(199).collect::<String>() + "…"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stage_by_id<'a>(stages: &'a [Value], id: &str) -> &'a Value {
        stages
            .iter()
            .find(|stage| stage["id"] == json!(id))
            .unwrap_or_else(|| panic!("no {id} stage in {stages:?}"))
    }

    #[test]
    fn a_blank_override_does_not_move_the_checkouts() {
        let configured = worktrees_dir_from("/home/dev", Some("  /tmp/nexo-wt  "));
        assert_eq!(configured, PathBuf::from("/tmp/nexo-wt"));

        let default = worktrees_dir_from("/home/dev", Some("   "));
        assert_eq!(default, PathBuf::from("/home/dev/.nexo/worktrees"));
        assert_eq!(
            worktrees_dir_from("/home/dev", None),
            PathBuf::from("/home/dev/.nexo/worktrees")
        );
    }

    #[test]
    fn a_managed_path_is_short_and_unique_per_repository() {
        let dir = PathBuf::from("/tmp/nexo-worktrees");
        let first = managed_worktree_path("/src/app", "feature/login", "/src/app/.git", &dir);
        let second = managed_worktree_path("/other/app", "feature/login", "/other/app/.git", &dir);

        assert!(first.starts_with("/tmp/nexo-worktrees/app/feature-login-"), "{first}");
        assert_ne!(first, second, "the same branch in two repos must not collide");
        assert_eq!(
            first,
            managed_worktree_path("/src/app", "feature/login", "/src/app/.git", &dir),
            "a path must be reproducible, so a thread can find its own checkout"
        );

        let long = managed_worktree_path(
            "/src/app",
            "feature/a-branch-name-well-past-the-allowed-slug-length",
            "/src/app/.git",
            &dir,
        );
        let folder = PathBuf::from(&long).file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(folder.chars().count(), 23 + 1 + 16, "{folder}");
        assert!(folder.starts_with("feature-a"), "{folder}");
    }

    #[test]
    fn porcelain_rows_keep_their_path_and_shorten_their_branch() {
        let rows = parse_worktrees(
            "worktree /src/app\nHEAD 1111\nbranch refs/heads/main\n\
             worktree /tmp/nexo-worktrees/app/login-2222\nHEAD 2222\nbranch refs/heads/feature/login\n\
             worktree /tmp/detached\nHEAD 3333\ndetached\n",
        );

        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["path"], json!("/src/app"));
        assert_eq!(rows[0]["branch"], json!("main"));
        assert_eq!(rows[1]["branch"], json!("login"));
        assert_eq!(rows[2]["branch"], Value::Null, "a detached checkout has no branch");
    }

    #[test]
    fn a_stage_detail_is_one_short_line() {
        assert_eq!(
            stage_detail("fatal: already checked out.\nsecond line\n"),
            "fatal: already checked out"
        );
        assert_eq!(stage_detail("\n\n   "), "");

        let long = "x".repeat(400);
        let detail = stage_detail(&long);
        assert_eq!(detail.chars().count(), 200);
        assert!(detail.ends_with('…'));
    }

    #[test]
    fn a_repository_without_a_remote_skips_the_fetch_rather_than_failing_it() {
        let stages = initial_stages(false);
        assert_eq!(stage_by_id(&stages, "fetch")["status"], json!("skipped"));
        assert_eq!(stage_by_id(&stages, "checkout")["status"], json!("pending"));
        assert_eq!(stage_by_id(&stages, "agent")["status"], json!("pending"));
        assert_eq!(
            stage_by_id(&initial_stages(true), "fetch")["status"],
            json!("running")
        );
    }

    /// A real repository in a temporary folder: the stage sequence a thread sees
    /// while its checkout is created, and the checkout itself afterwards.
    #[test]
    fn creating_a_worktree_publishes_whole_snapshots_and_leaves_a_usable_checkout() {
        let unique = format!("nexo-worktree-test-{}", std::process::id());
        let scratch = std::env::temp_dir().join(&unique);
        let repo = scratch.join("repo");
        let worktrees = scratch.join("worktrees");
        std::fs::create_dir_all(&repo).unwrap();

        let git = |args: &[&str]| {
            let output = Command::new("git")
                .arg("-C")
                .arg(&repo)
                .args([
                    "-c",
                    "user.email=nexo@test",
                    "-c",
                    "user.name=nexo",
                    "-c",
                    "commit.gpgsign=false",
                ])
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "git {args:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        git(&["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("file"), "one\n").unwrap();
        git(&["add", "file"]);
        git(&["commit", "-q", "-m", "first"]);

        let mut service = WorkspaceService::with_worktrees_dir(&worktrees);
        let probe = service.probe(repo.to_str().unwrap());
        assert_eq!(probe["isGitRepo"], json!(true));
        assert_eq!(probe["branch"], json!("main"));
        assert_eq!(probe["hasOrigin"], json!(false));
        assert_eq!(probe["worktreesDir"], json!(worktrees.to_string_lossy()));

        assert_eq!(
            service.create_worktree(
                repo.to_str().unwrap(),
                "main",
                "feature/login",
                false,
                "thread-1",
            ),
            Ok(())
        );

        let mut snapshots: Vec<Value> = Vec::new();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        loop {
            snapshots.extend(service.poll());
            if snapshots
                .iter()
                .any(|event| event["phase"] == json!("done"))
            {
                break;
            }
            if std::time::Instant::now() > deadline {
                panic!("the setup never finished: {snapshots:?}");
            }
            thread::sleep(std::time::Duration::from_millis(50));
        }

        let last = snapshots
            .iter()
            .rev()
            .find(|event| event["type"] == json!("worktree_setup"))
            .unwrap();
        assert_eq!(last["threadId"], json!("thread-1"));
        assert_eq!(last["branch"], json!("feature/login"));
        assert_eq!(last["baseRef"], json!("main"));
        assert_eq!(stage_by_id(last["stages"].as_array().unwrap(), "fetch")["status"], json!("skipped"));
        assert_eq!(
            stage_by_id(last["stages"].as_array().unwrap(), "checkout")["status"],
            json!("done")
        );
        assert_eq!(
            stage_by_id(last["stages"].as_array().unwrap(), "agent")["status"],
            json!("done")
        );

        let path = last["worktreePath"].as_str().unwrap().to_owned();
        assert!(PathBuf::from(&path).join("file").is_file(), "the checkout holds the tree");
        assert!(path.starts_with(worktrees.join("repo").to_str().unwrap()));

        // Every snapshot carried the whole picture, in one sequence.
        assert!(snapshots.iter().all(|event| event["sequence"] == json!(1)));
        assert!(snapshots.iter().all(|event| event["stages"].as_array().unwrap().len() == 3));

        assert_eq!(service.remove_worktree(repo.to_str().unwrap(), &path), Ok(()));
        let after = service.probe(repo.to_str().unwrap());
        assert!(
            after["worktrees"]
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row["path"] != json!(path)),
            "the removed checkout is gone from the list: {after:?}"
        );

        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn a_worktree_needs_a_repository_and_a_branch() {
        let mut service = WorkspaceService::new();
        let missing = std::env::temp_dir().join(format!("nexo-not-a-repo-{}", std::process::id()));
        assert_eq!(
            service.create_worktree(missing.to_str().unwrap(), "main", "x", false, "t"),
            Err(
                "That workspace is not a Git repository, so a worktree cannot be created."
                    .to_owned()
            )
        );

        let mut service = WorkspaceService::new();
        let error = service
            .create_worktree(".", "main", "  ", false, "t")
            .err()
            .unwrap();
        assert_eq!(error, "A new worktree needs a branch name.");
    }

    #[test]
    fn the_repository_itself_is_never_a_worktree_to_remove() {
        let mut service = WorkspaceService::new();
        assert_eq!(
            service.remove_worktree(".", "").err(),
            Some("That thread has no managed worktree to remove.".to_owned())
        );
    }
}
