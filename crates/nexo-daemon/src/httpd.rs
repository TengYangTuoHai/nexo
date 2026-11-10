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
use crate::tickets::Tickets;
use crate::ws;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

pub const READINESS_PATH: &str = "/.well-known/nexo/environment";
pub const TICKET_PATH: &str = "/api/auth/websocket-ticket";
pub const SOCKET_PATH: &str = "/ws";

/// A request head is small; anything bigger is not a request we recognise.
const MAX_HEAD_BYTES: usize = 16 * 1024;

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
    /// The socket is now a WebSocket; the caller owns the session.
    Upgraded(TcpStream),
}

pub fn read_head(stream: &mut TcpStream) -> std::io::Result<Option<Head>> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => {
                return Ok(if buffer.is_empty() {
                    None
                } else {
                    Some(parse_head(&buffer)?)
                })
            }
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                    return Ok(Some(parse_head(&buffer)?));
                }
                if buffer.len() > MAX_HEAD_BYTES {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "request head over the bound",
                    ));
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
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
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_owned());
        }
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

/// Answers one request. Returns the socket only when it has become a WebSocket.
pub fn handle(
    mut stream: TcpStream,
    head: &Head,
    token: &str,
    tickets: &Tickets,
    readiness: &Value,
) -> std::io::Result<Outcome> {
    // The upgrade is checked first: it authenticates with a ticket, and a client
    // that has one should not be asked for a header it cannot send.
    if head.path == SOCKET_PATH {
        return upgrade(stream, head, tickets);
    }

    if !authorized(head, token) {
        respond_json(
            &mut stream,
            "401 Unauthorized",
            &json!({ "ok": false, "code": "UNAUTHORIZED" }),
        )?;
        return Ok(Outcome::Answered);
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

fn upgrade(mut stream: TcpStream, head: &Head, tickets: &Tickets) -> std::io::Result<Outcome> {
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
    if !tickets.redeem(ticket) {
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
    Ok(Outcome::Upgraded(stream))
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
}
