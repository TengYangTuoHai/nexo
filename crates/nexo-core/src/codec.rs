//! The two codecs a WebSocket handshake needs, so no crypto or codec crate is
//! pulled in for them: base64 and SHA-1, used for `Sec-WebSocket-Accept` and for
//! the key a server sends back.
//!
//! Both sides of the wire share this module — the daemon answers the handshake,
//! the DeepSeek Harness client starts one — so there is one implementation and
//! one set of vectors.

const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/// Computes the `Sec-WebSocket-Accept` value for a client key.
#[must_use]
pub fn accept_key(key: &str) -> String {
    let mut hasher = Sha1::new();
    hasher.update(key.as_bytes());
    hasher.update(WS_GUID.as_bytes());
    b64(&hasher.finalize())
}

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
