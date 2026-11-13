//! The SSH path against a real machine, when one is named.
//!
//! `NEXO_REMOTE_TARGET=user@host cargo test -p nexo-core --test remote` runs the
//! same two calls the GUI makes: make the remote daemon answer through a forward,
//! then buy a ticket through it. The machine needs `nexo-daemon` on its PATH or in
//! `~/.nexo/bin`, and an ssh key that needs no prompt. Without the variable the
//! test is a no-op, so an ordinary `cargo test` does not reach for a network.

use std::time::Duration;

#[test]
fn a_forwarded_daemon_answers_and_sells_a_ticket() {
    let Ok(target) = std::env::var("NEXO_REMOTE_TARGET") else {
        return;
    };

    let endpoint = nexo_core::remote::ensure(&target).expect("the remote daemon should answer");
    assert!(endpoint.ip().is_loopback(), "the forward is on loopback");
    assert!(endpoint.port() > 0);

    // A reconnect must reuse the same forward rather than start a second ssh.
    let again = nexo_core::remote::ensure(&target).expect("the same forward should be reused");
    assert_eq!(endpoint, again);

    let ticket = nexo_core::remote::ticket(&target).expect("the remote daemon should sell a ticket");
    assert_eq!(ticket.get("ok").and_then(serde_json::Value::as_bool), Some(true));
    assert!(
        ticket
            .get("ticket")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|ticket| !ticket.is_empty()),
        "a ticket is a non-empty string"
    );

    nexo_core::remote::disconnect_all();
    std::thread::sleep(Duration::from_millis(50));
}
