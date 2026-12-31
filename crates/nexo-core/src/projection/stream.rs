//! Live turn streaming, draft management, and assistant message completion.

use super::history::{blocks_from_content, message_text, prompt_content, push_message, refresh_shell};
use super::lifecycle::take_pending;
use super::tools::{
    find_call, merge_reported_usage, replace_todos, reported_message_usage, todo_items_from_tool,
    trim_messages_and_calls, update_call, upsert_call,
};
use super::{
    LiveTurn, OUTPUT_CHARS, Projector, THOUGHT_CHARS, ThreadState, next_message_id, raw, run_for,
    run_upsert, runtime_upsert, thread_upsert, touch,
};
use nexo_proto::entities::{
    Call, CallState, ContentBlock, Message, MessageContent, MessageRole, RunStatus, RuntimeState,
    ThreadStatus,
};
use nexo_proto::events::EventBody;
use nexo_proto::seq::Seq;
use serde_json::Value;
use std::sync::Arc;

impl Projector {
    pub fn apply_message_deltas(
        &mut self,
        thread_id: &str,
        deltas: impl IntoIterator<Item = MessageDelta>,
    ) -> Vec<EventBody> {
        self.threads.get_mut(thread_id).map_or_else(Vec::new, |state| {
            apply_message_deltas(state, deltas)
        })
    }

}

/// The assistant row being written. Created on the first thing it says, and given
/// the id it will keep when Pi ends it.
pub(super) fn draft(state: &mut ThreadState, at_ms: i64) -> &mut Message {
    if state.live.draft.is_none() {
        let id = next_message_id(state, &state.shell.id.clone());
        state.live.draft = Some(Message {
            id,
            thread_id: state.shell.id.clone(),
            run_id: state.shell.run.as_ref().map(|run| run.id.clone()),
            role: MessageRole::Assistant,
            content: MessageContent::Blocks(Vec::new()),
            thinking: Vec::new(),
            at_ms: Some(at_ms),
            intent: None,
            stop_reason: None,
            output_tokens: None,
            duration_ms: None,
            // The row a client has to draw as still being written: more text,
            // thoughts and calls can still land on it, and it has no ending of its
            // own until Pi or the daemon gives it one.
            streaming: true,
            through_seq: Seq::ZERO,
        });
    }
    state.live.draft.as_mut().expect("set just above")
}

/// Appends streamed text to the draft's last text block, opening a new one when
/// the previous block was something else (a tool call, a thought).
pub(super) fn append_block(state: &mut ThreadState, block: ContentBlock, at_ms: i64) -> bool {
    // A block boundary seals the previous block: a fresh block opens rather
    // than merging into whatever the draft ends with.
    let fresh = std::mem::take(&mut state.live.fresh_thinking_block);
    let mut thinking_clipped = state.live.thinking_clipped;
    let draft = draft(state, at_ms);
    let MessageContent::Blocks(blocks) = &mut draft.content else {
        return false;
    };
    let mergeable = matches!(
        (&block, blocks.last()),
        (ContentBlock::Text { .. }, Some(ContentBlock::Text { .. }))
            | (
                ContentBlock::Thinking { .. },
                Some(ContentBlock::Thinking { .. })
            )
    ) && !(fresh && matches!(block, ContentBlock::Thinking { .. }));
    if mergeable {
        match (block, blocks.last_mut().expect("non-empty")) {
            (ContentBlock::Text { text }, ContentBlock::Text { text: existing }) => {
                existing.push_str(&text);
            }
            (
                ContentBlock::Thinking { thinking },
                ContentBlock::Thinking { thinking: existing },
            ) => {
                if thinking_clipped {
                    return false;
                }
                existing.push_str(&thinking);
                let clipped = raw::clip(existing, THOUGHT_CHARS);
                if clipped != *existing {
                    *existing = clipped;
                    thinking_clipped = true;
                }
            }
            _ => {}
        }
    } else {
        blocks.push(match block {
            ContentBlock::Thinking { thinking } => {
                let clipped = raw::clip(&thinking, THOUGHT_CHARS);
                thinking_clipped = clipped != thinking;
                ContentBlock::Thinking { thinking: clipped }
            }
            block => {
                thinking_clipped = false;
                block
            }
        });
    }
    state.live.thinking_clipped = thinking_clipped;
    true
}


pub enum MessageDelta {
    Text(String),
    /// A thinking delta for a named block, when the host says which.
    Thinking {
        content_index: Option<u32>,
        thinking: String,
    },
    /// A thinking block started; the next thinking delta opens a new block.
    ThinkingStart {
        content_index: Option<u32>,
    },
    /// A thinking block ended, carrying its authoritative content.
    ThinkingEnd {
        content_index: Option<u32>,
        content: String,
    },
}

impl MessageDelta {
    pub fn from_record(record: &Value) -> Option<Self> {
        if record.get("type")?.as_str()? != "message_update" {
            return None;
        }
        let update = record.get("assistantMessageEvent")?;
        let index = index_from(update);
        match update.get("type")?.as_str()? {
            "text_delta" => Some(Self::Text(update.get("delta")?.as_str()?.to_owned())),
            "thinking_delta" => Some(Self::Thinking {
                content_index: index,
                thinking: update.get("delta")?.as_str()?.to_owned(),
            }),
            "thinking_start" => Some(Self::ThinkingStart {
                content_index: index,
            }),
            "thinking_end" => Some(Self::ThinkingEnd {
                content_index: index,
                content: update
                    .get("content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
            }),
            _ => None,
        }
    }

    pub fn text(&self) -> &str {
        match self {
            Self::Text(text) => text,
            Self::Thinking { thinking, .. } => thinking,
            Self::ThinkingStart { .. } => "",
            Self::ThinkingEnd { content, .. } => content,
        }
    }
}

/// The host's own index for the block an update belongs to, when it carries one.
fn index_from(update: &Value) -> Option<u32> {
    update
        .get("contentIndex")
        .and_then(Value::as_u64)
        .map(|index| index as u32)
}

pub(super) fn apply_message_update(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    apply_message_deltas(state, MessageDelta::from_record(record))
}

pub(super) fn apply_message_deltas(
    state: &mut ThreadState,
    deltas: impl IntoIterator<Item = MessageDelta>,
) -> Vec<EventBody> {
    let at_ms = state
        .live
        .draft
        .as_ref()
        .and_then(|draft| draft.at_ms)
        .unwrap_or(state.shell.updated_at_ms);
    let mut changed = false;
    for delta in deltas {
        match delta {
            MessageDelta::Text(text) => {
                if text.is_empty() {
                    continue;
                }
                changed |= append_block(state, ContentBlock::Text { text }, at_ms);
            }
            MessageDelta::Thinking {
                content_index,
                thinking,
            } => {
                if thinking.is_empty() {
                    continue;
                }
                // A delta for a block other than the one currently open seals
                // it: the delta belongs to the block the host names, not to
                // whatever the draft ends with.
                if let Some(index) = content_index {
                    if state.live.thinking_block_index.is_some_and(|open| open != index) {
                        state.live.fresh_thinking_block = true;
                    }
                    state.live.thinking_block_index = Some(index);
                }
                changed |= append_block(state, ContentBlock::Thinking { thinking }, at_ms);
            }
            MessageDelta::ThinkingStart { content_index } => {
                state.live.fresh_thinking_block = true;
                state.live.thinking_block_index = content_index;
            }
            MessageDelta::ThinkingEnd {
                content_index: _,
                content,
            } => {
                if end_thinking(state, content, at_ms) {
                    changed = true;
                }
                state.live.thinking_block_index = None;
            }
        }
    }
    if changed {
        let message = state.live.draft.clone().expect("changed draft");
        vec![EventBody::MessageUpsert { message }]
    } else {
        Vec::new()
    }
}

/// Replaces the accumulated content of the thinking block just ended with the
/// harness's authoritative content.
fn end_thinking(state: &mut ThreadState, content: String, at_ms: i64) -> bool {
    let has_blocks = state.live.draft.as_ref().is_some_and(|draft| matches!(
        &draft.content,
        MessageContent::Blocks(blocks) if !blocks.is_empty()
    ));
    // An end with nothing to say and nothing to close is a no-op rather than a
    // fresh draft sitting open.
    if content.trim().is_empty() && !has_blocks {
        return false;
    }
    let clipped = raw::clip(&content, THOUGHT_CHARS);
    let was_clipped = clipped != content;
    let draft = draft(state, at_ms);
    let MessageContent::Blocks(blocks) = &mut draft.content else {
        return false;
    };
    let (changed, next_clipped) = match blocks.last_mut() {
        Some(ContentBlock::Thinking { thinking }) => {
            if *thinking == clipped {
                (false, was_clipped)
            } else {
                *thinking = clipped;
                (true, was_clipped)
            }
        }
        _ => {
            if content.trim().is_empty() {
                return false;
            }
            blocks.push(ContentBlock::Thinking { thinking: clipped });
            (true, was_clipped)
        }
    };
    state.live.thinking_clipped = next_clipped;
    changed
}

pub(super) fn apply_message_end(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let message = record.get("message");
    let role = message.and_then(|m| m.get("role")).and_then(Value::as_str);
    match role.unwrap_or("") {
        "user" => {
            let echo_content = message.and_then(|m| m.get("content"));
            let text = raw::content_text(echo_content);
            if text.is_empty() {
                return Vec::new();
            }
            // Pi echoes every prompt it takes, including the ones this daemon sent
            // and the ones it only queued. What the echo means depends on which:
            // a prompt already on screen echoes as a duplicate to skip, and a
            // prompt Pi was holding appears now, carrying the intent it went out
            // with. Counting them rather than matching text keeps a prompt the user
            // genuinely sent twice as two rows.
            let remembered = take_pending(state, &text);
            let (content, intent) = match remembered {
                Some(pending) => {
                    if pending.intent.is_none() {
                        return Vec::new();
                    }
                    let content = if pending.files.is_empty() {
                        blocks_from_content(echo_content)
                    } else {
                        prompt_content(&pending.display_text, &pending.images, &pending.files)
                    };
                    (content, pending.intent)
                }
                None => (blocks_from_content(echo_content), None),
            };
            let row = push_message(
                state,
                MessageRole::User,
                content,
                at_ms,
                intent,
                None,
            );
            touch(state, at_ms);
            vec![
                EventBody::MessageUpsert { message: row },
                thread_upsert(state),
            ]
        }
        "assistant" => {
            let content = message.and_then(|m| m.get("content"));
            let text = raw::content_text(content);
            let calls = raw::content_calls(content);
            let content_thoughts = raw::content_thoughts(content);
            // Some hosts stream reasoning but leave it out of the final message.
            // The draft is what the client already drew, so its thinking blocks
            // survive here instead of disappearing at `message_end`.
            let streamed_thinking: Vec<ContentBlock> = state
                .live
                .draft
                .as_ref()
                .and_then(|draft| draft.content.blocks())
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter(|block| matches!(block, ContentBlock::Thinking { .. }))
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            let at = message
                .and_then(|m| m.get("timestamp"))
                .and_then(Value::as_i64);
            let stop_reason = message
                .and_then(|m| m.get("stopReason"))
                .and_then(Value::as_str)
                .map(str::to_owned);
            // Kept for `agent_settled`, which arrives without an outcome of its
            // own. Recorded before the empty check: the row Pi sends for a failed
            // request can carry nothing to show.
            state.live.stop_reason = stop_reason.clone();
            // Pi, omp and ei report one response's buckets on the assistant
            // message itself (not a cumulative `usage_update`), so these are the
            // agents whose message_end adds to the thread's running meter.
            let reported_usage = reported_message_usage(state, message);

            let mut content_blocks = blocks_from_content(content);
            let has_images = content_blocks.blocks().is_some_and(|blocks| {
                blocks
                    .iter()
                    .any(|block| matches!(block, ContentBlock::Image { .. }))
            });

            if text.is_empty()
                && calls.is_empty()
                && content_thoughts.is_empty()
                && streamed_thinking.is_empty()
                && !has_images
            {
                // Nothing to show. A draft that said something is still dropped:
                // Pi's own final content is the authority on this message.
                let mut events = Vec::new();
                drop_draft(state, &mut events);
                if let Some(usage) = reported_usage {
                    events.push(merge_reported_usage(state, usage));
                }
                return events;
            }

            // The draft keeps its id, so the rows a client already has for the
            // streaming text are updated rather than duplicated.
            let id = match state.live.draft.take() {
                Some(draft) => draft.id,
                None => next_message_id(state, &state.shell.id.clone()),
            };
            state.live.thinking_clipped = false;
            let (output_tokens, duration_ms) = raw::response_timing(message);
            if content_thoughts.is_empty() && !streamed_thinking.is_empty() {
                let mut blocks = match content_blocks {
                    MessageContent::Blocks(blocks) => blocks,
                    MessageContent::Text(text) if text.is_empty() => Vec::new(),
                    MessageContent::Text(text) => vec![ContentBlock::Text { text }],
                };
                for block in streamed_thinking.into_iter().rev() {
                    blocks.insert(0, block);
                }
                content_blocks = MessageContent::Blocks(blocks);
            }
            let thoughts: Vec<String> = content_blocks
                .blocks()
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter_map(|block| match block {
                            ContentBlock::Thinking { thinking } => Some(thinking.clone()),
                            _ => None,
                        })
                        .collect()
                })
                .unwrap_or_default();
            let row = Message {
                id: id.clone(),
                thread_id: state.shell.id.clone(),
                run_id: state.shell.run.as_ref().map(|run| run.id.clone()),
                role: MessageRole::Assistant,
                content: content_blocks,
                thinking: thoughts
                    .iter()
                    .map(|thought| raw::clip(thought, THOUGHT_CHARS))
                    .collect(),
                at_ms: Some(at.unwrap_or(at_ms)),
                intent: None,
                stop_reason,
                output_tokens,
                duration_ms,
                streaming: false,
                through_seq: Seq::ZERO,
            };
            Arc::make_mut(&mut state.messages).push(row.clone());
            state.messages_total += 1;
            trim_messages_and_calls(state);

            let mut events = Vec::new();
            // The message carries the calls it asked for. Ones already answered
            // keep the outcome the live rows learned; the rest are still running.
            for spec in &calls {
                let known = find_call(state, &spec.id);
                let call = Call {
                    id: spec.id.clone(),
                    thread_id: state.shell.id.clone(),
                    message_id: id.clone(),
                    name: spec.name.clone(),
                    arguments: spec.arguments.clone(),
                    state: known
                        .as_ref()
                        .map(|call| call.state)
                        .unwrap_or(CallState::Running),
                    output: known.as_ref().and_then(|call| call.output.clone()),
                    details: known.as_ref().and_then(|call| call.details.clone()),
                    started_at_ms: known
                        .as_ref()
                        .and_then(|call| call.started_at_ms)
                        .or(Some(at.unwrap_or(at_ms))),
                    ended_at_ms: known.as_ref().and_then(|call| call.ended_at_ms),
                    through_seq: Seq::ZERO,
                };
                upsert_call(state, &call);
                events.push(EventBody::CallUpsert { call });
                if let Some(items) = todo_items_from_tool(&spec.name, spec.arguments.as_ref())
                    && let Some(todo) = replace_todos(state, items)
                {
                    events.push(todo);
                }
            }
            state
                .live
                .live_calls
                .retain(|call| !calls.iter().any(|spec| spec.id == call.id));
            touch(state, at_ms);
            events.push(EventBody::MessageUpsert { message: row });
            if let Some(usage) = reported_usage {
                events.push(merge_reported_usage(state, usage));
            }
            events.push(thread_upsert(state));
            events
        }
        // A tool result is not a transcript row: it says how a call ended.
        "toolResult" => {
            let Some(call_id) = message
                .and_then(|m| m.get("toolCallId"))
                .and_then(Value::as_str)
            else {
                return Vec::new();
            };
            let failed = message
                .and_then(|m| m.get("isError"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let output = raw::clip(
                &raw::result_text(message.and_then(|m| m.get("content"))),
                OUTPUT_CHARS,
            );
            let details = message
                .and_then(|m| m.get("details"))
                .filter(|details| !details.is_null())
                .cloned();
            update_call(state, call_id, failed, &output, details, at_ms)
        }
        _ => Vec::new(),
    }
}


pub(super) fn apply_agent_start(state: &mut ThreadState, at_ms: i64) -> Vec<EventBody> {
    // Each run has its own outcome: a failure from the turn before says nothing
    // about this one.
    state.live.stop_reason = None;
    {
        let run = run_for(state, at_ms);
        run.status = RunStatus::Running;
        run.outcome_unknown = false;
        run.started_at_ms.get_or_insert(at_ms);
        run.completed_at_ms = None;
    }
    state.shell.status = ThreadStatus::Running;
    state.runtime.state = RuntimeState::Running;
    state.runtime.started_at_ms.get_or_insert(at_ms);
    state.live.started_at_ms.get_or_insert(at_ms);
    touch(state, at_ms);
    let mut events = Vec::new();
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events.push(runtime_upsert(state));
    events
}

/// Drops a failed model attempt's streamed draft before its retry starts.
///
/// The next attempt streams from scratch; letting the failed attempt's text stay
/// would splice two replies into one row. Only the draft is discarded, never a
/// committed message.
pub(super) fn apply_live_reset(state: &mut ThreadState, at_ms: i64) -> Vec<EventBody> {
    let mut events = Vec::new();
    let draft_id = state.live.draft.as_ref().map(|draft| draft.id.clone());
    drop_draft(state, &mut events);
    if let Some(id) = draft_id {
        Arc::make_mut(&mut state.calls).retain(|call| call.message_id != id);
    }
    state.live.live_calls.clear();
    state.live.fresh_thinking_block = false;
    state.live.thinking_block_index = None;
    state.live.thinking_clipped = false;
    state.live.stop_reason = None;
    if !events.is_empty() {
        touch(state, at_ms);
    }
    events
}


pub(super) fn apply_agent_settled(state: &mut ThreadState, at_ms: i64) -> Vec<EventBody> {
    // Pi settles a turn whatever ended it, including a provider error, and a
    // retried error is replaced by the last message it sent. The run says which
    // of the two outcomes this was, so a client does not report a failure as a
    // finished turn.
    let failed = state.live.stop_reason.as_deref() == Some("error");
    let mut events = Vec::new();
    finalize_draft(state, at_ms, &mut events);
    state.live = LiveTurn::default();
    if let Some(run) = state.shell.run.as_mut() {
        run.status = if failed {
            RunStatus::Failed
        } else {
            RunStatus::Completed
        };
        run.completed_at_ms = Some(at_ms);
        run.outcome_unknown = false;
    }
    state.shell.status = if failed {
        ThreadStatus::Failed
    } else {
        ThreadStatus::Completed
    };
    state.runtime.state = RuntimeState::Running;
    touch(state, at_ms);
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events
}


/// The agent ended a turn in failure.
///
/// Pi reports this by exiting, and the exit closes the run. A transport that
/// outlives its failed turn — DeepSeek Harness, whose host serves many sessions —
/// has no exit to report, so it says so on the stream instead. Without this the run would stay open and
/// the thread would read as working forever, with nothing to see and no way to
/// send the next prompt.
pub(super) fn apply_agent_failed(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let message = record
        .get("error")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .unwrap_or("the agent failed this turn")
        .to_owned();
    let mut events = Vec::new();
    finalize_draft(state, at_ms, &mut events);
    state.live = LiveTurn::default();
    if let Some(run) = state.shell.run.as_mut().filter(|run| run.is_open() || run.outcome_unknown) {
        run.status = RunStatus::Failed;
        run.completed_at_ms = Some(at_ms);
        run.outcome_unknown = false;
    }
    state.shell.status = ThreadStatus::Failed;
    touch(state, at_ms);
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events.push(EventBody::BridgeError { message });
    events
}


/// Discards the row being written instead of publishing it.
///
/// A client has already been shown the row — the first streamed token emitted it —
/// so dropping it silently would leave a reply on screen that never was. The
/// removal takes its calls with it, which is what `MessageRemove` means.
pub(super) fn drop_draft(state: &mut ThreadState, events: &mut Vec<EventBody>) {
    state.live.thinking_clipped = false;
    let Some(draft) = state.live.draft.take() else {
        return;
    };
    let was_shown = !message_text(&draft).is_empty()
        || draft
            .content
            .blocks()
            .is_some_and(|blocks| !blocks.is_empty());
    if was_shown {
        events.push(EventBody::MessageRemove {
            message_id: draft.id,
        });
    }
}

/// Ends the assistant row that was being written, if anything was said. Pi's
/// `message_end` normally does this; when a turn is cut short instead, the text a
/// user already read stays in the transcript rather than vanishing with the run.
pub(super) fn finalize_draft(state: &mut ThreadState, at_ms: i64, events: &mut Vec<EventBody>) {
    state.live.thinking_clipped = false;
    let Some(mut draft) = state.live.draft.take() else {
        return;
    };
    let has_content = !message_text(&draft).is_empty()
        || draft
            .content
            .blocks()
            .is_some_and(|blocks| !blocks.is_empty());
    if !has_content {
        return;
    }
    // What a client drew as "still being written" is a finished row now: it gets
    // its timestamp, its actions, and no more shimmer.
    draft.streaming = false;
    Arc::make_mut(&mut state.messages).push(draft.clone());
    state.messages_total += 1;
    trim_messages_and_calls(state);
    refresh_shell(state);
    events.push(EventBody::MessageUpsert { message: draft });
    let _ = at_ms;
}
