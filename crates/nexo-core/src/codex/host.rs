//! One resident `codex app-server` for the whole daemon.
//!
//! Codex is a server, not a per-thread child: a thread is a name inside it, and
//! `thread/start` tells it which checkout that thread works in. Booting it costs
//! the user's MCP servers and hooks, so one process serves every thread and the
//! model catalog too (see [`crate::codex::offer`]).
//!
//! The wire is JSON-RPC over one object per line. This module owns the parts that
//! are easy to get wrong:
//!
//! * **Answers are matched by id.** The pending entry is registered before the line
//!   is written, because a fast server can answer before the write returns; a late
//!   answer for a request nobody waits for is dropped rather than handed to the
//!   next caller.
//! * **Every line and every read is bounded.** A runaway or corrupted line is
//!   discarded to its newline, and stderr keeps a capped tail for diagnostics.
//! * **Frames are routed by thread.** Notifications and server requests name the
//!   thread they are about; a request for a thread nobody owns is answered (with a
//!   refusal) rather than left blocking the server.
//! * **A dead host closes every session.** Every registered sink hears about the
//!   exit, so the fold can report the run that was going; the next caller boots a
//!   replacement.
//!
//! The reader thread is the only thread that can deliver a response. Nothing that
//! waits for one may run on it: the session's worker thread sends queued turns.

use super::jsonrpc::{RpcFailure, RequestId, ServerMessage, classify, thread_of};
use crate::bridge::MAX_RECORD_BYTES;
use crate::process;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::sync::{Arc, Condvar, Mutex, OnceLock, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

/// The name a person reads for this agent.
pub const DISPLAY_NAME: &str = "Codex";

/// How long the host gets to answer `initialize`.
const BOOT_TIMEOUT: Duration = Duration::from_secs(90);

/// How much of the host's stderr is kept for diagnostics.
const STDERR_TAIL_BYTES: usize = 16 * 1024;

/// How long a catalog read may take.
pub const CATALOG_TIMEOUT: Duration = Duration::from_secs(20);

/// How to start one host.
#[derive(Debug, Clone)]
pub struct HostConfig {
    /// The `codex` program, already resolved.
    pub program: PathBuf,
    /// The PATH handed to the child.
    pub path: String,
}

/// What the host says, after its routing decision.
#[derive(Debug, Clone)]
pub enum HostEvent {
    /// A notification about one thread.
    Notification { method: String, params: Value },
    /// A request the server is waiting on: an approval, or a tool the client would
    /// have to run.
    Request {
        id: RequestId,
        method: String,
        params: Value,
    },
    /// The host is gone. Every session that was attached hears this.
    Closed { reason: String },
}

/// One session's window onto the host.
pub type Sink = Arc<dyn Fn(HostEvent) + Send + Sync>;

/// A line the host wrote, before it is routed.
enum Pending {
    Reply(SyncSender<Result<Value, RpcFailure>>),
}/// One connected host.
pub struct Host {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    /// Requests this client sent, by id, waiting for their answer.
    pending: Mutex<HashMap<RequestId, Pending>>,
    /// One sink per loaded thread.
    sessions: Mutex<HashMap<String, Sink>>,
    next_request: AtomicU64,
    /// This process's name: pid and the moment it started. A record stream is
    /// stamped with it because the store dedupes `(epoch, epoch_seq)`, and the
    /// runtime generation alone restarts with every daemon.
    boot_id: String,
    stderr_tail: Arc<Mutex<Vec<u8>>>,
    readers: Mutex<Vec<std::thread::JoinHandle<()>>>,
    closed: Mutex<Option<String>>,
    /// The pool slot this host is the resident process of. It lets the pool learn
    /// that the host stopped and serialise the next start behind that teardown.
    slot: OnceLock<Weak<HostSlot>>,
}

impl Host {
    /// Boots a host and completes the initialize handshake.
    pub fn boot(config: &HostConfig) -> Result<Arc<Host>, String> {
        let mut command = Command::new(&config.program);
        command
            .args(["app-server", "--listen", "stdio://"])
            // Codex loads config from its own home; every thread names its own
            // checkout, so the process needs no working directory of its own.
            .current_dir(std::env::temp_dir())
            .env("PATH", &config.path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        command.process_group(0);

        let mut child = command
            .spawn()
            .map_err(|error| format!("Codex could not be started: {error}"))?;
        crate::process::track_child(&child);
        let boot_id = format!(
            "{}-{}",
            child.id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
        );
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Codex's input was not piped".to_owned())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Codex's output was not piped".to_owned())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Codex's errors were not piped".to_owned())?;

        let stderr_tail = Arc::new(Mutex::new(Vec::new()));
        let host = Arc::new(Host {
            stdin: Mutex::new(Some(stdin)),
            child: Mutex::new(Some(child)),
            pending: Mutex::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
            next_request: AtomicU64::new(1),
            boot_id: boot_id.clone(),
            stderr_tail: Arc::clone(&stderr_tail),
            readers: Mutex::new(Vec::new()),
            closed: Mutex::new(None),
            slot: OnceLock::new(),
        });

        let reader = std::thread::Builder::new()
            .name(format!("nexo-codex-stdout-{boot_id}"))
            .spawn({
                let host = Arc::downgrade(&host);
                move || read_stdout(host, stdout)
            })
            .map_err(|error| format!("Codex's output reader could not start: {error}"))?;
        let stderr_reader = std::thread::Builder::new()
            .name(format!("nexo-codex-stderr-{boot_id}"))
            .spawn({
                let tail = Arc::clone(&stderr_tail);
                move || drain_stderr(stderr, tail)
            })
            .map_err(|error| format!("Codex's error reader could not start: {error}"))?;
        host.readers
            .lock()
            .expect("reader list")
            .extend([reader, stderr_reader]);

        let initialized = host
            .request(
                "initialize",
                json!({
                    "clientInfo": {
                        "name": "nexo-daemon",
                        "title": "Nexo",
                        "version": env!("CARGO_PKG_VERSION"),
                    }
                }),
                BOOT_TIMEOUT,
            )
            .map_err(|error| {
                let tail = host.stderr_tail();
                host.shutdown("the initialize handshake failed");
                if tail.trim().is_empty() {
                    error.to_string()
                } else {
                    format!("{error}: {tail}")
                }
            })?;
        if initialized.get("userAgent").and_then(Value::as_str).is_none() {
            host.shutdown("the initialize answer named no client");
            return Err("Codex did not confirm the initialize handshake".to_owned());
        }
        Ok(host)
    }

    /// The host's own name for this boot.
    #[must_use]
    pub fn boot_id(&self) -> &str {
        &self.boot_id
    }

    /// Why this host stopped, if it did.
    #[must_use]
    pub fn closed_reason(&self) -> Option<String> {
        self.closed.lock().expect("closed state").clone()
    }

    /// The last of what the host wrote to stderr.
    #[must_use]
    pub fn stderr_tail(&self) -> String {
        String::from_utf8_lossy(&self.stderr_tail.lock().expect("stderr tail")).into_owned()
    }

    /// One request, one answer, bounded by `timeout`.
    pub fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, RpcFailure> {
        if let Some(reason) = self.closed_reason() {
            return Err(RpcFailure::Closed(reason));
        }
        let id = RequestId::Number(self.next_request.fetch_add(1, Ordering::SeqCst) as i64);
        let (sender, receiver) = sync_channel(1);
        // Registered before the write: a fast answer must find its waiter.
        self.pending
            .lock()
            .expect("pending requests")
            .insert(id.clone(), Pending::Reply(sender));
        // The host may have closed between the check above and the insert. Its
        // close drains whoever was there, so a waiter registered after that drain
        // would otherwise sit until its timeout with nobody left to answer.
        if let Some(reason) = self.closed_reason() {
            self.pending.lock().expect("pending requests").remove(&id);
            return Err(RpcFailure::Closed(reason));
        }
        if let Err(error) = self.write(&json!({
            "jsonrpc": "2.0",
            "id": id.value(),
            "method": method,
            "params": params,
        })) {
            self.pending.lock().expect("pending requests").remove(&id);
            return Err(RpcFailure::Closed(error));
        }
        match receiver.recv_timeout(timeout) {
            Ok(result) => result,
            Err(_) => {
                self.pending.lock().expect("pending requests").remove(&id);
                Err(RpcFailure::Timeout(id))
            }
        }
    }

    /// Answers a server request. This is a write, not a request: the server is
    /// waiting, so waiting for an acknowledgement here would deadlock.
    pub fn respond(&self, id: &RequestId, result: Value) -> Result<(), String> {
        self.write(&json!({ "jsonrpc": "2.0", "id": id.value(), "result": result }))
    }

    /// Answers a server request with an error.
    pub fn respond_error(&self, id: &RequestId, code: i64, message: &str) -> Result<(), String> {
        self.write(&json!({
            "jsonrpc": "2.0",
            "id": id.value(),
            "error": { "code": code, "message": message },
        }))
    }

    /// Registers the sink that owns one thread's frames.
    ///
    /// A second session over the same thread is refused: two writers over one
    /// conversation would split its transcript, and the runtime table already
    /// guarantees one runtime per thread.
    pub fn attach(&self, thread_id: &str, sink: Sink) -> Result<(), String> {
        let mut sessions = self.sessions.lock().expect("sessions");
        if let Some(existing) = sessions.get(thread_id)
            && !Arc::ptr_eq(existing, &sink)
        {
            return Err(format!(
                "another session already owns Codex thread {thread_id}"
            ));
        }
        sessions.insert(thread_id.to_owned(), sink);
        Ok(())
    }

    /// Stops routing one thread's frames.
    pub fn detach(&self, thread_id: &str) {
        self.sessions.lock().expect("sessions").remove(thread_id);
    }

    /// The model rows the host offers: `{provider, id, name, levels}`.
    ///
    /// `model/list` does not name a provider per row, so every row is attributed to
    /// the provider the host says is default. Codex selects a model by its id, so
    /// the attribution is a display key rather than a routing one.
    pub fn model_rows(&self) -> Result<Vec<Value>, RpcFailure> {
        let providers = self.request("modelProvider/list", json!({}), CATALOG_TIMEOUT)?;
        let provider = providers
            .get("defaultProviderId")
            .and_then(Value::as_str)
            .filter(|provider| !provider.is_empty())
            .unwrap_or("codex")
            .to_owned();
        let catalog = self.request("model/list", json!({}), CATALOG_TIMEOUT)?;
        Ok(model_rows(&provider, &catalog))
    }

    /// Stops the host and tells every attached session.
    ///
    /// Used by the pool when the daemon is shutting down, and by a boot that could
    /// not complete its handshake. An ordinary session close never calls this: the
    /// host serves every other thread.
    pub fn shutdown(&self, reason: &str) {
        self.close(reason);
        let mut child = self.child.lock().expect("child");
        if let Some(child) = child.as_mut() {
            process::stop(child);
        }
        let stdin = self.stdin.lock().expect("stdin").take();
        drop(stdin);
        let readers = std::mem::take(&mut *self.readers.lock().expect("readers"));
        for reader in readers {
            let _ = reader.join();
        }
    }

    fn write(&self, message: &Value) -> Result<(), String> {
        let mut guard = self.stdin.lock().expect("stdin");
        let Some(stdin) = guard.as_mut() else {
            return Err(self
                .closed_reason()
                .unwrap_or_else(|| "Codex's input is closed".to_owned()));
        };
        let mut line = serde_json::to_vec(message).map_err(|error| error.to_string())?;
        line.push(b'\n');
        stdin
            .write_all(&line)
            .and_then(|()| stdin.flush())
            .map_err(|error| format!("Codex's input could not be written: {error}"))
    }

    /// Marks the host gone and wakes everything that was waiting on it.
    fn close(&self, reason: &str) {
        {
            let mut closed = self.closed.lock().expect("closed state");
            if closed.is_some() {
                return;
            }
            *closed = Some(reason.to_owned());
        }
        let pending = std::mem::take(&mut *self.pending.lock().expect("pending requests"));
        for (_, Pending::Reply(sender)) in pending {
            let _ = sender.send(Err(RpcFailure::Closed(reason.to_owned())));
        }
        let sessions = std::mem::take(&mut *self.sessions.lock().expect("sessions"));
        for (_, sink) in sessions {
            sink(HostEvent::Closed {
                reason: reason.to_owned(),
            });
        }
        // The pool learns about this through the weak slot, not through a lock:
        // the next acquire replaces a closed host.
        if let Some(slot) = self.slot.get().and_then(Weak::upgrade) {
            slot.host_gone();
        }
    }

    fn sink_for(&self, thread_id: &str) -> Option<Sink> {
        self.sessions
            .lock()
            .expect("sessions")
            .get(thread_id)
            .cloned()
    }

    fn route(&self, message: ServerMessage) {
        match message {
            ServerMessage::Response { id, result } => {
                let pending = self.pending.lock().expect("pending requests").remove(&id);
                match pending {
                    Some(Pending::Reply(sender)) => {
                        let _ = sender.send(result.map_err(RpcFailure::Refused));
                    }
                    None => eprintln!("nexo-codex: an answer for nobody: {id}"),
                }
            }
            ServerMessage::Notification { method, params } => {
                let Some(thread_id) = thread_of(&params) else {
                    // A host-wide notification (config warnings, account updates).
                    // None of them changes a thread's record, and stderr already
                    // has the diagnostic copy.
                    return;
                };
                if let Some(sink) = self.sink_for(thread_id) {
                    sink(HostEvent::Notification { method, params });
                }
            }
            ServerMessage::Request { id, method, params } => {
                match thread_of(&params).and_then(|thread_id| self.sink_for(thread_id)) {
                    Some(sink) => sink(HostEvent::Request { id, method, params }),
                    // Nobody is showing this thread: refuse rather than leave the
                    // server blocked on a decision no person will be asked.
                    None => self.answer_orphan(&id, &method),
                }
            }
        }
    }

    /// Answers a server request whose thread has no session.
    fn answer_orphan(&self, id: &RequestId, method: &str) {
        let answered = match method {
            "execCommandApproval" | "applyPatchApproval" => {
                self.respond(id, json!({ "decision": "denied" }))
            }
            "item/commandExecution/requestApproval"
            | "item/fileChange/requestApproval"
            | "item/permissions/requestApproval" => {
                self.respond(id, json!({ "decision": "cancel" }))
            }
            "item/tool/requestUserInput" => self.respond(id, json!({ "answers": {} })),
            _ => self.respond_error(id, -32601, "this client does not run that request"),
        };
        if let Err(error) = answered {
            eprintln!("nexo-codex: could not refuse an orphaned request: {error}");
        }
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        // No joins here: this may run on the host's own reader thread, and a
        // thread cannot join itself. Closing stdin and the process is enough for
        // the readers to see their end and leave.
        let mut child = self.child.lock().expect("child");
        if let Some(child) = child.as_mut() {
            process::stop(child);
        }
        let _ = self.stdin.lock().expect("stdin").take();
    }
}

/// Reads the host's output, one bounded line at a time.
fn read_stdout(host: Weak<Host>, mut stdout: std::process::ChildStdout) {
    let mut buffer = [0_u8; 8 * 1024];
    let mut line: Vec<u8> = Vec::new();
    let mut oversize = false;

    loop {
        let read = match stdout.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(read) => read,
        };
        let mut consumed = 0usize;
        while consumed < read {
            let chunk = &buffer[consumed..read];
            let newline = chunk.iter().position(|byte| *byte == b'\n');
            let end = newline.unwrap_or(chunk.len());
            consumed += end + usize::from(newline.is_some());

            // Once a line crosses the limit, its tail must never be parsed as a
            // record of its own.
            if oversize {
                if newline.is_some() {
                    oversize = false;
                }
                continue;
            }
            line.extend_from_slice(&chunk[..end]);
            if line.len() > MAX_RECORD_BYTES {
                line.clear();
                // A line that ended in this chunk needs no discard phase; one that
                // did not must not have its tail parsed as a record of its own.
                oversize = newline.is_none();
                continue;
            }
            if newline.is_none() {
                continue;
            }
            let text = String::from_utf8_lossy(&line).trim().to_owned();
            line.clear();
            if text.is_empty() {
                continue;
            }
            let Some(strong) = host.upgrade() else {
                return;
            };
            match serde_json::from_str::<Value>(&text) {
                Ok(value) => {
                    if let Some(message) = classify(&value) {
                        strong.route(message);
                    }
                }
                Err(error) => eprintln!("nexo-codex: the host wrote a line that is not JSON: {error}"),
            }
        }
    }

    if let Some(strong) = host.upgrade() {
        strong.close("the Codex host closed its output");
    }
}

/// Keeps a capped tail of what the host wrote to stderr.
fn drain_stderr(mut stderr: std::process::ChildStderr, tail: Arc<Mutex<Vec<u8>>>) {
    let mut buffer = [0_u8; 8 * 1024];
    while let Ok(read) = stderr.read(&mut buffer) {
        if read == 0 {
            break;
        }
        let mut tail = tail.lock().expect("stderr tail");
        tail.extend_from_slice(&buffer[..read]);
        if tail.len() > STDERR_TAIL_BYTES {
            let excess = tail.len() - STDERR_TAIL_BYTES;
            tail.drain(0..excess);
        }
    }
}

/// The catalog rows a `model/list` answer names, attributed to `provider`.
fn model_rows(provider: &str, catalog: &Value) -> Vec<Value> {
    catalog
        .get("data")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter(|row| row.get("hidden").and_then(Value::as_bool) != Some(true))
                .filter_map(|row| {
                    let id = row
                        .get("id")
                        .and_then(Value::as_str)
                        .or_else(|| row.get("model").and_then(Value::as_str))?;
                    let name = row
                        .get("displayName")
                        .and_then(Value::as_str)
                        .filter(|name| !name.is_empty())
                        .unwrap_or(id);
                    let levels: Vec<&str> = row
                        .get("supportedReasoningEfforts")
                        .and_then(Value::as_array)
                        .map(|efforts| {
                            efforts
                                .iter()
                                .filter_map(|effort| {
                                    effort.get("reasoningEffort").and_then(Value::as_str)
                                })
                                .filter(|level| !level.is_empty())
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(json!({
                        "provider": provider,
                        "id": id,
                        "name": name,
                        "levels": levels,
                    }))
                })
                .collect()
        })
        .unwrap_or_default()
}

/* -------------------------------------------------------------------- pool ---- */

/// How one host's starts are ordered. A `Starting` slot is a promise somebody else
/// is performing: a second caller waits instead of booting a rival.
enum PoolState {
    Vacant,
    Starting,
    /// A host is serving, and the slot owns it: it stops when the daemon shuts it
    /// down, not when one thread lets go.
    Running(Arc<Host>),
}

struct HostSlot {
    state: Mutex<PoolState>,
    /// Signalled on every transition, so a waiter re-reads the state it covers.
    changed: Condvar,
}

impl HostSlot {
    fn new() -> HostSlot {
        HostSlot {
            state: Mutex::new(PoolState::Vacant),
            changed: Condvar::new(),
        }
    }

    /// Vacates the slot when the host it handed out stopped, so the next caller
    /// boots a replacement instead of receiving the corpse.
    fn host_gone(&self) {
        let mut state = self.state.lock().expect("host slot");
        if let PoolState::Running(host) = &*state
            && host.closed_reason().is_some()
        {
            *state = PoolState::Vacant;
            self.changed.notify_all();
        }
    }
}

impl Default for HostSlot {
    fn default() -> Self {
        Self::new()
    }
}

/// The slots this daemon has for the programs it runs.
fn pool() -> &'static Mutex<HashMap<PathBuf, Arc<HostSlot>>> {
    static POOL: OnceLock<Mutex<HashMap<PathBuf, Arc<HostSlot>>>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The host for this program, booted if there is none and joined if there is.
///
/// Blocking by design: every caller already runs on a thread that may wait, and a
/// caller that arrives while a boot is in flight waits for that boot rather than
/// starting a second `codex app-server` over the same Codex home.
pub fn acquire(config: &HostConfig) -> Result<Arc<Host>, String> {
    acquire_with(config, Host::boot)
}

fn acquire_with(
    config: &HostConfig,
    start: impl FnOnce(&HostConfig) -> Result<Arc<Host>, String>,
) -> Result<Arc<Host>, String> {
    let slot = {
        let mut pool = pool().lock().expect("host pool");
        Arc::clone(pool.entry(config.program.clone()).or_default())
    };

    loop {
        let mut state = slot.state.lock().expect("host slot");
        match &*state {
            PoolState::Running(host) if host.closed_reason().is_none() => {
                return Ok(Arc::clone(host));
            }
            PoolState::Running(_) => {
                *state = PoolState::Starting;
                break;
            }
            PoolState::Vacant => {
                *state = PoolState::Starting;
                break;
            }
            PoolState::Starting => {
                drop(slot.changed.wait(state).expect("host slot"));
            }
        }
    }

    let started = start(config);
    let mut state = slot.state.lock().expect("host slot");
    match started {
        Ok(host) => {
            let _ = host.slot.set(Arc::downgrade(&slot));
            *state = PoolState::Running(Arc::clone(&host));
            slot.changed.notify_all();
            Ok(host)
        }
        // A boot that failed is nobody's host: the next caller tries again rather
        // than inheriting this one's refusal.
        Err(problem) => {
            *state = PoolState::Vacant;
            slot.changed.notify_all();
            Err(problem)
        }
    }
}

/// Stops every host this daemon owns.
///
/// The daemon is the owner: a host serves every thread, so no session close stops
/// it. Tests and a graceful shutdown use this; a daemon that exits without calling
/// it still closes the host's stdin, which is what the host exits on.
pub fn shutdown_all() {
    let slots: Vec<Arc<HostSlot>> = {
        let pool = pool().lock().expect("host pool");
        pool.values().cloned().collect()
    };
    for slot in slots {
        let host = {
            let mut state = slot.state.lock().expect("host slot");
            match std::mem::replace(&mut *state, PoolState::Vacant) {
                PoolState::Running(host) => Some(host),
                other => {
                    *state = other;
                    None
                }
            }
        };
        if let Some(host) = host {
            host.shutdown("the daemon shut its Codex host down");
        }
        slot.changed.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_row_without_a_name_reads_as_its_id() {
        let rows = model_rows(
            "p",
            &json!({ "data": [{ "id": "gpt", "hidden": false }] }),
        );
        assert_eq!(rows, vec![json!({ "provider": "p", "id": "gpt", "name": "gpt", "levels": [] })]);
    }

    #[test]
    fn a_hidden_row_is_not_a_choice() {
        let rows = model_rows(
            "p",
            &json!({ "data": [{ "id": "secret", "hidden": true }] }),
        );
        assert!(rows.is_empty());
    }

    #[test]
    fn levels_and_names_come_from_the_catalog() {
        let rows = model_rows(
            "p",
            &json!({ "data": [{
                "id": "gpt",
                "displayName": "GPT",
                "supportedReasoningEfforts": [
                    { "reasoningEffort": "low" },
                    { "reasoningEffort": "high" }
                ]
            }] }),
        );
        assert_eq!(rows[0]["name"], json!("GPT"));
        assert_eq!(rows[0]["levels"], json!(["low", "high"]));
    }
}
