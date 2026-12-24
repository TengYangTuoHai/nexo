//! The filesystem walk and the `(size, mtime)` scan cache. A scan reads only
//! files whose mtime is near the window, parses them line by line, and reuses
//! the cached records for files that have not grown since the last scan — the
//! same shape as T3's `UsageService`, minus its resume-offset optimisation,
//! which a full re-read of a changed file keeps honest at the cost of one
//! extra parse per still-open session.

use super::{RawRecord, Source, file_in_window, parse::parse_transcript_reader, sources};
use nexo_proto::entities::AgentKind;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const CACHE_FILE: &str = "usage-scan-cache.json";
const CACHE_RETENTION_DAYS: i64 = 92;

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedFile {
    path: String,
    agent: AgentKind,
    size: u64,
    mtime_ms: i64,
    records: Vec<RawRecord>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct DiskCache {
    files: Vec<CachedFile>,
}

#[derive(Debug, Default)]
struct Cache {
    files: HashMap<String, CachedFile>,
}

const MAX_WALK_DEPTH: usize = 32;

type CacheSlot = Arc<Mutex<Option<Cache>>>;
type CacheMap = HashMap<PathBuf, CacheSlot>;

fn cache_for(state_dir: &Path) -> CacheSlot {
    static CACHES: OnceLock<Mutex<CacheMap>> = OnceLock::new();
    let map = CACHES.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    guard
        .entry(state_dir.to_path_buf())
        .or_insert_with(|| Arc::new(Mutex::new(None)))
        .clone()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Scan every agent's transcript directories for records at or after `since_ms`
/// (and at or before `until_ms` when given). Failures of individual files are
/// skipped: one unreadable transcript must not hide the others.
pub fn scan_usage(
    state_dir: &Path,
    since_ms: Option<i64>,
    until_ms: Option<i64>,
) -> Vec<RawRecord> {
    scan_usage_with(state_dir, sources(), since_ms, until_ms)
}

/// [`scan_usage`] over explicit sources, so tests scan a scratch home.
pub fn scan_usage_with(
    state_dir: &Path,
    source_list: Vec<Source>,
    since_ms: Option<i64>,
    until_ms: Option<i64>,
) -> Vec<RawRecord> {
    let since = since_ms.unwrap_or(0);
    let until = until_ms.unwrap_or(i64::MAX);
    let cache_slot = cache_for(state_dir);
    let mut cache_guard = cache_slot
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let cache = cache_guard.get_or_insert_with(|| load_cache(state_dir));
    let mut dirty = false;
    let mut out: Vec<RawRecord> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();

    for source in source_list {
        if !source.dir.is_dir() {
            continue;
        }
        for (file, size, mtime) in walk(&source.dir, &source) {
            if !file_in_window(mtime, since) {
                continue;
            }
            let key = file.to_string_lossy().into_owned();
            let hit = cache.files.get(&key).is_some_and(|entry| {
                entry.size == size && entry.mtime_ms == mtime && entry.agent == source.agent
            });
            let records = if hit {
                cache.files[&key].records.as_slice()
            } else {
                let parsed = read_file(source.agent, &file);
                cache.files.insert(
                    key.clone(),
                    CachedFile {
                        path: key.clone(),
                        agent: source.agent,
                        size,
                        mtime_ms: mtime,
                        records: parsed,
                    },
                );
                dirty = true;
                cache.files[&key].records.as_slice()
            };
            for record in records {
                if record.at_ms < since || record.at_ms > until {
                    continue;
                }
                // A file can be listed under two sources (Codex's sessions and
                // archived_sessions are disjoint, but a user may point a
                // session dir inside another). De-duplicate by record key.
                let dedupe = record.dedupe_key();
                if seen.contains_key(&dedupe) {
                    continue;
                }
                seen.insert(dedupe, 1);
                out.push(record.clone());
            }
        }
    }

    if prune(cache, now_ms() - CACHE_RETENTION_DAYS * 24 * 60 * 60 * 1_000) {
        dirty = true;
    }
    if dirty {
        save_cache(state_dir, cache);
    }
    out.sort_by_key(|record| record.at_ms);
    out
}

fn read_file(agent: AgentKind, path: &Path) -> Vec<RawRecord> {
    let Ok(file) = fs::File::open(path) else {
        return Vec::new();
    };
    parse_transcript_reader(agent, path, file)
}

fn walk(dir: &Path, source: &Source) -> Vec<(PathBuf, u64, i64)> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return out;
    };
    let mut stack: Vec<(PathBuf, usize)> = entries
        .filter_map(Result::ok)
        .map(|e| (e.path(), 0))
        .collect();
    while let Some((path, depth)) = stack.pop() {
        // Use symlink_metadata so a directory symlink cycle cannot send `walk`
        // into an infinite loop while holding the global scan cache lock.
        let Ok(link_meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if link_meta.file_type().is_symlink() {
            continue;
        }
        if link_meta.is_dir() {
            if depth >= MAX_WALK_DEPTH {
                continue;
            }
            if let Ok(children) = fs::read_dir(&path) {
                stack.extend(children.filter_map(Result::ok).map(|e| (e.path(), depth + 1)));
            }
        } else if link_meta.is_file() && source.matches(&path) {
            let Some(mtime) = link_meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
            else {
                continue;
            };
            out.push((path, link_meta.len(), mtime));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn load_cache(state_dir: &Path) -> Cache {
    let path = state_dir.join(CACHE_FILE);
    let Ok(bytes) = fs::read(&path) else {
        return Cache::default();
    };
    let disk: DiskCache = serde_json::from_slice(&bytes).unwrap_or_default();
    let files = disk
        .files
        .into_iter()
        .map(|entry| (entry.path.clone(), entry))
        .collect();
    Cache { files }
}

fn save_cache(state_dir: &Path, cache: &Cache) {
    let path = state_dir.join(CACHE_FILE);
    let disk = DiskCache {
        files: cache.files.values().cloned().collect(),
    };
    if let Ok(bytes) = serde_json::to_vec(&disk) {
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = state_dir.join(format!("{CACHE_FILE}.{}.{seq}.tmp", std::process::id()));
        if fs::write(&tmp, bytes).is_ok() && fs::rename(&tmp, path).is_err() {
            let _ = fs::remove_file(&tmp);
        }
    }
}

fn prune(cache: &mut Cache, cutoff_ms: i64) -> bool {
    let before = cache.files.len();
    cache.files.retain(|_, entry| entry.mtime_ms >= cutoff_ms);
    cache.files.len() != before
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scan_reads_pi_family_and_caches() {
        let scratch = std::env::temp_dir().join(format!("nexo-usage-scan-{}", std::process::id()));
        let _ = fs::remove_dir_all(&scratch);
        let home = scratch.join("home");
        let pi_dir = home.join(".pi").join("agent").join("sessions").join("--ws--");
        fs::create_dir_all(&pi_dir).unwrap();
        let line = r#"{"type":"message","id":"m1","timestamp":"2026-12-22T14:46:02.946Z","message":{"role":"assistant","provider":"magpie","model":"m","api":"openai-completions","usage":{"input":12128,"output":128,"cacheRead":41,"cacheWrite":0}}}"#;
        fs::write(pi_dir.join("s.jsonl"), format!("{line}\n")).unwrap();
        // Point the scan at this home.
        std::env::set_var("HOME", &home);
        std::env::remove_var("PI_CODING_AGENT_SESSION_DIR");
        std::env::remove_var("PI_CODING_AGENT_DIR");
        let state_dir = scratch.join("state");
        fs::create_dir_all(&state_dir).unwrap();
        let records = scan_usage(&state_dir, Some(0), None);
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].agent, AgentKind::Pi);
        assert_eq!(records[0].input_tokens, 12128);
        // A second scan hits the cache and still returns the record.
        let again = scan_usage(&state_dir, Some(0), None);
        assert_eq!(again.len(), 1);
        assert!(state_dir.join(CACHE_FILE).exists());
        let _ = fs::remove_dir_all(&scratch);
    }

    #[cfg(unix)]
    #[test]
    fn walk_skips_symlink_cycles_without_looping() {
        let scratch =
            std::env::temp_dir().join(format!("nexo-usage-symlink-cycle-{}", std::process::id()));
        let _ = fs::remove_dir_all(&scratch);
        let root = scratch.join("sessions");
        let child = root.join("nested");
        fs::create_dir_all(&child).unwrap();
        fs::write(child.join("a.jsonl"), "{}\n").unwrap();
        std::os::unix::fs::symlink(&root, child.join("loop")).unwrap();
        let source = Source {
            agent: AgentKind::Pi,
            dir: root.clone(),
            file_name: None,
            suffix: Some(".jsonl".to_owned()),
        };
        let found = walk(&root, &source);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].0, child.join("a.jsonl"));
        let _ = fs::remove_dir_all(&scratch);
    }
}
