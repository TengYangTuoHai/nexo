//! Integration tests for opt-in LAN access, one-time pairing codes, per-client
//! tokens, and isolation between loopback admin routes and the LAN interface.

mod harness;

use harness::Harness;
use nexo_daemon::instance;
use nexo_proto::PROTOCOL_VERSION;
use nexo_proto::envelope::{ClientFrame, Hello, ServerFrame};
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};
use tungstenite::protocol::Message;
use tungstenite::stream::MaybeTlsStream;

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

type LanSocket = tungstenite::WebSocket<MaybeTlsStream<TcpStream>>;

fn lan_enabled(loopback: SocketAddr, master: &str) -> SocketAddr {
    let (status, enabled) = http_json(
        loopback,
        "POST",
        "/api/lan/enable",
        Some(master),
        Some(&json!({ "enabled": true }).to_string()),
    );
    assert_eq!(status, 200);
    let port = enabled["port"].as_u64().expect("port") as u16;
    SocketAddr::from(([127, 0, 0, 1], port))
}

fn pair_client(loopback: SocketAddr, lan_addr: SocketAddr, master: &str) -> (String, String) {
    let (status, with_code) = http_json(
        loopback,
        "POST",
        "/api/lan/pair-code",
        Some(master),
        Some(""),
    );
    assert_eq!(status, 200);
    let code = with_code["activePairingCode"]["code"]
        .as_str()
        .expect("pairing code")
        .to_owned();
    let (status, paired) = http_json(
        lan_addr,
        "POST",
        "/api/auth/pair",
        None,
        Some(&json!({ "code": code, "deviceName": "Test iPhone" }).to_string()),
    );
    assert_eq!(status, 200);
    (
        paired["clientId"].as_str().expect("clientId").to_owned(),
        paired["token"].as_str().expect("token").to_owned(),
    )
}

fn ticket_for(addr: SocketAddr, token: &str) -> String {
    let (status, answer) = http_json(
        addr,
        "POST",
        "/api/auth/websocket-ticket",
        Some(token),
        Some(""),
    );
    assert_eq!(status, 200);
    answer["ticket"].as_str().expect("ticket").to_owned()
}

fn ws_connect(addr: SocketAddr, ticket: &str) -> LanSocket {
    let url = format!("ws://{addr}/ws?ticket={ticket}");
    let request = tungstenite::client::IntoClientRequest::into_client_request(&url).unwrap();
    let (mut socket, _) = tungstenite::connect(request).expect("websocket upgrade");
    if let MaybeTlsStream::Plain(stream) = socket.get_mut() {
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .expect("read timeout");
    }
    let hello = serde_json::to_string(&ClientFrame::Hello {
        hello: Hello {
            protocol_version: PROTOCOL_VERSION,
            client_version: "lan-test".to_owned(),
            capabilities: Vec::new(),
        },
    })
    .unwrap();
    socket.send(Message::Text(hello.into())).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        assert!(Instant::now() < deadline, "no welcome came back");
        match socket.read() {
            Ok(Message::Text(text)) => {
                if let Ok(ServerFrame::Welcome { .. }) = serde_json::from_str(&text) {
                    return socket;
                }
            }
            Ok(Message::Ping(payload)) => {
                let _ = socket.send(Message::Pong(payload));
            }
            Ok(Message::Pong(_)) | Ok(Message::Binary(_)) | Ok(Message::Frame(_)) => {}
            other => panic!("closed before welcome: {other:?}"),
        }
    }
}

fn assert_revoked(socket: &mut LanSocket, what: &str) {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match socket.read() {
            Ok(Message::Close(_)) => return,
            Ok(Message::Text(_)) | Ok(Message::Ping(_)) | Ok(Message::Pong(_)) | Ok(Message::Binary(_)) | Ok(Message::Frame(_)) => {
                if Instant::now() >= deadline {
                    panic!("{what}: the session kept talking after the client was revoked");
                }
            }
            Err(error)
                if matches!(
                    &error,
                    tungstenite::Error::Io(io)
                        if matches!(io.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut)
                ) =>
            {
                panic!("{what}: the session stayed open after the client was revoked");
            }
            Err(_) => return,
        }
    }
}

fn assert_ticket_refused(addr: SocketAddr, ticket: &str, what: &str) {
    let url = format!("ws://{addr}/ws?ticket={ticket}");
    let request = tungstenite::client::IntoClientRequest::into_client_request(&url).unwrap();
    match tungstenite::connect(request) {
        Err(tungstenite::Error::Http(response)) => {
            assert_eq!(response.status().as_u16(), 401, "{what}");
        }
        other => panic!("{what}: expected a 401 refusal, got {other:?}"),
    }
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

#[test]
fn revoking_a_client_or_disabling_lan_closes_live_sessions_and_drops_tickets() {
    let h = Harness::new("lan-revoke-live");
    let loopback = h.daemon.endpoint;
    let master = std::fs::read_to_string(h.state_dir().join(instance::TOKEN_FILE))
        .expect("token")
        .trim()
        .to_owned();
    let lan_addr = lan_enabled(loopback, &master);

    let (client_a, token_a) = pair_client(loopback, lan_addr, &master);
    let mut session_a = ws_connect(lan_addr, &ticket_for(lan_addr, &token_a));
    let pending_a = ticket_for(lan_addr, &token_a);
    let (status, revoked) = http_json(
        loopback,
        "POST",
        "/api/lan/revoke",
        Some(&master),
        Some(&json!({ "clientId": client_a }).to_string()),
    );
    assert_eq!(status, 200);
    assert_eq!(revoked["clients"].as_array().expect("clients").len(), 0);
    // An open WebSocket is not re-authenticated per frame, so revocation has to
    // end it, and a ticket issued before the revocation stops being redeemable.
    assert_revoked(&mut session_a, "revoked client session");
    assert_ticket_refused(lan_addr, &pending_a, "ticket of a revoked client");

    let (_client_b, token_b) = pair_client(loopback, lan_addr, &master);
    let mut session_b = ws_connect(lan_addr, &ticket_for(lan_addr, &token_b));
    let pending_b = ticket_for(lan_addr, &token_b);
    let (status, disabled) = http_json(
        loopback,
        "POST",
        "/api/lan/enable",
        Some(&master),
        Some(&json!({ "enabled": false }).to_string()),
    );
    assert_eq!(status, 200);
    assert_eq!(disabled["listening"], false);
    assert_revoked(&mut session_b, "session after LAN was disabled");
    // Re-enabling LAN starts a fresh listener; a ticket minted before disabling
    // must still be refused rather than becoming redeemable again.
    let lan_again = lan_enabled(loopback, &master);
    assert_ticket_refused(lan_again, &pending_b, "ticket after LAN was disabled");
    let (status, _) = http_json(
        loopback,
        "POST",
        "/api/lan/enable",
        Some(&master),
        Some(&json!({ "enabled": false }).to_string()),
    );
    assert_eq!(status, 200);
    // The loopback listener stays up for the desktop window.
    let (status, _) = http_json(loopback, "GET", "/api/lan/status", Some(&master), None);
    assert_eq!(status, 200);

    h.daemon.shutdown();
}
