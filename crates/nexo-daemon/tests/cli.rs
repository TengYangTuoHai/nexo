//! The daemon-only admin path: `nexo-daemon lan` and `nexo-daemon pair` against
//! a real daemon, with the state directory named or left to `NEXO_STATE_DIR` and
//! `HOME`.

mod harness;

use harness::Harness;
use nexo_core::testkit::Scratch;
use serde_json::Value;
use std::path::Path;
use std::process::{Command, Output};

fn run(state: Option<&Path>, env_state: Option<&Path>, args: &[&str]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_nexo-daemon"));
    command.args(args);
    if let Some(state) = state {
        command.arg("--state-dir").arg(state);
    }
    command.env_remove("NEXO_STATE_DIR");
    if let Some(state) = env_state {
        command.env("NEXO_STATE_DIR", state);
    }
    command.output().expect("run nexo-daemon")
}

fn json(output: &Output) -> Value {
    serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
        panic!(
            "stdout is not JSON ({error}):\nstdout: {}\nstderr: {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        )
    })
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[test]
fn lan_and_pair_drive_a_running_daemon() {
    let harness = Harness::new("cli-lan");
    let state = harness.state_dir().to_path_buf();

    let off = run(Some(&state), None, &["lan", "status", "--json"]);
    assert!(off.status.success(), "{}", stdout(&off));
    let off = json(&off);
    assert_eq!(off["ok"], true);
    assert_eq!(off["enabled"], false);
    assert_eq!(off["listening"], false);

    let enabled = run(Some(&state), None, &["lan", "enable"]);
    assert!(enabled.status.success(), "{}", stdout(&enabled));
    assert!(stdout(&enabled).contains("LAN access: on"));

    let live = json(&run(Some(&state), None, &["lan", "status", "--json"]));
    assert_eq!(live["enabled"], true);
    assert_eq!(live["listening"], true);
    assert!(live["port"].as_u64().unwrap_or(0) > 0);

    let paired = run(Some(&state), None, &["pair", "--json"]);
    assert!(paired.status.success(), "{}", stdout(&paired));
    let paired = json(&paired);
    let code = paired["activePairingCode"]["code"]
        .as_str()
        .expect("pairing code");
    assert_eq!(code.len(), 6);
    assert!(code.chars().all(|character| character.is_ascii_digit()));
    if paired["addresses"]
        .as_array()
        .is_some_and(|addresses| !addresses.is_empty())
    {
        let url = paired["pairingUrl"].as_str().expect("pairing URL");
        assert!(url.starts_with("nexo://pair?"), "{url}");
        assert!(url.contains(&format!("port={}", paired["port"])), "{url}");
        assert!(url.contains(&format!("code={code}")), "{url}");
    }

    let listed = stdout(&run(Some(&state), None, &["lan", "status"]));
    assert!(listed.contains("LAN access: on"), "{listed}");
    assert!(listed.contains(&format!("Pairing code: {code}")), "{listed}");
    assert!(listed.contains("Paired devices: none"), "{listed}");

    let pairing = stdout(&run(Some(&state), None, &["pair"]));
    assert!(pairing.contains("Pairing code:"), "{pairing}");
    assert!(pairing.contains("Addresses:"), "{pairing}");
    if pairing.contains("Pairing link: nexo://pair?") {
        assert!(
            pairing
                .chars()
                .any(|character| matches!(character, '█' | '▀' | '▄')),
            "{pairing}"
        );
    }

    let disabled = run(Some(&state), None, &["lan", "disable", "--json"]);
    assert!(disabled.status.success(), "{}", stdout(&disabled));
    let disabled = json(&disabled);
    assert_eq!(disabled["enabled"], false);
    assert_eq!(disabled["listening"], false);
    assert!(disabled["activePairingCode"].is_null());

    // A fresh code is what pairing needs; with LAN off the daemon refuses and the
    // CLI names the command that turns it back on.
    let refused = run(Some(&state), None, &["pair"]);
    assert_eq!(refused.status.code(), Some(1), "{}", stdout(&refused));
    let refused = json(&refused);
    assert_eq!(refused["code"], "LAN_DISABLED");
    assert!(
        refused["message"]
            .as_str()
            .unwrap_or_default()
            .contains("nexo-daemon lan enable")
    );

    harness.shutdown();
}

#[test]
fn the_state_dir_falls_back_to_the_environment_and_then_home() {
    let harness = Harness::new("cli-state");
    let state = harness.state_dir().to_path_buf();

    let from_env = run(None, Some(&state), &["lan", "status", "--json"]);
    assert!(from_env.status.success(), "{}", stdout(&from_env));
    assert_eq!(json(&from_env)["ok"], true);

    // The descriptor and token are what the CLI reads; a copy under a different
    // home is enough to prove the `~/.nexo` fallback without touching the real one.
    let home = Scratch::new("cli-home");
    let nested = home.path().join(".nexo");
    std::fs::create_dir_all(&nested).expect("nested state directory");
    std::fs::copy(state.join("daemon.json"), nested.join("daemon.json")).expect("descriptor");
    std::fs::copy(state.join("token"), nested.join("token")).expect("token");
    let from_home = Command::new(env!("CARGO_BIN_EXE_nexo-daemon"))
        .args(["lan", "status", "--json"])
        .env("HOME", home.path())
        .env_remove("NEXO_STATE_DIR")
        .output()
        .expect("run nexo-daemon");
    assert!(from_home.status.success(), "{}", stdout(&from_home));
    assert_eq!(json(&from_home)["ok"], true);

    harness.shutdown();
}

#[test]
fn relay_commands_configure_and_show_a_pairing_link() {
    let harness = Harness::new("cli-relay");
    let state = harness.state_dir().to_path_buf();

    let off = json(&run(Some(&state), None, &["relay", "status", "--json"]));
    assert_eq!(off["ok"], true);
    assert_eq!(off["enabled"], false);
    assert!(off["pairingUrl"].is_null());

    // Enabling without a URL is refused with a readable reason.
    let refused = run(Some(&state), None, &["relay", "enable"]);
    assert_eq!(refused.status.code(), Some(1), "{}", stdout(&refused));
    assert_eq!(json(&refused)["code"], "RELAY_FAILED");

    let enabled = run(
        Some(&state),
        None,
        &["relay", "enable", "--url", "http://127.0.0.1:1/", "--json"],
    );
    assert!(enabled.status.success(), "{}", stdout(&enabled));
    let enabled = json(&enabled);
    assert_eq!(enabled["enabled"], true);
    assert_eq!(enabled["serverUrl"], "http://127.0.0.1:1");
    let code = enabled["connectCode"].as_str().expect("connect code").to_owned();
    assert_eq!(code.len(), 64);
    assert!(
        enabled["pairingUrl"]
            .as_str()
            .is_some_and(|url| url.starts_with("nexo://pair?relay=http%3A%2F%2F127.0.0.1%3A1&code=")),
        "{}",
        enabled["pairingUrl"]
    );

    let paired = json(&run(Some(&state), None, &["pair", "--json"]));
    assert!(
        paired["pairingUrl"]
            .as_str()
            .is_some_and(|url| url.contains(&code)),
        "{}",
        paired["pairingUrl"]
    );

    let rotated = json(&run(Some(&state), None, &["relay", "rotate", "--json"]));
    let new_code = rotated["connectCode"].as_str().expect("rotated code");
    assert_ne!(new_code, code);
    assert_eq!(new_code.len(), 64);

    let listed = stdout(&run(Some(&state), None, &["relay", "status"]));
    assert!(listed.contains("Relay access: on"), "{listed}");
    assert!(listed.contains("Relay server: http://127.0.0.1:1"), "{listed}");
    assert!(listed.contains("Pairing link: nexo://pair?relay="), "{listed}");

    let disabled = json(&run(Some(&state), None, &["relay", "disable", "--json"]));
    assert_eq!(disabled["enabled"], false);
    assert!(disabled["pairingUrl"].is_null());

    let usage = run(Some(&state), None, &["relay"]);
    assert_eq!(usage.status.code(), Some(64), "{}", stdout(&usage));
    assert_eq!(json(&usage)["code"], "BAD_ARGS");

    harness.shutdown();
}

#[test]
fn a_missing_daemon_is_reported_instead_of_a_panic() {
    let scratch = Scratch::new("cli-none");

    let missing = run(Some(scratch.path()), None, &["lan", "status"]);
    assert_eq!(missing.status.code(), Some(3), "{}", stdout(&missing));
    let missing = json(&missing);
    assert_eq!(missing["code"], "NOT_RUNNING");
    assert!(
        missing["message"]
            .as_str()
            .unwrap_or_default()
            .contains("no daemon")
    );

    let usage = run(Some(scratch.path()), None, &["lan"]);
    assert_eq!(usage.status.code(), Some(64), "{}", stdout(&usage));
    assert_eq!(json(&usage)["code"], "BAD_ARGS");
}
