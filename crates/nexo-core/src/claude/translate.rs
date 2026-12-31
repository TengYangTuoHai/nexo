//! Claude Code's stream-json messages, translated into the daemon's one record
//! vocabulary.
//!
//! The CLI speaks Anthropic's message shapes, not Pi's: assistant content blocks
//! are `text`, `thinking` and `tool_use` rather than `text`, `thinking` and
//! `toolCall`; a tool's answer arrives as a `user` message holding `tool_result`
//! blocks; and a turn ends with a `result` object carrying the outcome. This
//! module is the only place that knows those differences, which is what keeps the
//! projection, the store and the protocol unchanged by a third agent.
//!
//! Two of the CLI's messages are deliberately not rows: a subagent's output
//! (`parent_tool_use_id` names the tool call that spawned it) belongs inside the
//! tool call's output, and a `user` message the CLI injects for its own notices
//! ("[Request interrupted by user]") is not something the person typed.

use super::{ModelRow, State, SubagentCall, SubagentState, TaskState};
use crate::projection::raw;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const SUBCALL_OUTPUT_CHARS: usize = 2_000;

/// The options a permission dialog offers. The daemon's answer is the label.
pub const ALLOW_LABEL: &str = "Allow once";
pub const ALLOW_ALWAYS_LABEL: &str = "Always allow";
pub const DENY_LABEL: &str = "Deny";

/// One message from the CLI's stdout, as the records the fold reads.
#[must_use]
pub fn message(state: &mut State, message: &Value) -> Vec<Value> {
    let kind = message.get("type").and_then(Value::as_str).unwrap_or("");
    if matches!(kind, "assistant" | "stream_event")
        && state.pending_abort.as_ref().is_some_and(|pending| {
            pending.acknowledged && state.pending_turns.front() == Some(&pending.turn)
        })
    {
        return Vec::new();
    }
    match kind {
        "system" => system(state, message),
        "assistant" => assistant(state, message),
        "user" => user(state, message),
        "stream_event" => stream_event(state, message),
        "result" => result(state, message),
        _ => Vec::new(),
    }
}

/// The opening `system/init` message: the session's identity, its model and its
/// permission mode. The record is the same `get_state` answer a command receives,
/// so a thread learns its session the moment the process names it.
///
/// A local command's output (`/compact`, `/cost`) arrives on this type too; it is
/// a row, because a command whose output nobody sees is a command nobody can use.
fn system(state: &mut State, message: &Value) -> Vec<Value> {
    match message.get("subtype").and_then(Value::as_str).unwrap_or("") {
        "init" => {}
        "local_command_output" => {
            let content = message.get("content").and_then(Value::as_str).unwrap_or("");
            if content.trim().is_empty() {
                return Vec::new();
            }
            return vec![json!({
                "type": "message_end",
                "message": {
                    "role": "assistant",
                    "content": [{ "type": "text", "text": content }],
                },
            })];
        }
        // The CLI compacted the conversation. The boundary is the whole event:
        // it names the token count the prompt had reached, while the summary
        // itself is internal context and never arrives on this stream, so the
        // marker says what happened without offering text it does not have.
        "compact_boundary" => {
            let tokens_before = message
                .get("compactMetadata")
                .and_then(|meta| meta.get("preTokens"))
                .and_then(Value::as_u64);
            return vec![json!({
                "type": "compaction",
                "summary": "",
                "items": Value::Null,
                "tokensBefore": tokens_before,
            })];
        }
        "task_started" | "task_progress" | "task_updated" | "task_notification" => {
            return task(state, message);
        }
        _ => return Vec::new(),
    }
    if let Some(id) = message.get("session_id").and_then(Value::as_str) {
        state.session_id = Some(id.to_owned());
    }
    if let Some(model) = message.get("model").and_then(Value::as_str) {
        state.adopt_reported_model(model);
    }
    let mode = message
        .get("permissionMode")
        .and_then(Value::as_str)
        .filter(|mode| !mode.trim().is_empty())
        .map(super::canonical_permission_mode);
    if let Some(mode) = mode {
        state.permission_mode = Some(mode.to_owned());
    }
    /* Commands whose UX is bound to a terminal (`exit`, `statusline`) are not
     * things this composer can carry out, and offering one that would end the
     * session is worse than not offering it. */
    if let Some(terminal) = message
        .get("terminal_slash_commands")
        .and_then(Value::as_array)
    {
        state.terminal_commands = terminal
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect();
        let hidden = state.terminal_commands.clone();
        state
            .commands
            .retain(|command| !hidden.contains(&command.name));
    }
    let mut records = vec![state_record(state)];
    if let Some(mode) = mode {
        records.push(json!({ "type": "work_mode_update", "mode": mode }));
    }
    records
}

/// One background task as Claude Code reports it: `task_started` opens a job,
/// `task_progress` updates its detail, `task_updated` carries status patches,
/// and `task_notification` closes it with the output file's path. The task id is
/// the job id; a task that was never started still appears when a progress or
/// notification names it.
fn task(state: &mut State, message: &Value) -> Vec<Value> {
    let subtype = message.get("subtype").and_then(Value::as_str).unwrap_or("");
    let Some(id) = message
        .get("task_id")
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty())
    else {
        return Vec::new();
    };
    let now = now_ms();
    if !state.tasks.contains_key(id) {
        let label = task_label(message)
            .or_else(|| text_field(message, "summary"))
            .unwrap_or_else(|| id.to_owned());
        let kind = text_field(message, "task_type").unwrap_or_else(|| "task".to_owned());
        state.tasks.insert(
            id.to_owned(),
            TaskState {
                label,
                kind,
                status: "running".to_owned(),
                started_at_ms: now,
                ..TaskState::default()
            },
        );
    }
    if let Some(task) = state.tasks.get_mut(id) {
        if let Some(label) = task_label(message) {
            task.label = label;
        }
        if let Some(kind) = text_field(message, "task_type") {
            task.kind = kind;
        }
        if let Some(file) = message
            .get("output_file")
            .and_then(Value::as_str)
            .or_else(|| message.get("outputFile").and_then(Value::as_str))
            .filter(|file| !file.trim().is_empty())
        {
            task.output_file = Some(PathBuf::from(file));
        }
        match subtype {
            "task_started" => task.status = "running".to_owned(),
            "task_progress" => {
                task.status = "running".to_owned();
                if let Some(detail) =
                    text_field(message, "summary").or_else(|| text_field(message, "last_tool_name"))
                {
                    task.detail = Some(detail);
                }
            }
            "task_updated" => {
                let patch = message.get("patch").unwrap_or(&Value::Null);
                if let Some(description) = text_field(patch, "description") {
                    task.label = description;
                }
                if let Some(error) = text_field(patch, "error") {
                    task.detail = Some(error);
                }
                if let Some(status) = patch
                    .get("status")
                    .and_then(Value::as_str)
                    .and_then(job_status)
                {
                    task.status = status.to_owned();
                    if !matches!(status, "running" | "stopping") && task.completed_at_ms.is_none() {
                        task.completed_at_ms = patch
                            .get("end_time")
                            .and_then(Value::as_i64)
                            .filter(|time| *time > 0)
                            .or(Some(now));
                    }
                }
            }
            "task_notification" => {
                if let Some(status) = message
                    .get("status")
                    .and_then(Value::as_str)
                    .and_then(job_status)
                {
                    task.status = status.to_owned();
                } else if task.status == "running" {
                    task.status = "completed".to_owned();
                }
                if let Some(summary) = text_field(message, "summary") {
                    task.detail = Some(summary);
                }
                if task.completed_at_ms.is_none() {
                    task.completed_at_ms = Some(now);
                }
            }
            _ => {}
        }
        let mut records = vec![json!({
            "type": "job_update",
            "id": id,
            "label": task.label,
            "kind": task.kind,
            "status": task.status,
            "detail": task.detail,
            "startedAt": task.started_at_ms,
            "completedAt": task.completed_at_ms,
        })];
        let task_status = task.status.clone();
        let task_detail = task.detail.clone();
        let task_label = task.label.clone();
        if let Some(update) =
            sync_background_subagent_from_task(state, id, message, &task_label, &task_status, task_detail.as_deref())
        {
            records.push(update);
        }
        return records;
    }
    Vec::new()
}

/// A task's human label: Claude's description, else a workflow's name or the
/// first line of a prompt.
fn task_label(message: &Value) -> Option<String> {
    text_field(message, "description")
        .or_else(|| text_field(message, "workflow_name"))
        .or_else(|| {
            text_field(message, "prompt").map(|prompt| {
                prompt
                    .lines()
                    .next()
                    .unwrap_or("")
                    .trim()
                    .chars()
                    .take(120)
                    .collect()
            })
        })
        .filter(|label| !label.is_empty())
}

/// A non-empty string field, trimmed.
fn text_field(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

/// The daemon's job status for Claude's task status word.
fn job_status(raw: &str) -> Option<&'static str> {
    match raw {
        "pending" | "running" => Some("running"),
        "stopping" => Some("stopping"),
        "completed" => Some("completed"),
        "failed" => Some("failed"),
        "killed" | "stopped" => Some("killed"),
        _ => None,
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

/// One assistant step. Its content is the whole step — text, thoughts and the
/// calls it asked for — and it closes whatever the streamed deltas opened.
fn assistant(state: &mut State, message: &Value) -> Vec<Value> {
    if let Some(parent) = message
        .get("parent_tool_use_id")
        .and_then(Value::as_str)
        .filter(|parent| !parent.is_empty())
    {
        return capture_subagent_assistant(state, parent, message);
    }
    // The durable message is the authority on this step: a block still open on
    // the wire is superseded by the blocks it carries.
    state.thinking_open = None;
    let body = message.get("message").unwrap_or(&Value::Null);
    if let Some(usage) = body.get("usage").filter(|value| value.is_object())
        && let Some(used) = context_used(usage)
    {
        state.context_used = Some(used);
    }
    let content = body.get("content").and_then(Value::as_array);
    let mut blocks = Vec::new();
    let mut launched_subagents = Vec::new();
    for block in content.into_iter().flatten() {
        match block.get("type").and_then(Value::as_str).unwrap_or("") {
            "text" => {
                let text = block.get("text").and_then(Value::as_str).unwrap_or("");
                if !text.is_empty() {
                    blocks.push(json!({ "type": "text", "text": text }));
                }
            }
            "thinking" => {
                let thinking = block.get("thinking").and_then(Value::as_str).unwrap_or("");
                if !thinking.is_empty() {
                    blocks.push(json!({ "type": "thinking", "thinking": thinking }));
                }
            }
            "tool_use" => {
                let Some(name) = block.get("name").and_then(Value::as_str) else {
                    continue;
                };
                let id = block.get("id").and_then(Value::as_str).unwrap_or_default();
                let input = block.get("input").cloned().unwrap_or(Value::Null);
                if !id.is_empty() && is_subagent_tool(name, &input) {
                    let sub = init_subagent_state(name, &input);
                    let details = subagent_details_value(&sub);
                    state.subagents.insert(id.to_owned(), sub);
                    launched_subagents.push(json!({
                        "type": "tool_execution_update",
                        "toolCallId": id,
                        "details": details,
                    }));
                }
                blocks.push(json!({
                    "type": "toolCall",
                    "id": id,
                    "name": name,
                    "arguments": input,
                }));
            }
            _ => {}
        }
    }
    if blocks.is_empty() {
        return Vec::new();
    }
    let mut records = open_turn(state);
    let stop_reason = body
        .get("stop_reason")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let mut row = json!({
        "role": "assistant",
        "content": blocks,
    });
    if let Some(stop_reason) = stop_reason {
        row["stopReason"] = json!(stop_reason);
    }
    records.push(json!({ "type": "message_end", "message": row }));
    records.extend(launched_subagents);
    records
}

/// A `user` message from the CLI. Only two kinds are rows or outcomes: the answers
/// to tool calls, which close their calls, and the replay of a prompt this daemon
/// wrote, which is the transcript row for a queued prompt. The CLI's own notices
/// arrive as plain text and are dropped.
fn user(state: &mut State, message: &Value) -> Vec<Value> {
    if let Some(parent) = message
        .get("parent_tool_use_id")
        .and_then(Value::as_str)
        .filter(|parent| !parent.is_empty())
    {
        return capture_subagent_user(state, parent, message);
    }
    let body = message.get("message").unwrap_or(&Value::Null);
    let Some(content) = body.get("content").and_then(Value::as_array) else {
        return Vec::new();
    };

    let mut results = Vec::new();
    for block in content {
        if block.get("type").and_then(Value::as_str) != Some("tool_result") {
            continue;
        }
        let Some(id) = block.get("tool_use_id").and_then(Value::as_str) else {
            continue;
        };
        let failed = block
            .get("is_error")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let raw_content = block.get("content").cloned().unwrap_or(Value::Null);
        let images = tool_result_images(&raw_content);
        let subagent_details = finish_subagent_tool_result(state, id, failed, &raw_content, message);
        let result = if images.is_empty() && subagent_details.is_none() {
            raw_content
        } else {
            let mut details = match subagent_details {
                Some(Value::Object(map)) => map,
                _ => serde_json::Map::new(),
            };
            if !images.is_empty() {
                details.insert("images".to_owned(), Value::Array(images));
            }
            json!({ "content": raw_content, "details": Value::Object(details) })
        };
        results.push(json!({
            "type": "tool_execution_end",
            "toolCallId": id,
            "isError": failed,
            "result": result,
        }));
    }
    if !results.is_empty() {
        return results;
    }

    if message.get("isReplay").and_then(Value::as_bool) != Some(true) {
        return Vec::new();
    }
    vec![json!({
        "type": "message_end",
        "message": { "role": "user", "content": replay_content(content) },
    })]
}

fn is_subagent_tool(name: &str, input: &Value) -> bool {
    if matches!(name, "Task" | "Agent" | "task" | "agent") {
        return true;
    }
    input
        .get("subagent_type")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty())
        && input
            .get("prompt")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
}

fn init_subagent_state(name: &str, input: &Value) -> SubagentState {
    let prompt = text_field(input, "prompt");
    let role = text_field(input, "description")
        .or_else(|| text_field(input, "name"))
        .or_else(|| {
            prompt
                .as_deref()
                .map(|p| p.lines().next().unwrap_or("").trim().chars().take(80).collect())
        })
        .unwrap_or_else(|| name.to_owned());
    let kind = text_field(input, "subagent_type");
    let model = text_field(input, "model");
    let background = input
        .get("run_in_background")
        .or_else(|| input.get("background"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    SubagentState {
        id: None,
        role,
        kind,
        model,
        prompt,
        status: "running",
        activity: None,
        background,
        steps: Vec::new(),
        subcalls: Vec::new(),
    }
}

fn subagent_details_value(sub: &SubagentState) -> Value {
    let mut info = serde_json::Map::new();
    if let Some(id) = &sub.id
        && !id.is_empty()
    {
        info.insert("id".to_owned(), json!(id));
    }
    if !sub.role.is_empty() {
        info.insert("role".to_owned(), json!(sub.role));
    }
    if let Some(kind) = &sub.kind {
        info.insert("kind".to_owned(), json!(kind));
    }
    if let Some(model) = &sub.model {
        info.insert("model".to_owned(), json!(model));
    }
    if let Some(prompt) = &sub.prompt {
        info.insert("prompt".to_owned(), json!(prompt));
    }
    info.insert(
        "status".to_owned(),
        json!(if sub.status.is_empty() { "running" } else { sub.status }),
    );
    if sub.background {
        info.insert("background".to_owned(), json!(true));
    }
    if let Some(activity) = &sub.activity
        && !activity.is_empty()
    {
        info.insert("activity".to_owned(), json!(activity));
    }
    if !sub.steps.is_empty() {
        info.insert("steps".to_owned(), Value::Array(sub.steps.clone()));
    }
    let mut details = serde_json::Map::new();
    details.insert("subagent".to_owned(), Value::Object(info));
    if !sub.subcalls.is_empty() {
        let calls: Vec<Value> = sub
            .subcalls
            .iter()
            .map(|call| {
                json!({
                    "id": call.id,
                    "parentId": call.parent_id,
                    "name": call.name,
                    "arguments": call.arguments,
                    "state": call.state,
                    "output": call.output,
                    "details": Value::Null,
                    "startedAtMs": call.started_at_ms,
                    "endedAtMs": call.ended_at_ms,
                })
            })
            .collect();
        details.insert("subCalls".to_owned(), Value::Array(calls));
    }
    Value::Object(details)
}

/// Captures one subagent assistant step for the `Task` / `Agent` call that
/// spawned it and emits a live `tool_execution_update` so the UI shows what the
/// subagent is doing while it runs, without leaking child messages into the
/// main transcript.
fn capture_subagent_assistant(state: &mut State, parent: &str, message: &Value) -> Vec<Value> {
    let body = message.get("message").unwrap_or(&Value::Null);
    let Some(content) = body.get("content").and_then(Value::as_array) else {
        return Vec::new();
    };
    let now = now_ms();
    let entry = state.subagents.entry(parent.to_owned()).or_insert_with(|| SubagentState {
        status: "running",
        ..SubagentState::default()
    });
    if entry.status.is_empty() {
        entry.status = "running";
    }
    if entry.model.is_none()
        && let Some(model) = body
            .get("model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|m| !m.is_empty())
    {
        entry.model = Some(model.to_owned());
    }
    let mut changed = false;
    for block in content {
        match block.get("type").and_then(Value::as_str).unwrap_or("") {
            "text" => {
                let text = block.get("text").and_then(Value::as_str).unwrap_or("");
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    entry.steps.push(json!({ "kind": "text", "text": trimmed }));
                    if let Some(first) = trimmed.lines().next().map(str::trim).filter(|l| !l.is_empty()) {
                        entry.activity = Some(first.chars().take(120).collect());
                    }
                    changed = true;
                }
            }
            "tool_use" => {
                let Some(name) = block.get("name").and_then(Value::as_str) else {
                    continue;
                };
                let input = block.get("input").cloned().unwrap_or(Value::Null);
                let summary = tool_step_summary(&input);
                entry.steps.push(json!({
                    "kind": "call",
                    "name": name,
                    "text": summary.as_deref().map_or(Value::Null, |s| json!(s)),
                }));
                let call_id = block
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("{parent}:sub:{}", entry.subcalls.len() + 1));
                if !entry.subcalls.iter().any(|c| c.id == call_id) {
                    entry.subcalls.push(SubagentCall {
                        id: call_id,
                        parent_id: parent.to_owned(),
                        name: name.to_owned(),
                        arguments: input,
                        state: "running",
                        output: None,
                        started_at_ms: Some(now),
                        ended_at_ms: None,
                    });
                }
                entry.activity = Some(match summary {
                    Some(s) => format!("{name} · {s}"),
                    None => name.to_owned(),
                });
                changed = true;
            }
            _ => {}
        }
    }
    if !changed {
        return Vec::new();
    }
    vec![json!({
        "type": "tool_execution_update",
        "toolCallId": parent,
        "details": subagent_details_value(entry),
    })]
}

/// Captures a child `user` `tool_result` frame inside a Claude subagent and
/// settles the matching nested sub-call live.
fn capture_subagent_user(state: &mut State, parent: &str, message: &Value) -> Vec<Value> {
    let body = message.get("message").unwrap_or(&Value::Null);
    let Some(content) = body.get("content").and_then(Value::as_array) else {
        return Vec::new();
    };
    let Some(entry) = state.subagents.get_mut(parent) else {
        return Vec::new();
    };
    let now = now_ms();
    let mut changed = false;
    for block in content {
        if block.get("type").and_then(Value::as_str) != Some("tool_result") {
            continue;
        }
        let Some(id) = block.get("tool_use_id").and_then(Value::as_str) else {
            continue;
        };
        let failed = block
            .get("is_error")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let output = raw::clip(&raw::result_text(block.get("content")), SUBCALL_OUTPUT_CHARS);
        if let Some(sub) = entry.subcalls.iter_mut().find(|c| c.id == id) {
            sub.state = if failed { "failed" } else { "done" };
            if !output.is_empty() {
                sub.output = Some(output);
            }
            sub.ended_at_ms = Some(now);
            changed = true;
        }
    }
    if !changed {
        return Vec::new();
    }
    vec![json!({
        "type": "tool_execution_update",
        "toolCallId": parent,
        "details": subagent_details_value(entry),
    })]
}

fn extract_agent_id(raw_content: &Value, message: &Value) -> Option<String> {
    if let Some(id) = message
        .pointer("/toolUseResult/agentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(id.to_owned());
    }
    let text = raw::result_text(Some(raw_content));
    for line in text.lines() {
        let lower = line.to_ascii_lowercase();
        if let Some(pos) = lower.find("agentid") {
            let after = &line[pos + "agentid".len()..];
            let trimmed = after.trim_start_matches(|c: char| c.is_whitespace() || c == ':' || c == '=');
            let token: String = trimmed
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .collect();
            if !token.is_empty() {
                return Some(token);
            }
        }
    }
    None
}

fn is_async_subagent_launch(sub: Option<&SubagentState>, raw_content: &Value, message: &Value) -> bool {
    if message.pointer("/toolUseResult/isAsync").and_then(Value::as_bool) == Some(true) {
        return true;
    }
    if message.pointer("/toolUseResult/status").and_then(Value::as_str) == Some("async_launched") {
        return true;
    }
    if sub.is_some_and(|s| s.background) {
        return true;
    }
    raw::result_text(Some(raw_content))
        .trim_start()
        .starts_with("Async agent launched")
}

fn finish_subagent_tool_result(
    state: &mut State,
    call_id: &str,
    failed: bool,
    raw_content: &Value,
    message: &Value,
) -> Option<Value> {
    let mut sub = state.subagents.remove(call_id)?;
    let async_launch = !failed && is_async_subagent_launch(Some(&sub), raw_content, message);
    let agent_id = extract_agent_id(raw_content, message);
    if let Some(ref aid) = agent_id {
        sub.id = Some(aid.clone());
    }
    if async_launch {
        sub.background = true;
        sub.status = "running";
        if let Some(aid) = agent_id {
            state.subagent_by_agent_id.insert(aid, call_id.to_owned());
        }
        let details = subagent_details_value(&sub);
        state.subagents.insert(call_id.to_owned(), sub);
        return Some(details);
    }
    sub.status = if failed { "failed" } else { "completed" };
    if !failed {
        sub.activity = None;
    }
    for call in &mut sub.subcalls {
        if call.state == "running" {
            call.state = if failed { "failed" } else { "done" };
        }
    }
    if sub.steps.is_empty() && sub.subcalls.is_empty() && sub.role.is_empty() {
        return None;
    }
    Some(subagent_details_value(&sub))
}

fn sync_background_subagent_from_task(
    state: &mut State,
    task_id: &str,
    message: &Value,
    label: &str,
    task_status: &str,
    detail: Option<&str>,
) -> Option<Value> {
    let tool_use_id = message
        .get("tool_use_id")
        .or_else(|| message.get("toolUseId"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| state.subagent_by_agent_id.get(task_id).cloned())
        .or_else(|| state.subagents.contains_key(task_id).then(|| task_id.to_owned()))?;
    let terminal = matches!(task_status, "completed" | "failed" | "killed");
    let sub = state.subagents.get_mut(&tool_use_id)?;
    if sub.id.is_none() {
        sub.id = Some(task_id.to_owned());
    }
    if sub.role.is_empty() && !label.is_empty() {
        sub.role = label.to_owned();
    }
    sub.status = match task_status {
        "completed" => "completed",
        "failed" => "failed",
        "killed" => "cancelled",
        _ => "running",
    };
    if let Some(d) = detail.filter(|s| !s.trim().is_empty()) {
        if terminal {
            sub.steps.push(json!({ "kind": "text", "text": d.trim() }));
            sub.activity = None;
        } else {
            sub.activity = Some(d.trim().chars().take(120).collect());
        }
    } else if terminal {
        sub.activity = None;
    }
    let details = subagent_details_value(sub);
    if terminal {
        state.subagents.remove(&tool_use_id);
        state.subagent_by_agent_id.retain(|_, cid| cid != &tool_use_id);
    }
    Some(json!({
        "type": "tool_execution_update",
        "toolCallId": tool_use_id,
        "details": details,
    }))
}

/// One short line naming what a subagent tool call asked for, from the first
/// useful argument it carries.
fn tool_step_summary(input: &Value) -> Option<String> {
    const KEYS: [&str; 9] = [
        "command",
        "file_path",
        "notebook_path",
        "path",
        "pattern",
        "query",
        "url",
        "description",
        "prompt",
    ];
    for key in KEYS {
        let Some(text) = input
            .get(key)
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty())
        else {
            continue;
        };
        let line = text.lines().next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        return Some(line.chars().take(120).collect());
    }
    if input.as_object().is_some_and(|object| !object.is_empty()) {
        return serde_json::to_string(input).ok();
    }
    None
}

/// The image blocks a tool result carries, in the base64 shape the UI draws.
fn tool_result_images(content: &Value) -> Vec<Value> {
    let Some(blocks) = content.as_array() else {
        return Vec::new();
    };
    blocks
        .iter()
        .filter_map(|block| {
            if block.get("type").and_then(Value::as_str) != Some("image") {
                return None;
            }
            let source = block.get("source")?;
            if source.get("type").and_then(Value::as_str) != Some("base64") {
                return None;
            }
            let data = source
                .get("data")
                .and_then(Value::as_str)
                .filter(|data| !data.is_empty())?;
            let mime_type = source
                .get("media_type")
                .and_then(Value::as_str)
                .filter(|mime_type| !mime_type.is_empty())?;
            Some(json!({ "data": data, "mimeType": mime_type }))
        })
        .collect()
}

/// The replay's content in the shape a prompt row uses: text as it was written,
/// images as `{ data, mimeType }` rather than Anthropic's nested source.
fn replay_content(content: &[Value]) -> Vec<Value> {
    content
        .iter()
        .filter_map(|block| match block.get("type").and_then(Value::as_str) {
            Some("text") => Some(json!({
                "type": "text",
                "text": block.get("text").and_then(Value::as_str).unwrap_or(""),
            })),
            Some("image") => {
                let source = block.get("source")?;
                Some(json!({
                    "type": "image",
                    "data": source.get("data").and_then(Value::as_str).unwrap_or(""),
                    "mimeType": source.get("media_type").and_then(Value::as_str).unwrap_or(""),
                }))
            }
            _ => None,
        })
        .collect()
}

/// A process-local streaming frame: the deltas that let a row be written while it
/// is being said. The final `assistant` message still closes the row.
fn stream_event(state: &mut State, message: &Value) -> Vec<Value> {
    if message
        .get("parent_tool_use_id")
        .and_then(Value::as_str)
        .is_some_and(|parent| !parent.is_empty())
    {
        return Vec::new();
    }
    let event = message.get("event").unwrap_or(&Value::Null);
    match event.get("type").and_then(Value::as_str).unwrap_or("") {
        "message_start" => open_turn(state),
        "content_block_start" => {
            let block = event.get("block").unwrap_or(&Value::Null);
            if block.get("type").and_then(Value::as_str) != Some("thinking") {
                return Vec::new();
            }
            // A block opened without a stop — a restart — must not leak into the
            // next block.
            state.thinking_open = None;
            let index = event.get("index").and_then(Value::as_u64).map(|i| i as u32).unwrap_or(0);
            state.thinking_open = Some((index, String::new()));
            let mut records = open_turn(state);
            records.push(json!({
                "type": "message_update",
                "assistantMessageEvent": { "type": "thinking_start", "contentIndex": index },
            }));
            records
        }
        "content_block_stop" => {
            let Some((_, text)) = state.thinking_open.take() else {
                return Vec::new();
            };
            let index = event.get("index").and_then(Value::as_u64).map(|i| i as u32).unwrap_or(0);
            let mut records = open_turn(state);
            records.push(json!({
                "type": "message_update",
                "assistantMessageEvent": {
                    "type": "thinking_end",
                    "contentIndex": index,
                    "content": text,
                },
            }));
            records
        }
        "content_block_delta" => {
            let delta = event.get("delta").unwrap_or(&Value::Null);
            let index = event.get("index").and_then(Value::as_u64).map(|i| i as u32);
            match delta.get("type").and_then(Value::as_str).unwrap_or("") {
                "text_delta" => delta_record("text_delta", "text", delta, state, index),
                "thinking_delta" => {
                    let text = delta.get("thinking").and_then(Value::as_str).unwrap_or("");
                    if let Some((_, accumulated)) = state.thinking_open.as_mut() {
                        accumulated.push_str(text);
                    }
                    delta_record("thinking_delta", "thinking", delta, state, index)
                }
                _ => Vec::new(),
            }
        }
        _ => Vec::new(),
    }
}

fn delta_record(kind: &str, field: &str, delta: &Value, state: &mut State, index: Option<u32>) -> Vec<Value> {
    let text = delta.get(field).and_then(Value::as_str).unwrap_or("");
    if text.is_empty() {
        return Vec::new();
    }
    let mut records = open_turn(state);
    let mut event = json!({ "type": kind, "delta": text });
    if let Some(index) = index {
        event["contentIndex"] = json!(index);
    }
    records.push(json!({
        "type": "message_update",
        "assistantMessageEvent": event,
    }));
    records
}

/// A turn's end. A successful result settles the run; a failed one says why. After
/// an interrupt the result is the CLI ending a turn the daemon already cancelled,
/// so it is not reported a second time.
fn result(state: &mut State, message: &Value) -> Vec<Value> {
    state.turn_open = false;
    let turn = state.pending_turns.pop_front();
    let previous_session = state.session_id.clone();
    if let Some(id) = message.get("session_id").and_then(Value::as_str) {
        state.session_id = Some(id.to_owned());
    }
    if let Some(size) = context_window(state, message) {
        state.context_size = Some(size);
    }
    let mut records = usage(message.get("usage"), state.context_used, state.context_size);
    /* A turn is the moment a session id is certain, because every result carries
     * it; the row must learn it even when the opening init message was missed. */
    if state.session_id != previous_session {
        records.push(state_record(state));
    }
    let subtype = message
        .get("subtype")
        .and_then(Value::as_str)
        .unwrap_or("success");
    let failed = subtype != "success"
        || message
            .get("is_error")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    // Settle any foreground subagents whose tool_result never arrived (e.g.
    // interrupted or errored turn); background subagents continue across turns.
    let stale_fg: Vec<String> = state
        .subagents
        .iter()
        .filter(|(_, sub)| !sub.background)
        .map(|(id, _)| id.clone())
        .collect();
    for id in stale_fg {
        if let Some(mut sub) = state.subagents.remove(&id) {
            sub.status = if failed { "failed" } else { "completed" };
            sub.activity = None;
            for call in &mut sub.subcalls {
                if call.state == "running" {
                    call.state = if failed { "failed" } else { "done" };
                }
            }
            records.push(json!({
                "type": "tool_execution_update",
                "toolCallId": id,
                "details": subagent_details_value(&sub),
            }));
        }
    }
    let terminal = if failed {
        let detail = message
            .get("errors")
            .and_then(Value::as_array)
            .map(|errors| {
                errors
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join("; ")
            })
            .filter(|detail| !detail.is_empty());
        let error = match detail {
            Some(detail) => format!("Claude Code ended the turn ({subtype}): {detail}"),
            None => format!("Claude Code ended the turn ({subtype})"),
        };
        json!({ "type": "agent_failed", "error": error })
    } else {
        json!({ "type": "agent_settled" })
    };
    if let Some(pending) = state
        .pending_abort
        .as_mut()
        .filter(|pending| Some(pending.turn) == turn)
    {
        if pending.acknowledged {
            state.pending_abort = None;
        } else {
            pending.terminal = Some(terminal);
        }
    } else {
        records.push(terminal);
    }
    records
}

/// The uncached share of the prompt a Claude Code result reports.
///
/// Anthropic's `input_tokens` is the uncached part alone, but relays in front
/// of an OpenAI-style provider sometimes pass the inclusive prompt count there
/// and the cached share beside it. Counting that whole would bill the cached
/// tokens twice and halve the cache share the composer states. A cache write,
/// or a cache read larger than the input, says the input is exclusive; anything
/// else is taken as inclusive — the same rule ei's adapter applies.
fn uncached_input(input: Option<u64>, cache_read: Option<u64>, cache_write: Option<u64>) -> Option<u64> {
    let input = input?;
    let read = cache_read.unwrap_or(0);
    let write = cache_write.unwrap_or(0);
    if write == 0 && read <= input {
        Some(input.saturating_sub(read))
    } else {
        Some(input)
    }
}

/// What an assistant response filled of the context: its prompt — uncached
/// input plus both cache buckets — plus the reply it wrote, which the next
/// request's prompt carries too. Each assistant message states its own call's
/// usage, so the last one is how full the conversation is now.
fn context_used(usage: &Value) -> Option<u64> {
    let count = |key: &str| usage.get(key).and_then(Value::as_u64);
    let input = count("input_tokens")?;
    let cache_read = count("cache_read_input_tokens");
    let cache_write = count("cache_creation_input_tokens");
    let uncached = uncached_input(Some(input), cache_read, cache_write)?;
    let prompt = uncached + cache_read.unwrap_or(0) + cache_write.unwrap_or(0);
    let used = prompt.saturating_add(count("output_tokens").unwrap_or(0));
    (used > 0).then_some(used)
}

/// The selected model's context window, as a result's `modelUsage` names it.
/// The CLI keys that map by the resolved model id, which the catalog row keeps
/// beside the alias a thread selects; another model's entry is the fallback for
/// a session whose alias has no resolved id yet.
fn context_window(state: &State, message: &Value) -> Option<u64> {
    let entries = message.get("modelUsage")?.as_object()?;
    let window_of = |key: &str| {
        entries
            .get(key)
            .and_then(|entry| entry.get("contextWindow"))
            .and_then(Value::as_u64)
            .filter(|size| *size > 0)
    };
    let resolved = state
        .models
        .iter()
        .find(|row| Some(&row.id) == state.model.as_ref())
        .and_then(|row| row.resolved_model.as_deref());
    if let Some(size) = resolved.and_then(window_of) {
        return Some(size);
    }
    entries.values()
        .filter_map(|entry| entry.get("contextWindow").and_then(Value::as_u64))
        .find(|size| *size > 0)
}

/// The session's spend, as the turn's result reports it. The buckets are
/// cumulative for the session; the context figures come from the last assistant
/// message and the result's model window, and stay absent when neither said.
fn usage(raw: Option<&Value>, context_used: Option<u64>, context_size: Option<u64>) -> Vec<Value> {
    let Some(usage) = raw else {
        return Vec::new();
    };
    let count = |key: &str| usage.get(key).and_then(Value::as_u64);
    let cache_read = count("cache_read_input_tokens");
    let cache_write = count("cache_creation_input_tokens");
    let record = json!({
        "type": "usage_update",
        "contextUsed": context_used.filter(|used| *used > 0),
        "contextSize": context_size.filter(|size| *size > 0),
        "inputTokens": uncached_input(count("input_tokens"), cache_read, cache_write),
        "outputTokens": count("output_tokens"),
        "cacheReadTokens": cache_read,
        "cacheWriteTokens": cache_write,
    });
    vec![record]
}

/// Marks a turn as open once. A turn has many steps and many streamed messages;
/// the run starts at the first of them and the result closes it.
fn open_turn(state: &mut State) -> Vec<Value> {
    if state.turn_open {
        return Vec::new();
    }
    state.turn_open = true;
    if state.pending_turns.is_empty() {
        state.reserve_turn();
    }
    vec![json!({ "type": "agent_start" })]
}

/// The `get_state` answer the fold reads: which conversation, what it runs with,
/// and what it may do without asking.
pub fn state_record(state: &State) -> Value {
    json!({
        "type": "response",
        "command": "get_state",
        "success": true,
        "data": state.state_value(),
    })
}

impl State {
    /// The fields a `get_state` answer carries, in the shape the fold already
    /// reads for Pi and the harness.
    #[must_use]
    pub fn state_value(&self) -> Value {
        json!({
            "sessionId": self.session_id,
            "sessionFile": Value::Null,
            "model": self.model_value(),
            "thinkingLevel": self.effort,
        })
    }

    /// The model as a row: Claude Code has one provider, so the catalog's word for
    /// it is this module's, not a provider the agent named.
    #[must_use]
    pub fn model_value(&self) -> Value {
        match &self.model {
            Some(id) => {
                let name = self
                    .model_name
                    .as_deref()
                    .filter(|name| !name.is_empty())
                    .unwrap_or(id);
                json!({ "provider": "claude", "id": id, "name": name })
            }
            None => Value::Null,
        }
    }

    /// The catalog's rows for the picker, in the CLI's own order.
    #[must_use]
    pub fn catalog(&self) -> Vec<Value> {
        self.models.iter().map(catalog_row).collect()
    }

    /// The levels the model on screen declares. An empty list is the route saying
    /// it has none, which is a different claim from not having answered yet.
    #[must_use]
    pub fn levels(&self) -> Vec<String> {
        let Some(selected) = self.model.as_deref() else {
            return Vec::new();
        };
        self.models
            .iter()
            .find(|row| row.id == selected)
            .map(|row| row.levels.clone())
            .unwrap_or_default()
    }
}

/// One catalog row in the wire shape every agent's picker rows use.
pub fn catalog_row(row: &ModelRow) -> Value {
    json!({
        "provider": "claude",
        "id": row.id,
        "name": row.name,
        "levels": row.levels,
    })
}

/// The options one permission dialog offers. Claude's `permission_suggestions`
/// are the updates an "always allow" answer adds, so the option is offered only
/// when the CLI sent some.
#[must_use]
pub fn permission_options(allow_always: bool) -> Vec<Value> {
    let mut options = vec![json!(ALLOW_LABEL)];
    if allow_always {
        options.push(json!(ALLOW_ALWAYS_LABEL));
    }
    options.push(json!(DENY_LABEL));
    options
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> State {
        State {
            models: vec![ModelRow {
                id: "sonnet".to_owned(),
                name: "Sonnet".to_owned(),
                levels: vec!["low".to_owned(), "high".to_owned()],
                resolved_model: Some("claude-sonnet-5-5".to_owned()),
            }],
            ..State::default()
        }
    }

    #[test]
    fn an_init_message_names_the_session_and_opens_a_row() {
        let mut state = state();
        let records = message(
            &mut state,
            &json!({
                "type": "system",
                "subtype": "init",
                "session_id": "s-1",
                "model": "sonnet",
                "permissionMode": "manual",
            }),
        );
        assert_eq!(state.session_id.as_deref(), Some("s-1"));
        assert_eq!(records[0]["type"], json!("response"));
        assert_eq!(records[0]["command"], json!("get_state"));
        assert_eq!(records[0]["data"]["sessionId"], json!("s-1"));
        assert_eq!(records[0]["data"]["model"]["id"], json!("sonnet"));
        assert_eq!(records[0]["data"]["model"]["name"], json!("Sonnet"));
        assert_eq!(state.permission_mode.as_deref(), Some("default"));
        assert_eq!(
            records[1],
            json!({ "type": "work_mode_update", "mode": "default" })
        );
    }

    #[test]
    fn a_compact_boundary_becomes_the_marker_record() {
        let mut state = state();
        let records = message(
            &mut state,
            &json!({
                "type": "system",
                "subtype": "compact_boundary",
                "compactMetadata": { "trigger": "auto", "preTokens": 48_210 },
            }),
        );
        assert_eq!(
            records,
            vec![json!({
                "type": "compaction",
                "summary": "",
                "items": Value::Null,
                "tokensBefore": 48_210,
            })]
        );
    }

    #[test]
    fn the_alias_is_the_same_when_init_precedes_or_follows_the_catalog() {
        let catalog = json!({ "models": [{
            "value": "sonnet", "displayName": "Sonnet", "resolvedModel": "claude-sonnet-5-5",
            "supportedEffortLevels": ["low", "high"],
        }] });
        let init = json!({ "type": "system", "subtype": "init", "model": "claude-sonnet-5-5" });
        for init_first in [true, false] {
            let mut state = State::default();
            if init_first {
                let _ = message(&mut state, &init);
                state.adopt_initialize(&catalog);
            } else {
                state.adopt_initialize(&catalog);
                let _ = message(&mut state, &init);
            }
            assert_eq!(state.model.as_deref(), Some("sonnet"));
            assert_eq!(state.levels(), vec!["low", "high"]);
        }
    }

    #[test]
    fn a_session_that_names_the_resolved_model_still_stores_the_alias_the_picker_offers() {
        let mut state = state();
        let _ = message(
            &mut state,
            &json!({
                "type": "system",
                "subtype": "init",
                "session_id": "s-1",
                "model": "claude-sonnet-5-5",
            }),
        );
        assert_eq!(state.model.as_deref(), Some("sonnet"));
        assert_eq!(state.model_name.as_deref(), Some("Sonnet"));
    }

    #[test]
    fn an_id_two_aliases_share_does_not_rewrite_the_choice() {
        let mut state = state();
        state.models.push(ModelRow {
            id: "opus".to_owned(),
            name: "Opus".to_owned(),
            levels: Vec::new(),
            // A profile can point both aliases at the same upstream.
            resolved_model: Some("claude-sonnet-5-5".to_owned()),
        });
        state.adopt_model("opus");
        let _ = message(
            &mut state,
            &json!({
                "type": "system",
                "subtype": "init",
                "session_id": "s-1",
                "model": "claude-sonnet-5-5",
            }),
        );
        assert_eq!(state.model.as_deref(), Some("opus"));
        assert_eq!(state.model_name.as_deref(), Some("Opus"));
    }

    #[test]
    fn a_command_bound_to_a_terminal_is_not_offered() {
        let mut state = state();
        state.commands = vec![
            crate::bridge::SlashCommand {
                name: "exit".to_owned(),
                description: "End the session".to_owned(),
                source: None,
            },
            crate::bridge::SlashCommand {
                name: "compact".to_owned(),
                description: "Compact the conversation".to_owned(),
                source: None,
            },
        ];
        let _ = message(
            &mut state,
            &json!({
                "type": "system",
                "subtype": "init",
                "session_id": "s-1",
                "model": "sonnet",
                "terminal_slash_commands": ["exit"],
            }),
        );
        let offered: Vec<&str> = state
            .commands
            .iter()
            .map(|command| command.name.as_str())
            .collect();
        assert_eq!(offered, ["compact"]);
    }

    #[test]
    fn a_local_command_s_answer_becomes_a_row() {
        let mut state = state();
        let records = message(
            &mut state,
            &json!({ "type": "system", "subtype": "local_command_output", "content": "Compacted." }),
        );
        assert_eq!(records[0]["type"], json!("message_end"));
        assert_eq!(records[0]["message"]["role"], json!("assistant"));
        assert_eq!(
            records[0]["message"]["content"][0]["text"],
            json!("Compacted.")
        );
    }

    #[test]
    fn a_streamed_text_delta_is_a_message_update_and_opens_the_turn() {
        let mut state = state();
        let records = message(
            &mut state,
            &json!({
                "type": "stream_event",
                "event": {
                    "type": "content_block_delta",
                    "delta": { "type": "text_delta", "text": "Hel" },
                },
            }),
        );
        assert_eq!(records[0]["type"], json!("agent_start"));
        assert_eq!(records[1]["type"], json!("message_update"));
        assert_eq!(
            records[1]["assistantMessageEvent"],
            json!({ "type": "text_delta", "delta": "Hel" })
        );
        assert!(state.turn_open);
    }

    #[test]
    fn an_assistant_step_becomes_one_row_with_its_calls() {
        let mut state = state();
        let records = message(
            &mut state,
            &json!({
                "type": "assistant",
                "parent_tool_use_id": null,
                "message": {
                    "role": "assistant",
                    "content": [
                        { "type": "thinking", "thinking": "Look first." },
                        { "type": "text", "text": "Checking." },
                        { "type": "tool_use", "id": "call-1", "name": "Bash", "input": { "command": "ls" } }
                    ],
                    "stop_reason": "tool_use",
                },
            }),
        );
        assert_eq!(records[0]["type"], json!("agent_start"));
        let row = &records[1]["message"];
        assert_eq!(row["role"], json!("assistant"));
        assert_eq!(row["content"][0]["type"], json!("thinking"));
        assert_eq!(row["content"][1]["text"], json!("Checking."));
        assert_eq!(row["content"][2]["type"], json!("toolCall"));
        assert_eq!(row["content"][2]["id"], json!("call-1"));
        assert_eq!(row["stopReason"], json!("tool_use"));
    }

    #[test]
    fn a_tool_result_closes_its_call_and_a_plain_notice_does_not_become_a_row() {
        let mut state = state();
        let records = message(
            &mut state,
            &json!({
                "type": "user",
                "message": {
                    "role": "user",
                    "content": [{ "type": "tool_result", "tool_use_id": "call-1", "content": "done" }],
                },
            }),
        );
        assert_eq!(records[0]["type"], json!("tool_execution_end"));
        assert_eq!(records[0]["toolCallId"], json!("call-1"));
        assert_eq!(records[0]["result"], json!("done"));

        let notice = message(
            &mut state,
            &json!({
                "type": "user",
                "message": {
                    "role": "user",
                    "content": [{ "type": "text", "text": "[Request interrupted by user]" }],
                },
            }),
        );
        assert!(notice.is_empty());
    }

    #[test]
    fn a_replayed_prompt_is_the_row_and_its_image_keeps_its_bytes() {
        let mut state = state();
        let records = message(
            &mut state,
            &json!({
                "type": "user",
                "isReplay": true,
                "message": {
                    "role": "user",
                    "content": [
                        { "type": "text", "text": "Look at this" },
                        {
                            "type": "image",
                            "source": { "type": "base64", "media_type": "image/png", "data": "AAA" },
                        },
                    ],
                },
            }),
        );
        let content = &records[0]["message"]["content"];
        assert_eq!(
            content[0],
            json!({ "type": "text", "text": "Look at this" })
        );
        assert_eq!(
            content[1],
            json!({ "type": "image", "data": "AAA", "mimeType": "image/png" })
        );
    }

    #[test]
    fn a_successful_result_settles_the_turn_and_reports_its_tokens() {
        let mut state = state();
        state.turn_open = true;
        let records = message(
            &mut state,
            &json!({
                "type": "result",
                "subtype": "success",
                "is_error": false,
                "usage": { "input_tokens": 7, "output_tokens": 3, "cache_read_input_tokens": 11 },
            }),
        );
        assert_eq!(records[0]["type"], json!("usage_update"));
        assert_eq!(records[0]["inputTokens"], json!(7));
        assert_eq!(records[0]["cacheReadTokens"], json!(11));
        assert_eq!(records[1]["type"], json!("agent_settled"));
        assert!(!state.turn_open);
    }

    #[test]
    fn an_inclusive_prompt_count_is_reduced_to_its_uncached_share() {
        /* A relay in front of an OpenAI-style provider reports the whole prompt
         * in `input_tokens`, with the cache read counted inside it; counting it
         * whole would read the share as about half. */
        let records = usage(Some(&json!({
            "input_tokens": 15_101,
            "output_tokens": 251,
            "cache_creation_input_tokens": 0,
            "cache_read_input_tokens": 14_033,
        })), None, None);
        assert_eq!(records[0]["inputTokens"], json!(1_068));
        assert_eq!(records[0]["cacheReadTokens"], json!(14_033));
        assert_eq!(records[0]["cacheWriteTokens"], json!(0));

        /* A cache write, or a cache read larger than the input, says the count
         * is Anthropic's exclusive one and leaves it alone. */
        let exclusive = usage(Some(&json!({
            "input_tokens": 609,
            "output_tokens": 293,
            "cache_creation_input_tokens": 0,
            "cache_read_input_tokens": 21_248,
        })), None, None);
        assert_eq!(exclusive[0]["inputTokens"], json!(609));
        let writing = usage(Some(&json!({
            "input_tokens": 2_000,
            "output_tokens": 100,
            "cache_creation_input_tokens": 500,
            "cache_read_input_tokens": 1_000,
        })), None, None);
        assert_eq!(writing[0]["inputTokens"], json!(2_000));
    }

    #[test]
    fn an_assistant_step_states_how_full_the_context_is_and_the_result_its_window() {
        let mut state = state();
        let _ = message(
            &mut state,
            &json!({
                "type": "assistant",
                "message": {
                    "role": "assistant",
                    "content": [{ "type": "text", "text": "Reading the files." }],
                    "usage": {
                        "input_tokens": 609,
                        "output_tokens": 293,
                        "cache_creation_input_tokens": 0,
                        "cache_read_input_tokens": 21_248,
                    },
                },
            }),
        );
        assert_eq!(state.context_used, Some(22_150));

        let records = message(
            &mut state,
            &json!({
                "type": "result",
                "subtype": "success",
                "is_error": false,
                "usage": {
                    "input_tokens": 609,
                    "output_tokens": 293,
                    "cache_creation_input_tokens": 0,
                    "cache_read_input_tokens": 21_248,
                },
                "modelUsage": {
                    "claude-sonnet-5-5": { "contextWindow": 200_000 },
                },
            }),
        );
        assert_eq!(records[0]["type"], json!("usage_update"));
        assert_eq!(records[0]["contextUsed"], json!(22_150));
        assert_eq!(records[0]["contextSize"], json!(200_000));
    }

    #[test]
    fn a_failed_result_says_why_and_an_interrupted_one_says_nothing_more() {
        let mut state = state();
        let records = message(
            &mut state,
            &json!({
                "type": "result",
                "subtype": "error_max_turns",
                "is_error": true,
                "errors": ["reached the turn limit"],
            }),
        );
        assert_eq!(records[0]["type"], json!("agent_failed"));
        assert!(
            records[0]["error"]
                .as_str()
                .unwrap()
                .contains("reached the turn limit")
        );

        let turn = state.reserve_turn();
        state.pending_abort = Some(super::super::PendingAbort {
            turn,
            acknowledged: true,
            terminal: None,
        });
        let interrupted = message(
            &mut state,
            &json!({ "type": "result", "subtype": "error_during_execution", "is_error": true }),
        );
        assert!(interrupted.is_empty());
        assert!(state.pending_abort.is_none());
    }

    #[test]
    fn a_subagents_output_is_not_the_threads_transcript() {
        let mut state = state();
        let records = message(
            &mut state,
            &json!({
                "type": "assistant",
                "parent_tool_use_id": "call-parent",
                "message": {
                    "role": "assistant",
                    "content": [{ "type": "text", "text": "from the subagent" }],
                },
            }),
        );
        assert_eq!(records.len(), 1);
        assert_eq!(records[0]["type"], json!("tool_execution_update"));
        assert_eq!(records[0]["toolCallId"], json!("call-parent"));
        assert_eq!(
            records[0]["details"]["subagent"]["steps"][0],
            json!({ "kind": "text", "text": "from the subagent" })
        );
    }

    #[test]
    fn a_thinking_block_start_and_stop_become_the_block_boundary_records() {
        let mut state = state();
        let start = message(
            &mut state,
            &json!({
                "type": "stream_event",
                "event": {
                    "type": "content_block_start",
                    "index": 0,
                    "block": { "type": "thinking", "thinking": "" },
                },
            }),
        );
        assert_eq!(start.first().map(|record| record["type"].as_str()), Some(Some("agent_start")));
        let start = start.iter().find(|record| record["assistantMessageEvent"]["type"] == json!("thinking_start")).expect("thinking_start");
        assert_eq!(start["assistantMessageEvent"]["contentIndex"], json!(0));

        let delta = message(
            &mut state,
            &json!({
                "type": "stream_event",
                "event": {
                    "type": "content_block_delta",
                    "delta": { "type": "thinking_delta", "thinking": "Look first" },
                },
            }),
        );
        assert!(delta.iter().any(|record| record["assistantMessageEvent"]["type"] == json!("thinking_delta")));

        let stop = message(
            &mut state,
            &json!({
                "type": "stream_event",
                "event": {
                    "type": "content_block_stop",
                    "index": 0,
                },
            }),
        );
        let stop = stop.iter().find(|record| record["assistantMessageEvent"]["type"] == json!("thinking_end")).expect("thinking_end");
        assert_eq!(stop["assistantMessageEvent"]["content"], json!("Look first"));
    }

    #[test]
    fn a_thinking_delta_without_a_block_start_still_streams() {
        let mut state = state();
        let records = message(
            &mut state,
            &json!({
                "type": "stream_event",
                "event": {
                    "type": "content_block_delta",
                    "delta": { "type": "thinking_delta", "thinking": "loose thought" },
                },
            }),
        );
        assert!(records.iter().any(|record| record["assistantMessageEvent"]["type"] == json!("thinking_delta")));
    }

    #[test]
    fn a_subagent_s_steps_travel_with_the_call_that_spawned_it() {
        let mut state = state();
        let live = message(
            &mut state,
            &json!({
                "type": "assistant",
                "parent_tool_use_id": "task-1",
                "message": {
                    "role": "assistant",
                    "content": [
                        { "type": "text", "text": "Looking through the files." },
                        { "type": "tool_use", "id": "sub-call", "name": "Grep", "input": { "pattern": "needle" } }
                    ],
                },
            }),
        );
        assert_eq!(live[0]["type"], json!("tool_execution_update"));
        assert_eq!(live[0]["details"]["subCalls"][0]["id"], json!("sub-call"));
        assert_eq!(live[0]["details"]["subCalls"][0]["state"], json!("running"));

        let sub_done = message(
            &mut state,
            &json!({
                "type": "user",
                "parent_tool_use_id": "task-1",
                "message": {
                    "role": "user",
                    "content": [{
                        "type": "tool_result",
                        "tool_use_id": "sub-call",
                        "content": [{ "type": "text", "text": "src/a.rs:1" }],
                    }],
                },
            }),
        );
        assert_eq!(sub_done[0]["type"], json!("tool_execution_update"));
        assert_eq!(sub_done[0]["details"]["subCalls"][0]["state"], json!("done"));
        assert_eq!(sub_done[0]["details"]["subCalls"][0]["output"], json!("src/a.rs:1"));

        let records = message(
            &mut state,
            &json!({
                "type": "user",
                "parent_tool_use_id": null,
                "message": {
                    "role": "user",
                    "content": [{
                        "type": "tool_result",
                        "tool_use_id": "task-1",
                        "content": [{ "type": "text", "text": "done" }],
                    }],
                },
            }),
        );
        assert_eq!(records[0]["type"], json!("tool_execution_end"));
        assert_eq!(records[0]["result"]["details"]["subagent"]["status"], json!("completed"));
        assert_eq!(records[0]["result"]["details"]["subagent"]["steps"][0]["kind"], json!("text"));
        assert_eq!(
            records[0]["result"]["details"]["subagent"]["steps"][0]["text"],
            json!("Looking through the files.")
        );
        assert_eq!(
            records[0]["result"]["details"]["subagent"]["steps"][1],
            json!({ "kind": "call", "name": "Grep", "text": "needle" })
        );
        assert!(state.subagents.is_empty());
    }

    #[test]
    fn a_background_subagent_stays_running_until_task_notification() {
        let mut state = state();
        let launch = message(
            &mut state,
            &json!({
                "type": "assistant",
                "parent_tool_use_id": null,
                "message": {
                    "role": "assistant",
                    "content": [{
                        "type": "tool_use",
                        "id": "call-bg",
                        "name": "Agent",
                        "input": {
                            "description": "Audit tests",
                            "subagent_type": "Explore",
                            "prompt": "Inspect tests/",
                            "run_in_background": true
                        }
                    }],
                },
            }),
        );
        assert!(launch.iter().any(|r| r["type"] == json!("tool_execution_update") && r["toolCallId"] == json!("call-bg")));

        let launched = message(
            &mut state,
            &json!({
                "type": "user",
                "parent_tool_use_id": null,
                "toolUseResult": { "isAsync": true, "agentId": "agent-42" },
                "message": {
                    "role": "user",
                    "content": [{
                        "type": "tool_result",
                        "tool_use_id": "call-bg",
                        "content": [{ "type": "text", "text": "Async agent launched successfully.\nagentId: agent-42" }],
                    }],
                },
            }),
        );
        assert_eq!(launched[0]["result"]["details"]["subagent"]["status"], json!("running"));
        assert_eq!(launched[0]["result"]["details"]["subagent"]["background"], json!(true));

        let prog = message(
            &mut state,
            &json!({
                "type": "system",
                "subtype": "task_progress",
                "task_id": "agent-42",
                "summary": "Reading test files",
            }),
        );
        let sub_prog = prog.iter().find(|r| r["type"] == json!("tool_execution_update")).expect("subagent update");
        assert_eq!(sub_prog["toolCallId"], json!("call-bg"));
        assert_eq!(sub_prog["details"]["subagent"]["activity"], json!("Reading test files"));

        let notif = message(
            &mut state,
            &json!({
                "type": "system",
                "subtype": "task_notification",
                "task_id": "agent-42",
                "status": "completed",
                "summary": "All tests pass",
            }),
        );
        let sub_done = notif.iter().find(|r| r["type"] == json!("tool_execution_update")).expect("subagent done");
        assert_eq!(sub_done["details"]["subagent"]["status"], json!("completed"));
        assert!(state.subagents.is_empty());
    }

    #[test]
    fn a_tool_result_s_images_are_kept_beside_its_text() {
        let mut state = state();
        let records = message(
            &mut state,
            &json!({
                "type": "user",
                "parent_tool_use_id": null,
                "message": {
                    "role": "user",
                    "content": [{
                        "type": "tool_result",
                        "tool_use_id": "read-1",
                        "content": [
                            { "type": "text", "text": "the diagram" },
                            {
                                "type": "image",
                                "source": { "type": "base64", "media_type": "image/png", "data": "aGVsbG8=" }
                            }
                        ],
                    }],
                },
            }),
        );
        assert_eq!(records[0]["result"]["content"][0]["text"], json!("the diagram"));
        assert_eq!(
            records[0]["result"]["details"]["images"],
            json!([{ "data": "aGVsbG8=", "mimeType": "image/png" }])
        );
    }

    #[test]
    fn background_task_messages_become_job_updates() {
        let mut state = state();
        let started = message(
            &mut state,
            &json!({
                "type": "system",
                "subtype": "task_started",
                "task_id": "task-1",
                "description": "npm run dev",
                "task_type": "local_bash",
                "output_file": "/tmp/task-1.log",
            }),
        );
        assert_eq!(started[0]["type"], json!("job_update"));
        assert_eq!(started[0]["id"], json!("task-1"));
        assert_eq!(started[0]["label"], json!("npm run dev"));
        assert_eq!(started[0]["kind"], json!("local_bash"));
        assert_eq!(started[0]["status"], json!("running"));
        assert!(started[0]["startedAt"].as_i64().is_some());

        let progress = message(
            &mut state,
            &json!({
                "type": "system",
                "subtype": "task_progress",
                "task_id": "task-1",
                "description": "npm run dev",
                "summary": "compiling",
                "last_tool_name": "Bash",
            }),
        );
        assert_eq!(progress[0]["status"], json!("running"));
        assert_eq!(progress[0]["detail"], json!("compiling"));

        let notified = message(
            &mut state,
            &json!({
                "type": "system",
                "subtype": "task_notification",
                "task_id": "task-1",
                "status": "completed",
                "summary": "exit code: 0",
                "output_file": "/tmp/task-1.log",
            }),
        );
        assert_eq!(notified[0]["status"], json!("completed"));
        assert_eq!(notified[0]["detail"], json!("exit code: 0"));
        assert!(notified[0]["completedAt"].as_i64().is_some());
        assert_eq!(
            state.tasks.get("task-1").and_then(|task| task.output_file.as_deref()),
            Some(std::path::Path::new("/tmp/task-1.log"))
        );

        let killed = message(
            &mut state,
            &json!({
                "type": "system",
                "subtype": "task_updated",
                "task_id": "task-2",
                "patch": { "status": "killed", "error": "stopped by person" },
            }),
        );
        assert_eq!(killed[0]["id"], json!("task-2"));
        assert_eq!(killed[0]["status"], json!("killed"));
        assert_eq!(killed[0]["detail"], json!("stopped by person"));
    }

    #[test]
    fn the_catalog_rows_carry_the_efforts_the_cli_named() {
        let state = state();
        assert_eq!(
            state.catalog(),
            vec![json!({
                "provider": "claude",
                "id": "sonnet",
                "name": "Sonnet",
                "levels": ["low", "high"],
            })]
        );
    }
}
