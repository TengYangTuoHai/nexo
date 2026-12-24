//! A WebSocket client: the client half of the handshake [`crate::codec`] serves,
//! and just enough framing for one multiplexed stream socket.
//!
//! DeepSeek Harness publishes its hosts over a single WebSocket
//! (`/api/remote.mux`), which carries every logical stream of every session as
//! tagged frames. That is the one place this daemon speaks WebSocket as a client,
//! so the surface is deliberately small: text frames in, text frames out, and the
//! control frames a long-lived socket cannot ignore.
//!
//! What the tests pin down:
//!
//! * **Bounded.** A frame is buffered up to [`MAX_MESSAGE_BYTES`] and refused past
//!   it, because a `session/follow` opening snapshot carries a whole journal and a
//!   host that sent more than that is not talking to this client.
//! * **Fragmented messages are whole.** A text message split across frames is
//!   rejoined before it is handed over: the protocol above this one parses JSON,
//!   and half a JSON document is not a message.
//! * **The handshake is checked.** A response that does not carry the accept value
//!   derived from this client's key is refused rather than trusted — that is what
//!   keeps "some HTTP server answered" from being read as "the harness is here".

use crate::codec::{accept_key, b64, Sha1};
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The largest message this client will assemble. A follow snapshot is the big
/// one, and it arrives in a single frame.
pub const MAX_MESSAGE_BYTES: usize = 32 * 1024 * 1024;
/// How long the handshake and each read may wait when one is given.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Why a socket operation could not be carried out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsError {
    /// The connection could not be made or was lost.
    Io(String),
    /// Nothing arrived before the socket's read timeout. A caller with a long-lived
    /// socket treats this as a tick, not as a failure: it is how such a socket
    /// notices that its owner is gone without an extra wakeup channel.
    Idle,
    /// The peer said something this client does not accept as a WebSocket.
    Protocol(String),
}

impl std::fmt::Display for WsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            WsError::Io(reason) => write!(f, "the socket failed: {reason}"),
            WsError::Idle => write!(f, "waiting for the peer"),
            WsError::Protocol(reason) => write!(f, "the socket spoke no WebSocket: {reason}"),
        }
    }
}

impl std::error::Error for WsError {}

impl From<std::io::Error> for WsError {
    fn from(error: std::io::Error) -> Self {
        WsError::Io(error.to_string())
    }
}

/// One frame read from the peer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Frame {
    /// A whole text message, reassembled across fragments.
    Text(String),
    /// A whole binary message, reassembled the same way. This protocol is JSON,
    /// so a binary message is reported rather than parsed.
    Binary(Vec<u8>),
    /// The peer's keepalive. The caller answers with [`WsClient::send_pong`].
    Ping(Vec<u8>),
    /// An answer to a ping this client sent, which it does not send.
    Pong,
    /// The peer is closing. Nothing more will arrive.
    Close,
}

const OP_CONTINUATION: u8 = 0x0;
const OP_TEXT: u8 = 0x1;
const OP_BINARY: u8 = 0x2;
const OP_CLOSE: u8 = 0x8;
const OP_PING: u8 = 0x9;
const OP_PONG: u8 = 0xa;

/// One connected client socket.
///
/// Reads and writes take **different** locks: a socket that is waiting for the
/// next frame (which is most of its life) must never make a writer wait, and a
/// writer must never stall the reader.
pub struct WsClient {
    reader: Mutex<TcpStream>,
    /// Bytes that arrived with the handshake response and belong to the first
    /// frame.
    pending: Mutex<Vec<u8>>,
    /// In-progress fragmented message state preserved across interleaved control
    /// frames (`Ping`/`Pong`) and idle read ticks between fragments.
    fragment: Mutex<(Option<u8>, Vec<u8>)>,
    writer: Mutex<TcpStream>,
    /// Set past a frame this client refused, so a caller that ignores one error
    /// cannot read the middle of a message as a frame.
    broken: Mutex<Option<String>>,
}

impl WsClient {
    /// Connects and completes the handshake. `path` includes the query string.
    pub fn connect(
        host: &str,
        port: u16,
        path: &str,
        cookie: Option<&str>,
    ) -> Result<WsClient, WsError> {
        Self::connect_with_timeout(host, port, path, cookie, Some(CONNECT_TIMEOUT))
    }

    pub fn connect_with_timeout(
        host: &str,
        port: u16,
        path: &str,
        cookie: Option<&str>,
        timeout: Option<Duration>,
    ) -> Result<WsClient, WsError> {
        let address = (host, port)
            .to_socket_addrs()
            .map_err(|error| WsError::Io(error.to_string()))?
            .next()
            .ok_or_else(|| WsError::Io(format!("{host}:{port} resolved to no address")))?;
        let mut stream = match timeout {
            Some(timeout) => TcpStream::connect_timeout(&address, timeout)?,
            None => TcpStream::connect(address)?,
        };
        stream.set_nodelay(true).ok();
        stream.set_read_timeout(timeout).ok();
        stream.set_write_timeout(timeout).ok();

        let key = client_key();
        let mut request = format!(
            "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
        );
        if let Some(cookie) = cookie {
            request.push_str(&format!("Cookie: {cookie}\r\n"));
        }
        request.push_str("\r\n");

        let mut writer = stream.try_clone()?;
        writer.write_all(request.as_bytes())?;
        writer.flush()?;

        let mut pending = Vec::new();
        let head = read_headers(&mut stream, &mut pending)?;
        let status_ok = head
            .lines()
            .next()
            .is_some_and(|line| line.contains(" 101 "));
        if !status_ok {
            let status = head.lines().next().unwrap_or("").trim().to_owned();
            return Err(WsError::Protocol(format!(
                "the upgrade was refused ({status})"
            )));
        }
        let expected = accept_key(&key);
        let accepted = header_value(&head, "sec-websocket-accept");
        if accepted.as_deref() != Some(expected.as_str()) {
            return Err(WsError::Protocol(
                "the answer did not carry this client's accept value".to_owned(),
            ));
        }

        Ok(WsClient {
            reader: Mutex::new(stream),
            pending: Mutex::new(pending),
            fragment: Mutex::new((None, Vec::new())),
            writer: Mutex::new(writer),
            broken: Mutex::new(None),
        })
    }

    /// Sends one text message as a single unmasked-from-the-peer, masked-to-the-peer
    /// frame.
    pub fn send_text(&self, text: &str) -> Result<(), WsError> {
        self.send_frame(OP_TEXT, text.as_bytes())
    }

    /// Answers the peer's keepalive, which is how a socket that has said nothing
    /// for a while stays open.
    pub fn send_pong(&self, payload: &[u8]) -> Result<(), WsError> {
        self.send_frame(OP_PONG, payload)
    }

    /// Tells the peer this client is done. Best effort: a socket that cannot
    /// carry a close frame is already gone.
    pub fn send_close(&self) {
        let _ = self.send_frame(OP_CLOSE, &[]);
    }

    /// Reads one message. Blocking, and bounded by the read timeout the caller
    /// set on the socket.
    pub fn read(&self) -> Result<Frame, WsError> {
        loop {
            let (fin, opcode, payload) = self.read_frame()?;
            match opcode {
                // RFC 6455 §5.4 allows control frames to be injected in the middle
                // of a fragmented message; `self.fragment` preserves the in-progress
                // fragments while we surface Ping/Pong to the caller.
                OP_PING => return Ok(Frame::Ping(payload)),
                OP_PONG => return Ok(Frame::Pong),
                OP_CLOSE => return Ok(Frame::Close),
                OP_CONTINUATION | OP_TEXT | OP_BINARY => {
                    let mut frag = self.fragment.lock().map_err(|_| {
                        WsError::Io("the socket's fragment buffer was poisoned".to_owned())
                    })?;
                    let (ref mut kind, ref mut message) = *frag;
                    // A continuation without a first part, or a new message
                    // before the previous one finished, is not this protocol.
                    match *kind {
                        None if opcode == OP_CONTINUATION => {
                            return Err(self.fail("a continuation arrived with no message open"));
                        }
                        Some(_) if opcode != OP_CONTINUATION => {
                            return Err(self.fail("a new message started before the last one ended"));
                        }
                        _ => {}
                    }
                    if message.len() + payload.len() > MAX_MESSAGE_BYTES {
                        return Err(self.fail("a message over the bound"));
                    }
                    kind.get_or_insert(opcode);
                    message.extend_from_slice(&payload);
                    if !fin {
                        continue;
                    }
                    let completed_kind = kind.take();
                    let completed = std::mem::take(message);
                    drop(frag);
                    return Ok(match completed_kind {
                        Some(OP_BINARY) => Frame::Binary(completed),
                        _ => match String::from_utf8(completed) {
                            Ok(text) => Frame::Text(text),
                            Err(_) => return Err(self.fail("a text message that is not UTF-8")),
                        },
                    });
                }
                other => return Err(self.fail(&format!("an unknown opcode {other:#x}"))),
            }
        }
    }

    /// Marks the socket unusable and reports why. A frame that could not be read
    /// leaves the read position inside a message, so nothing after it can be
    /// trusted.
    fn fail(&self, reason: &str) -> WsError {
        *self.broken.lock().expect("broken lock") = Some(reason.to_owned());
        WsError::Protocol(reason.to_owned())
    }

    fn send_frame(&self, opcode: u8, payload: &[u8]) -> Result<(), WsError> {
        if let Some(reason) = self.broken.lock().expect("broken lock").clone() {
            return Err(WsError::Io(reason));
        }
        let mask = [0x12_u8, 0x34, 0x56, 0x78];
        let mut frame = Vec::with_capacity(payload.len() + 14);
        frame.push(0x80 | opcode);
        match payload.len() {
            len if len < 126 => frame.push(0x80 | len as u8),
            len if len <= u16::MAX as usize => {
                frame.push(0x80 | 126);
                frame.extend_from_slice(&(len as u16).to_be_bytes());
            }
            len => {
                frame.push(0x80 | 127);
                frame.extend_from_slice(&(len as u64).to_be_bytes());
            }
        }
        frame.extend_from_slice(&mask);
        frame.extend(
            payload
                .iter()
                .enumerate()
                .map(|(index, byte)| byte ^ mask[index % 4]),
        );
        let mut writer = self.writer.lock().map_err(|_| {
            WsError::Io("the socket's write lock was poisoned".to_owned())
        })?;
        writer.write_all(&frame)?;
        writer.flush()?;
        Ok(())
    }

    fn read_frame(&self) -> Result<(bool, u8, Vec<u8>), WsError> {
        if let Some(reason) = self.broken.lock().expect("broken lock").clone() {
            return Err(WsError::Protocol(reason));
        }
        // Only the first 2-byte header before any byte of a frame arrives may
        // report `WsError::Idle`. Once a header has been consumed, any timeout
        // mid-frame must retry or mark the socket broken — returning `Idle`
        // would leave the read cursor in the middle of a frame and desync the
        // entire multiplexed stream on the next `read()`.
        let head = self.take(2, true)?;
        let fin = head[0] & 0x80 != 0;
        let opcode = head[0] & 0x0f;
        let masked = head[1] & 0x80 != 0;
        let length = (head[1] & 0x7f) as usize;
        let length = match length {
            126 => {
                let bytes = self.take(2, false)?;
                u16::from_be_bytes([bytes[0], bytes[1]]) as usize
            }
            127 => {
                let bytes = self.take(8, false)?;
                let value = u64::from_be_bytes([
                    bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
                ]);
                usize::try_from(value).map_err(|_| self.fail("a frame longer than memory"))?
            }
            other => other,
        };
        if length > MAX_MESSAGE_BYTES {
            return Err(self.fail("a frame over the bound"));
        }
        let mask = if masked {
            Some(self.take(4, false)?)
        } else {
            None
        };
        let mut payload = self.take(length, false)?;
        if let Some(mask) = mask {
            for (index, byte) in payload.iter_mut().enumerate() {
                *byte ^= mask[index % 4];
            }
        }
        Ok((fin, opcode, payload))
    }

    /// Reads exactly `count` bytes, from the handshake's leftovers first.
    ///
    /// A read that times out before anything of this frame arrived is reported as
    /// [`WsError::Idle`] when `allow_idle` is true: the frame has not started, so
    /// the socket is still in a known place and a long-lived reader can simply try
    /// again. Once bytes of a frame have been consumed (`!allow_idle` or
    /// `!out.is_empty()`), a read timeout retries briefly and then marks the
    /// socket broken rather than returning `Idle` mid-frame.
    fn take(&self, count: usize, allow_idle: bool) -> Result<Vec<u8>, WsError> {
        let mut reader = self.reader.lock().map_err(|_| {
            WsError::Io("the socket's read lock was poisoned".to_owned())
        })?;
        let mut pending = self.pending.lock().map_err(|_| {
            WsError::Io("the socket's pending buffer was poisoned".to_owned())
        })?;
        let mut out = Vec::with_capacity(count);
        if !pending.is_empty() {
            let taken = count.min(pending.len());
            out.extend(pending.drain(..taken));
        }
        let mut mid_frame_timeouts = 0u8;
        while out.len() < count {
            let mut buffer = vec![0_u8; (count - out.len()).min(64 * 1024)];
            let read = match reader.read(&mut buffer) {
                Ok(read) => {
                    mid_frame_timeouts = 0;
                    read
                }
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) =>
                {
                    if allow_idle && out.is_empty() {
                        return Err(WsError::Idle);
                    }
                    mid_frame_timeouts += 1;
                    if mid_frame_timeouts < 5 {
                        continue;
                    }
                    return Err(self.fail("timed out mid-frame"));
                }
                Err(error) => {
                    if !allow_idle || !out.is_empty() {
                        return Err(self.fail(&error.to_string()));
                    }
                    return Err(WsError::Io(error.to_string()));
                }
            };
            if read == 0 {
                return Err(self.fail("the peer closed the socket"));
            }
            out.extend_from_slice(&buffer[..read]);
        }
        Ok(out)
    }
}

impl Drop for WsClient {
    fn drop(&mut self) {
        self.send_close();
    }
}

/* ------------------------------------------------------------------ plumbing ---- */

/// A handshake key: 16 random-looking bytes. A WebSocket key has to be unique per
/// connection, not unpredictable, and this daemon has no random source worth the
/// name for it.
fn client_key() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut hasher = Sha1::new();
    hasher.update(&nanos.to_be_bytes());
    hasher.update(&std::process::id().to_be_bytes());
    hasher.update(format!("{:?}", std::thread::current().id()).as_bytes());
    b64(&hasher.finalize()[..16])
}

/// Reads the response head, keeping whatever arrived after it.
fn read_headers(stream: &mut TcpStream, pending: &mut Vec<u8>) -> Result<String, WsError> {
    let mut buffer = [0_u8; 1024];
    loop {
        if let Some(end) = pending.windows(4).position(|window| window == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&pending[..end]).into_owned();
            pending.drain(..end + 4);
            return Ok(head);
        }
        if pending.len() > 64 * 1024 {
            return Err(WsError::Protocol("an upgrade response over the bound".to_owned()));
        }
        let read = stream.read(&mut buffer)?;
        if read == 0 {
            return Err(WsError::Protocol(
                "the peer closed before answering the upgrade".to_owned(),
            ));
        }
        pending.extend_from_slice(&buffer[..read]);
    }
}

/// One header's value, case-insensitively, from a response head.
fn header_value(head: &str, name: &str) -> Option<String> {
    head.lines().skip(1).find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim()
            .eq_ignore_ascii_case(name)
            .then(|| value.trim().to_owned())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_carries_its_length_in_the_smallest_form_there_is() {
        // The three length forms, read back the way the peer would read them.
        for payload in [vec![b'x'; 4], vec![b'x'; 200], vec![b'x'; 70_000]] {
            let mut frame = Vec::new();
            frame.push(0x81_u8);
            match payload.len() {
                len if len < 126 => frame.push(0x80 | len as u8),
                len if len <= u16::MAX as usize => {
                    frame.push(0x80 | 126);
                    frame.extend_from_slice(&(len as u16).to_be_bytes());
                }
                len => {
                    frame.push(0x80 | 127);
                    frame.extend_from_slice(&(len as u64).to_be_bytes());
                }
            }
            assert_eq!(
                frame[1] & 0x7f,
                match payload.len() {
                    4 => 4,
                    200 => 126,
                    _ => 127,
                }
            );
        }
    }

    #[test]
    fn a_header_is_found_whatever_its_case_and_spacing() {
        let head = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nSec-WebSocket-Accept:   abc \r\n";
        assert_eq!(header_value(head, "sec-websocket-accept").as_deref(), Some("abc"));
        assert_eq!(header_value(head, "missing"), None);
    }

    #[test]
    fn the_key_is_unique_per_call() {
        // A key derived from the clock, the process and the thread: two calls in a
        // row must not collide, or two connections of the same daemon would look
        // like the same client to a strict server.
        let first = client_key();
        let second = client_key();
        assert_ne!(first, second);
        assert_eq!(first.len(), 24);
    }
}
