//! Integration test for the outbound relay tunnel: a fake relay speaks the
//! `alma-relay` wire protocol to a real daemon and checks that HTTP requests and
//! WebSocket tunnels reach the daemon's loopback API while admin routes stay out
//! of reach.

mod harness;

use base64::Engine as _;
use harness::Harness;
use nexo_proto::PROTOCOL_VERSION;
use nexo_proto::envelope::{ClientFrame, Hello, ServerFrame};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::time::Duration;
use tungstenite::WebSocket;
use tungstenite::protocol::Message;

type Socket = WebSocket<TcpStream>;

struct FakeRelay {
    socket: Socket,
}

impl FakeRelay {
    fn accept(listener: &TcpListener) -> Self {
        let (stream, _peer) = listener.accept().expect("relay accept");
        stream
            .set_read_timeout(Some(Duration::from_secs(8)))
            .expect("relay timeout");
        let socket = tungstenite::accept(stream).expect("relay websocket");
        Self { socket }
    }

    fn send_json(&mut self, value: &Value) {
        self.socket
            .send(Message::Text(value.to_string()))
            .expect("relay send");
        let _ = self.socket.flush();
    }

    fn send_binary(&mut self, kind: u8, id: &str, payload: &[u8]) {
        let mut frame = vec![kind, id.len() as u8];
        frame.extend_from_slice(id.as_bytes());
        frame.extend_from_slice(payload);
        self.socket
            .send(Message::Binary(frame))
            .expect("relay send binary");
        let _ = self.socket.flush();
    }

    fn read_json(&mut self) -> Value {
        loop {
            match self.socket.read().expect("relay read") {
                Message::Text(text) => {
                    return serde_json::from_str(text.as_str()).expect("relay JSON");
                }
                Message::Ping(payload) => {
                    let _ = self.socket.send(Message::Pong(payload));
                    let _ = self.socket.flush();
                }
                Message::Pong(_) | Message::Binary(_) | Message::Frame(_) => {}
                Message::Close(frame) => panic!("relay socket closed: {frame:?}"),
            }
        }
    }

    fn register(&mut self, expected_hash: &str, expected_key: Option<&str>) {
        let frame = self.read_json();
        assert_eq!(frame["t"], "register");
        assert_eq!(frame["tokenHash"], expected_hash);
        assert_eq!(frame["proto"], 2);
        if let Some(key) = expected_key {
            assert_eq!(frame["key"], key);
        }
        self.send_json(&json!({ "t": "registered", "proto": 2 }));
    }

    fn request(&mut self, id: &str, method: &str, path: &str) -> (u16, Vec<u8>) {
        self.request_with_headers(id, method, path, json!({}))
    }

    fn request_with_headers(
        &mut self,
        id: &str,
        method: &str,
        path: &str,
        headers: Value,
    ) -> (u16, Vec<u8>) {
        self.send_json(&json!({
            "t": "hreq",
            "id": id,
            "method": method,
            "path": path,
            "headers": headers,
        }));
        let mut status = 0u16;
        let mut body = Vec::new();
        loop {
            match self.socket.read().expect("relay read") {
                Message::Text(text) => {
                    let frame: Value = serde_json::from_str(text.as_str()).expect("frame JSON");
                    match frame["t"].as_str() {
                        Some("hres") => {
                            status = frame["status"].as_u64().expect("status") as u16;
                        }
                        Some("hend") => break,
                        Some("herr") => panic!("relay request failed: {frame}"),
                        Some("hack") | Some("pong") | Some("registered") => {}
                        other => panic!("unexpected relay frame {other:?}: {frame}"),
                    }
                }
                Message::Binary(bytes) => {
                    if bytes.len() >= 2 && bytes[0] == 1 {
                        let id_len = bytes[1] as usize;
                        let frame_id = std::str::from_utf8(&bytes[2..2 + id_len]).unwrap_or("");
                        if frame_id == id {
                            body.extend_from_slice(&bytes[2 + id_len..]);
                        }
                    }
                }
                Message::Ping(payload) => {
                    let _ = self.socket.send(Message::Pong(payload));
                    let _ = self.socket.flush();
                }
                Message::Pong(_) | Message::Frame(_) => {}
                Message::Close(frame) => panic!("relay socket closed: {frame:?}"),
            }
        }
        (status, body)
    }

    fn wait_herr(&mut self, id: &str) -> String {
        loop {
            let frame = self.read_json();
            match frame["t"].as_str() {
                Some("herr") if frame["id"] == id => {
                    return frame["message"].as_str().unwrap_or("").to_owned();
                }
                Some("hres") if frame["id"] == id => {
                    panic!("expected herr for {id}, got hres: {frame}");
                }
                _ => {}
            }
        }
    }

    fn wait_werr(&mut self, id: &str) -> String {
        loop {
            let frame = self.read_json();
            match frame["t"].as_str() {
                Some("werr") if frame["id"] == id => {
                    return frame["message"].as_str().unwrap_or("").to_owned();
                }
                Some("wopened") if frame["id"] == id => {
                    panic!("expected werr for {id}, got wopened: {frame}");
                }
                _ => {}
            }
        }
    }

    fn wait_wopened(&mut self, id: &str) {
        loop {
            let frame = self.read_json();
            match frame["t"].as_str() {
                Some("wopened") if frame["id"] == id => return,
                Some("werr") => panic!("tunnel failed: {frame}"),
                _ => {}
            }
        }
    }

    fn read_ws_text(&mut self, id: &str) -> String {
        loop {
            match self.socket.read().expect("relay read") {
                Message::Binary(bytes) => {
                    if bytes.len() >= 2 && bytes[0] == 4 {
                        let id_len = bytes[1] as usize;
                        let frame_id = std::str::from_utf8(&bytes[2..2 + id_len]).unwrap_or("");
                        if frame_id == id {
                            return String::from_utf8(bytes[2 + id_len..].to_vec()).expect("utf8");
                        }
                    }
                }
                Message::Text(text) => {
                    let frame: Value = serde_json::from_str(text.as_str()).expect("frame JSON");
                    if frame["t"] == "wmsg" && frame["id"] == id {
                        return frame["s"].as_str().expect("text").to_owned();
                    }
                }
                Message::Ping(payload) => {
                    let _ = self.socket.send(Message::Pong(payload));
                    let _ = self.socket.flush();
                }
                Message::Pong(_) | Message::Frame(_) => {}
                Message::Close(frame) => panic!("relay socket closed: {frame:?}"),
            }
        }
    }
}

#[test]
fn relay_tunnels_http_and_websocket_to_a_real_daemon() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("fake relay bind");
    let relay_addr: SocketAddr = listener.local_addr().expect("relay addr");
    let connect_code = "relay-test-connect-code-0123456789";
    let expected_hash = {
        let digest = Sha256::digest(connect_code.as_bytes());
        digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>()
    };
    let server_url = format!("http://{relay_addr}");
    let server = std::thread::spawn(move || {
        let mut relay = FakeRelay::accept(&listener);
        relay.register(&expected_hash, Some("relay-key"));
        (relay, listener)
    });

    let seed_url = server_url.clone();
    let seed_code = connect_code.to_owned();
    let harness = Harness::with_config("relay-tunnel", move |config| {
        let payload = json!({
            "enabled": true,
            "serverUrl": seed_url,
            "connectCode": seed_code,
            "registrationKey": "relay-key",
        });
        std::fs::write(
            config.state_dir.join("relay.json"),
            serde_json::to_string_pretty(&payload).expect("relay config JSON"),
        )
        .expect("write relay config");
    });
    let (mut relay, _listener) = server.join().expect("fake relay");

    let (status, body) = relay.request("r1", "GET", "/.well-known/nexo/environment");
    assert_eq!(status, 200);
    let readiness: Value = serde_json::from_slice(&body).expect("readiness JSON");
    assert_eq!(readiness["ok"], true);
    assert!(readiness["environmentId"].as_str().is_some());

    let (status, body) = relay.request("r2", "POST", "/api/auth/websocket-ticket");
    assert_eq!(status, 200);
    let ticket_answer: Value = serde_json::from_slice(&body).expect("ticket JSON");
    let ticket = ticket_answer["ticket"]
        .as_str()
        .expect("relay ticket")
        .to_owned();

    let (status, _body) = relay.request("r3", "GET", "/api/relay/status");
    assert_eq!(status, 404, "relay requests must not reach admin routes");

    let (status, _body) = relay.request("r4", "GET", "/api/lan/status");
    assert_eq!(status, 404, "relay requests must not reach LAN admin routes");

    relay.send_json(&json!({
        "t": "wopen",
        "id": "w1",
        "path": format!("/ws?ticket={ticket}"),
    }));
    relay.wait_wopened("w1");
    let hello = serde_json::to_string(&ClientFrame::Hello {
        hello: Hello {
            protocol_version: PROTOCOL_VERSION,
            client_version: "relay-test".to_owned(),
            capabilities: Vec::new(),
        },
    })
    .expect("hello JSON");
    relay.send_binary(4, "w1", hello.as_bytes());
    let welcome = relay.read_ws_text("w1");
    let frame: ServerFrame = serde_json::from_str(&welcome).expect("welcome frame");
    assert!(
        matches!(frame, ServerFrame::Welcome { .. }),
        "expected welcome, got {frame:?}"
    );
    relay.send_binary(3, "w1", b"");
    relay.send_json(&json!({ "t": "wclose", "id": "w1", "code": 1000 }));

    // The loopback admin plane sees the relay as enabled with the link shown.
    let master = std::fs::read_to_string(harness.state_dir().join("token"))
        .expect("master token")
        .trim()
        .to_owned();
    let (status, answer) = admin_get(harness.daemon.endpoint, &master, "/api/relay/status");
    assert_eq!(status, 200);
    assert_eq!(answer["enabled"], true);
    assert_eq!(answer["state"], "connected");
    let link = answer["pairingUrl"].as_str().expect("pairing link");
    assert!(link.starts_with("nexo://pair?relay="), "{link}");
    assert!(link.contains(connect_code), "{link}");
    let _ = relay.socket.close(None);

    // Emptying the base64 helper keeps this test's imports honest.
    let _ = base64::engine::general_purpose::STANDARD.encode(b"");
    harness.shutdown();
}

#[test]
fn relay_blocks_header_key_smuggling_oversized_bodies_and_non_relay_tickets() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("fake relay bind");
    let relay_addr: SocketAddr = listener.local_addr().expect("relay addr");
    let connect_code = "relay-security-connect-code-0123456789";
    let expected_hash = {
        let digest = Sha256::digest(connect_code.as_bytes());
        digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>()
    };
    let server_url = format!("http://{relay_addr}");
    let server = std::thread::spawn(move || {
        let mut relay = FakeRelay::accept(&listener);
        relay.register(&expected_hash, None);
        (relay, listener)
    });

    let seed_url = server_url.clone();
    let seed_code = connect_code.to_owned();
    let harness = Harness::with_config("relay-security", move |config| {
        let payload = json!({
            "enabled": true,
            "serverUrl": seed_url,
            "connectCode": seed_code,
        });
        std::fs::write(
            config.state_dir.join("relay.json"),
            serde_json::to_string_pretty(&payload).expect("relay config JSON"),
        )
        .expect("write relay config");
    });
    let (mut relay, _listener) = server.join().expect("fake relay");

    // 1. Whitespace-prefixed or CRLF-injected header keys must never overwrite
    //    `x-nexo-relay: 1` or reach loopback admin routes.
    let (status, _) = relay.request_with_headers(
        "sec-ws-key",
        "GET",
        "/api/relay/status",
        json!({ " x-nexo-relay": "0" }),
    );
    assert_eq!(status, 404, "whitespace header key must not bypass relay boundary");

    let (status, _) = relay.request_with_headers(
        "sec-crlf-key",
        "GET",
        "/api/lan/status",
        json!({ "x-a: b\r\nx-nexo-relay": "0" }),
    );
    assert_eq!(status, 404, "CRLF header key must not bypass relay boundary");

    // 2. Malformed HTTP methods with whitespace/CRLF are rejected before dialing loopback.
    relay.send_json(&json!({
        "t": "hreq",
        "id": "sec-bad-method",
        "method": "GET /api/relay/status HTTP/1.1\r\nX:",
        "path": "/.well-known/nexo/environment",
        "headers": {},
    }));
    let err = relay.wait_herr("sec-bad-method");
    assert!(err.contains("method"), "unexpected error: {err}");

    // 3. Oversized non-streamed bodies are rejected rather than buffered unboundedly.
    let big = base64::engine::general_purpose::STANDARD.encode(vec![b'a'; 70 * 1024]);
    relay.send_json(&json!({
        "t": "hreq",
        "id": "sec-big-body",
        "method": "POST",
        "path": "/api/auth/websocket-ticket",
        "headers": {},
        "b": big,
    }));
    let err = relay.wait_herr("sec-big-body");
    assert!(err.contains("too large"), "unexpected error: {err}");

    // 4. A relayed `wopen` must not be able to redeem a loopback-minted ticket.
    let master = std::fs::read_to_string(harness.state_dir().join("token"))
        .expect("master token")
        .trim()
        .to_owned();
    let (status, answer) = admin_post(harness.daemon.endpoint, &master, "/api/auth/websocket-ticket");
    assert_eq!(status, 200);
    let loopback_ticket = answer["ticket"].as_str().expect("loopback ticket");
    relay.send_json(&json!({
        "t": "wopen",
        "id": "sec-loopback-ws",
        "path": format!("/ws?ticket={loopback_ticket}"),
    }));
    let err = relay.wait_werr("sec-loopback-ws");
    assert!(!err.is_empty(), "relayed wopen must reject loopback ticket");

    let _ = relay.socket.close(None);
    harness.shutdown();
}

fn admin_post(addr: SocketAddr, token: &str, path: &str) -> (u16, Value) {
    use std::io::{Read, Write};
    let mut stream = TcpStream::connect(addr).expect("admin connect");
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let request = format!(
        "POST {path} HTTP/1.1\r\nhost: {addr}\r\nauthorization: Bearer {token}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).expect("write admin");
    let mut raw = Vec::new();
    let _ = stream.read_to_end(&mut raw);
    let text = String::from_utf8_lossy(&raw);
    let (head, body) = text.split_once("\r\n\r\n").expect("admin response");
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .expect("status");
    (status, serde_json::from_str(body).unwrap_or(Value::Null))
}

fn admin_get(addr: SocketAddr, token: &str, path: &str) -> (u16, Value) {
    use std::io::{Read, Write};
    let mut stream = TcpStream::connect(addr).expect("admin connect");
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let request = format!(
        "GET {path} HTTP/1.1\r\nhost: {addr}\r\nauthorization: Bearer {token}\r\nconnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).expect("write admin");
    let mut raw = Vec::new();
    let _ = stream.read_to_end(&mut raw);
    let text = String::from_utf8_lossy(&raw);
    let (head, body) = text.split_once("\r\n\r\n").expect("admin response");
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .expect("status");
    (status, serde_json::from_str(body).unwrap_or(Value::Null))
}
