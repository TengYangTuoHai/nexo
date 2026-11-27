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

use super::{ModelRow, State};
use serde_json::{Value, json};

/// The options a permission dialog offers. The daemon's answer is the label.
pub const ALLOW_LABEL: &str = "Allow once";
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

/// One assistant step. Its content is the whole step — text, thoughts and the
/// calls it asked for — and it closes whatever the streamed deltas opened.
fn assistant(state: &mut State, message: &Value) -> Vec<Value> {
    if message
        .get("parent_tool_use_id")
        .is_some_and(Value::is_string)
    {
        return Vec::new();
    }
    // The durable message is the authority on this step: a block still open on
    // the wire is superseded by the blocks it carries.
    state.thinking_open = None;
    let body = message.get("message").unwrap_or(&Value::Null);
    let content = body.get("content").and_then(Value::as_array);
    let mut blocks = Vec::new();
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
                blocks.push(json!({
                    "type": "toolCall",
                    "id": block.get("id").and_then(Value::as_str).unwrap_or_default(),
                    "name": name,
                    "arguments": block.get("input").cloned().unwrap_or(Value::Null),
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
    records
}

/// A `user` message from the CLI. Only two kinds are rows or outcomes: the answers
/// to tool calls, which close their calls, and the replay of a prompt this daemon
/// wrote, which is the transcript row for a queued prompt. The CLI's own notices
/// arrive as plain text and are dropped.
fn user(_state: &mut State, message: &Value) -> Vec<Value> {
    if message
        .get("parent_tool_use_id")
        .is_some_and(Value::is_string)
    {
        return Vec::new();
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
        results.push(json!({
            "type": "tool_execution_end",
            "toolCallId": id,
            "isError": block.get("is_error").and_then(Value::as_bool).unwrap_or(false),
            "result": block.get("content").cloned().unwrap_or(Value::Null),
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
        .is_some_and(Value::is_string)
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
    let mut records = usage(message.get("usage"));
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

/// The session's spend, as the turn's result reports it. The buckets are
/// cumulative for the session; the CLI does not name the next prompt's cost, so
/// the context figures stay absent rather than guessed at.
fn usage(raw: Option<&Value>) -> Vec<Value> {
    let Some(usage) = raw else {
        return Vec::new();
    };
    let count = |key: &str| usage.get(key).and_then(Value::as_u64);
    let record = json!({
        "type": "usage_update",
        "inputTokens": count("input_tokens"),
        "outputTokens": count("output_tokens"),
        "cacheReadTokens": count("cache_read_input_tokens"),
        "cacheWriteTokens": count("cache_creation_input_tokens"),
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

/// The options one permission dialog offers.
#[must_use]
pub fn permission_options() -> Vec<Value> {
    vec![json!(ALLOW_LABEL), json!(DENY_LABEL)]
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
        assert!(records.is_empty());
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
