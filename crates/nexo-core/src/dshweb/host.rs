//! One DeepSeek Harness host: the `dsh web` process, its launch handshake, its
//! unary HTTP plane, and its single multiplexed stream socket.
//!
//! Harness is a resident server, not a per-session child. One process serves every
//! thread — a session is a name inside it — so this type is shared: [`acquire`]
//! hands out the same host to every thread that runs the same binary, and the host
//! stops when the last of them lets go.
//!
//! The handshake, in the order the host insists on:
//!
//! 1. it prints `dsh web: http://127.0.0.1:PORT/?token=…` once it is listening;
//! 2. that token is traded at `GET /` for a browser-auth cookie (`303`, then
//!    `dsh-auth-*`), which every later request presents;
//! 3. `/api/<method>` takes one JSON envelope per call;
//! 4. `/api/remote.mux` carries every stream of every session, tagged by the
//!    `streamId` this client minted when it opened one.
//!
//! The host runs under a shell guardian, and that is what makes a closed pipe mean
//! "no client left": the host itself does not read its stdin (0.2.2-rc.3 stays up
//! for days behind a closed one), so this client would otherwise have to be alive
//! to stop it. The guardian holds this daemon's pipe, hands the host `/dev/null`
//! instead, and signals the host when the pipe ends — including when the operating
//! system closes it because this daemon died without running any cleanup.

use crate::http::{Http, HttpError};
use crate::wsclient::{Frame, WsClient, WsError};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

/// How long the stream socket waits for the next frame before it checks whether
/// this daemon still wants it. The tick is the reader's liveness check.
const READ_TICK: Duration = Duration::from_secs(2);
/// How long booting may take. A cold profile composes its plugin tree first.
const READY_TIMEOUT: Duration = Duration::from_secs(90);
/// How much of the host's stderr is kept for diagnostics.
const STDERR_TAIL_BYTES: usize = 16 * 1024;
/// How long the guardian gets to stop the host after its pipe closes. Measured at
/// ~0.2s on a warm machine; the margin is a bound, not a wait.
const STOP_GRACE: Duration = Duration::from_secs(2);
/// How long a host that ignored both the pipe and `SIGTERM` gets before `SIGKILL`.
const KILL_GRACE: Duration = Duration::from_secs(2);
/// The name the guardian reports as `$0`, so a stray one names its own purpose.
#[cfg(unix)]
const GUARDIAN_NAME: &str = "nexo-dsh-guardian";

/// The shell that stands between this daemon and the host.
///
/// It starts the host with `/dev/null` as its input and keeps this daemon's pipe
/// for itself, so the pipe carries one meaning: a reader. When it ends — this
/// daemon closed it, or the operating system did because the daemon is gone — the
/// guardian signals the host and leaves. The watcher covers the other direction: a
/// host that exits on its own takes the guardian with it instead of leaving a
/// shell behind holding a pipe nobody will close.
#[cfg(unix)]
const GUARDIAN_SCRIPT: &str = r#"
parent=$$
child=
watcher=
cleanup() {
  trap - EXIT HUP INT TERM
  if [ -n "$watcher" ]; then kill -TERM "$watcher" 2>/dev/null || true; fi
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  exit 0
}
trap cleanup EXIT HUP INT TERM
"$@" </dev/null &
child=$!
(
  while kill -0 "$child" 2>/dev/null; do sleep 1; done
  kill -TERM "$parent" 2>/dev/null || true
) &
watcher=$!
while IFS= read -r _; do :; done
"#;

/// The name this transport uses in errors a person reads.
pub const DISPLAY_NAME: &str = "DeepSeek Harness";

/// How to start one host.
#[derive(Debug, Clone)]
pub struct HostConfig {
    /// The `dsh` program, already resolved.
    pub program: PathBuf,
    /// The PATH handed to the child.
    pub path: String,
}

/// A frame of one stream, as the socket delivered it.
pub type Sink = Arc<dyn Fn(Value) + Send + Sync>;

/// One connected host.
pub struct Host {
    http: Http,
    /// The stream socket. Reads and writes lock different halves, so this is
    /// shared rather than locked: a reader waiting for a frame must not make a
    /// writer wait.
    socket: Arc<WsClient>,
    child: Mutex<Option<Child>>,
    /// Held open and never written to. See the module note.
    stdin: Mutex<Option<ChildStdin>>,
    stderr_tail: Arc<Mutex<Vec<u8>>>,
    temp_dir: PathBuf,
    streams: Mutex<HashMap<String, Sink>>,
    /// One sink per live session, for the host-wide frames that name a session:
    /// a decision the host needs, and a projection it changed.
    sessions: Mutex<HashMap<String, Sink>>,
    next_stream: AtomicU64,
    /// The host's name for this client, from the `$events` stream's `ready`
    /// frame. A decision taken on the user's behalf is answered with it.
    client_id: Mutex<Option<String>>,
    closed: Mutex<Option<String>>,
    /// The pool slot this host is the resident process of, once it has one. It is
    /// what lets the pool learn that the host stopped and serialise the next start
    /// behind that teardown instead of racing a dying process over the harness's
    /// own session store. A host booted outside the pool has none.
    slot: OnceLock<Weak<PoolSlot>>,
}

impl Host {
    /// Boots a host and completes the handshake.
    pub fn boot(config: &HostConfig) -> Result<Arc<Host>, String> {
        let temp_dir = std::env::temp_dir().join(format!(
            "nexo-dsh-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|since| since.as_nanos())
                .unwrap_or_default()
        ));
        std::fs::create_dir_all(&temp_dir)
            .map_err(|error| format!("could not create a working directory: {error}"))?;

        let mut command = command_for(&config.program);
        command
            .args(["web", "--host", "127.0.0.1", "--port", "0", "--no-open"])
            // Harness scopes its own session catalog to the process's directory.
            // A scratch directory keeps it from scanning whatever project the
            // user launched the daemon from; each session names its own cwd.
            .current_dir(&temp_dir)
            .env("PATH", &config.path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        command.process_group(0);

        let mut child = command
            .spawn()
            .map_err(|error| format!("the harness could not be started: {error}"))?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or("the harness's output was not piped")?;
        let stderr = child.stderr.take().ok_or("the harness's errors were not piped")?;

        let stderr_tail = Arc::new(Mutex::new(Vec::new()));
        {
            let tail = Arc::clone(&stderr_tail);
            std::thread::Builder::new()
                .name("nexo-dsh-stderr".to_owned())
                .spawn(move || drain_stderr(stderr, tail))
                .map_err(|error| format!("could not read the harness's errors: {error}"))?;
        }

        let ready = match read_ready(&mut child, stdout) {
            Ok(ready) => ready,
            Err(error) => {
                stop_child(&mut child);
                let _ = std::fs::remove_dir_all(&temp_dir);
                let tail = String::from_utf8_lossy(&stderr_tail.lock().expect("stderr").clone()).into_owned();
                return Err(match tail.trim() {
                    "" => error,
                    tail => format!("{error}: {tail}"),
                });
            }
        };

        let http = Http::parse(&ready.root)
            .map_err(|error: HttpError| format!("the harness published {error}"))?;
        let exchange = http
            .get(&format!("/?token={}", ready.token), false)
            .map_err(|error| format!("the launch token was not accepted: {error}"))?;
        let cookie = exchange
            .header("set-cookie")
            .and_then(|value| value.split(';').next())
            .map(str::to_owned)
            .ok_or_else(|| "the harness minted no browser-auth cookie".to_owned())?;
        let http = http.with_cookie(Some(cookie.clone()));

        let socket = WsClient::connect_with_timeout(
            http.host(),
            http.port(),
            "/api/remote.mux",
            Some(&cookie),
            Some(READ_TICK),
        )
        .map_err(|error: WsError| format!("the stream socket refused this client: {error}"))?;

        let host = Arc::new(Host {
            http,
            socket: Arc::new(socket),
            child: Mutex::new(Some(child)),
            stdin: Mutex::new(stdin),
            stderr_tail,
            temp_dir,
            streams: Mutex::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
            next_stream: AtomicU64::new(1),
            client_id: Mutex::new(None),
            closed: Mutex::new(None),
            slot: OnceLock::new(),
        });

        // The stream socket is read on its own thread and every frame is handed to
        // the sink of the stream it names, so a session's fold never waits for
        // another session's traffic.
        let reader_host = Arc::downgrade(&host);
        std::thread::Builder::new()
            .name("nexo-dsh-mux".to_owned())
            .spawn(move || read_socket(reader_host))
            .map_err(|error| format!("could not read the stream socket: {error}"))?;

        // The two host-wide streams have to exist before any session: `$events`
        // names this client, and `session/control` reports every session's
        // projections.
        host.open_stream("$events", json!({}), Arc::new(|_frame| {}))
            .map_err(|error| format!("the host-wide events stream was refused: {error}"))?;
        host.open_stream("session/control", json!({}), Arc::new(|_frame| {}))
            .map_err(|error| format!("the host-wide control stream was refused: {error}"))?;
        Ok(host)
    }

    /// One unary call, and the answer's `value`.
    pub fn rpc(&self, method: &str, args: Value) -> Result<Value, String> {
        if let Some(reason) = self.closed.lock().expect("closed lock").clone() {
            return Err(reason);
        }
        let body = json!({
            "type": "client-request",
            "rpcId": format!("nexo-{method}-{}", self.next_stream.fetch_add(1, Ordering::Relaxed)),
            "method": method,
            "payload": { "args": args },
        });
        let response = self
            .http
            .post_json(&format!("/api/{method}"), &body.to_string())
            .map_err(|error| format!("{DISPLAY_NAME} did not answer `{method}`: {error}"))?;
        let value: Value = serde_json::from_slice(&response.body)
            .map_err(|error| format!("`{method}` answered something that is not JSON: {error}"))?;
        let result = &value["result"];
        if result["ok"].as_bool() != Some(true) {
            let code = result["error"]["code"].as_str().unwrap_or("unknown");
            let message = result["error"]["message"]
                .as_str()
                .unwrap_or("the harness refused the request");
            return Err(format!("{DISPLAY_NAME} refused `{method}` ({code}): {message}"));
        }
        Ok(result["value"].clone())
    }

    /// Opens one logical stream. The sink is called on the socket's reader thread,
    /// so it must never block: the session it belongs to pushes into a queue.
    pub fn open_stream(&self, endpoint: &str, args: Value, sink: Sink) -> Result<String, String> {
        if let Some(reason) = self.closed.lock().expect("closed lock").clone() {
            return Err(reason);
        }
        let id = format!("s{}", self.next_stream.fetch_add(1, Ordering::Relaxed));
        self.streams
            .lock()
            .expect("streams lock")
            .insert(id.clone(), sink);
        self.write(json!({
            "type": "open",
            "streamId": id,
            "endpoint": endpoint,
            "payload": { "args": args },
        }))?;
        Ok(id)
    }

    /// Stops one stream. A cancel for a stream the host already ended is refused
    /// by the host; the registration is what mattered.
    pub fn close_stream(&self, id: &str) {
        self.streams.lock().expect("streams lock").remove(id);
        let _ = self.write(json!({ "type": "cancel", "streamId": id }));
    }

    /// Writes one frame to the socket.
    fn write(&self, frame: Value) -> Result<(), String> {
        self.socket
            .send_text(&frame.to_string())
            .map_err(|error| format!("the stream socket could not be written: {error}"))
    }

    /// Answers a decision the host asked this client to make.
    pub fn answer(&self, event_id: &str, outcome: Value) -> Result<(), String> {
        let client_id = self
            .client_id
            .lock()
            .expect("client lock")
            .clone()
            .ok_or_else(|| format!("{DISPLAY_NAME} has not named this client yet"))?;
        self.rpc(
            "$events/result",
            json!({ "clientId": client_id, "eventId": event_id, "outcome": outcome }),
        )
        .map(|_| ())
    }

    /// Registers a session's sink for the host-wide frames that name it.
    pub fn attach_session(&self, session_id: &str, sink: Sink) {
        self.sessions
            .lock()
            .expect("sessions lock")
            .insert(session_id.to_owned(), sink);
    }

    pub fn detach_session(&self, session_id: &str) {
        self.sessions
            .lock()
            .expect("sessions lock")
            .remove(session_id);
    }

    /// The host's name for this client, once the `$events` stream has said it.
    #[must_use]
    pub fn client_id(&self) -> Option<String> {
        self.client_id.lock().expect("client lock").clone()
    }

    /// Why the host is gone, when it is.
    #[must_use]
    pub fn closed_reason(&self) -> Option<String> {
        self.closed.lock().expect("closed lock").clone()
    }

    #[must_use]
    pub fn stderr_tail(&self) -> String {
        String::from_utf8_lossy(&self.stderr_tail.lock().expect("stderr lock")).into_owned()
    }

    /// Marks the host finished and tells every stream, which is how a session
    /// learns that its records are not coming.
    fn close(&self, reason: &str) {
        let mut closed = self.closed.lock().expect("closed lock");
        if closed.is_some() {
            return;
        }
        *closed = Some(reason.to_owned());
        drop(closed);
        let streams = {
            let mut guard = self.streams.lock().expect("streams lock");
            std::mem::take(&mut *guard)
        };
        for (_id, sink) in streams {
            sink(json!({ "type": "closed", "reason": reason }));
        }
    }

    fn remember_client(&self, value: &Value) {
        if value["type"].as_str() != Some("ready") {
            return;
        }
        if let Some(id) = value["clientId"].as_str() {
            *self.client_id.lock().expect("client lock") = Some(id.to_owned());
        }
    }

    fn route(&self, stream_id: &str, value: Value) {
        self.remember_client(&value);
        // A host-wide frame names the session it is about: a decision the host
        // wants (`waterfall`, `agentId`), or a state it changed (`projection`,
        // `sessionId`). A baseline names sessions in a map, so every session
        // decides for itself whether it is mentioned.
        if let Some(session_id) = value
            .get("agentId")
            .or_else(|| value.get("sessionId"))
            .and_then(Value::as_str)
        {
            let sink = self
                .sessions
                .lock()
                .expect("sessions lock")
                .get(session_id)
                .cloned();
            if let Some(sink) = sink {
                sink(value.clone());
            }
        } else if value["type"].as_str() == Some("baseline") {
            let sinks: Vec<Sink> = self
                .sessions
                .lock()
                .expect("sessions lock")
                .values()
                .cloned()
                .collect();
            for sink in sinks {
                sink(value.clone());
            }
        }
        let sink = self
            .streams
            .lock()
            .expect("streams lock")
            .get(stream_id)
            .cloned();
        let Some(sink) = sink else {
            return;
        };
        // A stream the host ended cannot produce another frame; forgetting it
        // keeps a reopened session from receiving the old generation's traffic.
        if matches!(value["type"].as_str(), Some("end") | Some("error")) {
            self.streams
                .lock()
                .expect("streams lock")
                .remove(stream_id);
        }
        sink(value);
    }
}

impl Drop for Host {
    /// Stops the process, and tells the pool what happened to it.
    ///
    /// A host the pool still names hands its slot back before the next start can
    /// run, because two hosts over one harness session store is the race the pool
    /// exists to prevent. A host the pool has already replaced only stops.
    fn drop(&mut self) {
        let this: *const Host = self;
        let slot = self.slot.get().and_then(Weak::upgrade);
        let resident = match &slot {
            Some(slot) => {
                let mut state = slot.state.lock().expect("host slot");
                let resident = matches!(
                    &*state,
                    PoolState::Running(running) if std::ptr::eq(running.as_ptr(), this)
                );
                if resident {
                    *state = PoolState::Stopping;
                }
                resident
            }
            None => false,
        };
        self.shutdown();
        if let (true, Some(slot)) = (resident, slot) {
            *slot.state.lock().expect("host slot") = PoolState::Vacant;
            slot.changed.notify_all();
        }
    }
}

impl Host {
    /// Stops the child and removes the scratch directory: the one place a host's
    /// process ends, whether the pool released it or this daemon is going away.
    fn shutdown(&mut self) {
        self.close("the harness host was stopped");
        self.socket.send_close();
        // Closing the death pipe is the polite path, and the guardian is what
        // makes it mean anything: the host is signaled as soon as the pipe ends.
        if let Some(stdin) = self.stdin.lock().expect("stdin lock").take() {
            drop(stdin);
        }
        if let Some(mut child) = self.child.lock().expect("child lock").take() {
            stop_child(&mut child);
        }
        let _ = std::fs::remove_dir_all(&self.temp_dir);
    }
}

/// The command that starts one host, guardian included on the platforms that have
/// one.
fn command_for(program: &std::path::Path) -> Command {
    #[cfg(unix)]
    {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", GUARDIAN_SCRIPT, GUARDIAN_NAME]).arg(program);
        command
    }
    #[cfg(not(unix))]
    {
        Command::new(program)
    }
}

/// Stops the host and reaps it.
///
/// The caller has already closed the pipe, which is the sequence the guardian
/// answers; the signals are for a guardian or a host that did not. Measured on a
/// warm machine: ~0.2s when the pipe is taken, and the escalation costs nothing
/// when it is not reached.
fn stop_child(child: &mut Child) {
    if wait_for_exit(child, STOP_GRACE) {
        return;
    }
    #[cfg(unix)]
    signal_group(child.id(), Signal::Term);
    #[cfg(not(unix))]
    let _ = child.kill();
    if wait_for_exit(child, KILL_GRACE) {
        return;
    }
    #[cfg(unix)]
    signal_group(child.id(), Signal::Kill);
    #[cfg(not(unix))]
    let _ = child.kill();
    let _ = child.wait();
}

/// Polls for the child's exit until `grace` runs out. `true` when it is gone.
fn wait_for_exit(child: &mut Child, grace: Duration) -> bool {
    let deadline = Instant::now() + grace;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => return false,
        }
    }
}

/* -------------------------------------------------------------------- pool ---- */

/// How one host's starts and stops are ordered.
///
/// A `Starting` or `Stopping` slot is a promise somebody else is performing: a
/// second caller waits for it instead of booting a rival, which is what keeps one
/// picker open from starting two hosts. The state is deliberately held across a
/// start and a stop rather than inferred from liveness, because the harness's own
/// session store is written by the process, not by the socket this client sees.
enum PoolState {
    /// Nothing is running and nothing is starting.
    Vacant,
    /// A caller is booting the host right now; everybody else waits.
    Starting,
    /// A host is serving. Weak, because the host stops itself when the last lease
    /// lets go.
    Running(Weak<Host>),
    /// The last lease has let go and the process is being stopped. A start waits,
    /// or the replacement would write the store beside the host it is replacing.
    Stopping,
}

struct PoolSlot {
    state: Mutex<PoolState>,
    /// Signalled on every transition, so a waiter re-reads the state it covers.
    changed: Condvar,
}

impl Default for PoolSlot {
    fn default() -> Self {
        Self {
            state: Mutex::new(PoolState::Vacant),
            changed: Condvar::new(),
        }
    }
}

/// The slots this daemon has for the programs it runs. A slot outlives the host it
/// describes: it holds the Weak, and the ordering of the starts and stops around it.
fn pool() -> &'static Mutex<HashMap<PathBuf, Arc<PoolSlot>>> {
    static POOL: OnceLock<Mutex<HashMap<PathBuf, Arc<PoolSlot>>>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The host for this program, booted if there is none and joined if there is.
///
/// Blocking by design: every caller already runs on a thread that may wait, and a
/// caller that arrives while a boot is in flight waits for that boot rather than
/// starting a second `dsh web`.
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
            PoolState::Running(running) => match running.upgrade() {
                // A host somebody still holds, and that is still talking, is the answer.
                Some(host) if host.closed_reason().is_none() => return Ok(host),
                // Its last lease is letting go right now, so its stop is about to
                // vacate the slot: a start here would run beside that teardown.
                None => {
                    drop(slot.changed.wait(state).expect("host slot"));
                    continue;
                }
                // A host that lost its socket is not one to hand out; this caller
                // replaces it, and the host it replaces stops where it stands.
                Some(_) => {
                    *state = PoolState::Starting;
                    break;
                }
            },
            PoolState::Vacant => {
                *state = PoolState::Starting;
                break;
            }
            PoolState::Starting | PoolState::Stopping => {
                drop(slot.changed.wait(state).expect("host slot"));
            }
        }
    }

    let started = start(config);
    let mut state = slot.state.lock().expect("host slot");
    match started {
        Ok(host) => {
            let _ = host.slot.set(Arc::downgrade(&slot));
            *state = PoolState::Running(Arc::downgrade(&host));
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

/* ------------------------------------------------------------------ reading ---- */

struct Ready {
    root: String,
    token: String,
}

/// Waits for the line the host prints once it is listening.
///
/// A guardian that could not run the program exits instead of printing anything,
/// so the child is watched as well: reporting "it stopped" and its own stderr is
/// worth more than a person waiting out `READY_TIMEOUT` for a binary that is not
/// there.
fn read_ready(child: &mut Child, stdout: std::process::ChildStdout) -> Result<Ready, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("nexo-dsh-stdout".to_owned())
        .spawn(move || {
            let mut announced = false;
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                if !announced && line.trim_start().starts_with("dsh web: ") {
                    announced = true;
                    if sender.send(parse_ready(line.trim())).is_err() {
                        break;
                    }
                }
                // Anything before the ready line is diagnostics from the profile;
                // the pipe has to keep draining after it too, or a host that writes
                // there would block on a full one.
            }
        })
        .map_err(|error| format!("could not read the harness's output: {error}"))?;

    let deadline = Instant::now() + READY_TIMEOUT;
    loop {
        match receiver.recv_timeout(Duration::from_millis(50)) {
            Ok(ready) => return Ok(ready),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                return Err(format!("{DISPLAY_NAME} closed its output before it was listening"));
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if Instant::now() >= deadline {
                    return Err(format!(
                        "{DISPLAY_NAME} did not start within {}s",
                        READY_TIMEOUT.as_secs()
                    ));
                }
                if let Ok(Some(status)) = child.try_wait() {
                    return Err(format!(
                        "{DISPLAY_NAME} stopped before it was listening ({status})"
                    ));
                }
            }
        }
    }
}

/// `http://127.0.0.1:PORT/?token=…` from the ready line.
fn parse_ready(line: &str) -> Ready {
    let trimmed = line.trim();
    let trimmed = trimmed.strip_prefix("dsh web: ").unwrap_or(trimmed);
    let (root, token) = match trimmed.split_once("/?token=") {
        Some((root, token)) => (root, token.split_whitespace().next().unwrap_or(token)),
        None => (trimmed, ""),
    };
    Ready {
        root: root.trim_end_matches('/').to_owned(),
        token: token.to_owned(),
    }
}

fn read_socket(host: Weak<Host>) {
    loop {
        // The upgrade is taken per frame: holding it would keep the host alive
        // for as long as this thread runs, and the last session letting go is
        // what stops it.
        let Some(strong) = host.upgrade() else {
            return;
        };
        let read = strong.socket.read();
        match read {
            Ok(Frame::Text(text)) => {
                let value: Value = match serde_json::from_str(&text) {
                    Ok(value) => value,
                    Err(error) => {
                        eprintln!("nexo-dsh: the host wrote a frame that is not JSON: {error}");
                        continue;
                    }
                };
                match value["type"].as_str().unwrap_or("") {
                    "item" => {
                        let stream = value["streamId"].as_str().unwrap_or("").to_owned();
                        strong.route(&stream, value["value"].clone());
                    }
                    // A generation of a stream ended, or was refused. Both are
                    // reported to the sink that opened it.
                    "end" | "error" => {
                        let stream = value["streamId"].as_str().unwrap_or("").to_owned();
                        strong.route(&stream, value);
                    }
                    other => {
                        eprintln!("nexo-dsh: the host wrote an unhandled frame `{other}`");
                    }
                }
            }
            Ok(Frame::Ping(payload)) => {
                let _ = strong.socket.send_pong(&payload);
            }
            Ok(Frame::Close) | Ok(_) => {
                strong.close("the harness stopped streaming");
                return;
            }
            // Nothing arrived before the tick: the host is fine, or this daemon
            // has let go of it. The upgrade above is what answers that.
            Err(WsError::Idle) => continue,
            Err(error) => {
                strong.close(&format!("the harness's stream socket failed: {error}"));
                return;
            }
        }
    }
}

fn drain_stderr(mut stderr: std::process::ChildStderr, tail: Arc<Mutex<Vec<u8>>>) {
    let mut buffer = [0_u8; 8 * 1024];
    while let Ok(read) = stderr.read(&mut buffer) {
        if read == 0 {
            break;
        }
        let mut tail = tail.lock().expect("stderr lock");
        tail.extend_from_slice(&buffer[..read]);
        if tail.len() > STDERR_TAIL_BYTES {
            let excess = tail.len() - STDERR_TAIL_BYTES;
            tail.drain(0..excess);
        }
    }
}

#[cfg(unix)]
fn signal_group(pid: u32, signal: Signal) {
    let signal = match signal {
        Signal::Term => libc::SIGTERM,
        Signal::Kill => libc::SIGKILL,
    };
    unsafe {
        libc::kill(-(pid as i32), signal);
    }
}

/// The two signals a stop escalates through, to the guardian's whole process
/// group. The group is signalled with `Term` and only then with `Kill`, so a host
/// that closes its own files leaves cleanly.
#[cfg(unix)]
#[derive(Clone, Copy)]
enum Signal {
    Term,
    Kill,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn a_ready_line_is_read_with_its_launch_token() {
        let ready = parse_ready("dsh web: http://127.0.0.1:51234/?token=abc-123");
        assert_eq!(ready.root, "http://127.0.0.1:51234");
        assert_eq!(ready.token, "abc-123");
    }

    #[test]
    fn a_ready_line_without_a_token_is_still_reported() {
        // Harness before 0.1.2 printed no token. Naming the address is more useful
        // than refusing the line: the caller says what is missing.
        let ready = parse_ready("http://127.0.0.1:1/");
        assert_eq!(ready.root, "http://127.0.0.1:1");
        assert_eq!(ready.token, "");
    }

    #[test]
    fn an_absent_host_is_reported_rather_than_invented() {
        // A program that is not there is the guardian's failure, not ours: it exits
        // instead of printing an address, and the answer says so rather than leaving
        // a caller to sit out `READY_TIMEOUT` for a binary no build could start.
        let error = acquire(&HostConfig {
            program: PathBuf::from("/nonexistent/dsh"),
            path: "/usr/bin:/bin".to_owned(),
        })
        .err()
        .expect("no host");
        assert!(error.contains("before it was listening"), "{error}");
        assert!(error.contains("/nonexistent/dsh"), "{error}");
    }

    fn slot_config(program: &str) -> HostConfig {
        // One program per test, so the pool's slots cannot share a boot between them.
        HostConfig {
            program: PathBuf::from(program),
            path: String::new(),
        }
    }

    #[test]
    fn a_boot_in_flight_is_shared_rather_than_repeated() {
        // The point of the slot: a second caller waits for the boot somebody else is
        // already doing. Booting a rival would write the harness's own session store
        // twice over, which is what the ordering is for.
        let starts = Arc::new(AtomicUsize::new(0));
        let (release, released) = std::sync::mpsc::channel::<()>();
        let released = Arc::new(Mutex::new(released));
        let config = slot_config("/nonexistent/nexo-pool-shared");

        let booting = {
            let (starts, released, config) = (Arc::clone(&starts), Arc::clone(&released), config.clone());
            std::thread::spawn(move || {
                acquire_with(&config, move |_| {
                    starts.fetch_add(1, Ordering::SeqCst);
                    // Hold the slot until the test has looked at it.
                    let _ = released.lock().expect("release").recv();
                    Err("the fake host stayed down".to_owned())
                })
            })
        };
        let mut waited = 0;
        while starts.load(Ordering::SeqCst) == 0 && waited < 200 {
            std::thread::sleep(Duration::from_millis(10));
            waited += 1;
        }
        assert_eq!(starts.load(Ordering::SeqCst), 1, "the first boot never ran");

        let waiting = {
            let (starts, config) = (Arc::clone(&starts), config.clone());
            std::thread::spawn(move || {
                acquire_with(&config, move |_| {
                    starts.fetch_add(1, Ordering::SeqCst);
                    Err("the fake host stayed down".to_owned())
                })
            })
        };
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(
            starts.load(Ordering::SeqCst),
            1,
            "a second caller started a host of its own while one was booting"
        );

        release.send(()).expect("release the boot");
        assert!(booting.join().expect("booting thread").is_err());
        assert!(waiting.join().expect("waiting thread").is_err());
    }

    #[test]
    fn a_failed_boot_leaves_the_slot_for_the_next_caller() {
        let starts = Arc::new(AtomicUsize::new(0));
        let config = slot_config("/nonexistent/nexo-pool-failed");
        for _ in 0..2 {
            let starts = Arc::clone(&starts);
            let outcome = acquire_with(&config, move |_| {
                starts.fetch_add(1, Ordering::SeqCst);
                Err("the fake host stayed down".to_owned())
            });
            assert!(outcome.is_err());
        }
        assert_eq!(
            starts.load(Ordering::SeqCst),
            2,
            "a refused boot left the slot claimed"
        );
    }
}
