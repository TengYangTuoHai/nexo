//! T0 lifecycle spike — **not** the real daemon.
//!
//! The daemon plan stands or falls on one assumption: a helper binary shipped with
//! the app can start detached and outlive the GUI that launched it. This spike
//! exercises only that boundary — an OS file lock, a bound-then-published
//! endpoint, an atomic descriptor, an HTTP readiness probe behind a token, and a
//! clean SIGTERM shutdown. No Pi, no SQLite, no protocol methods, no subscriptions.
//!
//! Commands:
//!
//! ```text
//! nexo-daemon run   --state-dir DIR    start (default action); exits 2 if one runs already
//! nexo-daemon stop  --state-dir DIR    SIGTERM the running instance
//! nexo-daemon probe --state-dir DIR    print the live instance as JSON
//! ```

use serde_json::{Value, json};
use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const PROTOCOL_VERSION: u32 = 1;
const READINESS_PATH: &str = "/.well-known/nexo/environment";
const MAX_REQUEST_BYTES: usize = 8 * 1024;

static TERMINATING: AtomicBool = AtomicBool::new(false);

extern "C" fn on_signal(_: i32) {
    TERMINATING.store(true, Ordering::SeqCst);
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let action = args.first().map(String::as_str).unwrap_or("run");
    let state_dir = match flag(&args, "--state-dir") {
        Some(value) => PathBuf::from(value),
        None => {
            println!(r#"{{"ok":false,"code":"BAD_ARGS","message":"--state-dir is required"}}"#);
            std::process::exit(64);
        }
    };

    let outcome = match action {
        "run" => run(&state_dir),
        "stop" => stop(&state_dir),
        "probe" => probe_once(&state_dir),
        other => Err(("BAD_ARGS".into(), format!("unknown action '{other}'"), 64)),
    };
    match outcome {
        Ok(payload) => {
            println!("{}", serde_json::to_string(&payload).unwrap_or_default());
            std::process::exit(0);
        }
        Err((code, message, exit_code)) => {
            println!(
                "{}",
                serde_json::to_string(&json!({ "ok": false, "code": code, "message": message }))
                    .unwrap_or_default()
            );
            std::process::exit(exit_code);
        }
    }
}

fn flag<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter()
        .position(|arg| arg == name)
        .and_then(|index| args.get(index + 1))
        .map(String::as_str)
}

/* ------------------------------------------------------------------ run ---- */

fn run(state_dir: &Path) -> Result<Value, (String, String, i32)> {
    prepare_state_dir(state_dir)?;

    // The lock is the single-instance guarantee; a descriptor file on its own
    // proves nothing, because a stale one looks identical to a live one.
    let lock = match acquire_lock(state_dir) {
        Some(file) => file,
        None => return Err(("ALREADY_RUNNING".into(), "another daemon holds the lock".into(), 2)),
    };

    let token = ensure_token(state_dir)?;
    let store_id = ensure_store_id(state_dir)?;
    let instance_id = hex_random(12);
    let pid = std::process::id();

    // Bind only after the lock is held, so a published endpoint is always ours.
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|error| (io_code(&error), format!("could not bind loopback: {error}"), 1))?;
    let endpoint = listener
        .local_addr()
        .map_err(|error| (io_code(&error), format!("no local address: {error}"), 1))?
        .to_string();

    let started_at = now_ms();
    let readiness = json!({
        "ok": true,
        "kind": "nexo-environment",
        "environmentId": "local",
        "platform": env::consts::OS,
        "arch": env::consts::ARCH,
        "daemonVersion": env!("CARGO_PKG_VERSION"),
        "protocolVersion": PROTOCOL_VERSION,
        "daemonInstanceId": instance_id,
        "storeId": store_id,
        "pid": pid,
        "startedAtMs": started_at,
    });
    write_descriptor(state_dir, &readiness, &endpoint)?;
    install_signal_handlers();

    log(&format!(
        "started pid={pid} instance={instance_id} endpoint={endpoint} ppid={}",
        parent_pid()
    ));

    serve(listener, &token, &readiness);

    // Only clear a descriptor that is still ours; a successor may already own one.
    if let Some(current) = read_descriptor(state_dir) {
        if current.get("daemonInstanceId").and_then(Value::as_str) == Some(instance_id.as_str()) {
            let _ = fs::remove_file(state_dir.join("daemon.json"));
        }
    }
    drop(lock);
    log(&format!("stopped pid={pid} instance={instance_id}"));
    Ok(json!({ "ok": true, "stopped": true, "daemonInstanceId": instance_id }))
}

fn serve(listener: TcpListener, token: &str, readiness: &Value) {
    let _ = listener.set_nonblocking(true);
    let body = readiness.to_string();
    while !TERMINATING.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, _peer)) => respond(stream, token, &body),
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(50));
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => log(&format!("accept failed: {error}")),
        }
    }
}

/// Answers one HTTP request. The token is required: a loopback port that any
/// local process can reach must not describe the environment to strangers.
fn respond(mut stream: TcpStream, token: &str, body: &str) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));

    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    while buffer.len() < MAX_REQUEST_BYTES {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            Err(_) => break,
        }
    }

    let request = String::from_utf8_lossy(&buffer).into_owned();
    let path = request
        .split_whitespace()
        .nth(1)
        .unwrap_or_default()
        .to_owned();
    let authorized = request.lines().any(|line| {
        let (name, value) = match line.split_once(':') {
            Some(parts) => parts,
            None => return false,
        };
        name.trim().eq_ignore_ascii_case("authorization")
            && value.trim().eq_ignore_ascii_case(&format!("Bearer {token}"))
    });

    let (status, payload) = if path != READINESS_PATH {
        ("404 Not Found", r#"{"ok":false,"code":"NOT_FOUND"}"#.to_owned())
    } else if !authorized {
        ("401 Unauthorized", r#"{"ok":false,"code":"UNAUTHORIZED"}"#.to_owned())
    } else {
        ("200 OK", body.to_owned())
    };
    let reply = format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{payload}",
        payload.len()
    );
    let _ = stream.write_all(reply.as_bytes());
    let _ = stream.flush();
}

/* ------------------------------------------------------- stop and probe ---- */

fn stop(state_dir: &Path) -> Result<Value, (String, String, i32)> {
    let descriptor = read_descriptor(state_dir)
        .ok_or_else(|| ("NO_DESCRIPTOR".into(), "no daemon descriptor to stop".into(), 3))?;
    let pid = descriptor
        .get("pid")
        .and_then(Value::as_u64)
        .ok_or_else(|| ("BAD_DESCRIPTOR".into(), "descriptor has no pid".into(), 3))? as i32;
    let sent = unsafe { libc::kill(pid, libc::SIGTERM) } == 0;
    if !sent {
        return Err((
            "NOT_RUNNING".into(),
            format!("no process {pid} to signal"),
            3,
        ));
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if probe_readiness(state_dir).is_none() {
            return Ok(json!({ "ok": true, "stopped": true, "pid": pid }));
        }
        thread::sleep(Duration::from_millis(50));
    }
    Err((
        "STOP_TIMEOUT".into(),
        format!("daemon {pid} still answers readiness after 5 s"),
        1,
    ))
}

fn probe_once(state_dir: &Path) -> Result<Value, (String, String, i32)> {
    match probe_readiness(state_dir) {
        Some(live) => Ok(json!({ "ok": true, "live": true, "readiness": live })),
        None if read_descriptor(state_dir).is_some() => Err((
            "STALE_DESCRIPTOR".into(),
            "a descriptor exists but its endpoint does not answer".into(),
            3,
        )),
        None => Err(("NOT_RUNNING".into(), "no daemon is running".into(), 3)),
    }
}

fn probe_readiness(state_dir: &Path) -> Option<Value> {
    let descriptor = read_descriptor(state_dir)?;
    let endpoint = descriptor.get("endpoint")?.as_str()?.parse::<SocketAddr>().ok()?;
    let token = fs::read_to_string(state_dir.join("token")).ok()?.trim().to_owned();

    let mut stream = TcpStream::connect_timeout(&endpoint, Duration::from_millis(400)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let request = format!(
        "GET {READINESS_PATH} HTTP/1.1\r\nhost: {endpoint}\r\nauthorization: Bearer {token}\r\nconnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).ok()?;

    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    while buffer.len() < MAX_REQUEST_BYTES {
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
    serde_json::from_str(body).ok()
}

/* ------------------------------------------------------------- plumbing ---- */

fn prepare_state_dir(state_dir: &Path) -> Result<(), (String, String, i32)> {
    fs::create_dir_all(state_dir)
        .map_err(|error| (io_code(&error), format!("could not create {}: {error}", state_dir.display()), 1))?;
    fs::set_permissions(state_dir, fs::Permissions::from_mode(0o700))
        .map_err(|error| (io_code(&error), format!("could not chmod {}: {error}", state_dir.display()), 1))?;
    Ok(())
}

fn acquire_lock(state_dir: &Path) -> Option<File> {
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .mode(0o600)
        .open(state_dir.join("daemon.lock"))
        .ok()?;
    let held = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    (held == 0).then_some(file)
}

fn ensure_token(state_dir: &Path) -> Result<String, (String, String, i32)> {
    let path = state_dir.join("token");
    if let Ok(existing) = fs::read_to_string(&path) {
        let existing = existing.trim().to_owned();
        if !existing.is_empty() {
            return Ok(existing);
        }
    }
    let token = hex_random(24);
    write_private(state_dir, "token", &token)?;
    Ok(token)
}

fn ensure_store_id(state_dir: &Path) -> Result<String, (String, String, i32)> {
    let path = state_dir.join("store-id");
    if let Ok(existing) = fs::read_to_string(&path) {
        let existing = existing.trim().to_owned();
        if !existing.is_empty() {
            return Ok(existing);
        }
    }
    let store_id = format!("store-{}", hex_random(8));
    write_private(state_dir, "store-id", &store_id)?;
    Ok(store_id)
}

/// Writes a private file atomically: a reader must never see a half-written token
/// or descriptor.
fn write_private(state_dir: &Path, name: &str, value: &str) -> Result<(), (String, String, i32)> {
    let temp = state_dir.join(format!("{name}.tmp.{}", std::process::id()));
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(&temp)
        .map_err(|error| (io_code(&error), format!("could not write {name}: {error}"), 1))?;
    file.write_all(value.as_bytes())
        .map_err(|error| (io_code(&error), format!("could not write {name}: {error}"), 1))?;
    file.flush()
        .map_err(|error| (io_code(&error), format!("could not flush {name}: {error}"), 1))?;
    fs::rename(&temp, state_dir.join(name))
        .map_err(|error| (io_code(&error), format!("could not publish {name}: {error}"), 1))?;
    Ok(())
}

/// Publishes where the live daemon is. Written only after the lock is held and
/// the port is bound, so a readable descriptor always names a running instance.
fn write_descriptor(state_dir: &Path, readiness: &Value, endpoint: &str) -> Result<(), (String, String, i32)> {
    let mut payload = readiness.clone();
    payload["endpoint"] = json!(endpoint);
    payload["stateDir"] = json!(state_dir.to_string_lossy());
    payload["descriptorVersion"] = json!(1);
    write_private(state_dir, "daemon.json", &payload.to_string())
}

fn read_descriptor(state_dir: &Path) -> Option<Value> {
    let text = fs::read_to_string(state_dir.join("daemon.json")).ok()?;
    serde_json::from_str(&text).ok()
}

fn install_signal_handlers() {
    unsafe {
        libc::signal(libc::SIGTERM, on_signal as *const () as libc::sighandler_t);
        libc::signal(libc::SIGINT, on_signal as *const () as libc::sighandler_t);
    }
}

fn log(message: &str) {
    println!("[nexo-daemon pid={}] {message}", std::process::id());
}

fn parent_pid() -> i32 {
    unsafe { libc::getppid() }
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0)
}

fn hex_random(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    match File::open("/dev/urandom") {
        Ok(mut file) => {
            if file.read_exact(&mut buffer).is_err() {
                fallback_seed(&mut buffer);
            }
        }
        Err(_) => fallback_seed(&mut buffer),
    }
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn fallback_seed(buffer: &mut [u8]) {
    let seed = now_ms() ^ (std::process::id() as u128) << 32;
    for (index, byte) in buffer.iter_mut().enumerate() {
        *byte = ((seed >> ((index % 15) * 4)) as u8) ^ (index as u8);
    }
}

fn io_code(error: &std::io::Error) -> String {
    match error.raw_os_error() {
        Some(code) => format!("errno-{code}"),
        None => "io-error".to_owned(),
    }
}
