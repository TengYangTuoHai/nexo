//! One Pi RPC process, read and written by the daemon.
//!
//! This is the bridge the daemon owns — as distinct from [`crate::pi`], which is
//! the bridge the GUI window owns and kills when the window goes. The difference
//! is not cosmetic: this one has to survive the client that started it, so it
//! correlates requests by id instead of leaving a window to remember which
//! response it was waiting for, and it cleans up its own process tree.
//!
//! Four properties the tests pin down:
//!
//! * **Requests are matched by id.** Pi answers in whatever order it likes, and a
//!   late answer for a request nobody is waiting for is dropped rather than
//!   delivered to whoever happens to be waiting next.
//! * **Every read is bounded.** A line is assembled chunk by chunk and refused
//!   past a limit; stderr keeps a capped tail. Reading a whole line before
//!   checking its length is not a bound.
//! * **A saturated stream fails loudly.** When the ingest side cannot keep up, the
//!   runtime is marked failed and reported. Dropping records silently — what the
//!   old 2 000-event queue did — leaves a transcript that looks complete.
//! * **The record that ends a stream is never traded for queue space.** It travels
//!   the same bounded queue as the flood that filled it, and a fold that never sees
//!   it keeps a run open with no error to show.
//! * **Closing takes the process tree with it** and resolves every waiting caller,
//!   so no thread is left holding a request that can never be answered.

use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, SyncSender, TrySendError, sync_channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

/// The largest RPC record this bridge will parse. Pi's own records are small; the
/// limit exists so a runaway or corrupted stream cannot make the daemon allocate.
pub const MAX_RECORD_BYTES: usize = 8 * 1024 * 1024;
/// How much of Pi's stderr is kept for diagnostics. A tool that floods stderr must
/// not push the daemon's memory, and the tail is the useful part.
pub const STDERR_TAIL_BYTES: usize = 16 * 1024;
/// How many records may sit unread before the runtime is declared failing.
pub const MAX_BUFFERED_RECORDS: usize = 4_000;
/// How long the record that ends a stream waits for a slot in that queue.
///
/// The queue can be holding [`MAX_BUFFERED_RECORDS`] unread records the moment the
/// stream ends, so the wait has to cover a fold draining them: measured at about
/// half a second on its own, and about a second with every allowed runtime
/// streaming at once. Five seconds is that margin, and it is also how long a
/// consumer that has stopped reading at all can hold a retiring runtime's reader
/// thread — the one cost of making the end of a stream reliable.
const FINAL_DELIVERY_WAIT: Duration = Duration::from_secs(5);

/// Why a bridge call could not be carried out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BridgeError {
    /// The process could not be started.
    Spawn(String),
    /// The bridge is closed, or its process went away.
    Gone(String),
    /// Pi did not answer in time. The request may still be running; the caller is
    /// told this is not proof either way.
    Timeout(String),
    /// The record could not be written.
    Write(String),
    /// The stream of records was not consumed, so the runtime was stopped rather
    /// than let records pile up or vanish.
    Saturated,
}

impl std::fmt::Display for BridgeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BridgeError::Spawn(reason) => write!(f, "the agent could not be started: {reason}"),
            BridgeError::Gone(reason) => write!(f, "the agent is no longer running: {reason}"),
            BridgeError::Timeout(id) => write!(
                f,
                "the agent did not answer request {id} in time; whether it ran is not known"
            ),
            BridgeError::Write(reason) => {
                write!(f, "the agent's input could not be written: {reason}")
            }
            BridgeError::Saturated => {
                write!(f, "the agent's event stream was not consumed quickly enough")
            }
        }
    }
}

impl std::error::Error for BridgeError {}

/// The translation of a program whose records already speak the daemon's words.
pub fn passthrough(record: Value) -> Option<Value> {
    Some(record)
}

/// How to start one agent process.
#[derive(Debug, Clone)]
pub struct BridgeConfig {
    /// The program to exec, already resolved. Passed as one argument, never
    /// through a shell, so a path with spaces stays one path.
    pub program: PathBuf,
    /// The PATH handed to the child. The daemon's own environment is never
    /// mutated.
    pub path: String,
    /// The directory Pi runs in: the project or worktree of one thread.
    pub cwd: PathBuf,
    pub args: Vec<String>,
    /// Anything else the child needs in its environment.
    pub extra_env: Vec<(String, String)>,
    /// What a program's record means to the fold, applied to every record read.
    ///
    /// Pi's own records are already the daemon's vocabulary, so its bridge passes
    /// them through. A program that says the same thing in another word — omp
    /// ends a turn with `session_settled` — names the mapping here, at the one
    /// place records enter the stream, rather than teaching every consumer a
    /// second dialect. `None` drops the record.
    pub translate: fn(Value) -> Option<Value>,
}

/// One slash command an agent advertises, as a composer offers it.
///
/// Both agents answer with the same shape, and neither is asked for it: Pi pushes
/// its list once its process is up, a harness host answers a call. The daemon keeps
/// what the push said so the two read the same way.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlashCommand {
    pub name: String,
    pub description: String,
    /// What the agent calls this kind of command — Pi answers `extension`,
    /// `prompt` or `skill` — so a composer can offer the skills apart from the
    /// rest. `None` is a host that does not say.
    pub source: Option<String>,
}

/// One record read from Pi, stamped with the position it holds in this process
/// generation.
#[derive(Debug, Clone, PartialEq)]
pub struct Record {
    pub epoch: String,
    pub epoch_seq: u64,
    pub value: Value,
}

/// One Pi process, and the threads that read and write it.
pub struct Bridge {
    generation: u64,
    epoch: String,
    inner: Arc<Inner>,
}

struct Inner {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    /// RPC id → the caller waiting for that answer.
    waiting: Mutex<HashMap<String, SyncSender<Value>>>,
    /// Where records go. Bounded, on purpose.
    sink: SyncSender<Record>,
    /// Set when the process exits, the stream saturates, or the bridge is closed.
    closed: Mutex<Option<String>>,
    /// Set when *we* stopped the process, before anything else knows. The reader
    /// thread puts this on the exit record, which is what lets the projection tell
    /// a runtime the daemon retired from one that died: the first is a decision,
    /// the second is a failure, and only the second interrupts a run.
    stopped: std::sync::atomic::AtomicBool,
    stderr_tail: Mutex<Vec<u8>>,
    readers: Mutex<Vec<std::thread::JoinHandle<()>>>,
    /// The slash commands Pi last pushed. Pi says them once its process is up, so
    /// this is the only place they are kept.
    commands: Mutex<Vec<SlashCommand>>,
    /// The program's own wording of a record, applied before it reaches the fold.
    translate: fn(Value) -> Option<Value>,
    next_request: std::sync::atomic::AtomicU64,
    /// The per-process sequence stamped on every record, shared by the reader and
    /// by records the daemon injects. Two counters would mint the same position
    /// twice, and the store dedupes on the pair.
    next_seq: std::sync::atomic::AtomicU64,
}

impl Bridge {
    /// Starts Pi and the threads that read it. The receiver carries every record
    /// Pi sends, in order, stamped with the epoch and a per-generation sequence.
    pub fn start(
        config: &BridgeConfig,
        generation: u64,
    ) -> Result<(Bridge, Receiver<Record>), BridgeError> {
        if !config.cwd.is_dir() {
            return Err(BridgeError::Spawn(format!(
                "the workspace directory {} does not exist",
                config.cwd.display()
            )));
        }

        let mut command = Command::new(&config.program);
        command
            .args(&config.args)
            .current_dir(&config.cwd)
            // The PATH is a value we pass, not a change we make to our own
            // environment: several threads start children at once.
            .env("PATH", &config.path)
            .env("PWD", &config.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (key, value) in &config.extra_env {
            command.env(key, value);
        }
        // A new process group, so stopping a runtime can take the whole tree —
        // Pi's own children included — rather than only the process we spawned.
        #[cfg(unix)]
        command.process_group(0);

        let mut child = command
            .spawn()
            .map_err(|error| BridgeError::Spawn(error.to_string()))?;
        crate::process::track_child(&child);
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| BridgeError::Spawn("Pi's input was not piped".to_owned()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| BridgeError::Spawn("Pi's output was not piped".to_owned()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| BridgeError::Spawn("Pi's stderr was not piped".to_owned()))?;

        let (sink, records) = sync_channel(MAX_BUFFERED_RECORDS);
        let started_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        let epoch = format!("{}-{started_at}", child.id());

        let bridge = Bridge {
            generation,
            epoch: epoch.clone(),
            inner: Arc::new(Inner {
                stdin: Mutex::new(Some(stdin)),
                child: Mutex::new(Some(child)),
                waiting: Mutex::new(HashMap::new()),
                sink,
                closed: Mutex::new(None),
                stopped: std::sync::atomic::AtomicBool::new(false),
                stderr_tail: Mutex::new(Vec::new()),
                readers: Mutex::new(Vec::new()),
                commands: Mutex::new(Vec::new()),
                translate: config.translate,
                next_request: std::sync::atomic::AtomicU64::new(1),
                next_seq: std::sync::atomic::AtomicU64::new(0),
            }),
        };

        let reader = std::thread::Builder::new()
            .name(format!("nexo-pi-stdout-{generation}"))
            .spawn({
                let inner = Arc::clone(&bridge.inner);
                move || read_stdout(inner, stdout, epoch)
            })
            .map_err(|error| BridgeError::Spawn(error.to_string()))?;
        let stderr_reader = std::thread::Builder::new()
            .name(format!("nexo-pi-stderr-{generation}"))
            .spawn({
                let inner = Arc::clone(&bridge.inner);
                move || drain_stderr(inner, stderr)
            })
            .map_err(|error| BridgeError::Spawn(error.to_string()))?;
        bridge
            .inner
            .readers
            .lock()
            .expect("readers lock")
            .extend([reader, stderr_reader]);

        Ok((bridge, records))
    }

    /// Which runtime this bridge belongs to. A retired runtime's late exit is
    /// identified by this and cannot disturb the one that replaced it.
    #[must_use]
    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// The process generation, stamped on every record read.
    #[must_use]
    pub fn epoch(&self) -> &str {
        &self.epoch
    }

    #[must_use]
    pub fn is_alive(&self) -> bool {
        self.inner.closed.lock().expect("closed lock").is_none()
    }

    /// Why the bridge stopped, if it did.
    pub fn closed_reason(&self) -> Option<String> {
        self.inner.closed.lock().expect("closed lock").clone()
    }

    /// The slash commands Pi pushed, in its own order.
    #[must_use]
    pub fn commands(&self) -> Vec<SlashCommand> {
        self.inner.commands.lock().expect("commands lock").clone()
    }

    /// The last bytes Pi wrote to stderr, for a diagnostic that says more than
    /// "it exited".
    pub fn stderr_tail(&self) -> String {
        let tail = self.inner.stderr_tail.lock().expect("stderr lock");
        String::from_utf8_lossy(&tail).into_owned()
    }

    /// Writes one record. The id is added when the record does not carry one, and
    /// returned so the caller can wait for its answer.
    pub fn write(&self, record: Value) -> Result<String, BridgeError> {
        self.send(record).map(|id| id.unwrap_or_default())
    }

    fn send(&self, mut record: Value) -> Result<Option<String>, BridgeError> {
        if let Some(reason) = self.closed_reason() {
            return Err(BridgeError::Gone(reason));
        }
        let id = match record.get("id").and_then(Value::as_str) {
            Some(id) => Some(id.to_owned()),
            None => {
                let id = format!(
                    "nexo-{}-{}",
                    self.generation,
                    self.inner
                        .next_request
                        .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                );
                record["id"] = Value::String(id.clone());
                Some(id)
            }
        };

        let line = format!("{}\n", serde_json::to_string(&record).expect("serialise"));
        let mut guard = self.inner.stdin.lock().map_err(|_| BridgeError::Gone("the input lock was poisoned".to_owned()))?;
        let stdin = guard
            .as_mut()
            .ok_or_else(|| BridgeError::Gone("Pi's input is closed".to_owned()))?;
        stdin
            .write_all(line.as_bytes())
            .and_then(|()| stdin.flush())
            .map_err(|error| {
                // A write that fails means the process is gone; say so, and wake
                // anyone waiting.
                self.inner.fail("the agent's input closed");
                BridgeError::Write(error.to_string())
            })?;
        Ok(id)
    }

    /// Registers a waiter for an id *before* the record is written, so an answer
    /// that comes back immediately cannot arrive before anyone was listening.
    pub fn request(&self, record: Value, timeout: Duration) -> Result<Value, BridgeError> {
        let (reply, answer) = sync_channel(1);
        let record_id = record
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| {
                format!(
                    "nexo-{}-{}",
                    self.generation,
                    self.inner
                        .next_request
                        .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                )
            });
        let mut record = record;
        record["id"] = Value::String(record_id.clone());

        self.inner
            .waiting
            .lock()
            .expect("waiting lock")
            .insert(record_id.clone(), reply);
        // Registering first, then writing: a response cannot slip through the gap.
        let written = self.write(record);
        if let Err(error) = written {
            self.inner.waiting.lock().expect("waiting lock").remove(&record_id);
            return Err(error);
        }

        match answer.recv_timeout(timeout) {
            Ok(value) => Ok(value),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                // The request is no longer tracked. If an answer arrives later it
                // is dropped: the caller has been told the outcome is unknown, and
                // a late answer must not be mistaken for a fresh one.
                self.inner.waiting.lock().expect("waiting lock").remove(&record_id);
                Err(BridgeError::Timeout(record_id))
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                Err(BridgeError::Gone(self.closed_reason().unwrap_or_else(|| "Pi went away".to_owned())))
            }
        }
    }

    /// Stops the process and everything waiting on it. Safe to call twice.
    pub fn close(&self) {
        self.inner
            .stopped
            .store(true, std::sync::atomic::Ordering::SeqCst);
        self.inner.fail("the runtime was stopped");
        self.inner.shutdown_process();
    }

    /// Waits for the reader threads to finish, so a retired runtime leaves no
    /// thread behind holding its pipes. The wait is bounded: a reader blocked
    /// on a pipe a child of the agent still holds must not hold a retirement
    /// forever. `join_within` carries the bound; this is the one callers that
    /// wait for the process itself use.
    pub fn join(&self) {
        self.join_within(std::time::Duration::from_secs(60));
    }

    /// Waits for the reader threads to finish, but no longer than `timeout`.
    /// A reader blocked on a pipe a child of the agent still holds must not
    /// make a retirement wait for the child, which can outlive its parent by
    /// an arbitrary amount. A reader still running when the wait runs out is
    /// left behind; it ends when the pipe closes.
    pub fn join_within(&self, timeout: std::time::Duration) {
        let deadline = std::time::Instant::now() + timeout;
        let readers = {
            let mut guard = self.inner.readers.lock().expect("readers lock");
            std::mem::take(&mut *guard)
        };
        for reader in readers {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            if !wait_for_thread(reader, remaining) {
                break;
            }
        }
    }
}

/// Waits for a thread to finish, but no longer than `timeout`. A thread still
/// running at the deadline is detached, not taken back: its handle is dropped
/// inside the helper, so the thread finishes on its own. `true` when it ended.
fn wait_for_thread(handle: std::thread::JoinHandle<()>, timeout: Duration) -> bool {
    let (done, finished) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = handle.join();
        let _ = done.send(());
    });
    finished.recv_timeout(timeout).is_ok()
}

impl std::fmt::Debug for Bridge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Bridge")
            .field("generation", &self.generation)
            .field("epoch", &self.epoch)
            .field("alive", &self.is_alive())
            .finish()
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.inner.fail("the runtime was dropped");
        self.inner.shutdown_process();
    }
}

impl Inner {
    /// Marks the bridge finished and wakes every waiter. The senders are dropped,
    /// so each waiting caller sees a disconnection rather than hanging.
    fn fail(&self, reason: &str) {
        let mut closed = self.closed.lock().expect("closed lock");
        if closed.is_none() {
            *closed = Some(reason.to_owned());
        }
        drop(closed);
        let waiting = std::mem::take(&mut *self.waiting.lock().expect("waiting lock"));
        for (_id, sender) in waiting {
            drop(sender);
        }
    }

    fn shutdown_process(&self) {
        // Close the input first: Pi exits on stdin EOF, which is the polite path.
        if let Some(mut stdin) = self.stdin.lock().expect("stdin lock").take() {
            let _ = stdin.flush();
            drop(stdin);
        }
        let mut guard = self.child.lock().expect("child lock");
        if let Some(mut child) = guard.take() {
            crate::process::stop(&mut child);
        }
    }
}

/* ------------------------------------------------------------------ reading ---- */

/// Reads the agent's output one record at a time, assembling each line from
/// chunks so an over-long record is noticed while it arrives rather than after it
/// has been buffered.
fn read_stdout(inner: Arc<Inner>, mut stdout: std::process::ChildStdout, epoch: String) {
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
            let end = match newline {
                Some(position) => position,
                None => chunk.len(),
            };
            consumed += end + if newline.is_some() { 1 } else { 0 };

            // Once a record crosses the limit, discard every remaining byte up to
            // its newline. Its tail must never be parsed as an independent record.
            if oversize {
                if newline.is_some() {
                    oversize = false;
                }
                continue;
            }
            line.extend_from_slice(&chunk[..end]);
            if line.len() > MAX_RECORD_BYTES {
                skip_oversize(&mut line, &inner, &epoch, &mut oversize);
                // The record ended in this same chunk: the next one starts fresh.
                if newline.is_some() {
                    oversize = false;
                }
                continue;
            }
            if newline.is_none() {
                continue;
            }
            let text = String::from_utf8_lossy(&line).into_owned();
            line.clear();
            let trimmed = text.trim();
            if trimmed.is_empty() {
                continue;
            }
            let value = match serde_json::from_str::<Value>(trimmed) {
                Ok(value) => value,
                // A record that is not JSON is reported, not fatal: one bad line
                // must not end a thread's transcript.
                Err(error) => serde_json::json!({
                    "type": "bridge_error",
                    "error": format!("the agent wrote a record that is not JSON: {error}"),
                    "line": trimmed.chars().take(200).collect::<String>(),
                }),
            };
            ingest(&inner, &epoch, value);
        }
    }

    // The output closed. Report the exit, then wake everyone still waiting.
    let reason = inner.closed_reason_or("the agent closed its output");
    let exit = serde_json::json!({
        "type": "process_exit",
        "epoch": epoch,
        "reason": reason,
        "stopped": inner.stopped.load(std::sync::atomic::Ordering::SeqCst),
    });
    deliver_final(&inner, stamp(&inner, &epoch, exit));
    inner.fail(&reason);
}

/// Routes one line: the answer to whoever is waiting for it, then the record the
/// fold sees. Pi answers with `type: "response"` and everything it writes is a
/// record, so both questions are answered from the same line.
fn ingest(inner: &Arc<Inner>, epoch: &str, value: Value) {
    remember_commands(inner, &value);
    if value.get("type").and_then(Value::as_str) == Some("response")
        && let Some(id) = value.get("id").and_then(Value::as_str)
        && let Some(sender) = inner.waiting.lock().expect("waiting lock").remove(id)
    {
        let _ = sender.send(value.clone());
    }
    if let Some(value) = (inner.translate)(value) {
        deliver(inner, stamp(inner, epoch, value));
    }
}

/// Keeps the slash commands Pi pushed.
///
/// Pi announces them with a record of its own (`available_commands_update`) rather
/// than answering for them, and the projection ignores that record — it is a
/// composer affordance, not a transcript row — so the list is kept here.
fn remember_commands(inner: &Inner, value: &Value) {
    if value.get("type").and_then(Value::as_str) != Some("available_commands_update") {
        return;
    }
    let Some(rows) = value.get("commands").and_then(Value::as_array) else {
        return;
    };
    let commands: Vec<SlashCommand> = rows
        .iter()
        .filter_map(|row| {
            let name = row.get("name").and_then(Value::as_str)?;
            Some(SlashCommand {
                name: name.to_owned(),
                description: row
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                source: row
                    .get("source")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
            })
        })
        .collect();
    *inner.commands.lock().expect("commands lock") = commands;
}

/// Stamps one record with the position it holds in this process generation.
fn stamp(inner: &Inner, epoch: &str, value: Value) -> Record {
    Record {
        epoch: epoch.to_owned(),
        epoch_seq: inner.next_seq.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1,
        value,
    }
}

fn skip_oversize(line: &mut Vec<u8>, inner: &Arc<Inner>, epoch: &str, oversize: &mut bool) {
    *oversize = true;
    line.clear();
    let record = serde_json::json!({
        "type": "bridge_error",
        "error": format!("the agent wrote a record larger than {MAX_RECORD_BYTES} bytes; it was skipped"),
    });
    deliver(inner, stamp(inner, epoch, record));
}

/// Hands one record to the ingest side, or declares the runtime failing when that
/// side cannot keep up. Silently dropping a record is the one thing not allowed:
/// the transcript would look complete and not be.
fn deliver(inner: &Arc<Inner>, record: Record) {
    match inner.sink.try_send(record) {
        Ok(()) => {}
        Err(TrySendError::Full(_)) => {
            // A marker record cannot fit either — the queue is full, which is the
            // whole problem. What the stream was cut short becomes the bridge's
            // reason, and the record that closes the stream carries it, so the fold
            // and the user learn the transcript is incomplete rather than merely
            // short.
            inner.fail("the agent's event stream was not consumed");
            inner.shutdown_process();
        }
        // Nobody is listening: the runtime is finished.
        Err(TrySendError::Disconnected(_)) => inner.fail("the event stream was closed"),
    }
}

/// Hands over the record that ends a stream.
///
/// A flood can leave the queue full at the exact moment the process exits, and the
/// ordinary path refuses to wait — right for a flood, wrong for this record. A fold
/// that never sees it has no way to learn the turn ended: the run stays open, the
/// thread stays Running, and there is no error for a person to see. So this record
/// waits for a slot, and if none opens it says so out loud rather than leaving the
/// transcript to look merely unfinished.
///
/// `SyncSender::send_timeout` is not available on this toolchain, and a plain
/// blocking `send` could hang a retiring runtime's reader thread forever, so the
/// wait is bounded by hand: one poll every few milliseconds, for at most
/// [`FINAL_DELIVERY_WAIT`].
fn deliver_final(inner: &Arc<Inner>, record: Record) {
    let deadline = Instant::now() + FINAL_DELIVERY_WAIT;
    let mut record = record;
    loop {
        match inner.sink.try_send(record) {
            Ok(()) => return,
            Err(TrySendError::Full(given)) => {
                record = given;
                if Instant::now() >= deadline {
                    // Nothing is reading this stream, so its transcript is known to
                    // be incomplete. The fold cannot be told — telling it needs the
                    // slot that is not there — so this goes to the daemon's log.
                    eprintln!(
                        "nexo-bridge: the exit of process {} could not be handed to the \
                         fold; its transcript is incomplete (last record read: {})",
                        record.epoch, record.epoch_seq
                    );
                    return;
                }
                std::thread::sleep(Duration::from_millis(2));
            }
            // The fold gave up already; there is nobody left to tell.
            Err(TrySendError::Disconnected(_)) => return,
        }
    }
}

impl Inner {
    fn closed_reason_or(&self, fallback: &str) -> String {
        self.closed
            .lock()
            .expect("closed lock")
            .clone()
            .unwrap_or_else(|| fallback.to_owned())
    }
}

/// Keeps the last [`STDERR_TAIL_BYTES`] of the agent's stderr.
fn drain_stderr(inner: Arc<Inner>, mut stderr: std::process::ChildStderr) {
    let mut buffer = [0_u8; 8 * 1024];
    while let Ok(read) = stderr.read(&mut buffer) {
        if read == 0 {
            break;
        }
        let mut tail = inner.stderr_tail.lock().expect("stderr lock");
        tail.extend_from_slice(&buffer[..read]);
        if tail.len() > STDERR_TAIL_BYTES {
            let excess = tail.len() - STDERR_TAIL_BYTES;
            tail.drain(0..excess);
        }
    }
}

/* ------------------------------------------------------------------- timing ---- */

/// How long a caller waits for Pi to answer one request.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// A clock the tests can drive; production code uses the real one.
pub struct Deadline(pub Instant);

impl Deadline {
    #[must_use]
    pub fn after(duration: Duration) -> Deadline {
        Deadline(Instant::now() + duration)
    }

    #[must_use]
    pub fn remaining(&self) -> Duration {
        self.0.saturating_duration_since(Instant::now())
    }
}
