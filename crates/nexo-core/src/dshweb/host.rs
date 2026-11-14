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
//! The child is started with its stdin held open and never written to: when this
//! daemon dies without running any cleanup, the operating system closes that end
//! and the host reads EOF as "no client left". It is the one teardown that does
//! not depend on this process being alive to perform it.

use crate::http::{Http, HttpError};
use crate::wsclient::{Frame, WsClient, WsError};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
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
/// How long a released host gets to exit on its own before it is killed.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);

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
    socket: Mutex<WsClient>,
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

        let mut command = Command::new(&config.program);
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

        let ready = match read_ready(stdout) {
            Ok(ready) => ready,
            Err(error) => {
                kill_group(child.id());
                let _ = child.wait();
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
            socket: Mutex::new(socket),
            child: Mutex::new(Some(child)),
            stdin: Mutex::new(stdin),
            stderr_tail,
            temp_dir,
            streams: Mutex::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
            next_stream: AtomicU64::new(1),
            client_id: Mutex::new(None),
            closed: Mutex::new(None),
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
        let socket = self.socket.lock().expect("socket lock");
        socket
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
    fn drop(&mut self) {
        self.close("the harness host was stopped");
        {
            let socket = self.socket.lock().expect("socket lock");
            socket.send_close();
        }
        // Closing the death pipe is the polite path: the host reads EOF and
        // leaves on its own. The kill after the grace is for one that does not.
        if let Some(stdin) = self.stdin.lock().expect("stdin lock").take() {
            drop(stdin);
        }
        let mut guard = self.child.lock().expect("child lock");
        if let Some(mut child) = guard.take() {
            let deadline = Instant::now() + SHUTDOWN_GRACE;
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) if Instant::now() < deadline => {
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    _ => {
                        kill_group(child.id());
                        let _ = child.wait();
                        break;
                    }
                }
            }
        }
        let _ = std::fs::remove_dir_all(&self.temp_dir);
    }
}

/* -------------------------------------------------------------------- pool ---- */

/// The hosts this daemon has booted, by program. A live host is shared; the last
/// session to let go of it stops it, so an idle profile does not occupy a process
/// for the rest of the daemon's life.
fn pool() -> &'static Mutex<HashMap<PathBuf, Weak<Host>>> {
    static POOL: OnceLock<Mutex<HashMap<PathBuf, Weak<Host>>>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The host for this program, booted if there is none.
pub fn acquire(config: &HostConfig) -> Result<Arc<Host>, String> {
    {
        let mut pool = pool().lock().expect("host pool");
        if let Some(host) = pool.get(&config.program).and_then(Weak::upgrade) {
            return Ok(host);
        }
        pool.remove(&config.program);
    }
    // Booting happens outside the lock: it takes seconds and must not block a
    // thread that wants a host for the same binary on the other side of the map.
    let host = Host::boot(config)?;
    let mut pool = pool().lock().expect("host pool");
    if let Some(existing) = pool.get(&config.program).and_then(Weak::upgrade) {
        // A boot raced this one. The other host is already serving, so this one is
        // dropped — after the lock, so its shutdown does not hold the pool.
        drop(pool);
        drop(host);
        return Ok(existing);
    }
    pool.insert(config.program.clone(), Arc::downgrade(&host));
    Ok(host)
}

/* ------------------------------------------------------------------ reading ---- */

struct Ready {
    root: String,
    token: String,
}

/// Waits for the line the host prints once it is listening.
fn read_ready(stdout: std::process::ChildStdout) -> Result<Ready, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("nexo-dsh-stdout".to_owned())
        .spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                if line.trim_start().starts_with("dsh web: ") {
                    if sender.send(parse_ready(line.trim())).is_err() {
                        break;
                    }
                    // The ready line is the only thing this thread is here for.
                    return;
                }
                // Anything before it is diagnostics from the profile; after it the
                // pipe has to keep draining or the child would block on a full
                // one, which is why the loop keeps reading rather than exiting on
                // the first line.
            }
        })
        .map_err(|error| format!("could not read the harness's output: {error}"))?;

    match receiver.recv_timeout(READY_TIMEOUT) {
        Ok(ready) => Ok(ready),
        Err(_) => Err(format!(
            "{DISPLAY_NAME} did not start within {}s",
            READY_TIMEOUT.as_secs()
        )),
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
        let read = {
            let mut socket = strong.socket.lock().expect("socket lock");
            socket.read()
        };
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
                let socket = strong.socket.lock().expect("socket lock");
                let _ = socket.send_pong(&payload);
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
fn kill_group(pid: u32) {
    unsafe {
        libc::kill(-(pid as i32), libc::SIGTERM);
    }
}

#[cfg(not(unix))]
fn kill_group(_pid: u32) {}

#[cfg(test)]
mod tests {
    use super::*;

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
        let error = acquire(&HostConfig {
            program: PathBuf::from("/nonexistent/dsh"),
            path: "/usr/bin:/bin".to_owned(),
        })
        .err()
        .expect("no host");
        assert!(error.contains("could not be started"), "{error}");
    }
}
