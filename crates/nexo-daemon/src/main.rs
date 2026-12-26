//! The daemon process: a CLI over [`nexo_daemon::serve`].
//!
//! ```text
//! nexo-daemon run     [--state-dir DIR] [--pi-binary PATH] [--port PORT] [--lan]
//! nexo-daemon stop    [--state-dir DIR]
//! nexo-daemon probe   [--state-dir DIR]
//! nexo-daemon compact [--state-dir DIR]
//! nexo-daemon lan     status|enable|disable [--json] [--state-dir DIR]
//! nexo-daemon relay   status|enable [--url URL] [--key KEY]|disable|rotate|import-alma [--json] [--state-dir DIR]
//! nexo-daemon pair    [--json] [--state-dir DIR]
//! ```
//!
//! `--state-dir` defaults to `NEXO_STATE_DIR`, then `~/.nexo`.

use nexo_daemon::config::{PORT_ENV, resolve_port};
use nexo_daemon::control;
use nexo_daemon::httpd;
use nexo_daemon::pairing;
use nexo_daemon::serve::{self, Config};
use serde_json::{Value, json};
use std::env;
use std::path::{Path, PathBuf};
use std::process;
#[cfg(unix)]
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
static TERMINATING: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
extern "C" fn on_signal(_: i32) {
    TERMINATING.store(true, Ordering::SeqCst);
}

#[cfg(unix)]
fn termination_requested() -> bool {
    TERMINATING.load(Ordering::SeqCst)
}

#[cfg(not(unix))]
fn termination_requested() -> bool {
    false
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let action = args.first().map(String::as_str).unwrap_or("run");
    let state_dir = match flag(&args, "--state-dir") {
        Some(value) => PathBuf::from(value),
        None => default_state_dir(),
    };

    match action {
        "run" => {
            let port = flag(&args, "--port");
            if args.iter().any(|arg| arg == "--port") && port.is_none() {
                fail("BAD_ARGS", "--port needs a port number", 64);
            }
            run(&state_dir, flag(&args, "--pi-binary"), args.iter().any(|arg| arg == "--lan"), port)
        }
        "stop" => match serve::stop_instance(&state_dir, flag(&args, "--if-instance")) {
            Ok(()) => out(json!({ "ok": true, "stopped": true })),
            Err(message) => fail("STOP", &message, 3),
        },
        "probe" => match serve::probe(&state_dir) {
            Some(live) => out(json!({ "ok": true, "live": true, "readiness": live })),
            None if nexo_daemon::instance::read_descriptor(&state_dir).is_some() => fail_probe(
                "STALE_DESCRIPTOR",
                "a descriptor exists but its endpoint does not answer",
            ),
            None => fail_probe("NOT_RUNNING", "no daemon is running"),
        },
        "compact" => match serve::compact_store(&state_dir) {
            Ok(deleted) => out(json!({ "ok": true, "deletedDraftEvents": deleted })),
            Err(error) => fail("COMPACT", &error.to_string(), 1),
        },
        "lan" => run_lan(&args, &state_dir),
        "relay" => run_relay(&args, &state_dir),
        "pair" => run_pair(&args, &state_dir),
        other => fail("BAD_ARGS", &format!("unknown action '{other}'"), 64),
    }
}

fn run(
    state_dir: &Path,
    pi_binary: Option<&str>,
    lan: bool,
    port_flag: Option<&str>,
) -> ! {
    let env_port = env::var(PORT_ENV).ok();
    let port = match resolve_port(port_flag, env_port.as_deref(), state_dir) {
        Ok(port) => port,
        Err(message) => fail("BAD_PORT", &message, 64),
    };
    let mut config = Config::new(state_dir);
    config.pi_binary = pi_binary.map(str::to_owned);
    config.lan = lan;
    config.port = port;

    let daemon = match serve::start(config) {
        Ok(daemon) => daemon,
        Err(serve::StartError::AlreadyRunning) => fail(
            "ALREADY_RUNNING",
            "another daemon holds the lock on this state directory",
            2,
        ),
        Err(error) => fail("START", &error.to_string(), 1),
    };

    #[cfg(unix)]
    install_signal_handlers();
    serve::log(&format!(
        "started pid={} instance={} endpoint={} ppid={}",
        process::id(),
        daemon.instance_id,
        daemon.endpoint,
        nexo_core::platform::parent_pid()
    ));

    // A signal handler cannot unwind or clean up, so it only raises the flag and
    // this loop does the shutdown: Pi processes stopped, descriptor removed, lock
    // released. The daemon can also decide to stop by itself — the lock guard does
    // that when the state directory stops naming this instance, and on Windows the
    // stop-event listener does it when `nexo-daemon stop` asks.
    while !termination_requested() && !daemon.is_stopping() {
        thread::sleep(Duration::from_millis(50));
    }
    serve::log(if daemon.is_stopping() { "shutting down" } else { "signalled; shutting down" });
    daemon.shutdown();
    serve::log("stopped");
    out(json!({ "ok": true, "stopped": true }))
}

/// The state directory the app would use, so a daemon-only host can name its
/// commands without repeating `--state-dir`.
fn default_state_dir() -> PathBuf {
    match nexo_core::bootstrap::state_dir() {
        Ok(path) => path,
        Err(message) => fail("BAD_ARGS", &message, 64),
    }
}

fn run_lan(args: &[String], state_dir: &Path) -> ! {
    let as_json = args.iter().any(|arg| arg == "--json");
    let status = match args.get(1).map(String::as_str) {
        Some("status") => admin(state_dir, "GET", httpd::LAN_STATUS_PATH, None),
        Some("enable") => admin(
            state_dir,
            "POST",
            httpd::LAN_ENABLE_PATH,
            Some(json!({ "enabled": true })),
        ),
        Some("disable") => admin(
            state_dir,
            "POST",
            httpd::LAN_ENABLE_PATH,
            Some(json!({ "enabled": false })),
        ),
        _ => fail("BAD_ARGS", "lan needs one of: status, enable, disable", 64),
    };
    if as_json {
        out(status);
    } else {
        println!("{}", lan_status_text(&status));
        process::exit(0)
    }
}

fn run_relay(args: &[String], state_dir: &Path) -> ! {
    let as_json = args.iter().any(|arg| arg == "--json");
    let status = match args.get(1).map(String::as_str) {
        Some("status") => admin(state_dir, "GET", httpd::RELAY_STATUS_PATH, None),
        Some("enable") => {
            let mut request = json!({ "enabled": true });
            if let Some(url) = flag(args, "--url") {
                request["serverUrl"] = Value::String(url.to_owned());
            }
            if let Some(key) = flag(args, "--key") {
                request["registrationKey"] = Value::String(key.to_owned());
            }
            admin(state_dir, "POST", httpd::RELAY_CONFIGURE_PATH, Some(request))
        }
        Some("disable") => admin(
            state_dir,
            "POST",
            httpd::RELAY_CONFIGURE_PATH,
            Some(json!({ "enabled": false })),
        ),
        Some("rotate") => admin(
            state_dir,
            "POST",
            httpd::RELAY_CONFIGURE_PATH,
            Some(json!({ "rotateCode": true })),
        ),
        Some("import-alma") => match nexo_core::alma_relay::relay_request_from_alma() {
            Ok(request) => admin(
                state_dir,
                "POST",
                httpd::RELAY_CONFIGURE_PATH,
                Some(request),
            ),
            Err(message) => fail("ALMA_RELAY_UNAVAILABLE", &message, 1),
        },
        _ => fail(
            "BAD_ARGS",
            "relay needs one of: status, enable [--url URL] [--key KEY], disable, rotate, import-alma",
            64,
        ),
    };
    if as_json {
        out(status);
    } else {
        println!("{}", relay_status_text(&status));
        process::exit(0)
    }
}

fn run_pair(args: &[String], state_dir: &Path) -> ! {
    let as_json = args.iter().any(|arg| arg == "--json");
    let relay = admin(state_dir, "GET", httpd::RELAY_STATUS_PATH, None);
    if relay.get("enabled").and_then(Value::as_bool) == Some(true)
        && let Some(link) = relay.get("pairingUrl").and_then(Value::as_str).map(str::to_owned)
    {
        if as_json {
            let mut body = relay;
            body["pairingUrl"] = Value::String(link);
            out(body);
        } else {
            println!("{}", relay_pair_text(&relay, &link));
            process::exit(0)
        }
    }
    let status = admin(state_dir, "POST", httpd::LAN_PAIR_CODE_PATH, None);
    let link = pairing::link(&status);
    if as_json {
        let mut body = status;
        body["pairingUrl"] = match link.as_deref() {
            Some(link) => Value::String(link.to_owned()),
            None => Value::Null,
        };
        out(body);
    } else {
        println!("{}", pair_text(&status, link.as_deref()));
        process::exit(0)
    }
}

fn relay_status_text(status: &Value) -> String {
    let enabled = status.get("enabled").and_then(Value::as_bool).unwrap_or(false);
    let server = status.get("serverUrl").and_then(Value::as_str).unwrap_or("");
    let state = status.get("state").and_then(Value::as_str).unwrap_or("stopped");
    let mut lines = Vec::new();
    if !enabled {
        lines.push("Relay access: off".to_owned());
    } else {
        lines.push(format!("Relay access: on ({state})"));
        lines.push(format!("Relay server: {server}"));
        if let Some(code) = status.get("connectCode").and_then(Value::as_str).filter(|c| !c.is_empty()) {
            lines.push(format!("Connect code: {code}"));
        }
        if let Some(link) = status.get("pairingUrl").and_then(Value::as_str) {
            lines.push(format!("Pairing link: {link}"));
        }
    }
    if let Some(error) = status.get("lastError").and_then(Value::as_str).filter(|e| !e.is_empty()) {
        lines.push(format!("Error: {error}"));
    }
    lines.join("\n")
}

fn relay_pair_text(status: &Value, link: &str) -> String {
    let name = status
        .get("name")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or("this computer");
    let server = status.get("serverUrl").and_then(Value::as_str).unwrap_or("");
    let code = status.get("connectCode").and_then(Value::as_str).unwrap_or("");
    let mut lines = vec![
        format!("Pairing with {name} through the relay."),
        format!("Relay server: {server}"),
        format!("Connect code: {code}"),
        String::new(),
        format!("Pairing link: {link}"),
        String::new(),
        "On the phone: scan this code, or add a machine → Pair host → Relay.".to_owned(),
    ];
    if let Some(qr) = pairing::terminal_qr(link) {
        lines.push(String::new());
        lines.push(qr);
    }
    lines.join("\n")
}

/// Sends one admin request and turns every failure into this CLI's JSON error
/// shape, so a script sees a stable `code` instead of a panic or empty stdout.
fn admin(state_dir: &Path, method: &str, path: &str, body: Option<Value>) -> Value {
    let reply = match control::request(state_dir, method, path, body.as_ref()) {
        Ok(reply) => reply,
        Err(control::Error::NoDescriptor) => fail(
            "NOT_RUNNING",
            &format!("no daemon is running in {}", state_dir.display()),
            3,
        ),
        Err(control::Error::Unreachable) => fail(
            "STALE_DESCRIPTOR",
            "a descriptor exists but its endpoint does not answer",
            3,
        ),
        Err(control::Error::Invalid(message)) => fail("ADMIN", &message, 3),
    };
    if !(200..300).contains(&reply.status)
        || reply.body.get("ok").and_then(Value::as_bool) == Some(false)
    {
        fail_reply(reply)
    } else {
        reply.body
    }
}

fn fail_reply(reply: control::Reply) -> ! {
    let code = reply
        .body
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or("ADMIN_FAILED");
    let base = reply
        .body
        .get("message")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| format!("the daemon answered HTTP {}", reply.status));
    let message = if code == "LAN_DISABLED" {
        format!("{base}; run `nexo-daemon lan enable` first")
    } else {
        base
    };
    fail(code, &message, 1)
}

fn lan_status_text(status: &Value) -> String {
    let enabled = status.get("enabled").and_then(Value::as_bool).unwrap_or(false);
    let listening = status
        .get("listening")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let port = status.get("port").and_then(Value::as_u64).unwrap_or(0);
    let addresses = string_list(status, "addresses");
    let mut lines = Vec::new();
    if !enabled {
        lines.push("LAN access: off".to_owned());
    } else if listening {
        lines.push("LAN access: on".to_owned());
        if addresses.is_empty() {
            lines.push(format!("Addresses: none found (port {port})"));
        } else {
            lines.push(format!("Addresses: {}", addresses.join(", ")));
        }
    } else {
        lines.push("LAN access: on, but not listening".to_owned());
        if port > 0 {
            lines.push(format!("Port: {port}"));
        }
    }
    if let Some(error) = status
        .get("error")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    {
        lines.push(format!("Error: {error}"));
    }
    if enabled {
        if let Some(code) = status
            .get("activePairingCode")
            .and_then(|value| value.get("code"))
            .and_then(Value::as_str)
        {
            let expiry = match pairing_remaining(status) {
                Some(remaining) => format!("expires in {remaining}"),
                None => "expired".to_owned(),
            };
            lines.push(format!("Pairing code: {code} ({expiry})"));
        }
        let clients = client_names(status);
        if clients.is_empty() {
            lines.push("Paired devices: none".to_owned());
        } else {
            lines.push(format!("Paired devices: {}", clients.join(", ")));
        }
    }
    lines.join("\n")
}

fn pair_text(status: &Value, link: Option<&str>) -> String {
    let name = status
        .get("name")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or("this computer");
    let addresses = string_list(status, "addresses");
    let port = status.get("port").and_then(Value::as_u64).unwrap_or(0);
    let address = if addresses.is_empty() {
        format!("none found (port {port})")
    } else {
        addresses.join(", ")
    };
    let code = status
        .get("activePairingCode")
        .and_then(|value| value.get("code"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let expiry = match pairing_remaining(status) {
        Some(remaining) => format!("in {remaining}"),
        None => "expired".to_owned(),
    };
    let mut lines = vec![
        format!("Pairing with {name}."),
        format!("Addresses: {address}"),
        format!("Pairing code: {code}"),
        format!("Expires: {expiry}"),
    ];
    match link {
        Some(link) => {
            lines.push(String::new());
            lines.push(format!("Pairing link: {link}"));
            lines.push(String::new());
            lines.push("On the phone: scan this code, or add a machine → Pair host.".to_owned());
            if let Some(qr) = pairing::terminal_qr(link) {
                lines.push(String::new());
                lines.push(qr);
            }
        }
        None => {
            lines.push(String::new());
            lines.push(
                "On the phone: Add machine → Pair host; enter an address above, its port, and the code."
                    .to_owned(),
            );
        }
    }
    lines.join("\n")
}

fn string_list(status: &Value, key: &str) -> Vec<String> {
    status
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn client_names(status: &Value) -> Vec<String> {
    status
        .get("clients")
        .and_then(Value::as_array)
        .map(|clients| {
            clients
                .iter()
                .filter_map(|client| {
                    client
                        .get("name")
                        .and_then(Value::as_str)
                        .or_else(|| client.get("id").and_then(Value::as_str))
                        .map(str::to_owned)
                })
                .collect()
        })
        .unwrap_or_default()
}

/// How long the active code has left, rounded up to the second.
fn pairing_remaining(status: &Value) -> Option<String> {
    let expires = status
        .get("activePairingCode")?
        .get("expiresAtMs")?
        .as_i64()?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
    let now = i64::try_from(now.as_millis()).ok()?;
    let remaining = expires - now;
    if remaining <= 0 {
        return None;
    }
    let seconds = (remaining + 999) / 1000;
    Some(format!("{}:{:02}", seconds / 60, seconds % 60))
}

fn flag<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter()
        .position(|arg| arg == name)
        .and_then(|index| args.get(index + 1))
        .map(String::as_str)
}

#[cfg(unix)]
fn install_signal_handlers() {
    unsafe {
        libc::signal(libc::SIGTERM, on_signal as *const () as libc::sighandler_t);
        libc::signal(libc::SIGINT, on_signal as *const () as libc::sighandler_t);
    }
}

fn out(payload: serde_json::Value) -> ! {
    println!("{}", serde_json::to_string(&payload).unwrap_or_default());
    process::exit(0)
}

fn fail(code: &str, message: &str, exit_code: i32) -> ! {
    println!(
        "{}",
        serde_json::to_string(&json!({ "ok": false, "code": code, "message": message }))
            .unwrap_or_default()
    );
    process::exit(exit_code)
}

/// A probe that finds nothing still names the binary that answered it. The remote
/// ensure script learns which daemon it is about to start this way, and stops a
/// different one that is already running before the two can disagree about the
/// protocol they speak.
fn fail_probe(code: &str, message: &str) -> ! {
    println!(
        "{}",
        serde_json::to_string(&json!({
            "ok": false,
            "code": code,
            "message": message,
            "daemonVersion": env!("CARGO_PKG_VERSION"),
        }))
        .unwrap_or_default()
    );
    process::exit(3)
}
