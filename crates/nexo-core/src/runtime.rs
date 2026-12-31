//! Which threads have an agent process, and how one is started, reused or retired.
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
//! * **A start does not hold the table.** A start is seconds — a harness host boots,
//!   a Pi session is confirmed — so the table it reserves in is locked to decide,
//!   not to wait. Reads of other threads, and the queries a thread can answer
//!   without its process, do not queue behind somebody else's boot; a second caller
//!   wanting the same thread waits for that one start rather than opening a second
//!   process over one conversation.
//! * **A stop does not hold the table either.** Stopping a process can wait on a
//!   child that still holds its pipes, so a retirement removes the runtime under
//!   the lock and stops it after. The table must not be held for a process that
//!   is dying at its own pace.

use crate::bridge::{Bridge, BridgeConfig, BridgeError, Record, REQUEST_TIMEOUT};
use crate::codex::CodexSession;
use crate::codex::host::HostConfig as CodexHostConfig;
use crate::dshweb::DshSession;
use crate::dshweb::host::HostConfig;
use crate::env::{AgentLaunch, Environment};
use nexo_proto::entities::{AgentKind, Model, ThreadId, WorkMode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// How many Pi processes one daemon will run at once.
pub const MAX_CONCURRENT_RUNTIMES: usize = 16;

/// How long a caller waits for a start somebody else is performing on the same
/// thread before reporting it as stuck. A start is bounded by the agents' own
/// handshakes (a harness profile gets `READY_TIMEOUT`), so this only catches a
/// start that will never report at all.
const START_WAIT: Duration = Duration::from_secs(180);

/// How often a waiting caller looks again. The signal is what normally wakes it;
/// the tick is the floor under a starter that never signals.
const START_TICK: Duration = Duration::from_millis(200);

/// How long a retirement waits for a dying process's reader threads before
/// leaving them to finish on their own. The stop itself is bounded by the
/// process teardown, and the readers end when the pipes close; a child of the
/// agent holding a pipe open can keep them waiting arbitrarily long, and the
/// table must not wait with them.
const STOP_JOIN_WAIT: Duration = Duration::from_secs(5);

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

/// Choices applied to a confirmed session before its first prompt is dispatched.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct InitialSessionOptions {
    pub model: Option<Model>,
    pub thinking_level: Option<String>,
}

impl InitialSessionOptions {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.model.is_none() && self.thinking_level.is_none()
    }
}

/// What the daemon needs from one agent process.
///
/// The two transports differ in protocol and in what a "request" is, but they
/// agree on the shape of ownership: one process generation, a stamped record
/// stream, a way to ask, a way to say, and a way to stop. Everything above this
/// trait — the runtime table, the service, the fold — is written against it, so
/// adding an agent is adding a transport rather than a second daemon.
pub trait Transport: Send + Sync {
    /// The process generation, stamped on every record read.
    fn epoch(&self) -> &str;
    fn is_alive(&self) -> bool;
    /// The last of what the process wrote to stderr, for a diagnostic.
    fn stderr_tail(&self) -> String;
    /// Sends one command in this daemon's vocabulary and waits for its answer.
    fn request(&self, record: Value, timeout: Duration) -> Result<Value, BridgeError>;
    /// Applies initial choices as one ordered operation. A refusal stops the
    /// sequence before any later choice or the state refresh can be sent.
    fn configure_initial(
        &self,
        options: &InitialSessionOptions,
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        if options.is_empty() {
            return Ok(json!({ "success": true }));
        }
        if let Some(model) = &options.model {
            let answer = self.request(
                json!({ "type": "set_model", "provider": model.provider, "modelId": model.id }),
                timeout,
            )?;
            if answer.get("success").and_then(Value::as_bool) != Some(true) {
                return Ok(answer);
            }
        }
        if let Some(level) = &options.thinking_level {
            let answer = self.request(
                json!({ "type": "set_thinking_level", "level": level }),
                timeout,
            )?;
            if answer.get("success").and_then(Value::as_bool) != Some(true) {
                return Ok(answer);
            }
        }
        self.request(json!({ "type": "get_state" }), timeout)
    }
    /// Sends one record and waits for nothing.
    fn write(&self, record: Value) -> Result<(), BridgeError>;
    /// The work modes this agent offers right now. Empty means the agent defines
    /// none and the daemon's own vocabulary is the catalog.
    fn work_modes(&self) -> Vec<nexo_proto::entities::WorkModeOption> {
        Vec::new()
    }
    /// The slash commands this agent advertises, in its own order.
    fn commands(&self) -> Vec<crate::bridge::SlashCommand> {
        Vec::new()
    }
    /// More of one background job's output than its row carries.
    fn job_output(&self, _job_id: &str) -> Option<String> {
        None
    }
    fn close(&self);
    fn join(&self);
    /// Like [`Self::join`], but waits at most `timeout` for the reader threads
    /// to end. A reader blocked on a pipe a child of the agent still holds
    /// must not make a retirement wait for the child, which can outlive its
    /// parent by an arbitrary amount. The default polls `join` until the
    /// budget runs out, so a transport whose `join` itself blocks on a pipe
    /// must override this with a bounded wait of its own.
    fn join_within(&self, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            self.join();
            if self.is_alive() {
                std::thread::sleep(Duration::from_millis(5));
            } else {
                break;
            }
        }
    }
}

impl Transport for Bridge {
    fn epoch(&self) -> &str {
        Bridge::epoch(self)
    }

    fn is_alive(&self) -> bool {
        Bridge::is_alive(self)
    }

    fn stderr_tail(&self) -> String {
        Bridge::stderr_tail(self)
    }

    fn request(&self, record: Value, timeout: Duration) -> Result<Value, BridgeError> {
        Bridge::request(self, record, timeout)
    }

    fn write(&self, record: Value) -> Result<(), BridgeError> {
        Bridge::write(self, record).map(|_id| ())
    }

    fn close(&self) {
        Bridge::close(self)
    }

    fn join(&self) {
        Bridge::join(self)
    }

    fn join_within(&self, timeout: Duration) {
        Bridge::join_within(self, timeout)
    }

    fn commands(&self) -> Vec<crate::bridge::SlashCommand> {
        Bridge::commands(self)
    }
}

/// What a runtime needs to exist.
#[derive(Debug, Clone)]
pub struct RuntimeSpec {
    pub thread_id: ThreadId,
    /// Which agent runs this thread. It decides the program, the transport and
    /// what the process is told to resume.
    pub agent: AgentKind,
    /// What this thread may do without asking. A transport that can ask is told
    /// here rather than by a command afterwards, so a restarted process is never
    /// running a mode the row does not name.
    pub work_mode: WorkMode,
    /// The checkout this thread works in. The agent is started there; neither
    /// transport can move a running process to another directory afterwards.
    pub workspace: PathBuf,
    /// A stored session to resume, in whatever form this agent names one.
    pub resume_session: Option<String>,
    /// The composition a fresh harness session is built from, when the person
    /// picked one. It is only read when there is no session to resume: a stored
    /// conversation keeps the composition its own log records.
    pub agent_preset: Option<String>,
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
    /// The checkout the process was started in. No agent can move a running
    /// process, so a thread that changes checkout needs a new process.
    workspace: PathBuf,
    transport: Arc<dyn Transport>,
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
        self.inner.transport.epoch()
    }

    #[must_use]
    pub fn is_alive(&self) -> bool {
        self.inner.transport.is_alive()
    }

    pub fn session_file(&self) -> Option<String> {
        self.inner.session_file.lock().expect("session lock").clone()
    }

    pub fn stderr_tail(&self) -> String {
        self.inner.transport.stderr_tail()
    }

    /// The work modes this runtime's agent offers, straight from the agent.
    pub fn work_modes(&self) -> Vec<nexo_proto::entities::WorkModeOption> {
        self.inner.transport.work_modes()
    }

    /// The slash commands this runtime's agent advertises.
    pub fn commands(&self) -> Vec<crate::bridge::SlashCommand> {
        self.inner.transport.commands()
    }

    /// One background job's retained output, when the agent keeps more than the row.
    pub fn job_output(&self, job_id: &str) -> Option<String> {
        self.inner.transport.job_output(job_id)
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
        let answer = self.inner.transport.request(record, timeout)?;
        Ok(answer)
    }

    /// Applies the first prompt's choices under the same dispatch lock as other
    /// commands, without sending that prompt. The caller can therefore distinguish
    /// preparation failure from a prompt whose dispatch outcome is unknown.
    pub fn configure_initial(
        &self,
        options: &InitialSessionOptions,
        timeout: Duration,
    ) -> Result<(), RuntimeError> {
        if options.is_empty() {
            return Ok(());
        }
        let _guard = self
            .inner
            .dispatch
            .lock()
            .map_err(|_| RuntimeError::Gone("the dispatch lock was poisoned".to_owned()))?;
        let answer = self.inner.transport.configure_initial(options, timeout)?;
        if answer.get("success").and_then(Value::as_bool) != Some(true) {
            return Err(RuntimeError::Pi(pi_error_text(&answer)));
        }
        Ok(())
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
        self.inner.transport.write(record)?;
        Ok(())
    }

    /// Stops this runtime's process. Idempotent.
    pub fn stop(&self) {
        self.inner.transport.close();
        self.inner.transport.join();
    }

    /// Stops this runtime's process, waiting at most `timeout` for its reader
    /// threads to end. A runtime whose process still holds its pipes when the
    /// wait runs out is left to finish on its own: the table has already
    /// forgotten it, and a stop that waits for a pipe is how a retirement ends
    /// up holding the table for everybody else.
    pub fn stop_within(&self, timeout: Duration) {
        self.inner.transport.close();
        self.inner.transport.join_within(timeout);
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

/// The set of live runtimes, and the lock that orders their starts and stops.
///
/// The table and the lock are one object because they answer one question: which
/// threads have a process. What a start costs, though, is seconds — a harness host
/// boots, a Pi session is confirmed — so a caller leaves the lock to do it. Holding
/// the table across that is what made one picker open block every other thread's
/// reads for as long as a boot took.
///
/// A start in flight is part of the table rather than a private matter of its
/// caller: it counts against the ceiling, and a second caller asking for the same
/// thread waits for it instead of starting a rival process over the same
/// conversation.
pub struct RuntimeManager {
    state: Mutex<State>,
    /// Signalled whenever a start in flight ends, whether it produced a process or
    /// a refusal, so a waiter can ask the table again.
    started: Condvar,
}

struct State {
    environment: Environment,
    limit: usize,
    next_generation: u64,
    live: HashMap<ThreadId, Arc<Runtime>>,
    /// The threads a caller is starting right now.
    starting: HashSet<ThreadId>,
    /// Threads retired while their start was still in flight; when `start_process`
    /// returns, `ensure` abandons and closes the runtime instead of publishing an
    /// orphan process for a deleted or retired thread.
    cancelled_starting: HashSet<ThreadId>,
    /// Wrappers for the next transports this table starts, queued by tests to
    /// stand in for a real process that does not end when its parent does.
    test_transports: Vec<TransportWrapper>,
    /// Set once `shutdown()` begins so in-flight or late callers cannot spawn
    /// orphan agent processes after teardown starts.
    stopping: bool,
}

/// Releases a thread's `starting` reservation on unwind so a panic during
/// `stop_within` or `start_process` cannot permanently wedge the thread slot.
struct StartingGuard<'a> {
    manager: &'a RuntimeManager,
    thread_id: ThreadId,
    armed: bool,
}

impl<'a> StartingGuard<'a> {
    fn new(manager: &'a RuntimeManager, thread_id: ThreadId) -> Self {
        Self {
            manager,
            thread_id,
            armed: true,
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for StartingGuard<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        if let Ok(mut state) = self.manager.state.lock() {
            state.starting.remove(&self.thread_id);
            state.cancelled_starting.remove(&self.thread_id);
        }
        self.manager.started.notify_all();
    }
}

/// What the table decided for a thread that was asked to be up.
enum Claim {
    /// A live process for this thread, which is the answer.
    Live(RuntimeHandle),
    /// This caller starts it. The reservation counts against the ceiling and keeps
    /// every other caller waiting, so it has to be published or abandoned.
    Start(StartTicket),
    /// Somebody else is starting this thread.
    Starting,
    /// The table held a dead or moved process for this thread, now removed
    /// and reserved against in `starting`. The caller stops it with the table
    /// unlocked, releases the reservation and asks again; a second caller
    /// sees `Starting` rather than racing a rival start beside the dying one.
    Replace { handle: RuntimeHandle },
}

/// A test's stand-in for a real process: wraps the transport a start produced
/// before the table publishes it.
type TransportWrapper = Box<dyn Fn(Arc<dyn Transport>) -> Arc<dyn Transport> + Send>;

/// One reserved start: what the caller was told to run, and the generation the
/// process it starts will be known by.
struct StartTicket {
    spec: RuntimeSpec,
    launch: AgentLaunch,
    generation: u64,
    /// A test's stand-in for a real process, applied when the start is published.
    wrap_transport: Option<TransportWrapper>,
}

impl RuntimeManager {
    #[must_use]
    pub fn new(environment: Environment, limit: usize) -> RuntimeManager {
        RuntimeManager {
            state: Mutex::new(State {
                environment,
                limit: limit.max(1),
                next_generation: 1,
                live: HashMap::new(),
                starting: HashSet::new(),
                cancelled_starting: HashSet::new(),
                test_transports: Vec::new(),
                stopping: false,
            }),
            started: Condvar::new(),
        }
    }

    /// Queues a wrapper for the next transport this manager starts. Tests use it
    /// to make a process that does not end when its parent does, without a real
    /// agent that behaves that way on cue. Production code never queues one.
    pub fn wrap_next_transport(&self, wrap: TransportWrapper) {
        self.state
            .lock()
            .expect("runtime table")
            .test_transports
            .push(wrap);
    }

    /// The environment currently used for spawns.
    #[must_use]
    pub fn environment(&self) -> Environment {
        self.state.lock().expect("runtime table").environment.clone()
    }

    /// Replaces the environment used for future spawns. Nothing already running is
    /// restarted: a PATH change does not move a live process.
    pub fn set_environment(&self, environment: Environment) {
        self.state.lock().expect("runtime table").environment = environment;
    }

    /// Changes the environment in place under the same lock as
    /// [`Self::set_environment`]. A background shell probe uses this to adopt
    /// only the PATH it learned, so it cannot replace a configured Pi program
    /// the user changed while the probe was running.
    pub fn update_environment(&self, update: impl FnOnce(&mut Environment)) {
        let mut state = self.state.lock().expect("runtime table");
        update(&mut state.environment);
    }

    #[must_use]
    pub fn running(&self) -> usize {
        self.state.lock().expect("runtime table").running()
    }

    /// Returns the thread's runtime, starting one if there is none live.
    ///
    /// The start runs on this thread with the table unlocked, so the length of a
    /// boot is this caller's problem alone. A caller asking for the same thread in
    /// the meantime waits for that start — two processes for one thread would fork
    /// the transcript.
    pub fn ensure(&self, spec: &RuntimeSpec) -> Result<StartOutcome, RuntimeError> {
        let deadline = Instant::now() + START_WAIT;
        loop {
            let claim = self.state.lock().expect("runtime table").claim(spec)?;
            let ticket = match claim {
                Claim::Live(handle) => return Ok(StartOutcome::Reused { handle }),
                Claim::Replace { handle } => {
                    let mut guard = StartingGuard::new(self, spec.thread_id.clone());
                    handle.stop_within(STOP_JOIN_WAIT);
                    let mut state = self.state.lock().expect("runtime table");
                    state.starting.remove(&spec.thread_id);
                    let retired = state.cancelled_starting.remove(&spec.thread_id);
                    drop(state);
                    guard.disarm();
                    self.started.notify_all();
                    if retired {
                        return Err(RuntimeError::Startup(
                            "the thread was retired while replacing its runtime".to_owned(),
                        ));
                    }
                    continue;
                }
                Claim::Start(ticket) => ticket,
                Claim::Starting => {
                    // The tick is the floor under a starter that never reports; the
                    // signal is what normally ends this wait.
                    if Instant::now() >= deadline {
                        return Err(RuntimeError::Startup(
                            "another start for this thread never reported".to_owned(),
                        ));
                    }
                    let state = self.state.lock().expect("runtime table");
                    if !state.starting.contains(&spec.thread_id) {
                        continue;
                    }
                    let _ = self
                        .started
                        .wait_timeout(state, START_TICK)
                        .expect("runtime table");
                    continue;
                }
            };
            let mut guard = StartingGuard::new(self, ticket.spec.thread_id.clone());
            let started = start_process(&ticket);
            let mut state = self.state.lock().expect("runtime table");
            let cancelled = state.cancelled_starting.remove(&ticket.spec.thread_id);
            let mut late_stop = None;
            let outcome = match started {
                Ok(runtime) if state.stopping => {
                    state.abandon(&ticket);
                    late_stop = Some(runtime);
                    Err(RuntimeError::Startup(
                        "the daemon is shutting down".to_owned(),
                    ))
                }
                Ok(runtime) if cancelled => {
                    state.abandon(&ticket);
                    late_stop = Some(runtime);
                    Err(RuntimeError::Startup(
                        "the thread was retired while starting".to_owned(),
                    ))
                }
                Ok(runtime) => Ok(StartOutcome::Started {
                    handle: state.publish(&ticket, runtime),
                }),
                Err(error) => {
                    state.abandon(&ticket);
                    Err(error)
                }
            };
            drop(state);
            guard.disarm();
            self.started.notify_all();
            if let Some(runtime) = late_stop {
                runtime.transport.close();
                runtime.transport.join_within(STOP_JOIN_WAIT);
            }
            return outcome;
        }
    }

    /// Takes the record stream of a thread's runtime, once. Whoever takes it owns
    /// the fold for that process; while nobody holds it, records queue up and the
    /// runtime is declared failing rather than accumulating without bound.
    pub fn take_records(&self, thread_id: &str) -> Option<Receiver<Record>> {
        self.state
            .lock()
            .expect("runtime table")
            .live
            .get(thread_id)
            .and_then(|runtime| runtime.records.lock().expect("records lock").take())
    }

    /// The live runtime for a thread, if there is one.
    pub fn handle(&self, thread_id: &str) -> Option<RuntimeHandle> {
        self.state
            .lock()
            .expect("runtime table")
            .live
            .get(thread_id)
            .map(|runtime| RuntimeHandle {
                inner: Arc::clone(runtime),
            })
    }

    /// Which threads have a live process. A caller deciding what to retire reads
    /// this rather than asking per thread, because the set is bounded by the
    /// limit and the thread list is not.
    #[must_use]
    pub fn live_threads(&self) -> Vec<ThreadId> {
        self.state
            .lock()
            .expect("runtime table")
            .live
            .iter()
            .filter(|(_, runtime)| runtime.transport.is_alive())
            .map(|(thread_id, _)| thread_id.clone())
            .collect()
    }

    /// Stops a thread's runtime and forgets it.
    ///
    /// Forgetting happens under the table's lock, so a replacement started
    /// beside a dying process cannot be mistaken for the runtime that is
    /// going. The stop itself runs with the table unlocked, like a start:
    /// killing a process takes as long as it takes to die, and a reader of
    /// another thread's state must not queue behind that.
    pub fn retire(&self, thread_id: &str) -> Option<RuntimeHandle> {
        let handle = {
            let mut state = self.state.lock().expect("runtime table");
            if state.starting.contains(thread_id) {
                state.cancelled_starting.insert(thread_id.to_owned());
            }
            state.remove(thread_id)?
        };
        handle.stop_within(STOP_JOIN_WAIT);
        Some(handle)
    }

    /// Retires a runtime only if it is still the current one for that thread.
    /// A process that exits late, after being replaced, must not take the
    /// replacement down with it, so the check and the removal are one step
    /// under the lock; the stop runs unlocked, as in [`Self::retire`].
    pub fn retire_if_generation(&self, thread_id: &str, generation: u64) -> bool {
        let handle = {
            let mut state = self.state.lock().expect("runtime table");
            match state.live.get(thread_id) {
                Some(runtime) if runtime.generation == generation => state.remove(thread_id),
                _ => None,
            }
        };
        if let Some(handle) = handle {
            handle.stop_within(STOP_JOIN_WAIT);
            true
        } else {
            false
        }
    }

    /// Stops everything. Called when the daemon shuts down, and again when the
    /// table itself goes away.
    pub fn shutdown(&self) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.stopping = true;
        let runtimes: Vec<_> = state.live.drain().map(|(_, runtime)| runtime).collect();
        drop(state);
        self.started.notify_all();
        for runtime in &runtimes {
            runtime.transport.close();
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        for runtime in runtimes {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            runtime.transport.join_within(remaining);
        }
    }
}

impl Drop for RuntimeManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl State {
    fn running(&self) -> usize {
        self.live
            .values()
            .filter(|runtime| runtime.transport.is_alive())
            .count()
    }

    /// Decides what a caller asking for this thread has to do, and reserves the
    /// start when the answer is that it starts one. Everything here is cheap;
    /// stopping the process a `Replace` names is the caller's, outside the lock.
    fn claim(&mut self, spec: &RuntimeSpec) -> Result<Claim, RuntimeError> {
        if self.stopping {
            return Err(RuntimeError::Startup(
                "the daemon is shutting down".to_owned(),
            ));
        }
        if let Some(existing) = self.live.get(&spec.thread_id) {
            if existing.transport.is_alive() && existing.workspace == spec.workspace {
                return Ok(Claim::Live(RuntimeHandle {
                    inner: Arc::clone(existing),
                }));
            }
            // Either the process died, or the thread moved to another checkout.
            // Reusing a process rooted in the old one would run the thread's next
            // prompt in a directory it no longer belongs to, so it goes first.
            // The stop waits for the old process, so the caller stops it once the
            // lock is free; the reservation keeps a second caller from starting
            // beside the dying one in the meantime.
            if let Some(retired) = self.live.remove(&spec.thread_id) {
                self.starting.insert(spec.thread_id.clone());
                return Ok(Claim::Replace {
                    handle: RuntimeHandle {
                        inner: Arc::clone(&retired),
                    },
                });
            }
        }

        if self.starting.contains(&spec.thread_id) {
            return Ok(Claim::Starting);
        }

        if self.running() + self.starting.len() >= self.limit {
            return Err(RuntimeError::AtCapacity { limit: self.limit });
        }

        if !spec.workspace.is_dir() {
            return Err(RuntimeError::WorkspaceMissing(
                spec.workspace.to_string_lossy().into_owned(),
            ));
        }

        let launch = self
            .environment
            .resolve_agent(spec.agent)
            .map_err(|error| RuntimeError::PiMissing(error.to_string()))?;

        let generation = self.next_generation;
        self.next_generation += 1;
        self.starting.insert(spec.thread_id.clone());
        let wrap_transport = self.test_transports.pop();
        Ok(Claim::Start(StartTicket {
            spec: spec.clone(),
            launch,
            generation,
            wrap_transport,
        }))
    }

    /// Installs the process a start produced, and releases its reservation.
    fn publish(&mut self, ticket: &StartTicket, runtime: Arc<Runtime>) -> RuntimeHandle {
        self.starting.remove(&ticket.spec.thread_id);
        let handle = RuntimeHandle {
            inner: Arc::clone(&runtime),
        };
        self.live.insert(ticket.spec.thread_id.clone(), runtime);
        handle
    }

    /// Releases a reservation whose start refused, so the next caller may try.
    fn abandon(&mut self, ticket: &StartTicket) {
        self.starting.remove(&ticket.spec.thread_id);
    }

    /// Forgets a runtime. The caller holds the lock, which is what makes a
    /// retirement of a named generation one step rather than a check and a race;
    /// the stop runs unlocked, by the caller, once the removal is done.
    fn remove(&mut self, thread_id: &str) -> Option<RuntimeHandle> {
        self.live.remove(thread_id).map(|runtime| RuntimeHandle {
            inner: Arc::clone(&runtime),
        })
    }
}

/// Starts the process a ticket names, with no lock held: this is the part of a
/// request that takes seconds.
fn start_process(ticket: &StartTicket) -> Result<Arc<Runtime>, RuntimeError> {
    type StartedTransport = (Arc<dyn Transport>, Receiver<Record>, Option<String>);
    let spec = &ticket.spec;
    let generation = ticket.generation;
    // Pi's line protocol, and omp's, which is the same one. The other agents bring
    // their own config: Harness is a resident host rather than a per-thread child,
    // Claude Code's launch carries a permission mode, Codex joins its app server.
    let pi_config = || BridgeConfig {
        program: ticket.launch.program.clone(),
        path: ticket.launch.path.clone(),
        cwd: spec.workspace.clone(),
        args: vec!["--mode".to_owned(), "rpc".to_owned()],
        extra_env: Vec::new(),
        translate: crate::bridge::passthrough,
    };

    // Starting the transport is where an agent's own handshake happens: Pi's
    // `get_state` and session switch, Harness's host boot and session create or
    // resume. Both are `open` here and both can refuse, which leaves nothing
    // running rather than a half-open process.
    let started: Result<StartedTransport, RuntimeError> =
        match spec.agent {
            AgentKind::Pi => {
                let mut translator = crate::pi_subagents::PiTranslator::default();
                Bridge::start_with_translator(&pi_config(), generation, move |record| {
                    translator.translate(record)
                })
                .map_err(|error| RuntimeError::Startup(error.to_string()))
                .and_then(|(bridge, records)| {
                    let transport: Arc<dyn Transport> = Arc::new(bridge);
                    let session = open_pi(&*transport, spec.resume_session.as_deref())?;
                    Ok((transport, records, session))
                })
            }
            AgentKind::Ei => {
                let config = crate::ei::EiConfig {
                    program: ticket.launch.program.clone(),
                    path: ticket.launch.path.clone(),
                    cwd: spec.workspace.clone(),
                    settings_file: std::env::temp_dir().join(format!(
                        "nexo-ei-{}-{}-{}.json",
                        std::process::id(),
                        generation,
                        spec.thread_id
                    )),
                    no_session: false,
                };
                crate::ei::EiSession::start(&config, generation)
                    .map_err(|error| RuntimeError::Startup(error.to_string()))
                    .and_then(|(session, records)| {
                        let transport: Arc<dyn Transport> = Arc::new(session);
                        let session = open_pi(&*transport, spec.resume_session.as_deref())?;
                        transport.request(json!({"type":"get_commands"}), REQUEST_TIMEOUT)?;
                        Ok((transport, records, session))
                    })
            }
            AgentKind::Omp => {
                // omp is a Pi fork with a session file of its own, so the same
                // startup order applies. Its approval mode is a launch option: omp
                // reads it once, when the process starts.
                let omp_config = crate::omp::OmpConfig {
                    program: ticket.launch.program.clone(),
                    path: ticket.launch.path.clone(),
                    cwd: spec.workspace.clone(),
                    work_mode: spec.work_mode.clone(),
                };
                crate::omp::OmpSession::start(&omp_config, generation)
                    .map_err(|error| RuntimeError::Startup(error.to_string()))
                    .and_then(|(session, records)| {
                        let transport: Arc<dyn Transport> = Arc::new(session);
                        let session = open_pi(&*transport, spec.resume_session.as_deref())?;
                        Ok((transport, records, session))
                    })
            }
            AgentKind::Dsh => {
                // The web host has its own idea of a program and a PATH: a session
                // names its own directory, and the host serves every thread at once.
                let host_config = HostConfig {
                    program: ticket.launch.program.clone(),
                    path: ticket.launch.path.clone(),
                };
                DshSession::start(
                    &host_config,
                    generation,
                    &spec.workspace,
                    spec.resume_session.as_deref(),
                    spec.work_mode.clone(),
                    spec.agent_preset.as_deref(),
                )
                .map_err(RuntimeError::Startup)
                .map(|(session, records)| {
                    let transport: Arc<dyn Transport> = Arc::new(session);
                    (transport, records, None)
                })
            }
            AgentKind::Codex => {
                // Codex's app server is resident too: a thread names its own
                // directory, and the host serves every thread and the catalog.
                let host_config = CodexHostConfig {
                    program: ticket.launch.program.clone(),
                    path: ticket.launch.path.clone(),
                };
                CodexSession::start(
                    &host_config,
                    generation,
                    &spec.workspace,
                    spec.resume_session.as_deref(),
                    spec.work_mode.clone(),
                )
                .map_err(RuntimeError::Startup)
                .map(|(session, records)| {
                    let transport: Arc<dyn Transport> = Arc::new(session);
                    (transport, records, None)
                })
            }
            AgentKind::Claude => {
                // Claude Code is a per-thread child like Pi, but its handshake is
                // the initialize control request rather than `get_state`, and its
                // permission mode is a launch argument.
                let claude_config = crate::claude::ClaudeConfig {
                    program: ticket.launch.program.clone(),
                    path: ticket.launch.path.clone(),
                    cwd: spec.workspace.clone(),
                    work_mode: spec.work_mode.clone(),
                    resume_session: spec.resume_session.clone(),
                    // A thread's conversation is the row's to resume.
                    persist_session: true,
                };
                crate::claude::ClaudeSession::start(&claude_config, generation)
                    .map_err(RuntimeError::Startup)
                    .map(|(session, records)| {
                        let transport: Arc<dyn Transport> = Arc::new(session);
                        (transport, records, None)
                    })
            }
            AgentKind::Agy => {
                // Google Antigravity runs its unmodified `agy acp --stdio` server
                // per thread using the user's own stored sign-in.
                let agy_config = crate::agy::AgyConfig {
                    program: ticket.launch.program.clone(),
                    path: ticket.launch.path.clone(),
                    cwd: spec.workspace.clone(),
                    work_mode: spec.work_mode.clone(),
                    resume_session: spec.resume_session.clone(),
                };
                crate::agy::AgySession::start(&agy_config, generation)
                    .map_err(RuntimeError::Startup)
                    .map(|(session, records)| {
                        let transport: Arc<dyn Transport> = Arc::new(session);
                        (transport, records, None)
                    })
            }
        };
    let (transport, records, session_file) = started?;
    let transport = match &ticket.wrap_transport {
        Some(wrap) => wrap(transport),
        None => transport,
    };

    Ok(Arc::new(Runtime {
        thread_id: spec.thread_id.clone(),
        runtime_id: format!("{}-g{generation}", spec.thread_id),
        generation,
        workspace: spec.workspace.clone(),
        transport,
        dispatch: Mutex::new(()),
        session_file: Mutex::new(session_file),
        records: Mutex::new(Some(records)),
    }))
}

/* ------------------------------------------------------------- startup order ---- */

/// Opens Pi on the session this thread owns, and reports the session file it
/// confirmed.
///
/// The order is not a detail: a prompt sent before the session is confirmed goes to
/// whatever session Pi happens to have open. So the process is asked what it has,
/// then pointed at the stored session when there is one, and asked again because
/// the session's model and thinking level are Pi's to report, not ours.
fn open_pi(transport: &dyn Transport, resume: Option<&str>) -> Result<Option<String>, RuntimeError> {
    let mut file = confirm_pi_state(transport)?;
    if let Some(stored) = resume.filter(|file| !file.is_empty()) {
        let answer = transport.request(
            json!({ "type": "switch_session", "sessionPath": stored }),
            REQUEST_TIMEOUT,
        )?;
        if answer.get("success").and_then(Value::as_bool) != Some(true) {
            return Err(RuntimeError::Pi(format!(
                "the session {stored} could not be resumed: {}",
                pi_error_text(&answer)
            )));
        }
        file = confirm_pi_state(transport)?;
    }
    Ok(file)
}

/// Asks Pi what session it has open, and returns its file.
fn confirm_pi_state(transport: &dyn Transport) -> Result<Option<String>, RuntimeError> {
    let answer = transport.request(json!({ "type": "get_state" }), REQUEST_TIMEOUT)?;
    if answer.get("success").and_then(Value::as_bool) != Some(true) {
        return Err(RuntimeError::Pi(pi_error_text(&answer)));
    }
    Ok(answer
        .get("data")
        .and_then(|data| data.get("sessionFile"))
        .and_then(Value::as_str)
        .map(str::to_owned))
}

fn pi_error_text(answer: &Value) -> String {
    answer
        .get("error")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .unwrap_or("Pi refused the request")
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::{Environment, EnvironmentConfig, PathSource};

    #[test]
    fn updating_the_path_keeps_a_program_configured_while_the_probe_ran() {
        let mut initial = Environment::detect(EnvironmentConfig {
            pi_binary: None,
            extra_path: Vec::new(),
            ..Default::default()
        });
        initial.use_cached_path("/inherited".to_owned(), PathSource::Inherited);
        let manager = RuntimeManager::new(initial, 1);

        // The user names a program while a slow branch probe is in flight.
        let mut changed = manager.environment();
        changed.set_configured_pi(Some("/opt/pi"));
        manager.set_environment(changed);

        // The probe adopts only its PATH, merged into whatever is current now.
        manager.update_environment(|environment| {
            environment.use_cached_path("/from/the/shell:/bin".to_owned(), PathSource::LoginShell);
        });
        let environment = manager.environment();
        assert_eq!(environment.configured_pi(), Some("/opt/pi"));
        assert_eq!(environment.path(), "/from/the/shell:/bin");
        assert_eq!(environment.path_source(), PathSource::LoginShell);
    }
}
