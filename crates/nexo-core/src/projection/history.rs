//! Message hydration, transcript window insertion, compaction, and notices.

use super::tools::{trim_messages_and_calls, upsert_call};
use super::{
    OUTPUT_CHARS, PREVIEW_CHARS, THOUGHT_CHARS, ThreadState, next_message_id, raw, thread_upsert,
    touch,
};
use nexo_proto::entities::{
    Call, CallState, ContentBlock, LatestMessage, Message, MessageContent, MessageRole,
    PromptImage, PromptIntent, RunStatus, StoredFile,
};
use nexo_proto::events::EventBody;
use nexo_proto::seq::Seq;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;

/// Keeps the row's derived columns in step with the transcript, so a page of rows
/// needs no transcript of its own.
pub(super) fn refresh_shell(state: &mut ThreadState) {
    state.shell.message_count = state.messages_total;
    /* A system row is the daemon's own marker, not something either side said, so
     * it never becomes what the sidebar previews. */
    let latest = state
        .messages
        .iter()
        .rev()
        .find(|message| message.role != MessageRole::System)
        .map(|message| LatestMessage {
            id: message.id.clone(),
            role: message.role,
            text: preview(&message_text(message), PREVIEW_CHARS),
            at_ms: message.at_ms,
        });
    if latest.is_some() {
        state.shell.latest_message = latest;
        state.hydrated_latest = false;
    } else if !state.hydrated_latest {
        // The transcript this process holds has no preview to show. Before any
        // message is folded after a hydrate, the stored preview is still the
        // newest thing the sidebar knows and is kept.
        state.shell.latest_message = None;
    }
}

pub(super) fn message_text(message: &Message) -> String {
    match &message.content {
        MessageContent::Text(text) => text.clone(),
        MessageContent::Blocks(blocks) => blocks
            .iter()
            .filter_map(|block| match block {
                ContentBlock::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<&str>>()
            .join(""),
    }
}

pub(super) fn preview(text: &str, max_chars: usize) -> String {
    match text.char_indices().nth(max_chars) {
        None => text.to_owned(),
        Some((byte_idx, _)) => text[..byte_idx].to_owned(),
    }
}


/// Adds a row to the transcript, keeping only the most recent window.
pub(super) fn push_message(
    state: &mut ThreadState,
    role: MessageRole,
    content: MessageContent,
    at_ms: i64,
    intent: Option<PromptIntent>,
    stop_reason: Option<String>,
) -> Message {
    push_message_inner(state, role, content, at_ms, intent, stop_reason, true)
}

fn push_message_inner(
    state: &mut ThreadState,
    role: MessageRole,
    content: MessageContent,
    at_ms: i64,
    intent: Option<PromptIntent>,
    stop_reason: Option<String>,
    refresh: bool,
) -> Message {
    let id = next_message_id(state, &state.shell.id.clone());
    let message = Message {
        id,
        thread_id: state.shell.id.clone(),
        run_id: state.shell.run.as_ref().map(|run| run.id.clone()),
        role,
        content,
        thinking: Vec::new(),
        at_ms: Some(at_ms),
        intent,
        stop_reason,
        output_tokens: None,
        duration_ms: None,
        streaming: false,
        through_seq: Seq::ZERO,
    };
    Arc::make_mut(&mut state.messages).push(message.clone());
    state.messages_total += 1;
    trim_messages_and_calls(state);
    if refresh {
        refresh_shell(state);
    }
    message
}


/// Pi's history read: the transcript, with each call's outcome taken from the
/// `toolResult` message that answers it rather than from a row of its own.
pub(super) fn apply_get_messages(state: &mut ThreadState, data: Option<&Value>, at_ms: i64) -> Vec<EventBody> {
    // A history request may have passed its service guard just before admission.
    // Its late response must not replace a durable prompt whose delivery is
    // still being prepared or whose dispatch outcome is not yet known.
    if state.shell.run.as_ref().is_some_and(|run| {
        run.outcome_unknown || matches!(run.status, RunStatus::Preparing | RunStatus::Starting)
    }) {
        return Vec::new();
    }
    let messages = data
        .and_then(|d| d.get("messages"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut results = Vec::new();
    for message in &messages {
        if message.get("role").and_then(Value::as_str) != Some("toolResult") {
            continue;
        }
        let Some(call_id) = message.get("toolCallId").and_then(Value::as_str) else {
            continue;
        };
        results.push((
            call_id.to_owned(),
            (
                message
                    .get("isError")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                raw::clip(&raw::result_text(message.get("content")), OUTPUT_CHARS),
            ),
        ));
    }
    let results: HashMap<String, (bool, String)> = results.into_iter().collect();

    Arc::make_mut(&mut state.messages).clear();
    Arc::make_mut(&mut state.calls).clear();
    state.next_message = 0;
    state.messages_total = 0;
    // This history read is authoritative: it replaces whatever preview the row
    // carried from before, even when Pi reports no messages.
    state.hydrated_latest = false;

    let mut events = Vec::new();
    for message in &messages {
        let at = message.get("timestamp").and_then(Value::as_i64);
        /* Pi and omp keep a compaction as a row of the context they hand back:
         * the summary that replaced the earlier messages. It is not a message
         * either side wrote, so it becomes the same system marker a live
         * compaction leaves. */
        if message.get("role").and_then(Value::as_str) == Some("compactionSummary") {
            let summary = message
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_owned();
            let tokens_before = message.get("tokensBefore").and_then(Value::as_u64);
            let row = push_message_inner(
                state,
                MessageRole::System,
                MessageContent::Blocks(vec![ContentBlock::Compaction {
                    summary,
                    items: None,
                    tokens_before,
                }]),
                at.unwrap_or(at_ms),
                None,
                None,
                false,
            );
            events.push(EventBody::MessageUpsert { message: row });
            continue;
        }
        let role = match message.get("role").and_then(Value::as_str) {
            Some("user") => MessageRole::User,
            Some("assistant") => MessageRole::Assistant,
            _ => continue,
        };
        let content = message.get("content");
        let calls = raw::content_calls(content);
        let thoughts = raw::content_thoughts(content);
        let (output_tokens, duration_ms) =
            raw::response_timing((role == MessageRole::Assistant).then_some(message));

        let mut row = push_message_inner(
            state,
            role,
            blocks_from_content(content),
            at.unwrap_or(at_ms),
            None,
            message
                .get("stopReason")
                .and_then(Value::as_str)
                .map(str::to_owned),
            false,
        );
        // A row that asked for tools is a row even when it said nothing.
        let text_is_empty = message_text(&row).is_empty();
        if text_is_empty && calls.is_empty() && thoughts.is_empty() {
            if let Some(index) = state.messages.iter().rposition(|m| m.id == row.id) {
                Arc::make_mut(&mut state.messages).remove(index);
            }
            state.messages_total -= 1;
            continue;
        }

        for spec in &calls {
            let result = results.get(&spec.id);
            let call = Call {
                id: spec.id.clone(),
                thread_id: state.shell.id.clone(),
                message_id: row.id.clone(),
                name: spec.name.clone(),
                arguments: spec.arguments.clone(),
                state: match result {
                    Some((true, _)) => CallState::Failed,
                    Some((false, _)) => CallState::Done,
                    // No result yet: the run is still inside it, or Pi ended
                    // before one was written.
                    None => CallState::Running,
                },
                output: result
                    .map(|(_, output)| output.clone())
                    .filter(|output| output != &String::new()),
                details: None,
                started_at_ms: at,
                ended_at_ms: at,
                through_seq: Seq::ZERO,
            };
            upsert_call(state, &call);
            events.push(EventBody::CallUpsert { call });
        }

        // The thoughts Pi kept in its history are part of the row, not a separate
        // one, so they have to be written back where the row lives.
        let thinking: Vec<String> = thoughts
            .iter()
            .map(|thought| raw::clip(thought, THOUGHT_CHARS))
            .collect();
        if let Some(stored) = Arc::make_mut(&mut state.messages)
            .iter_mut()
            .find(|stored| stored.id == row.id)
        {
            stored.thinking = thinking.clone();
            stored.output_tokens = output_tokens;
            stored.duration_ms = duration_ms;
        }
        row.thinking = thinking;
        row.output_tokens = output_tokens;
        row.duration_ms = duration_ms;
        events.push(EventBody::MessageUpsert { message: row });
    }

    refresh_shell(state);
    touch(state, at_ms);
    events.push(thread_upsert(state));
    events
}

/// The body a prompt's row is written with: the prose alone when nothing is
/// attached, and a block list — the text first, then images, then files — when
/// something is. Pi supplies the image shape; files are this daemon's metadata
/// for bytes it wrote beside the thread.
pub(super) fn prompt_content(text: &str, images: &[PromptImage], files: &[StoredFile]) -> MessageContent {
    if images.is_empty() && files.is_empty() {
        return MessageContent::Text(text.to_owned());
    }
    let mut blocks = Vec::with_capacity(images.len() + files.len() + 1);
    blocks.push(ContentBlock::Text {
        text: text.to_owned(),
    });
    blocks.extend(images.iter().map(|image| ContentBlock::Image {
        data: image.data.clone(),
        mime_type: image.mime_type.clone(),
    }));
    blocks.extend(files.iter().map(|file| ContentBlock::File {
        name: file.name.clone(),
        mime_type: file.mime_type.clone(),
        size: file.size,
        path: file.path.clone(),
    }));
    MessageContent::Blocks(blocks)
}

/// Pi's content blocks, read as protocol blocks. A block of a kind this
/// projection does not know is dropped rather than guessed at.
pub(super) fn blocks_from_content(content: Option<&Value>) -> MessageContent {
    let Some(value) = content else {
        return MessageContent::Text(String::new());
    };
    if let Value::String(text) = value {
        return MessageContent::Text(text.clone());
    }
    let Value::Array(blocks) = value else {
        return MessageContent::Text(String::new());
    };
    let mut out = Vec::new();
    for block in blocks {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => out.push(ContentBlock::Text {
                text: block
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
            }),
            Some("image") => out.push(ContentBlock::Image {
                data: block
                    .get("data")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                mime_type: block
                    .get("mimeType")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
            }),
            Some("file") => out.push(ContentBlock::File {
                name: block
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                mime_type: block
                    .get("mime_type")
                    .or_else(|| block.get("mimeType"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                size: block.get("size").and_then(Value::as_u64).unwrap_or(0),
                path: block
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
            }),
            Some("thinking") => out.push(ContentBlock::Thinking {
                thinking: block
                    .get("thinking")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
            }),
            Some("toolCall") => out.push(ContentBlock::ToolCall {
                id: block
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                name: block
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                arguments: block.get("arguments").cloned().unwrap_or(Value::Null),
            }),
            Some("toolResult") => out.push(ContentBlock::ToolResult {
                tool_call_id: block
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                tool_name: block
                    .get("toolName")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                is_error: block
                    .get("isError")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                result: block.get("result").cloned().unwrap_or(Value::Null),
            }),
            _ => {}
        }
    }
    MessageContent::Blocks(out)
}


/// One context compaction, as an agent's translator reports it.
///
/// The marker is a system row: the agent replaced the earlier transcript for its
/// own context, but the rows stay on screen, so all this row adds is the event and
/// whatever the agent said about it. The row is appended where the compaction
/// happened; the store's own order keeps it there across a reload.
pub(super) fn apply_compaction(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let summary = record
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let items = record.get("items").and_then(Value::as_u64);
    let tokens_before = record.get("tokensBefore").and_then(Value::as_u64);
    push_compaction(state, summary, items, tokens_before, at_ms)
}

fn push_compaction(
    state: &mut ThreadState,
    summary: String,
    items: Option<u64>,
    tokens_before: Option<u64>,
    at_ms: i64,
) -> Vec<EventBody> {
    let row = push_message(
        state,
        MessageRole::System,
        MessageContent::Blocks(vec![ContentBlock::Compaction {
            summary,
            items,
            tokens_before,
        }]),
        at_ms,
        None,
        None,
    );
    touch(state, at_ms);
    vec![
        EventBody::MessageUpsert { message: row },
        thread_upsert(state),
    ]
}

/// The end of a compaction as Pi or omp announces it.
///
/// Pi writes `compaction_end`; omp writes `auto_compaction_end` and
/// `manual_compaction_end`. All three carry the outcome as `result`, and all three
/// can end without one: aborted, skipped because there was nothing to compact, or
/// failed with `errorMessage`. Those leave no row — a compaction that did not
/// happen is not news.
pub(super) fn apply_compaction_end(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    if record.get("aborted").and_then(Value::as_bool).unwrap_or(false)
        || record.get("skipped").and_then(Value::as_bool).unwrap_or(false)
    {
        return Vec::new();
    }
    let Some(result) = record.get("result").filter(|result| result.is_object()) else {
        return Vec::new();
    };
    let summary = result
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let tokens_before = result.get("tokensBefore").and_then(Value::as_u64);
    push_compaction(state, summary, None, tokens_before, at_ms)
}


/// Adds a daemon-owned notice row (retry, plan mode, todo list or goal) to the
/// transcript. The row carries text only and never enters model context.
pub(super) fn apply_notice(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let Some(text) = record
        .get("text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    else {
        return Vec::new();
    };
    let row = push_message(
        state,
        MessageRole::System,
        MessageContent::Text(text.to_owned()),
        at_ms,
        None,
        None,
    );
    touch(state, at_ms);
    vec![
        EventBody::MessageUpsert { message: row },
        thread_upsert(state),
    ]
}
