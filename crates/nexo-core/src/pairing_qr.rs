//! A pairing link as a QR code picture for the settings window.
//!
//! The daemon prints the same link as a terminal QR (`nexo-daemon pair`); the
//! window draws it so a phone scans the screen instead of typing the code. Both
//! use `qrcodegen`, so the two codes hold the same bytes and only the rendering
//! differs.
//!
//! The modules are black on white with the four-module quiet zone the spec asks
//! for, because a scanner reads the code's ink and not the app's theme. The
//! picture carries its own light ground, so no presenter paints a white card
//! under it and neither value has to be a palette role.

use base64::Engine as _;
use flate2::write::ZlibEncoder;
use flate2::{Compression, Crc};
use qrcodegen::{QrCode, QrCodeEcc};
use std::io::Write;

/// The quiet zone the QR spec asks for, in modules.
const QUIET_ZONE: i32 = 4;

/// `link` as a PNG `data:` URL, with the picture's edge in pixels.
///
/// `max_px` is the box the window has room for: the picture takes the largest
/// whole number of pixels per module that fits, so every module stays square and
/// the code scans without resampling.
pub fn png_data_url(link: &str, max_px: u32) -> Result<(String, u32), String> {
    let code = QrCode::encode_text(link, QrCodeEcc::Medium)
        .map_err(|error| format!("the pairing link does not fit a QR code: {error}"))?;
    let side = code.size() + QUIET_ZONE * 2;
    let scale = (max_px as i32 / side).max(1);
    let pixels = (side * scale) as u32;

    let mut rows: Vec<u8> = Vec::new();
    for y in 0..side {
        let mut row: Vec<u8> = Vec::with_capacity(pixels as usize);
        for x in 0..side {
            let dark = in_code(&code, x - QUIET_ZONE, y - QUIET_ZONE);
            row.extend(std::iter::repeat_n(if dark { 0u8 } else { 255u8 }, scale as usize));
        }
        for _ in 0..scale {
            rows.push(0); // PNG filter type: none
            rows.extend_from_slice(&row);
        }
    }

    let mut png: Vec<u8> = Vec::new();
    png.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
    let mut header: Vec<u8> = Vec::new();
    header.extend_from_slice(&pixels.to_be_bytes());
    header.extend_from_slice(&pixels.to_be_bytes());
    header.extend_from_slice(&[8, 0, 0, 0, 0]); // 8-bit grayscale, no interlace
    write_chunk(&mut png, b"IHDR", &header);

    let mut zlib = ZlibEncoder::new(Vec::new(), Compression::default());
    zlib.write_all(&rows)
        .map_err(|error| format!("could not compress the QR picture: {error}"))?;
    let compressed = zlib
        .finish()
        .map_err(|error| format!("could not compress the QR picture: {error}"))?;
    write_chunk(&mut png, b"IDAT", &compressed);
    write_chunk(&mut png, b"IEND", &[]);

    let encoded = base64::engine::general_purpose::STANDARD.encode(&png);
    Ok((format!("data:image/png;base64,{encoded}"), pixels))
}

fn in_code(code: &QrCode, x: i32, y: i32) -> bool {
    let size = code.size();
    (0..size).contains(&x) && (0..size).contains(&y) && code.get_module(x, y)
}

fn write_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc = Crc::new();
    crc.update(kind);
    crc.update(data);
    out.extend_from_slice(&crc.sum().to_be_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::ZlibDecoder;
    use std::io::Read;

    const LINK: &str = "nexo://pair?relay=https%3A%2F%2Frelay.example.com%3A40443&code=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn decode(url: &str) -> Vec<u8> {
        let payload = url
            .strip_prefix("data:image/png;base64,")
            .expect("a PNG data URL");
        base64::engine::general_purpose::STANDARD
            .decode(payload)
            .expect("base64")
    }

    fn chunk<'a>(png: &'a [u8], kind: &[u8; 4]) -> &'a [u8] {
        let mut at = 8;
        while at + 8 <= png.len() {
            let length = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
            if &png[at + 4..at + 8] == kind {
                return &png[at + 8..at + 8 + length];
            }
            at += 12 + length;
        }
        panic!("no {:?} chunk", std::str::from_utf8(kind).unwrap());
    }

    #[test]
    fn a_pairing_link_becomes_a_square_png_with_its_quiet_zone() {
        let (url, pixels) = png_data_url(LINK, 260).expect("a QR code");
        let png = decode(&url);
        assert_eq!(&png[..8], &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
        let header = chunk(&png, b"IHDR");
        assert_eq!(u32::from_be_bytes(header[0..4].try_into().unwrap()), pixels);
        assert_eq!(u32::from_be_bytes(header[4..8].try_into().unwrap()), pixels);
        assert_eq!(&header[8..], &[8, 0, 0, 0, 0], "8-bit grayscale, no interlace");

        let mut scanlines = Vec::new();
        ZlibDecoder::new(chunk(&png, b"IDAT"))
            .read_to_end(&mut scanlines)
            .expect("a zlib stream");
        assert_eq!(scanlines.len(), (pixels as usize) * (pixels as usize + 1));
        assert!(pixels <= 260, "the picture fits the box it was asked for");

        /* The quiet zone is light all the way round, and the code itself has ink. */
        let row = |index: usize| -> &[u8] {
            let start = index * (pixels as usize + 1);
            &scanlines[start + 1..start + 1 + pixels as usize]
        };
        assert!(row(0).iter().all(|&value| value == 255));
        assert!(row(pixels as usize - 1).iter().all(|&value| value == 255));
        assert!(scanlines.iter().any(|&value| value == 0), "the code has dark modules");
    }

    #[test]
    fn the_same_link_encodes_the_same_picture() {
        let first = png_data_url(LINK, 200).expect("a QR code");
        let second = png_data_url(LINK, 200).expect("a QR code");
        assert_eq!(first, second);
    }

    #[test]
    fn a_link_longer_than_a_qr_code_holds_is_an_error() {
        let error = png_data_url(&"x".repeat(4_000), 200).expect_err("too long");
        assert!(error.contains("does not fit a QR code"), "{error}");
    }
}
