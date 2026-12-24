//! A thread's git workspace: which checkout it runs in, and the managed
//! worktrees nexo can create, list and remove.
//!
//! Progress arrives as a whole snapshot at every stage change, the way T3 Code's
//! setup tracker republishes rather than reports once at the end. Each snapshot
//! carries every stage, so a reader that joined halfway through still sees the
//! full picture — which is why the snapshot is an entity the daemon can store,
//! not a stream of stage deltas.
//!
//! Ownership: this service owns no process and decides no persistence. It builds
//! a snapshot and hands it to whoever asked for one ([`SetupPublisher`]) — the
//! GUI's poll queue, or the daemon's store. The outcome of one setup travels a
//! separate channel to the caller that started it: progress belongs to every
//! subscriber, the outcome belongs to the one that asked.

use crate::events::{self, EventQueue};
use crate::now_ms;
use crate::project_scripts::WorktreeInit;
use nexo_proto::entities::{SetupPhase, SetupStage, SetupStageStatus, WorktreeSetup};
use nexo_proto::seq::Seq;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use std::thread;

/// How long one local git inspection or worktree command may take. A command
/// that hangs (a stalled filesystem, a lock held by another process) fails the
/// stage instead of blocking the setup thread forever.
const GIT_COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
/// How long all git commands of one worktree setup may take together. Kept under
/// the service's 120 s checkout budget so the setup thread publishes its terminal
/// snapshot before anyone stops waiting for it.
const GIT_SETUP_BUDGET: Duration = Duration::from_secs(100);

/// Receives every worktree setup snapshot, as the protocol entity. The daemon
/// appends it to the store, which is what lets a client that subscribes in the
/// middle of a checkout still see the stages it missed.
pub type SetupPublisher = std::sync::Arc<dyn Fn(WorktreeSetup) + Send + Sync>;

/// A publisher that ignores the snapshot. The GUI reads progress from
/// [`WorkspaceService::poll`], so it needs no publisher of its own.
fn silent_publisher() -> SetupPublisher {
    std::sync::Arc::new(|_setup| {})
}

/// The outcome of one setup, delivered when it reaches a terminal phase.
///
/// The caller waits on this rather than reading progress back out of the event
/// queue: doing that would let whoever started the checkout swallow the snapshots
/// every other subscriber needs, and would hold the workspace lock for the whole
/// setup.
pub struct SetupWaiter {
    outcome: mpsc::Receiver<Result<SetupOutcome, String>>,
}

#[derive(Debug)]
pub struct SetupOutcome {
    pub path: String,
    pub initialization_error: Option<String>,
}

impl SetupWaiter {
    /// Waits for the setup to finish, and returns the checkout it produced.
    ///
    /// This blocks, so it belongs off the UI thread and outside any lock another
    /// workspace call needs.
    pub fn wait(self, timeout: Duration) -> Result<SetupOutcome, String> {
        match self.outcome.recv_timeout(timeout) {
            Ok(outcome) => outcome,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                Err("the worktree did not finish in time".to_owned())
            }
            // The setup thread died without naming an outcome — it panicked.
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("the worktree setup stopped without an answer".to_owned())
            }
        }
    }
}

/// A workspace service, storing managed checkouts where nexo keeps them.
pub struct WorkspaceService {
    events: EventQueue,
    publisher: SetupPublisher,
    sequence: AtomicU64,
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
            publisher: silent_publisher(),
            sequence: AtomicU64::new(0),
            worktrees_dir: PathBuf::from(worktrees_directory()),
        }
    }

    /// A service whose managed checkouts live in `worktrees_dir`. The daemon will
    /// point this at its state directory; the tests use it to stay out of `~/.nexo`.
    pub fn with_worktrees_dir(worktrees_dir: impl AsRef<Path>) -> Self {
        Self {
            events: events::new_queue(),
            publisher: silent_publisher(),
            sequence: AtomicU64::new(0),
            worktrees_dir: worktrees_dir.as_ref().to_path_buf(),
        }
    }

    /// A service whose setup snapshots also go to `publisher`. This is how the
    /// daemon gets them into the store; the GUI keeps reading [`Self::poll`].
    /// Both see the same snapshot, built once.
    #[must_use]
    pub fn with_publisher(mut self, publisher: SetupPublisher) -> Self {
        self.publisher = publisher;
        self
    }

    /// Describes the workspace of `directory`: repository root, current branch,
    /// remote, and the checkouts already registered for it.
    pub fn probe(&self, directory: &str) -> Value {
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
    pub fn branches(&self, directory: &str) -> Vec<String> {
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

    /// Starts a worktree of `repo_dir` for `branch`, off `base_ref`, in the
    /// background, and hands back the handle that waits for its outcome.
    ///
    /// Progress goes to the publisher and to [`Self::poll`] as it happens; the
    /// handle carries only the terminal result, so waiting for a checkout cannot
    /// swallow the progress other subscribers are reading.
    pub fn create_worktree(
        &self,
        repo_dir: &str,
        base_ref: &str,
        branch: &str,
        start_from_origin: bool,
        thread_id: &str,
        initialization: Option<WorktreeInit>,
    ) -> Result<SetupWaiter, String> {
        let Some(root) = repo_root(repo_dir.trim()) else {
            return Err(
                "That workspace is not a Git repository, so a worktree cannot be created.".to_owned(),
            );
        };
        let branch = branch.trim().to_owned();
        if branch.is_empty() {
            return Err("A new worktree needs a branch name.".to_owned());
        }
        if branch.starts_with('-') || branch.chars().any(|c| c.is_control()) {
            return Err("A worktree branch name cannot start with '-' or contain control characters.".to_owned());
        }
        let base_ref = base_ref.trim().to_owned();
        if base_ref.starts_with('-') || base_ref.chars().any(|c| c.is_control()) {
            return Err("A worktree base ref cannot start with '-' or contain control characters.".to_owned());
        }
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

        let sequence = self.sequence.fetch_add(1, Ordering::Relaxed) + 1;
        let started_at = now_ms() as i64;
        let (sender, outcome) = mpsc::channel();
        let publish = SetupPublisher::clone(&self.publisher);
        let queue = events::EventQueue::clone(&self.events);
        let thread_id = thread_id.to_owned();

        // One function fans one snapshot out to both routes, so the daemon's store
        // and the GUI's queue can never be handed two different pictures of a setup.
        fan_out(
            &publish,
            &queue,
            &setup(
                &thread_id,
                sequence,
                SetupPhase::Running,
                started_at,
                &branch,
                &base_ref,
                initial_stages(should_fetch, initialization.is_some()),
                None,
                None,
            ),
        );

        let result = thread::Builder::new()
            .name("nexo-worktree-setup".to_owned())
            .spawn(move || {
                let git_deadline = Instant::now() + GIT_SETUP_BUDGET;
                let mut stages = initial_stages(should_fetch, initialization.is_some());
                // A terminal snapshot is also the answer to whoever started the
                // setup, so both go out from the same call: nobody is told the
                // checkout is ready by a route the others did not see.
                let report = |phase: SetupPhase,
                              stages: Vec<SetupStage>,
                              worktree_path: Option<String>,
                              error: Option<String>| {
                    fan_out(
                        &publish,
                        &queue,
                        &setup(
                            &thread_id,
                            sequence,
                            phase,
                            started_at,
                            &branch,
                            &base_ref,
                            stages,
                            worktree_path.clone(),
                            error.clone(),
                        ),
                    );
                    if phase == SetupPhase::Running {
                        return;
                    }
                    let _ = sender.send(match worktree_path {
                        Some(path) => Ok(SetupOutcome { path, initialization_error: error }),
                        None => Err(error.unwrap_or_else(|| "the worktree finished without a path".to_owned())),
                    });
                };
                // fetch: start from the base branch's remote tip when asked, so a
                // new checkout does not begin from a stale local branch.
                let mut start_ref = base_ref.clone();
                if should_fetch {
                    match git_run_until(&root, &["fetch", "--quiet", "--", "origin", &base_ref], git_deadline) {
                        Ok(_) => {
                            if let Ok(sha) = git_run_until(&root, &["rev-parse", "FETCH_HEAD"], git_deadline)
                                && !sha.is_empty()
                            {
                                start_ref = sha;
                            }
                            stages[0] = stage("fetch", SetupStageStatus::Done, None);
                        }
                        Err(detail) => {
                            stages[0] =
                                stage("fetch", SetupStageStatus::Warning, Some(stage_detail(&detail)))
                        }
                    }
                    report(SetupPhase::Running, stages.clone(), None, None);
                }

                // checkout: a new branch at the start point, or the branch itself
                // when it already exists.
                stages[1] = stage("checkout", SetupStageStatus::Running, None);
                report(SetupPhase::Running, stages.clone(), None, None);
                let exists = git_run_until(
                    &root,
                    &["rev-parse", "--verify", &format!("refs/heads/{branch}")],
                    git_deadline,
                )
                .is_ok();
                let checkout = if exists {
                    git_run_until(&root, &["worktree", "add", "--", &path, &branch], git_deadline)
                } else {
                    git_run_until(
                        &root,
                        &["worktree", "add", "-b", &branch, "--", &path, &start_ref],
                        git_deadline,
                    )
                };
                if let Err(detail) = checkout {
                    let reason = stage_detail(&detail);
                    stages[1] = stage("checkout", SetupStageStatus::Failed, Some(reason.clone()));
                    report(SetupPhase::Failed, stages, None, Some(reason));
                    return;
                }
                stages[1] = stage("checkout", SetupStageStatus::Done, None);
                report(SetupPhase::Running, stages.clone(), Some(path.clone()), None);

                if let Some(initialization) = initialization {
                    stages[2] = stage("setup-script", SetupStageStatus::Running, Some(initialization.script.name.clone()));
                    report(SetupPhase::Running, stages.clone(), Some(path.clone()), None);
                    match initialization.runner.run(Path::new(&path), &initialization.script.command, &initialization.path) {
                        Ok(output) if output.exit_code == Some(0) => {
                            stages[2] = stage("setup-script", SetupStageStatus::Done, Some(initialization.script.name));
                        }
                        outcome => {
                            let detail = match outcome {
                                Ok(output) => {
                                    let tail = output.output.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("");
                                    let status = output.exit_code.map_or_else(|| "stopped by a signal".to_owned(), |code| format!("exited with code {code}"));
                                    format!("{} {status}. {}", initialization.script.name, stage_detail(tail))
                                }
                                Err(error) => error,
                            };
                            stages[2] = stage("setup-script", SetupStageStatus::Failed, Some(detail.clone()));
                            stages[3] = stage("agent", SetupStageStatus::Skipped, None);
                            report(SetupPhase::Failed, stages, Some(path), Some(detail));
                            return;
                        }
                    }
                }

                // agent: the app resumes this thread's session in the new checkout.
                let agent = stages.len() - 1;
                stages[agent] = stage("agent", SetupStageStatus::Running, None);
                report(SetupPhase::Running, stages.clone(), Some(path.clone()), None);
                stages[agent] = stage("agent", SetupStageStatus::Done, None);
                report(SetupPhase::Done, stages, Some(path), None);
            });
        match result {
            Ok(_) => Ok(SetupWaiter { outcome }),
            Err(error) => Err(format!("Could not start the worktree setup: {error}")),
        }
    }

    /// The branch a checkout has checked out, as Git names it.
    ///
    /// Asked of the checkout rather than read out of [`Self::probe`], whose rows
    /// shorten a branch to its last segment for a menu: a thread's row has to hold
    /// the name Git itself would use, and a detached checkout has no name to hold.
    pub fn worktree_branch(&self, path: &str) -> Option<String> {
        git_run(path.trim(), &["rev-parse", "--abbrev-ref", "HEAD"])
            .ok()
            .filter(|name| name != "HEAD")
            .filter(|name| !name.is_empty())
    }

    /// Removes one managed checkout. The caller decides when a worktree is
    /// orphaned, as T3 Code does: only the last thread on a path may delete it.
    pub fn remove_worktree(&self, repo_dir: &str, path: &str) -> Result<(), String> {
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
}

/// Builds one whole setup snapshot. `sequence` and `started_at_ms` belong to the
/// setup, not to the snapshot, so every one of them carries the same pair;
/// `ended_at_ms` is set only once the setup stops running.
#[must_use]
#[allow(clippy::too_many_arguments)]
fn setup(
    thread_id: &str,
    sequence: u64,
    phase: SetupPhase,
    started_at_ms: i64,
    branch: &str,
    base_ref: &str,
    stages: Vec<SetupStage>,
    worktree_path: Option<String>,
    error: Option<String>,
) -> WorktreeSetup {
    WorktreeSetup {
        thread_id: thread_id.to_owned(),
        sequence,
        phase,
        started_at_ms,
        ended_at_ms: (phase != SetupPhase::Running).then(|| now_ms() as i64),
        branch: branch.to_owned(),
        base_ref: base_ref.to_owned(),
        worktree_path,
        stages,
        error,
        // The store stamps this as it appends, as it does for every entity.
        through_seq: Seq::ZERO,
    }
}

/// Hands one snapshot to both routes it has: the publisher (the daemon appends it
/// to the store, so a subscriber that joined mid-checkout still sees every stage)
/// and the GUI's poll queue, which reads the same fields under a `type` tag.
fn fan_out(publish: &SetupPublisher, queue: &EventQueue, snapshot: &WorktreeSetup) {
    publish(snapshot.clone());
    let mut record = serde_json::to_value(snapshot).unwrap_or(Value::Null);
    if let Some(object) = record.as_object_mut() {
        object.insert("type".to_owned(), json!("worktree_setup"));
    }
    events::push(queue, record);
}

/// Runs one git command and returns its stdout, or git's own stderr as the error.
fn git_run(cwd: &str, args: &[&str]) -> Result<String, String> {
    git_run_until(cwd, args, Instant::now() + GIT_COMMAND_TIMEOUT)
}

/// Runs one git command with a deadline and without interactive prompts. The
/// command is killed (with its children, on Unix via its process group) at the
/// deadline, so a hung fetch or credential prompt cannot wedge a worktree setup.
fn git_run_until(cwd: &str, args: &[&str], deadline: Instant) -> Result<String, String> {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(cwd)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never");
    let captured = crate::process::capture(&mut command, 1024 * 1024, deadline, true)
        .map_err(|error| format!("Could not run git: {error}"))?;
    if captured.status.success() {
        return Ok(String::from_utf8_lossy(&captured.stdout).trim().to_owned());
    }
    let detail = String::from_utf8_lossy(&captured.stderr).trim().to_owned();
    if detail.is_empty() {
        Err(format!(
            "git {} failed ({})",
            args.first().copied().unwrap_or("command"),
            captured.status
        ))
    } else {
        Err(detail)
    }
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
fn stage(id: &str, status: SetupStageStatus, detail: Option<String>) -> SetupStage {
    SetupStage {
        id: id.to_owned(),
        status,
        detail,
    }
}

fn initial_stages(should_fetch: bool, initialize: bool) -> Vec<SetupStage> {
    let mut stages = vec![
        stage(
            "fetch",
            if should_fetch {
                SetupStageStatus::Running
            } else {
                SetupStageStatus::Skipped
            },
            None,
        ),
        stage("checkout", SetupStageStatus::Pending, None),
    ];
    if initialize {
        stages.push(stage("setup-script", SetupStageStatus::Pending, None));
    }
    stages.push(stage("agent", SetupStageStatus::Pending, None));
    stages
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
    use std::sync::{Arc, Mutex};

    /// The phase a poll record names, so the two routes can be compared as the
    /// same type rather than as a string against an enum.
    fn phase_named(name: &str) -> SetupPhase {
        match name {
            "running" => SetupPhase::Running,
            "done" => SetupPhase::Done,
            "failed" => SetupPhase::Failed,
            other => panic!("unknown setup phase {other:?}"),
        }
    }

    fn stage_by_id<'a>(stages: &'a [SetupStage], id: &str) -> &'a SetupStage {
        stages
            .iter()
            .find(|stage| stage.id == id)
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
        let stages = initial_stages(false, false);
        assert_eq!(stage_by_id(&stages, "fetch").status, SetupStageStatus::Skipped);
        assert_eq!(stage_by_id(&stages, "checkout").status, SetupStageStatus::Pending);
        assert_eq!(stage_by_id(&stages, "agent").status, SetupStageStatus::Pending);
        assert_eq!(
            stage_by_id(&initial_stages(true, false), "fetch").status,
            SetupStageStatus::Running
        );
    }

    /// A real repository in a temporary folder: the stage sequence a thread sees
    /// while its checkout is created — on **both** routes a snapshot travels, the
    /// publisher a daemon appends to its store and the poll queue the GUI reads —
    /// and the checkout itself afterwards.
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

        let published: Arc<Mutex<Vec<WorktreeSetup>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&published);
        let mut service = WorkspaceService::with_worktrees_dir(&worktrees)
            .with_publisher(Arc::new(move |setup| sink.lock().unwrap().push(setup)));
        let probe = service.probe(repo.to_str().unwrap());
        assert_eq!(probe["isGitRepo"], json!(true));
        assert_eq!(probe["branch"], json!("main"));
        assert_eq!(probe["hasOrigin"], json!(false));
        assert_eq!(probe["worktreesDir"], json!(worktrees.to_string_lossy()));

        // Waiting for the outcome must not be how progress is read: the snapshots
        // have to reach both routes while the checkout is being made.
        let waiter = service
            .create_worktree(repo.to_str().unwrap(), "main", "feature/login", false, "thread-1", None)
            .expect("the setup started");

        let mut polled: Vec<Value> = Vec::new();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        loop {
            polled.extend(service.poll());
            if polled
                .iter()
                .any(|event| event["phase"] == json!("done"))
            {
                break;
            }
            if std::time::Instant::now() > deadline {
                panic!("the setup never finished: {polled:?}");
            }
            thread::sleep(std::time::Duration::from_millis(20));
        }
        let path = waiter
            .wait(std::time::Duration::from_secs(20))
            .expect("the setup answered");

        let published = published.lock().unwrap();
        assert!(
            !published.is_empty(),
            "the publisher saw nothing, so a daemon would have no progress to store"
        );
        // Both routes carry the same snapshots, in the same order.
        let published_phases: Vec<SetupPhase> =
            published.iter().map(|setup| setup.phase).collect();
        let polled_phases: Vec<SetupPhase> = polled
            .iter()
            .map(|event| phase_named(event["phase"].as_str().unwrap_or("?")))
            .collect();
        assert_eq!(
            published_phases, polled_phases,
            "one setup told two different stories"
        );

        let last = published.last().expect("at least one snapshot");
        assert_eq!(last.thread_id, "thread-1");
        assert_eq!(last.branch, "feature/login");
        assert_eq!(last.base_ref, "main");
        assert_eq!(stage_by_id(&last.stages, "fetch").status, SetupStageStatus::Skipped);
        assert_eq!(stage_by_id(&last.stages, "checkout").status, SetupStageStatus::Done);
        assert_eq!(stage_by_id(&last.stages, "agent").status, SetupStageStatus::Done);
        assert!(last.ended_at_ms.is_some(), "a finished setup names when it ended");

        let path = path.path;
        assert!(PathBuf::from(&path).join("file").is_file(), "the checkout holds the tree");
        assert!(path.starts_with(worktrees.join("repo").to_str().unwrap()));

        // Every snapshot carried the whole picture, in one sequence.
        assert!(published.iter().all(|setup| setup.sequence == 1));
        assert!(polled.iter().all(|event| event["sequence"] == json!(1)));
        assert!(published.iter().all(|setup| setup.stages.len() == 3));
        assert!(
            published.iter().all(|setup| setup.started_at_ms == published[0].started_at_ms),
            "a setup keeps the clock it started on"
        );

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
        let service = WorkspaceService::new();
        let missing = std::env::temp_dir().join(format!("nexo-not-a-repo-{}", std::process::id()));
        assert_eq!(
            service
                .create_worktree(missing.to_str().unwrap(), "main", "x", false, "t", None)
                .err(),
            Some(
                "That workspace is not a Git repository, so a worktree cannot be created."
                    .to_owned()
            ),
            "refusing must not have started a setup either"
        );

        let service = WorkspaceService::new();
        let error = service
            .create_worktree(".", "main", "  ", false, "t", None)
            .err()
            .unwrap();
        assert_eq!(error, "A new worktree needs a branch name.");
    }

    #[test]
    fn the_repository_itself_is_never_a_worktree_to_remove() {
        let service = WorkspaceService::new();
        assert_eq!(
            service.remove_worktree(".", "").err(),
            Some("That thread has no managed worktree to remove.".to_owned())
        );
    }

    /// A checkout git refuses has to fail the setup out loud. A client watching
    /// the stages needs to be told it stopped, and why, rather than being left
    /// with a stage that never finishes.
    #[test]
    fn a_checkout_git_refuses_fails_the_setup_and_says_why() {
        let scratch =
            std::env::temp_dir().join(format!("nexo-worktree-fail-{}", std::process::id()));
        let repo = scratch.join("repo");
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
            assert!(output.status.success(), "git {args:?} failed");
        };
        // A repository with no commit: nothing for a new branch to start at.
        git(&["init", "-q", "-b", "main"]);

        let published: Arc<Mutex<Vec<WorktreeSetup>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&published);
        let service = WorkspaceService::with_worktrees_dir(scratch.join("worktrees"))
            .with_publisher(Arc::new(move |setup| sink.lock().unwrap().push(setup)));
        let waiter = service
            .create_worktree(repo.to_str().unwrap(), "main", "feature/broken", false, "thread-9", None)
            .expect("the setup started");

        let reason = waiter
            .wait(Duration::from_secs(20))
            .expect_err("git had nothing to branch from");
        assert!(!reason.is_empty(), "the reason is git's, not a placeholder");

        let published = published.lock().unwrap();
        let last = published.last().expect("a snapshot of the failure");
        assert_eq!(last.phase, SetupPhase::Failed);
        assert_eq!(last.error.as_deref(), Some(reason.as_str()));
        assert_eq!(
            stage_by_id(&last.stages, "checkout").status,
            SetupStageStatus::Failed
        );
        assert!(stage_by_id(&last.stages, "checkout").detail.is_some());
        assert!(last.worktree_path.is_none(), "nothing was checked out");
        assert!(last.ended_at_ms.is_some());

        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn a_hung_git_command_is_stopped_at_its_deadline() {
        let scratch = std::env::temp_dir().join(format!("nexo-git-timeout-{}", std::process::id()));
        std::fs::create_dir_all(&scratch).unwrap();
        let started = Instant::now();
        let error = git_run_until(
            scratch.to_str().unwrap(),
            &["-c", "alias.hang=!sleep 30", "hang"],
            Instant::now() + Duration::from_millis(150),
        )
        .expect_err("a hanging git command must time out");
        assert!(started.elapsed() < Duration::from_secs(5), "stopped promptly: {error}");
        assert!(error.contains("timed out") || error.contains("Could not run git"), "{error}");
        // Git must never wait for a credential prompt from the daemon.
        let prompt = git_run_until(
            scratch.to_str().unwrap(),
            &["-c", "alias.showenv=!printf %s \"$GIT_TERMINAL_PROMPT\"", "showenv"],
            Instant::now() + Duration::from_secs(5),
        )
        .expect("env alias runs");
        assert_eq!(prompt, "0");
        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn create_worktree_refuses_option_like_base_ref_and_branch() {
        let scratch = std::env::temp_dir().join(format!("nexo-git-inject-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        let repo = scratch.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let init = Command::new("git")
            .args(["init", "--quiet"])
            .current_dir(&repo)
            .status()
            .unwrap();
        assert!(init.success());

        let service = WorkspaceService::with_worktrees_dir(scratch.join("worktrees"));
        let err_base = service
            .create_worktree(
                repo.to_str().unwrap(),
                "--upload-pack=touch /tmp/pwned",
                "feature/ok",
                true,
                "thread-inject-1",
                None,
            )
            .err()
            .expect("leading dash in base_ref must be rejected");
        assert!(err_base.contains("base ref"), "{err_base}");

        let err_branch = service
            .create_worktree(
                repo.to_str().unwrap(),
                "main",
                "-evil-flag",
                false,
                "thread-inject-2",
                None,
            )
            .err()
            .expect("leading dash in branch must be rejected");
        assert!(err_branch.contains("branch"), "{err_branch}");

        let _ = std::fs::remove_dir_all(&scratch);
    }
}
