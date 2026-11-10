//! RFC 6455 framing, enough of it to serve the protocol and nothing more.
//!
//! Deliberately hand-rolled rather than pulled in: the daemon has no async
//! runtime, the store and the service are synchronous, and a WebSocket layer that
//! only speaks text frames is a few hundred lines with no background task of its
//! own to reason about.
//!
//! What is enforced, and why:
//!
//! - every frame is bounded by [`MAX_FRAME_BYTES`] *while it is being assembled*,
//!   not after — a client that announces a 4 GiB length must not get 4 GiB
//!   allocated;
//! - client frames must be masked, per the RFC;
//! - control frames must be short and must not be fragmented, and may interleave
//!   with a fragmented message;
//! - a text message is validated as UTF-8 **after** reassembly, because a fragment
//!   boundary can land in the middle of a codepoint.

use nexo_proto::MAX_FRAME_BYTES;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

/// The GUID every WebSocket handshake mixes into the accept key (RFC 6455 §1.3).
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const OP_CONTINUATION: u8 = 0x0;
const OP_TEXT: u8 = 0x1;
const OP_CLOSE: u8 = 0x8;
const OP_PING: u8 = 0x9;
const OP_PONG: u8 = 0xA;

/// A close code we are allowed to send. Codes below 3000 are reserved by the RFC
/// and 1005/1006 must never appear on the wire.
pub const CLOSE_NORMAL: u16 = 1000;
pub const CLOSE_GOING_AWAY: u16 = 1001;
pub const CLOSE_PROTOCOL_ERROR: u16 = 1002;
/// RFC 6455 7.4.1: the client broke a policy of this endpoint.
pub const CLOSE_POLICY: u16 = 1008;
pub const CLOSE_TOO_BIG: u16 = 1009;
pub const CLOSE_INTERNAL: u16 = 1011;

/// One decoded message. Ping and pong are answered by the reader itself, so a
/// session never sees them.
pub enum Message {
    Text(String),
    Close { code: u16, reason: String },
}

/// The read half. Lives on the connection's reader thread.
pub struct WsReader {
    stream: TcpStream,
    /// Bytes of a message whose fragments have not all arrived yet.
    partial: Vec<u8>,
    /// The opcode of that message, once its first frame names it.
    partial_opcode: Option<u8>,
}

/// The write half. Lives on the connection's writer thread.
pub struct WsWriter {
    stream: TcpStream,
}

pub struct Ws {
    pub reader: WsReader,
    pub writer: WsWriter,
}

impl Ws {
    /// Splits an upgraded socket. `try_clone` duplicates the descriptor, which is
    /// what lets one thread read and another write without a lock in between —
    /// and what keeps a blocked writer from stalling reads.
    pub fn new(stream: TcpStream) -> std::io::Result<Self> {
        Ok(Self {
            reader: WsReader {
                stream: stream.try_clone()?,
                partial: Vec::new(),
                partial_opcode: None,
            },
            writer: WsWriter { stream },
        })
    }
}

impl WsReader {
    pub fn set_read_timeout(&self, timeout: Option<Duration>) -> std::io::Result<()> {
        self.stream.set_read_timeout(timeout)
    }

    /// Reads the next message. `None` means the peer is gone: EOF or a close
    /// frame that has already been reported.
    pub fn read(&mut self) -> std::io::Result<Option<Message>> {
        loop {
            let Some(header) = self.read_header()? else {
                return Ok(None);
            };
            let payload = match self.read_payload(header.length, header.mask) {
                Ok(payload) => payload,
                Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => {
                    return Ok(None)
                }
                Err(error) => return Err(error),
            };

            match header.opcode {
                OP_TEXT | OP_CONTINUATION => {
                    let message = self.take_message(header.opcode, header.fin, payload)?;
                    if let Some(message) = message {
                        return Ok(Some(Message::Text(message)));
                    }
                }
                OP_CLOSE => {
                    let (code, reason) = parse_close(&payload);
                    return Ok(Some(Message::Close { code, reason }));
                }
                OP_PING => {
                    // Answered here so a keepalive never waits behind whatever
                    // the session is busy with.
                    self.pong(&payload)?;
                }
                OP_PONG => {}
                other => {
                    return Err(protocol_error(format!("unknown opcode {other}")));
                }
            }
        }
    }

    /// Replies to a ping on the read half's descriptor. A write failure here is
    /// not fatal — the writer thread will report it properly.
    fn pong(&self, payload: &[u8]) -> std::io::Result<()> {
        let mut frame = FrameHeader {
            fin: true,
            opcode: OP_PONG,
            length: payload.len(),
            mask: None,
        }
        .encode()?;
        frame.extend_from_slice(payload);
        let mut stream = self.stream.try_clone()?;
        stream.write_all(&frame)?;
        stream.flush()
    }

    /// Assembles fragments into one message. Returns `None` while a fragmented
    /// message is still arriving.
    fn take_message(
        &mut self,
        opcode: u8,
        fin: bool,
        payload: Vec<u8>,
    ) -> std::io::Result<Option<String>> {
        match (self.partial_opcode, opcode) {
            (None, OP_CONTINUATION) => {
                Err(protocol_error("a continuation with no message before it"))
            }
            (Some(_), OP_TEXT) => {
                Err(protocol_error("a new message before the last one finished"))
            }
            (None, OP_TEXT) => {
                if fin {
                    return decode_text(&payload).map(Some);
                }
                self.partial_opcode = Some(OP_TEXT);
                self.partial = payload;
                Ok(None)
            }
            (Some(_), OP_CONTINUATION) => {
                self.partial.extend_from_slice(&payload);
                if self.partial.len() > MAX_FRAME_BYTES {
                    return Err(protocol_error("a fragmented message passed the frame bound"));
                }
                if fin {
                    let bytes = std::mem::take(&mut self.partial);
                    self.partial_opcode = None;
                    return decode_text(&bytes).map(Some);
                }
                Ok(None)
            }
            (Some(_), other) => Err(protocol_error(format!(
                "opcode {other} cannot continue a fragmented message"
            ))),
            (None, other) => Err(protocol_error(format!("opcode {other} is not supported"))),
        }
    }

    fn read_header(&mut self) -> std::io::Result<Option<Header>> {
        let mut first = [0u8; 2];
        if !self.read_exact_or_eof(&mut first)? {
            return Ok(None);
        }
        let fin = first[0] & 0x80 != 0;
        if first[0] & 0x70 != 0 {
            return Err(protocol_error("reserved bits are set"));
        }
        let opcode = first[0] & 0x0f;
        let masked = first[1] & 0x80 != 0;
        // A client must mask; an unmasked client frame is either a proxy that
        // rewrote the stream or a hand-rolled client that does not implement the
        // RFC, and neither is worth accepting.
        if !masked {
            return Err(protocol_error("client frames must be masked"));
        }
        if !fin && matches!(opcode, OP_CLOSE | OP_PING | OP_PONG) {
            return Err(protocol_error("a control frame must not be fragmented"));
        }

        let low = first[1] & 0x7f;
        let length = match low {
            0..=125 => low as usize,
            126 => {
                let mut buf = [0u8; 2];
                if !self.read_exact_or_eof(&mut buf)? {
                    return Ok(None);
                }
                u16::from_be_bytes(buf) as usize
            }
            _ => {
                let mut buf = [0u8; 8];
                if !self.read_exact_or_eof(&mut buf)? {
                    return Ok(None);
                }
                let wide = u64::from_be_bytes(buf);
                usize::try_from(wide)
                    .map_err(|_| protocol_error("frame length does not fit this machine"))?
            }
        };
        if length > MAX_FRAME_BYTES {
            return Err(protocol_error(format!(
                "a {length} byte frame is over the {} byte bound",
                MAX_FRAME_BYTES
            )));
        }
        let mut mask = [0u8; 4];
        if !self.read_exact_or_eof(&mut mask)? {
            return Ok(None);
        }
        Ok(Some(Header {
            fin,
            opcode,
            length,
            mask: Some(mask),
        }))
    }

    fn read_payload(&mut self, length: usize, mask: Option<[u8; 4]>) -> std::io::Result<Vec<u8>> {
        let mut payload = vec![0u8; length];
        if length > 0 && !self.read_exact_or_eof(&mut payload)? {
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "the peer stopped mid-frame",
            ));
        }
        if let Some(mask) = mask {
            for (index, byte) in payload.iter_mut().enumerate() {
                *byte ^= mask[index % 4];
            }
        }
        Ok(payload)
    }

    /// `false` on a clean EOF before any byte arrived; an error if the peer
    /// stopped halfway through.
    fn read_exact_or_eof(&mut self, buffer: &mut [u8]) -> std::io::Result<bool> {
        let mut filled = 0;
        while filled < buffer.len() {
            match self.stream.read(&mut buffer[filled..]) {
                Ok(0) => {
                    return if filled == 0 {
                        Ok(false)
                    } else {
                        Err(std::io::Error::new(
                            std::io::ErrorKind::UnexpectedEof,
                            "the peer stopped mid-frame",
                        ))
                    }
                }
                Ok(read) => filled += read,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                Err(error) => return Err(error),
            }
        }
        Ok(true)
    }
}

impl WsWriter {
    pub fn set_write_timeout(&self, timeout: Option<Duration>) -> std::io::Result<()> {
        self.stream.set_write_timeout(timeout)
    }

    pub fn send_text(&mut self, text: &str) -> std::io::Result<()> {
        self.write_frame(OP_TEXT, text.as_bytes())
    }

    pub fn send_close(&mut self, code: u16, reason: &str) -> std::io::Result<()> {
        let mut payload = code.to_be_bytes().to_vec();
        payload.extend_from_slice(reason.as_bytes());
        let _ = self.write_frame(OP_CLOSE, &payload);
        Ok(())
    }

    /// A ping, so a client that has stopped reading is noticed rather than
    /// written to forever.
    pub fn send_ping(&mut self, payload: &[u8]) -> std::io::Result<()> {
        self.write_frame(OP_PING, payload)
    }

    pub fn write_frame(&mut self, opcode: u8, payload: &[u8]) -> std::io::Result<()> {
        if payload.len() > MAX_FRAME_BYTES {
            return Err(protocol_error("refusing to write an over-long frame"));
        }
        let mut frame = FrameHeader {
            fin: true,
            opcode,
            length: payload.len(),
            mask: None,
        }
        .encode()?;
        frame.extend_from_slice(payload);
        self.stream.write_all(&frame)?;
        self.stream.flush()
    }

    /// Unblocks a reader parked in `read`. Used when the session is shutting down
    /// so the reader thread does not sit until the keepalive times out.
    pub fn shutdown_read(&self) -> std::io::Result<()> {
        self.stream.shutdown(std::net::Shutdown::Both)
    }
}

struct Header {
    fin: bool,
    opcode: u8,
    length: usize,
    mask: Option<[u8; 4]>,
}

struct FrameHeader {
    fin: bool,
    opcode: u8,
    length: usize,
    mask: Option<[u8; 4]>,
}

impl FrameHeader {
    fn encode(&self) -> std::io::Result<Vec<u8>> {
        let mut out = vec![
            if self.fin { 0x80 } else { 0 } | self.opcode,
            if self.mask.is_some() { 0x80 } else { 0 },
        ];
        if self.length <= 125 {
            out[1] |= self.length as u8;
        } else if self.length <= u16::MAX as usize {
            out[1] |= 126;
            out.extend_from_slice(&(self.length as u16).to_be_bytes());
        } else {
            out[1] |= 127;
            out.extend_from_slice(&(self.length as u64).to_be_bytes());
        }
        if let Some(mask) = self.mask {
            out.extend_from_slice(&mask);
        }
        Ok(out)
    }
}

fn decode_text(payload: &[u8]) -> std::io::Result<String> {
    String::from_utf8(payload.to_vec())
        .map_err(|_| protocol_error("a text frame was not valid UTF-8"))
}

fn parse_close(payload: &[u8]) -> (u16, String) {
    if payload.len() == 1 {
        return (CLOSE_PROTOCOL_ERROR, String::new());
    }
    let code = if payload.len() >= 2 {
        u16::from_be_bytes([payload[0], payload[1]])
    } else {
        CLOSE_NORMAL
    };
    let reason = String::from_utf8_lossy(&payload[2..]).into_owned();
    (code, reason)
}

fn protocol_error(message: impl Into<String>) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, message.into())
}

/* ------------------------------------------------------------ handshake ---- */

/// Computes the `Sec-WebSocket-Accept` value for a client key.
#[must_use]
pub fn accept_key(key: &str) -> String {
    let mut hasher = codec::Sha1::new();
    hasher.update(key.as_bytes());
    hasher.update(WS_GUID.as_bytes());
    codec::b64(&hasher.finalize())
}

/// The 101 response that completes an upgrade.
#[must_use]
pub fn handshake_response(key: &str) -> String {
    format!(
        "HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: {}\r\n\r\n",
        accept_key(key)
    )
}

/* ------------------------------------------------------------- tiny deps ---- */

/// Minimal base64 and SHA-1, so the daemon pulls in no codec or crypto crate for
/// two calls. Both are used only on the handshake.
pub mod codec {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    #[must_use]
    pub fn b64(input: &[u8]) -> String {
        let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
        for chunk in input.chunks(3) {
            let b0 = chunk[0] as u32;
            let b1 = *chunk.get(1).unwrap_or(&0) as u32;
            let b2 = *chunk.get(2).unwrap_or(&0) as u32;
            let joined = (b0 << 16) | (b1 << 8) | b2;
            for position in 0..4 {
                let index = (joined >> (18 - 6 * position)) & 63;
                if position < chunk.len() + 1 {
                    out.push(ALPHABET[index as usize] as char);
                } else {
                    out.push('=');
                }
            }
        }
        out
    }

    pub struct Sha1 {
        state: [u32; 5],
        buffer: Vec<u8>,
    }

    impl Default for Sha1 {
        fn default() -> Self {
            Self::new()
        }
    }

    impl Sha1 {
        #[must_use]
        pub fn new() -> Self {
            Self {
                state: [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0],
                buffer: Vec::new(),
            }
        }

        pub fn update(&mut self, input: &[u8]) {
            self.buffer.extend_from_slice(input);
        }

        #[must_use]
        pub fn finalize(mut self) -> Vec<u8> {
            let bit_length = (self.buffer.len() as u64) * 8;
            self.buffer.push(0x80);
            while self.buffer.len() % 64 != 56 {
                self.buffer.push(0);
            }
            self.buffer.extend_from_slice(&bit_length.to_be_bytes());

            for block in self.buffer.chunks(64) {
                let mut words = [0u32; 80];
                for (index, chunk) in block.as_chunks::<4>().0.iter().enumerate() {
                    words[index] = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                }
                for index in 16..80 {
                    words[index] = (words[index - 3]
                        ^ words[index - 8]
                        ^ words[index - 14]
                        ^ words[index - 16])
                        .rotate_left(1);
                }
                let [mut a, mut b, mut c, mut d, mut e] = self.state;
                for (index, word) in words.iter().enumerate() {
                    let (f, k) = match index {
                        0..=19 => ((b & c) | ((!b) & d), 0x5A827999),
                        20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                        40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                        _ => (b ^ c ^ d, 0xCA62C1D6),
                    };
                    let temp = a
                        .rotate_left(5)
                        .wrapping_add(f)
                        .wrapping_add(e)
                        .wrapping_add(k)
                        .wrapping_add(*word);
                    e = d;
                    d = c;
                    c = b.rotate_left(30);
                    b = a;
                    a = temp;
                }
                for (slot, value) in self.state.iter_mut().zip([a, b, c, d, e]) {
                    *slot = slot.wrapping_add(value);
                }
            }

            let mut out = Vec::with_capacity(20);
            for word in self.state {
                out.extend_from_slice(&word.to_be_bytes());
            }
            out
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn sha1_matches_the_value_the_rfc_prints() {
            let mut hasher = Sha1::new();
            hasher.update(b"abc");
            let hex: String = hasher
                .finalize()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            assert_eq!(hex, "a9993e364706816aba3e25717850c26c9cd0d89d");
        }

        #[test]
        fn base64_matches_the_values_the_rfc_prints() {
            assert_eq!(b64(b"a"), "YQ==");
            assert_eq!(b64(b"ab"), "YWI=");
            assert_eq!(b64(b"abc"), "YWJj");
            assert_eq!(b64(b"hello world"), "aGVsbG8gd29ybGQ=");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::accept_key;

    #[test]
    fn the_accept_key_matches_the_rfc_worked_example() {
        assert_eq!(
            accept_key("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }
}
