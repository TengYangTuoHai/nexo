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

use crate::bridge::{Bridge, BridgeConfig, BridgeError, Record, REQUEST_TIMEOUT};
use crate::dshweb::DshSession;
use crate::dshweb::host::HostConfig;
use crate::env::Environment;
use nexo_proto::entities::{AgentKind, ThreadId, WorkMode};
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
    /// The checkout the process was started in. Neither agent can move a running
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
        self.live
            .values()
            .filter(|runtime| runtime.transport.is_alive())
            .count()
    }

    /// Returns the thread's runtime, starting one if there is none live.
    pub fn ensure(&mut self, spec: &RuntimeSpec) -> Result<StartOutcome, RuntimeError> {
        if let Some(existing) = self.live.get(&spec.thread_id) {
            if existing.transport.is_alive() && existing.workspace == spec.workspace {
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
                retired.transport.close();
                retired.transport.join();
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
            .resolve_agent(spec.agent)
            .map_err(|error| RuntimeError::PiMissing(error.to_string()))?;

        let generation = self.next_generation;
        self.next_generation += 1;

        let config = BridgeConfig {
            program: launch.program.clone(),
            path: launch.path.clone(),
            cwd: spec.workspace.clone(),
            // Pi's own line protocol. Harness is not started here: it has no
            // per-thread process, so its transport takes the program and PATH and
            // joins the host that serves every thread.
            args: vec!["--mode".to_owned(), "rpc".to_owned()],
            extra_env: Vec::new(),
        };

        // Starting the transport is where an agent's own handshake happens: Pi's
        // `get_state` and session switch, Harness's host boot and session create or
        // resume. Both are `open` here and both can refuse, which leaves nothing
        // running rather than a half-open process.
        let started: Result<(Arc<dyn Transport>, Receiver<Record>, Option<String>), RuntimeError> =
            match spec.agent {
                AgentKind::Pi => Bridge::start(&config, generation)
                    .map_err(|error| RuntimeError::Startup(error.to_string()))
                    .and_then(|(bridge, records)| {
                        let transport: Arc<dyn Transport> = Arc::new(bridge);
                        let session = open_pi(&*transport, spec.resume_session.as_deref())?;
                        Ok((transport, records, session))
                    }),
                AgentKind::Dsh => {
                    // The web host has its own idea of a program and a PATH: a
                    // session names its own directory, and the host serves every
                    // thread at once.
                    let host_config = HostConfig {
                        program: launch.program.clone(),
                        path: launch.path.clone(),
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
            };
        let (transport, records, session_file) = match started {
            Ok(started) => started,
            Err(error) => return Err(error),
        };

        let runtime = Arc::new(Runtime {
            thread_id: spec.thread_id.clone(),
            runtime_id: format!("{}-g{generation}", spec.thread_id),
            generation,
            workspace: spec.workspace.clone(),
            transport,
            dispatch: Mutex::new(()),
            session_file: Mutex::new(session_file),
            records: Mutex::new(Some(records)),
        });
        let handle = RuntimeHandle {
            inner: Arc::clone(&runtime),
        };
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
                .filter(|(_, runtime)| runtime.transport.is_alive())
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
            runtime.transport.close();
            runtime.transport.join();
        }
    }
}

impl Drop for RuntimeManager {
    fn drop(&mut self) {
        self.shutdown();
    }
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
