//! The catalog an agent offered the last time a draft asked, kept beside the store.
//!
//! A draft asks what an agent can run before any thread exists, and for every agent
//! this build has, that question costs a process: a harness host that may not be up,
//! a Pi that takes half a second to open. What it answered last is kept so a picker
//! opens with rows instead of with a spinner, and the live read on the same open is
//! what makes those rows true again — this is never a claim about now, only a head
//! start.
//!
//! One file per agent, written by the daemon that owns it, and the record names the
//! program it describes: a daemon pointed at another binary reads no cache at all
//! rather than another program's routes. Nothing here is a fallback for an agent that
//! failed — a read that answered nothing is not kept, so a broken profile cannot
//! shrink a picker the way it would if the last good answer were replaced.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// What an agent offers a thread that does not exist yet.
#[derive(Debug, Clone, PartialEq)]
pub struct Catalog {
    /// The picker's rows, in the wire shape an agent's report has.
    pub models: Vec<Value>,
    /// The compositions an agent can build a session from, in the shape its own
    /// roster report uses. `None` for an agent whose threads are not composed; an
    /// agent added later decides this at the one place it answers, and everything
    /// else — the file, the cache-only read — already handles both.
    pub presets: Option<Value>,
}

/// The file's body: the program it describes, and what that program offered.
#[derive(Serialize, Deserialize)]
struct Kept {
    program: String,
    models: Vec<Value>,
    /// Absent from a file an agent that composes nothing wrote, and from one an
    /// older build kept.
    #[serde(default)]
    presets: Option<Value>,
}

/// What `program` offered the last time a live read succeeded, or `None` when
/// nothing was kept, the file belongs to another program, or it no longer parses.
#[must_use]
pub fn read(path: &Path, program: &Path) -> Option<Catalog> {
    let kept: Kept = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    if kept.program != program.to_string_lossy() {
        return None;
    }
    Some(Catalog {
        models: kept.models,
        presets: kept.presets,
    })
}

/// Keeps a live answer for the next reader.
///
/// Best effort: a cache that cannot be written only costs the next picker its head
/// start. An answer with no rows is not kept, because one read that answered nothing
/// must not replace what a working agent said.
pub fn keep(path: &Path, program: &Path, catalog: &Catalog) {
    if catalog.models.is_empty() {
        return;
    }
    let kept = Kept {
        program: program.to_string_lossy().into_owned(),
        models: catalog.models.clone(),
        presets: catalog.presets.clone(),
    };
    let Ok(bytes) = serde_json::to_vec(&kept) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // Write-then-rename through a unique temporary file, so concurrent probes
    // for the same agent cannot truncate each other's temp file mid-rename and
    // a daemon that dies mid-write leaves the old file intact.
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("agent-catalog");
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temporary = path.with_file_name(format!("{file_name}.{}.{seq}.tmp", std::process::id()));
    if std::fs::write(&temporary, bytes).is_ok() {
        if std::fs::rename(&temporary, path).is_err() {
            let _ = std::fs::remove_file(&temporary);
        }
    } else {
        let _ = std::fs::remove_file(&temporary);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    fn scratch(tag: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("nexo-catalog-cache-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("a directory");
        path
    }

    fn catalog(presets: Option<Value>) -> Catalog {
        Catalog {
            models: vec![json!({ "provider": "magpie", "id": "flash", "name": "Flash" })],
            presets,
        }
    }

    #[test]
    fn what_was_kept_is_what_the_next_reader_gets() {
        let dir = scratch("round-trip");
        let file = dir.join("agent-catalog-dsh.json");
        let kept = catalog(Some(json!({ "presets": [{ "id": "standard" }], "selected": null })));
        keep(&file, Path::new("/opt/bin/dsh"), &kept);

        let read_back = read(&file, Path::new("/opt/bin/dsh")).expect("a kept catalog");
        assert_eq!(read_back, kept);
    }

    #[test]
    fn an_agent_that_composes_nothing_is_kept_without_a_roster() {
        let dir = scratch("plain");
        let file = dir.join("agent-catalog-pi.json");
        keep(&file, Path::new("/opt/bin/pi"), &catalog(None));

        let read_back = read(&file, Path::new("/opt/bin/pi")).expect("a kept catalog");
        assert_eq!(read_back.presets, None);
        assert!(!read_back.models.is_empty());
    }

    #[test]
    fn another_programs_routes_are_no_cache_at_all() {
        let dir = scratch("other-program");
        let file = dir.join("agent-catalog-pi.json");
        keep(&file, Path::new("/opt/bin/pi"), &catalog(None));
        assert!(read(&file, Path::new("/usr/local/bin/pi")).is_none());
    }

    #[test]
    fn a_torn_file_is_no_cache_and_no_panic() {
        let dir = scratch("torn");
        let file = dir.join("agent-catalog-pi.json");
        std::fs::write(&file, b"{ not json").expect("a torn file");
        assert!(read(&file, Path::new("/opt/bin/pi")).is_none());
    }

    #[test]
    fn a_read_that_answered_nothing_does_not_replace_what_was_kept() {
        let dir = scratch("empty");
        let file = dir.join("agent-catalog-pi.json");
        keep(&file, Path::new("/opt/bin/pi"), &catalog(None));

        keep(
            &file,
            Path::new("/opt/bin/pi"),
            &Catalog {
                models: Vec::new(),
                presets: None,
            },
        );

        let read_back = read(&file, Path::new("/opt/bin/pi")).expect("the earlier catalog");
        assert!(!read_back.models.is_empty(), "an empty read emptied the cache");
    }

    #[test]
    fn concurrent_keeps_never_leave_a_torn_cache() {
        let dir = scratch("concurrent");
        let file = dir.join("agent-catalog-pi.json");
        let program = Path::new("/opt/bin/pi");
        keep(&file, program, &catalog(None));

        std::thread::scope(|scope| {
            for writer in 0..6 {
                let file = file.clone();
                scope.spawn(move || {
                    for iter in 0..40 {
                        let entry = Catalog {
                            models: vec![json!({
                                "provider": "magpie",
                                "id": format!("m-{writer}-{iter}"),
                                "name": format!("Model {writer}-{iter}"),
                            })],
                            presets: None,
                        };
                        keep(&file, Path::new("/opt/bin/pi"), &entry);
                        assert!(
                            read(&file, Path::new("/opt/bin/pi")).is_some(),
                            "concurrent write tore the cache file"
                        );
                    }
                });
            }
        });
    }
}
