//! The harness offer the daemon last read, kept beside its store.
//!
//! A host that is not running has no catalog to give, and booting one to answer a
//! picker costs seconds. What the last successful read said is a better answer than
//! an empty list, and the live read that follows replaces it — so this is never a
//! claim about now, only a head start. That is also the whole invalidation rule: the
//! answer a picker opens with is revalidated by the same open, and a read that
//! failed leaves the file alone rather than shrinking the picker behind the user's
//! back.
//!
//! One file per state directory, written by the daemon that owns it. It names the
//! program it describes: a daemon pointed at another harness reads no cache at all
//! rather than another program's routes.

use super::Offer;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

/// The file's body: the program it describes, and what that program offered.
#[derive(Serialize, Deserialize)]
struct Kept {
    program: String,
    models: Vec<Value>,
    presets: Value,
}

/// What `program` offered the last time a host answered, or `None` when nothing was
/// kept, the file belongs to another program, or it no longer parses.
#[must_use]
pub fn read(path: &Path, program: &Path) -> Option<Offer> {
    let kept: Kept = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    if kept.program != program.to_string_lossy() {
        return None;
    }
    Some(Offer {
        models: kept.models,
        presets: kept.presets,
    })
}

/// Keeps an offer for the next reader.
///
/// Best effort: a cache that cannot be written only costs the next picker its head
/// start. An offer with no routes is not kept, because one read that answered
/// nothing must not replace what a working host said.
pub fn keep(path: &Path, program: &Path, offer: &Offer) {
    if offer.models.is_empty() {
        return;
    }
    let kept = Kept {
        program: program.to_string_lossy().into_owned(),
        models: offer.models.clone(),
        presets: offer.presets.clone(),
    };
    let Ok(bytes) = serde_json::to_vec(&kept) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // Write-then-rename, so a daemon that dies mid-write leaves the old file rather
    // than a torn one for the next launch to trip over.
    let temporary = path.with_extension("tmp");
    if std::fs::write(&temporary, bytes).is_ok() {
        let _ = std::fs::rename(&temporary, path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    fn scratch(tag: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("nexo-offer-cache-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("a directory");
        path
    }

    fn offer() -> Offer {
        Offer {
            models: vec![json!({ "provider": "magpie", "id": "flash", "name": "Flash" })],
            presets: json!({ "presets": [{ "id": "standard", "isDefault": true }], "selected": null }),
        }
    }

    #[test]
    fn what_was_kept_is_what_the_next_reader_gets() {
        let dir = scratch("round-trip");
        let file = dir.join("harness-offer.json");
        keep(&file, Path::new("/opt/bin/dsh"), &offer());

        let read_back = read(&file, Path::new("/opt/bin/dsh")).expect("a kept offer");
        assert_eq!(read_back.models, offer().models);
        assert_eq!(read_back.presets, offer().presets);
    }

    #[test]
    fn another_programs_routes_are_no_cache_at_all() {
        let dir = scratch("other-program");
        let file = dir.join("harness-offer.json");
        keep(&file, Path::new("/opt/bin/dsh"), &offer());
        assert!(read(&file, Path::new("/usr/local/bin/dsh")).is_none());
    }

    #[test]
    fn a_torn_file_is_no_cache_and_no_panic() {
        let dir = scratch("torn");
        let file = dir.join("harness-offer.json");
        std::fs::write(&file, b"{ not json").expect("a torn file");
        assert!(read(&file, Path::new("/opt/bin/dsh")).is_none());
    }

    #[test]
    fn a_read_that_answered_nothing_does_not_replace_what_was_kept() {
        let dir = scratch("empty");
        let file = dir.join("harness-offer.json");
        keep(&file, Path::new("/opt/bin/dsh"), &offer());

        keep(
            &file,
            Path::new("/opt/bin/dsh"),
            &Offer {
                models: Vec::new(),
                presets: json!({ "presets": [], "selected": null }),
            },
        );

        let read_back = read(&file, Path::new("/opt/bin/dsh")).expect("the earlier offer");
        assert!(!read_back.models.is_empty(), "an empty read emptied the cache");
    }
}
