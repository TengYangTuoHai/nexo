//! The pictures a tool result carries: bytes beside the thread, a reference on
//! the wire.
//!
//! A tool that reads a screenshot hands back its pixels whole, and that is the one
//! entity in the transcript that weighs megabytes. Kept inline in a call's details,
//! the same bytes were repeated in every frame that mentioned the call: the
//! snapshot that gates the first paint, the live update that announced it, and the
//! replay a reconnecting window asked for. Here they become files under
//! `<state>/attachments/<thread>/images/`, named by the SHA-256 of their bytes, and
//! the details name the file instead:
//!
//! ```json
//! { "ref": "<64 hex>.bin", "mimeType": "image/png", "bytes": 964321, "width": 1784, "height": 1376 }
//! ```
//!
//! Content addressing is what makes a screenshot read twice cost one file, and
//! keeps a reference stable across the snapshot, the update and the replay. The
//! directory belongs to the thread, so deleting a thread takes its images with it
//! (the service removes that directory when it removes the thread's attachments).
//!
//! Dimensions are read from the image header at extraction time, so a client can
//! draw the placeholder at the right aspect before the bytes arrive. An image whose
//! header this build cannot read simply has no dimensions: the client then draws a
//! placeholder without one rather than guessing.
//!
//! A file written by a commit that then rolls back is left behind — the append
//! failed, and nothing in the row points at it. That is a waste of a file, never a
//! wrong picture: a name is its bytes, so the next write of the same image finds it
//! already there, and deleting the thread's directory takes it with the thread.

use crate::error::StoreError;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

/// The name a reference has: a SHA-256 in hex, then [`REF_SUFFIX`].
const REF_HEX_CHARS: usize = 64;
const REF_SUFFIX: &str = ".bin";
/// Where the files of one thread live, under the state directory.
const ATTACHMENTS: &str = "attachments";
const IMAGES: &str = "images";

/// The directory every stored prompt file and every call image belongs to.
pub fn attachments_root(state_dir: &Path) -> PathBuf {
    state_dir.join(ATTACHMENTS)
}

/// The directory of one thread's attachments. Its component is cleaned, so a
/// thread id can never name a directory outside the root.
pub fn thread_directory(state_dir: &Path, thread_id: &str) -> PathBuf {
    attachments_root(state_dir).join(safe_thread_component(thread_id))
}

/// The directory of one thread's call images.
pub fn images_directory(state_dir: &Path, thread_id: &str) -> PathBuf {
    thread_directory(state_dir, thread_id).join(IMAGES)
}

/// Whether `name` is a reference this module wrote, rather than a path a caller
/// made up. The check is what stands between a request and `<state>/attachments/
/// ../../.ssh/id_rsa`: a reference is exactly 64 hex characters and a suffix.
pub fn is_ref_name(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(REF_SUFFIX) else {
        return false;
    };
    stem.len() == REF_HEX_CHARS && stem.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Writes `bytes` as this thread's image and returns the reference to name it.
///
/// The same bytes written twice reach the same file: a screenshot read again is
/// not a second copy. The write goes through a temporary name in the same
/// directory, so a reader never opens a half-written image.
pub fn store_image(
    state_dir: &Path,
    thread_id: &str,
    bytes: &[u8],
) -> Result<String, std::io::Error> {
    let directory = images_directory(state_dir, thread_id);
    fs::create_dir_all(&directory)?;
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let name = format!("{:x}{REF_SUFFIX}", hasher.finalize());
    let path = directory.join(&name);
    if path.is_file() {
        return Ok(name);
    }
    let staging = directory.join(format!(".{name}.writing"));
    fs::write(&staging, bytes)?;
    match fs::rename(&staging, &path) {
        Ok(()) => Ok(name),
        Err(error) => {
            let _ = fs::remove_file(&staging);
            Err(error)
        }
    }
}

/// The bytes one reference names.
pub fn read_image(state_dir: &Path, thread_id: &str, name: &str) -> Result<Vec<u8>, StoreError> {
    if !is_ref_name(name) {
        return Err(StoreError::Corrupt(format!(
            "{name:?} is not an image reference"
        )));
    }
    let path = images_directory(state_dir, thread_id).join(name);
    fs::read(&path).map_err(|error| StoreError::Io(path.display().to_string(), error))
}

/// Replaces every inline image in one call's details with a reference, and says
/// whether anything changed.
///
/// An image is the shape the agents report: `{ "data": <base64>, "mimeType": … }`
/// inside `details.images`. One whose base64 cannot be decoded, or whose bytes
/// cannot be written, stays inline: a transcript that cannot be stored is worse
/// than a row that is heavy, and the page budget still bounds what a frame holds.
pub fn extract_inline_images(details: &mut Value, state_dir: &Path, thread_id: &str) -> bool {
    let Some(Value::Array(images)) = details.get_mut("images") else {
        return false;
    };
    let mut changed = false;
    for image in images.iter_mut() {
        let Value::Object(fields) = image else { continue };
        if fields.contains_key("ref") {
            continue;
        }
        if !fields.contains_key("mimeType") {
            continue;
        }
        let Some(data) = fields.get("data").and_then(Value::as_str) else {
            continue;
        };
        let Ok(bytes) = BASE64.decode(data) else { continue };
        let Ok(name) = store_image(state_dir, thread_id, &bytes) else {
            continue;
        };
        fields.remove("data");
        fields.insert("ref".to_owned(), Value::String(name));
        fields.insert("bytes".to_owned(), Value::from(bytes.len() as u64));
        if let Some((width, height)) = image_dimensions(&bytes) {
            fields.insert("width".to_owned(), Value::from(width));
            fields.insert("height".to_owned(), Value::from(height));
        }
        changed = true;
    }
    changed
}

/// Rewrites every projection row and log entry that still holds an inline image.
///
/// This is the one-time pass a store written by an older build needs: its rows and
/// its log keep their bytes until they are moved out, and every frame that mentions
/// them stays heavy. It is idempotent — a row already holding references has no
/// `data` to extract — so a pass interrupted halfway simply runs again.
pub fn extract_inline_everywhere(
    connection: &rusqlite::Connection,
    state_dir: &Path,
) -> Result<u64, StoreError> {
    let mut moved = 0u64;
    let mut statement = connection.prepare(
        "SELECT rowid, thread_id, details_json FROM calls \
         WHERE details_json LIKE '%\"data\"%'",
    )?;
    let rows: Vec<(i64, String, String)> = statement
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?
        .collect::<Result<_, _>>()?;
    for (rowid, thread_id, details) in rows {
        let Ok(mut value) = serde_json::from_str::<Value>(&details) else {
            continue;
        };
        if !extract_inline_images(&mut value, state_dir, &thread_id) {
            continue;
        }
        connection.execute(
            "UPDATE calls SET details_json = ?2 WHERE rowid = ?1",
            rusqlite::params![rowid, serde_json::to_string(&value)?],
        )?;
        moved += 1;
    }

    let mut statement = connection.prepare(
        "SELECT seq, payload_json FROM events \
         WHERE kind = 'callUpsert' AND payload_json LIKE '%\"data\"%'",
    )?;
    let rows: Vec<(i64, String)> = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    for (seq, payload) in rows {
        let Ok(mut event) = serde_json::from_str::<nexo_proto::events::ThreadEvent>(&payload) else {
            continue;
        };
        let nexo_proto::events::EventBody::CallUpsert { call } = &mut event.body else {
            continue;
        };
        let Some(details) = call.details.as_mut() else {
            continue;
        };
        if !extract_inline_images(details, state_dir, &event.thread_id) {
            continue;
        }
        connection.execute(
            "UPDATE events SET payload_json = ?2 WHERE seq = ?1",
            rusqlite::params![seq, serde_json::to_string(&event)?],
        )?;
        moved += 1;
    }
    Ok(moved)
}

/// The width and height an image header states, for the formats agents hand back.
///
/// Only the header is read: no decoding, no dependency, and nothing that allocates
/// the image. A format this does not know is `None`, which is a placeholder without
/// an aspect rather than a wrong one.
pub fn image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    png_dimensions(bytes)
        .or_else(|| gif_dimensions(bytes))
        .or_else(|| jpeg_dimensions(bytes))
}

/// The media type an image's own bytes name, for an answer that travels without
/// the details row it came from. `None` for bytes this build does not recognise;
/// the caller then answers with the type the details stated, or refuses.
pub fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if png_dimensions(bytes).is_some() {
        return Some("image/png");
    }
    if gif_dimensions(bytes).is_some() {
        return Some("image/gif");
    }
    if jpeg_dimensions(bytes).is_some() {
        return Some("image/jpeg");
    }
    if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

fn png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    const SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    if bytes.len() < 24 || bytes[..8] != SIGNATURE || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    (width > 0 && height > 0).then_some((width, height))
}

fn gif_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 10 || &bytes[..6] != b"GIF87a" && &bytes[..6] != b"GIF89a" {
        return None;
    }
    let width = u16::from_le_bytes(bytes[6..8].try_into().ok()?) as u32;
    let height = u16::from_le_bytes(bytes[8..10].try_into().ok()?) as u32;
    (width > 0 && height > 0).then_some((width, height))
}

fn jpeg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 4 || bytes[..2] != [0xFF, 0xD8] {
        return None;
    }
    let mut at = 2;
    while at < bytes.len() {
        if bytes[at] != 0xFF {
            at += 1;
            continue;
        }
        // ITU-T T.81 B.1.1.2 allows arbitrary 0xFF fill bytes before any marker.
        while at < bytes.len() && bytes[at] == 0xFF {
            at += 1;
        }
        if at >= bytes.len() {
            return None;
        }
        let marker = bytes[at];
        at += 1;
        // Stuffed zero byte or standalone markers carry no length; SOS/EOI end
        // the header region before any scan data.
        if marker == 0x00 || marker == 0xD8 || (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            continue;
        }
        if marker == 0xDA || marker == 0xD9 {
            return None;
        }
        if at + 2 > bytes.len() {
            return None;
        }
        let length = u16::from_be_bytes([bytes[at], bytes[at + 1]]) as usize;
        if length < 2 {
            return None;
        }
        let is_frame = matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if is_frame {
            // SOFn: length(2), precision(1), height(2), width(2), components(1).
            if at + 7 > bytes.len() {
                return None;
            }
            let height = u16::from_be_bytes([bytes[at + 3], bytes[at + 4]]) as u32;
            let width = u16::from_be_bytes([bytes[at + 5], bytes[at + 6]]) as u32;
            return (width > 0 && height > 0).then_some((width, height));
        }
        if at + length > bytes.len() {
            return None;
        }
        at += length;
    }
    None
}

/// A thread id as a directory name. Cleaned rather than trusted: ids reach the
/// store from the wire, and a component that could climb out of the root would let
/// one thread write into another's directory.
pub fn safe_thread_component(thread_id: &str) -> String {
    let cleaned: String = thread_id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "thread".to_owned()
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scratch(tag: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "nexo-blobs-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("scratch");
        path
    }

    /// A one-pixel PNG: signature, IHDR with 1×1, and nothing else this reads.
    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes
    }

    #[test]
    fn the_same_bytes_are_one_file() {
        let state = scratch("dedupe");
        let bytes = png(10, 20);
        let first = store_image(&state, "t-1", &bytes).expect("store");
        let second = store_image(&state, "t-1", &bytes).expect("store again");
        assert_eq!(first, second);
        assert!(is_ref_name(&first));
        assert_eq!(fs::read(images_directory(&state, "t-1").join(&first)).expect("read"), bytes);
        assert_eq!(read_image(&state, "t-1", &first).expect("read back"), bytes);
        let _ = fs::remove_dir_all(&state);
    }

    #[test]
    fn an_inline_image_becomes_a_reference_with_its_size() {
        let state = scratch("inline");
        let bytes = png(1784, 1376);
        let mut details = json!({
            "images": [{ "data": BASE64.encode(&bytes), "mimeType": "image/png" }],
            "url": "https://example.test",
        });
        assert!(extract_inline_images(&mut details, &state, "t-1"));
        let image = &details["images"][0];
        let name = image["ref"].as_str().expect("a reference");
        assert!(is_ref_name(name));
        assert!(image.get("data").is_none(), "the bytes left the details");
        assert_eq!(image["bytes"], json!(bytes.len()));
        assert_eq!(image["width"], json!(1784));
        assert_eq!(image["height"], json!(1376));
        assert_eq!(details["url"], json!("https://example.test"));
        assert_eq!(read_image(&state, "t-1", name).expect("bytes"), bytes);

        // A second pass has nothing left to move.
        assert!(!extract_inline_images(&mut details, &state, "t-1"));
        let _ = fs::remove_dir_all(&state);
    }

    #[test]
    fn an_image_that_cannot_be_decoded_stays_inline() {
        let state = scratch("undecodable");
        let mut details = json!({ "images": [{ "data": "not base64!", "mimeType": "image/png" }] });
        assert!(!extract_inline_images(&mut details, &state, "t-1"));
        assert_eq!(details["images"][0]["data"], json!("not base64!"));
        let _ = fs::remove_dir_all(&state);
    }

    #[test]
    fn a_reference_is_a_name_and_never_a_path() {
        let state = scratch("traversal");
        let images = images_directory(&state, "t-1");
        fs::create_dir_all(&images).expect("dir");
        let long = format!("{}.bin", "z".repeat(64));
        let short = format!("{}.bin", "a".repeat(63));
        for name in [
            "../../../.ssh/id_rsa",
            "/etc/passwd",
            "abc.bin",
            long.as_str(),
            short.as_str(),
        ] {
            assert!(!is_ref_name(name), "{name} must not be a reference");
            assert!(read_image(&state, "t-1", name).is_err());
        }
        let _ = fs::remove_dir_all(&state);
    }

    #[test]
    fn a_thread_id_never_climbs_out_of_the_attachments_root() {
        assert_eq!(safe_thread_component("../../etc"), "______etc");
        assert_eq!(safe_thread_component("t-1"), "t-1");
        assert_eq!(safe_thread_component(""), "thread");
    }

    #[test]
    fn dimensions_come_from_the_header_of_the_formats_agents_return() {
        assert_eq!(image_dimensions(&png(1784, 1376)), Some((1784, 1376)));
        let gif = b"GIF89a\x40\x01\xf0\x00".to_vec();
        assert_eq!(image_dimensions(&gif), Some((320, 240)));
        let jpeg = [
            0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x02,
            0x58, 0x03, 0x20, 0x03,
        ];
        assert_eq!(image_dimensions(&jpeg), Some((800, 600)));
        let padded_jpeg = [
            0xFF, 0xD8, 0xFF, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xFF, 0xFF, 0xC0, 0x00,
            0x08, 0x08, 0x01, 0xE0, 0x02, 0x80, 0x03,
        ];
        assert_eq!(image_dimensions(&padded_jpeg), Some((640, 480)));
        assert_eq!(image_mime(&padded_jpeg), Some("image/jpeg"));
        assert_eq!(image_dimensions(b"not an image"), None);
    }
}
