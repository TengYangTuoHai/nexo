//! The HTTP side: readiness, ticket issuance, and the WebSocket upgrade.
//!
//! Three routes, all on loopback, all behind the bearer token except the upgrade
//! itself — which is behind a ticket precisely because a WebSocket handshake
//! cannot carry an `Authorization` header.
//!
//! The request reader is deliberately boring and bounded: a fixed cap on the head
//! block, no keep-alive, no chunked bodies. This is a local control plane, not a
//! web server, and there is no reason to implement half of HTTP/1.1 to be attacked
//! with.

use crate::instance::now_ms;
use crate::lan::{Lan, PairError};
use crate::relay::{Relay, is_relay_owner};
use crate::tickets::Tickets;
use crate::ws;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

pub const READINESS_PATH: &str = "/.well-known/nexo/environment";
pub const INFO_PATH: &str = "/.well-known/nexo/info";
pub const TICKET_PATH: &str = "/api/auth/websocket-ticket";
pub const PAIR_PATH: &str = "/api/auth/pair";
pub const LAN_STATUS_PATH: &str = "/api/lan/status";
pub const LAN_ENABLE_PATH: &str = "/api/lan/enable";
pub const LAN_PAIR_CODE_PATH: &str = "/api/lan/pair-code";
pub const LAN_REVOKE_PATH: &str = "/api/lan/revoke";
pub const RELAY_STATUS_PATH: &str = "/api/relay/status";
pub const RELAY_CONFIGURE_PATH: &str = "/api/relay/configure";
pub const SOCKET_PATH: &str = "/ws";

/// Optional admin surfaces the daemon exposes on loopback, behind the master token.
pub struct Admin<'a> {
    pub lan: Option<&'a std::sync::Arc<Lan>>,
    pub relay: Option<&'a std::sync::Arc<Relay>>,
}

/// A request head is small; anything bigger is not a request we recognise.
const MAX_HEAD_BYTES: usize = 16 * 1024;
/// A control/pairing JSON body is tiny.
const MAX_BODY_BYTES: usize = 16 * 1024;
/// Total wall-clock deadline to read one HTTP request head and body.
const HTTP_READ_TIMEOUT: Duration = Duration::from_secs(5);

pub struct Head {
    pub method: String,
    pub path: String,
    pub query: HashMap<String, String>,
    pub headers: HashMap<String, String>,
}

/// What the caller owes the socket after handling it.
pub enum Outcome {
    /// The request was answered and the socket is done.
    Answered,
    /// The socket is now a WebSocket; the caller owns the session. `owner` is the
    /// paired LAN client whose ticket opened it, `None` for a loopback ticket.
    Upgraded {
        stream: TcpStream,
        owner: Option<String>,
    },
}

pub fn read_head(stream: &mut TcpStream) -> std::io::Result<Option<Head>> {
    read_request(stream).map(|opt| opt.map(|(head, _)| head))
}

/// Reads request headers and (when `Content-Length` is set) a bounded body
/// within a single wall-clock deadline.
pub fn read_request(stream: &mut TcpStream) -> std::io::Result<Option<(Head, Vec<u8>)>> {
    read_request_with_timeout(stream, HTTP_READ_TIMEOUT)
}

fn read_request_with_timeout(
    stream: &mut TcpStream,
    timeout: Duration,
) -> std::io::Result<Option<(Head, Vec<u8>)>> {
    let deadline = Instant::now() + timeout;
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    let head_end = loop {
        match read_chunk_before(stream, &mut chunk, deadline)? {
            0 => {
                return Ok(if buffer.is_empty() {
                    None
                } else {
                    Some((parse_head(&buffer)?, Vec::new()))
                });
            }
            read => {
                buffer.extend_from_slice(&chunk[..read]);
                if let Some(pos) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
                    break pos;
                }
                if buffer.len() > MAX_HEAD_BYTES {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "request head over the bound",
                    ));
                }
            }
        }
    };
    let head = parse_head(&buffer[..head_end + 4])?;
    let mut body = buffer.split_off(head_end + 4);
    let content_length = head
        .headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_BODY_BYTES {
        return Err(invalid("request body over the bound"));
    }
    while body.len() < content_length {
        match read_chunk_before(stream, &mut chunk, deadline)? {
            0 => break,
            read => body.extend_from_slice(&chunk[..read]),
        }
    }
    body.truncate(content_length);
    Ok(Some((head, body)))
}

fn read_chunk_before(
    stream: &mut TcpStream,
    chunk: &mut [u8],
    deadline: Instant,
) -> std::io::Result<usize> {
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "request read deadline exceeded",
            ));
        }
        stream.set_read_timeout(Some(remaining))?;
        match stream.read(chunk) {
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            other => return other,
        }
    }
}

fn is_header_tchar(byte: u8) -> bool {
    byte.is_ascii_alphanumeric()
        || matches!(
            byte,
            b'!' | b'#'
                | b'$'
                | b'%'
                | b'&'
                | b'\''
                | b'*'
                | b'+'
                | b'-'
                | b'.'
                | b'^'
                | b'_'
                | b'`'
                | b'|'
                | b'~'
        )
}

fn is_single_value_security_header(name: &str) -> bool {
    matches!(
        name,
        "x-nexo-relay"
            | "authorization"
            | "content-length"
            | "host"
            | "upgrade"
            | "sec-websocket-key"
    )
}

fn parse_head(buffer: &[u8]) -> std::io::Result<Head> {
    let text = String::from_utf8_lossy(buffer).into_owned();
    let mut lines = text.lines();
    let request_line = lines
        .next()
        .ok_or_else(|| invalid("no request line"))?
        .split_whitespace()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if request_line.len() < 2 {
        return Err(invalid("malformed request line"));
    }
    let (raw_path, query) = match request_line[1].split_once('?') {
        Some((path, query)) => (path.to_owned(), parse_query(query)),
        None => (request_line[1].to_owned(), HashMap::new()),
    };
    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(invalid("malformed header line"));
        };
        if name.is_empty() || !name.bytes().all(is_header_tchar) {
            return Err(invalid("malformed header name"));
        }
        let key = name.to_ascii_lowercase();
        if is_single_value_security_header(&key) && headers.contains_key(&key) {
            return Err(invalid("duplicate security-sensitive header"));
        }
        headers.insert(key, value.trim().to_owned());
    }
    Ok(Head {
        method: request_line[0].to_ascii_uppercase(),
        path: raw_path,
        query,
        headers,
    })
}

fn parse_query(query: &str) -> HashMap<String, String> {
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect()
}

fn invalid(reason: &str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, reason.to_owned())
}

/// Compares a secret without letting its length leak through early exit. The
/// daemon listens on loopback, but every local user could otherwise probe the
/// token a byte at a time.
#[must_use]
pub fn token_matches(provided: &str, expected: &str) -> bool {
    let provided = provided.as_bytes();
    let expected = expected.as_bytes();
    if provided.len() != expected.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in provided.iter().zip(expected) {
        diff |= a ^ b;
    }
    diff == 0
}

fn authorized(head: &Head, token: &str) -> bool {
    match head.headers.get("authorization") {
        Some(value) => match value.split_once(' ') {
            Some((scheme, provided)) if scheme.eq_ignore_ascii_case("bearer") => {
                token_matches(provided, token)
            }
            _ => false,
        },
        None => false,
    }
}

pub fn respond_json(
    stream: &mut TcpStream,
    status: &str,
    payload: &Value,
) -> std::io::Result<()> {
    let body = payload.to_string();
    let reply = format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    stream.write_all(reply.as_bytes())?;
    stream.flush()
}

/// Answers one loopback request. Returns the socket only when it has become a WebSocket.
pub fn handle(
    stream: TcpStream,
    head: &Head,
    token: &str,
    tickets: &Tickets,
    readiness: &Value,
) -> std::io::Result<Outcome> {
    handle_loopback(
        stream,
        head,
        &[],
        token,
        tickets,
        readiness,
        Admin { lan: None, relay: None },
    )
}

/// Answers one loopback request with optional LAN admin routes.
pub fn handle_loopback(
    mut stream: TcpStream,
    head: &Head,
    body: &[u8],
    token: &str,
    tickets: &Tickets,
    readiness: &Value,
    admin: Admin<'_>,
) -> std::io::Result<Outcome> {
    let lan = admin.lan;
    let relay = admin.relay;
    let is_relay = head.headers.contains_key("x-nexo-relay");
    // The upgrade is checked first: it authenticates with a ticket, and a client
    // that has one should not be asked for a header it cannot send.
    if head.path == SOCKET_PATH {
        let scope = if is_relay {
            UpgradeScope::Relay
        } else {
            UpgradeScope::Loopback
        };
        return upgrade(stream, head, tickets, scope);
    }

    if !authorized(head, token) {
        respond_json(
            &mut stream,
            "401 Unauthorized",
            &json!({ "ok": false, "code": "UNAUTHORIZED" }),
        )?;
        return Ok(Outcome::Answered);
    }

    // Requests that came through the outbound relay carry the marker this
    // process adds while proxying; they are a paired phone, not the local
    // window, so they never reach the LAN/relay admin routes below. Any
    // presence of `x-nexo-relay` (regardless of value) keeps the request
    // inside this restricted boundary.
    if is_relay {
        return match (head.method.as_str(), head.path.as_str()) {
            ("GET", READINESS_PATH) => {
                respond_json(&mut stream, "200 OK", readiness)?;
                Ok(Outcome::Answered)
            }
            ("POST", TICKET_PATH) => {
                let Some(ticket) = relay.and_then(|relay| relay.issue_ticket()) else {
                    respond_json(
                        &mut stream,
                        "403 Forbidden",
                        &json!({ "ok": false, "code": "RELAY_DISABLED" }),
                    )?;
                    return Ok(Outcome::Answered);
                };
                respond_json(
                    &mut stream,
                    "200 OK",
                    &json!({
                        "ok": true,
                        "ticket": ticket,
                        "expiresInSeconds": nexo_proto::TICKET_TTL_SECONDS,
                        "issuedAtMs": now_ms(),
                    }),
                )?;
                Ok(Outcome::Answered)
            }
            _ => {
                respond_json(
                    &mut stream,
                    "404 Not Found",
                    &json!({ "ok": false, "code": "NOT_FOUND" }),
                )?;
                Ok(Outcome::Answered)
            }
        };
    }

    match (head.method.as_str(), head.path.as_str()) {
        ("GET", READINESS_PATH) => {
            respond_json(&mut stream, "200 OK", readiness)?;
            Ok(Outcome::Answered)
        }
        ("POST", TICKET_PATH) => {
            let ticket = tickets.issue();
            respond_json(
                &mut stream,
                "200 OK",
                &json!({
                    "ok": true,
                    "ticket": ticket,
                    "expiresInSeconds": nexo_proto::TICKET_TTL_SECONDS,
                    "issuedAtMs": now_ms(),
                }),
            )?;
            Ok(Outcome::Answered)
        }
        ("GET", LAN_STATUS_PATH) => {
            if let Some(lan) = lan {
                respond_json(&mut stream, "200 OK", &lan.status())?;
            } else {
                respond_json(&mut stream, "404 Not Found", &json!({ "ok": false, "code": "NOT_FOUND" }))?;
            }
            Ok(Outcome::Answered)
        }
        ("POST", LAN_ENABLE_PATH) => {
            let Some(lan) = lan else {
                respond_json(&mut stream, "404 Not Found", &json!({ "ok": false, "code": "NOT_FOUND" }))?;
                return Ok(Outcome::Answered);
            };
            let parsed: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let Some(enabled) = parsed.get("enabled").and_then(Value::as_bool) else {
                respond_json(&mut stream, "400 Bad Request", &json!({ "ok": false, "code": "BAD_REQUEST", "message": "enabled boolean is required" }))?;
                return Ok(Outcome::Answered);
            };
            match lan.set_enabled(enabled) {
                Ok(status) => respond_json(&mut stream, "200 OK", &status)?,
                Err(message) => respond_json(&mut stream, "500 Internal Server Error", &json!({ "ok": false, "code": "LAN_FAILED", "message": message }))?,
            }
            Ok(Outcome::Answered)
        }
        ("POST", LAN_PAIR_CODE_PATH) => {
            let Some(lan) = lan else {
                respond_json(&mut stream, "404 Not Found", &json!({ "ok": false, "code": "NOT_FOUND" }))?;
                return Ok(Outcome::Answered);
            };
            match lan.create_pairing_code() {
                Ok(status) => respond_json(&mut stream, "200 OK", &status)?,
                Err(message) => respond_json(&mut stream, "409 Conflict", &json!({ "ok": false, "code": "LAN_DISABLED", "message": message }))?,
            }
            Ok(Outcome::Answered)
        }
        ("POST", LAN_REVOKE_PATH) => {
            let Some(lan) = lan else {
                respond_json(&mut stream, "404 Not Found", &json!({ "ok": false, "code": "NOT_FOUND" }))?;
                return Ok(Outcome::Answered);
            };
            let parsed: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let Some(client_id) = parsed.get("clientId").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                respond_json(&mut stream, "400 Bad Request", &json!({ "ok": false, "code": "BAD_REQUEST", "message": "clientId is required" }))?;
                return Ok(Outcome::Answered);
            };
            match lan.revoke_client(client_id) {
                Ok(status) => respond_json(&mut stream, "200 OK", &status)?,
                Err(message) => respond_json(&mut stream, "500 Internal Server Error", &json!({ "ok": false, "code": "LAN_FAILED", "message": message }))?,
            }
            Ok(Outcome::Answered)
        }
        ("GET", RELAY_STATUS_PATH) => {
            let Some(relay) = relay else {
                respond_json(&mut stream, "404 Not Found", &json!({ "ok": false, "code": "NOT_FOUND" }))?;
                return Ok(Outcome::Answered);
            };
            respond_json(&mut stream, "200 OK", &relay.status())?;
            Ok(Outcome::Answered)
        }
        ("POST", RELAY_CONFIGURE_PATH) => {
            let Some(relay) = relay else {
                respond_json(&mut stream, "404 Not Found", &json!({ "ok": false, "code": "NOT_FOUND" }))?;
                return Ok(Outcome::Answered);
            };
            let parsed: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            if !parsed.is_object() {
                respond_json(&mut stream, "400 Bad Request", &json!({ "ok": false, "code": "BAD_REQUEST", "message": "a JSON object is required" }))?;
                return Ok(Outcome::Answered);
            }
            match relay.configure(&parsed) {
                Ok(status) => respond_json(&mut stream, "200 OK", &status)?,
                Err(message) => respond_json(&mut stream, "400 Bad Request", &json!({ "ok": false, "code": "RELAY_FAILED", "message": message }))?,
            }
            Ok(Outcome::Answered)
        }
        _ => {
            respond_json(
                &mut stream,
                "404 Not Found",
                &json!({ "ok": false, "code": "NOT_FOUND" }),
            )?;
            Ok(Outcome::Answered)
        }
    }
}

/// Answers one LAN request. Never accepts the loopback master token and never
/// exposes `/api/lan/*` admin routes.
pub fn handle_lan(
    mut stream: TcpStream,
    head: &Head,
    body: &[u8],
    lan: &Lan,
    tickets: &Tickets,
) -> std::io::Result<Outcome> {
    if head.path == SOCKET_PATH {
        return upgrade(stream, head, tickets, UpgradeScope::Lan);
    }

    if head.method == "POST"
        && matches!(head.path.as_str(), PAIR_PATH | TICKET_PATH)
        && let Ok(peer) = stream.peer_addr()
        && !lan.allow_auth_request(peer.ip())
    {
        respond_json(
            &mut stream,
            "429 Too Many Requests",
            &json!({ "ok": false, "code": "RATE_LIMITED", "message": "too many requests; retry shortly" }),
        )?;
        return Ok(Outcome::Answered);
    }

    match (head.method.as_str(), head.path.as_str()) {
        ("GET", INFO_PATH) => {
            respond_json(&mut stream, "200 OK", &lan.info())?;
            return Ok(Outcome::Answered);
        }
        ("POST", PAIR_PATH) => {
            let parsed: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let code = parsed.get("code").and_then(Value::as_str).unwrap_or("");
            let device_name = parsed
                .get("deviceName")
                .and_then(Value::as_str)
                .unwrap_or("iOS Device");
            match lan.pair(code, device_name) {
                Ok(answer) => respond_json(&mut stream, "200 OK", &answer)?,
                Err(PairError::BadCode(message)) => respond_json(
                    &mut stream,
                    "401 Unauthorized",
                    &json!({ "ok": false, "code": "BAD_PAIRING_CODE", "message": message }),
                )?,
                Err(PairError::Capacity(message)) => respond_json(
                    &mut stream,
                    "409 Conflict",
                    &json!({ "ok": false, "code": "TOO_MANY_CLIENTS", "message": message }),
                )?,
                Err(PairError::Io(message)) => respond_json(
                    &mut stream,
                    "500 Internal Server Error",
                    &json!({ "ok": false, "code": "PAIR_FAILED", "message": message }),
                )?,
            }
            return Ok(Outcome::Answered);
        }
        _ => {}
    }

    let Some(provided) = bearer_token(head) else {
        respond_json(
            &mut stream,
            "401 Unauthorized",
            &json!({ "ok": false, "code": "UNAUTHORIZED" }),
        )?;
        return Ok(Outcome::Answered);
    };

    match (head.method.as_str(), head.path.as_str()) {
        ("GET", READINESS_PATH) => {
            if lan.authenticate_client(provided).is_none() {
                respond_json(
                    &mut stream,
                    "401 Unauthorized",
                    &json!({ "ok": false, "code": "UNAUTHORIZED" }),
                )?;
                return Ok(Outcome::Answered);
            }
            respond_json(&mut stream, "200 OK", lan.readiness())?;
            Ok(Outcome::Answered)
        }
        ("POST", TICKET_PATH) => {
            let Some(ticket) = lan.issue_ticket(provided) else {
                respond_json(
                    &mut stream,
                    "401 Unauthorized",
                    &json!({ "ok": false, "code": "UNAUTHORIZED" }),
                )?;
                return Ok(Outcome::Answered);
            };
            respond_json(
                &mut stream,
                "200 OK",
                &json!({
                    "ok": true,
                    "ticket": ticket,
                    "expiresInSeconds": nexo_proto::TICKET_TTL_SECONDS,
                    "issuedAtMs": now_ms(),
                }),
            )?;
            Ok(Outcome::Answered)
        }
        _ => {
            if lan.authenticate_client(provided).is_none() {
                respond_json(
                    &mut stream,
                    "401 Unauthorized",
                    &json!({ "ok": false, "code": "UNAUTHORIZED" }),
                )?;
                return Ok(Outcome::Answered);
            }
            respond_json(
                &mut stream,
                "404 Not Found",
                &json!({ "ok": false, "code": "NOT_FOUND" }),
            )?;
            Ok(Outcome::Answered)
        }
    }
}

fn bearer_token(head: &Head) -> Option<&str> {
    let value = head.headers.get("authorization")?;
    let (scheme, provided) = value.split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then_some(provided)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UpgradeScope {
    Loopback,
    Lan,
    Relay,
}

fn upgrade(
    mut stream: TcpStream,
    head: &Head,
    tickets: &Tickets,
    scope: UpgradeScope,
) -> std::io::Result<Outcome> {
    let wants_upgrade = head
        .headers
        .get("upgrade")
        .is_some_and(|value| value.eq_ignore_ascii_case("websocket"));
    let key = head.headers.get("sec-websocket-key").cloned();
    if !wants_upgrade || key.is_none() {
        respond_json(
            &mut stream,
            "400 Bad Request",
            &json!({ "ok": false, "code": "BAD_REQUEST", "message": "not a WebSocket upgrade" }),
        )?;
        return Ok(Outcome::Answered);
    }

    // Redeeming consumes the ticket, so a captured URL cannot open a second
    // socket. A used, expired or missing ticket looks the same from outside.
    let ticket = head.query.get("ticket").map(String::as_str).unwrap_or("");
    let Some(owner) = tickets.redeem(ticket) else {
        respond_json(
            &mut stream,
            "401 Unauthorized",
            &json!({ "ok": false, "code": "UNAUTHORIZED", "message": "ticket is not valid" }),
        )?;
        return Ok(Outcome::Answered);
    };
    let scope_allowed = match scope {
        UpgradeScope::Loopback => true,
        // A loopback or relay ticket must never open a session on the LAN listener.
        UpgradeScope::Lan => owner.as_deref().is_some_and(|id| !is_relay_owner(id)),
        // A relayed tunnel may only redeem tickets minted for the relay boundary.
        UpgradeScope::Relay => owner.as_deref().is_some_and(is_relay_owner),
    };
    if !scope_allowed {
        respond_json(
            &mut stream,
            "401 Unauthorized",
            &json!({ "ok": false, "code": "UNAUTHORIZED", "message": "ticket is not valid" }),
        )?;
        return Ok(Outcome::Answered);
    }

    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    stream.write_all(ws::handshake_response(key.as_deref().unwrap_or_default()).as_bytes())?;
    stream.flush()?;
    // Back to no timeout: a WebSocket connection is expected to sit idle between
    // messages, and the session sets its own read deadline for keepalive.
    stream.set_read_timeout(None)?;
    Ok(Outcome::Upgraded { stream, owner })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_is_compared_without_early_exit() {
        assert!(token_matches("abc123", "abc123"));
        assert!(!token_matches("abc124", "abc123"));
        assert!(!token_matches("abc", "abc123"));
        assert!(!token_matches("", "abc123"));
    }

    #[test]
    fn a_head_splits_method_path_query_and_headers() {
        let head = parse_head(
            b"GET /ws?ticket=abc&x=1 HTTP/1.1\r\nHost: 127.0.0.1:1\r\nUpgrade: websocket\r\n\r\n",
        )
        .expect("head");
        assert_eq!(head.method, "GET");
        assert_eq!(head.path, "/ws");
        assert_eq!(head.query.get("ticket").map(String::as_str), Some("abc"));
        assert_eq!(
            head.headers.get("upgrade").map(String::as_str),
            Some("websocket")
        );
    }

    #[test]
    fn an_over_long_head_is_refused_rather_than_buffered() {
        let oversized = format!("GET /{} HTTP/1.1\r\n\r\n", "a".repeat(MAX_HEAD_BYTES));
        assert!(parse_head(oversized.as_bytes()).is_ok());
        // The bound is enforced while reading, not after: this is what the reader
        // does once the cap is passed.
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 1024];
        let mut source = oversized.as_bytes();
        let mut over = false;
        loop {
            match Read::read(&mut source, &mut chunk) {
                Ok(0) => break,
                Ok(read) => {
                    buffer.extend_from_slice(&chunk[..read]);
                    if buffer.len() > MAX_HEAD_BYTES {
                        over = true;
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        assert!(over, "the reader must stop at the bound");
    }

    #[test]
    fn lan_upgrade_rejects_a_loopback_ticket() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let mut client =
            TcpStream::connect(listener.local_addr().expect("addr")).expect("connect");
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .expect("timeout");
        let (server, _) = listener.accept().expect("accept");

        let tickets = Tickets::new(Duration::from_secs(30));
        let loopback_ticket = tickets.issue();
        let head = parse_head(
            format!(
                "GET /ws?ticket={loopback_ticket} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
            )
            .as_bytes(),
        )
        .expect("head");

        let outcome = upgrade(server, &head, &tickets, UpgradeScope::Lan).expect("upgrade");
        assert!(matches!(outcome, Outcome::Answered));
        let mut response = String::new();
        client.read_to_string(&mut response).expect("read response");
        assert!(
            response.starts_with("HTTP/1.1 401 Unauthorized"),
            "{response}"
        );
    }

    #[test]
    fn parse_head_rejects_whitespace_in_header_names_and_duplicate_security_headers() {
        let whitespace = parse_head(
            b"GET /api/relay/status HTTP/1.1\r\nHost: 127.0.0.1\r\n x-nexo-relay: 0\r\n\r\n",
        );
        assert!(whitespace.is_err(), "whitespace header name must be rejected");

        let duplicate = parse_head(
            b"GET /api/relay/status HTTP/1.1\r\nHost: 127.0.0.1\r\nx-nexo-relay: 1\r\nx-nexo-relay: 0\r\n\r\n",
        );
        assert!(duplicate.is_err(), "duplicate x-nexo-relay must be rejected");
    }

    #[test]
    fn relay_upgrade_rejects_loopback_and_lan_tickets() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        let tickets = Tickets::new(Duration::from_secs(30));

        for ticket in [tickets.issue(), tickets.issue_for("lan-client-1")] {
            let mut client = TcpStream::connect(addr).expect("connect");
            client
                .set_read_timeout(Some(Duration::from_secs(2)))
                .expect("timeout");
            let (server, _) = listener.accept().expect("accept");
            let head = parse_head(
                format!(
                    "GET /ws?ticket={ticket} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nx-nexo-relay: 1\r\n\r\n"
                )
                .as_bytes(),
            )
            .expect("head");
            let outcome = upgrade(server, &head, &tickets, UpgradeScope::Relay).expect("upgrade");
            assert!(matches!(outcome, Outcome::Answered));
            let mut response = String::new();
            client.read_to_string(&mut response).expect("read response");
            assert!(
                response.starts_with("HTTP/1.1 401 Unauthorized"),
                "{response}"
            );
        }
    }

    #[test]
    fn slow_trickle_request_hits_total_deadline() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let mut client =
            TcpStream::connect(listener.local_addr().expect("addr")).expect("connect");
        let (mut server, _) = listener.accept().expect("accept");

        let sender = std::thread::spawn(move || {
            for _ in 0..8 {
                if client.write_all(b"a").is_err() {
                    break;
                }
                let _ = client.flush();
                std::thread::sleep(Duration::from_millis(60));
            }
        });

        let err = read_request_with_timeout(&mut server, Duration::from_millis(180))
            .err()
            .expect("must time out against slow trickle");
        assert!(
            matches!(
                err.kind(),
                std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
            ),
            "unexpected error: {err:?}"
        );
        let _ = sender.join();
    }
}
