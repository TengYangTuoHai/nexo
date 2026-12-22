//! The daemon's loopback control plane, from the CLI's side.
//!
//! Readiness and the LAN admin routes share one authenticated HTTP plane, and the
//! master token that opens it lives in the state directory. `nexo-daemon lan` and
//! `nexo-daemon pair` use this module so a daemon-only machine — an SSH host, WSL,
//! a server with no window — can drive those routes without the GUI, a second copy
//! of the LAN state, or a client that speaks the wire protocol.
//!
//! The endpoint is loopback by construction: the daemon writes the descriptor
//! from its own `127.0.0.1` bind. A descriptor that names another address is a
//! broken state directory, not a remote environment.

use serde_json::Value;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const IO_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_RESPONSE_BYTES: usize = 64 * 1024;

/// One answer from the control plane.
pub struct Reply {
    pub status: u16,
    pub body: Value,
}

/// Why the daemon could not be asked.
#[derive(Debug)]
pub enum Error {
    /// No descriptor exists in the state directory.
    NoDescriptor,
    /// A descriptor exists, but its endpoint did not answer.
    Unreachable,
    /// The answer was not one this API can produce.
    Invalid(String),
}

/// Sends one JSON request to the running daemon's loopback API.
///
/// The caller decides what a non-2xx status means; this only distinguishes an
/// absent daemon, an endpoint that stopped answering, and a malformed answer.
pub fn request(
    state_dir: &Path,
    method: &str,
    path: &str,
    body: Option<&Value>,
) -> Result<Reply, Error> {
    let descriptor = crate::instance::read_descriptor(state_dir).ok_or(Error::NoDescriptor)?;
    let endpoint = descriptor
        .get("endpoint")
        .and_then(Value::as_str)
        .ok_or_else(|| Error::Invalid("the daemon descriptor has no endpoint".to_owned()))?;
    let address: SocketAddr = endpoint.parse().map_err(|_| {
        Error::Invalid(format!(
            "the daemon descriptor names an invalid endpoint: {endpoint}"
        ))
    })?;
    if !address.ip().is_loopback() {
        return Err(Error::Invalid(format!(
            "the daemon descriptor names a non-loopback endpoint: {endpoint}"
        )));
    }
    let token = std::fs::read_to_string(state_dir.join(crate::instance::TOKEN_FILE))
        .map_err(|error| Error::Invalid(format!("could not read the daemon token: {error}")))?;
    let token = token.trim();
    if token.is_empty() {
        return Err(Error::Invalid("the daemon token file is empty".to_owned()));
    }

    let payload = body.map(Value::to_string).unwrap_or_default();
    let mut stream =
        TcpStream::connect_timeout(&address, CONNECT_TIMEOUT).map_err(|_| Error::Unreachable)?;
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
    let request = format!(
        "{method} {path} HTTP/1.1\r\nhost: {address}\r\nauthorization: Bearer {token}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{payload}",
        payload.len()
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|_| Error::Unreachable)?;
    stream.flush().map_err(|_| Error::Unreachable)?;

    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    while buffer.len() < MAX_RESPONSE_BYTES {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => buffer.extend_from_slice(&chunk[..read]),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
    if buffer.is_empty() {
        return Err(Error::Unreachable);
    }
    let response = String::from_utf8_lossy(&buffer);
    let (head, body) = response
        .split_once("\r\n\r\n")
        .ok_or_else(|| Error::Invalid("the daemon did not answer with HTTP".to_owned()))?;
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| Error::Invalid("the daemon answer has no status".to_owned()))?;
    let body = serde_json::from_str(body)
        .map_err(|error| Error::Invalid(format!("the daemon answer is not JSON: {error}")))?;
    Ok(Reply { status, body })
}
