//! The local daemon reaches the version this app carries.
//!
//! A window whose daemon is a process of another version — left behind by an earlier
//! install, or started before the bundle was replaced — is not talking to a protocol it
//! knows. It stops that process and starts the daemon that ships beside it.
//!
//! `NEXO_STALE_DAEMON=/path/to/an/older/nexo-daemon NEXO_HELPER_PATH=/path/to/this/build/nexo-daemon`
//! `NEXO_DAEMON_RELEASE_VERSION=<this build's daemon version> NEXO_STATE_DIR=<a state dir of its own>`
//! `cargo test -p nexo-core --test local_daemon` runs both daemons against that state
//! directory, so no session of the person's own is touched. Without those variables the
//! test is a no-op.

use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use nexo_core::bootstrap::Bootstrap;

struct StaleDaemon(Child);

impl Drop for StaleDaemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn a_local_daemon_of_an_older_version_gives_way_to_this_build() {
    let (Ok(stale), Ok(_helper), Ok(version), Ok(state)) = (
        std::env::var("NEXO_STALE_DAEMON"),
        std::env::var("NEXO_HELPER_PATH"),
        std::env::var("NEXO_DAEMON_RELEASE_VERSION"),
        std::env::var("NEXO_STATE_DIR"),
    ) else {
        return;
    };
    let child = Command::new(&stale)
        .arg("run")
        .arg("--state-dir")
        .arg(&state)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("the stale daemon should start");
    let _stale = StaleDaemon(child);

    // The older build has to be answering before the replacement has anything to do.
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline {
        let probe = Bootstrap::new().probe();
        if probe.get("live").and_then(serde_json::Value::as_bool) == Some(true) {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let before = Bootstrap::new().probe();
    let found = before["daemon"]["daemonVersion"].as_str().unwrap_or_default().to_owned();
    assert_ne!(found, version, "the fixture must be an older daemon than this build");

    let outcome = Bootstrap::new().ensure(&version);
    assert_eq!(outcome["ok"], serde_json::json!(true), "{outcome}");
    assert_eq!(outcome["launched"], serde_json::json!(true), "the bundle's daemon starts: {outcome}");
    assert_eq!(outcome["daemon"]["daemonVersion"], serde_json::json!(version), "{outcome}");

    let stopped = Bootstrap::new().stop();
    assert_eq!(stopped["ok"], serde_json::json!(true), "{stopped}");
}
