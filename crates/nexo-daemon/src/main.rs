//! The daemon process: a CLI over [`nexo_daemon::serve`].
//!
//! ```text
//! nexo-daemon run   --state-dir DIR [--pi-binary PATH] [--port PORT]   start; exits 2 if one runs already
//! nexo-daemon stop  --state-dir DIR                                   SIGTERM the running instance
//! nexo-daemon probe --state-dir DIR                                   print the live instance as JSON
//! nexo-daemon compact --state-dir DIR                                 compact an offline store
//! ```

use nexo_daemon::config::{PORT_ENV, resolve_port};
use nexo_daemon::serve::{self, Config};
use serde_json::json;
use std::env;
use std::path::{Path, PathBuf};
use std::process;
#[cfg(unix)]
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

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
        None => fail("BAD_ARGS", "--state-dir is required", 64),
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
