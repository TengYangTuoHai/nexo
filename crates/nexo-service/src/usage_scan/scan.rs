//! The filesystem walk and the `(size, mtime)` scan cache. A scan reads only
//! files whose mtime is near the window, parses them line by line, and reuses
//! the cached records for files that have not grown since the last scan — the
//! same shape as T3's `UsageService`, minus its resume-offset optimisation,
//! which a full re-read of a changed file keeps honest at the cost of one
//! extra parse per still-open session.

use super::{RawRecord, Source, file_in_window, parse_transcript, sources};
use nexo_proto::entities::AgentKind;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const CACHE_FILE: &str = "usage-scan-cache.json";
const CACHE_RETENTION_DAYS: i64 = 92;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedFile {
    path: String,
    agent: AgentKind,
    size: u64,
    mtime_ms: i64,
    records: Vec<RawRecord>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Cache {
    files: Vec<CachedFile>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn mtime_ms(path: &Path) -> Option<i64> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    modified
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as i64)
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
    let mut cache = load_cache(state_dir);
    let mut out: Vec<RawRecord> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();

    for source in source_list {
        if !source.dir.is_dir() {
            continue;
        }
        for file in walk(&source.dir, &source) {
            let Some(mtime) = mtime_ms(&file) else {
                continue;
            };
            if !file_in_window(mtime, since) {
                continue;
            }
            let size = fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
            let key = file.to_string_lossy().into_owned();
            let cached = cache.files.iter().position(|entry| entry.path == key);
            let hit = cached.and_then(|index| {
                let entry = &cache.files[index];
                (entry.size == size && entry.mtime_ms == mtime && entry.agent == source.agent)
                    .then_some(index)
            });
            let records = match hit {
                Some(index) => cache.files[index].records.clone(),
                None => {
                    let records = read_file(source.agent, &file);
                    if let Some(index) = cached {
                        cache.files[index] = CachedFile {
                            path: key.clone(),
                            agent: source.agent,
                            size,
                            mtime_ms: mtime,
                            records: records.clone(),
                        };
                    } else {
                        cache.files.push(CachedFile {
                            path: key.clone(),
                            agent: source.agent,
                            size,
                            mtime_ms: mtime,
                            records: records.clone(),
                        });
                    }
                    records
                }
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
                out.push(record);
            }
        }
    }

    prune(&mut cache, now_ms() - CACHE_RETENTION_DAYS * 24 * 60 * 60 * 1_000);
    save_cache(state_dir, &cache);
    out.sort_by_key(|record| record.at_ms);
    out
}

fn read_file(agent: AgentKind, path: &Path) -> Vec<RawRecord> {
    let Ok(mut file) = fs::File::open(path) else {
        return Vec::new();
    };
    let mut bytes = Vec::new();
    if file.read_to_end(&mut bytes).is_err() {
        return Vec::new();
    }
    parse_transcript(agent, path, &bytes)
}

fn walk(dir: &Path, source: &Source) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return out;
    };
    let mut stack: Vec<PathBuf> = entries.filter_map(Result::ok).map(|e| e.path()).collect();
    while let Some(path) = stack.pop() {
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            if let Ok(children) = fs::read_dir(&path) {
                stack.extend(children.filter_map(Result::ok).map(|e| e.path()));
            }
        } else if source.matches(&path) {
            out.push(path);
        }
    }
    out.sort();
    out
}

fn load_cache(state_dir: &Path) -> Cache {
    let path = state_dir.join(CACHE_FILE);
    let Ok(bytes) = fs::read(&path) else {
        return Cache::default();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn save_cache(state_dir: &Path, cache: &Cache) {
    let path = state_dir.join(CACHE_FILE);
    if let Ok(bytes) = serde_json::to_vec(cache) {
        let tmp = state_dir.join(format!("{CACHE_FILE}.tmp"));
        if fs::write(&tmp, bytes).is_ok() {
            let _ = fs::rename(tmp, path);
        }
    }
}

fn prune(cache: &mut Cache, cutoff_ms: i64) {
    cache.files.retain(|entry| entry.mtime_ms >= cutoff_ms);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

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
}
