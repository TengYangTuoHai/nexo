//! Transcript parsers, one per agent family. Each turns one transcript file
//! into per-response token records, mirroring what the agent's live translator
//! reports while a turn runs, so a scanned history and a live history read the
//! same numbers for the same turn.
//!
//! Pi, omp and ei share one shape: a `message` entry whose assistant message
//! carries `usage: {input, output, cacheRead, cacheWrite}` and an ISO
//! `timestamp` on the entry. Pi and omp report `input` already disjoint from
//! the cache buckets; ei's messages carry an `api` word and, for the
//! OpenAI-shaped APIs, an inclusive `input` that needs the cache read taken
//! out — the same rule `ei::normalize_message_usage` applies live.
//!
//! Claude Code writes `assistant` entries with `message.usage` in Anthropic's
//! words (`input_tokens`, `cache_read_input_tokens`,
//! `cache_creation_input_tokens`, `output_tokens`), a `model` on the message
//! and a `sessionId` on the entry.
//!
//! Codex writes `event_msg` / `token_count` entries whose `info.last_token_usage`
//! is already one turn's delta (its `total_token_usage` is cumulative), with
//! the model in the latest `turn_context` / `thread_settings_applied`.
//!
//! DeepSeek Harness writes `assistant/message` entries with a `time` in
//! milliseconds and `usage: {inputTokens, outputTokens, cacheReadTokens?,
//! cacheWriteTokens?}` — the input already disjoint from the cache buckets.

use super::{RawRecord, count, parse_iso_ms, str_field};
use nexo_proto::entities::AgentKind;
use serde_json::Value;
use std::io::{BufRead, BufReader, Cursor, Read};
use std::path::Path;

pub fn parse_transcript(agent: AgentKind, path: &Path, bytes: &[u8]) -> Vec<RawRecord> {
    parse_transcript_reader(agent, path, Cursor::new(bytes))
}

/// Stream-parse a transcript from any `Read` (file or slice), transparently
/// decompressing zstd streams without buffering the entire file in memory.
pub fn parse_transcript_reader<R: Read>(agent: AgentKind, path: &Path, reader: R) -> Vec<RawRecord> {
    let mut buf = BufReader::new(reader);
    let is_zstd = buf
        .fill_buf()
        .map(|head| head.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]))
        .unwrap_or(false);
    if is_zstd {
        let Ok(decoder) = zstd::stream::Decoder::new(buf) else {
            return Vec::new();
        };
        parse_lines(agent, path, BufReader::new(decoder))
    } else {
        parse_lines(agent, path, buf)
    }
}

fn parse_lines<R: BufRead>(agent: AgentKind, path: &Path, mut reader: R) -> Vec<RawRecord> {
    let mut records = Vec::new();
    let mut session_id: Option<String> = None;
    let mut codex_model: Option<(Option<String>, Option<String>)> = None;
    let mut line = Vec::new();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if !line_may_match(agent, &line) {
            if agent == AgentKind::Claude {
                if let Some(id) = extract_json_str(&line, b"\"sessionId\"") {
                    session_id = Some(id);
                }
            }
            continue;
        }
        let Some(value) = super::parse_line(&line) else {
            continue;
        };
        match agent {
            AgentKind::Pi | AgentKind::Omp | AgentKind::Ei => {
                parse_pi_family(&mut records, path, &value, agent, &mut session_id)
            }
            AgentKind::Claude => parse_claude(&mut records, &value, &mut session_id),
            AgentKind::Codex => {
                parse_codex(&mut records, path, &value, &mut session_id, &mut codex_model)
            }
            AgentKind::Dsh => parse_dsh(&mut records, &value, &mut session_id),
            _ => {}
        }
    }
    records
}

/// Fast byte pre-filter so large user-prompt / tool-output JSONL lines are
/// skipped without building a `serde_json::Value` AST.
fn line_may_match(agent: AgentKind, line: &[u8]) -> bool {
    match agent {
        AgentKind::Pi | AgentKind::Omp | AgentKind::Ei => {
            contains_bytes(line, b"\"usage\"") || contains_bytes(line, b"\"session\"")
        }
        AgentKind::Claude => contains_bytes(line, b"\"usage\""),
        AgentKind::Codex => {
            contains_bytes(line, b"\"session_meta\"")
                || contains_bytes(line, b"\"token_count\"")
                || contains_bytes(line, b"\"turn_context\"")
                || contains_bytes(line, b"\"thread_settings_applied\"")
        }
        AgentKind::Dsh => {
            contains_bytes(line, b"\"assistant/message\"") || contains_bytes(line, b"\"session\"")
        }
        _ => false,
    }
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    let (&first, rest) = needle.split_first()?;
    let mut offset = 0;
    while offset + needle.len() <= haystack.len() {
        let pos = haystack[offset..haystack.len() - rest.len()]
            .iter()
            .position(|&b| b == first)?;
        let start = offset + pos;
        if &haystack[start + 1..start + needle.len()] == rest {
            return Some(start);
        }
        offset = start + 1;
    }
    None
}

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    find_bytes(haystack, needle).is_some()
}

/// Lightweight extraction of a top-level simple string field (e.g. Claude's
/// `sessionId`) without parsing the entire JSON line.
fn extract_json_str(line: &[u8], quoted_key: &[u8]) -> Option<String> {
    let pos = find_bytes(line, quoted_key)?;
    let mut idx = pos + quoted_key.len();
    while idx < line.len() && matches!(line[idx], b' ' | b'\t' | b'\r' | b'\n') {
        idx += 1;
    }
    if line.get(idx) != Some(&b':') {
        return None;
    }
    idx += 1;
    while idx < line.len() && matches!(line[idx], b' ' | b'\t' | b'\r' | b'\n') {
        idx += 1;
    }
    if line.get(idx) != Some(&b'"') {
        return None;
    }
    idx += 1;
    let start = idx;
    while idx < line.len() {
        match line[idx] {
            b'\\' => return None, // Escaped string; skip rare case cleanly.
            b'"' => return std::str::from_utf8(&line[start..idx]).ok().map(str::to_owned),
            _ => idx += 1,
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn push(
    records: &mut Vec<RawRecord>,
    agent: AgentKind,
    at_ms: i64,
    session_key: String,
    entry_id: String,
    provider: Option<String>,
    model: Option<String>,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
) {
    if input_tokens == 0
        && output_tokens == 0
        && cache_read_tokens == 0
        && cache_write_tokens == 0
    {
        return;
    }
    records.push(RawRecord {
        agent,
        at_ms,
        session_key,
        entry_id,
        provider,
        model,
        input_tokens,
        output_tokens,
        cache_read_tokens,
        cache_write_tokens,
    });
}

fn parse_pi_family(
    records: &mut Vec<RawRecord>,
    path: &Path,
    value: &Value,
    agent: AgentKind,
    session_id: &mut Option<String>,
) {
    if str_field(value, "type") == Some("session") {
        if let Some(id) = str_field(value, "id") {
            *session_id = Some(id.to_owned());
        }
        return;
    }
    if str_field(value, "type") != Some("message") {
        return;
    }
    let Some(message) = value.get("message") else {
        return;
    };
    if str_field(message, "role") != Some("assistant") {
        return;
    }
    let Some(usage) = message.get("usage") else {
        return;
    };
    let Some(timestamp) = str_field(value, "timestamp") else {
        return;
    };
    let Some(at_ms) = parse_iso_ms(timestamp) else {
        return;
    };
    let input = count(usage, "input").unwrap_or(0);
    let output = count(usage, "output").unwrap_or(0);
    let cache_read = count(usage, "cacheRead").unwrap_or(0);
    let cache_write = count(usage, "cacheWrite").unwrap_or(0);
    // ei's OpenAI-shaped APIs report an inclusive input; pi and omp are disjoint.
    let input = if agent == AgentKind::Ei {
        match str_field(message, "api") {
            Some("anthropic-messages") => input,
            Some("openai-completions") | Some("openai-responses") => input.saturating_sub(cache_read),
            _ => {
                if cache_write == 0 && cache_read <= input {
                    input.saturating_sub(cache_read)
                } else {
                    input
                }
            }
        }
    } else {
        input
    };
    let session_key = session_id
        .clone()
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    push(
        records,
        agent,
        at_ms,
        session_key,
        str_field(value, "id").unwrap_or("").to_owned(),
        str_field(message, "provider").map(str::to_owned),
        str_field(message, "model").map(str::to_owned),
        input,
        output,
        cache_read,
        cache_write,
    );
}

fn parse_claude(records: &mut Vec<RawRecord>, value: &Value, session_id: &mut Option<String>) {
    if let Some(id) = str_field(value, "sessionId") {
        *session_id = Some(id.to_owned());
    }
    if str_field(value, "type") != Some("assistant") {
        return;
    }
    let Some(message) = value.get("message") else {
        return;
    };
    if str_field(message, "role") != Some("assistant") {
        return;
    }
    let Some(usage) = message.get("usage") else {
        return;
    };
    let Some(timestamp) = str_field(value, "timestamp") else {
        return;
    };
    let Some(at_ms) = parse_iso_ms(timestamp) else {
        return;
    };
    let input = count(usage, "input_tokens").unwrap_or(0);
    let cache_read = count(usage, "cache_read_input_tokens").unwrap_or(0);
    let cache_write = count(usage, "cache_creation_input_tokens").unwrap_or(0);
    let output = count(usage, "output_tokens").unwrap_or(0);
    // The same rule the live translator applies: when the write bucket is empty
    // and the read fits inside the input, the input was reported inclusive.
    let input = if cache_write == 0 && cache_read <= input {
        input.saturating_sub(cache_read)
    } else {
        input
    };
    let session_key = session_id
        .clone()
        .unwrap_or_else(|| str_field(value, "uuid").unwrap_or("").to_owned());
    push(
        records,
        AgentKind::Claude,
        at_ms,
        session_key,
        str_field(value, "uuid").unwrap_or("").to_owned(),
        None,
        str_field(message, "model").map(str::to_owned),
        input,
        output,
        cache_read,
        cache_write,
    );
}

fn parse_codex(
    records: &mut Vec<RawRecord>,
    path: &Path,
    value: &Value,
    session_id: &mut Option<String>,
    model: &mut Option<(Option<String>, Option<String>)>,
) {
    let Some(payload) = value.get("payload") else {
        return;
    };
    match str_field(value, "type") {
        Some("session_meta") => {
            if let Some(id) = str_field(payload, "id") {
                *session_id = Some(id.to_owned());
            }
        }
        Some("turn_context") => {
            if let Some(m) = str_field(payload, "model") {
                *model = Some((None, Some(m.to_owned())));
            }
        }
        Some("event_msg") => {
            if str_field(payload, "type") == Some("thread_settings_applied") {
                if let Some(settings) = payload.get("thread_settings") {
                    *model = Some((
                        str_field(settings, "model_provider_id").map(str::to_owned),
                        str_field(settings, "model").map(str::to_owned),
                    ));
                }
                return;
            }
            if str_field(payload, "type") != Some("token_count") {
                return;
            }
            let Some(info) = payload.get("info") else {
                return;
            };
            if info.is_null() {
                return;
            }
            let Some(last) = info.get("last_token_usage") else {
                return;
            };
            let Some(timestamp) = str_field(value, "timestamp") else {
                return;
            };
            let Some(at_ms) = parse_iso_ms(timestamp) else {
                return;
            };
            let input = count(last, "input_tokens").unwrap_or(0);
            let cached = count(last, "cached_input_tokens").unwrap_or(0);
            let cache_write = count(last, "cache_write_input_tokens").unwrap_or(0);
            let output = count(last, "output_tokens").unwrap_or(0);
            let (provider, model_id) = model.clone().unwrap_or((None, None));
            let entry_id = value
                .get("ordinal")
                .and_then(|v| {
                    v.as_u64()
                        .map(|n| n.to_string())
                        .or_else(|| v.as_str().map(str::to_owned))
                })
                .unwrap_or_else(|| at_ms.to_string());
            let session_key = session_id
                .clone()
                .unwrap_or_else(|| path.to_string_lossy().into_owned());
            push(
                records,
                AgentKind::Codex,
                at_ms,
                session_key,
                entry_id,
                provider,
                model_id,
                input.saturating_sub(cached),
                output,
                cached,
                cache_write,
            );
        }
        _ => {}
    }
}

fn parse_dsh(records: &mut Vec<RawRecord>, value: &Value, session_id: &mut Option<String>) {
    if str_field(value, "type") == Some("session") {
        if let Some(id) = str_field(value, "id") {
            *session_id = Some(id.to_owned());
        }
        return;
    }
    if str_field(value, "type") != Some("assistant/message") {
        return;
    }
    let Some(data) = value.get("data") else {
        return;
    };
    // The journal stamps every entry with a top-level `time` in milliseconds.
    let Some(at_ms) = value.get("time").and_then(Value::as_i64) else {
        return;
    };
    let Some(usage) = data.get("usage") else {
        return;
    };
    let (provider, model) = data
        .get("message")
        .and_then(|message| message.get("source"))
        .map(|source| {
            (
                str_field(source, "provider").map(str::to_owned),
                str_field(source, "model").map(str::to_owned),
            )
        })
        .unwrap_or((None, None));
    let session_key = session_id
        .clone()
        .unwrap_or_else(|| str_field(data, "seq").unwrap_or("").to_owned());
    let entry_id = data
        .get("message")
        .and_then(|message| str_field(message, "id"))
        .unwrap_or("")
        .to_owned();
    push(
        records,
        AgentKind::Dsh,
        at_ms,
        session_key,
        entry_id,
        provider,
        model,
        count(usage, "inputTokens").unwrap_or(0),
        count(usage, "outputTokens").unwrap_or(0),
        count(usage, "cacheReadTokens").unwrap_or(0),
        count(usage, "cacheWriteTokens").unwrap_or(0),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pi_line() -> &'static str {
        r#"{"type":"message","id":"m1","timestamp":"2026-12-22T14:46:02.946Z","message":{"role":"assistant","provider":"magpie","model":"muse-glimmer","api":"openai-completions","usage":{"input":12128,"output":128,"cacheRead":41,"cacheWrite":0}}}"#
    }

    #[test]
    fn pi_family_records_disjoint_input() {
        let records = parse_transcript(AgentKind::Pi, Path::new("/x.jsonl"), pi_line().as_bytes());
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].input_tokens, 12128);
        assert_eq!(records[0].cache_read_tokens, 41);
        assert_eq!(records[0].at_ms, 1_797_950_762_946);
    }

    #[test]
    fn ei_inclusive_input_takes_cache_out() {
        let records = parse_transcript(AgentKind::Ei, Path::new("/x.jsonl"), pi_line().as_bytes());
        assert_eq!(records[0].input_tokens, 12128 - 41);
    }

    #[test]
    fn claude_uncached_rule_matches_live() {
        let line = r#"{"type":"assistant","uuid":"u1","sessionId":"s1","timestamp":"2026-12-22T14:46:02.946Z","message":{"role":"assistant","model":"claude-x","usage":{"input_tokens":18648,"cache_read_input_tokens":55,"cache_creation_input_tokens":0,"output_tokens":229}}}"#;
        let records = parse_transcript(AgentKind::Claude, Path::new("/x.jsonl"), line.as_bytes());
        assert_eq!(records[0].input_tokens, 18648 - 55);
        assert_eq!(records[0].session_key, "s1");
        assert_eq!(records[0].model.as_deref(), Some("claude-x"));
    }

    #[test]
    fn codex_last_token_usage_is_one_delta() {
        let lines = "\
{\"type\":\"session_meta\",\"timestamp\":\"2026-12-20T11:02:00.000Z\",\"payload\":{\"id\":\"codex-session-uuid-1\"}}\n\
{\"type\":\"event_msg\",\"timestamp\":\"2026-12-20T11:02:04.835Z\",\"ordinal\":29,\"payload\":{\"type\":\"thread_settings_applied\",\"thread_settings\":{\"model\":\"deepseek-v4.1\",\"model_provider_id\":\"openai\"}}}\n\
{\"type\":\"event_msg\",\"timestamp\":\"2026-12-20T11:02:04.836Z\",\"ordinal\":30,\"payload\":{\"type\":\"token_count\",\"info\":{\"last_token_usage\":{\"input_tokens\":21045,\"cached_input_tokens\":19550,\"cache_write_input_tokens\":0,\"output_tokens\":656},\"total_token_usage\":{\"input_tokens\":21045,\"cached_input_tokens\":19550,\"cache_write_input_tokens\":0,\"output_tokens\":656}}}}\n";
        let records = parse_transcript(AgentKind::Codex, Path::new("/r.jsonl"), lines.as_bytes());
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].session_key, "codex-session-uuid-1");
        assert_eq!(records[0].entry_id, "30");
        assert_eq!(records[0].input_tokens, 21045 - 19550);
        assert_eq!(records[0].cache_read_tokens, 19550);
        assert_eq!(records[0].model.as_deref(), Some("deepseek-v4.1"));
    }

    #[test]
    fn dsh_zstd_journal_parses() {
        let line = r#"{"type":"session","id":"session-1"}"#;
        let usage = r#"{"type":"assistant/message","time":1794819293453,"data":{"turn":1,"step":1,"message":{"role":"assistant","id":"m-1","source":{"kind":"model","provider":"magpie","model":"deepseek-v4.1"}},"usage":{"inputTokens":8168,"outputTokens":30,"totalTokens":8198}}}"#;
        let mut encoder = zstd::stream::Encoder::new(Vec::new(), 3).unwrap();
        use std::io::Write as _;
        encoder.write_all(line.as_bytes()).unwrap();
        encoder.write_all(b"\n").unwrap();
        encoder.write_all(usage.as_bytes()).unwrap();
        encoder.write_all(b"\n").unwrap();
        let bytes = encoder.finish().unwrap();
        let records = parse_transcript(AgentKind::Dsh, Path::new("/s.jsonl.zstd"), &bytes);
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].input_tokens, 8168);
        assert_eq!(records[0].session_key, "session-1");
        assert_eq!(records[0].at_ms, 1_794_819_293_453);
    }
}
