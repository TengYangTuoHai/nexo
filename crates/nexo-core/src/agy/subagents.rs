//! Antigravity (agy) ACP subagent adaptation, following Alma's `agysubagents.go`.
//!
//! `agy acp --stdio` reports `invoke_subagent` (`Role`, `TypeName`, `Prompt`, or
//! a batch `Subagents` array) as `completed` ~10 ms after launching, while the
//! subagent itself runs asynchronously and writes its work to disk under
//! `<agy-data-dir>/brain/<conversation>/.system_generated/logs/transcript.jsonl`
//! (linked from `brain/<session>/.system_generated/subagents/*.json`).
//!
//! Each launched subagent becomes a `Task` call that stays open while the
//! subagent runs, streaming nested tool calls (`details.subCalls`) and text
//! steps (`details.subagent.steps`) via `tool_execution_update`, and closing
//! with `tool_execution_end` once the subagent sends its report to the parent
//! and stops — or when the turn settles.
//!
//! Older `agy` versions that forward subagents' tool calls directly on the main
//! ACP stream with `<conversation-uuid>:<n>` ids are handled in forwarded mode:
//! those calls are nested into the matching `Task` without touching the disk.

use super::translate::{canonical_tool_name, normalize_tool_args, tool_output_text};
use crate::projection::raw;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// How often the session polls running agy subagents' on-disk transcripts.
pub const POLL_INTERVAL_MS: u64 = 700;
const SUBCALL_OUTPUT_CHARS: usize = 2_000;
const SUBAGENT_REPORT_CHARS: usize = 16_000;

/// What `fold` did with one incoming ACP `tool_call` / `tool_call_update`.
pub enum FoldOutcome {
    /// Handled here: swallow the raw ACP update and emit these daemon records.
    Handled(Vec<Value>),
    /// Not a subagent call; let normal tool handling process the update, while
    /// also emitting any side-effect records (e.g. `manage_subagents` killing a
    /// tracked task).
    PassThrough(Vec<Value>),
}

#[derive(Debug, Clone, PartialEq)]
struct SubCall {
    id: String,
    parent_id: String,
    name: String,
    arguments: Value,
    state: &'static str,
    output: Option<String>,
    started_at_ms: Option<i64>,
    ended_at_ms: Option<i64>,
}

impl SubCall {
    fn to_value(&self) -> Value {
        json!({
            "id": self.id,
            "parentId": self.parent_id,
            "name": self.name,
            "arguments": self.arguments,
            "state": self.state,
            "output": self.output,
            "details": Value::Null,
            "startedAtMs": self.started_at_ms,
            "endedAtMs": self.ended_at_ms,
        })
    }

    fn summary_line(&self) -> String {
        let preview = first_arg_preview(&self.arguments);
        match preview {
            Some(arg) => format!("{} · {arg}", self.name),
            None => self.name.clone(),
        }
    }
}

#[derive(Debug, Clone)]
struct AgyTask {
    id: String,
    role: String,
    kind: String,
    prompt: String,
    launched_at_ms: i64,
    conversation: Option<String>,
    file: Option<PathBuf>,
    size: u64,
    subcalls: Vec<SubCall>,
    steps: Vec<Value>,
    activity: Option<String>,
    report: Option<String>,
    status: &'static str,
    closed: bool,
    last_details: Option<Value>,
}

impl AgyTask {
    fn title(&self) -> String {
        if !self.role.is_empty() {
            self.role.clone()
        } else {
            one_line(&self.prompt, 80)
        }
    }

    fn args_value(&self) -> Value {
        let mut map = serde_json::Map::new();
        map.insert("description".to_owned(), json!(self.title()));
        if !self.kind.is_empty() {
            map.insert("subagent_type".to_owned(), json!(self.kind));
        }
        map.insert("prompt".to_owned(), json!(self.prompt));
        Value::Object(map)
    }

    fn details_value(&self) -> Value {
        let mut subagent = serde_json::Map::new();
        if let Some(conv) = &self.conversation {
            subagent.insert("id".to_owned(), json!(conv));
        }
        subagent.insert("role".to_owned(), json!(self.title()));
        if !self.kind.is_empty() {
            subagent.insert("kind".to_owned(), json!(self.kind));
        }
        if !self.prompt.is_empty() {
            subagent.insert("prompt".to_owned(), json!(self.prompt));
        }
        subagent.insert("status".to_owned(), json!(self.status));
        if let Some(activity) = &self.activity
            && !activity.is_empty()
        {
            subagent.insert("activity".to_owned(), json!(activity));
        }
        if !self.steps.is_empty() {
            subagent.insert("steps".to_owned(), Value::Array(self.steps.clone()));
        }
        let mut details = serde_json::Map::new();
        details.insert("subagent".to_owned(), Value::Object(subagent));
        if !self.subcalls.is_empty() {
            details.insert(
                "subCalls".to_owned(),
                Value::Array(self.subcalls.iter().map(SubCall::to_value).collect()),
            );
        }
        Value::Object(details)
    }

    fn update_record_if_changed(&mut self) -> Option<Value> {
        let details = self.details_value();
        if self.last_details.as_ref() == Some(&details) {
            return None;
        }
        self.last_details = Some(details.clone());
        Some(json!({
            "type": "tool_execution_update",
            "toolCallId": self.id,
            "details": details,
        }))
    }

    fn close_record(&mut self, status: &'static str, output: String) -> Option<Value> {
        if self.closed {
            return None;
        }
        self.closed = true;
        self.status = status;
        let failed = matches!(status, "failed" | "cancelled");
        for sub in &mut self.subcalls {
            if sub.state == "running" {
                sub.state = if failed { "failed" } else { "done" };
            }
        }
        if !failed {
            self.activity = None;
        }
        let details = self.details_value();
        self.last_details = Some(details.clone());
        let clipped = raw::clip(&output, SUBAGENT_REPORT_CHARS);
        let content = if clipped.is_empty() {
            Vec::new()
        } else {
            vec![json!({ "type": "text", "text": clipped })]
        };
        Some(json!({
            "type": "tool_execution_end",
            "toolCallId": self.id,
            "isError": failed,
            "result": {
                "content": content,
                "details": details,
            },
        }))
    }
}

/// Tracks subagents launched during one `agy acp` session.
#[derive(Debug, Default)]
pub struct AgySubagents {
    session_id: String,
    tasks: Vec<AgyTask>,
    /// Launch `toolCallId` -> indices in `tasks`.
    calls: HashMap<String, Vec<usize>>,
    /// Subagent conversation UUIDs already claimed by a Task in this session.
    claimed: HashSet<String>,
    /// True when an older `agy` forwards subagents' own calls over ACP.
    forwarded: bool,
    /// Main conversation UUID prefix observed in forwarded mode.
    main_prefix: String,
    /// Optional test override for agy data roots.
    roots_override: Option<Vec<PathBuf>>,
}

impl AgySubagents {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_session_id(&mut self, session_id: &str) {
        if !session_id.trim().is_empty() {
            self.session_id = session_id.trim().to_owned();
        }
    }

    /// Overrides on-disk data directories (used by unit and integration tests).
    pub fn set_roots_override(&mut self, roots: Vec<PathBuf>) {
        self.roots_override = Some(roots);
    }

    /// Whether disk polling should currently run for at least one open task.
    #[must_use]
    pub fn has_polling_tasks(&self) -> bool {
        !self.forwarded && self.tasks.iter().any(|task| !task.closed)
    }

    /// Folds one incoming ACP `tool_call` or `tool_call_update` payload.
    pub fn fold(&mut self, session_id: &str, update: &Value, now_ms: i64) -> FoldOutcome {
        if !session_id.is_empty() {
            self.session_id = session_id.to_owned();
        }
        let Some(id) = update
            .get("toolCallId")
            .and_then(Value::as_str)
            .filter(|id| !id.trim().is_empty())
        else {
            return FoldOutcome::PassThrough(Vec::new());
        };
        let status = update.get("status").and_then(Value::as_str).unwrap_or("");
        let failed = status == "failed";

        // Subsequent updates for a launch call we already converted into Tasks.
        if let Some(indices) = self.calls.get(id).cloned() {
            if failed {
                let output = tool_output_text(update, false).unwrap_or_default();
                let mut records = Vec::new();
                for idx in indices {
                    if let Some(task) = self.tasks.get_mut(idx)
                        && let Some(rec) = task.close_record("failed", output.clone())
                    {
                        records.push(rec);
                    }
                }
                return FoldOutcome::Handled(records);
            }
            return FoldOutcome::Handled(Vec::new());
        }

        // `manage_subagents` killing active subagents closes their Task cards.
        if is_manage_subagents(update) && status == "completed" {
            let side_effects = self.apply_manage_subagents(update);
            return FoldOutcome::PassThrough(side_effects);
        }

        let prefix = uuid_prefix(id);
        let launched = parse_launches(update);
        if launched.is_empty() || failed {
            let Some(prefix) = prefix else {
                return FoldOutcome::PassThrough(Vec::new());
            };
            if prefix == self.session_id || prefix == self.main_prefix {
                return FoldOutcome::PassThrough(Vec::new());
            }
            if self.main_prefix.is_empty() {
                self.main_prefix = prefix.to_owned();
                return FoldOutcome::PassThrough(Vec::new());
            }
            if let Some(idx) = self.task_index_for_conversation(prefix) {
                let record = self.fold_forwarded_call(idx, id, update, now_ms);
                return FoldOutcome::Handled(record.into_iter().collect());
            }
            return FoldOutcome::PassThrough(Vec::new());
        }

        if let Some(prefix) = prefix {
            self.forwarded = true;
            if self.main_prefix.is_empty() {
                self.main_prefix = prefix.to_owned();
            }
        }

        let mut indices = Vec::with_capacity(launched.len());
        let mut records = Vec::with_capacity(launched.len());
        for (i, spec) in launched.into_iter().enumerate() {
            let task_id = if i == 0 {
                id.to_owned()
            } else {
                format!("{id}/{}", i + 1)
            };
            let mut task = AgyTask {
                id: task_id.clone(),
                role: spec.role,
                kind: spec.kind,
                prompt: spec.prompt,
                launched_at_ms: now_ms,
                conversation: None,
                file: None,
                size: 0,
                subcalls: Vec::new(),
                steps: Vec::new(),
                activity: None,
                report: None,
                status: "running",
                closed: false,
                last_details: None,
            };
            let args = task.args_value();
            let details = task.details_value();
            task.last_details = Some(details.clone());
            records.push(json!({
                "type": "tool_execution_start",
                "toolCallId": task_id,
                "toolName": "Task",
                "args": args,
                "details": details,
            }));
            indices.push(self.tasks.len());
            self.tasks.push(task);
        }
        self.calls.insert(id.to_owned(), indices);
        FoldOutcome::Handled(records)
    }

    /// Reads every running subagent's on-disk transcript once and returns any
    /// emitted `tool_execution_update` / `tool_execution_end` records plus
    /// whether any subagent is still open.
    pub fn scan(&mut self) -> (Vec<Value>, bool) {
        if self.forwarded {
            return (Vec::new(), false);
        }
        let mut roots: Option<Vec<PathBuf>> = None;
        let mut records = Vec::new();
        let mut any_running = false;
        for idx in 0..self.tasks.len() {
            if self.tasks[idx].closed {
                continue;
            }
            if self.tasks[idx].file.is_none() {
                let search_roots = roots.get_or_insert_with(|| self.roots());
                self.locate_task(idx, search_roots);
            }
            if self.tasks[idx].file.is_some() {
                self.read_task(idx, &mut records);
            }
            if !self.tasks[idx].closed {
                any_running = true;
            }
        }
        (records, any_running)
    }

    /// Finishes the turn: when `ok`, runs one final scan and completes any
    /// remaining open Tasks; when aborted/failed, closes remaining Tasks as
    /// cancelled so none stay spinning.
    pub fn end_turn(&mut self, ok: bool) -> Vec<Value> {
        let mut records = Vec::new();
        if ok && !self.forwarded {
            let (scanned, _) = self.scan();
            records.extend(scanned);
        }
        let end_status = if ok { "completed" } else { "cancelled" };
        for task in &mut self.tasks {
            if !task.closed {
                let output = task.report.clone().unwrap_or_default();
                if let Some(rec) = task.close_record(end_status, output) {
                    records.push(rec);
                }
            }
        }
        self.tasks.clear();
        self.calls.clear();
        records
    }

    fn roots(&self) -> Vec<PathBuf> {
        match &self.roots_override {
            Some(roots) => roots.clone(),
            None => agy_data_dirs(),
        }
    }

    fn task_index_for_conversation(&mut self, conversation: &str) -> Option<usize> {
        if let Some(idx) = self
            .tasks
            .iter()
            .position(|task| task.conversation.as_deref() == Some(conversation))
        {
            return Some(idx);
        }
        if let Some(idx) = self
            .tasks
            .iter()
            .position(|task| !task.closed && task.conversation.is_none())
        {
            self.tasks[idx].conversation = Some(conversation.to_owned());
            return Some(idx);
        }
        None
    }

    fn fold_forwarded_call(
        &mut self,
        idx: usize,
        call_id: &str,
        update: &Value,
        now_ms: i64,
    ) -> Option<Value> {
        let task = self.tasks.get_mut(idx)?;
        if task.closed {
            return None;
        }
        let raw_name = update.get("name").and_then(Value::as_str).unwrap_or("");
        let title = update.get("title").and_then(Value::as_str).unwrap_or("");
        let kind = update.get("kind").and_then(Value::as_str).unwrap_or("");
        let raw_input = update
            .get("rawInput")
            .or_else(|| update.get("args"))
            .cloned()
            .unwrap_or(Value::Null);
        let name = canonical_tool_name(raw_name, title, kind, &raw_input);
        let args = normalize_tool_args(&name, title, &raw_input, None, &[]);
        let status = update.get("status").and_then(Value::as_str).unwrap_or("");
        let state = match status {
            "completed" => "done",
            "failed" => "failed",
            _ => "running",
        };
        let output = tool_output_text(update, false)
            .filter(|text| !text.is_empty())
            .map(|text| raw::clip(&text, SUBCALL_OUTPUT_CHARS));

        if let Some(existing) = task.subcalls.iter_mut().find(|sub| sub.id == call_id) {
            if !name.is_empty() && name != "tool" {
                existing.name = name;
            }
            if args.as_object().is_some_and(|map| !map.is_empty()) {
                existing.arguments = args;
            }
            existing.state = state;
            if let Some(out) = output {
                existing.output = Some(out);
            }
            if state != "running" {
                existing.ended_at_ms = Some(now_ms);
            }
        } else {
            task.subcalls.push(SubCall {
                id: call_id.to_owned(),
                parent_id: task.id.clone(),
                name,
                arguments: args,
                state,
                output,
                started_at_ms: Some(now_ms),
                ended_at_ms: (state != "running").then_some(now_ms),
            });
        }
        task.activity = latest_activity(&task.subcalls, &task.steps);
        task.update_record_if_changed()
    }

    fn apply_manage_subagents(&mut self, update: &Value) -> Vec<Value> {
        let raw = update
            .get("rawInput")
            .or_else(|| update.get("args"))
            .unwrap_or(&Value::Null);
        let action = raw
            .get("Action")
            .map(agy_string)
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        let mut records = Vec::new();
        if action == "kill_all" {
            for task in &mut self.tasks {
                if let Some(rec) = task.close_record("cancelled", String::new()) {
                    records.push(rec);
                }
            }
        } else if action == "kill" {
            let ids = parse_string_list(raw.get("ConversationIds"));
            for task in &mut self.tasks {
                if let Some(conv) = &task.conversation
                    && ids.iter().any(|id| id == conv)
                    && let Some(rec) = task.close_record("cancelled", String::new())
                {
                    records.push(rec);
                }
            }
        }
        records
    }

    fn locate_task(&mut self, idx: usize, roots: &[PathBuf]) {
        if self.session_id.is_empty() {
            return;
        }
        let role = self.tasks[idx].role.clone();
        let kind = self.tasks[idx].kind.clone();
        let prompt = self.tasks[idx].prompt.clone();
        let launched_at_ms = self.tasks[idx].launched_at_ms;

        for root in roots {
            let dir = root
                .join("brain")
                .join(&self.session_id)
                .join(".system_generated")
                .join("subagents");
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            let mut paths: Vec<PathBuf> = entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("json"))
                .collect();
            paths.sort();
            for path in paths {
                let Ok(bytes) = fs::read(&path) else {
                    continue;
                };
                let Ok(meta) = serde_json::from_slice::<Value>(&bytes) else {
                    continue;
                };
                let Some(conv_id) = meta
                    .get("conversationId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|id| !id.is_empty())
                else {
                    continue;
                };
                if self.claimed.contains(conv_id) {
                    continue;
                }
                let desc = meta.get("subagentDescriptor").unwrap_or(&Value::Null);
                let meta_role = desc.get("role").and_then(Value::as_str).unwrap_or("").trim();
                let meta_kind = desc
                    .get("typeName")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if (!role.is_empty() && meta_role != role)
                    || (!kind.is_empty() && meta_kind != kind)
                {
                    continue;
                }
                let Some(transcript) = find_agy_transcript(conv_id, roots) else {
                    continue;
                };
                if !agy_opens_with(&transcript, &prompt, launched_at_ms) {
                    continue;
                }
                self.claimed.insert(conv_id.to_owned());
                self.tasks[idx].conversation = Some(conv_id.to_owned());
                self.tasks[idx].file = Some(transcript);
                return;
            }
        }
    }

    fn read_task(&mut self, idx: usize, records: &mut Vec<Value>) {
        let Some(path) = self.tasks[idx].file.clone() else {
            return;
        };
        let Ok(meta) = fs::metadata(&path) else {
            return;
        };
        if meta.len() == self.tasks[idx].size {
            return;
        }
        let Ok(bytes) = fs::read(&path) else {
            return;
        };
        let Some(end) = bytes.iter().rposition(|&b| b == b'\n').map(|pos| pos + 1) else {
            return;
        };
        self.tasks[idx].size = bytes.len() as u64;
        let complete = &bytes[..end];
        let parsed = parse_agy_transcript(complete, &self.tasks[idx].id, &self.session_id);
        let task = &mut self.tasks[idx];
        task.subcalls = parsed.subcalls;
        task.steps = parsed.steps;
        if let Some(report) = parsed.report {
            task.report = Some(report);
        }
        task.activity = latest_activity(&task.subcalls, &task.steps);

        if let Some(report) = task.report.clone()
            && parsed.stopped
        {
            if let Some(rec) = task.close_record("completed", report) {
                records.push(rec);
            }
        } else if let Some(rec) = task.update_record_if_changed() {
            records.push(rec);
        }
    }
}

struct LaunchSpec {
    role: String,
    kind: String,
    prompt: String,
}

fn parse_launches(update: &Value) -> Vec<LaunchSpec> {
    let raw_name = update.get("name").and_then(Value::as_str).unwrap_or("");
    let title = update
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let stripped = title.strip_prefix("Run ").unwrap_or(title);
    if raw_name != "invoke_subagent" && stripped != "invoke_subagent" {
        return Vec::new();
    }
    let raw = update
        .get("rawInput")
        .or_else(|| update.get("args"))
        .unwrap_or(&Value::Null);
    let list: Vec<Value> = match raw.get("Subagents") {
        Some(Value::Array(items)) => items.clone(),
        Some(Value::String(encoded)) => serde_json::from_str::<Vec<Value>>(encoded)
            .unwrap_or_else(|_| vec![raw.clone()]),
        _ => vec![raw.clone()],
    };
    let mut out = Vec::new();
    for item in list {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let role = obj.get("Role").map(agy_string).unwrap_or_default().trim().to_owned();
        let kind = obj
            .get("TypeName")
            .map(agy_string)
            .unwrap_or_default()
            .trim()
            .to_owned();
        let prompt = obj
            .get("Prompt")
            .map(agy_string)
            .unwrap_or_default()
            .trim()
            .to_owned();
        if !role.is_empty() || !prompt.is_empty() {
            out.push(LaunchSpec { role, kind, prompt });
        }
    }
    out
}

fn is_manage_subagents(update: &Value) -> bool {
    let raw_name = update.get("name").and_then(Value::as_str).unwrap_or("");
    let title = update
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let stripped = title.strip_prefix("Run ").unwrap_or(title);
    raw_name == "manage_subagents" || stripped == "manage_subagents"
}

fn parse_string_list(value: Option<&Value>) -> Vec<String> {
    let Some(value) = value else {
        return Vec::new();
    };
    match value {
        Value::Array(items) => items.iter().map(agy_string).filter(|s| !s.is_empty()).collect(),
        Value::String(raw) => serde_json::from_str::<Vec<String>>(raw)
            .unwrap_or_else(|_| vec![agy_string(value)]),
        _ => Vec::new(),
    }
}

/// Unwraps agy's JSON-encoded string arguments (e.g. `"\"cat a.txt\""` -> `"cat a.txt"`).
fn agy_string(value: &Value) -> String {
    let Some(s) = value.as_str() else {
        return String::new();
    };
    if s.starts_with('"')
        && let Ok(unwrapped) = serde_json::from_str::<String>(s)
    {
        return unwrapped;
    }
    s.to_owned()
}

fn unwrap_agy_args(value: &Value) -> Value {
    let Some(map) = value.as_object() else {
        return Value::Object(serde_json::Map::new());
    };
    let mut out = serde_json::Map::with_capacity(map.len());
    for (key, val) in map {
        let decoded = match val {
            Value::String(s) if s.starts_with('"') => serde_json::from_str::<String>(s)
                .map(Value::String)
                .unwrap_or_else(|_| val.clone()),
            Value::String(s) if s.starts_with('{') || s.starts_with('[') => {
                serde_json::from_str::<Value>(s).unwrap_or_else(|_| val.clone())
            }
            _ => val.clone(),
        };
        out.insert(key.clone(), decoded);
    }
    Value::Object(out)
}

/// Matches `<8hex>-<4hex>-<4hex>-<4hex>-<12hex>:<non-empty>` and returns the UUID prefix.
fn uuid_prefix(id: &str) -> Option<&str> {
    let (prefix, rest) = id.split_once(':')?;
    if rest.is_empty() || prefix.len() != 36 {
        return None;
    }
    let bytes = prefix.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if matches!(i, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return None;
            }
        } else if !b.is_ascii_hexdigit() {
            return None;
        }
    }
    Some(prefix)
}

/// Resolves Antigravity's local data directories, matching Alma's `AgyDataDirs`.
#[must_use]
pub fn agy_data_dirs() -> Vec<PathBuf> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    let gemini = std::env::var_os("ANTIGRAVITY_GEMINI_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|h| h.join(".gemini")));
    let mut candidates = Vec::new();
    for var in ["ANTIGRAVITY_APP_DATA_DIR", "JETSKI_APP_DATA_DIR"] {
        if let Some(dir) = std::env::var_os(var).filter(|v| !v.is_empty()) {
            candidates.push(PathBuf::from(dir));
        }
    }
    if let Some(gemini_dir) = gemini {
        candidates.push(gemini_dir.join("antigravity-cli"));
        if let Ok(entries) = fs::read_dir(&gemini_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir()
                    && (path.join("brain").exists() || path.join("presence").exists())
                {
                    candidates.push(path);
                }
            }
        }
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for dir in candidates {
        if seen.insert(dir.clone()) {
            out.push(dir);
        }
    }
    out
}

fn find_agy_transcript(conv_id: &str, roots: &[PathBuf]) -> Option<PathBuf> {
    for root in roots {
        let base = root
            .join("brain")
            .join(conv_id)
            .join(".system_generated")
            .join("logs");
        for name in ["transcript.jsonl", "transcript_full.jsonl"] {
            let candidate = base.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn agy_opens_with(file: &Path, prompt: &str, launched_at_ms: i64) -> bool {
    let Ok(bytes) = fs::read(file) else {
        return false;
    };
    let Some(nl) = bytes.iter().position(|&b| b == b'\n') else {
        return false;
    };
    let Ok(first) = serde_json::from_slice::<Value>(&bytes[..nl]) else {
        return false;
    };
    if let Some(created) = first.get("created_at").and_then(Value::as_str)
        && let Some(created_ms) = parse_rfc3339_ms(created)
        && launched_at_ms > 0
        && created_ms < launched_at_ms.saturating_sub(5_000)
    {
        return false;
    }
    let content = first.get("content").and_then(Value::as_str).unwrap_or("");
    let head: String = prompt.chars().take(80).collect();
    content.contains(&head)
}

struct ParsedTranscript {
    subcalls: Vec<SubCall>,
    steps: Vec<Value>,
    report: Option<String>,
    stopped: bool,
}

fn parse_agy_transcript(bytes: &[u8], task_id: &str, parent_session: &str) -> ParsedTranscript {
    let raw_lines: Vec<&[u8]> = bytes
        .split(|&b| b == b'\n')
        .map(|line| line.strip_suffix(b"\r").unwrap_or(line))
        .filter(|line| !line.is_empty())
        .collect();
    let mut parsed_lines: Vec<(Option<i64>, Value)> = Vec::with_capacity(raw_lines.len());
    for line in &raw_lines {
        if let Ok(val) = serde_json::from_slice::<Value>(line) {
            let step = val.get("step_index").and_then(Value::as_i64);
            parsed_lines.push((step, val));
        }
    }
    // Rewind pass: walk backwards keeping strictly decreasing step_index values,
    // dropping abandoned branches before a rewind (matching Alma's `parseAgySpan`).
    let mut keep = vec![false; parsed_lines.len()];
    let mut floor = i64::MAX;
    for i in (0..parsed_lines.len()).rev() {
        if let Some(step) = parsed_lines[i].0 {
            if step >= 0 && step < floor {
                keep[i] = true;
                floor = step;
            }
        }
    }

    enum WaitingCall {
        Tool(usize),
        SendMessage,
    }

    let mut subcalls: Vec<SubCall> = Vec::new();
    let mut steps: Vec<Value> = Vec::new();
    let mut waiting: Vec<WaitingCall> = Vec::new();
    let mut report: Option<String> = None;
    let mut last_kept: Option<&Value> = None;

    for (idx, (step_opt, entry)) in parsed_lines.iter().enumerate() {
        if !keep[idx] {
            continue;
        }
        last_kept = Some(entry);
        let step_num = step_opt.unwrap_or(0);
        let created_ms = entry
            .get("created_at")
            .and_then(Value::as_str)
            .and_then(parse_rfc3339_ms);
        match entry.get("type").and_then(Value::as_str).unwrap_or("") {
            "PLANNER_RESPONSE" => {
                waiting.clear();
                if let Some(text) = entry
                    .get("content")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    steps.push(json!({ "kind": "text", "text": text }));
                }
                let calls = entry
                    .get("tool_calls")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                for (call_idx, call) in calls.iter().enumerate() {
                    let raw_name = call.get("name").and_then(Value::as_str).unwrap_or("");
                    let decoded_args = unwrap_agy_args(call.get("args").unwrap_or(&Value::Null));
                    if raw_name == "send_message" {
                        let recipient = decoded_args
                            .get("Recipient")
                            .or_else(|| decoded_args.get("to"))
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim();
                        if !parent_session.is_empty()
                            && recipient.eq_ignore_ascii_case(parent_session)
                        {
                            let msg = decoded_args
                                .get("Message")
                                .or_else(|| decoded_args.get("message"))
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .trim();
                            if !msg.is_empty() {
                                report = Some(msg.to_owned());
                            }
                        }
                        waiting.push(WaitingCall::SendMessage);
                        continue;
                    }
                    let name = canonical_tool_name(raw_name, raw_name, "", &decoded_args);
                    let args = normalize_tool_args(&name, raw_name, &decoded_args, None, &[]);
                    let sub_id = format!("{task_id}/{step_num}:{call_idx}");
                    let pos = subcalls.len();
                    subcalls.push(SubCall {
                        id: sub_id,
                        parent_id: task_id.to_owned(),
                        name,
                        arguments: args,
                        state: "running",
                        output: None,
                        started_at_ms: created_ms,
                        ended_at_ms: None,
                    });
                    waiting.push(WaitingCall::Tool(pos));
                }
            }
            "GENERIC" => {
                if waiting.is_empty() {
                    continue;
                }
                let next = waiting.remove(0);
                let WaitingCall::Tool(pos) = next else {
                    continue;
                };
                let is_error = entry.get("status").and_then(Value::as_str) == Some("ERROR");
                let raw_text = entry
                    .get("content")
                    .and_then(Value::as_str)
                    .or_else(|| entry.get("error").and_then(Value::as_str))
                    .unwrap_or("");
                let stripped = strip_agy_result_header(raw_text);
                let sub = &mut subcalls[pos];
                sub.state = if is_error { "failed" } else { "done" };
                if !stripped.is_empty() {
                    sub.output = Some(raw::clip(stripped, SUBCALL_OUTPUT_CHARS));
                }
                sub.ended_at_ms = created_ms;
            }
            _ => {}
        }
    }

    let stopped = last_kept.is_some_and(|last| {
        last.get("type").and_then(Value::as_str) == Some("PLANNER_RESPONSE")
            && last
                .get("tool_calls")
                .and_then(Value::as_array)
                .is_none_or(Vec::is_empty)
    });

    ParsedTranscript {
        subcalls,
        steps,
        report,
        stopped,
    }
}

fn strip_agy_result_header(text: &str) -> &str {
    let mut rest = text;
    loop {
        if let Some(after) = rest
            .strip_prefix("Created At:")
            .or_else(|| rest.strip_prefix("Completed At:"))
        {
            match after.find('\n') {
                Some(nl) => rest = &after[nl + 1..],
                None => return "",
            }
        } else {
            break;
        }
    }
    rest.strip_prefix('\n').unwrap_or(rest).trim()
}

fn latest_activity(subcalls: &[SubCall], steps: &[Value]) -> Option<String> {
    if let Some(running) = subcalls.iter().rev().find(|sub| sub.state == "running") {
        return Some(running.summary_line());
    }
    if let Some(last_call) = subcalls.last() {
        return Some(last_call.summary_line());
    }
    steps
        .iter()
        .rev()
        .find_map(|step| step.get("text").and_then(Value::as_str))
        .map(|text| one_line(text, 80))
        .filter(|line| !line.is_empty())
}

fn first_arg_preview(args: &Value) -> Option<String> {
    let map = args.as_object()?;
    for key in [
        "command",
        "path",
        "file_path",
        "pattern",
        "query",
        "url",
        "description",
    ] {
        if let Some(val) = map.get(key).and_then(Value::as_str) {
            let line = one_line(val, 80);
            if !line.is_empty() {
                return Some(line);
            }
        }
    }
    None
}

fn one_line(text: &str, limit: usize) -> String {
    let line = text.trim().lines().next().unwrap_or("").trim();
    let chars: Vec<char> = line.chars().collect();
    if chars.len() > limit {
        let mut s: String = chars[..limit.saturating_sub(1)].iter().collect();
        s.push('…');
        s
    } else {
        line.to_owned()
    }
}

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Parses an RFC 3339 timestamp (`YYYY-MM-DDTHH:MM:SS[.frac](Z|±HH:MM)`) into
/// Unix epoch milliseconds without external date crates.
fn parse_rfc3339_ms(input: &str) -> Option<i64> {
    let s = input.trim();
    if s.len() < 20 {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' || !matches!(bytes[10], b'T' | b't' | b' ') {
        return None;
    }
    if bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    let hour: i64 = s[11..13].parse().ok()?;
    let minute: i64 = s[14..16].parse().ok()?;
    let second: i64 = s[17..19].parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    if !(0..=23).contains(&hour) || !(0..=59).contains(&minute) || !(0..=60).contains(&second) {
        return None;
    }
    let mut idx = 19;
    let mut millis: i64 = 0;
    if idx < bytes.len() && bytes[idx] == b'.' {
        idx += 1;
        let start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        let frac = &s[start..idx];
        if !frac.is_empty() {
            let mut scale = 100;
            for b in frac.bytes().take(3) {
                millis += i64::from(b - b'0') * scale;
                scale /= 10;
            }
        }
    }
    let tz = &s[idx..];
    let offset_secs: i64 = if tz.eq_ignore_ascii_case("z") {
        0
    } else if tz.len() == 6 && matches!(tz.as_bytes()[0], b'+' | b'-') && tz.as_bytes()[3] == b':'
    {
        let sign: i64 = if tz.as_bytes()[0] == b'-' { -1 } else { 1 };
        let tz_h: i64 = tz[1..3].parse().ok()?;
        let tz_m: i64 = tz[4..6].parse().ok()?;
        sign * (tz_h * 3600 + tz_m * 60)
    } else {
        return None;
    };
    let days = days_from_civil(year, month, day);
    let secs = days * 86_400 + hour * 3600 + minute * 60 + second - offset_secs;
    Some(secs * 1000 + millis)
}

/// Howard Hinnant's civil-to-days algorithm (days since 1970-01-01).
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = i64::from(month);
    let d = i64::from(day);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN: &str = "71b76260-38c5-47a5-a944-3f23d43f22c7";
    const SUB_A: &str = "19eaa759-606c-49e8-9cfb-78d88a73ea51";
    const SUB_B: &str = "e1197961-021d-43c6-b012-c706436e4350";

    fn write_file(root: &Path, rel: &str, text: &str) {
        let p = root.join("brain").join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
    }

    fn write_subagent_open(root: &Path, conv: &str, role: &str, prompt: &str, created: &str) -> String {
        write_file(
            root,
            &format!("{MAIN}/.system_generated/subagents/{conv}.json"),
            &format!(
                r#"{{"conversationId":"{conv}","subagentDescriptor":{{"typeName":"research","role":"{role}"}},"state":"SUBAGENT_STATE_ALIVE"}}"#
            ),
        );
        let first = format!(
            r#"{{"step_index":0,"source":"SYSTEM","type":"SYSTEM_MESSAGE","status":"DONE","created_at":"{created}","content":"<SYSTEM_MESSAGE>\n[Message] sender={MAIN} content={prompt}\n</SYSTEM_MESSAGE>"}}"#
        ) + "\n";
        write_file(
            root,
            &format!("{conv}/.system_generated/logs/transcript.jsonl"),
            &first,
        );
        first
    }

    #[test]
    fn disk_polling_tracks_subagent_calls_and_closes_on_report() {
        let dir = tempfile::tempdir().unwrap();
        let mut tracker = AgySubagents::new();
        tracker.set_roots_override(vec![dir.path().to_path_buf()]);
        let launch_ms = parse_rfc3339_ms("2026-12-23T17:42:20Z").unwrap();

        let launch = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "call_1",
            "name": "invoke_subagent",
            "status": "in_progress",
            "title": "Run invoke_subagent",
            "rawInput": { "Role": "File A Reader", "TypeName": "research", "Prompt": "Read a.txt" }
        });
        let FoldOutcome::Handled(started) = tracker.fold(MAIN, &launch, launch_ms) else {
            panic!("expected launch to be handled");
        };
        assert_eq!(started.len(), 1);
        assert_eq!(started[0]["type"], json!("tool_execution_start"));
        assert_eq!(started[0]["toolName"], json!("Task"));
        assert_eq!(started[0]["details"]["subagent"]["role"], json!("File A Reader"));
        assert_eq!(started[0]["details"]["subagent"]["status"], json!("running"));

        // The 10ms completion of `invoke_subagent` is swallowed while the subagent runs.
        let quick_end = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call_1",
            "name": "invoke_subagent",
            "status": "completed",
        });
        let FoldOutcome::Handled(swallowed) = tracker.fold(MAIN, &quick_end, launch_ms + 10) else {
            panic!("expected completion to be swallowed");
        };
        assert!(swallowed.is_empty());
        assert!(tracker.has_polling_tasks());

        let first = write_subagent_open(
            dir.path(),
            SUB_A,
            "File A Reader",
            "Read a.txt",
            "2026-12-23T17:42:22Z",
        );
        let reads = r#"{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"run_command","args":{"CommandLine":"\"cat a.txt\""}}]}"#.to_owned() + "\n";
        let read_done = r#"{"step_index":2,"type":"GENERIC","status":"DONE","content":"Created At: 2026-12-23T17:42:27+08:00\nCompleted At: 2026-12-23T17:42:27+08:00\nalpha"}"#.to_owned() + "\n";
        let tells = format!(
            r#"{{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{{"name":"send_message","args":{{"Message":"\"The word is alpha\"","Recipient":"\"{MAIN}\""}}}}]}}"#
        ) + "\n";
        let sent = r#"{"step_index":4,"type":"GENERIC","status":"DONE","content":"Message sent."}"#.to_owned() + "\n";
        let ends = r#"{"step_index":5,"type":"PLANNER_RESPONSE","status":"DONE","content":"Reported findings to parent agent."}"#.to_owned() + "\n";

        let log_rel = format!("{SUB_A}/.system_generated/logs/transcript.jsonl");
        write_file(dir.path(), &log_rel, &format!("{first}{reads}{}", &read_done[..20]));
        let (updates, running) = tracker.scan();
        assert!(running);
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0]["type"], json!("tool_execution_update"));
        assert_eq!(updates[0]["details"]["subCalls"][0]["name"], json!("bash"));
        assert_eq!(updates[0]["details"]["subCalls"][0]["arguments"]["command"], json!("cat a.txt"));
        assert_eq!(updates[0]["details"]["subCalls"][0]["state"], json!("running"));

        write_file(dir.path(), &log_rel, &format!("{first}{reads}{read_done}{tells}{sent}"));
        let (updates, running) = tracker.scan();
        assert!(running);
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0]["details"]["subCalls"][0]["state"], json!("done"));
        assert_eq!(updates[0]["details"]["subCalls"][0]["output"], json!("alpha"));

        write_file(dir.path(), &log_rel, &format!("{first}{reads}{read_done}{tells}{sent}{ends}"));
        let (done, running) = tracker.scan();
        assert!(!running);
        assert_eq!(done.len(), 1);
        assert_eq!(done[0]["type"], json!("tool_execution_end"));
        assert_eq!(done[0]["isError"], json!(false));
        assert_eq!(done[0]["result"]["content"][0]["text"], json!("The word is alpha"));
        assert_eq!(done[0]["result"]["details"]["subagent"]["status"], json!("completed"));
        assert_eq!(done[0]["result"]["details"]["subCalls"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn batch_subagents_and_forwarded_uuid_calls_are_nested() {
        let mut tracker = AgySubagents::new();
        let batch = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": format!("{MAIN}:2"),
            "name": "invoke_subagent",
            "status": "in_progress",
            "rawInput": { "Subagents": r#"[{"Role":"One","Prompt":"p1"},{"Role":"Two","Prompt":"p2"}]"# }
        });
        let FoldOutcome::Handled(started) = tracker.fold(MAIN, &batch, 100) else {
            panic!("expected batch handled");
        };
        assert_eq!(started.len(), 2);
        assert_eq!(started[0]["toolCallId"], json!(format!("{MAIN}:2")));
        assert_eq!(started[1]["toolCallId"], json!(format!("{MAIN}:2/2")));
        assert!(!tracker.has_polling_tasks(), "forwarded mode skips disk polling");

        let sub_call = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": format!("{SUB_B}:1"),
            "name": "run_command",
            "status": "in_progress",
            "rawInput": { "CommandLine": "ls" }
        });
        let FoldOutcome::Handled(nested) = tracker.fold(MAIN, &sub_call, 200) else {
            panic!("expected forwarded subagent call nested");
        };
        assert_eq!(nested[0]["toolCallId"], json!(format!("{MAIN}:2")));
        assert_eq!(nested[0]["details"]["subCalls"][0]["name"], json!("bash"));

        let ended = tracker.end_turn(true);
        assert_eq!(ended.len(), 2);
        assert_eq!(ended[0]["type"], json!("tool_execution_end"));
        assert_eq!(ended[1]["type"], json!("tool_execution_end"));
    }

    #[test]
    fn rfc3339_parses_utc_and_offset() {
        let utc = parse_rfc3339_ms("2026-12-23T09:42:27Z").unwrap();
        let plus8 = parse_rfc3339_ms("2026-12-23T17:42:27+08:00").unwrap();
        assert_eq!(utc, plus8);
    }
}
