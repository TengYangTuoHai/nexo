//! A plain HTTP/1.1 client, for the one server this daemon talks to over HTTP:
//! a DeepSeek Harness host on loopback.
//!
//! What it supports is what that host answers: `GET` with the launch token,
//! `POST` with a JSON envelope, a cookie, and responses framed by
//! `Content-Length` or `Transfer-Encoding: chunked`. No TLS and no proxy: the
//! host binds a local interface and publishes an `http://` address, and this
//! daemon only ever connects to that literal.
//!
//! One connection per request, closed after it (`Connection: close`). The cost is
//! a loopback connect, which is smaller than the bookkeeping a pool would need
//! here, and it keeps the failure story simple: a request either completed or it
//! did not, with nothing to reuse afterwards.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

/// The largest response body this client will read.
pub const MAX_BODY_BYTES: usize = 32 * 1024 * 1024;
/// How long a connect and each read/write may take.
pub const TIMEOUT: Duration = Duration::from_secs(30);
/// Bound on one chunk-size header line (`<hex>[;ext]\r\n`).
const MAX_CHUNK_LINE_BYTES: usize = 64;
/// Maximum HTTP redirects followed by `Http::get`.
const MAX_REDIRECTS: usize = 8;

/// One HTTP endpoint: an address and, when it has one, a cookie.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Http {
    host: String,
    port: u16,
    /// `name=value`, as the launch-token exchange minted it.
    cookie: Option<String>,
}

/// A response, as much of it as this daemon reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Response {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Response {
    /// One header's value, case-insensitively.
    #[must_use]
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

/// Why a request could not be carried out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HttpError {
    Io(String),
    /// The server answered something this client does not read as HTTP.
    Protocol(String),
    /// A status this caller does not accept.
    Status {
        status: u16,
        body: String,
    },
}

impl std::fmt::Display for HttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HttpError::Io(reason) => write!(f, "the request failed: {reason}"),
            HttpError::Protocol(reason) => write!(f, "the answer was not HTTP: {reason}"),
            HttpError::Status { status, body } => {
                write!(f, "the host answered {status}: {body}")
            }
        }
    }
}

impl std::error::Error for HttpError {}

impl From<std::io::Error> for HttpError {
    fn from(error: std::io::Error) -> Self {
        HttpError::Io(error.to_string())
    }
}

impl Http {
    /// Parses the `http://host:port` root a host publishes.
    pub fn parse(root: &str) -> Result<Http, HttpError> {
        let rest = root.strip_prefix("http://").ok_or_else(|| {
            HttpError::Protocol(format!("{root} is not an http:// address"))
        })?;
        let authority = rest.split('/').next().unwrap_or(rest);
        let (host, port) = if let Some(after_open) = authority.strip_prefix('[') {
            let Some((ipv6, tail)) = after_open.split_once(']') else {
                return Err(HttpError::Protocol(format!(
                    "{authority} has an unclosed IPv6 host"
                )));
            };
            let port = if tail.is_empty() {
                80
            } else if let Some(port_text) = tail.strip_prefix(':') {
                port_text.parse::<u16>().map_err(|_| {
                    HttpError::Protocol(format!("{authority} has no port this client reads"))
                })?
            } else {
                return Err(HttpError::Protocol(format!(
                    "{authority} has an invalid IPv6 authority"
                )));
            };
            (ipv6.to_owned(), port)
        } else {
            match authority.rsplit_once(':') {
                Some((host, port)) => (
                    host.to_owned(),
                    port.parse::<u16>().map_err(|_| {
                        HttpError::Protocol(format!("{authority} has no port this client reads"))
                    })?,
                ),
                // 80 is the scheme's own default; a harness always publishes a port.
                None => (authority.to_owned(), 80),
            }
        };
        if host.is_empty() {
            return Err(HttpError::Protocol(format!("{root} has an empty host")));
        }
        Ok(Http {
            host,
            port,
            cookie: None,
        })
    }

    #[must_use]
    pub fn host(&self) -> &str {
        &self.host
    }

    #[must_use]
    pub fn port(&self) -> u16 {
        self.port
    }

    #[must_use]
    pub fn with_cookie(mut self, cookie: Option<String>) -> Http {
        self.cookie = cookie;
        self
    }

    /// `GET path`, answered with whatever status the server chose. The
    /// launch-token exchange is a 303 and that is the answer, not an error.
    pub fn get(&self, path: &str, follow_redirects: bool) -> Result<Response, HttpError> {
        let mut response = self.send("GET", path, None, "text/html")?;
        if follow_redirects {
            let mut hops = 0usize;
            while matches!(response.status, 301 | 302 | 303 | 307 | 308) {
                let Some(location) = response.header("location").map(str::to_owned) else {
                    break;
                };
                if hops >= MAX_REDIRECTS {
                    return Err(HttpError::Protocol("too many redirects".to_owned()));
                }
                hops += 1;
                let path = location
                    .split_once("://")
                    .map(|(_, rest)| format!("/{}", rest.split_once('/').map_or("", |(_, p)| p)))
                    .unwrap_or(location);
                response = self.send("GET", &path, None, "text/html")?;
            }
        }
        Ok(response)
    }

    /// `POST path` with a JSON body, and the answer's status and body.
    pub fn post_json(&self, path: &str, body: &str) -> Result<Response, HttpError> {
        self.send("POST", path, Some(body), "application/json")
    }

    fn send(
        &self,
        method: &str,
        path: &str,
        body: Option<&str>,
        content_type: &str,
    ) -> Result<Response, HttpError> {
        let address = (self.host.as_str(), self.port)
            .to_socket_addrs()
            .map_err(|error| HttpError::Io(error.to_string()))?
            .next()
            .ok_or_else(|| {
                HttpError::Io(format!("{}:{} resolved to no address", self.host, self.port))
            })?;
        let mut stream = TcpStream::connect_timeout(&address, TIMEOUT)?;
        stream.set_nodelay(true).ok();
        stream.set_read_timeout(Some(TIMEOUT)).ok();
        stream.set_write_timeout(Some(TIMEOUT)).ok();

        let body = body.unwrap_or("");
        let host_header = if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        };
        let mut request = format!(
            "{method} {path} HTTP/1.1\r\nHost: {host_header}\r\nConnection: close\r\nAccept: */*\r\n",
        );
        if let Some(cookie) = &self.cookie {
            request.push_str(&format!("Cookie: {cookie}\r\n"));
        }
        if method != "GET" {
            request.push_str(&format!(
                "Content-Type: {content_type}\r\nContent-Length: {}\r\n",
                body.len()
            ));
        }
        request.push_str("\r\n");
        request.push_str(body);
        stream.write_all(request.as_bytes())?;
        stream.flush()?;

        read_response(&mut stream)
    }
}

/* ------------------------------------------------------------------ reading ---- */

fn read_response(stream: &mut TcpStream) -> Result<Response, HttpError> {
    let mut buffer: Vec<u8> = Vec::new();
    let head_end = loop {
        if let Some(end) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            break end;
        }
        if buffer.len() > 64 * 1024 {
            return Err(HttpError::Protocol("a response head over the bound".to_owned()));
        }
        read_more(stream, &mut buffer)?;
    };
    let head = String::from_utf8_lossy(&buffer[..head_end]).into_owned();
    let rest = buffer.split_off(head_end + 4);

    let mut lines = head.lines();
    let status_line = lines
        .next()
        .ok_or_else(|| HttpError::Protocol("an empty response".to_owned()))?;
    let mut parts = status_line.split_whitespace();
    let _version = parts.next();
    let status = parts
        .next()
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| HttpError::Protocol(format!("no status in {status_line:?}")))?;

    let mut headers = Vec::new();
    for line in lines {
        if let Some((key, value)) = line.split_once(':') {
            headers.push((key.trim().to_owned(), value.trim().to_owned()));
        }
    }
    let header = |name: &str| -> Option<String> {
        headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.clone())
    };

    let body = if header("transfer-encoding")
        .is_some_and(|value| value.eq_ignore_ascii_case("chunked"))
    {
        let mut pending = rest;
        read_chunked(stream, &mut pending)?
    } else if let Some(length) = header("content-length").and_then(|value| value.parse::<usize>().ok())
    {
        if length > MAX_BODY_BYTES {
            return Err(HttpError::Protocol("a body over the bound".to_owned()));
        }
        let mut body = rest;
        while body.len() < length {
            read_more(stream, &mut body)?;
        }
        body.truncate(length);
        body
    } else {
        // No framing at all: the connection closing is the end of the body.
        let mut body = rest;
        while body.len() <= MAX_BODY_BYTES {
            let mut chunk = [0_u8; 8192];
            match stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(read) => body.extend_from_slice(&chunk[..read]),
                Err(error) => return Err(HttpError::Io(error.to_string())),
            }
        }
        body
    };

    Ok(Response {
        status,
        headers,
        body,
    })
}

/// Reads chunked framing into one body.
fn read_chunked<R: Read>(stream: &mut R, pending: &mut Vec<u8>) -> Result<Vec<u8>, HttpError> {
    let mut body = Vec::new();
    loop {
        let line_end = loop {
            if let Some(end) = pending.windows(2).position(|window| window == b"\r\n") {
                if end > MAX_CHUNK_LINE_BYTES {
                    return Err(HttpError::Protocol(
                        "a chunk header over the bound".to_owned(),
                    ));
                }
                break end;
            }
            if pending.len() > MAX_CHUNK_LINE_BYTES {
                return Err(HttpError::Protocol(
                    "a chunk header over the bound".to_owned(),
                ));
            }
            read_more(stream, pending)?;
        };
        let header = String::from_utf8_lossy(&pending[..line_end]).into_owned();
        pending.drain(..line_end + 2);
        let size_text = header.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16)
            .map_err(|_| HttpError::Protocol(format!("no chunk size in {header:?}")))?;
        if size == 0 {
            return Ok(body);
        }
        let next_len = body
            .len()
            .checked_add(size)
            .ok_or_else(|| HttpError::Protocol("a body over the bound".to_owned()))?;
        if next_len > MAX_BODY_BYTES {
            return Err(HttpError::Protocol("a body over the bound".to_owned()));
        }
        let needed = size
            .checked_add(2)
            .ok_or_else(|| HttpError::Protocol("a body over the bound".to_owned()))?;
        while pending.len() < needed {
            read_more(stream, pending)?;
        }
        body.extend_from_slice(&pending[..size]);
        pending.drain(..needed);
    }
}

fn read_more<R: Read>(stream: &mut R, into: &mut Vec<u8>) -> Result<(), HttpError> {
    let mut chunk = [0_u8; 8192];
    let read = stream.read(&mut chunk)?;
    if read == 0 {
        return Err(HttpError::Protocol("the server closed mid-response".to_owned()));
    }
    into.extend_from_slice(&chunk[..read]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(head: &str) -> Response {
        // The reader is exercised through a real socket in the host tests; these
        // pin the parsing rules that do not need one.
        let end = head.find("\r\n\r\n").expect("a head");
        let mut lines = head[..end].lines();
        let status_line = lines.next().unwrap();
        let status = status_line
            .split_whitespace()
            .nth(1)
            .and_then(|code| code.parse().ok())
            .unwrap();
        let headers = lines
            .filter_map(|line| line.split_once(':'))
            .map(|(key, value)| (key.trim().to_owned(), value.trim().to_owned()))
            .collect();
        Response {
            status,
            headers,
            body: head.as_bytes()[end + 4..].to_vec(),
        }
    }

    #[test]
    fn an_address_is_read_with_its_port() {
        assert_eq!(
            Http::parse("http://127.0.0.1:51234").expect("parse"),
            Http {
                host: "127.0.0.1".to_owned(),
                port: 51234,
                cookie: None,
            }
        );
        assert_eq!(
            Http::parse("http://[::1]:51234").expect("parse ipv6 with port"),
            Http {
                host: "::1".to_owned(),
                port: 51234,
                cookie: None,
            }
        );
        assert_eq!(
            Http::parse("http://[::1]").expect("parse ipv6 default port"),
            Http {
                host: "::1".to_owned(),
                port: 80,
                cookie: None,
            }
        );
        assert!(Http::parse("https://example.com").is_err());
    }

    #[test]
    fn read_chunked_rejects_overflow_and_overlong_chunk_header() {
        let overflow = format!("1\r\na\r\n{:x}\r\n", usize::MAX);
        let mut cursor = std::io::Cursor::new(overflow.as_bytes());
        let mut pending = Vec::new();
        let err = read_chunked(&mut cursor, &mut pending).expect_err("must reject overflow");
        assert!(matches!(err, HttpError::Protocol(_)), "{err:?}");

        let overlong = vec![b'a'; MAX_CHUNK_LINE_BYTES + 16];
        let mut cursor = std::io::Cursor::new(overlong.as_slice());
        let mut pending = Vec::new();
        let err = read_chunked(&mut cursor, &mut pending).expect_err("must cap chunk header");
        assert!(matches!(err, HttpError::Protocol(_)), "{err:?}");
    }

    #[test]
    fn get_caps_cyclic_redirects() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        let server = std::thread::spawn(move || {
            for _ in 0..=MAX_REDIRECTS {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut req = [0u8; 512];
                let _ = stream.read(&mut req);
                let _ = stream.write_all(
                    b"HTTP/1.1 302 Found\r\nLocation: /loop\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
            }
        });
        let client = Http::parse(&format!("http://{addr}")).expect("parse");
        let err = client
            .get("/loop", true)
            .expect_err("cyclic redirect must fail");
        assert!(
            matches!(err, HttpError::Protocol(ref msg) if msg.contains("too many redirects")),
            "{err:?}"
        );
        let _ = server.join();
    }

    #[test]
    fn a_header_is_found_whatever_its_case() {
        let response = parse("HTTP/1.1 303 See Other\r\nset-cookie: a=1\r\nLocation: /u\r\n\r\n");
        assert_eq!(response.status, 303);
        assert_eq!(response.header("SET-COOKIE"), Some("a=1"));
        assert_eq!(response.header("location"), Some("/u"));
        assert_eq!(response.header("missing"), None);
    }
}
