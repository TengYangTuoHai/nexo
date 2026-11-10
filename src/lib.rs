//! The app's native boundary: nsh classes over `nexo-core`.
//!
//! Everything here is marshalling. The behaviour lives in `crates/nexo-core`
//! (`pi`, `workspace`, `bootstrap`), which does not know nsh exists. These
//! bindings keep the shapes the TSX side already parses: a command returns an
//! empty string on success or a readable error, and a batch of events or a
//! description returns JSON.

use nsh_core::prelude::*;

#[native_module("nexo/native")]
fn native(registry: &mut Registry) {
    registry.class::<PiSession>();
    registry.class::<Workspace>();
    registry.class::<Bootstrap>();
}

/// A local Pi RPC session, driven by the app's TSX interface.
#[cfg(not(target_arch = "wasm32"))]
#[class]
pub struct PiSession {
    inner: nexo_core::pi::PiSession,
}

#[cfg(not(target_arch = "wasm32"))]
impl Default for PiSession {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[class]
impl PiSession {
    /// Creates a session controller without starting Pi.
    pub fn new() -> Self {
        Self {
            inner: nexo_core::pi::PiSession::new(),
        }
    }

    /// The workspace directory used by Pi.
    #[getter]
    pub fn directory(&self) -> String {
        self.inner.directory()
    }

    /// The id of the current Pi process generation; empty before Pi is started.
    #[getter]
    pub fn epoch(&self) -> String {
        self.inner.epoch()
    }

    /// Whether a Pi process is currently running.
    #[getter]
    pub fn running(&self) -> bool {
        self.inner.running()
    }

    /// Starts `pi --mode rpc` in the current workspace and probes its state.
    /// Returns an empty string on success, or a user-readable error.
    pub fn start(&mut self) -> String {
        self.inner.start().err().unwrap_or_default()
    }

    /// Points Pi at another checkout, as T3 Code's per-thread workspace does:
    /// a thread in a worktree runs its own Pi process, because Pi's RPC has no
    /// way to move a running process to a new working directory. Already there,
    /// this is a no-op; otherwise the process restarts and the app resumes the
    /// thread's session file on the new stream, whose events carry a new epoch.
    pub fn open_for(&mut self, directory: String) -> String {
        self.inner.open_for(&directory).err().unwrap_or_default()
    }

    /// Sends a prompt to Pi. Prompts are sent only while the UI is idle.
    pub fn send(&mut self, message: String) -> String {
        self.inner.send(&message).err().unwrap_or_default()
    }

    /// Starts a new native Pi session in the current workspace.
    pub fn new_session(&mut self) -> String {
        self.inner.new_session().err().unwrap_or_default()
    }

    /// Resumes a stored Pi session by its `.jsonl` path. The transcript is read
    /// with a following `get_messages` on the same event stream.
    pub fn switch_session(&mut self, path: String) -> String {
        self.inner.switch_session(&path).err().unwrap_or_default()
    }

    /// Names the active Pi session, so Pi itself stores the thread title.
    pub fn set_session_name(&mut self, name: String) -> String {
        self.inner.set_session_name(&name).err().unwrap_or_default()
    }

    /// Asks Pi for the active session's messages; the answer comes back on the
    /// event stream as a `get_messages` response.
    pub fn get_messages(&mut self) -> String {
        self.inner.get_messages().err().unwrap_or_default()
    }

    /// Asks Pi for its current state again; the answer arrives as a `get_state`
    /// response, which is how the app learns a session's file and id.
    pub fn refresh_state(&mut self) -> String {
        self.inner.refresh_state().err().unwrap_or_default()
    }

    /// Asks Pi for every model it has configured. The answer comes back on the
    /// event stream as a `get_available_models` response, so opening the model
    /// picker never waits on Pi on the UI thread.
    pub fn available_models(&mut self) -> String {
        self.inner.available_models().err().unwrap_or_default()
    }

    /// Points the session at one of Pi's models. The thread's shell follows
    /// Pi's own `set_model` response rather than a guess made here.
    pub fn set_model(&mut self, provider: String, model_id: String) -> String {
        self.inner
            .set_model(&provider, &model_id)
            .err()
            .unwrap_or_default()
    }

    /// Asks Pi which thinking levels the current model supports; the answer
    /// arrives as a `get_available_thinking_levels` response.
    pub fn available_thinking_levels(&mut self) -> String {
        self.inner.available_thinking_levels().err().unwrap_or_default()
    }

    /// Sets the session's thinking level. Pi answers with success alone, so the
    /// app re-reads `get_state` for the level the session settled on.
    pub fn set_thinking_level(&mut self, level: String) -> String {
        self.inner.set_thinking_level(&level).err().unwrap_or_default()
    }

    /// Stops the current Pi turn and leaves the RPC process available.
    pub fn abort(&mut self) -> String {
        self.inner.abort().err().unwrap_or_default()
    }

    /// Queues a message into the running turn: Pi delivers it after the current
    /// assistant turn finishes its tool calls. Mirrors T3 Code's steer, which
    /// sends `prompt` with `streamingBehavior: "steer"`.
    pub fn steer(&mut self, message: String) -> String {
        self.inner.steer(&message).err().unwrap_or_default()
    }

    /// Queues a message for after the agent finishes the whole run.
    pub fn follow_up(&mut self, message: String) -> String {
        self.inner.follow_up(&message).err().unwrap_or_default()
    }

    /// Puts a message back in Pi's steering queue without starting anything: Pi's
    /// own `steer` command queues even while idle, unlike `prompt` with
    /// `streamingBehavior: "steer"`, which starts a run. Re-sending an edited
    /// queue uses this, so a rewrite cannot invent a turn.
    pub fn queue_steer(&mut self, message: String) -> String {
        self.inner.queue_steer(&message).err().unwrap_or_default()
    }

    /// Drops Pi's queued steering and follow-up messages, as T3 Code does before
    /// an abort so a Stop does not leave the next turn primed.
    pub fn clear_queue(&mut self) -> String {
        self.inner.clear_queue().err().unwrap_or_default()
    }

    /// Returns pending Pi RPC events as a JSON array.
    pub fn poll(&mut self) -> String {
        serde_json::to_string(&self.inner.poll()).unwrap_or_else(|_| "[]".to_owned())
    }

    /// Stops the Pi subprocess and releases its pipes.
    pub fn shutdown(&mut self) {
        self.inner.shutdown();
    }
}

/// A thread's git workspace: what checkout it runs in, and the managed
/// worktrees nexo can create, list and remove. Progress arrives as events, so a
/// long checkout never blocks the UI, the way T3 Code's setup tracker streams
/// stages instead of returning once at the end.
#[cfg(not(target_arch = "wasm32"))]
#[class]
pub struct Workspace {
    inner: nexo_core::workspace::WorkspaceService,
}

#[cfg(not(target_arch = "wasm32"))]
impl Default for Workspace {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[class]
impl Workspace {
    /// Creates a workspace controller; it runs git against the app's own checkout.
    pub fn new() -> Self {
        Self {
            inner: nexo_core::workspace::WorkspaceService::new(),
        }
    }

    /// Describes the workspace of `directory` as JSON: repository root, current
    /// branch, remote, and the checkouts already registered for it.
    pub fn probe(&mut self, directory: String) -> String {
        serde_json::to_string(&self.inner.probe(&directory)).unwrap_or_else(|_| "{}".to_owned())
    }

    /// Local branch names, for the base-branch picker.
    pub fn branches(&mut self, directory: String) -> String {
        serde_json::to_string(&self.inner.branches(&directory)).unwrap_or_else(|_| "[]".to_owned())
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
        self.inner
            .create_worktree(&repo_dir, &base_ref, &branch, start_from_origin, &thread_id)
            .err()
            .unwrap_or_default()
    }

    /// Removes one managed checkout. The caller decides when a worktree is
    /// orphaned, as T3 Code does: only the last thread on a path may delete it.
    pub fn remove_worktree(&mut self, repo_dir: String, path: String) -> String {
        self.inner
            .remove_worktree(&repo_dir, &path)
            .err()
            .unwrap_or_default()
    }

    /// Returns pending workspace events as a JSON array.
    pub fn poll(&mut self) -> String {
        serde_json::to_string(&self.inner.poll()).unwrap_or_else(|_| "[]".to_owned())
    }
}

/// The local daemon's bootstrap: find it, start it if it is not running, and
/// trade its token for a WebSocket ticket.
///
/// It never holds the daemon, never speaks its protocol, and never stops it from
/// the GUI — the daemon's own lifetime is its own. `nsh`'s `process.spawn` is
/// deliberately not used: nsh-core supervises the VM's children as a `Local` and
/// kills every one of them when the VM goes, which is exactly the behaviour the
/// daemon has to escape.
///
/// `ensure` and `ticket` are `async` because they wait — for a spawn lock, for a
/// process to start, for readiness, for one HTTP round trip — and none of that may
/// happen on the thread that draws the window. They run as tasks of the core, with
/// the blocking part on a blocking thread, so the UI stays responsive through a
/// cold start.
#[cfg(not(target_arch = "wasm32"))]
#[class]
pub struct Bootstrap;

#[cfg(not(target_arch = "wasm32"))]
impl Default for Bootstrap {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[class]
impl Bootstrap {
    /// Creates a bootstrap handle; it owns no process.
    pub fn new() -> Self {
        Self {}
    }

    /// Where the state directory and the helper binary would be, and the checkout
    /// this app was launched in, as JSON. The last of those is the project a thread
    /// belongs to unless its row says otherwise; the script side has no other way
    /// to learn it.
    pub fn paths(&mut self) -> String {
        serde_json::to_string(&nexo_core::bootstrap::Bootstrap::new().paths())
            .unwrap_or_else(|_| "{}".to_owned())
    }

    /// Reports the daemon that is already running, without starting one.
    pub fn probe(&mut self) -> String {
        serde_json::to_string(&nexo_core::bootstrap::Bootstrap::new().probe())
            .unwrap_or_else(|_| "{}".to_owned())
    }

    /// Makes sure one local daemon is running and returns its connection
    /// descriptor: endpoint, instance id, store id, versions and pid.
    ///
    /// A promise, and deliberately so: this is the one start path that can take
    /// seconds — the spawn lock, the helper, then readiness — and a window that
    /// freezes for that long looks hung. Waiting is still the right behaviour
    /// inside: a second window must not start a second daemon, and the socket must
    /// not be opened before anything is listening.
    pub async fn ensure(this: Instance<Self>) -> String {
        let _ = this;
        let report = blocking(|| nexo_core::bootstrap::Bootstrap::new().ensure()).await;
        json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the bootstrap task was cancelled")))
    }

    /// Trades the running daemon's token for a single-use WebSocket ticket, as
    /// JSON: `{ ok, endpoint, ticket, expiresInSeconds }`. The token itself never
    /// reaches the script side.
    ///
    /// A promise because it is a TCP round trip to the daemon, and a reconnect
    /// asks for a fresh ticket every time.
    pub async fn ticket(this: Instance<Self>) -> String {
        let _ = this;
        let report = blocking(|| nexo_core::bootstrap::Bootstrap::new().ticket()).await;
        json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the bootstrap task was cancelled")))
    }

    /// Asks the running daemon to stop.
    ///
    /// A GUI does not stop the daemon — it may have another window open, and the
    /// daemon outlives all of them. This is the cleanup a test run uses.
    pub fn stop(&mut self) -> String {
        serde_json::to_string(&nexo_core::bootstrap::Bootstrap::new().stop())
            .unwrap_or_else(|_| "{}".to_owned())
    }
}

/// A bootstrap report as JSON text, the shape the script side parses.
#[cfg(not(target_arch = "wasm32"))]
fn json_of(report: serde_json::Value) -> String {
    serde_json::to_string(&report).unwrap_or_else(|_| "{}".to_owned())
}

/// The one failure this boundary can add: the task that was supposed to do the
/// waiting went away. Everything else is reported by `nexo-core`'s own payload.
#[cfg(not(target_arch = "wasm32"))]
fn error_payload(code: &str, message: &str) -> serde_json::Value {
    serde_json::json!({ "ok": false, "code": code, "message": message })
}

/* ------------------------------------------------------ web placeholders ---- */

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

/// Browser preview placeholder. A browser cannot start a local process.
#[cfg(target_arch = "wasm32")]
#[class]
pub struct Bootstrap;

#[cfg(target_arch = "wasm32")]
#[class]
impl Bootstrap {
    pub fn new() -> Self {
        Self {}
    }

    pub fn paths(&mut self) -> String {
        "{}".to_owned()
    }

    pub fn probe(&mut self) -> String {
        "{\"ok\":true,\"live\":false,\"reason\":\"NOT_RUNNING\"}".to_owned()
    }

    pub async fn ensure(this: Instance<Self>) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\",\"message\":\"The daemon is only available in the desktop host.\"}".to_owned()
    }

    pub async fn ticket(this: Instance<Self>) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub fn stop(&mut self) -> String {
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }
}
