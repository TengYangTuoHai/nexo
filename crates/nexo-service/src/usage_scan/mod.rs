//! Historical token usage, read from the agents' own transcript files.
//!
//! The live meter (`usage_records`) only knows what the daemon saw while it was
//! running, so a usage page opened after a restart — or for a thread that was
//! never run through this daemon — would be empty even though the agent kept a
//! complete local history. T3 Code reads that history directly: each provider
//! declares where its transcripts live, the server scans them on demand, and a
//! `(size, mtime)` cache keeps a repeat scan cheap. This module does the same.
//!
//! Five agents keep a scannable transcript: Pi, omp and ei write the same
//! Pi-shaped JSONL, Claude Code writes `~/.claude/projects/**/*.jsonl`, Codex
//! writes `$CODEX_HOME/sessions/**/rollout-*.jsonl` (plus `archived_sessions`),
//! and DeepSeek Harness writes zstd-compressed `session.v4.jsonl.zstd` under
//! `~/.dsh/sessions`. Antigravity reports live token usage over ACP but keeps
//! no scannable local transcript files, so it has no history to scan.
//!
//! The scan is authoritative for history and the live table is authoritative for
//! the present. `usage.list` merges both and de-duplicates by
//! `(agent, session key, entry id, atMs)`, so a turn recorded live and re-scanned
//! later is counted once, and a turn the live meter missed is still shown.

mod parse;
mod scan;

pub use parse::parse_transcript;
pub use scan::{scan_usage, scan_usage_with};

use serde_json::Value;
use std::path::{Path, PathBuf};

/// One scannable transcript directory, with the agent that owns it.
pub struct Source {
    pub agent: nexo_proto::entities::AgentKind,
    pub dir: PathBuf,
    /// A file name to require (Codex's `session.v4.jsonl.zstd` for dsh is a
    /// suffix; everything else matches by extension). `None` means any `.jsonl`
    /// (or `.jsonl.zst`) below `dir`.
    pub file_name: Option<String>,
    /// When set, only files with this suffix are considered (dsh's
    /// `session.v4.jsonl.zstd`).
    pub suffix: Option<String>,
}

impl Source {
    fn matches(&self, path: &Path) -> bool {
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("");
        if let Some(file_name) = &self.file_name {
            return name == file_name.as_str();
        }
        if let Some(suffix) = &self.suffix {
            return name.ends_with(suffix.as_str());
        }
        name.ends_with(".jsonl") || name.ends_with(".jsonl.zst") || name.ends_with(".jsonl.zstd")
    }
}

/// The transcript directories for every scannable agent, resolved from the
/// daemon's own environment the same way the agents look them up themselves.
/// A directory that does not exist is simply skipped by the scan.
///
/// Setting `NEXO_USAGE_SCAN_HOME` pins the scan root to that directory without
/// reading per-agent env overrides (`PI_CODING_AGENT_DIR`, `CODEX_HOME`, etc.),
/// so isolated test runs never read the developer's real transcript history.
pub fn sources() -> Vec<Source> {
    let override_home = std::env::var("NEXO_USAGE_SCAN_HOME").ok();
    sources_with_override(override_home.as_deref())
}

fn sources_with_override(override_home: Option<&str>) -> Vec<Source> {
    if let Some(trimmed) = override_home.map(str::trim).filter(|value| !value.is_empty()) {
        return sources_for(Path::new(trimmed), false);
    }
    nexo_core::platform::home_dir()
        .map(|home| sources_for(&home, true))
        .unwrap_or_default()
}

/// [`sources`] for an explicit home, used by tests so a scan never reads the
/// machine's real transcripts. Env-var overrides are honoured only when
/// `use_env` is set, so a test home cannot be redirected by the shell.
pub fn sources_for(home: &Path, use_env: bool) -> Vec<Source> {
    let mut out = Vec::new();
    let env = |name: &str| -> Option<String> {
        if use_env {
            std::env::var(name).ok().filter(|value| !value.trim().is_empty())
        } else {
            None
        }
    };
    let expanded = |value: &str| -> PathBuf {
        let value = value.trim();
        if value == "~" {
            home.to_path_buf()
        } else if let Some(rest) = value.strip_prefix("~/") {
            home.join(rest)
        } else {
            PathBuf::from(value)
        }
    };
    let absolute = |value: PathBuf| -> PathBuf {
        if value.is_absolute() {
            value
        } else {
            home.join(value)
        }
    };

    // Pi: PI_CODING_AGENT_SESSION_DIR wins, then PI_CODING_AGENT_DIR/sessions,
    // then ~/.pi/agent/sessions.
    let pi_dir = env("PI_CODING_AGENT_SESSION_DIR")
        .map(|value| absolute(expanded(&value)))
        .or_else(|| {
            env("PI_CODING_AGENT_DIR").map(|value| absolute(expanded(&value)).join("sessions"))
        })
        .unwrap_or_else(|| home.join(".pi").join("agent").join("sessions"));
    out.push(Source {
        agent: nexo_proto::entities::AgentKind::Pi,
        dir: pi_dir,
        file_name: None,
        suffix: None,
    });

    // omp is a Pi fork with its own agent directory.
    out.push(Source {
        agent: nexo_proto::entities::AgentKind::Omp,
        dir: home.join(".omp").join("agent").join("sessions"),
        file_name: None,
        suffix: None,
    });

    // ei keeps one JSONL per session under ~/.ei/sessions/<cwd-slug>/.
    out.push(Source {
        agent: nexo_proto::entities::AgentKind::Ei,
        dir: home.join(".ei").join("sessions"),
        file_name: None,
        suffix: None,
    });

    // Claude Code: CLAUDE_CONFIG_DIR/projects, default ~/.claude/projects.
    let claude_home = env("CLAUDE_CONFIG_DIR")
        .map(|value| absolute(expanded(&value)))
        .unwrap_or_else(|| home.join(".claude"));
    out.push(Source {
        agent: nexo_proto::entities::AgentKind::Claude,
        dir: claude_home.join("projects"),
        file_name: None,
        suffix: None,
    });

    // Codex: CODEX_HOME/sessions and CODEX_HOME/archived_sessions.
    let codex_home = env("CODEX_HOME")
        .map(|value| absolute(expanded(&value)))
        .unwrap_or_else(|| home.join(".codex"));
    for sub in ["sessions", "archived_sessions"] {
        out.push(Source {
            agent: nexo_proto::entities::AgentKind::Codex,
            dir: codex_home.join(sub),
            file_name: None,
            suffix: None,
        });
    }

    // DeepSeek Harness: zstd-compressed journals under ~/.dsh/sessions.
    out.push(Source {
        agent: nexo_proto::entities::AgentKind::Dsh,
        dir: home.join(".dsh").join("sessions"),
        file_name: None,
        suffix: Some("session.v4.jsonl.zstd".to_owned()),
    });

    out
}

/// Whether a transcript file should be scanned for a window: its mtime must be
/// within a slack of the window's start, because a file written just before
/// local midnight still holds usage on the first day of the window.
pub fn file_in_window(mtime_ms: i64, since_ms: i64) -> bool {
    mtime_ms >= since_ms.saturating_sub(36 * 60 * 60 * 1_000)
}

/// A scanned record, before the service maps it onto a `UsageRecord` with the
/// thread's project and the session's model. `session_key` is the agent's own
/// session identity (file path for pi-family, session id for claude/codex/dsh),
/// used only for de-duplication against the live table.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct RawRecord {
    pub agent: nexo_proto::entities::AgentKind,
    pub at_ms: i64,
    pub session_key: String,
    pub entry_id: String,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
}

impl RawRecord {
    /// The de-duplication key shared with live rows: an agent, a session, an
    /// entry and a moment. The live table has no entry id, so live rows dedupe
    /// on `(agent, thread session, atMs)` via their own key instead.
    pub fn dedupe_key(&self) -> String {
        format!(
            "{}:{}:{}:{}",
            self.agent.as_str(),
            self.session_key,
            self.entry_id,
            self.at_ms
        )
    }
}

/// Expand a transcript line's JSON, tolerating a trailing carriage return.
pub fn parse_line(line: &[u8]) -> Option<Value> {
    let text = std::str::from_utf8(line).ok()?;
    let text = text.trim_end_matches(['\r', '\n']);
    if text.is_empty() {
        return None;
    }
    serde_json::from_str(text).ok()
}

/// Millisecond timestamp from an ISO-8601 string (`2026-12-22T14:46:02.946Z` or
/// with an offset), or `None` for anything else.
pub fn parse_iso_ms(value: &str) -> Option<i64> {
    let (date, time) = value.split_once('T')?;
    let mut date_parts = date.split('-');
    let year: i64 = date_parts.next()?.parse().ok()?;
    let month: i64 = date_parts.next()?.parse().ok()?;
    let day: i64 = date_parts.next()?.parse().ok()?;
    if date_parts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let (time, offset_minutes) = if let Some(rest) = time.strip_suffix('Z') {
        (rest, 0i64)
    } else if let Some(index) = time.rfind(['+', '-']) {
        let (t, off) = time.split_at(index);
        let sign = if off.starts_with('-') { -1 } else { 1 };
        let (oh, om) = off[1..].split_once(':')?;
        let offset = oh.parse::<i64>().ok()? * 60 + om.parse::<i64>().ok()?;
        (t, sign * offset)
    } else {
        (time, 0i64)
    };
    let mut parts = time.split(':');
    let hour: i64 = parts.next()?.parse().ok()?;
    let minute: i64 = parts.next()?.parse().ok()?;
    let second_part = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let (second, millis) = match second_part.split_once('.') {
        Some((s, frac)) => {
            let mut digits = frac.chars().take(3).collect::<String>();
            while digits.len() < 3 {
                digits.push('0');
            }
            (s.parse::<i64>().ok()?, digits.parse::<i64>().ok()?)
        }
        None => (second_part.parse::<i64>().ok()?, 0),
    };
    if !(0..=23).contains(&hour) || !(0..=59).contains(&minute) || !(0..=59).contains(&second) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    Some((days * 24 * 60 * 60 + hour * 3600 + minute * 60 + second - offset_minutes * 60) * 1_000 + millis)
}

/// Days since the Unix epoch for a civil date (Howard Hinnant's algorithm).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// A u64 counter from a JSON value, or `None` when absent or not a number.
pub fn count(value: &Value, key: &str) -> Option<u64> {
    value.get(key).and_then(Value::as_u64)
}

pub fn str_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

pub fn bool_field(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// Whether a record carries any token at all.
pub fn has_tokens(record: &RawRecord) -> bool {
    record.input_tokens > 0
        || record.output_tokens > 0
        || record.cache_read_tokens > 0
        || record.cache_write_tokens > 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_timestamps_parse() {
        assert_eq!(
            parse_iso_ms("2026-12-22T14:46:02.946Z"),
            Some(1_797_950_762_946)
        );
        assert_eq!(parse_iso_ms("2026-12-22T16:46:02.946+02:00"), parse_iso_ms("2026-12-22T14:46:02.946Z"));
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_iso_ms("2026-13-01T00:00:00Z"), None);
        assert_eq!(parse_iso_ms("not a date"), None);
    }

    #[test]
    fn window_slack_keeps_nearby_files() {
        let since = 1_797_117_562_946;
        assert!(file_in_window(since, since));
        assert!(file_in_window(since - 36 * 60 * 60 * 1_000, since));
        assert!(!file_in_window(since - 36 * 60 * 60 * 1_000 - 1, since));
    }

    #[test]
    fn override_home_pins_every_source_under_the_override_directory() {
        let root = Path::new("/tmp/nexo-isolated-usage-home");
        let list = sources_with_override(Some(" /tmp/nexo-isolated-usage-home "));
        assert!(!list.is_empty());
        assert!(list.iter().all(|source| source.dir.starts_with(root)));
    }
}
