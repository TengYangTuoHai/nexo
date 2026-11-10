use nsh_core::prelude::*;
#[cfg(not(target_arch = "wasm32"))]
use serde_json::{json, Value};
#[cfg(not(target_arch = "wasm32"))]
use std::collections::VecDeque;
#[cfg(not(target_arch = "wasm32"))]
use std::io::{BufRead, BufReader, Write};
#[cfg(not(target_arch = "wasm32"))]
use std::path::PathBuf;
#[cfg(not(target_arch = "wasm32"))]
use std::process::{Child, ChildStdin, Command, Stdio};
#[cfg(not(target_arch = "wasm32"))]
use std::sync::{Arc, Mutex};
#[cfg(not(target_arch = "wasm32"))]
use std::thread;

#[cfg(not(target_arch = "wasm32"))]
const MAX_QUEUED_EVENTS: usize = 2_000;

#[cfg(not(target_arch = "wasm32"))]
type EventQueue = Arc<Mutex<VecDeque<Value>>>;

#[native_module("nexo/native")]
fn native(registry: &mut Registry) {
    registry.class::<PiSession>();
    registry.class::<Workspace>();
}

/// A local Pi RPC session, driven by the app's TSX interface.
#[cfg(not(target_arch = "wasm32"))]
#[class]
pub struct PiSession {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    events: EventQueue,
    next_request: u64,
    directory: String,
    /// Identifies one Pi process: the reader thread stamps it, with a per-process
    /// `seq`, onto every event so the app's durable log can order and dedupe them.
    epoch: String,
}

#[cfg(not(target_arch = "wasm32"))]
#[class]
impl PiSession {
    /// Creates a session controller without starting Pi.
    pub fn new() -> Self {
        Self {
            child: None,
            stdin: None,
            events: Arc::new(Mutex::new(VecDeque::new())),
            next_request: 1,
            epoch: String::new(),
            directory: std::env::current_dir()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_default(),
        }
    }

    /// The workspace directory used by Pi.
    #[getter]
    pub fn directory(&self) -> String {
        self.directory.clone()
    }

    /// The id of the current Pi process generation; empty before Pi is started.
    #[getter]
    pub fn epoch(&self) -> String {
        self.epoch.clone()
    }

    /// Starts `pi --mode rpc` in the current workspace and probes its state.
    /// Returns an empty string on success, or a user-readable error.
    pub fn start(&mut self) -> String {
        let cwd = match std::env::current_dir() {
            Ok(path) => path,
            Err(error) => return format!("Could not find the workspace directory: {error}"),
        };
        self.spawn_at(cwd)
    }

    /// Points Pi at another checkout, as T3 Code's per-thread workspace does:
    /// a thread in a worktree runs its own Pi process, because Pi's RPC has no
    /// way to move a running process to a new working directory. Already there,
    /// this is a no-op; otherwise the process restarts and the app resumes the
    /// thread's session file on the new stream, whose events carry a new epoch.
    pub fn open_for(&mut self, directory: String) -> String {
        let requested = directory.trim();
        let cwd = if requested.is_empty() {
            match std::env::current_dir() {
                Ok(path) => path,
                Err(error) => return format!("Could not find the workspace directory: {error}"),
            }
        } else {
            PathBuf::from(requested)
        };
        if !cwd.is_dir() {
            return format!(
                "That thread's workspace is gone: {}",
                cwd.to_string_lossy()
            );
        }
        if self.child.is_some() && self.directory == cwd.to_string_lossy() {
            return String::new();
        }
        self.spawn_at(cwd)
    }

    /// Whether a Pi process is currently running.
    #[getter]
    pub fn running(&self) -> bool {
        self.child.is_some()
    }

    /// Restarts the Pi RPC process with `cwd` as its working directory.
    fn spawn_at(&mut self, cwd: PathBuf) -> String {
        self.stop_process();
        if let Ok(mut events) = self.events.lock() {
            events.clear();
        }

        self.directory = cwd.to_string_lossy().into_owned();

        let binary = std::env::var("PI_BINARY").unwrap_or_else(|_| "pi".to_owned());
        let mut child = match Command::new(&binary)
            .arg("--mode")
            .arg("rpc")
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
        {
            Ok(child) => child,
            Err(error) => {
                return format!(
                    "Could not start Pi using `{binary}`: {error}. Install @earendil-works/pi-coding-agent or set PI_BINARY."
                )
            }
        };

        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return "Pi did not provide an RPC output stream.".to_owned();
        };
        let Some(stderr) = child.stderr.take() else {
            let _ = child.kill();
            return "Pi did not provide an error output stream.".to_owned();
        };
        let child_pid = child.id();
        self.stdin = child.stdin.take();
        self.child = Some(child);

        let event_queue = Arc::clone(&self.events);
        let epoch = format!(
            "{}-{}",
            child_pid,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|since| since.as_millis())
                .unwrap_or(0)
        );
        self.epoch = epoch.clone();
        let _ = thread::Builder::new()
            .name("nexo-pi-rpc-reader".to_owned())
            .spawn(move || {
                let mut seq: u64 = 0;
                for line in BufReader::new(stdout).lines() {
                    match line {
                        Ok(line) if line.len() <= 8 * 1024 * 1024 => {
                            match serde_json::from_str::<Value>(&line) {
                                Ok(mut event) if event.is_object() => {
                                    seq += 1;
                                    if let Some(object) = event.as_object_mut() {
                                        object.insert("seq".to_owned(), json!(seq));
                                        object.insert("epoch".to_owned(), json!(epoch));
                                    }
                                    push_event(&event_queue, event);
                                }
                                _ => push_event(
                                    &event_queue,
                                    json!({
                                        "type": "bridge_error",
                                        "error": "Pi returned an invalid RPC record."
                                    }),
                                ),
                            }
                        }
                        Ok(_) => push_event(
                            &event_queue,
                            json!({
                                "type": "bridge_error",
                                "error": "Pi returned an RPC record larger than 8 MiB."
                            }),
                        ),
                        Err(error) => {
                            push_event(
                                &event_queue,
                                json!({
                                    "type": "bridge_error",
                                    "error": format!("Could not read Pi's RPC stream: {error}")
                                }),
                            );
                            break;
                        }
                    }
                }
                push_event(
                    &event_queue,
                    json!({ "type": "process_exit", "epoch": epoch, "seq": seq + 1 }),
                );
            });

        // Drain stderr so a verbose Pi process cannot block on a full pipe.
        let _ = thread::Builder::new()
            .name("nexo-pi-stderr".to_owned())
            .spawn(move || {
                for line in BufReader::new(stderr).lines() {
                    if line.is_err() {
                        break;
                    }
                }
            });

        match self.write_rpc(json!({ "type": "get_state" })) {
            Ok(()) => String::new(),
            Err(error) => {
                self.stop_process();
                error
            }
        }
    }

    /// Sends a prompt to Pi. Prompts are sent only while the UI is idle.
    pub fn send(&mut self, message: String) -> String {
        if message.trim().is_empty() {
            return "Enter a message first.".to_owned();
        }
        self.write_rpc(json!({ "type": "prompt", "message": message }))
            .err()
            .unwrap_or_default()
    }

    /// Starts a new native Pi session in the current workspace.
    pub fn new_session(&mut self) -> String {
        self.write_rpc(json!({ "type": "new_session" }))
            .err()
            .unwrap_or_default()
    }

    /// Resumes a stored Pi session by its `.jsonl` path. The transcript is read
    /// with a following `get_messages` on the same event stream.
    pub fn switch_session(&mut self, path: String) -> String {
        if path.trim().is_empty() {
            return "That thread has no Pi session file to resume.".to_owned();
        }
        self.write_rpc(json!({ "type": "switch_session", "sessionPath": path }))
            .err()
            .unwrap_or_default()
    }

    /// Names the active Pi session, so Pi itself stores the thread title.
    pub fn set_session_name(&mut self, name: String) -> String {
        self.write_rpc(json!({ "type": "set_session_name", "name": name }))
            .err()
            .unwrap_or_default()
    }

    /// Asks Pi for the active session's messages; the answer comes back on the
    /// event stream as a `get_messages` response.
    pub fn get_messages(&mut self) -> String {
        self.write_rpc(json!({ "type": "get_messages" }))
            .err()
            .unwrap_or_default()
    }

    /// Asks Pi for its current state again; the answer arrives as a `get_state`
    /// response, which is how the app learns a session's file and id.
    pub fn refresh_state(&mut self) -> String {
        self.write_rpc(json!({ "type": "get_state" }))
            .err()
            .unwrap_or_default()
    }

    /// Asks Pi for every model it has configured. The answer comes back on the
    /// event stream as a `get_available_models` response, so opening the model
    /// picker never waits on Pi on the UI thread.
    pub fn available_models(&mut self) -> String {
        self.write_rpc(json!({ "type": "get_available_models" }))
            .err()
            .unwrap_or_default()
    }

    /// Points the session at one of Pi's models. The thread's shell follows
    /// Pi's own `set_model` response rather than a guess made here.
    pub fn set_model(&mut self, provider: String, model_id: String) -> String {
        if provider.trim().is_empty() || model_id.trim().is_empty() {
            return "That model carries no provider and id to send.".to_owned();
        }
        self.write_rpc(json!({
            "type": "set_model",
            "provider": provider,
            "modelId": model_id,
        }))
        .err()
        .unwrap_or_default()
    }

    /// Asks Pi which thinking levels the current model supports; the answer
    /// arrives as a `get_available_thinking_levels` response.
    pub fn available_thinking_levels(&mut self) -> String {
        self.write_rpc(json!({ "type": "get_available_thinking_levels" }))
            .err()
            .unwrap_or_default()
    }

    /// Sets the session's thinking level. Pi answers with success alone, so the
    /// app re-reads `get_state` for the level the session settled on.
    pub fn set_thinking_level(&mut self, level: String) -> String {
        if level.trim().is_empty() {
            return "That thinking level is empty.".to_owned();
        }
        self.write_rpc(json!({ "type": "set_thinking_level", "level": level }))
            .err()
            .unwrap_or_default()
    }

    /// Stops the current Pi turn and leaves the RPC process available.
    pub fn abort(&mut self) -> String {
        self.write_rpc(json!({ "type": "abort" }))
            .err()
            .unwrap_or_default()
    }

    /// Queues a message into the running turn: Pi delivers it after the current
    /// assistant turn finishes its tool calls. Mirrors T3 Code's steer, which
    /// sends `prompt` with `streamingBehavior: "steer"`.
    pub fn steer(&mut self, message: String) -> String {
        if message.trim().is_empty() {
            return "Enter a message first.".to_owned();
        }
        self.write_rpc(json!({
            "type": "prompt",
            "message": message,
            "streamingBehavior": "steer",
        }))
        .err()
        .unwrap_or_default()
    }

    /// Queues a message for after the agent finishes the whole run.
    pub fn follow_up(&mut self, message: String) -> String {
        if message.trim().is_empty() {
            return "Enter a message first.".to_owned();
        }
        self.write_rpc(json!({ "type": "follow_up", "message": message }))
            .err()
            .unwrap_or_default()
    }

    /// Puts a message back in Pi's steering queue without starting anything: Pi's
    /// own `steer` command queues even while idle, unlike `prompt` with
    /// `streamingBehavior: "steer"`, which starts a run. Re-sending an edited
    /// queue uses this, so a rewrite cannot invent a turn.
    pub fn queue_steer(&mut self, message: String) -> String {
        if message.trim().is_empty() {
            return "Enter a message first.".to_owned();
        }
        self.write_rpc(json!({ "type": "steer", "message": message }))
            .err()
            .unwrap_or_default()
    }

    /// Drops Pi's queued steering and follow-up messages, as T3 Code does before
    /// an abort so a Stop does not leave the next turn primed.
    pub fn clear_queue(&mut self) -> String {
        self.write_rpc(json!({ "type": "clear_queue" }))
            .err()
            .unwrap_or_default()
    }

    /// Returns pending Pi RPC events as a JSON array.
    pub fn poll(&mut self) -> String {
        let mut batch = Vec::new();
        if let Ok(mut events) = self.events.lock() {
            while let Some(event) = events.pop_front() {
                batch.push(event);
            }
        }
        serde_json::to_string(&batch).unwrap_or_else(|_| "[]".to_owned())
    }

    /// Stops the Pi subprocess and releases its pipes.
    pub fn shutdown(&mut self) {
        self.stop_process();
    }

    fn write_rpc(&mut self, mut record: Value) -> Result<(), String> {
        let Some(object) = record.as_object_mut() else {
            return Err("The Pi RPC command was not an object.".to_owned());
        };
        object.insert(
            "id".to_owned(),
            Value::String(format!("nexo-{}", self.next_request)),
        );
        self.next_request = self.next_request.wrapping_add(1);

        let input = self
            .stdin
            .as_mut()
            .ok_or_else(|| "Pi is not running yet.".to_owned())?;
        let line = serde_json::to_string(&record)
            .map_err(|error| format!("Could not encode the Pi RPC command: {error}"))?;
        writeln!(input, "{line}").map_err(|error| format!("Could not send a command to Pi: {error}"))?;
        input
            .flush()
            .map_err(|error| format!("Could not flush a command to Pi: {error}"))
    }

    fn stop_process(&mut self) {
        self.stdin.take();
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Drop for PiSession {
    fn drop(&mut self) {
        self.stop_process();
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn push_event(queue: &EventQueue, event: Value) {
    if let Ok(mut events) = queue.lock() {
        while events.len() >= MAX_QUEUED_EVENTS {
            events.pop_front();
        }
        events.push_back(event);
    }
}

/* ------------------------------------------------------------------ git ---- */

/// Runs one git command and returns its stdout, or git's own stderr as the error.
#[cfg(not(target_arch = "wasm32"))]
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
#[cfg(not(target_arch = "wasm32"))]
fn repo_root(directory: &str) -> Option<String> {
    git_run(directory, &["rev-parse", "--show-toplevel"])
        .ok()
        .filter(|root| !root.is_empty())
}

/// Where nexo keeps its managed checkouts, mirroring T3 Code's server-owned
/// `worktrees/` folder rather than a directory inside the repository.
#[cfg(not(target_arch = "wasm32"))]
fn worktrees_directory() -> String {
    if let Ok(custom) = std::env::var("NEXO_WORKTREES_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_owned());
    PathBuf::from(home).join(".nexo").join("worktrees").to_string_lossy().into_owned()
}

/// FNV-1a, enough to keep two checkouts of same-named branches apart.
#[cfg(not(target_arch = "wasm32"))]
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
#[cfg(not(target_arch = "wasm32"))]
fn managed_worktree_path(root: &str, branch: &str, common_dir: &str) -> String {
    let repo_name = PathBuf::from(root)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "repo".to_owned());
    let slug: String = branch.chars().map(|c| if c == '/' { '-' } else { c }).collect();
    let slug: String = slug.chars().take(23).collect();
    let hash = format!("{:016x}", fnv1a64(&format!("{common_dir}\u{0}{branch}")));
    PathBuf::from(worktrees_directory())
        .join(repo_name)
        .join(format!("{slug}-{hash}"))
        .to_string_lossy()
        .into_owned()
}

/// `git worktree list --porcelain` into `{path, branch}` rows.
#[cfg(not(target_arch = "wasm32"))]
fn list_worktrees(root: &str) -> Vec<Value> {
    let Ok(text) = git_run(root, &["worktree", "list", "--porcelain"]) else {
        return Vec::new();
    };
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
#[cfg(not(target_arch = "wasm32"))]
fn stage(id: &str, status: &str, detail: Option<String>) -> Value {
    json!({ "id": id, "status": status, "detail": detail })
}

#[cfg(not(target_arch = "wasm32"))]
fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_millis() as f64)
        .unwrap_or(0.0)
}

/// nexo has no project setup scripts yet, so it runs T3 Code's three stages that
/// mean something here: fetch, checkout, agent. A repository with no remote skips
/// the fetch rather than failing it, as T3 Code's `shouldFetch` does.
#[cfg(not(target_arch = "wasm32"))]
fn initial_stages(should_fetch: bool) -> Vec<Value> {
    vec![
        stage("fetch", if should_fetch { "running" } else { "skipped" }, None),
        stage("checkout", "pending", None),
        stage("agent", "pending", None),
    ]
}

/// Git's stderr in the one line a stage row can show: T3 Code clamps a stage's
/// detail to 200 characters, and a multi-line fatal reads as noise.
#[cfg(not(target_arch = "wasm32"))]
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

/// Publishes one whole setup snapshot, the way T3 Code's tracker republishes the
/// snapshot rather than deltas, so a late subscriber still sees every stage.
#[cfg(not(target_arch = "wasm32"))]
#[allow(clippy::too_many_arguments)]
fn publish_setup(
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
    push_event(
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

/// A thread's git workspace: what checkout it runs in, and the managed
/// worktrees nexo can create, list and remove. Progress arrives as events, so a
/// long checkout never blocks the UI, the way T3 Code's setup tracker streams
/// stages instead of returning once at the end.
#[cfg(not(target_arch = "wasm32"))]
#[class]
pub struct Workspace {
    events: EventQueue,
    sequence: u64,
}

#[cfg(not(target_arch = "wasm32"))]
#[class]
impl Workspace {
    /// Creates a workspace controller; it runs git against the app's own checkout.
    pub fn new() -> Self {
        Self {
            events: Arc::new(Mutex::new(VecDeque::new())),
            sequence: 0,
        }
    }

    /// Describes the workspace of `directory` as JSON: repository root, current
    /// branch, remote, and the checkouts already registered for it.
    pub fn probe(&mut self, directory: String) -> String {
        let directory = directory.trim().to_owned();
        let directory = if directory.is_empty() {
            std::env::current_dir()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_default()
        } else {
            directory
        };
        let Some(root) = repo_root(&directory) else {
            return serde_json::to_string(&json!({
                "isGitRepo": false,
                "repoRoot": directory,
                "branch": null,
                "hasOrigin": false,
                "worktreesDir": worktrees_directory(),
                "worktrees": [],
            }))
            .unwrap_or_else(|_| "{}".to_owned());
        };
        let branch = git_run(&root, &["rev-parse", "--abbrev-ref", "HEAD"])
            .ok()
            .filter(|name| name != "HEAD")
            .filter(|name| !name.is_empty());
        let has_origin = git_run(&root, &["remote", "get-url", "origin"]).is_ok();
        let payload = json!({
            "isGitRepo": true,
            "repoRoot": root.clone(),
            "branch": branch,
            "hasOrigin": has_origin,
            "worktreesDir": worktrees_directory(),
            "worktrees": list_worktrees(&root),
        });
        serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_owned())
    }

    /// Local branch names, for the base-branch picker.
    pub fn branches(&mut self, directory: String) -> String {
        let Some(root) = repo_root(directory.trim()).or_else(|| {
            std::env::current_dir()
                .ok()
                .and_then(|path| repo_root(&path.to_string_lossy()))
        }) else {
            return "[]".to_owned();
        };
        let names = git_run(&root, &["branch", "--format=%(refname:short)"])
            .unwrap_or_default()
            .lines()
            .map(|line| line.trim())
            .filter(|line| !line.is_empty())
            .map(|line| json!(line))
            .collect::<Vec<Value>>();
        serde_json::to_string(&names).unwrap_or_else(|_| "[]".to_owned())
    }

    /// Creates a worktree of `repo_dir` for `branch`, off `base_ref`, in the
    /// background. Progress is reported as `worktree_setup` events carrying the
    /// whole snapshot, the way T3 Code's setup tracker publishes one.
    pub fn create_worktree(
        &mut self,
        repo_dir: String,
        base_ref: String,
        branch: String,
        start_from_origin: bool,
        thread_id: String,
    ) -> String {
        let Some(root) = repo_root(repo_dir.trim()) else {
            return "That workspace is not a Git repository, so a worktree cannot be created.".to_owned();
        };
        let branch = branch.trim().to_owned();
        if branch.is_empty() {
            return "A new worktree needs a branch name.".to_owned();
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
        let path = managed_worktree_path(&root, &branch, &common_dir);
        let should_fetch = start_from_origin
            && git_run(&root, &["remote", "get-url", "origin"]).is_ok();

        self.sequence += 1;
        let sequence = self.sequence;
        let started_at = now_ms();
        publish_setup(
            &self.events,
            &thread_id,
            sequence,
            started_at,
            "running",
            initial_stages(should_fetch),
            None,
            None,
            &branch,
            &base_ref,
        );

        let queue = Arc::clone(&self.events);
        let result = thread::Builder::new()
            .name("nexo-worktree-setup".to_owned())
            .spawn(move || {
                let publish = |phase: &str,
                               stages: Vec<Value>,
                               worktree_path: Option<String>,
                               error: Option<String>| {
                    publish_setup(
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
                            if let Ok(sha) = git_run(&root, &["rev-parse", "FETCH_HEAD"]) {
                                if !sha.is_empty() {
                                    start_ref = sha;
                                }
                            }
                            stages[0] = stage("fetch", "done", None);
                        }
                        Err(detail) => stages[0] = stage("fetch", "warning", Some(stage_detail(&detail))),
                    }
                    publish("running", stages.clone(), None, None);
                }

                // checkout: a new branch at the start point, or the branch itself
                // when it already exists.
                stages[1] = stage("checkout", "running", None);
                publish("running", stages.clone(), None, None);
                let exists =
                    git_run(&root, &["rev-parse", "--verify", &format!("refs/heads/{branch}")]).is_ok();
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
        if let Err(error) = result {
            return format!("Could not start the worktree setup: {error}");
        }
        String::new()
    }

    /// Removes one managed checkout. The caller decides when a worktree is
    /// orphaned, as T3 Code does: only the last thread on a path may delete it.
    pub fn remove_worktree(&mut self, repo_dir: String, path: String) -> String {
        let Some(root) = repo_root(repo_dir.trim()) else {
            return "That workspace is not a Git repository.".to_owned();
        };
        let path = path.trim().to_owned();
        if path.is_empty() || path == root {
            return "That thread has no managed worktree to remove.".to_owned();
        }
        match git_run(&root, &["worktree", "remove", "--force", "--", &path]) {
            Ok(_) => {
                let _ = git_run(&root, &["worktree", "prune"]);
                String::new()
            }
            Err(detail) => detail,
        }
    }

    /// Returns pending workspace events as a JSON array.
    pub fn poll(&mut self) -> String {
        let mut batch = Vec::new();
        if let Ok(mut events) = self.events.lock() {
            while let Some(event) = events.pop_front() {
                batch.push(event);
            }
        }
        serde_json::to_string(&batch).unwrap_or_else(|_| "[]".to_owned())
    }
}

/// Browser preview placeholder. A browser cannot spawn the local Pi CLI.
#[cfg(target_arch = "wasm32")]
#[class]
pub struct PiSession {
    directory: String,
}

#[cfg(target_arch = "wasm32")]
#[class]
impl PiSession {
    pub fn new() -> Self {
        Self {
            directory: "nexo-nsh".to_owned(),
        }
    }

    #[getter]
    pub fn directory(&self) -> String {
        self.directory.clone()
    }

    #[getter]
    pub fn epoch(&self) -> String {
        String::new()
    }

    pub fn start(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn send(&mut self, _message: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn new_session(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn switch_session(&mut self, _path: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn set_session_name(&mut self, _name: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn get_messages(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn refresh_state(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn abort(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn steer(&mut self, _message: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn follow_up(&mut self, _message: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn queue_steer(&mut self, _message: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn clear_queue(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn poll(&mut self) -> String {
        "[]".to_owned()
    }

    pub fn open_for(&mut self, _directory: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    #[getter]
    pub fn running(&self) -> bool {
        false
    }

    pub fn shutdown(&mut self) {}
}

/// Browser preview placeholder. A browser cannot run git or manage checkouts.
#[cfg(target_arch = "wasm32")]
#[class]
pub struct Workspace {}

#[cfg(target_arch = "wasm32")]
#[class]
impl Workspace {
    /// Creates a workspace controller; a browser cannot run git.
    pub fn new() -> Self {
        Self {}
    }

    pub fn probe(&mut self, _directory: String) -> String {
        "{\"isGitRepo\":false,\"repoRoot\":\"nexo-nsh\",\"branch\":null,\"hasOrigin\":false,\"worktrees\":[]}".to_owned()
    }

    pub fn branches(&mut self, _directory: String) -> String {
        "[]".to_owned()
    }

    pub fn create_worktree(
        &mut self,
        _repo_dir: String,
        _base_ref: String,
        _branch: String,
        _start_from_origin: bool,
        _thread_id: String,
    ) -> String {
        "Worktrees are only available in the desktop host.".to_owned()
    }

    pub fn remove_worktree(&mut self, _repo_dir: String, _path: String) -> String {
        "Worktrees are only available in the desktop host.".to_owned()
    }

    pub fn poll(&mut self) -> String {
        "[]".to_owned()
    }
}
