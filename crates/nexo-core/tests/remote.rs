//! The SSH path against a real machine, when one is named.
//!
//! `NEXO_REMOTE_TARGET=user@host NEXO_REMOTE_DAEMON_VERSION=0.1.0 cargo test -p nexo-core --test remote` runs the
//! same calls the GUI makes. An isolated test host may start without a daemon;
//! in that case local `gh` must be authenticated to the private release. SSH
//! must use a key that needs no prompt. Without a target the test is a no-op.

use std::time::Duration;

#[test]
fn a_forwarded_daemon_answers_and_sells_a_ticket() {
    let Ok(target) = std::env::var("NEXO_REMOTE_TARGET") else {
        return;
    };

    let version = std::env::var("NEXO_REMOTE_DAEMON_VERSION")
        .expect("set the daemon release version for this test");
    let endpoint =
        nexo_core::remote::ensure(&target, &version).expect("the remote daemon should answer");
    assert!(endpoint.ip().is_loopback(), "the forward is on loopback");
    assert!(endpoint.port() > 0);

    // A reconnect must reuse the same forward rather than start a second ssh.
    let again =
        nexo_core::remote::ensure(&target, &version).expect("the same forward should be reused");
    assert_eq!(endpoint, again);

    let ticket = nexo_core::remote::ticket(&target, &version)
        .expect("the remote daemon should sell a ticket");
    assert_eq!(
        ticket.get("ok").and_then(serde_json::Value::as_bool),
        Some(true)
    );
    assert!(
        ticket
            .get("ticket")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|ticket| !ticket.is_empty()),
        "a ticket is a non-empty string"
    );

    nexo_core::remote::disconnect(&target);
    let reopened = nexo_core::remote::ensure(&target, &version)
        .expect("the installed daemon should be reusable after reconnect");
    assert!(reopened.ip().is_loopback());
    nexo_core::remote::disconnect_all();
    std::thread::sleep(Duration::from_millis(50));
}

/// Optional isolated-fixture check: the gh wrapper records its invocation and
/// delays downloading for the second target. The first target already has a daemon.
#[test]
fn a_slow_install_does_not_delay_another_environment() {
    let (Ok(fast), Ok(slow), Ok(version), Ok(log)) = (
        std::env::var("NEXO_REMOTE_TARGET"),
        std::env::var("NEXO_REMOTE_SLOW_TARGET"),
        std::env::var("NEXO_REMOTE_DAEMON_VERSION"),
        std::env::var("NEXO_TEST_GH_LOG"),
    ) else {
        return;
    };
    let count = || {
        std::fs::read_to_string(&log)
            .unwrap_or_default()
            .lines()
            .count()
    };
    let before = count();
    let slow_version = version.clone();
    let slow_target = slow.clone();
    let worker = std::thread::spawn(move || nexo_core::remote::ensure(&slow_target, &slow_version));
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while count() == before && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(count() > before, "the delayed download did not start");
    let started = std::time::Instant::now();
    nexo_core::remote::ensure(&fast, &version).expect("the other environment must connect");
    let elapsed = started.elapsed();
    let slow_result = worker.join().expect("installation thread");
    nexo_core::remote::disconnect_all();
    slow_result.expect("the slow environment must eventually connect");
    assert!(
        elapsed < Duration::from_secs(5),
        "independent connection took {elapsed:?}"
    );
    eprintln!("independent environment connected in {elapsed:?} while download was delayed");
}

#[test]
fn authentication_failure_is_reported_without_installing() {
    let (Ok(target), Ok(version)) = (
        std::env::var("NEXO_REMOTE_FAIL_TARGET"),
        std::env::var("NEXO_REMOTE_DAEMON_VERSION"),
    ) else {
        return;
    };
    let error = nexo_core::remote::ensure(&target, &version).unwrap_err();
    assert!(error.starts_with("RELEASE_DOWNLOAD:"), "{error}");
    assert!(error.contains("authentication"), "{error}");
}

#[test]
fn disconnect_cancels_an_in_flight_install() {
    let (Ok(target), Ok(version), Ok(log)) = (
        std::env::var("NEXO_REMOTE_CANCEL_TARGET"),
        std::env::var("NEXO_REMOTE_DAEMON_VERSION"),
        std::env::var("NEXO_TEST_GH_LOG"),
    ) else {
        return;
    };
    let count = || {
        std::fs::read_to_string(&log)
            .unwrap_or_default()
            .lines()
            .count()
    };
    let before = count();
    let worker_target = target.clone();
    let worker = std::thread::spawn(move || nexo_core::remote::ensure(&worker_target, &version));
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while count() == before && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(count() > before, "the delayed download did not start");
    let started = std::time::Instant::now();
    nexo_core::remote::disconnect(&target);
    let result = worker.join().expect("installation thread");
    assert!(result.unwrap_err().starts_with("CANCELLED:"));
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "cancellation took too long"
    );
}
