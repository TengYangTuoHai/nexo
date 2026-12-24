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
use nexo_core::codec::accept_key;
use std::net::TcpStream;
use std::time::Duration;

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

/// One decoded message. Pong frames are ignored by the reader; pings are
/// returned so the session can answer them from the writer thread instead of
/// writing to the socket concurrently with outbound frames.
pub enum Message {
    Text(String),
    Ping(Vec<u8>),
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
                    return Ok(Some(Message::Ping(payload)));
                }
                OP_PONG => {}
                other => {
                    return Err(protocol_error(format!("unknown opcode {other}")));
                }
            }
        }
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
        if !fin && opcode >= 0x08 {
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
        if opcode >= 0x08 && length > 125 {
            return Err(protocol_error(
                "a control frame payload must be 125 bytes or less",
            ));
        }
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

    /// A pong sent by the writer thread so it never interleaves with outbound
    /// text frames.
    pub fn send_pong(&mut self, payload: &[u8]) -> std::io::Result<()> {
        self.write_frame(OP_PONG, payload)
    }

    pub fn write_frame(&mut self, opcode: u8, payload: &[u8]) -> std::io::Result<()> {
        if opcode >= 0x08 && payload.len() > 125 {
            return Err(protocol_error("refusing to write an over-long control frame"));
        }
        if payload.len() > MAX_FRAME_BYTES {
            return Err(protocol_error("refusing to write an over-long frame"));
        }
        let (header, header_len) = encode_server_header(opcode, payload.len());
        write_all_vectored(&mut self.stream, &header[..header_len], payload)?;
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

fn encode_server_header(opcode: u8, length: usize) -> ([u8; 10], usize) {
    let mut out = [0u8; 10];
    out[0] = 0x80 | opcode;
    if length <= 125 {
        out[1] = length as u8;
        (out, 2)
    } else if length <= u16::MAX as usize {
        out[1] = 126;
        out[2..4].copy_from_slice(&(length as u16).to_be_bytes());
        (out, 4)
    } else {
        out[1] = 127;
        out[2..10].copy_from_slice(&(length as u64).to_be_bytes());
        (out, 10)
    }
}

fn write_all_vectored(
    stream: &mut TcpStream,
    mut header: &[u8],
    mut payload: &[u8],
) -> std::io::Result<()> {
    while !header.is_empty() || !payload.is_empty() {
        let written = if !header.is_empty() && !payload.is_empty() {
            stream.write_vectored(&[
                std::io::IoSlice::new(header),
                std::io::IoSlice::new(payload),
            ])
        } else if !header.is_empty() {
            stream.write(header)
        } else {
            stream.write(payload)
        };
        match written {
            Ok(0) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::WriteZero,
                    "failed to write whole frame",
                ));
            }
            Ok(n) => {
                if n < header.len() {
                    header = &header[n..];
                } else {
                    payload = &payload[n - header.len()..];
                    header = &[];
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn decode_text(payload: &[u8]) -> std::io::Result<String> {
    String::from_utf8(payload.to_vec())
        .map_err(|_| protocol_error("a text frame was not valid UTF-8"))
}

fn parse_close(payload: &[u8]) -> (u16, String) {
    match payload {
        [] => (CLOSE_NORMAL, String::new()),
        [_] => (CLOSE_PROTOCOL_ERROR, String::new()),
        [high, low, reason @ ..] => (
            u16::from_be_bytes([*high, *low]),
            String::from_utf8_lossy(reason).into_owned(),
        ),
    }
}

fn protocol_error(message: impl Into<String>) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, message.into())
}

/* ------------------------------------------------------------ handshake ---- */

/// The 101 response that completes an upgrade.
#[must_use]
pub fn handshake_response(key: &str) -> String {
    format!(
        "HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: {}\r\n\r\n",
        accept_key(key)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let client = TcpStream::connect(listener.local_addr().expect("addr")).expect("connect");
        let (server, _) = listener.accept().expect("accept");
        client
            .set_read_timeout(Some(Duration::from_millis(100)))
            .expect("timeout");
        server
            .set_read_timeout(Some(Duration::from_secs(2)))
            .expect("timeout");
        (client, server)
    }

    fn write_masked_frame(stream: &mut TcpStream, fin: bool, opcode: u8, payload: &[u8]) {
        let mask = [0x12u8, 0x34, 0x56, 0x78];
        let mut frame = Vec::with_capacity(payload.len() + 14);
        frame.push(if fin { 0x80 } else { 0 } | opcode);
        if payload.len() <= 125 {
            frame.push(0x80 | payload.len() as u8);
        } else if payload.len() <= u16::MAX as usize {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&(payload.len() as u16).to_be_bytes());
        } else {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(payload.len() as u64).to_be_bytes());
        }
        frame.extend_from_slice(&mask);
        for (i, b) in payload.iter().enumerate() {
            frame.push(b ^ mask[i % 4]);
        }
        stream.write_all(&frame).expect("write masked frame");
        stream.flush().expect("flush");
    }

    #[test]
    fn a_close_without_a_status_finishes_normally() {
        assert_eq!(super::parse_close(&[]), (super::CLOSE_NORMAL, String::new()));
    }

    #[test]
    fn the_accept_key_matches_the_rfc_worked_example() {
        assert_eq!(
            accept_key("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn control_frame_over_125_bytes_is_rejected() {
        let (mut client, server) = pair();
        let mut ws = Ws::new(server).expect("ws");
        write_masked_frame(&mut client, true, OP_PING, &[0u8; 126]);
        let err = match ws.reader.read() {
            Err(err) => err,
            Ok(_) => panic!("expected error for 126-byte ping"),
        };
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
    }

    #[test]
    fn fragmented_control_frame_is_rejected() {
        let (mut client, server) = pair();
        let mut ws = Ws::new(server).expect("ws");
        write_masked_frame(&mut client, false, OP_PING, b"hi");
        let err = match ws.reader.read() {
            Err(err) => err,
            Ok(_) => panic!("expected error for fragmented ping"),
        };
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
    }

    #[test]
    fn ping_is_returned_instead_of_written_on_reader() {
        let (mut client, server) = pair();
        let mut ws = Ws::new(server).expect("ws");
        write_masked_frame(&mut client, true, OP_PING, b"hello");
        match ws.reader.read().expect("read ping") {
            Some(Message::Ping(payload)) => assert_eq!(payload, b"hello"),
            _ => panic!("expected Message::Ping"),
        }
        // Reader must not have written a pong directly to the socket.
        let mut buf = [0u8; 16];
        let read = client.read(&mut buf);
        assert!(
            matches!(read, Err(ref e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut)),
            "reader wrote directly to socket: {read:?}"
        );
        // Writer thread sends the pong properly.
        ws.writer.send_pong(b"hello").expect("send pong");
        let n = client.read(&mut buf).expect("read pong");
        assert_eq!(&buf[..n], &[0x80 | OP_PONG, 5, b'h', b'e', b'l', b'l', b'o']);
    }

    #[test]
    fn vectored_write_handles_extended_lengths() {
        let (mut client, server) = pair();
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .expect("timeout");
        let mut ws = Ws::new(server).expect("ws");
        let text = "x".repeat(70_000);
        let text_clone = text.clone();
        let writer = std::thread::spawn(move || {
            ws.writer.send_text(&text_clone).expect("send text");
        });
        let mut frame = Vec::new();
        let expected_len = 10 + text.len();
        frame.resize(expected_len, 0);
        client.read_exact(&mut frame).expect("read exact frame");
        writer.join().expect("writer join");
        assert_eq!(frame[0], 0x80 | OP_TEXT);
        assert_eq!(frame[1], 127);
        assert_eq!(
            u64::from_be_bytes(frame[2..10].try_into().expect("len")),
            text.len() as u64
        );
        assert_eq!(&frame[10..], text.as_bytes());
    }
}
