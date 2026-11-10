//! Which threads have a Pi process, and how one is started, reused or retired.
//!
//! The unit of ownership is the thread: one thread, one Pi process, one working
//! directory. That falls out of Pi's RPC, which cannot move a running process to a
//! new checkout, so a thread in a worktree needs its own process.
//!
//! What the manager guarantees:
//!
//! * **Reuse before restart.** Asking for a thread that already has a live process
//!   hands back that process. Starting a second one would fork the transcript.
//! * **A fixed startup order.** Spawn, then `get_state`, then — when resuming —
//!   `switch_session` followed by another `get_state`. A prompt sent before the
//!   session is confirmed lands in whichever session Pi happens to have open.
//! * **One write at a time per thread.** Pi's RPC does not order concurrent
//!   requests, so "did the queue change before the prompt?" would be unanswerable.
//!   Different threads are unaffected.
//! * **A ceiling on concurrency.** Each process is memory and file descriptors;
//!   past the limit the answer is a refusal the client can show, not a fork bomb.
//! * **Retirement is by generation.** A killed process that reports its exit late
//!   must not mark the runtime that replaced it as gone.

use crate::bridge::{Bridge, BridgeConfig, BridgeError, Record, REQUEST_TIMEOUT};
use crate::env::Environment;
use nexo_proto::entities::ThreadId;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// How many Pi processes one daemon will run at once.
pub const MAX_CONCURRENT_RUNTIMES: usize = 16;

/// Why a runtime could not be used. Each case is a different thing for the user to
/// fix, which is why they are not collapsed into one string.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuntimeError {
    /// The checkout the thread points at is not there.
    WorkspaceMissing(String),
    /// Pi itself could not be found, or the interpreter it needs is missing.
    PiMissing(String),
    /// Pi was found but the process could not be started.
    Startup(String),
    /// Too many threads already have a process.
    AtCapacity { limit: usize },
    /// The process went away.
    Gone(String),
    /// Pi answered, and the answer was an error.
    Pi(String),
    /// Pi did not answer. Whether it acted is not known.
    Timeout(String),
    /// Nothing was running for that thread.
    NotStarted,
}

impl RuntimeError {
    /// Whether the caller may try the same operation again after starting the
    /// runtime. A timeout is deliberately not retryable blindly: the side effect
    /// may already have happened.
    #[must_use]
    pub fn is_definite(&self) -> bool {
        !matches!(self, RuntimeError::Timeout(_))
    }
}

impl std::fmt::Display for RuntimeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RuntimeError::WorkspaceMissing(path) => {
                write!(f, "that thread's workspace is gone: {path}")
            }
            RuntimeError::PiMissing(reason) => write!(f, "{reason}"),
            RuntimeError::Startup(reason) => write!(f, "Pi could not be started: {reason}"),
            RuntimeError::AtCapacity { limit } => write!(
                f,
                "{limit} threads already have a running Pi process; close one before opening another"
            ),
            RuntimeError::Gone(reason) => write!(f, "Pi is no longer running: {reason}"),
            RuntimeError::Pi(reason) => write!(f, "Pi reported: {reason}"),
            RuntimeError::Timeout(id) => write!(
                f,
                "Pi did not answer request {id}; whether it acted is not known"
            ),
            RuntimeError::NotStarted => write!(f, "that thread has no running Pi process"),
        }
    }
}

impl std::error::Error for RuntimeError {}

impl From<BridgeError> for RuntimeError {
    fn from(error: BridgeError) -> Self {
        match error {
            BridgeError::Spawn(reason) => RuntimeError::Startup(reason),
            BridgeError::Gone(reason) => RuntimeError::Gone(reason),
            BridgeError::Timeout(id) => RuntimeError::Timeout(id),
            BridgeError::Write(reason) => RuntimeError::Gone(reason),
            BridgeError::Saturated => RuntimeError::Gone("Pi's event stream was not consumed".to_owned()),
        }
    }
}

/// What a runtime needs to exist.
#[derive(Debug, Clone)]
pub struct RuntimeSpec {
    pub thread_id: ThreadId,
    /// The checkout this thread works in. Pi is started there; it is never asked
    /// to change directory afterwards.
    pub workspace: PathBuf,
    /// A stored session to resume. Without it Pi opens a fresh session.
    pub resume_session: Option<String>,
}

/// Whether asking for a runtime created a process or reused one. Only a new
/// process has a record stream to read, and it can be taken exactly once: a second
/// reader would split the transcript between them.
#[derive(Debug)]
pub enum StartOutcome {
    Started { handle: RuntimeHandle },
    Reused { handle: RuntimeHandle },
}

/// A live runtime, cheap to clone.
#[derive(Clone)]
pub struct RuntimeHandle {
    inner: Arc<Runtime>,
}

struct Runtime {
    thread_id: ThreadId,
    runtime_id: String,
    generation: u64,
    /// The checkout the process was started in. Pi cannot move a running process,
    /// so a thread that changes checkout needs a new process.
    workspace: PathBuf,
    bridge: Bridge,
    /// Serialises writes for this thread only.
    dispatch: Mutex<()>,
    /// The session Pi confirmed, learned from `get_state`. A restart resumes it.
    session_file: Mutex<Option<String>>,
    /// The process's records, until someone takes them to fold. Holding them here
    /// rather than handing them to `ensure` means dropping them by accident cannot
    /// silently end the stream; a stream nobody reads still fails loudly.
    records: Mutex<Option<Receiver<Record>>>,
}

impl RuntimeHandle {
    #[must_use]
    pub fn thread_id(&self) -> &str {
        &self.inner.thread_id
    }

    #[must_use]
    pub fn runtime_id(&self) -> &str {
        &self.inner.runtime_id
    }

    /// Which process generation this handle refers to. A late exit carrying an
    /// older generation belongs to a runtime that has already been replaced.
    #[must_use]
    pub fn generation(&self) -> u64 {
        self.inner.generation
    }

    #[must_use]
    pub fn epoch(&self) -> &str {
        self.inner.bridge.epoch()
    }

    #[must_use]
    pub fn is_alive(&self) -> bool {
        self.inner.bridge.is_alive()
    }

    pub fn session_file(&self) -> Option<String> {
        self.inner.session_file.lock().expect("session lock").clone()
    }

    pub fn stderr_tail(&self) -> String {
        self.inner.bridge.stderr_tail()
    }

    /// Sends one record and waits for the answer. Holding the thread's dispatch
    /// lock for the whole exchange is what makes the per-thread call chain
    /// sequential.
    pub fn request(&self, record: Value, timeout: Duration) -> Result<Value, RuntimeError> {
        let _guard = self
            .inner
            .dispatch
            .lock()
            .map_err(|_| RuntimeError::Gone("the dispatch lock was poisoned".to_owned()))?;
        let answer = self.inner.bridge.request(record, timeout)?;
        Ok(answer)
    }

    /// Sends one record and waits, with the standard timeout.
    pub fn ask(&self, record: Value) -> Result<Value, RuntimeError> {
        self.request(record, REQUEST_TIMEOUT)
    }

    /// Writes one record and waits for nothing. This is for what Pi itself does
    /// not answer: an `extension_ui_response` is matched by id inside Pi, not
    /// answered on the stream, so waiting for a reply would hang until the
    /// timeout and then report a result that was never in doubt.
    ///
    /// It deliberately does not take the dispatch lock. That lock exists to keep
    /// *multi-step* command sequences in a known order; one record reaches Pi's
    /// stdin whole under the bridge's own write lock, and a dialog answer is not
    /// part of any sequence.
    pub fn write(&self, record: Value) -> Result<(), RuntimeError> {
        self.inner.bridge.write(record)?;
        Ok(())
    }

    /// Stops this runtime's process. Idempotent.
    pub fn stop(&self) {
        self.inner.bridge.close();
        self.inner.bridge.join();
    }
}

impl std::fmt::Debug for RuntimeHandle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RuntimeHandle")
            .field("thread", &self.inner.thread_id)
            .field("generation", &self.inner.generation)
            .field("alive", &self.is_alive())
            .finish()
    }
}

/// The set of live runtimes.
pub struct RuntimeManager {
    environment: Environment,
    limit: usize,
    next_generation: u64,
    live: HashMap<ThreadId, Arc<Runtime>>,
}

impl RuntimeManager {
    #[must_use]
    pub fn new(environment: Environment, limit: usize) -> RuntimeManager {
        RuntimeManager {
            environment,
            limit: limit.max(1),
            next_generation: 1,
            live: HashMap::new(),
        }
    }

    /// The environment currently used for spawns.
    #[must_use]
    pub fn environment(&self) -> Environment {
        self.environment.clone()
    }

    /// Replaces the environment used for future spawns. Nothing already running is
    /// restarted: a PATH change does not move a live process.
    pub fn set_environment(&mut self, environment: Environment) {
        self.environment = environment;
    }

    #[must_use]
    pub fn running(&self) -> usize {
        self.live.values().filter(|runtime| runtime.bridge.is_alive()).count()
    }

    /// Returns the thread's runtime, starting one if there is none live.
    pub fn ensure(&mut self, spec: &RuntimeSpec) -> Result<StartOutcome, RuntimeError> {
        if let Some(existing) = self.live.get(&spec.thread_id) {
            if existing.bridge.is_alive() && existing.workspace == spec.workspace {
                return Ok(StartOutcome::Reused {
                    handle: RuntimeHandle {
                        inner: Arc::clone(existing),
                    },
                });
            }
            // Either the process died, or the thread moved to another checkout.
            // Reusing a process rooted in the old one would run the thread's next
            // prompt in a directory it no longer belongs to, so it goes first.
            let retired = self.live.remove(&spec.thread_id);
            if let Some(retired) = retired {
                retired.bridge.close();
                retired.bridge.join();
            }
        }

        if self.running() >= self.limit {
            return Err(RuntimeError::AtCapacity { limit: self.limit });
        }

        if !spec.workspace.is_dir() {
            return Err(RuntimeError::WorkspaceMissing(
                spec.workspace.to_string_lossy().into_owned(),
            ));
        }

        let launch = self
            .environment
            .resolve_pi()
            .map_err(|error| RuntimeError::PiMissing(error.to_string()))?;

        let generation = self.next_generation;
        self.next_generation += 1;

        let bridge_config = BridgeConfig {
            program: launch.program,
            path: launch.path,
            cwd: spec.workspace.clone(),
            args: vec!["--mode".to_owned(), "rpc".to_owned()],
            extra_env: Vec::new(),
        };
        let (bridge, records) = Bridge::start(&bridge_config, generation)
            .map_err(|error| RuntimeError::Startup(error.to_string()))?;
        let _ = &records;

        let runtime = Arc::new(Runtime {
            thread_id: spec.thread_id.clone(),
            runtime_id: format!("{}-g{generation}", spec.thread_id),
            generation,
            workspace: spec.workspace.clone(),
            bridge,
            dispatch: Mutex::new(()),
            session_file: Mutex::new(None),
            records: Mutex::new(Some(records)),
        });
        let handle = RuntimeHandle {
            inner: Arc::clone(&runtime),
        };

        // The startup order is not a detail: a prompt sent before the session is
        // confirmed goes to whatever session Pi happens to have open.
        if let Err(error) = confirm_state(&handle).and_then(|_| {
            match spec.resume_session.as_deref() {
                Some(file) if !file.is_empty() => resume_session(&handle, file),
                _ => Ok(()),
            }
        }) {
            handle.stop();
            return Err(error);
        }

        self.live.insert(spec.thread_id.clone(), Arc::clone(&runtime));
        Ok(StartOutcome::Started { handle })
    }

    /// Takes the record stream of a thread's runtime, once. Whoever takes it owns
    /// the fold for that process; while nobody holds it, records queue up and the
    /// runtime is declared failing rather than accumulating without bound.
    pub fn take_records(&self, thread_id: &str) -> Option<Receiver<Record>> {
        self.live
            .get(thread_id)
            .and_then(|runtime| runtime.records.lock().expect("records lock").take())
    }

    /// The live runtime for a thread, if there is one.
    pub fn handle(&self, thread_id: &str) -> Option<RuntimeHandle> {
        self.live.get(thread_id).map(|runtime| RuntimeHandle {
            inner: Arc::clone(runtime),
        })
    }

    /// Which threads have a live process. A caller deciding what to retire reads
    /// this rather than asking per thread, because the set is bounded by the
    /// limit and the thread list is not.
    #[must_use]
    pub fn live_threads(&self) -> Vec<ThreadId> {
        self.live
            .iter()
            .filter(|(_, runtime)| runtime.bridge.is_alive())
            .map(|(thread_id, _)| thread_id.clone())
            .collect()
    }

    /// Stops a thread's runtime and forgets it.
    pub fn retire(&mut self, thread_id: &str) -> Option<RuntimeHandle> {
        self.live.remove(thread_id).map(|runtime| {
            let handle = RuntimeHandle {
                inner: Arc::clone(&runtime),
            };
            handle.stop();
            handle
        })
    }

    /// Retires a runtime only if it is still the current one for that thread.
    /// A process that exits late, after being replaced, must not take the
    /// replacement down with it.
    pub fn retire_if_generation(&mut self, thread_id: &str, generation: u64) -> bool {
        match self.live.get(thread_id) {
            Some(runtime) if runtime.generation == generation => {
                self.retire(thread_id);
                true
            }
            _ => false,
        }
    }

    /// Stops everything. Called when the daemon shuts down.
    pub fn shutdown(&mut self) {
        let runtimes: Vec<_> = self.live.drain().map(|(_, runtime)| runtime).collect();
        for runtime in runtimes {
            runtime.bridge.close();
            runtime.bridge.join();
        }
    }
}

impl Drop for RuntimeManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/* ------------------------------------------------------------- startup order ---- */

/// Asks Pi what session it has open, and remembers the answer.
fn confirm_state(handle: &RuntimeHandle) -> Result<(), RuntimeError> {
    let answer = handle.ask(json!({ "type": "get_state" }))?;
    if answer.get("success").and_then(Value::as_bool) != Some(true) {
        return Err(RuntimeError::Pi(pi_error_text(&answer)));
    }
    if let Some(file) = answer
        .get("data")
        .and_then(|data| data.get("sessionFile"))
        .and_then(Value::as_str)
    {
        *handle.inner.session_file.lock().expect("session lock") = Some(file.to_owned());
    }
    Ok(())
}

/// Points Pi at a stored session, then re-reads the state: the session's model and
/// thinking level are Pi's, not ours, and a later command must not run against the
/// values from before the switch.
fn resume_session(handle: &RuntimeHandle, file: &str) -> Result<(), RuntimeError> {
    let answer = handle.ask(json!({ "type": "switch_session", "sessionPath": file }))?;
    if answer.get("success").and_then(Value::as_bool) != Some(true) {
        return Err(RuntimeError::Pi(format!(
            "Pi could not resume the session {file}: {}",
            pi_error_text(&answer)
        )));
    }
    *handle.inner.session_file.lock().expect("session lock") = Some(file.to_owned());
    confirm_state(handle)
}

fn pi_error_text(answer: &Value) -> String {
    answer
        .get("error")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .unwrap_or("Pi refused the request")
        .to_owned()
}
