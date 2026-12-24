//! A JSON file only this device reads.
//!
//! The app's saved SSH machines and their keys are one small object each, and
//! both are secrets: the machine list carries passwords, the key list carries
//! private key text. They are written whole — a reader never sees half of one —
//! and only their owner can open them, inside a directory only their owner can
//! enter.

use crate::platform;
use serde_json::Value;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Publishes `payload` at `path` as a private file in a private directory.
///
/// The bytes go to a temporary file beside it and the rename replaces the old
/// one, so a failure half way through leaves the previous file intact rather
/// than an unreadable one.
pub fn write_json(path: &Path, payload: &Value) -> Result<(), String> {
    if let Some(directory) = path.parent() {
        std::fs::create_dir_all(directory)
            .map_err(|error| format!("could not create {}: {error}", directory.display()))?;
        platform::restrict_dir(directory)
            .map_err(|error| format!("could not protect {}: {error}", directory.display()))?;
    }
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp = path.with_extension(format!("json.tmp.{}.{seq}", std::process::id()));
    let result = (|| {
        let mut options = std::fs::OpenOptions::new();
        options.create(true).write(true).truncate(true);
        platform::private_mode(&mut options, 0o600);
        let mut file = options
            .open(&temp)
            .map_err(|error| format!("could not write {}: {error}", temp.display()))?;
        file.write_all(payload.to_string().as_bytes())
            .map_err(|error| format!("could not write {}: {error}", temp.display()))?;
        std::fs::rename(&temp, path)
            .map_err(|error| format!("could not publish {}: {error}", path.display()))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}
