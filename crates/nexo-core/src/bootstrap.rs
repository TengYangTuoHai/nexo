//! Finding and starting the local daemon.
//!
//! It locates the helper next to the running executable, starts it in its own
//! session so it does not die with the GUI, waits for it to answer readiness, and
//! reports where it is. It never holds the daemon, never speaks its protocol, and
//! never stops it — the daemon's lifetime is its own.
//!
//! `nsh`'s `process.spawn` is deliberately not used: nsh-core supervises the VM's
//! children as a `Local` and kills every one of them when the VM goes, which is
//! exactly the behaviour the daemon has to escape.
//!
//! Every method here blocks — on a readiness wait, a TCP round trip, or a `kill`
//! — so the nsh boundary runs them off the UI thread. Nothing in this file may
//! assume it is on a thread that is allowed to block: the waiting is normal here,
//! and only its *location* is the caller's decision.

use crate::now_ms;
use crate::platform;
use serde_json::{Value, json};
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};

/// The daemon's readiness route, answered before it accepts any protocol call.
pub const READINESS_PATH: &str = "/.well-known/nexo/environment";
/// Where a WebSocket ticket is bought.
pub const TICKET_PATH: &str = "/api/auth/websocket-ticket";
const READINESS_TIMEOUT_MS: u64 = 5_000;
const SPAWN_LOCK_TIMEOUT_MS: u64 = READINESS_TIMEOUT_MS + 2_000;

/// The app's own state directory on a mobile host that has no `HOME` variable
/// (Android). Set once by the native boundary from NSH's app data directory;
/// desktop and iOS keep resolving `~/.nexo` as before.
static STATE_DIR_OVERRIDE: OnceLock<PathBuf> = OnceLock::new();

/// A bootstrap handle. It owns no process: the daemon it starts outlives it.
pub struct Bootstrap;

impl Default for Bootstrap {
    fn default() -> Self {
        Self::new()
    }
}

impl Bootstrap {
    pub fn new() -> Self {
        Self {}
    }

    /// Where the state directory and the helper binary would be.
    pub fn paths(&mut self) -> Value {
        let state = state_dir();
        json!({
            "stateDir": state.as_ref().map(|path| path.to_string_lossy().into_owned()).unwrap_or_default(),
            "helper": helper_path().map(|path| path.to_string_lossy().into_owned()),
            "helperCandidates": helper_candidates().iter().map(|path| path.to_string_lossy().into_owned()).collect::<Vec<String>>(),
            "currentExe": std::env::current_exe().ok().map(|path| path.to_string_lossy().into_owned()),
            // The checkout the GUI was launched in: the project a thread belongs
            // to unless its row says otherwise. The script side cannot ask for it,
            // and a project's path has to be named by whoever knows it.
            "workingDirectory": std::env::current_dir().ok().map(|path| path.to_string_lossy().into_owned()),
        })
    }

    /// Reports the daemon that is already running, without starting one.
    pub fn probe(&mut self) -> Value {
        let state = match state_dir() {
            Ok(state) => state,
            Err(error) => return error_payload("BAD_STATE_DIR", &error),
        };
        let outcome = match live_daemon(&state) {
            Some(live) => json!({ "ok": true, "live": true, "daemon": live, "stateDir": state }),
            None => json!({
                "ok": true,
                "live": false,
                "reason": if read_descriptor(&state).is_some() { "STALE_DESCRIPTOR" } else { "NOT_RUNNING" },
                "stateDir": state,
            }),
        };
        log(&state, &format!("probe {}", compact(&outcome)));
        outcome
    }

    /// Trades the state directory's token for a single-use WebSocket ticket.
    ///
    /// The long-lived token stays on this side of the boundary: what the script
    /// is handed is valid once and for seconds, so a mistake in the UI layer is
    /// not a leaked credential. The daemon refuses a WebSocket handshake that
    /// carries a token as a header, because a browser cannot send one there.
    pub fn ticket(&mut self) -> Value {
        let state = match state_dir() {
            Ok(state) => state,
            Err(error) => return error_payload("BAD_STATE_DIR", &error),
        };
        let descriptor = match read_descriptor(&state) {
            Some(descriptor) => descriptor,
            None => {
                return error_payload(
                    "NOT_RUNNING",
                    "no daemon is announcing itself in the state directory",
                );
            }
        };
        let endpoint_text = descriptor
            .get("endpoint")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let endpoint = match endpoint_text.parse::<std::net::SocketAddr>() {
            Ok(endpoint) => endpoint,
            Err(_) => {
                return error_payload("BAD_DESCRIPTOR", &format!("bad endpoint {endpoint_text:?}"));
            }
        };
        let token = match std::fs::read_to_string(state.join("token")) {
            Ok(token) => token.trim().to_owned(),
            Err(_) => {
                return error_payload("NO_TOKEN", "the state directory has no token to trade");
            }
        };
        match post_for_json(endpoint, &token, TICKET_PATH) {
            Ok(body) => json!({
                "ok": true,
                "endpoint": endpoint_text,
                "ticket": body.get("ticket"),
                "expiresInSeconds": body.get("expiresInSeconds"),
                "stateDir": state,
            }),
            Err(error) => {
                let outcome = error_payload("TICKET_FAILED", &error);
                log(&state, &format!("ticket {}", compact(&outcome)));
                outcome
            }
        }
    }

    /// Makes sure one local daemon is running and returns its connection
    /// descriptor: endpoint, instance id, store id, versions and pid.
    ///
    /// Waiting is the correct behaviour here: a second window must not start a
    /// second daemon, and a connection must not be attempted before anything is
    /// listening. The caller's only job is to not wait on a UI thread, which is
    /// what the nsh boundary does.
    ///
    /// `release_version` is the daemon this app carries. A process left behind by
    /// another version is not reused: it answers requests of this release with a
    /// protocol it has never heard of, so it is stopped and the bundle's daemon takes
    /// its place. A newer daemon is left alone — the capabilities it advertises say
    /// what a window may rely on, so an older app can share it.
    pub fn ensure(&mut self, release_version: &str) -> Value {
        let started = Instant::now();
        let state = match state_dir() {
            Ok(state) => state,
            Err(error) => return error_payload("BAD_STATE_DIR", &error),
        };
        if let Some(live) = live_daemon(&state) {
            match outdated_daemon(&live, release_version) {
                None => {
                    let outcome = json!({
                        "ok": true, "launched": false, "daemon": live, "stateDir": state,
                        "elapsedMs": started.elapsed().as_millis(),
                    });
                    log(
                        &state,
                        &format!("reuse {compact}", compact = compact(&outcome)),
                    );
                    return outcome;
                }
                Some(found) => {
                    log(&state, &format!("replace local daemon {found} with {release_version}"));
                    if let Err(error) = stop_local(&state) {
                        return log_failure(&state, "STOP_FAILED", &error);
                    }
                }
            }
        }

        // Serialize starts across GUIs, then look again: another window may have
        // won the race while this one waited.
        let Some(_spawn_guard) = acquire_spawn_lock(&state) else {
            return log_failure(
                &state,
                "SPAWN_LOCK_TIMEOUT",
                "another GUI is starting the daemon",
            );
        };
        if let Some(live) = live_daemon(&state) {
            // Another window may have started a daemon while this one waited. The
            // same rule applies to it: only a daemon this release can speak to is
            // reused.
            if let Some(found) = outdated_daemon(&live, release_version) {
                log(&state, &format!("replace local daemon {found} with {release_version}"));
                if let Err(error) = stop_local(&state) {
                    return log_failure(&state, "STOP_FAILED", &error);
                }
            } else {
                let outcome = json!({
                    "ok": true, "launched": false, "waitedForOther": true, "daemon": live, "stateDir": state,
                    "elapsedMs": started.elapsed().as_millis(),
                });
                log(
                    &state,
                    &format!("reuse {compact}", compact = compact(&outcome)),
                );
                return outcome;
            }
        }

        let helper = match find_helper(&helper_candidates()) {
            Ok(path) => path,
            Err(error) => {
                return log_failure(
                    &state,
                    error.code,
                    &format!("{}\n{}", error.message, helper_lookup_context()),
                );
            }
        };
        // Releases ship an executable helper. A readable copy that lost its
        // execute bits can still be staged without modifying the app bundle.
        let helper = match stage_helper(&state, &helper) {
            Ok(path) => path,
            Err(error) => return log_failure(&state, "STAGE_FAILED", &error),
        };
        if let Err(error) = start_detached(&state, &helper) {
            return log_failure(&state, "START_FAILED", &error);
        }

        let deadline = Instant::now() + Duration::from_millis(READINESS_TIMEOUT_MS);
        loop {
            if let Some(live) = live_daemon(&state) {
                // An old daemon that outlived its stop signal still answers
                // readiness; accepting it here would hand the window a protocol
                // it cannot speak and hide that the replacement never started.
                if let Some(found) = outdated_daemon(&live, release_version) {
                    return log_failure(
                        &state,
                        "OUTDATED_DAEMON",
                        &format!(
                            "the local daemon still answers as {found}; this app needs {release_version}"
                        ),
                    );
                }
                let outcome = json!({
                    "ok": true, "launched": true, "daemon": live, "stateDir": state,
                    "helperPath": helper.to_string_lossy(),
                    "elapsedMs": started.elapsed().as_millis(),
                });
                log(
                    &state,
                    &format!("launch {compact}", compact = compact(&outcome)),
                );
                return outcome;
            }
            if Instant::now() > deadline {
                return log_failure(
                    &state,
                    "NOT_READY",
                    &format!(
                        "{helper:?} did not answer readiness within {READINESS_TIMEOUT_MS} ms"
                    ),
                );
            }
            thread::sleep(Duration::from_millis(50));
        }
    }

    /// Reads the local daemon's LAN access status (without exposing any client tokens).
    pub fn lan_status(&mut self) -> Value {
        self.lan_request("GET", "/api/lan/status", None)
    }

    /// Enables or disables the local daemon's opt-in LAN listener and mDNS advertisement.
    pub fn lan_set_enabled(&mut self, enabled: bool) -> Value {
        self.lan_request("POST", "/api/lan/enable", Some(&json!({ "enabled": enabled }).to_string()))
    }

    /// Mints a fresh single-use 6-digit pairing code on the local daemon.
    pub fn lan_create_pairing_code(&mut self) -> Value {
        self.lan_request("POST", "/api/lan/pair-code", Some(""))
    }

    /// Revokes one paired LAN client token immediately.
    pub fn lan_revoke_client(&mut self, client_id: &str) -> Value {
        self.lan_request("POST", "/api/lan/revoke", Some(&json!({ "clientId": client_id }).to_string()))
    }

    /// Reads the local daemon's relay tunnel status (never the registration key).
    pub fn relay_status(&mut self) -> Value {
        self.admin_request("GET", "/api/relay/status", None, "RELAY_CONTROL_FAILED")
    }

    /// Updates the local daemon's relay tunnel configuration and returns its status.
    pub fn relay_configure(&mut self, request: &Value) -> Value {
        self.admin_request(
            "POST",
            "/api/relay/configure",
            Some(&request.to_string()),
            "RELAY_CONTROL_FAILED",
        )
    }

    /// Imports the self-hosted relay server and registration key currently
    /// configured in the Alma desktop app on this computer, and enables it here.
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    pub fn relay_import_alma(&mut self) -> Value {
        match crate::alma_relay::relay_request_from_alma() {
            Ok(request) => self.relay_configure(&request),
            Err(message) => error_payload("ALMA_RELAY_UNAVAILABLE", &message),
        }
    }

    fn lan_request(&self, method: &str, path: &str, body: Option<&str>) -> Value {
        self.admin_request(method, path, body, "LAN_CONTROL_FAILED")
    }

    fn admin_request(&self, method: &str, path: &str, body: Option<&str>, failure_code: &str) -> Value {
        let state = match state_dir() {
            Ok(state) => state,
            Err(error) => return error_payload("BAD_STATE_DIR", &error),
        };
        let Some(descriptor) = read_descriptor(&state) else {
            return error_payload("NOT_RUNNING", "no daemon is running");
        };
        let Some(endpoint_text) = descriptor.get("endpoint").and_then(Value::as_str) else {
            return error_payload("BAD_DESCRIPTOR", "descriptor has no endpoint");
        };
        let Ok(endpoint) = endpoint_text.parse::<std::net::SocketAddr>() else {
            return error_payload("BAD_DESCRIPTOR", "descriptor endpoint is invalid");
        };
        let token = match std::fs::read_to_string(state.join("token")) {
            Ok(text) => text.trim().to_owned(),
            Err(error) => return error_payload("NO_TOKEN", &format!("could not read token: {error}")),
        };
        match request_for_json(endpoint, &token, method, path, body) {
            Ok(answer) => answer,
            Err(error) => error_payload(failure_code, &error),
        }
    }

    /// Asks the running daemon to stop.
    ///
    /// A GUI does not stop the daemon — it may have three more windows open, and
    /// the daemon outlives all of them. This is the cleanup a test run uses, and
    /// the reason a `nexo-daemon stop` CLI matters: when the descriptor is stale,
    /// nothing else can reach the process.
    pub fn stop(&mut self) -> Value {
        let state = match state_dir() {
            Ok(state) => state,
            Err(error) => return error_payload("BAD_STATE_DIR", &error),
        };
        let Some(descriptor) = read_descriptor(&state) else {
            return log_failure(&state, "NOT_RUNNING", "no daemon descriptor");
        };
        let Some(pid) = descriptor.get("pid").and_then(Value::as_u64) else {
            return log_failure(&state, "BAD_DESCRIPTOR", "the descriptor has no pid");
        };
        let sent = platform::signal_daemon_stop(&state, pid as u32).is_ok();
        let outcome = json!({ "ok": sent, "stopped": sent, "pid": pid, "stateDir": state });
        log(&state, &format!("stop {}", compact(&outcome)));
        outcome
    }
}

/// The version of the daemon that answered, when it is older than the one this app
/// carries.
fn outdated_daemon(live: &Value, release_version: &str) -> Option<String> {
    let found = live.get("daemonVersion").and_then(Value::as_str).unwrap_or("");
    crate::daemon_version::is_older(found, release_version).then(|| found.to_owned())
}

/// Stops the daemon a descriptor names and waits for it to be gone: it holds the
/// state directory's lock until it exits, and a start before that is refused.
///
/// A failure is returned rather than treated as stopped: continuing to spawn the
/// new helper while the old daemon still holds the lock would either exit
/// `ALREADY_RUNNING` or accept the old daemon's readiness as if it were the new
/// one's.
fn stop_local(state: &Path) -> Result<(), String> {
    let Some(descriptor) = read_descriptor(state) else {
        return Ok(());
    };
    let Some(pid) = descriptor.get("pid").and_then(Value::as_u64) else {
        return Err("the local daemon descriptor has no pid".to_owned());
    };
    if let Err(error) = platform::signal_daemon_stop(state, pid as u32) {
        return Err(format!("could not stop local daemon {pid}: {error}"));
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        // A signal asks; a process that still exists has not let the lock go.
        if !platform::process_alive(pid as u32) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(25));
    }
    log(state, &format!("daemon {pid} still answers after signalled"));
    Err(format!("local daemon {pid} is still running after it was asked to stop"))
}

/// The daemon never dies with the GUI, so nothing here keeps a handle to it. The
/// child is reaped on a thread so it cannot become a zombie while the GUI lives.
fn start_detached(state: &Path, helper: &Path) -> Result<(), String> {
    let log_directory = state.join("logs");
    std::fs::create_dir_all(&log_directory)
        .map_err(|error| format!("could not create {}: {error}", log_directory.display()))?;
    platform::restrict_dir(&log_directory)
        .map_err(|error| format!("could not protect {}: {error}", log_directory.display()))?;
    let mut log_options = OpenOptions::new();
    log_options.create(true).append(true);
    platform::private_mode(&mut log_options, 0o600);
    let log_file = log_options
        .open(log_directory.join("daemon.log"))
        .map_err(|error| format!("could not open the daemon log: {error}"))?;

    let mut command = Command::new(helper);
    command
        .arg("run")
        .arg("--state-dir")
        .arg(state)
        .stdin(Stdio::null())
        .stdout(Stdio::from(
            log_file
                .try_clone()
                .map_err(|error| format!("log pipe: {error}"))?,
        ))
        .stderr(Stdio::from(log_file));
    let mut child = platform::spawn_detached(&mut command)
        .map_err(|error| format!("could not start {}: {error}", helper.display()))?;
    let state = state.to_path_buf();
    thread::spawn(move || {
        let status = child.wait();
        log(&state, &format!("daemon process exited: {status:?}"));
    });
    Ok(())
}

/// Reads the descriptor and asks the endpoint whether it is really live. A
/// descriptor alone proves nothing: a stale one looks identical to a running one.
fn live_daemon(state: &Path) -> Option<Value> {
    let descriptor = read_descriptor(state)?;
    let endpoint = descriptor
        .get("endpoint")?
        .as_str()?
        .parse::<std::net::SocketAddr>()
        .ok()?;
    let token = std::fs::read_to_string(state.join("token"))
        .ok()?
        .trim()
        .to_owned();
    let mut stream =
        std::net::TcpStream::connect_timeout(&endpoint, Duration::from_millis(400)).ok()?;
    stream
        .set_read_timeout(Some(Duration::from_millis(800)))
        .ok()?;
    stream
        .set_write_timeout(Some(Duration::from_millis(800)))
        .ok()?;
    let request = format!(
        "GET {READINESS_PATH} HTTP/1.1\r\nhost: {endpoint}\r\nauthorization: Bearer {token}\r\nconnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).ok()?;
    stream.flush().ok()?;

    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    while buffer.len() < 8 * 1024 {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => buffer.extend_from_slice(&chunk[..read]),
            Err(_) => break,
        }
    }
    let response = String::from_utf8_lossy(&buffer).into_owned();
    if !response.starts_with("HTTP/1.1 200") {
        return None;
    }
    let body = response.split_once("\r\n\r\n")?.1;
    let readiness: Value = serde_json::from_str(body).ok()?;
    // The descriptor and the answer must name the same instance, or a port that
    // another process took over would be read as ours.
    if readiness.get("daemonInstanceId") != descriptor.get("daemonInstanceId") {
        return None;
    }
    Some(json!({
        "endpoint": descriptor.get("endpoint"),
        "daemonInstanceId": descriptor.get("daemonInstanceId"),
        "storeId": descriptor.get("storeId"),
        "daemonVersion": descriptor.get("daemonVersion"),
        "protocolVersion": descriptor.get("protocolVersion"),
        "pid": descriptor.get("pid"),
        "readiness": readiness,
    }))
}

/// Posts an empty body and reads one JSON answer back.
///
/// Bounded twice over: the request cannot sit on a socket longer than the read
/// timeout, and the answer is read up to a fixed size. A daemon that has stopped
/// answering is a failed call, not a hung UI thread.
pub(crate) fn post_for_json(endpoint: std::net::SocketAddr, token: &str, path: &str) -> Result<Value, String> {
    request_for_json(endpoint, token, "POST", path, Some(""))
}

pub(crate) fn request_for_json(
    endpoint: std::net::SocketAddr,
    token: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<Value, String> {
    let mut stream = std::net::TcpStream::connect_timeout(&endpoint, Duration::from_millis(800))
        .map_err(|error| format!("connect {endpoint}: {error}"))?;
    stream
        .set_read_timeout(Some(Duration::from_millis(2_000)))
        .map_err(|error| format!("read timeout: {error}"))?;
    stream
        .set_write_timeout(Some(Duration::from_millis(2_000)))
        .map_err(|error| format!("write timeout: {error}"))?;
    let payload = body.unwrap_or("");
    let mut request = format!(
        "{method} {path} HTTP/1.1\r\nhost: {endpoint}\r\nauthorization: Bearer {token}\r\nconnection: close\r\n"
    );
    if method != "GET" {
        request.push_str(&format!(
            "content-type: application/json\r\ncontent-length: {}\r\n",
            payload.len()
        ));
    }
    request.push_str("\r\n");
    request.push_str(payload);
    stream
        .write_all(request.as_bytes())
        .map_err(|error| format!("write: {error}"))?;
    stream.flush().map_err(|error| format!("flush: {error}"))?;

    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    while buffer.len() < 16 * 1024 {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => buffer.extend_from_slice(&chunk[..read]),
            Err(error) => return Err(format!("read: {error}")),
        }
    }
    let response = String::from_utf8_lossy(&buffer).into_owned();
    let status = response.lines().next().unwrap_or_default().to_owned();
    if !status.starts_with("HTTP/1.1 200") {
        let body = response.split_once("\r\n\r\n").map_or("", |parts| parts.1);
        return Err(daemon_failure(&status, body));
    }
    let body = response
        .split_once("\r\n\r\n")
        .map(|parts| parts.1)
        .ok_or_else(|| "a response without a body".to_owned())?;
    serde_json::from_str(body).map_err(|error| format!("a body that is not JSON: {error}"))
}

/// The text a failed admin call carries to the window.
///
/// The daemon answers a refusal with a JSON object whose `message` says what to
/// do; that sentence is the failure, not the status line and the raw body around
/// it. Anything else (a proxy page, a truncated answer) keeps the status and the
/// body, because then they are all there is to go on.
fn daemon_failure(status: &str, body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(body) {
        if let Some(message) = value.get("message").and_then(Value::as_str) {
            if !message.trim().is_empty() {
                return message.trim().to_owned();
            }
        }
    }
    format!("{status}: {body}")
}

fn read_descriptor(state: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(state.join("daemon.json")).ok()?;
    serde_json::from_str(&text).ok()
}

/// The state directory, 0700: it holds the token and the descriptor.
pub fn state_dir() -> Result<PathBuf, String> {
    let state = match STATE_DIR_OVERRIDE.get() {
        Some(path) => path.clone(),
        None => {
            let home = platform::home_dir().map(|path| path.to_string_lossy().into_owned());
            state_dir_from(
                home.as_deref(),
                std::env::var("NEXO_STATE_DIR").ok().as_deref(),
            )?
        }
    };
    std::fs::create_dir_all(&state)
        .map_err(|error| format!("could not create {}: {error}", state.display()))?;
    platform::restrict_dir(&state)
        .map_err(|error| format!("could not protect {}: {error}", state.display()))?;
    Ok(state)
}

/// Points this process at a host-owned state directory. Mobile hosts call this
/// with the directory NSH created for the app; later calls keep the first path.
pub fn set_state_dir(path: PathBuf) {
    let _ = STATE_DIR_OVERRIDE.set(path);
}

/// The state folder for a `HOME` and an optional `NEXO_STATE_DIR` override.
fn state_dir_from(home: Option<&str>, configured: Option<&str>) -> Result<PathBuf, String> {
    let configured = configured.unwrap_or_default();
    if !configured.trim().is_empty() {
        return Ok(PathBuf::from(configured));
    }
    let home = home.ok_or("HOME is not set, so there is no state directory")?;
    Ok(PathBuf::from(home).join(".nexo"))
}

/// An explicit `NEXO_HELPER_PATH` is honoured or reported: falling back to a
/// different binary would run a daemon the user did not ask for.
pub(crate) fn helper_path() -> Option<PathBuf> {
    find_helper(&helper_candidates()).ok()
}

struct HelperLookupError {
    code: &'static str,
    message: String,
}

/// Discovery accepts a regular file independently of its execute bits. Staging
/// owns execution permissions; filtering here would make that recovery path
/// unreachable and misreport a readable helper as missing.
fn find_helper(candidates: &[PathBuf]) -> Result<PathBuf, HelperLookupError> {
    let mut diagnostics = Vec::with_capacity(candidates.len());
    let mut unavailable = false;
    for path in candidates {
        let reason = match std::fs::metadata(path) {
            Ok(metadata) if metadata.is_file() => return Ok(path.clone()),
            Ok(_) => {
                unavailable = true;
                "not a regular file".to_owned()
            }
            Err(error) => {
                unavailable |= error.kind() != std::io::ErrorKind::NotFound;
                error.to_string()
            }
        };
        diagnostics.push(format!("{} ({reason})", path.display()));
    }
    Err(HelperLookupError {
        code: if unavailable {
            "HELPER_UNAVAILABLE"
        } else {
            "HELPER_NOT_FOUND"
        },
        message: format!("no helper binary; tried {}", diagnostics.join(", ")),
    })
}

/// Included in copied failures so a stale environment override can be
/// distinguished from an incomplete bundle on a different machine.
fn helper_lookup_context() -> String {
    let executable = std::env::current_exe()
        .map(|path| path.display().to_string())
        .unwrap_or_else(|error| format!("unavailable ({error})"));
    let configured = std::env::var("NEXO_HELPER_PATH").unwrap_or_default();
    let source = if configured.trim().is_empty() {
        "bundled helper relative to the running executable".to_owned()
    } else {
        format!("NEXO_HELPER_PATH override: {configured}")
    };
    format!("Running executable: {executable}\nHelper source: {source}")
}

/// Where a helper could sit, relative to this executable.
fn helper_candidates() -> Vec<PathBuf> {
    // The same candidates drive discovery and diagnostics. An invalid override
    // must report the path actually attempted, not unrelated bundle fallbacks.
    let configured = std::env::var("NEXO_HELPER_PATH").unwrap_or_default();
    if !configured.trim().is_empty() {
        return vec![PathBuf::from(configured)];
    }
    match std::env::current_exe() {
        Ok(executable) => helper_candidates_for(&executable),
        Err(_) => Vec::new(),
    }
}

/// The same list for a given executable: beside it, and at the places a packaged
/// `.app` puts its shipped files.
fn helper_candidates_for(executable: &Path) -> Vec<PathBuf> {
    let Some(directory) = executable.parent() else {
        return Vec::new();
    };
    let helper = helper_file_name();
    vec![
        directory.join(helper),
        // A macOS `.app`: Contents/MacOS/<host> beside Contents/Resources/.
        directory.join(format!("../Resources/{helper}")),
        // Also accept an asset supplied by a custom packager.
        directory.join(format!("../Resources/nsh/assets/{helper}")),
        directory.join(format!("../../{helper}")),
    ]
}

#[cfg(windows)]
fn helper_file_name() -> &'static str {
    "nexo-daemon.exe"
}

#[cfg(not(windows))]
fn helper_file_name() -> &'static str {
    "nexo-daemon"
}

/// Runs the helper where it is when it can execute; otherwise stages it into the
/// state directory. Do not chmod a signed bundle in place. This also recovers a
/// readable helper whose executable bits were lost during copying/extraction.
fn stage_helper(state: &Path, source: &Path) -> Result<PathBuf, String> {
    if is_executable(source) {
        return Ok(source.to_path_buf());
    }
    let directory = state.join("bin");
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("could not create {}: {error}", directory.display()))?;
    platform::restrict_dir(&directory)
        .map_err(|error| format!("could not protect {}: {error}", directory.display()))?;
    let helper = helper_file_name();
    let staged = directory.join(helper);
    let temp = directory.join(format!("{helper}.tmp.{}", std::process::id()));
    let result = (|| {
        std::fs::copy(source, &temp)
            .map_err(|error| format!("could not stage {}: {error}", source.display()))?;
        platform::make_executable(&temp)
            .map_err(|error| format!("could not protect {}: {error}", temp.display()))?;
        std::fs::rename(&temp, &staged)
            .map_err(|error| format!("could not publish {}: {error}", staged.display()))?;
        Ok(staged)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|metadata| metadata.is_file())
        .unwrap_or(false)
}

/// Holds off other GUIs while one is starting the daemon. The daemon itself holds
/// the real instance lock; this only avoids a burst of losing spawns.
///
/// The wait exceeds readiness so a competing starter can observe the winner.
fn acquire_spawn_lock(state: &Path) -> Option<std::fs::File> {
    let deadline = Instant::now() + Duration::from_millis(SPAWN_LOCK_TIMEOUT_MS);
    loop {
        if let Some(file) = lock_exclusive(&state.join("spawn.lock")) {
            return Some(file);
        }
        if Instant::now() > deadline {
            return None;
        }
        thread::sleep(Duration::from_millis(50));
    }
}

fn lock_exclusive(path: &Path) -> Option<std::fs::File> {
    let mut options = OpenOptions::new();
    options.create(true).truncate(false).read(true).write(true);
    platform::private_mode(&mut options, 0o600);
    let file = options.open(path).ok()?;
    platform::lock_file_exclusive(&file).ok()?.then_some(file)
}

const MAX_BOOTSTRAP_LOG_BYTES: u64 = 2 * 1024 * 1024;

/// Every bootstrap call leaves one line, so a hot reload or a reopened window
/// leaves evidence of which instance it found.
pub(crate) fn log(state: &Path, line: &str) {
    let path = state.join("bootstrap.log");
    if std::fs::metadata(&path).is_ok_and(|meta| meta.len() > MAX_BOOTSTRAP_LOG_BYTES) {
        let old = state.join("bootstrap.log.old");
        #[cfg(windows)]
        let _ = std::fs::remove_file(&old);
        let _ = std::fs::rename(&path, &old);
    }
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    platform::private_mode(&mut options, 0o600);
    if let Ok(mut file) = options.open(&path) {
        let _ = writeln!(file, "{} pid={} {line}", now_ms(), std::process::id());
    }
}

fn log_failure(state: &Path, code: &str, message: &str) -> Value {
    log(state, &format!("fail code={code} message={message}"));
    error_payload(code, message)
}

fn error_payload(code: &str, message: &str) -> Value {
    json!({ "ok": false, "code": code, "message": message })
}

/// One line per field, for the log; the readiness body is left out because it
/// repeats what the descriptor already says.
fn compact(payload: &Value) -> String {
    payload
        .as_object()
        .map(|object| {
            object
                .iter()
                .filter(|(key, _)| *key != "readiness")
                .map(|(key, value)| format!("{key}={value}"))
                .collect::<Vec<String>>()
                .join(" ")
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn a_refusal_carries_the_daemon_message_rather_than_the_status_line() {
        assert_eq!(
            daemon_failure(
                "HTTP/1.1 400 Bad Request",
                r#"{"ok":false,"code":"RELAY_FAILED","message":"set a relay server URL before enabling relay access"}"#
            ),
            "set a relay server URL before enabling relay access"
        );
        assert_eq!(
            daemon_failure("HTTP/1.1 502 Bad Gateway", "<html>bad gateway</html>"),
            "HTTP/1.1 502 Bad Gateway: <html>bad gateway</html>"
        );
        assert_eq!(
            daemon_failure("HTTP/1.1 400 Bad Request", r#"{"ok":false,"code":"BAD_REQUEST"}"#),
            "HTTP/1.1 400 Bad Request: {\"ok\":false,\"code\":\"BAD_REQUEST\"}"
        );
    }

    #[test]
    fn a_state_dir_override_beats_home() {
        assert_eq!(
            state_dir_from(Some("/home/dev"), Some("/tmp/nexo-t0-x")).unwrap(),
            PathBuf::from("/tmp/nexo-t0-x")
        );
        assert_eq!(
            state_dir_from(Some("/home/dev"), Some("   ")).unwrap(),
            PathBuf::from("/home/dev/.nexo")
        );
        assert_eq!(
            state_dir_from(None, None).err(),
            Some("HOME is not set, so there is no state directory".to_owned())
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_packaged_app_finds_its_helper_beside_its_resources() {
        let app = Path::new("/tmp/nexo-t0-pkg/Nexo.app/Contents/MacOS/Nexo");
        let candidates = helper_candidates_for(app)
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect::<Vec<String>>();

        assert_eq!(
            candidates,
            vec![
                "/tmp/nexo-t0-pkg/Nexo.app/Contents/MacOS/nexo-daemon",
                "/tmp/nexo-t0-pkg/Nexo.app/Contents/MacOS/../Resources/nexo-daemon",
                "/tmp/nexo-t0-pkg/Nexo.app/Contents/MacOS/../Resources/nsh/assets/nexo-daemon",
                "/tmp/nexo-t0-pkg/Nexo.app/Contents/MacOS/../../nexo-daemon",
            ],
            "a candidate is tried as written, so the log names the path it looked at"
        );
    }

    #[test]
    fn a_plain_binary_looks_next_to_itself() {
        let executable = if cfg!(windows) {
            Path::new(r"C:\bin\nexo-nsh.exe")
        } else {
            Path::new("/usr/local/bin/nexo-nsh")
        };
        let candidates = helper_candidates_for(executable);
        let first = candidates.first().unwrap();
        assert_eq!(
            first.file_name().unwrap().to_string_lossy(),
            if cfg!(windows) { "nexo-daemon.exe" } else { "nexo-daemon" }
        );
        assert_eq!(
            first.parent().unwrap(),
            if cfg!(windows) { Path::new(r"C:\bin") } else { Path::new("/usr/local/bin") }
        );
    }

    #[test]
    #[cfg(windows)]
    fn a_windows_package_finds_its_helper_next_to_the_runner() {
        let app = Path::new(r"C:\nexo-pkg\Nexo\Nexo.exe");
        let candidates = helper_candidates_for(app);
        assert_eq!(
            candidates.first().unwrap(),
            Path::new(r"C:\nexo-pkg\Nexo\nexo-daemon.exe"),
            "the daemon sits beside Nexo.exe, the first place the bootstrap looks"
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_nonexecutable_bundled_helper_is_found_and_staged_without_changing_the_bundle() {
        let scratch = scratch_dir("stage");
        let state = scratch.join("state");
        let bundle = scratch.join("Nexo.app/Contents/Resources");
        std::fs::create_dir_all(&state).unwrap();
        std::fs::create_dir_all(&bundle).unwrap();
        let executable = scratch.join("Nexo.app/Contents/MacOS/Nexo");
        std::fs::create_dir_all(executable.parent().unwrap()).unwrap();

        let shipped = bundle.join("nexo-daemon");
        std::fs::write(&shipped, b"#!/bin/sh\necho helper\n").unwrap();
        std::fs::set_permissions(&shipped, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!is_executable(&shipped), "a sealed asset is not executable");

        let found = find_helper(&helper_candidates_for(&executable))
            .unwrap_or_else(|error| panic!("{}", error.message));
        assert_eq!(
            found.canonicalize().unwrap(),
            shipped.canonicalize().unwrap()
        );
        let staged = stage_helper(&state, &found).unwrap();
        assert_eq!(staged, state.join("bin/nexo-daemon"));
        assert!(is_executable(&staged));
        assert_eq!(
            std::fs::metadata(&staged).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert!(
            std::fs::read_dir(state.join("bin"))
                .unwrap()
                .all(|entry| entry.unwrap().file_name().to_string_lossy() == "nexo-daemon"),
            "no partial staging file is left behind"
        );

        // A helper that can already run is used where it is.
        assert_eq!(stage_helper(&state, &staged).unwrap(), staged);
        assert_eq!(
            std::fs::metadata(&shipped).unwrap().permissions().mode() & 0o777,
            0o644,
            "the shipped resource is never modified"
        );
        std::fs::write(&shipped, b"#!/bin/sh\necho updated\n").unwrap();
        assert_eq!(stage_helper(&state, &found).unwrap(), staged);
        assert_eq!(
            std::fs::read(&staged).unwrap(),
            std::fs::read(&shipped).unwrap(),
            "a previously staged helper must not hide a newer shipped binary"
        );

        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn a_missing_helper_is_a_missing_helper() {
        let missing = std::env::temp_dir().join(format!("nexo-no-helper-{}", std::process::id()));
        assert!(!is_executable(&missing));
        assert!(!is_executable(&std::env::temp_dir()));
        let error = find_helper(std::slice::from_ref(&missing)).err().unwrap();
        assert_eq!(error.code, "HELPER_NOT_FOUND");
        assert!(error.message.contains(&missing.display().to_string()));
        assert!(error.message.contains("os error 2"));
    }

    #[test]
    fn a_directory_is_unavailable_not_a_missing_binary() {
        let scratch = scratch_dir("helper-directory");
        let error = find_helper(std::slice::from_ref(&scratch)).err().unwrap();
        assert_eq!(error.code, "HELPER_UNAVAILABLE");
        assert!(error.message.contains("not a regular file"));
        std::fs::remove_dir_all(scratch).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn failed_staging_does_not_leave_a_partial_binary() {
        let scratch = scratch_dir("stage-failure");
        let source = scratch.join("helper");
        std::fs::write(&source, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&source, std::fs::Permissions::from_mode(0o644)).unwrap();
        let state = scratch.join("state");
        // Publishing over a directory fails after the copy and chmod.
        let destination = state.join("bin/nexo-daemon");
        std::fs::create_dir_all(&destination).unwrap();
        assert!(stage_helper(&state, &source).is_err());
        assert_eq!(std::fs::read_dir(state.join("bin")).unwrap().count(), 1);
        assert!(destination.is_dir());
        std::fs::remove_dir_all(scratch).unwrap();
    }

    #[test]
    fn one_daemon_per_state_dir_even_across_processes() {
        let scratch = scratch_dir("lock");
        let lock = scratch.join("spawn.lock");

        let held = lock_exclusive(&lock).expect("the first lock");
        assert!(
            lock_exclusive(&lock).is_none(),
            "a second starter waits rather than spawning"
        );
        drop(held);

        // The lock is free again once its holder is gone. The wait is not the
        // point, but it is real: a thread that is forking a subprocess at this
        // instant has a copy of the descriptor until it execs, which is when the
        // close-on-exec flag takes effect.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            if lock_exclusive(&lock).is_some() {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "the lock stayed held after its holder was dropped"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }

        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn bootstrap_log_rotates_past_size_limit() {
        let scratch = scratch_dir("log-rotate");
        let log_path = scratch.join("bootstrap.log");
        let old_path = scratch.join("bootstrap.log.old");
        let oversized = vec![b'x'; MAX_BOOTSTRAP_LOG_BYTES as usize + 1];
        std::fs::write(&log_path, &oversized).unwrap();

        log(&scratch, "rotated");

        assert!(old_path.is_file());
        assert_eq!(std::fs::metadata(&old_path).unwrap().len(), oversized.len() as u64);
        let current = std::fs::read_to_string(&log_path).unwrap();
        assert!(current.contains("rotated"));
        assert!(current.len() < 1024);

        let _ = std::fs::remove_dir_all(&scratch);
    }

    /// A scratch folder that no other test, or a leftover from an earlier run,
    /// can be holding anything in.
    fn scratch_dir(name: &str) -> PathBuf {
        let unique = format!(
            "nexo-{}-test-{}-{}",
            name,
            std::process::id(),
            crate::now_ms() as u64
        );
        let path = std::env::temp_dir().join(unique);
        std::fs::create_dir_all(&path).unwrap();
        path
    }
}
