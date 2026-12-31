//! Tool call lifecycle, queues, jobs, usage, todos, and UI dialog requests.

use super::stream::{append_block, draft};
use super::{
    MESSAGES_PER_THREAD, OUTPUT_CHARS, PendingPrompt, ThreadState, raw, run_for, run_upsert,
    runtime_upsert, thread_upsert, touch,
};
use nexo_proto::entities::{
    AgentKind, AskOption, AskQuestion, AskQuestionKind, Call, CallState, ContentBlock, Dialog,
    DialogKind, Job, JobStatus, MessageContent, QueuedPrompt, RunStatus, RuntimeState,
    ThreadStatus, TodoItem, TodoList, TodoStatus, Usage,
};
use nexo_proto::events::EventBody;
use nexo_proto::seq::Seq;
use serde_json::Value;
use std::sync::Arc;

/// The Pi requests that block until a person answers, as the protocol names them.
/// Everything else Pi sends over the extension channel is a notification.
fn dialog_kind(method: &str) -> Option<DialogKind> {
    match method {
        "select" => Some(DialogKind::Select),
        "confirm" => Some(DialogKind::Confirm),
        "input" => Some(DialogKind::Input),
        "editor" => Some(DialogKind::Editor),
        // ei's multi-question form: one request carrying a `questions` array,
        // answered by id rather than as a single value.
        "ask" => Some(DialogKind::Ask),
        _ => None,
    }
}

/// The questions of an `ask`, read from the record the transport emits. ei
/// sends its own shape and Claude's transport normalizes `AskUserQuestion`
/// into the same one; both are kept whole so the UI draws each by kind and
/// answers by id.
fn ask_questions(record: &Value) -> Vec<AskQuestion> {
    record
        .get("questions")
        .and_then(Value::as_array)
        .map(|questions| {
            questions
                .iter()
                .filter_map(|question| {
                    let kind = match question.get("kind").and_then(Value::as_str) {
                        Some("select") => AskQuestionKind::Select,
                        Some("text") => AskQuestionKind::Text,
                        _ => return None,
                    };
                    let options = question
                        .get("options")
                        .and_then(Value::as_array)
                        .map(|options| {
                            options
                                .iter()
                                .filter_map(|option| match option {
                                    Value::String(label) => Some(AskOption {
                                        label: label.clone(),
                                        description: None,
                                    }),
                                    Value::Object(detail) => Some(AskOption {
                                        label: detail.get("label")?.as_str()?.to_owned(),
                                        description: detail
                                            .get("description")
                                            .and_then(Value::as_str)
                                            .map(str::to_owned),
                                    }),
                                    _ => None,
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(AskQuestion {
                        id: question.get("id")?.as_str()?.to_owned(),
                        kind,
                        prompt: question.get("prompt")?.as_str()?.to_owned(),
                        description: question
                            .get("description")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                        header: question
                            .get("header")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                        options,
                        multi_select: question
                            .get("multiSelect")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                        freeform: question
                            .get("freeform")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                        placeholder: question
                            .get("placeholder")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                        prefill: question
                            .get("prefill")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                        optional: question
                            .get("optional")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}


/// Trims `state.messages` to `MESSAGES_PER_THREAD` and evicts calls whose
/// `message_id` is no longer retained and that are neither running nor part of
/// the active draft.
pub(super) fn trim_messages_and_calls(state: &mut ThreadState) {
    if state.messages.len() <= MESSAGES_PER_THREAD {
        return;
    }
    let excess = state.messages.len() - MESSAGES_PER_THREAD;
    let messages = Arc::make_mut(&mut state.messages);
    messages.drain(0..excess);
    let kept_ids: std::collections::HashSet<&str> =
        messages.iter().map(|m| m.id.as_str()).collect();
    let draft_id = state.live.draft.as_ref().map(|d| d.id.as_str());
    let live_call_ids: std::collections::HashSet<&str> =
        state.live.live_calls.iter().map(|c| c.id.as_str()).collect();
    Arc::make_mut(&mut state.calls).retain(|call| {
        call.state == CallState::Running
            || kept_ids.contains(call.message_id.as_str())
            || draft_id == Some(call.message_id.as_str())
            || live_call_ids.contains(call.id.as_str())
    });
}


pub(super) fn upsert_call(state: &mut ThreadState, call: &Call) {
    let calls = Arc::make_mut(&mut state.calls);
    match calls.iter_mut().find(|existing| existing.id == call.id) {
        Some(existing) => *existing = call.clone(),
        None => calls.push(call.clone()),
    }
}

pub(super) fn has_call(state: &ThreadState, call_id: &str) -> bool {
    state.calls.iter().any(|call| call.id == call_id)
}

pub(super) fn find_call(state: &mut ThreadState, call_id: &str) -> Option<Call> {
    state.calls.iter().find(|call| call.id == call_id).cloned()
}


pub(super) fn apply_queue_update(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    // Pi reports its queues in full, so the mirror is a snapshot, not a tally.
    let steering = read_queue(record, "steering", "s", &state.shell.id, &state.pending_prompts);
    let follow_up = read_queue(record, "followUp", "f", &state.shell.id, &state.pending_prompts);
    state.queue.steering = steering;
    state.queue.follow_up = follow_up;
    let queue = state.queue.clone();
    vec![EventBody::QueueReplace { queue }]
}

/// One of the two queues, as rows.
///
/// Pi reports the whole queue each time as plain text, so its ids are positional:
/// they only have to be stable within one snapshot, which is the only thing a
/// client compares them across. An agent that owns the queue's items — DeepSeek
/// Harness addresses them one at a time — sends `{ id, text }` instead, and its ids
/// are kept verbatim because they are what an edit or a removal names.
fn read_queue(
    record: &Value,
    key: &str,
    kind: &str,
    thread_id: &str,
    pending: &[PendingPrompt],
) -> Vec<QueuedPrompt> {
    let queue_item = |id: String, text: String| {
        let matched = pending
            .iter()
            .find(|prompt| prompt.intent.is_some() && prompt.text == text);
        QueuedPrompt {
            id,
            text: matched.map_or_else(|| text.clone(), |prompt| prompt.display_text.clone()),
            prompt_text: text,
            files: matched.map_or_else(Vec::new, |prompt| prompt.files.clone()),
        }
    };
    record
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .enumerate()
                .filter_map(|(index, item)| match item {
                    Value::String(text) => Some(queue_item(
                        format!("{thread_id}-q{kind}{index}"),
                        text.clone(),
                    )),
                    Value::Object(fields) => fields
                        .get("text")
                        .and_then(Value::as_str)
                        .map(|text| queue_item(
                            fields
                                .get("id")
                                .and_then(Value::as_str)
                                .filter(|id| !id.is_empty())
                                .map(str::to_owned)
                                .unwrap_or_else(|| format!("{thread_id}-q{kind}{index}")),
                            text.to_owned(),
                        )),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default()
}


fn add_counts(previous: Option<u64>, next: Option<u64>) -> Option<u64> {
    match (previous, next) {
        (Some(previous), Some(next)) => Some(previous.saturating_add(next)),
        (previous, None) => previous,
        (None, next) => next,
    }
}

fn usage_from_message(message: Option<&Value>) -> Option<Usage> {
    let usage = message?.get("usage")?;
    let count = |key: &str| usage.get(key).and_then(Value::as_u64);
    let usage = Usage {
        thread_id: String::new(),
        context_used: None,
        context_size: None,
        input_tokens: count("input"),
        output_tokens: count("output"),
        cache_read_tokens: count("cacheRead"),
        cache_write_tokens: count("cacheWrite"),
        through_seq: Seq::ZERO,
    };
    (!usage.is_empty()).then_some(usage)
}

/// The per-response usage a Pi-family assistant message carries, when this
/// thread's agent is one that reports it there. Claude, Codex, DeepSeek Harness
/// and agy send cumulative `usage_update` records instead; reading their message
/// bodies as well would count the same tokens twice.
pub(super) fn reported_message_usage(state: &ThreadState, message: Option<&Value>) -> Option<Usage> {
    matches!(state.shell.agent, AgentKind::Pi | AgentKind::Omp | AgentKind::Ei)
        .then(|| message.and_then(|message| usage_from_message(Some(message))))
        .flatten()
}

/// Adds one assistant response's buckets to the cumulative meter and returns the
/// whole-row event the store projects. This is the same running total the agents
/// that emit `usage_update` maintain for themselves.
pub(super) fn merge_reported_usage(state: &mut ThreadState, mut usage: Usage) -> EventBody {
    usage.thread_id = state.shell.id.clone();
    if let Some(previous) = &state.usage {
        usage.input_tokens = add_counts(previous.input_tokens, usage.input_tokens);
        usage.output_tokens = add_counts(previous.output_tokens, usage.output_tokens);
        usage.cache_read_tokens = add_counts(previous.cache_read_tokens, usage.cache_read_tokens);
        usage.cache_write_tokens = add_counts(previous.cache_write_tokens, usage.cache_write_tokens);
        usage.context_used = previous.context_used;
        usage.context_size = previous.context_size;
    }
    state.usage = Some(usage.clone());
    EventBody::UsageReplace { usage }
}

pub(super) fn apply_tool_start(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    state.next_call += 1;
    let id = record
        .get("toolCallId")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| format!("{}-call{}", state.shell.id, state.next_call));
    let name = record
        .get("toolName")
        .and_then(Value::as_str)
        .unwrap_or("a tool")
        .to_owned();
    let arguments = record.get("args").filter(|args| args.is_object()).cloned();
    let initial_details = record
        .get("details")
        .filter(|details| !details.is_null())
        .cloned();
    // A plan tool replaces the thread's todo list as it is called. Hooked here
    // as well as in message_end because a host can announce a call either way
    // first; replace_todos drops the second copy as unchanged.
    let todo_event = todo_items_from_tool(&name, arguments.as_ref())
        .and_then(|items| replace_todos(state, items));

    // Pi announces the call twice: in the assistant row that asked for it, and as
    // the tool starts. Whichever came first owns the call, and the row it names
    // owns it too. A call already on a row therefore adds nothing here — and must
    // not open a draft of its own, because a draft that ends up holding nothing
    // else is dropped when the turn ends, and dropping a row takes its calls with
    // it. That is how a finished call disappeared from the transcript.
    if has_call(state, &id) {
        let mut events: Vec<EventBody> = todo_event.into_iter().collect();
        if let Some(details) = initial_details
            && let Some(mut existing) = find_call(state, &id)
        {
            let merged = merge_details(existing.details.clone(), Some(details));
            if existing.details != merged {
                existing.details = merged;
                existing.through_seq = Seq::ZERO;
                upsert_call(state, &existing);
                for live in state.live.live_calls.iter_mut() {
                    if live.id == id {
                        *live = existing.clone();
                    }
                }
                events.push(EventBody::CallUpsert { call: existing });
            }
        }
        return events;
    }

    let message_id = draft(state, at_ms).id.clone();
    let call = Call {
        id: id.clone(),
        thread_id: state.shell.id.clone(),
        message_id,
        name,
        arguments: arguments.clone(),
        state: CallState::Running,
        output: None,
        details: initial_details,
        started_at_ms: Some(at_ms),
        ended_at_ms: None,
        through_seq: Seq::ZERO,
    };
    upsert_call(state, &call);
    state.live.live_calls.push(call.clone());
    append_block(
        state,
        ContentBlock::ToolCall {
            id,
            name: call.name.clone(),
            arguments: arguments.unwrap_or(Value::Null),
        },
        at_ms,
    );
    let mut events = vec![
        EventBody::CallUpsert { call },
        EventBody::MessageUpsert {
            message: state.live.draft.clone().expect("draft opened above"),
        },
    ];
    events.extend(todo_event);
    events
}

pub(super) fn apply_tool_end(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let call_id = record
        .get("toolCallId")
        .and_then(Value::as_str)
        .unwrap_or("");
    let failed = record
        .get("isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let output = raw::clip(&raw::result_text(record.get("result")), OUTPUT_CHARS);
    // ei reports a structured result beside the text for tools whose answer is
    // more than words (fetch, codemode, subagents, peers, diffs). Keep it whole:
    // a client draws a tool-specific card from it, and only ei knows the shape.
    let details = record
        .get("result")
        .and_then(|result| result.get("details"))
        .filter(|details| !details.is_null())
        .cloned();
    update_call(state, call_id, failed, &output, details, at_ms)
}

/// Shallow-merges structured call `details` when both existing and incoming
/// payloads are JSON objects so separate updates (e.g. live `subagent` /
/// `subCalls` updates and trailing `images`) never wipe each other out.
fn merge_details(existing: Option<Value>, incoming: Option<Value>) -> Option<Value> {
    match (existing, incoming) {
        (Some(Value::Object(mut base)), Some(Value::Object(patch))) => {
            for (key, value) in patch {
                base.insert(key, value);
            }
            Some(Value::Object(base))
        }
        (_, Some(value)) => Some(value),
        (existing, None) => existing,
    }
}

/// Replaces a running call's presentation details without settling it.
///
/// A `run_code` program reports each sub-call it dispatches this way, subagent
/// translators stream nested tool calls and status updates this way, and Pi /
/// omp report `partialResult` progress this way. The update is dropped for a
/// call this fold never saw, because there is no row to change and inventing
/// one would put a call in a message that never asked for it.
pub(super) fn apply_tool_update(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let call_id = record
        .get("toolCallId")
        .and_then(Value::as_str)
        .unwrap_or("");
    if call_id.is_empty() {
        return Vec::new();
    }
    let Some(mut call) = find_call(state, call_id) else {
        return Vec::new();
    };
    let mut changed = false;
    let mut header_changed = false;
    if let Some(name) = record
        .get("toolName")
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        && call.name != name
    {
        call.name = name.to_owned();
        changed = true;
        header_changed = true;
    }
    if let Some(args) = record.get("args").filter(|args| !args.is_null())
        && call.arguments.as_ref() != Some(args)
    {
        call.arguments = Some(args.clone());
        changed = true;
        header_changed = true;
    }
    let incoming_details = record
        .get("details")
        .or_else(|| record.pointer("/partialResult/details"))
        .filter(|details| !details.is_null())
        .cloned();
    if let Some(details) = incoming_details {
        let merged = merge_details(call.details.clone(), Some(details));
        if call.details != merged {
            call.details = merged;
            changed = true;
        }
    }
    let incoming_output = record
        .get("output")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| {
            record
                .get("partialResult")
                .map(|partial| raw::result_text(Some(partial)))
                .filter(|text| !text.is_empty())
        })
        .map(|text| raw::clip(&text, OUTPUT_CHARS));
    if let Some(output) = incoming_output.filter(|text| !text.is_empty())
        && call.output.as_deref() != Some(output.as_str())
    {
        call.output = Some(output);
        changed = true;
    }
    if !changed {
        return Vec::new();
    }
    call.through_seq = Seq::ZERO;
    upsert_call(state, &call);
    for live in state.live.live_calls.iter_mut() {
        if live.id == call_id {
            *live = call.clone();
        }
    }
    let mut events = vec![EventBody::CallUpsert { call: call.clone() }];
    if header_changed
        && let Some(draft) = state.live.draft.as_mut()
        && let MessageContent::Blocks(blocks) = &mut draft.content
    {
        let mut draft_changed = false;
        for block in blocks.iter_mut() {
            if let ContentBlock::ToolCall {
                id,
                name,
                arguments,
            } = block
                && id == call_id
            {
                *name = call.name.clone();
                *arguments = call.arguments.clone().unwrap_or(Value::Null);
                draft_changed = true;
            }
        }
        if draft_changed {
            events.push(EventBody::MessageUpsert {
                message: draft.clone(),
            });
        }
    }
    events
}

/// Records how a call ended. The answer belongs to the live row while the run is
/// inside the call and to the message that asked for it once that message is
/// recorded — which of the two came first is Pi's business, so both are told.
pub(super) fn update_call(
    state: &mut ThreadState,
    call_id: &str,
    failed: bool,
    output: &str,
    details: Option<Value>,
    at_ms: i64,
) -> Vec<EventBody> {
    if call_id.is_empty() {
        return Vec::new();
    }
    let existing = find_call(state, call_id);
    // The row that asked for the call keeps it. A draft opened afterwards is not
    // that row, and moving the call onto it would leave the published row without
    // the work it did — and the draft, if it holds nothing else, is dropped.
    let message_id = existing
        .as_ref()
        .map(|call| call.message_id.clone())
        .filter(|id| !id.is_empty())
        .or_else(|| state.live.draft.as_ref().map(|draft| draft.id.clone()))
        .unwrap_or_default();
    let call = Call {
        id: call_id.to_owned(),
        thread_id: state.shell.id.clone(),
        message_id,
        name: existing
            .as_ref()
            .map(|call| call.name.clone())
            .unwrap_or_else(|| "a tool".to_owned()),
        arguments: existing.as_ref().and_then(|call| call.arguments.clone()),
        state: if failed {
            CallState::Failed
        } else {
            CallState::Done
        },
        output: if output.is_empty() {
            existing.as_ref().and_then(|call| call.output.clone())
        } else {
            Some(output.to_owned())
        },
        details: merge_details(
            existing.as_ref().and_then(|call| call.details.clone()),
            details,
        ),
        started_at_ms: existing
            .as_ref()
            .and_then(|call| call.started_at_ms)
            .or(Some(at_ms)),
        ended_at_ms: Some(at_ms),
        through_seq: Seq::ZERO,
    };
    upsert_call(state, &call);
    for live in state.live.live_calls.iter_mut() {
        if live.id == call_id {
            *live = call.clone();
        }
    }
    vec![EventBody::CallUpsert { call }]
}


/// One background job appeared or changed. The job is kept newest-first, which is
/// the order a status list reads in.
pub(super) fn apply_job(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let (Some(id), Some(label)) = (
        record.get("id").and_then(Value::as_str),
        record.get("label").and_then(Value::as_str),
    ) else {
        return Vec::new();
    };
    let status = record
        .get("status")
        .and_then(Value::as_str)
        .and_then(JobStatus::from_stored)
        .unwrap_or(JobStatus::Running);
    let job = Job {
        id: id.to_owned(),
        thread_id: state.shell.id.clone(),
        label: label.to_owned(),
        kind: record
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        status,
        detail: record
            .get("detail")
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(str::to_owned),
        output: record
            .get("output")
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(str::to_owned),
        started_at_ms: record
            .get("startedAt")
            .and_then(Value::as_i64)
            .unwrap_or(state.shell.updated_at_ms),
        completed_at_ms: record.get("completedAt").and_then(Value::as_i64),
        through_seq: Seq::ZERO,
    };
    let existing = state.jobs.iter().position(|row| row.id == job.id);
    match existing {
        Some(index) if state.jobs[index] == job => return Vec::new(),
        Some(index) => {
            // Keep the list in its own order: a job that changes status does not
            // become newer than the one started after it.
            state.jobs[index] = job.clone();
        }
        None => {
            let at = state
                .jobs
                .iter()
                .position(|row| row.started_at_ms < job.started_at_ms)
                .unwrap_or(state.jobs.len());
            state.jobs.insert(at, job.clone());
        }
    }
    vec![EventBody::JobUpsert { job }]
}

/// The host no longer lists a job. A row nobody lists is gone, not finished: its
/// last status was already sent.
pub(super) fn apply_job_remove(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let Some(id) = record.get("id").and_then(Value::as_str) else {
        return Vec::new();
    };
    let Some(index) = state.jobs.iter().position(|row| row.id == id) else {
        return Vec::new();
    };
    state.jobs.remove(index);
    vec![EventBody::JobRemove {
        job_id: id.to_owned(),
    }]
}


/// What the agent has spent. The record carries the whole picture it knows — an
/// absent field is "this agent does not report that", not "unchanged" — and the
/// row is replaced as one entity, so a client that missed three updates still
/// reads the same numbers.
pub(super) fn apply_usage(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let count = |key: &str| record.get(key).and_then(Value::as_u64);
    let usage = Usage {
        thread_id: state.shell.id.clone(),
        context_used: count("contextUsed"),
        context_size: count("contextSize"),
        input_tokens: count("inputTokens"),
        output_tokens: count("outputTokens"),
        cache_read_tokens: count("cacheReadTokens"),
        cache_write_tokens: count("cacheWriteTokens"),
        through_seq: Seq::ZERO,
    };
    if usage.is_empty() || state.usage.as_ref() == Some(&usage) {
        return Vec::new();
    }
    state.usage = Some(usage.clone());
    vec![EventBody::UsageReplace { usage }]
}

/// Replaces the thread's todo list when a canonical snapshot differs. An
/// unchanged write is a no-op, so a host that reports the same list twice (an
/// event and a projection, or a message and a tool start) cannot bounce a
/// second event back.
pub(super) fn replace_todos(state: &mut ThreadState, items: Vec<TodoItem>) -> Option<EventBody> {
    if state.todos.items == items {
        return None;
    }
    let todos = TodoList {
        thread_id: state.shell.id.clone(),
        items,
        through_seq: Seq::ZERO,
    };
    state.todos = todos.clone();
    Some(EventBody::TodoReplace { todos })
}

fn parse_todo_status(raw: &str) -> TodoStatus {
    match raw {
        "completed" | "done" => TodoStatus::Completed,
        "in_progress" | "inProgress" | "in-progress" | "active" => TodoStatus::InProgress,
        _ => TodoStatus::Pending,
    }
}

fn parse_todo_items(items: &[Value], content_key: &str) -> Vec<TodoItem> {
    items
        .iter()
        .filter_map(|item| {
            let content = item
                .get(content_key)
                .or_else(|| item.get("content"))
                .and_then(Value::as_str)?
                .trim();
            if content.is_empty() {
                return None;
            }
            Some(TodoItem {
                content: content.to_owned(),
                status: parse_todo_status(
                    item.get("status").and_then(Value::as_str).unwrap_or("pending"),
                ),
            })
        })
        .collect()
}

/// The canonical todo snapshot a plan tool carries in its arguments.
///
/// Claude Code, omp and compatible Pi extensions call their list tool
/// `TodoWrite` with a `todos` array; Codex and omp's planning tool is
/// `update_plan` with a `plan` array of steps. Both carry content and status;
/// only the field names and Codex's camelCase `inProgress` differ. Any other
/// tool, or a malformed argument object, leaves the list alone.
pub(super) fn todo_items_from_tool(name: &str, args: Option<&Value>) -> Option<Vec<TodoItem>> {
    let args = args?;
    let (field, content_key) = match name.to_ascii_lowercase().as_str() {
        "todowrite" | "todo_write" | "write_todos" => ("todos", "content"),
        "update_plan" | "updateplan" => ("plan", "step"),
        "todo" if args.get("todos").is_some() => ("todos", "content"),
        _ => return None,
    };
    let items = args.get(field)?.as_array()?;
    Some(parse_todo_items(items, content_key))
}

/// Replaces a thread's todo list with the complete snapshot a translator
/// recorded. The latest snapshot wins; the fold keeps it as thread state.
pub(super) fn apply_todos(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let items = record
        .get("todos")
        .and_then(Value::as_array)
        .map(|items| parse_todo_items(items, "content"))
        .unwrap_or_default();
    replace_todos(state, items).into_iter().collect()
}

pub(super) fn apply_ui_request(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let method = record.get("method").and_then(Value::as_str).unwrap_or("");
    let Some(kind) = dialog_kind(method) else {
        return Vec::new();
    };
    // Pi's own words, kept whole: a client has to draw the question without
    // asking again, and an answer is only valid for the id Pi is waiting on.
    state.runtime.dialog = Some(Dialog {
        id: record
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("dialog")
            .to_owned(),
        kind,
        title: record
            .get("title")
            .and_then(Value::as_str)
            .map(str::to_owned),
        message: record
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_owned),
        placeholder: record
            .get("placeholder")
            .and_then(Value::as_str)
            .map(str::to_owned),
        prefill: record
            .get("prefill")
            .and_then(Value::as_str)
            .map(str::to_owned),
        options: record
            .get("options")
            .and_then(Value::as_array)
            .map(|options| {
                options
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default(),
        questions: ask_questions(record),
        timeout_ms: record.get("timeout").and_then(Value::as_i64),
        asked_at_ms: at_ms,
    });
    {
        let run = run_for(state, at_ms);
        run.status = RunStatus::Waiting;
    }
    state.shell.status = ThreadStatus::Waiting;
    state.runtime.state = RuntimeState::Waiting;
    touch(state, at_ms);
    let mut events = Vec::new();
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events.push(runtime_upsert(state));
    events
}

/// Clears the question a runtime is blocked on and un-pauses what it was holding.
///
/// Two routes reach this: Pi's own `extension_ui_response` on the record stream
/// (its `timeout` resolving the dialog on Pi's side counts too), and this daemon
/// sending an answer that Pi accepted. Both mean nobody is blocked any more, and
/// there is one rule for what that does to the run, so it lives here once.
pub(super) fn end_dialog_wait(state: &mut ThreadState, at_ms: i64) -> Vec<EventBody> {
    state.runtime.dialog = None;
    let was_waiting = state
        .shell
        .run
        .as_ref()
        .is_some_and(|run| run.status == RunStatus::Waiting);
    if was_waiting {
        if let Some(run) = state.shell.run.as_mut() {
            run.status = RunStatus::Running;
        }
        state.shell.status = ThreadStatus::Running;
        state.runtime.state = RuntimeState::Running;
    }
    touch(state, at_ms);
    let mut events = Vec::new();
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events.push(runtime_upsert(state));
    events
}

/// Pi's own answer arrived — from this daemon, or from Pi resolving the dialog on
/// its side when its `timeout` passed. When the response names a dialog id, it
/// only clears the active dialog if the ids match, so a stale timeout or cancel
/// cannot wipe out a newer permission prompt.
pub(super) fn apply_ui_response(
    state: &mut ThreadState,
    record: &Value,
    at_ms: i64,
) -> Vec<EventBody> {
    let Some(active) = state.runtime.dialog.as_ref() else {
        return Vec::new();
    };
    if let Some(id) = record
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        && active.id != id
    {
        return Vec::new();
    }
    end_dialog_wait(state, at_ms)
}
