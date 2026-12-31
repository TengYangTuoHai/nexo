//! What the daemon does when a client asks for something.
//!
//! This is the layer that owns the use cases: it holds the store, the projector
//! and the runtimes, and it is the only place allowed to touch all three. The GUI
//! used to hold these rules in `App.tsx` and `src/threads.ts`; when the daemon
//! path is wired up (T6) those become a mirror of what is decided here.
//!
//! Two rules shape everything below:
//!
//! * **The receipt is written before the action.** SQLite and Pi's stdin are not
//!   one transaction, so the daemon records what it is about to do, then does it.
//!   A crash in between leaves a receipt that says "unknown" rather than a silent
//!   repeat.
//! * **Pi is the source of truth for what it did.** A command's effect on the
//!   transcript arrives through the fold of Pi's own records, not by this layer
//!   guessing what Pi will do.

mod catalog_queries;
mod commands;
mod submission;
pub mod error;
mod mutation;
mod project_browser;
mod project_repository;
mod project_scripts;
mod terminal;
pub mod usage_scan;
mod workspace_delivery;

use nexo_core::bridge::{REQUEST_TIMEOUT, Record};
use nexo_core::projection::{MessageDelta, Projector, ThreadState, last_activity_ms};
use nexo_core::runtime::{RuntimeError, RuntimeHandle, RuntimeManager, RuntimeSpec};
use nexo_proto::entities::{AgentConfig, AgentKind, AgentSettings, PiProgram, ThreadShell, WorkMode};
use nexo_proto::envelope::{Request, Response};
use nexo_proto::events::EventBody;
use nexo_store::{Store, StoreError, StoreOptions};
use std::path::{Path, PathBuf};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use std::time::{SystemTime, UNIX_EPOCH};

pub use commands::QueueRewrite;
pub use error::ServiceError;

/// Progress which the daemon publishes while its request worker keeps executing.
/// An admission does not complete the command receipt or its final response.
#[derive(Debug, Clone)]
pub enum ServiceProgress {
    Accepted(nexo_proto::envelope::SubmissionAccepted),
    RuntimeReady { thread_id: String },
}

/// The session a runtime of this thread's agent resumes from.
///
/// The agents name a conversation differently: Pi writes a session file per
/// conversation, DeepSeek Harness, Codex and Claude Code keep a session/thread id. The
/// row carries both columns, and which one is the cursor follows from which agent
/// owns the thread, so neither can be mistaken for the other's.
pub(crate) fn resume_of(shell: &ThreadShell) -> Option<String> {
    match shell.agent {
        AgentKind::Pi | AgentKind::Omp | AgentKind::Ei => shell.session_file.clone(),
        AgentKind::Dsh | AgentKind::Codex | AgentKind::Claude | AgentKind::Agy => shell.session_id.clone(),
    }
}

/// What "idle" means for a runtime: nothing a retired process would interrupt.
///
/// The rule is deliberately narrow: no run in progress, nothing queued, and no
/// question the agent is waiting on. A caller that also counts open commands adds
/// that to the rule (`make_room`, `has_work_in_flight`); anything more and stopping
/// the process would interrupt work the user can see.
fn projected_idle(state: &ThreadState) -> bool {
    !state
        .shell
        .run
        .as_ref()
        .is_some_and(|run| run.is_open())
        // A prompt the agent has not echoed yet is a turn about to start; the run
        // row will not exist until it says so.
        && state.pending_prompts.is_empty()
        && state.queue.steering.is_empty()
        && state.queue.follow_up.is_empty()
        && state.runtime.dialog.is_none()
}

/// How the service tells time. Injectable so a test can make a sequence of
/// actions happen at known instants rather than racing a clock.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

const STREAM_COMMIT_WINDOW: Duration = Duration::from_millis(50);
const STREAM_BATCH_RECORDS: usize = 512;
const STREAM_BATCH_BYTES: usize = 64 * 1024;

/// The daemon's use cases.
pub struct Service {
    store: Arc<Store>,
    state_dir: PathBuf,
    projector: Mutex<Projector>,
    /// The threads with an agent process, and the lock that orders their starts.
    /// The manager owns that lock itself, so a start it performs never holds it.
    runtimes: RuntimeManager,
    /// In-flight live catalog probes keyed by `(agent, program, workspace)` so
    /// concurrent reads (such as `pi.availableModels` + `pi.availableThinkingLevels`,
    /// or multiple connected windows) share one probe instead of spawning duplicate
    /// subprocesses against the same agent.
    catalog_probes: commands::CatalogProbes,
    workspace: nexo_core::workspace::WorkspaceService,
    workspace_changes: nexo_core::workspace_changes::WorkspaceChanges,
    script_runner: nexo_core::project_scripts::ScriptRunner,
    git_delivery: nexo_core::workspace_delivery::GitDelivery,
    terminals: Mutex<terminal::Terminals>,
    /// The home transcript scans resolve agent directories from. Defaults to
    /// the daemon's own home; tests point it at a scratch directory so a
    /// usage read never touches the machine's real transcripts.
    usage_home: Option<PathBuf>,
    clock: Clock,
    /// How long a command waits for Pi before the outcome is called unknown.
    request_timeout: Duration,
}

impl Service {
    /// Opens a service over a store and a runtime manager.
    pub fn new(store: Arc<Store>, runtimes: RuntimeManager) -> Service {
        let state_dir = store.path().parent().unwrap_or(Path::new(".")).to_path_buf();
        let clock: Clock = Arc::new(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64
        });
        // A worktree setup runs on its own thread, and its progress is an entity:
        // each snapshot goes into the log, so a client that subscribes halfway
        // through a checkout still sees every stage, and a client that was
        // disconnected gets the newest one in its resync. The append cannot fail
        // the setup — the checkout is already being made — so a failure is said
        // loudly rather than swallowed.
        let progress_store = Arc::clone(&store);
        let progress_clock = Arc::clone(&clock);
        let workspace =
            nexo_core::workspace::WorkspaceService::new().with_publisher(Arc::new(move |setup| {
                let thread_id = setup.thread_id.clone();
                let at_ms = progress_clock();
                let body = nexo_proto::events::EventBody::WorktreeSetup { setup };
                if let Err(error) =
                    progress_store.append(nexo_store::Append::new(thread_id, at_ms, vec![body]))
                {
                    eprintln!("a worktree setup snapshot was not recorded: {error}");
                }
            }));
        let terminals = terminal::Terminals::new(store.path().parent().expect("store directory"));
        Service {
            state_dir,
            store,
            projector: Mutex::new(Projector::new()),
            runtimes,
            catalog_probes: commands::CatalogProbes::default(),
            workspace,
            workspace_changes: nexo_core::workspace_changes::WorkspaceChanges::default(),
            script_runner: nexo_core::project_scripts::ScriptRunner::default(),
            git_delivery: nexo_core::workspace_delivery::GitDelivery::default(),
            terminals: Mutex::new(terminals),
            usage_home: None,
            clock,
            request_timeout: REQUEST_TIMEOUT,
        }
    }

    /// Replaces the clock, for tests.
    #[must_use]
    pub fn with_clock(mut self, clock: Clock) -> Service {
        self.clock = clock;
        self
    }

    /// Replaces how long a command waits for Pi. A daemon that waits longer is not
    /// more patient, it just takes longer to admit it does not know.
    #[must_use]
    pub fn with_request_timeout(mut self, timeout: Duration) -> Service {
        self.request_timeout = timeout;
        self
    }

    /// Points transcript scans at an explicit home directory, for tests.
    #[must_use]
    pub fn with_usage_home(mut self, home: PathBuf) -> Service {
        self.usage_home = Some(home);
        self
    }

    #[must_use]
    pub(crate) fn request_timeout(&self) -> Duration {
        self.request_timeout
    }

    #[must_use]
    pub fn store(&self) -> &Arc<Store> {
        &self.store
    }

    /// The store's own description of itself, for `environment.info`.
    pub fn store_options<'a>(state_dir: &'a Path) -> StoreOptions<'a> {
        StoreOptions {
            state_dir,
            daemon_version: env!("CARGO_PKG_VERSION"),
        }
    }

    fn now(&self) -> i64 {
        (self.clock)()
    }

    /* ------------------------------------------------------------- loading ---- */

    /// Loads every thread the store has into the projector, with the id counters
    /// each one left off at.
    ///
    /// Without this a restarted daemon would fold Pi's records into a projector
    /// that has never heard of the thread, and every record would be dropped as
    /// belonging to an unknown thread.
    pub fn hydrate(&self) -> Result<usize, ServiceError> {
        let rows = self.store.hydrate_threads()?;
        let mut shells = Vec::with_capacity(rows.len());
        let mut projector = self.projector.lock().expect("projector lock");
        for (shell, counters, usage) in rows {
            projector.hydrate(shell.clone(), counters, usage);
            shells.push(shell);
        }
        drop(projector);
        self.terminals.lock().unwrap().restore(&shells);
        Ok(shells.len())
    }

    /// Marks runs that outlived the daemon as interrupted, in both the store and
    /// the projector, and returns how many threads were affected.
    pub fn recover(&self) -> Result<usize, ServiceError> {
        let at_ms = self.now();
        let interrupted = self.store.recover(at_ms)?;
        // Recovery is a startup operation. Reload the committed rows rather than
        // independently deciding the same transition a second time in memory.
        self.hydrate()?;
        Ok(interrupted
            .iter()
            .filter(|event| matches!(event.body, EventBody::Interrupted { .. }))
            .count())
    }

    /// Settles the threads that have been idle long enough, in both the projector
    /// and the store, and returns how many were settled.
    ///
    /// The rule lives in the projection ([`Projector::auto_settle`]); this only
    /// runs it and commits what it produced, one append per thread, so a settle
    /// lands in the log like any other change and every subscriber sees it. The
    /// daemon calls it once when it starts, so a thread that went stale while the
    /// daemon was down still settles, and then on a timer.
    pub fn auto_settle(&self) -> Result<usize, ServiceError> {
        let at_ms = self.now();
        let ids = self.projector_lock().ids().to_vec();
        let mut settled = 0;
        for thread_id in ids {
            // Re-evaluate under the same boundary as the commit. A prompt that
            // arrived since this sweep began must make the thread ineligible.
            if self.mutate(&thread_id, at_ms, None, None, |candidate| {
                Ok(candidate
                    .auto_settle(at_ms)
                    .into_iter()
                    .flat_map(|(_, events)| events)
                    .collect())
            })? {
                settled += 1;
            }
        }
        Ok(settled)
    }

    /* ------------------------------------------------------------ runtimes ---- */

    /// Starts a runtime for a thread if it does not already have one. The record
    /// stream is folded on the caller's thread, through [`Service::fold`].
    pub fn open_runtime(
        &self,
        thread_id: &str,
        workspace: &Path,
        agent: AgentKind,
        work_mode: WorkMode,
        resume_session: Option<&str>,
        agent_preset: Option<String>,
    ) -> Result<bool, ServiceError> {
        let spec = RuntimeSpec {
            thread_id: thread_id.to_owned(),
            agent,
            work_mode,
            workspace: workspace.canonicalize().map_err(|_| {
                ServiceError::Runtime(RuntimeError::WorkspaceMissing(workspace.to_string_lossy().into_owned()))
            })?,
            resume_session: resume_session.map(str::to_owned),
            agent_preset,
        };
        let mut outcome = self.runtimes.ensure(&spec).map_err(ServiceError::Runtime);
        // The ceiling is a limit on processes, not a fact about this thread: if
        // another thread is doing nothing, its process is what should give way.
        // One attempt, because a second refusal means there was nothing to reclaim.
        if matches!(
            outcome,
            Err(ServiceError::Runtime(RuntimeError::AtCapacity { .. }))
        ) && self.make_room()
        {
            outcome = self.runtimes.ensure(&spec).map_err(ServiceError::Runtime);
        }
        let outcome = outcome?;
        Ok(matches!(
            outcome,
            nexo_core::runtime::StartOutcome::Started { .. }
        ))
    }

    /// Gives up one idle runtime so that another thread can have a process, and
    /// reports whether anything was given up.
    ///
    /// "Idle" is the whole rule, and it is deliberately narrow: no run in
    /// progress, nothing queued, no question Pi is waiting on, and no command the
    /// daemon has claimed and not answered. Anything else and stopping the process
    /// would interrupt work the user can see. The reclaimed thread keeps its
    /// session file on its row, so its next command resumes rather than restarts.
    ///
    /// The projection is not touched here. The bridge puts a `process_exit` record
    /// on the thread's own stream saying the daemon stopped it, and the fold that
    /// is already reading that stream turns it into the runtime row — so there is
    /// one place that decides what an exit means, whether the process died on its
    /// own or was retired to make room.
    fn make_room(&self) -> bool {
        let live = self.runtimes.live_threads();
        let idle: Vec<String> = {
            let projector = self.projector_lock();
            live.iter()
                .filter(|thread_id| projector.thread(thread_id).is_some_and(projected_idle))
                .cloned()
                .collect()
        };
        // The store is asked outside the projector lock: it is the writer thread,
        // and a check that only counts rows should not sit behind a projection
        // another thread may be folding records into.
        let Some(candidate) = idle
            .iter()
            .find(|thread_id| self.store.open_commands(thread_id).unwrap_or(usize::MAX) == 0)
        else {
            return false;
        };
        self.close_runtime(candidate);
        true
    }

    /// Retires processes that have had nothing to do for longer than `grace_ms`.
    ///
    /// A finished thread keeps its process so its next prompt skips an agent's
    /// cold start. Left alone, every thread visited since the daemon started
    /// holds one — up to the process ceiling — and an agent like Claude Code or
    /// Codex is hundreds of megabytes while idle. The rule is the narrow one
    /// [`Service::make_room`] uses, plus no background job the process still
    /// lists. The session stays on the row, so the next command resumes it.
    pub fn retire_idle_runtimes(&self, grace_ms: i64) -> usize {
        let cutoff = self.now().saturating_sub(grace_ms);
        let live = self.runtimes.live_threads();
        let candidates: Vec<String> = {
            let projector = self.projector_lock();
            live.into_iter()
                .filter(|thread_id| {
                    projector.thread(thread_id).is_some_and(|state| {
                        projected_idle(state)
                            && state.jobs.is_empty()
                            && last_activity_ms(state) <= cutoff
                    })
                })
                .collect()
        };
        // The store is asked outside the projector lock, for the reason
        // `make_room` gives, and per thread so one busy thread does not spare
        // the others.
        let mut retired = 0;
        for thread_id in candidates {
            if self.store.open_commands(&thread_id).unwrap_or(usize::MAX) != 0 {
                continue;
            }
            self.close_runtime(&thread_id);
            retired += 1;
        }
        retired
    }

    /// Whether this thread has work that retiring its process would interrupt.
    ///
    /// The caller is a command of this very thread, so one open receipt is its own
    /// and is not work; a second one is another command building on the process.
    /// The projection is asked first and the store after it, for the reason
    /// [`Service::make_room`] gives: the store is the writer thread, and a count of
    /// open commands must not sit behind a projection another thread is folding
    /// into.
    fn has_work_in_flight(&self, thread_id: &str) -> bool {
        let busy = {
            let projector = self.projector_lock();
            projector.thread(thread_id).is_some_and(|state| !projected_idle(state))
        };
        busy || self.store.open_commands(thread_id).unwrap_or(usize::MAX) > 1
    }

    /// Takes the record stream of a thread's runtime, for a fold loop.
    pub fn take_records(&self, thread_id: &str) -> Option<Receiver<Record>> {
        self.runtimes.take_records(thread_id)
    }

    /// The environment children would be started in, for a caller that wants to
    /// improve it and hand it back.
    #[must_use]
    pub fn environment(&self) -> nexo_core::env::Environment {
        self.runtimes.environment()
    }

    /// Replaces the environment used for future spawns. Already-running processes
    /// keep the one they started with — a Pi process is not re-executed under a
    /// new PATH behind its own back.
    pub fn set_environment(&self, environment: nexo_core::env::Environment) {
        self.runtimes.set_environment(environment);
    }

    /// Changes the runtime environment in place, under the runtime table's lock,
    /// so a background probe can adopt a new PATH without overwriting a setting
    /// saved while the probe was running.
    pub fn update_environment(&self, update: impl FnOnce(&mut nexo_core::env::Environment)) {
        self.runtimes.update_environment(update);
    }

    /// Which Pi the daemon would start for a new thread, and why if it cannot.
    ///
    /// The two halves come from different owners on purpose. `configured` is the
    /// setting, and the store owns it — it has to outlive this process. `resolved`
    /// is what the runtime manager would exec, because that is the state a spawn
    /// actually reads. Resolving them separately is what keeps the answer honest:
    /// a value that named a program the daemon would not exec would send a user
    /// editing the wrong setting. The daemon keeps the two in step — it seeds the
    /// row at startup and `environment.setPiProgram` writes both — so a client
    /// that sees them disagree is looking at a bug worth reporting.
    ///
    /// Resolving is cheap (a few `stat` calls) and happens only when a client asks,
    /// never in a render path.
    pub fn pi_program(&self) -> Result<PiProgram, StoreError> {
        let configured = self.store.pi_program()?;
        let environment = self.environment();
        let resolved = environment.resolve_pi();
        Ok(match resolved {
            Ok(launch) => PiProgram {
                configured,
                resolved: Some(launch.program.to_string_lossy().into_owned()),
                problem: None,
                path_source: launch.path_source,
            },
            Err(reason) => PiProgram {
                configured,
                resolved: None,
                problem: Some(reason.to_string()),
                path_source: environment.path_source(),
            },
        })
    }

    /// Every adapted agent's enabled state, configured binary path, and
    /// currently resolved executable on this daemon.
    pub fn agent_settings(&self) -> Result<AgentSettings, StoreError> {
        let configured_binaries = self.store.all_agent_binaries()?;
        let configured_enabled = self.store.all_agent_enabled()?;
        let environment = self.environment();
        let path_source = environment.path_source();
        let agents = AgentKind::ALL
            .into_iter()
            .map(|agent| {
                let key = agent.as_str();
                let enabled = configured_enabled.get(key).copied().unwrap_or(true);
                let binary_path = configured_binaries.get(key).cloned();
                match environment.resolve_agent(agent) {
                    Ok(launch) => AgentConfig {
                        agent,
                        enabled,
                        binary_path,
                        resolved: Some(launch.program.to_string_lossy().into_owned()),
                        problem: None,
                    },
                    Err(reason) => AgentConfig {
                        agent,
                        enabled,
                        binary_path,
                        resolved: None,
                        problem: Some(reason.to_string()),
                    },
                }
            })
            .collect();
        Ok(AgentSettings {
            agents,
            path_source,
        })
    }

    /// Stops every Pi process. Called on the way out, so a daemon that is
    /// shutting down does not leave children behind.
    pub fn shutdown(&self) {
        self.shutdown_terminals();
        self.runtimes.shutdown();
    }

    pub fn close_runtime(&self, thread_id: &str) {
        self.runtimes.retire(thread_id);
    }

    /// The runtime for a thread: the live one if there is one, otherwise one
    /// started where that thread belongs.
    ///
    /// Starting on demand is what lets a client stop naming directories. The old
    /// window held one Pi process and had to be pointed at whichever checkout the
    /// selected thread lived in; here a thread owns its process, so asking the
    /// daemon to make a thread do something is also what brings that process up.
    /// A thread with no checkout the daemon knows about is still refused —
    /// guessing a directory would run a prompt somewhere the user never chose.
    ///
    /// Only a command that asks a thread to *do* something may come through here.
    /// A command that asks what is currently true, or one aimed at a process that
    /// would have to exist already, uses [`Service::require_live_runtime`]:
    /// starting a process to answer "what is in that thread's queue?" would let a
    /// sidebar of idle threads fork a process each.
    fn runtime(&self, thread_id: &str) -> Result<RuntimeHandle, ServiceError> {
        if let Some(handle) = self.live_runtime(thread_id) {
            return Ok(handle);
        }
        let shell = self
            .store
            .thread(thread_id)?
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))?;
        let workspace = self.workspace_for(&shell)?;
        self.open_runtime(
            thread_id,
            &workspace,
            shell.agent,
            shell.work_mode.clone(),
            resume_of(&shell).as_deref(),
            None,
        )?;
        self.live_runtime(thread_id)
            .ok_or(ServiceError::Runtime(RuntimeError::NotStarted))
    }

    fn live_runtime(&self, thread_id: &str) -> Option<RuntimeHandle> {
        self.runtimes
            .handle(thread_id)
            .filter(|handle| handle.is_alive())
    }

    /// The registered generation, including a process whose final record is
    /// still being folded. A dead current process retains ownership until replaced.
    fn current_epoch(&self, thread_id: &str) -> Option<String> {
        self.runtimes
            .handle(thread_id)
            .map(|handle| handle.epoch().to_owned())
    }

    /// The same refusal, for a caller that must not start anything.
    fn require_live_runtime(&self, thread_id: &str) -> Result<RuntimeHandle, ServiceError> {
        self.live_runtime(thread_id)
            .ok_or(ServiceError::Runtime(RuntimeError::NotStarted))
    }

    /// Where a thread's process starts: the checkout it was given, and failing
    /// that the project's. The thread's own path wins because a worktree is a
    /// decision the user made about that thread; the project is the fallback that
    /// predates it.
    fn workspace_for(&self, shell: &ThreadShell) -> Result<std::path::PathBuf, ServiceError> {
        if let Some(path) = shell
            .worktree_path
            .as_deref()
            .filter(|path| !path.is_empty())
        {
            return Ok(std::path::PathBuf::from(path));
        }
        let path = self
            .store
            .project(&shell.project_id)?
            .map(|project| project.path)
            .filter(|path| !path.is_empty());
        match path {
            Some(path) => Ok(std::path::PathBuf::from(path)),
            None => Err(ServiceError::Runtime(RuntimeError::NotStarted)),
        }
    }

    /* --------------------------------------------------------------- folds ---- */

    /// Folds one Pi record: the projector turns it into entity updates, the store
    /// commits them, and only then are subscribers told (which is T5's job).
    pub fn ingest(&self, thread_id: &str, record: &Record) -> Result<(), ServiceError> {
        let at_ms = self.now();
        self.mutate(thread_id, at_ms, None, Some(record), |candidate| {
            if !self.admits_record(candidate, thread_id, &record.epoch) {
                return Ok(Vec::new());
            }
            Ok(candidate.apply(thread_id, &record.value, at_ms))
        })?;
        Ok(())
    }

    fn admits_record(&self, candidate: &Projector, thread_id: &str, epoch: &str) -> bool {
        let Some(state) = candidate.thread(thread_id).filter(|state| !state.shell.is_deleted()) else {
            return false;
        };
        let registered = self.current_epoch(thread_id);
        let preparing = state.shell.run.as_ref().is_some_and(|run| {
            run.status == nexo_proto::entities::RunStatus::Preparing
        });
        let bound = state.runtime.epoch.as_deref();
        registered.as_deref().is_none_or(|current| current == epoch)
            && (!preparing || bound == Some(epoch))
            && (registered.is_some() || bound.is_none_or(|current| current == epoch))
    }

    /// Reads records until the runtime's stream ends, folding each one. Runs on a
    /// thread the caller owns: one per live runtime.
    pub fn fold(&self, thread_id: &str, records: &Receiver<Record>) {
        let mut pending = None;
        while let Some(record) = pending.take().or_else(|| records.recv().ok()) {
            let Some(delta) = MessageDelta::from_record(&record.value) else {
                if let Err(error) = self.ingest(thread_id, &record) {
                    eprintln!("folding {thread_id}: {error}");
                }
                continue;
            };
            let deadline = Instant::now() + STREAM_COMMIT_WINDOW;
            let mut bytes = delta.text().len();
            let epoch = record.epoch;
            let mut last_seq = record.epoch_seq;
            let mut batch = vec![(last_seq, delta)];
            drop(record.value);
            while batch.len() < STREAM_BATCH_RECORDS && bytes < STREAM_BATCH_BYTES {
                let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                    break;
                };
                let Ok(next) = records.recv_timeout(remaining) else { break };
                let delta = MessageDelta::from_record(&next.value);
                let Some(delta) = delta.filter(|delta| {
                    next.epoch == epoch
                        && next.epoch_seq > last_seq
                        && bytes + delta.text().len() <= STREAM_BATCH_BYTES
                }) else {
                    pending = Some(next);
                    break;
                };
                last_seq = next.epoch_seq;
                bytes += delta.text().len();
                batch.push((last_seq, delta));
            }
            if let Err(error) = self.ingest_stream(thread_id, epoch, batch) {
                eprintln!("folding {thread_id}: {error}");
            }
        }
    }

    /* ------------------------------------------------------------- commands ---- */

    /// Runs one request, with the receipt rules applied around it.
    pub fn execute(&self, request: &Request) -> Response {
        self.execute_with_progress(request, |_| {})
    }

    /// Runs on the caller's worker. Progress callbacks perform only transport
    /// notification or attach a fold; they never transfer execution ownership.
    pub fn execute_with_progress(
        &self,
        request: &Request,
        mut progress: impl FnMut(ServiceProgress),
    ) -> Response {
        let mut response = self.commands_execute(request, &mut progress);
        response.request_id.clone_from(&request.request_id);
        response
    }

    pub(crate) fn projector_lock(&self) -> std::sync::MutexGuard<'_, Projector> {
        self.projector.lock().expect("projector lock")
    }
}
