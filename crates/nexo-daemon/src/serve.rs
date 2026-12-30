//! Starting, describing and stopping one daemon.
//!
//! The binary is a thin CLI over this module, and the integration tests start a
//! daemon here rather than shelling out: the socket, the ports and the state
//! directory are all real either way, and an in-process daemon can be asked what
//! it thinks it holds.
//!
//! Startup order is not arbitrary: take the lock, open the store, recover what a
//! previous process left unfinished, bind, and only then publish the descriptor.
//! A readable descriptor therefore always names a daemon that is ready to answer
//! for the state directory.

use crate::CAPABILITIES;
use crate::config::DEFAULT_PORT;
use crate::httpd::{self, Outcome, READINESS_PATH};
use crate::hub::Hub;
use crate::instance;
use crate::lan::Lan;
use crate::relay::Relay;
use crate::session::{self, Context};
use crate::tickets::Tickets;
use nexo_core::env::{CACHE_SCHEMA_VERSION, Environment, PathSource, read_cache};
#[cfg(unix)]
use nexo_core::env::{EnvironmentCache, write_cache};
use nexo_core::runtime::{MAX_CONCURRENT_RUNTIMES, RuntimeManager};
use nexo_proto::PROTOCOL_VERSION;
use nexo_proto::events::ThreadEvent;
use nexo_service::Service;
use nexo_store::{Store, StoreError};
use serde_json::{Value, json};
use std::io::Write;
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// How the daemon was asked to run.
/// Sessions one daemon will serve at once.
pub const MAX_CONNECTIONS: usize = 32;

pub struct Config {
    pub state_dir: PathBuf,
    /// The user's own choice of Pi program, if they named one.
    pub pi_binary: Option<String>,
    /// Extra directories to search for Pi.
    pub extra_path: Vec<String>,
    /// Ask a login shell for its PATH after readiness, rather than only using the
    /// daemon's own. Tests turn this off: a developer's profile must not decide
    /// whether a test can find a program.
    pub probe_login_shell: bool,
    /// Live WebSocket sessions the daemon will serve at once. Each one is two
    /// threads plus one per subscription; the ceiling is what keeps a client
    /// that reconnects in a loop from growing this process without limit.
    pub max_connections: usize,
    /// Start with the opt-in LAN listener enabled even if `lan.json` has not
    /// turned it on yet.
    pub lan: bool,
    /// The loopback port to listen on. The default is the fixed daemon port;
    /// `0` asks the operating system for a free port, which tests and parallel
    /// state directories use so they cannot collide with a running daemon.
    pub port: u16,
}

impl Config {
    #[must_use]
    pub fn new(state_dir: impl Into<PathBuf>) -> Self {
        Self {
            state_dir: state_dir.into(),
            pi_binary: None,
            extra_path: Vec::new(),
            probe_login_shell: true,
            max_connections: MAX_CONNECTIONS,
            lan: false,
            port: DEFAULT_PORT,
        }
    }
}

/// Why the daemon did not start.
#[derive(Debug)]
pub enum StartError {
    /// Another process holds the lock on this state directory.
    AlreadyRunning,
    /// The store could not be opened or recovered.
    Store(String),
    /// The state directory could not be prepared or published.
    Io(std::io::Error),
    /// The loopback listener could not be bound, usually because the configured
    /// port is already in use.
    Bind(u16, std::io::Error),
}

impl std::fmt::Display for StartError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StartError::AlreadyRunning => write!(f, "another daemon holds this state directory"),
            StartError::Store(reason) => write!(f, "store: {reason}"),
            StartError::Io(error) => write!(f, "{error}"),
            StartError::Bind(port, error) => {
                write!(f, "could not listen on 127.0.0.1:{port}: {error}")
            }
        }
    }
}

impl std::error::Error for StartError {}

/// A running daemon. Dropping it does not stop it; call [`Daemon::shutdown`].
pub struct Daemon {
    pub endpoint: SocketAddr,
    pub instance_id: String,
    pub store: Arc<Store>,
    pub service: Arc<Service>,
    pub hub: Arc<Hub>,
    pub lan: Arc<Lan>,
    pub relay: Arc<Relay>,
    context: Arc<Context>,
    stopping: Arc<AtomicBool>,
    accept: JoinHandle<()>,
    /// Held so the lock outlives `start`; the guard thread watches it.
    _lock: Arc<std::fs::File>,
    lock_guard: JoinHandle<()>,
    /// The thread that settles idle threads, and the way to tell it to stop.
    idle_sweep: JoinHandle<()>,
    stop_sweep: std::sync::mpsc::Sender<()>,
    state_dir: PathBuf,
    stop_listener: nexo_core::platform::StopListener,
}

impl Daemon {
    /// Stops the daemon: no more connections, every Pi process gone, descriptor
    /// removed, lock released.
    /// Whether this daemon has decided to stop on its own — the lock guard's way
    /// of telling the process that its single-instance guarantee is gone.
    #[must_use]
    pub fn is_stopping(&self) -> bool {
        self.stopping.load(Ordering::SeqCst)
    }

    pub fn shutdown(self) {
        self.stopping.store(true, Ordering::SeqCst);
        self.lan.shutdown();
        self.relay.shutdown();
        // The sweep sleeps between passes, so it is asked to stop rather than left
        // to notice: joining it first keeps shutdown from waiting out the interval.
        let _ = self.stop_sweep.send(());
        let _ = self.idle_sweep.join();
        let _ = self.lock_guard.join();
        // The accept loop polls its listener so it notices `stopping` on its own;
        // no wake-up connection is needed, and on Windows a connect to the closed
        // port would stall before failing.
        let _ = self.accept.join();
        self.context.close_all_sessions();
        self.service.shutdown();
        instance::clear_descriptor(&self.state_dir, &self.instance_id);
        self.stop_listener.close();
    }
}

/// Starts a daemon and returns as soon as it is reachable.
pub fn start(config: Config) -> Result<Daemon, StartError> {
    let state_dir = config.state_dir.clone();
    instance::prepare_state_dir(&state_dir).map_err(StartError::Io)?;

    // The lock first: everything after this point assumes this process is the
    // only one writing to the state directory.
    let lock = Arc::new(
        instance::acquire_lock(&state_dir)
            .map_err(StartError::Io)?
            .ok_or(StartError::AlreadyRunning)?,
    );

    let store = Arc::new(
        Store::open(&Service::store_options(&state_dir))
            .map_err(|error| StartError::Store(error.to_string()))?,
    );

    // The setting the user made in the UI outranks the flag this process was
    // started with, and it is the row that decides: `--pi-binary` only seeds an
    // unset store, so a daemon launched by a script cannot silently undo what the
    // settings panel says.
    let configured_pi = seed_pi_program(&store, config.pi_binary.as_deref())
        .map_err(|error| StartError::Store(error.to_string()))?;
    let configured_binaries = store
        .all_agent_binaries()
        .map_err(|error| StartError::Store(error.to_string()))?;
    let environment =
        resolve_environment(&state_dir, &config, configured_pi.as_deref(), configured_binaries);
    let service = Arc::new(Service::new(
        Arc::clone(&store),
        RuntimeManager::new(environment, MAX_CONCURRENT_RUNTIMES),
    ));

    // A previous process may have died with runs open and actions in flight.
    // Both are settled before anyone is allowed to subscribe: an open run is
    // interrupted, an in-flight action is unknown, and a subscriber sees that.
    service
        .hydrate()
        .and_then(|_| service.recover())
        .map_err(|error| StartError::Store(error.to_string()))?;

    // Idle threads settle whether or not a window is open, so the sweep belongs to
    // the daemon. Once now, because a thread can have gone stale while no daemon
    // was running, and then on a timer.
    if let Err(error) = service.auto_settle() {
        log(&format!("auto-settle at startup: {error}"));
    }
    let (stop_sweep, sweep_stop) = std::sync::mpsc::channel();
    let idle_sweep = spawn_idle_sweep(Arc::clone(&service), sweep_stop);

    let hub = Arc::new(Hub::new(store.store_id()));
    // A project-filtered shell subscriber routes runtime rows by the thread's
    // project; hydrate that map from the rows that existed before this process.
    if let Ok(threads) = store.threads() {
        hub.remember_threads(&threads);
    }
    // The store hands every commit here. This is the only path from a commit to a
    // socket, which is what makes "nothing is published before it is committed"
    // a property of the code rather than of discipline.
    let publisher = Arc::clone(&hub);
    store.set_listener(Arc::new(move |events: &[ThreadEvent]| {
        publisher.publish(events);
    }));

    let listener = match TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, config.port))) {
        Ok(listener) => listener,
        Err(error) => {
            let _ = stop_sweep.send(());
            let _ = idle_sweep.join();
            return Err(StartError::Bind(config.port, error));
        }
    };
    let endpoint = listener.local_addr().map_err(StartError::Io)?;

    let instance_id = instance::hex_random(12);
    let stopping = Arc::new(AtomicBool::new(false));
    // On Windows this is how `nexo-daemon stop` and a GUI reach a daemon with no
    // console; on Unix it is empty and `SIGTERM` does the same job.
    let stop_listener = nexo_core::platform::listen_for_daemon_stop(
        &state_dir,
        Arc::clone(&stopping),
    )
    .map_err(StartError::Io)?;
    let environment_id = instance::ensure_environment_id(&state_dir).map_err(StartError::Io)?;
    let readiness = Arc::new(json!({
        "ok": true,
        "kind": "nexo-environment",
        "environmentId": environment_id,
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "daemonVersion": env!("CARGO_PKG_VERSION"),
        "protocolVersion": PROTOCOL_VERSION,
        "daemonInstanceId": instance_id,
        "storeId": store.store_id(),
        "pid": std::process::id(),
        // The daemon's own checkout on its machine. A window uses it where it used
        // to assume the GUI's launch directory, which is the same thing locally and
        // the remote home directory over SSH.
        "workingDirectory": std::env::current_dir()
            .ok()
            .map(|path| path.to_string_lossy().into_owned()),
        "startedAtMs": instance::now_ms(),
        "capabilities": CAPABILITIES,
    }));
    // The descriptor and the readiness answer are the same object: a GUI that
    // compares them must not find a difference that means nothing.
    instance::write_descriptor(&state_dir, &readiness, &endpoint.to_string())
        .map_err(StartError::Io)?;

    let context = Arc::new(Context::new(
        Arc::clone(&service),
        Arc::clone(&store),
        Arc::clone(&hub),
        env!("CARGO_PKG_VERSION").to_owned(),
        CAPABILITIES.iter().map(|name| (*name).to_owned()).collect(),
        config.max_connections,
    ));
    let tickets = Arc::new(Tickets::new(Duration::from_secs(
        nexo_proto::TICKET_TTL_SECONDS,
    )));
    let token = instance::ensure_token(&state_dir).map_err(StartError::Io)?;

    // The login-shell PATH probe can take seconds. It runs after readiness so a
    // window opening does not wait on a profile it does not control; the runtime
    // manager gets the better answer as soon as it arrives. Windows has no login
    // shell startup file to ask, so the inherited PATH stays.
    #[cfg(unix)]
    if config.probe_login_shell {
        let service = Arc::clone(&service);
        let directory = state_dir.clone();
        thread::spawn(move || refresh_environment(&service, &directory));
    }
    #[cfg(not(unix))]
    let _ = config.probe_login_shell;

    let display_name = crate::lan::default_display_name();
    let lan = Lan::load(
        state_dir.clone(),
        environment_id.clone(),
        display_name.clone(),
        Arc::clone(&readiness),
        Arc::clone(&context),
        Arc::clone(&tickets),
        config.lan,
    );
    let relay = Relay::load(
        state_dir.clone(),
        endpoint,
        token.clone(),
        display_name,
        environment_id.clone(),
        Arc::clone(&context),
        Arc::clone(&tickets),
    );

    let accept = spawn_accept_loop(
        listener,
        Arc::clone(&context),
        tickets,
        token,
        Arc::clone(&readiness),
        Arc::clone(&lan),
        Arc::clone(&relay),
        stopping.clone(),
    );

    Ok(Daemon {
        endpoint,
        instance_id,
        store,
        service,
        hub,
        lan,
        relay,
        context,
        stopping: Arc::clone(&stopping),
        accept,
        _lock: Arc::clone(&lock),
        lock_guard: spawn_lock_guard(
            Arc::clone(&lock),
            state_dir.clone(),
            endpoint,
            Arc::clone(&readiness),
            Arc::clone(&stopping),
        ),
        idle_sweep,
        stop_sweep,
        state_dir,
        stop_listener,
    })
}

/// How often the running daemon re-checks that its lock still means what it says.
///
/// `flock` guards an open file, not a name. Delete the state directory and a
/// second daemon opens a new `daemon.lock`, flocks it successfully, and this one
/// keeps running on an unlinked inode — both then write the same store. Nothing
/// else in the process notices, so this thread compares the inode behind the name
/// with the inode behind our descriptor and stops the daemon when they part.
/// Half a second is short enough that the overlap window is smaller than the time
/// it takes a GUI to reconnect, and cheap enough to run forever.
const LOCK_CHECK: Duration = Duration::from_millis(500);

/// How often the daemon re-runs the idle sweep.
///
/// The threshold it enforces is days, so a minute is far finer than the rule needs;
/// it is short enough that a person who leaves a window open sees a thread settle
/// soon after it crosses the line, and rare enough that scanning every thread costs
/// nothing worth measuring.
const IDLE_SWEEP: Duration = Duration::from_secs(60);

/// How long an idle thread keeps its agent process before the sweep retires it.
///
/// The process is kept after a turn so the next prompt skips the agent's cold
/// start, but an idle Claude Code or Codex process is hundreds of megabytes.
/// Retiring it leaves the session on the row, and the next prompt resumes it;
/// the window is minutes so a conversation being worked in stays warm.
const IDLE_RUNTIME_GRACE: Duration = Duration::from_secs(10 * 60);

fn spawn_idle_sweep(service: Arc<Service>, stop: std::sync::mpsc::Receiver<()>) -> JoinHandle<()> {
    thread::spawn(move || {
        loop {
            // `recv_timeout` is both the wait and the exit: a value means shutdown was
            // asked for, and a timeout means it is time to look again. Sleeping instead
            // would sit out the whole interval after `shutdown` had already begun.
            match stop.recv_timeout(IDLE_SWEEP) {
                Ok(()) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            }
            if let Err(error) = service.auto_settle() {
                // A store problem is worth saying out loud, and the next pass tries
                // again; nothing about a sweep is worth stopping a daemon for.
                log(&format!("auto-settle: {error}"));
            }
            let retired = service.retire_idle_runtimes(IDLE_RUNTIME_GRACE.as_millis() as i64);
            if retired > 0 {
                log(&format!("retired {retired} idle runtime(s)"));
            }
            let now_ms = instance::now_ms();
            for _ in 0..32 {
                if !matches!(stop.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)) {
                    return;
                }
                match service.store().prune_replay_page(now_ms) {
                    Ok(true) => {}
                    Ok(false) => break,
                    Err(error) => {
                        log(&format!("pruning replay: {error}"));
                        break;
                    }
                }
            }
            if let Err(error) = service.store().reclaim_replay_pages() {
                log(&format!("reclaiming replay pages: {error}"));
            }
        }
    })
}

pub fn compact_store(state_dir: &Path) -> Result<usize, StartError> {
    if !state_dir.join("store.db").is_file() {
        return Err(StartError::Store("store.db does not exist".to_owned()));
    }
    let _lock = instance::acquire_lock(state_dir)
        .map_err(StartError::Io)?
        .ok_or(StartError::AlreadyRunning)?;
    let store = Store::open(&Service::store_options(state_dir))
        .map_err(|error| StartError::Store(error.to_string()))?;
    store.compact_replay().map_err(|error| StartError::Store(error.to_string()))
}

fn spawn_lock_guard(
    lock: Arc<std::fs::File>,
    state_dir: PathBuf,
    endpoint: std::net::SocketAddr,
    readiness: Arc<Value>,
    stopping: Arc<AtomicBool>,
) -> JoinHandle<()> {
    thread::spawn(move || {
        loop {
            thread::sleep(LOCK_CHECK);
            if stopping.load(Ordering::SeqCst) {
                return;
            }
            if instance::lock_is_current(&lock, &state_dir) {
                if instance::read_descriptor(&state_dir).is_none()
                    && let Err(error) =
                        instance::write_descriptor(&state_dir, &readiness, &endpoint.to_string())
                {
                    log(&format!("republishing descriptor: {error}"));
                }
                continue;
            }
            log(
                "the instance lock no longer names this process; stopping so one daemon owns the store",
            );
            stopping.store(true, Ordering::SeqCst);
            return;
        }
    })
}

/// How often the non-blocking accept loop looks for a connection and re-checks
/// whether the daemon is stopping.
const ACCEPT_POLL: Duration = Duration::from_millis(25);

#[allow(clippy::too_many_arguments)]
fn spawn_accept_loop(
    listener: TcpListener,
    context: Arc<Context>,
    tickets: Arc<Tickets>,
    token: String,
    readiness: Arc<Value>,
    lan: Arc<Lan>,
    relay: Arc<Relay>,
    stopping: Arc<AtomicBool>,
) -> JoinHandle<()> {
    const MAX_PENDING_HTTP_CONNECTIONS: usize = 64;
    let pending = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    thread::spawn(move || {
        // Poll a non-blocking listener so shutdown does not need a wake-up
        // connection (which Windows can drop before `accept` runs). Accepted
        // sockets are switched back to blocking before anything reads them.
        if listener.set_nonblocking(true).is_err() {
            log("could not set the listener non-blocking");
            return;
        }
        loop {
            if stopping.load(Ordering::SeqCst) {
                break;
            }
            match listener.accept() {
                Ok((stream, peer)) => {
                    let _ = stream.set_nonblocking(false);
                    if stopping.load(Ordering::SeqCst) {
                        let _ = stream.shutdown(std::net::Shutdown::Both);
                        break;
                    }
                    let mut current = pending.load(Ordering::Relaxed);
                    let acquired = loop {
                        if current >= MAX_PENDING_HTTP_CONNECTIONS {
                            break false;
                        }
                        match pending.compare_exchange_weak(
                            current,
                            current + 1,
                            Ordering::SeqCst,
                            Ordering::Relaxed,
                        ) {
                            Ok(_) => break true,
                            Err(actual) => current = actual,
                        }
                    };
                    if !acquired {
                        let _ = stream.shutdown(std::net::Shutdown::Both);
                        continue;
                    }
                    let pending_counter = Arc::clone(&pending);
                    let context = Arc::clone(&context);
                    let tickets = Arc::clone(&tickets);
                    let token = token.clone();
                    let readiness = Arc::clone(&readiness);
                    let lan = Arc::clone(&lan);
                    let relay = Arc::clone(&relay);
                    if let Err(error) = thread::Builder::new().spawn(move || {
                        struct PendingDrop(Arc<std::sync::atomic::AtomicUsize>);
                        impl Drop for PendingDrop {
                            fn drop(&mut self) {
                                self.0.fetch_sub(1, Ordering::SeqCst);
                            }
                        }
                        let permit = PendingDrop(pending_counter);
                        let mut stream = stream;
                        let (head, body) = match httpd::read_request(&mut stream) {
                            Ok(Some(req)) => req,
                            Ok(None) => return,
                            Err(error) => {
                                log(&format!("request from {peer}: {error}"));
                                return;
                            }
                        };
                        match httpd::handle_loopback(
                            stream,
                            &head,
                            &body,
                            &token,
                            &tickets,
                            &readiness,
                            httpd::Admin {
                                lan: Some(&lan),
                                relay: Some(&relay),
                            },
                        ) {
                            Ok(Outcome::Answered) => {}
                            Ok(Outcome::Upgraded { stream: socket, owner }) => {
                                drop(permit);
                                let check_relay = Arc::clone(&relay);
                                session::run_checked(socket, context, owner, move |client_id| {
                                    if crate::relay::is_relay_owner(client_id) {
                                        check_relay.is_session_owner_active(client_id)
                                    } else {
                                        true
                                    }
                                });
                            }
                            Err(error) => log(&format!("connection: {error}")),
                        }
                    }) {
                        pending.fetch_sub(1, Ordering::SeqCst);
                        log(&format!("worker spawn failed: {error}"));
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(ACCEPT_POLL);
                }
                Err(error) => {
                    log(&format!("accept failed: {error}"));
                    break;
                }
            }
        }
    })
}

/* ----------------------------------------------------------- environment ---- */

/// Seeds the Pi program setting from `--pi-binary` when nothing is set yet.
///
/// The store is the authority: a setting made in the settings panel has to survive
/// a daemon restart, which means a launch flag cannot overwrite it. Seeding only
/// an empty row keeps both uses honest — the flag is how a first run or a test
/// names a Pi, and the row is what later runs remember.
fn seed_pi_program(store: &Store, from_flag: Option<&str>) -> Result<Option<String>, StoreError> {
    let named = from_flag.map(str::trim).filter(|value| !value.is_empty());
    let setting = store.pi_program()?;
    if setting.is_none()
        && let Some(named) = named
    {
        store.set_pi_program(Some(named))?;
        return Ok(Some(named.to_owned()));
    }
    Ok(setting)
}

/// Builds the environment children will be started in.
///
/// A cached probe is used when it answers the same question — same configured
/// program, same schema — so a daemon that restarts does not wait on a login
/// shell it has already asked.
fn resolve_environment(
    state_dir: &Path,
    config: &Config,
    configured_pi: Option<&str>,
    configured_binaries: std::collections::BTreeMap<String, String>,
) -> Environment {
    let environment_config = nexo_core::env::EnvironmentConfig {
        pi_binary: configured_pi.map(str::to_owned),
        agent_binaries: configured_binaries,
        extra_path: config.extra_path.clone(),
    };
    let cache_path = state_dir.join("environment.json");
    if let Some(cache) = read_cache(&cache_path)
        && cache.configured_pi == environment_config.pi_binary
        && cache.schema_version == CACHE_SCHEMA_VERSION
    {
        let mut environment = Environment::detect(environment_config);
        environment.use_cached_path(cache.path, cache.source);
        return environment;
    }
    Environment::detect(environment_config)
}

/// Asks the login shell for its PATH and hands the result to the runtime manager.
#[cfg(unix)]
fn refresh_environment(service: &Arc<Service>, state_dir: &Path) {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_owned());
    // The probe may take seconds on a slow profile. It learns only a PATH; when
    // it finishes it merges that into whatever the environment is by then, so a
    // Pi program the user saved meanwhile is not replaced by the clone that began
    // the probe.
    let mut probe = service.environment();
    match probe.refresh_from_shell(Path::new(&shell)) {
        Ok(()) => {
            let probed_path = probe.path().to_owned();
            let mut cache = EnvironmentCache {
                schema_version: CACHE_SCHEMA_VERSION,
                path: String::new(),
                source: PathSource::Inherited,
                configured_pi: None,
                probed_at_ms: instance::now_ms(),
            };
            service.update_environment(|environment| {
                environment.use_cached_path(probed_path, PathSource::LoginShell);
                cache.path = environment.path().to_owned();
                cache.source = environment.path_source();
                cache.configured_pi = environment.configured_pi().map(str::to_owned);
            });
            if let Err(error) = write_cache(&state_dir.join("environment.json"), &cache) {
                log(&format!("environment cache: {error}"));
            }
        }
        Err(reason) => log(&format!("login shell PATH probe: {reason}")),
    }
}

/* ------------------------------------------------------------- readiness ---- */

/// Reads readiness straight from the socket.
///
/// The descriptor is only an address; the answer comes from the process, which is
/// why a stale descriptor cannot masquerade as a live daemon.
pub fn probe(state_dir: &Path) -> Option<Value> {
    let descriptor = instance::read_descriptor(state_dir)?;
    let endpoint = descriptor.get("endpoint")?.as_str()?.to_owned();
    let token = std::fs::read_to_string(state_dir.join(instance::TOKEN_FILE))
        .ok()?
        .trim()
        .to_owned();

    let mut stream = TcpStream::connect(endpoint.as_str()).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let request = format!(
        "GET {READINESS_PATH} HTTP/1.1\r\nhost: {endpoint}\r\nauthorization: Bearer {token}\r\nconnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).ok()?;

    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    while buffer.len() < 16 * 1024 {
        match std::io::Read::read(&mut stream, &mut chunk) {
            Ok(0) => break,
            Ok(read) => buffer.extend_from_slice(&chunk[..read]),
            Err(_) => break,
        }
    }
    let response = String::from_utf8_lossy(&buffer).into_owned();
    if !response.starts_with("HTTP/1.1 200") {
        return None;
    }
    serde_json::from_str(response.split_once("\r\n\r\n")?.1).ok()
}

/// Asks the running daemon to stop, and waits for it to stop answering.
pub fn stop(state_dir: &Path) -> Result<(), String> {
    stop_instance(state_dir, None)
}

pub fn stop_instance(state_dir: &Path, expected: Option<&str>) -> Result<(), String> {
    let descriptor = instance::read_descriptor(state_dir).ok_or("no daemon descriptor to stop")?;
    if let Some(expected) = expected
        && descriptor.get("daemonInstanceId").and_then(Value::as_str) != Some(expected)
    {
        return Err("the running daemon changed before the upgrade; reconnect to check it again".to_owned());
    }
    let pid = descriptor
        .get("pid")
        .and_then(Value::as_u64)
        .ok_or("descriptor has no pid")?;
    let stop_pid =
        u32::try_from(pid).map_err(|_| format!("no process {pid} to signal"))?;
    nexo_core::platform::signal_daemon_stop(state_dir, stop_pid)?;
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        // Wait for the process itself, not only its readiness port: on Windows a
        // connect to a port the shutdown already closed can stall for seconds, and
        // a caller may start the successor as soon as `stop` returns.
        if !nexo_core::platform::process_alive(stop_pid) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(50));
    }
    Err(format!("daemon {pid} still running after 5 s"))
}

/// The daemon's log line. stdout is redirected to a file in the state directory
/// when the GUI starts the helper, so this is what a support request reads.
pub fn log(message: &str) {
    println!("[nexo-daemon pid={}] {message}", std::process::id());
}
