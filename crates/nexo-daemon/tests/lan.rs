//! Integration tests for opt-in LAN access, one-time pairing codes, per-client
//! tokens, and isolation between loopback admin routes and the LAN interface.

mod harness;

use harness::Harness;
use nexo_daemon::instance;
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

fn http_json(
    addr: SocketAddr,
    method: &str,
    path: &str,
    bearer: Option<&str>,
    body: Option<&str>,
) -> (u16, Value) {
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).expect("connect");
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let payload = body.unwrap_or("");
    let mut req = format!("{method} {path} HTTP/1.1\r\nhost: {addr}\r\nconnection: close\r\n");
    if let Some(token) = bearer {
        req.push_str(&format!("authorization: Bearer {token}\r\n"));
    }
    if method != "GET" {
        req.push_str(&format!(
            "content-type: application/json\r\ncontent-length: {}\r\n",
            payload.len()
        ));
    }
    req.push_str("\r\n");
    req.push_str(payload);
    stream.write_all(req.as_bytes()).expect("write");
    stream.flush().expect("flush");

    let mut raw = Vec::new();
    let _ = stream.read_to_end(&mut raw);
    let text = String::from_utf8_lossy(&raw);
    let (head, body_text) = text.split_once("\r\n\r\n").expect("http response");
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .expect("status");
    let json = serde_json::from_str(body_text).unwrap_or(Value::Null);
    (status, json)
}

#[test]
fn lan_is_off_by_default_and_enforces_pairing_and_token_isolation() {
    let h = Harness::new("lan-pair");
    let loopback = h.daemon.endpoint;
    let master = std::fs::read_to_string(h.state_dir().join(instance::TOKEN_FILE))
        .expect("token")
        .trim()
        .to_owned();

    // Off by default.
    let (status, initial) = http_json(loopback, "GET", "/api/lan/status", Some(&master), None);
    assert_eq!(status, 200);
    assert_eq!(initial["enabled"], false);
    assert_eq!(initial["listening"], false);

    // Pairing code refused while disabled.
    let (status, _) = http_json(loopback, "POST", "/api/lan/pair-code", Some(&master), Some(""));
    assert_eq!(status, 409);

    // Turn LAN on dynamically via loopback admin route.
    let (status, enabled) = http_json(
        loopback,
        "POST",
        "/api/lan/enable",
        Some(&master),
        Some(&json!({ "enabled": true }).to_string()),
    );
    assert_eq!(status, 200);
    assert_eq!(enabled["enabled"], true);
    assert_eq!(enabled["listening"], true);
    let lan_port = enabled["port"].as_u64().expect("port") as u16;
    assert!(lan_port > 0);
    let lan_addr = SocketAddr::from(([127, 0, 0, 1], lan_port));

    // Unauthenticated info endpoint works on LAN without leaking secrets.
    let (status, info) = http_json(lan_addr, "GET", "/.well-known/nexo/info", None, None);
    assert_eq!(status, 200);
    assert_eq!(info["pairingRequired"], true);
    assert!(info.get("token").is_none());

    // Master token must NEVER be accepted on the LAN listener.
    let (status, _) = http_json(lan_addr, "GET", "/.well-known/nexo/environment", Some(&master), None);
    assert_eq!(status, 401);
    let (status, _) = http_json(lan_addr, "POST", "/api/auth/websocket-ticket", Some(&master), Some(""));
    assert_eq!(status, 401);

    // Mint a one-time pairing code.
    let (status, with_code) =
        http_json(loopback, "POST", "/api/lan/pair-code", Some(&master), Some(""));
    assert_eq!(status, 200);
    let code = with_code["activePairingCode"]["code"]
        .as_str()
        .expect("pairing code")
        .to_owned();
    assert_eq!(code.len(), 6);

    // Wrong code is rejected.
    let wrong = if code == "000000" { "111111" } else { "000000" };
    let (status, _) = http_json(
        lan_addr,
        "POST",
        "/api/auth/pair",
        None,
        Some(&json!({ "code": wrong, "deviceName": "Test iPhone" }).to_string()),
    );
    assert_eq!(status, 401);

    // Correct code succeeds once and returns a dedicated client token.
    let (status, paired) = http_json(
        lan_addr,
        "POST",
        "/api/auth/pair",
        None,
        Some(&json!({ "code": code, "deviceName": "Test iPhone" }).to_string()),
    );
    assert_eq!(status, 200);
    let client_id = paired["clientId"].as_str().expect("clientId").to_owned();
    let client_token = paired["token"].as_str().expect("client token").to_owned();
    assert_ne!(client_token, master);

    // Reusing the same code fails (single-use).
    let (status, _) = http_json(
        lan_addr,
        "POST",
        "/api/auth/pair",
        None,
        Some(&json!({ "code": code, "deviceName": "Replay" }).to_string()),
    );
    assert_eq!(status, 401);

    // Paired client token works for readiness and ticket on LAN.
    let (status, _) = http_json(lan_addr, "GET", "/.well-known/nexo/environment", Some(&client_token), None);
    assert_eq!(status, 200);
    let (status, ticket_ans) =
        http_json(lan_addr, "POST", "/api/auth/websocket-ticket", Some(&client_token), Some(""));
    assert_eq!(status, 200);
    assert!(ticket_ans["ticket"].as_str().is_some_and(|t| !t.is_empty()));

    // Paired client token cannot access loopback admin routes on either interface.
    let (status, _) = http_json(lan_addr, "GET", "/api/lan/status", Some(&client_token), None);
    assert_eq!(status, 404);
    let (status, _) = http_json(loopback, "GET", "/api/lan/status", Some(&client_token), None);
    assert_eq!(status, 401);

    // Revoking immediately invalidates the client token.
    let (status, revoked) = http_json(
        loopback,
        "POST",
        "/api/lan/revoke",
        Some(&master),
        Some(&json!({ "clientId": client_id }).to_string()),
    );
    assert_eq!(status, 200);
    assert_eq!(revoked["clients"].as_array().expect("clients").len(), 0);
    let (status, _) = http_json(lan_addr, "GET", "/.well-known/nexo/environment", Some(&client_token), None);
    assert_eq!(status, 401);

    // Turning LAN off stops the listener.
    let (status, disabled) = http_json(
        loopback,
        "POST",
        "/api/lan/enable",
        Some(&master),
        Some(&json!({ "enabled": false }).to_string()),
    );
    assert_eq!(status, 200);
    assert_eq!(disabled["listening"], false);
    assert!(TcpStream::connect_timeout(&lan_addr, Duration::from_millis(300)).is_err());

    h.daemon.shutdown();
}
