//! Pure translation between Google Antigravity's Agent Client Protocol (ACP)
//! frames and the daemon's single record vocabulary.
//!
//! Keeping every wire translation here — with zero subprocess or I/O ownership —
//! lets the tests exercise session metadata, model/effort derivation, streaming
//! text/thought chunks, tool lifecycles, permission requests, usage updates and
//! turn completion directly against real `agy acp --stdio` shapes.

use crate::bridge::SlashCommand;
use crate::dialogs::{ALLOW_LABEL, DENY_LABEL};
use nexo_proto::entities::{AGY_BYPASS, AGY_DEFAULT, WorkModeOption};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};

/// The single fixed provider name attributed to Antigravity catalog rows.
pub const PROVIDER: &str = "agy";
/// Maximum characters retained per tool call output payload.
pub const TOOL_OUTPUT_CHARS: usize = 16_000;

/// A JSON-RPC id echoed verbatim on responses to agent requests.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum RequestId {
    Number(i64),
    String(String),
}

impl RequestId {
    #[must_use]
    pub fn from_value(value: &Value) -> Option<RequestId> {
        match value {
            Value::Number(number) => number.as_i64().map(RequestId::Number),
            Value::String(text) => Some(RequestId::String(text.clone())),
            _ => None,
        }
    }

    #[must_use]
    pub fn value(&self) -> Value {
        match self {
            RequestId::Number(number) => json!(number),
            RequestId::String(text) => json!(text),
        }
    }
}

/// One model entry offered by Antigravity, with its supported effort levels.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelRow {
    pub provider: String,
    pub id: String,
    pub name: String,
    pub efforts: Vec<String>,
}

impl ModelRow {
    #[must_use]
    pub fn value(&self) -> Value {
        json!({
            "provider": self.provider,
            "id": self.id,
            "name": self.name,
            "levels": self.efforts,
        })
    }
}

/// One option offered by an ACP `session/request_permission` request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PermissionOption {
    pub option_id: String,
    pub name: String,
    pub kind: String,
}

/// A pending ACP permission request waiting for a user decision.
#[derive(Debug, Clone)]
pub struct PendingPermission {
    pub rpc_id: RequestId,
    pub options: Vec<PermissionOption>,
}

/// Which of the two queues a prompt waits in while a turn is running.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueueKind {
    Steering,
    FollowUp,
}

/// One queued user prompt waiting for the active turn to finish.
#[derive(Debug, Clone)]
pub struct QueuedPrompt {
    pub id: String,
    pub text: String,
    pub images: Vec<Value>,
}

/// Current context window usage reported via `usage_update`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Meter {
    pub context_used: Option<u64>,
    pub context_size: Option<u64>,
}

#[derive(Debug, Clone)]
enum StepBlock {
    Thinking(String),
    Text(String),
}

impl StepBlock {
    fn into_value(self) -> Value {
        match self {
            StepBlock::Thinking(thinking) => json!({ "type": "thinking", "thinking": thinking }),
            StepBlock::Text(text) => json!({ "type": "text", "text": text }),
        }
    }
}

#[derive(Debug, Default)]
struct ToolState {
    name: String,
    raw_name: String,
    title: String,
    kind: String,
    args: Value,
    location: Option<(String, Option<u64>)>,
    output: String,
    images: Vec<Value>,
    started: bool,
    finished: bool,
}

/// A completed read tool call whose result named an image on disk without
/// inlining its pixels, so the transport can load the bytes into `details.images`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalImageRead {
    pub tool_call_id: String,
    pub path: String,
}

/// Records and pending-permission side effects produced by one ACP frame.
#[derive(Debug, Default)]
pub struct Translated {
    pub records: Vec<Value>,
    /// Completed read tool calls whose images live on disk rather than inline
    /// in the ACP frame.
    pub image_reads: Vec<LocalImageRead>,
    /// Permission requests that should be answered with `cancelled` because the
    /// turn or session ended before the person answered.
    pub abandoned: Vec<PendingPermission>,
    /// Answer to send back immediately to an agent-initiated JSON-RPC request.
    pub answer: Option<(RequestId, Value)>,
    /// Method-not-found error to send back for unsupported agent requests.
    pub refuse: Option<(RequestId, String)>,
}

/// Mutable state for one `agy acp` session.
#[derive(Debug)]
pub struct Session {
    pub session_id: String,
    pub model: Option<ModelRow>,
    pub effort: Option<String>,
    pub work_mode: String,
    /// Whether this process was launched with `--dangerously-skip-permissions`.
    /// That flag lives for the entire subprocess, so ACP's `default` mode reports
    /// must not overwrite `work_mode` while it is active.
    pub bypass: bool,
    pub catalog: Vec<ModelRow>,
    pub work_modes: Vec<WorkModeOption>,
    pub commands: Vec<SlashCommand>,
    pub meter: Meter,
    pub turn_active: bool,
    pub aborted: bool,
    pub closed: bool,
    /// Prompts waiting while a turn is running. Steering and follow-up are kept
    /// apart because the UI draws a pending steer in the transcript and a
    /// follow-up in the queue card; steering runs first when the turn settles.
    pub queued_steering: VecDeque<QueuedPrompt>,
    pub queued_follow_up: VecDeque<QueuedPrompt>,
    next_queue: u64,
    /// Open assistant thinking/text blocks for the current step.
    blocks: Vec<StepBlock>,
    /// Tool call state keyed by ACP `toolCallId`.
    tools: HashMap<String, ToolState>,
    /// Pending permission dialogs keyed by the daemon dialog id.
    permissions: HashMap<String, PendingPermission>,
    next_permission: u64,
    /// Base model ids whose `configOptions` entry was seen.
    has_model_config: bool,
    has_effort_config: bool,
}

impl Session {
    #[must_use]
    pub fn new(work_mode: String) -> Session {
        let mode = if work_mode.trim().is_empty() {
            AGY_DEFAULT.to_owned()
        } else {
            work_mode
        };
        let bypass = mode == AGY_BYPASS;
        Session {
            session_id: String::new(),
            model: None,
            effort: None,
            work_mode: mode,
            bypass,
            catalog: Vec::new(),
            work_modes: WorkModeOption::agy_catalog(),
            commands: Vec::new(),
            meter: Meter::default(),
            turn_active: false,
            aborted: false,
            closed: false,
            queued_steering: VecDeque::new(),
            queued_follow_up: VecDeque::new(),
            next_queue: 0,
            blocks: Vec::new(),
            tools: HashMap::new(),
            permissions: HashMap::new(),
            next_permission: 0,
            has_model_config: false,
            has_effort_config: false,
        }
    }

    /// Reads `session/new` or `session/resume` response metadata.
    pub fn adopt_session(&mut self, result: &Value) {
        if let Some(id) = result.get("sessionId").and_then(Value::as_str)
            && !id.trim().is_empty()
        {
            self.session_id = id.to_owned();
        }
        if let Some(modes) = result.get("modes") {
            let parsed_modes = parse_modes(modes);
            if !parsed_modes.is_empty() {
                self.work_modes = with_bypass_mode(parsed_modes);
            }
            if !self.bypass
                && let Some(current) = modes.get("currentModeId").and_then(Value::as_str)
                && !current.trim().is_empty()
            {
                self.work_mode = current.to_owned();
            }
        }
        self.adopt_catalog_and_selection(result);
    }

    /// Updates catalog, current model, effort and modes from either a session
    /// open response or a `config_option_update` notification.
    pub fn adopt_catalog_and_selection(&mut self, payload: &Value) {
        let catalog = parse_catalog(payload);
        if !catalog.is_empty() {
            self.catalog = catalog;
        }
        if let Some(options) = payload.get("configOptions").and_then(Value::as_array) {
            for option in options {
                let id = option.get("id").and_then(Value::as_str).unwrap_or("");
                let current = option
                    .get("currentValue")
                    .and_then(Value::as_str)
                    .filter(|value| !value.trim().is_empty());
                match id {
                    "model" => {
                        self.has_model_config = true;
                        if let Some(model_id) = current {
                            self.set_current_model_by_id(model_id);
                        }
                    }
                    "thought_level" => {
                        self.has_effort_config = true;
                        if let Some(level) = current {
                            self.effort = Some(level.to_owned());
                        }
                    }
                    "mode" => {
                        if !self.bypass
                            && let Some(mode_id) = current
                        {
                            self.work_mode = mode_id.to_owned();
                        }
                        let mode_rows = parse_option_list(option.get("options"));
                        if !mode_rows.is_empty() {
                            self.work_modes = with_bypass_mode(mode_rows);
                        }
                    }
                    _ => {}
                }
            }
        }
        // Fallback when configOptions omits `model` or `thought_level`.
        if self.model.is_none()
            && let Some(current_model_id) = payload
                .get("models")
                .and_then(|models| models.get("currentModelId"))
                .and_then(Value::as_str)
                .filter(|id| !id.trim().is_empty())
        {
            self.set_current_model_by_id(current_model_id);
        }
    }

    pub fn set_current_model_by_id(&mut self, model_id: &str) {
        if let Some(row) = self.catalog.iter().find(|row| row.id == model_id) {
            self.model = Some(row.clone());
            return;
        }
        // Handle combined `<base>-<effort>` ids reported by `models.currentModelId`.
        for row in &self.catalog {
            for effort in &row.efforts {
                if model_id == format!("{}-{effort}", row.id) {
                    self.model = Some(row.clone());
                    if self.effort.is_none() {
                        self.effort = Some(effort.clone());
                    }
                    return;
                }
            }
        }
        self.model = Some(ModelRow {
            provider: PROVIDER.to_owned(),
            id: model_id.to_owned(),
            name: model_id.to_owned(),
            efforts: Vec::new(),
        });
    }

    #[must_use]
    pub fn has_model_config(&self) -> bool {
        self.has_model_config
    }

    #[must_use]
    pub fn has_effort_config(&self) -> bool {
        self.has_effort_config
    }

    #[must_use]
    pub fn catalog_row(&self, model_id: &str) -> Option<&ModelRow> {
        self.catalog.iter().find(|row| row.id == model_id)
    }

    #[must_use]
    pub fn models_value(&self) -> Vec<Value> {
        self.catalog.iter().map(ModelRow::value).collect()
    }

    #[must_use]
    pub fn efforts(&self) -> Vec<String> {
        self.model
            .as_ref()
            .map(|model| {
                self.catalog_row(&model.id)
                    .map(|row| row.efforts.clone())
                    .unwrap_or_else(|| model.efforts.clone())
            })
            .unwrap_or_default()
    }

    #[must_use]
    pub fn model_value(&self) -> Value {
        match &self.model {
            Some(model) => model.value(),
            None => Value::Null,
        }
    }

    #[must_use]
    pub fn state_value(&self) -> Value {
        json!({
            "sessionId": (!self.session_id.is_empty()).then_some(&self.session_id),
            "model": self.model_value(),
            "thinkingLevel": self.effort,
            "isStreaming": self.turn_active,
        })
    }

    #[must_use]
    pub fn state_record(&self) -> Value {
        json!({
            "type": "response",
            "command": "get_state",
            "success": true,
            "data": self.state_value(),
        })
    }

    /// Whether a prompt sent now must wait in the queue rather than start immediately.
    #[must_use]
    pub fn is_busy(&self) -> bool {
        self.turn_active
            || !self.queued_steering.is_empty()
            || !self.queued_follow_up.is_empty()
    }

    pub fn enqueue(&mut self, kind: QueueKind, text: &str, images: &[Value]) -> Value {
        self.next_queue += 1;
        let prompt = QueuedPrompt {
            id: format!("agy-q{}", self.next_queue),
            text: text.to_owned(),
            images: images.to_vec(),
        };
        match kind {
            QueueKind::Steering => self.queued_steering.push_back(prompt),
            QueueKind::FollowUp => self.queued_follow_up.push_back(prompt),
        }
        self.queue_record()
    }

    pub fn pop_next(&mut self) -> Option<(QueuedPrompt, Value)> {
        let prompt = self
            .queued_steering
            .pop_front()
            .or_else(|| self.queued_follow_up.pop_front())?;
        self.turn_active = true;
        let record = self.queue_record();
        Some((prompt, record))
    }

    pub fn clear_queue(&mut self) -> Value {
        self.queued_steering.clear();
        self.queued_follow_up.clear();
        self.queue_record()
    }

    #[must_use]
    pub fn queue_record(&self) -> Value {
        let items = |queue: &VecDeque<QueuedPrompt>| -> Vec<Value> {
            queue
                .iter()
                .map(|item| json!({ "id": item.id, "text": item.text }))
                .collect()
        };
        json!({
            "type": "queue_update",
            "steering": items(&self.queued_steering),
            "followUp": items(&self.queued_follow_up),
        })
    }

    pub fn take_permission(&mut self, dialog_id: &str) -> Option<PendingPermission> {
        self.permissions.remove(dialog_id)
    }

    pub fn drain_permissions(&mut self) -> Vec<PendingPermission> {
        self.permissions.drain().map(|(_, entry)| entry).collect()
    }

    /// Marks a prompt turn as started and emits the daemon's `agent_start` plus
    /// the echoed user message row.
    pub fn start_turn(&mut self, text: &str, images: &[Value]) -> Vec<Value> {
        self.turn_active = true;
        self.aborted = false;
        self.blocks.clear();
        self.tools.clear();
        let mut records = vec![json!({ "type": "agent_start" })];
        let mut content = Vec::new();
        if !text.is_empty() {
            content.push(json!({ "type": "text", "text": text }));
        }
        for image in images {
            content.push(image.clone());
        }
        if !content.is_empty() {
            records.push(json!({
                "type": "message_end",
                "message": { "role": "user", "content": content },
            }));
        }
        records
    }

    /// Completes the active turn from a `session/prompt` response result.
    pub fn finish_turn(&mut self, result: &Value) -> Translated {
        let mut out = Translated::default();
        self.flush_blocks(&mut out.records);
        out.abandoned = self.drain_permissions();
        self.turn_active = false;
        let stop_reason = result
            .get("stopReason")
            .and_then(Value::as_str)
            .unwrap_or("end_turn");
        let was_aborted = self.aborted || stop_reason == "cancelled";
        self.aborted = false;
        if was_aborted {
            out.records.push(json!({
                "type": "agent_failed",
                "error": "the turn was interrupted",
            }));
        } else {
            out.records.push(json!({ "type": "agent_settled" }));
        }
        out
    }

    /// Fails the active turn when `session/prompt` returns an RPC error or the
    /// transport closes unexpectedly.
    pub fn fail_turn(&mut self, message: &str) -> Translated {
        let mut out = Translated::default();
        self.flush_blocks(&mut out.records);
        out.abandoned = self.drain_permissions();
        self.turn_active = false;
        self.aborted = false;
        out.records.push(json!({
            "type": "agent_failed",
            "error": message,
        }));
        out
    }

    fn flush_blocks(&mut self, records: &mut Vec<Value>) {
        if self.blocks.is_empty() {
            return;
        }
        let content: Vec<Value> = self.blocks.drain(..).map(StepBlock::into_value).collect();
        records.push(json!({
            "type": "message_end",
            "message": { "role": "assistant", "content": content },
        }));
    }
}

/// Parses ACP `session/update` notifications into daemon records.
#[must_use]
pub fn notification(state: &mut Session, method: &str, params: &Value) -> Translated {
    let mut out = Translated::default();
    if method != "session/update" {
        return out;
    }
    let update = &params["update"];
    let kind = update
        .get("sessionUpdate")
        .and_then(Value::as_str)
        .unwrap_or("");
    match kind {
        "agent_message_chunk" => {
            let text = chunk_text(&update["content"]);
            if !text.is_empty() {
                if let Some(StepBlock::Text(buf)) = state.blocks.last_mut() {
                    buf.push_str(&text);
                } else {
                    state.blocks.push(StepBlock::Text(text.clone()));
                }
                out.records.push(json!({
                    "type": "message_update",
                    "assistantMessageEvent": { "type": "text_delta", "delta": text },
                }));
            }
        }
        "agent_thought_chunk" => {
            let text = chunk_text(&update["content"]);
            if !text.is_empty() {
                if let Some(StepBlock::Thinking(buf)) = state.blocks.last_mut() {
                    buf.push_str(&text);
                } else {
                    state.blocks.push(StepBlock::Thinking(text.clone()));
                }
                out.records.push(json!({
                    "type": "message_update",
                    "assistantMessageEvent": { "type": "thinking_delta", "delta": text },
                }));
            }
        }
        // User echoes are written by `start_turn` when a prompt is delivered;
        // dropping `user_message_chunk` also prevents history snapshots from
        // duplicating transcript rows.
        "user_message_chunk" => {}
        "plan" => {
            if let Some(entries) = update.get("entries").and_then(Value::as_array) {
                let todos: Vec<Value> = entries
                    .iter()
                    .filter_map(|entry| {
                        let content = entry.get("content").and_then(Value::as_str)?.trim();
                        if content.is_empty() {
                            return None;
                        }
                        let status = match entry.get("status").and_then(Value::as_str).unwrap_or("pending") {
                            "completed" => "completed",
                            "in_progress" | "inProgress" => "in_progress",
                            _ => "pending",
                        };
                        Some(json!({ "content": content, "status": status }))
                    })
                    .collect();
                out.records.push(json!({ "type": "todos_update", "todos": todos }));
            }
        }
        "tool_call" => {
            state.flush_blocks(&mut out.records);
            handle_tool_update(state, update, &mut out);
        }
        "tool_call_update" => {
            handle_tool_update(state, update, &mut out);
        }
        "available_commands_update" => {
            state.commands = parse_commands(update);
        }
        "current_mode_update" => {
            if !state.bypass
                && let Some(mode_id) = update
                    .get("currentModeId")
                    .and_then(Value::as_str)
                    .filter(|id| !id.trim().is_empty())
            {
                state.work_mode = mode_id.to_owned();
                out.records
                    .push(json!({ "type": "work_mode_update", "mode": mode_id }));
            }
        }
        "config_option_update" => {
            let prev_mode = state.work_mode.clone();
            let prev_effort = state.effort.clone();
            let prev_model = state.model.as_ref().map(|model| model.id.clone());
            state.adopt_catalog_and_selection(update);
            if state.work_mode != prev_mode {
                out.records
                    .push(json!({ "type": "work_mode_update", "mode": state.work_mode }));
            }
            if state.effort != prev_effort
                && let Some(level) = &state.effort
            {
                out.records
                    .push(json!({ "type": "thinking_level_changed", "level": level }));
            }
            if state.model.as_ref().map(|model| model.id.as_str()) != prev_model.as_deref() {
                out.records.push(state.state_record());
            }
        }
        "usage_update" => {
            let used = update.get("used").and_then(Value::as_u64);
            let size = update.get("size").and_then(Value::as_u64);
            if used.is_some() || size.is_some() {
                if used.is_some() {
                    state.meter.context_used = used;
                }
                if size.is_some() {
                    state.meter.context_size = size;
                }
                out.records.push(json!({
                    "type": "usage_update",
                    "contextUsed": state.meter.context_used,
                    "contextSize": state.meter.context_size,
                }));
            }
        }
        _ => {}
    }
    out
}

/// Parses an agent-initiated JSON-RPC request (`session/request_permission`, etc.).
#[must_use]
pub fn server_request(state: &mut Session, id: RequestId, method: &str, params: &Value) -> Translated {
    let mut out = Translated::default();
    if method != "session/request_permission" {
        out.refuse = Some((id, format!("unsupported ACP client method: {method}")));
        return out;
    }
    let options = parse_permission_options(params.get("options"));
    if options.is_empty() {
        out.answer = Some((id, cancelled_permission_answer()));
        return out;
    }
    state.next_permission += 1;
    let dialog_id = format!("agy-p{}", state.next_permission);
    let title = params
        .get("toolCall")
        .and_then(|tool| tool.get("title"))
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
        .unwrap_or("Antigravity requests permission");
    let message = permission_message(&params["toolCall"]);
    let labels: Vec<String> = options
        .iter()
        .map(display_permission_label)
        .collect();
    state.permissions.insert(
        dialog_id.clone(),
        PendingPermission {
            rpc_id: id,
            options,
        },
    );
    out.records.push(json!({
        "type": "extension_ui_request",
        "id": dialog_id,
        "method": "select",
        "title": title,
        "message": message,
        "options": labels,
    }));
    out
}

/// Turns a user's dialog answer back into an ACP `RequestPermissionResponse`.
#[must_use]
pub fn permission_answer(pending: &PendingPermission, label: Option<&str>, cancelled: bool) -> Value {
    if cancelled {
        return cancelled_permission_answer();
    }
    let Some(label) = label else {
        return cancelled_permission_answer();
    };
    let chosen = pending
        .options
        .iter()
        .find(|option| display_permission_label(option).eq_ignore_ascii_case(label))
        .or_else(|| {
            pending
                .options
                .iter()
                .find(|option| option.name.eq_ignore_ascii_case(label))
        })
        .or_else(|| {
            if label.eq_ignore_ascii_case(ALLOW_LABEL) {
                pending
                    .options
                    .iter()
                    .find(|option| option.kind == "allow_once")
            } else if label.eq_ignore_ascii_case(DENY_LABEL) {
                pending
                    .options
                    .iter()
                    .find(|option| option.kind == "reject_once")
            } else {
                None
            }
        });
    match chosen {
        Some(option) => json!({
            "outcome": {
                "outcome": "selected",
                "optionId": option.option_id,
            }
        }),
        None => cancelled_permission_answer(),
    }
}

#[must_use]
pub fn cancelled_permission_answer() -> Value {
    json!({
        "outcome": {
            "outcome": "cancelled",
        }
    })
}

/// Formats an ACP prompt content array from daemon text and image blocks.
#[must_use]
pub fn prompt_blocks(text: &str, images: &[Value]) -> Vec<Value> {
    let mut blocks = Vec::new();
    if !text.is_empty() {
        blocks.push(json!({ "type": "text", "text": text }));
    }
    for image in images {
        let data = image
            .get("data")
            .or_else(|| image.get("source").and_then(|src| src.get("data")))
            .and_then(Value::as_str);
        let mime = image
            .get("mimeType")
            .or_else(|| image.get("mediaType"))
            .or_else(|| image.get("source").and_then(|src| src.get("media_type")))
            .and_then(Value::as_str)
            .unwrap_or("image/png");
        if let Some(data) = data.filter(|raw| !raw.is_empty()) {
            blocks.push(json!({
                "type": "image",
                "data": data,
                "mimeType": mime,
            }));
        }
    }
    blocks
}

/// Derives the model catalog from an ACP session response or `config_option_update`.
///
/// When `configOptions` exposes separate `model` and `thought_level` selectors
/// (as `agy acp` 1.6+ does), each base model gets the exact effort suffixes
/// present in `models.availableModels` so models without variants (such as
/// orchestrators) report no fake thinking levels.
#[must_use]
pub fn parse_catalog(payload: &Value) -> Vec<ModelRow> {
    let available_ids: HashSet<&str> = payload
        .get("models")
        .and_then(|models| models.get("availableModels"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("modelId").and_then(Value::as_str))
                .collect()
        })
        .unwrap_or_default();

    let options = payload.get("configOptions").and_then(Value::as_array);
    let model_opt = options.and_then(|list| {
        list.iter()
            .find(|opt| opt.get("id").and_then(Value::as_str) == Some("model"))
    });
    let effort_opt = options.and_then(|list| {
        list.iter()
            .find(|opt| opt.get("id").and_then(Value::as_str) == Some("thought_level"))
    });
    let effort_order: Vec<String> = effort_opt
        .and_then(|opt| opt.get("options"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("value").and_then(Value::as_str).map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();

    if let Some(base_models) = model_opt
        .and_then(|opt| opt.get("options"))
        .and_then(Value::as_array)
        && !base_models.is_empty()
    {
        return base_models
            .iter()
            .filter_map(|item| {
                let id = item.get("value").and_then(Value::as_str)?.trim();
                if id.is_empty() {
                    return None;
                }
                let name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|name| !name.trim().is_empty())
                    .unwrap_or(id)
                    .to_owned();
                let efforts = if available_ids.is_empty() {
                    effort_order.clone()
                } else {
                    effort_order
                        .iter()
                        .filter(|level| available_ids.contains(format!("{id}-{level}").as_str()))
                        .cloned()
                        .collect()
                };
                Some(ModelRow {
                    provider: PROVIDER.to_owned(),
                    id: id.to_owned(),
                    name,
                    efforts,
                })
            })
            .collect();
    }

    payload
        .get("models")
        .and_then(|models| models.get("availableModels"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = item.get("modelId").and_then(Value::as_str)?.trim();
                    if id.is_empty() {
                        return None;
                    }
                    let name = item
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|name| !name.trim().is_empty())
                        .unwrap_or(id)
                        .to_owned();
                    Some(ModelRow {
                        provider: PROVIDER.to_owned(),
                        id: id.to_owned(),
                        name,
                        efforts: Vec::new(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Appends a sign-in hint when an ACP error indicates missing authentication.
#[must_use]
pub fn format_rpc_error(message: &str) -> String {
    let lower = message.to_ascii_lowercase();
    if lower.contains("not authenticated")
        || lower.contains("unauthenticated")
        || lower.contains("login")
        || lower.contains("sign in")
        || lower.contains("auth")
    {
        format!("{message} (run `agy login` or `agy acp --login` in a terminal to sign in)")
    } else {
        message.to_owned()
    }
}

/// Explains an `Unknown model ID` rejection when `agy` opened the session
/// without any model catalog — typically because `agy` could not reach
/// Antigravity's backend (network/proxy failure) during startup.
#[must_use]
pub fn format_set_model_error(message: &str, catalog_empty: bool) -> String {
    if catalog_empty && message.to_ascii_lowercase().contains("unknown model") {
        format!(
            "{message} (Antigravity returned an empty model list when this session started — check network/proxy access to Google APIs or agy logs)"
        )
    } else {
        message.to_owned()
    }
}

fn handle_tool_update(state: &mut Session, update: &Value, out: &mut Translated) {
    let Some(id) = update
        .get("toolCallId")
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty())
    else {
        return;
    };
    let tool = state.tools.entry(id.to_owned()).or_default();
    if let Some(raw_name) = update
        .get("name")
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
    {
        tool.raw_name = raw_name.to_owned();
    }
    if let Some(title) = update
        .get("title")
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
    {
        tool.title = title.to_owned();
    }
    if let Some(kind) = update
        .get("kind")
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
    {
        tool.kind = kind.to_owned();
    }
    let input = update
        .get("rawInput")
        .filter(|value| !value.is_null() && !value.as_object().is_some_and(serde_json::Map::is_empty))
        .or_else(|| {
            update
                .get("args")
                .filter(|value| !value.is_null() && !value.as_object().is_some_and(serde_json::Map::is_empty))
        });
    if let Some(raw_input) = input {
        tool.args = raw_input.clone();
    }
    if tool.location.is_none() {
        tool.location = first_location(update);
    }
    if !tool.started {
        tool.started = true;
        let name = canonical_tool_name(&tool.raw_name, &tool.title, &tool.kind, &tool.args);
        let args = normalize_tool_args(&name, &tool.title, &tool.args, tool.location.as_ref());
        tool.name = name.clone();
        out.records.push(json!({
            "type": "tool_execution_start",
            "toolCallId": id,
            "toolName": name,
            "args": args,
        }));
    }
    let inline_images = tool_output_images(update);
    let had_inline_images = !inline_images.is_empty();
    for image in inline_images {
        if !tool.images.contains(&image) {
            tool.images.push(image);
        }
    }
    if let Some(output) = tool_output_text(update, had_inline_images)
        && !output.is_empty()
    {
        push_bounded(&mut tool.output, &output, TOOL_OUTPUT_CHARS);
    }
    let status = update.get("status").and_then(Value::as_str).unwrap_or("");
    if matches!(status, "completed" | "failed") && !tool.finished {
        tool.finished = true;
        let mut result = json!({
            "content": [{ "type": "text", "text": tool.output }],
        });
        if !tool.images.is_empty() {
            result["details"] = json!({ "images": tool.images });
        }
        out.records.push(json!({
            "type": "tool_execution_end",
            "toolCallId": id,
            "isError": status == "failed",
            "result": result,
        }));
        if status == "completed"
            && tool.images.is_empty()
            && let Some(path) = local_image_read_path(tool)
        {
            out.image_reads.push(LocalImageRead {
                tool_call_id: id.to_owned(),
                path,
            });
        }
    }
}

/// Puts images read for a tool result into `result.details.images`, matching the
/// shape other agents report so the store extracts them beside the thread and
/// the transcript draws them below the process chain.
pub fn attach_result_images(record: &mut Value, images: Vec<Value>) {
    if images.is_empty() {
        return;
    }
    let Some(result) = record.get_mut("result").and_then(Value::as_object_mut) else {
        return;
    };
    let details = result
        .entry("details")
        .or_insert_with(|| Value::Object(serde_json::Map::new()));
    if !details.is_object() {
        *details = Value::Object(serde_json::Map::new());
    }
    details["images"] = Value::Array(images);
}

fn first_location(update: &Value) -> Option<(String, Option<u64>)> {
    let loc = update.get("locations")?.as_array()?.first()?;
    let path = loc
        .get("path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|path| !path.is_empty())?;
    let line = loc.get("line").and_then(Value::as_u64).filter(|n| *n >= 1);
    Some((path.to_owned(), line))
}

fn mcp_tool_name(title: &str, raw_input: &Value) -> Option<String> {
    let server = raw_input
        .get("ServerName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let tool = raw_input
        .get("ToolName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let (Some(server), Some(tool)) = (server, tool) {
        return Some(format!("{server}:{tool}"));
    }
    if title.len() > 9
        && title
            .get(..9)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("MCP Tool "))
    {
        return Some(title.to_owned());
    }
    None
}

fn is_raw_tool_label(title: &str) -> bool {
    matches!(
        title.to_ascii_lowercase().as_str(),
        "read"
            | "read_file"
            | "read_image"
            | "view_file"
            | "view_file_outline"
            | "view_code_item"
            | "webfetch"
            | "web_fetch"
            | "read_url_content"
            | "fetch"
            | "grep"
            | "grep_search"
            | "find"
            | "find_by_name"
            | "glob"
            | "ls"
            | "list_dir"
            | "websearch"
            | "search_web"
            | "search"
            | "write"
            | "write_file"
            | "write_to_file"
            | "create_file"
            | "edit"
            | "edit_file"
            | "replace_file_content"
            | "multi_replace_file_content"
            | "multiedit"
            | "notebookedit"
            | "delete"
            | "delete_file"
            | "move"
            | "move_file"
            | "bash"
            | "run_command"
            | "command_status"
            | "send_command_input"
            | "execute"
            | "tool"
    )
}

fn map_known_tool_name(label: &str) -> Option<&'static str> {
    match label.to_ascii_lowercase().as_str() {
        "read_image" => Some("read_image"),
        "read" | "read_file" | "view_file" | "view_file_outline" | "view_code_item" => Some("read"),
        "webfetch" | "web_fetch" | "read_url_content" | "fetch" => Some("webfetch"),
        "websearch" | "search_web" => Some("websearch"),
        "grep" | "grep_search" => Some("grep"),
        "find" | "find_by_name" | "glob" => Some("find"),
        "ls" | "list_dir" => Some("ls"),
        "write" | "write_file" | "write_to_file" | "create_file" => Some("write"),
        "edit"
        | "edit_file"
        | "replace_file_content"
        | "multi_replace_file_content"
        | "multiedit"
        | "notebookedit"
        | "delete_file"
        | "move_file" => Some("edit"),
        "bash" | "run_command" | "command_status" | "send_command_input" => Some("bash"),
        _ => None,
    }
}

fn canonical_tool_name(raw_name: &str, title: &str, kind: &str, raw_input: &Value) -> String {
    let trimmed_title = title.trim();
    if let Some(mcp) = mcp_tool_name(trimmed_title, raw_input) {
        return mcp;
    }
    if let Some(mapped) = map_known_tool_name(raw_name.trim()) {
        return mapped.to_owned();
    }
    if let Some(mapped) = map_known_tool_name(trimmed_title) {
        return mapped.to_owned();
    }
    match kind.trim().to_ascii_lowercase().as_str() {
        "read" => "read".to_owned(),
        "fetch" => "webfetch".to_owned(),
        "search" => "grep".to_owned(),
        "write" => "write".to_owned(),
        "edit" | "delete" | "move" => "edit".to_owned(),
        "execute" => "bash".to_owned(),
        _ if !raw_name.trim().is_empty() => raw_name.trim().to_owned(),
        _ if !trimmed_title.is_empty() => trimmed_title.to_owned(),
        _ if !kind.trim().is_empty() => kind.trim().to_owned(),
        _ => "tool".to_owned(),
    }
}

fn first_string_field<'a>(map: &'a serde_json::Map<String, Value>, keys: &[&str]) -> Option<&'a str> {
    for key in keys {
        if let Some(value) = map.get(*key).and_then(Value::as_str)
            && !value.trim().is_empty()
        {
            return Some(value);
        }
    }
    None
}

fn normalize_tool_args(
    name: &str,
    title: &str,
    raw_input: &Value,
    location: Option<&(String, Option<u64>)>,
) -> Value {
    let mut map = raw_input.as_object().cloned().unwrap_or_default();

    if !map.contains_key("command")
        && let Some(cmd) = first_string_field(&map, &["CommandLine", "cmd"]).map(str::to_owned)
    {
        map.insert("command".to_owned(), Value::String(cmd));
    }

    if !map.contains_key("path")
        && !map.contains_key("file_path")
        && !map.contains_key("notebook_path")
        && !map.contains_key("url")
    {
        let path = first_string_field(
            &map,
            &[
                "Path",
                "TargetFile",
                "AbsolutePath",
                "FilePath",
                "SearchPath",
                "DirectoryPath",
                "Url",
            ],
        )
        .map(str::to_owned)
        .or_else(|| location.map(|(path, _)| path.clone()));
        if let Some(path) = path {
            map.insert("path".to_owned(), Value::String(path));
        }
    }

    if !map.contains_key("offset") {
        let offset = map
            .get("StartLine")
            .and_then(Value::as_u64)
            .filter(|n| *n >= 1)
            .or_else(|| location.and_then(|(_, line)| *line));
        if let Some(offset) = offset {
            map.insert("offset".to_owned(), json!(offset));
        }
    }

    if !map.contains_key("pattern")
        && !map.contains_key("query")
        && let Some(pattern) =
            first_string_field(&map, &["Query", "SearchTerm", "Pattern"]).map(str::to_owned)
    {
        map.insert("pattern".to_owned(), Value::String(pattern));
    }

    if !map.contains_key("content")
        && let Some(content) =
            first_string_field(&map, &["CodeContent", "Content"]).map(str::to_owned)
    {
        map.insert("content".to_owned(), Value::String(content));
    }

    if !map.contains_key("oldText")
        && !map.contains_key("old_string")
        && let Some(old) =
            first_string_field(&map, &["Target", "TargetContent"]).map(str::to_owned)
    {
        map.insert("oldText".to_owned(), Value::String(old));
    }
    if !map.contains_key("newText")
        && !map.contains_key("new_string")
        && let Some(new) =
            first_string_field(&map, &["Replacement", "ReplacementContent"]).map(str::to_owned)
    {
        map.insert("newText".to_owned(), Value::String(new));
    }
    if !map.contains_key("edits")
        && let Some(edits) = map.get("Edits").and_then(Value::as_array)
    {
        let normalized: Vec<Value> = edits
            .iter()
            .filter_map(|item| {
                let obj = item.as_object()?;
                let old = first_string_field(obj, &["Target", "TargetContent", "oldText"])
                    .unwrap_or("");
                let new = first_string_field(obj, &["Replacement", "ReplacementContent", "newText"])
                    .unwrap_or("");
                Some(json!({ "oldText": old, "newText": new }))
            })
            .collect();
        if !normalized.is_empty() {
            map.insert("edits".to_owned(), Value::Array(normalized));
        }
    }

    let trimmed_title = title.trim();
    if name == "bash"
        && !map.contains_key("description")
        && !trimmed_title.is_empty()
        && !is_raw_tool_label(trimmed_title)
    {
        map.insert(
            "description".to_owned(),
            Value::String(trimmed_title.to_owned()),
        );
    }

    Value::Object(map)
}

fn chunk_text(content: &Value) -> String {
    if content.is_object() {
        return content
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
    }
    if let Some(parts) = content.as_array() {
        return parts
            .iter()
            .filter_map(|part| part.get("text").and_then(Value::as_str))
            .collect::<Vec<&str>>()
            .join("");
    }
    String::new()
}

fn image_block(block: &Value) -> Option<Value> {
    let kind = block.get("type").and_then(Value::as_str)?;
    match kind {
        "image" => {
            let data = block
                .get("data")
                .or_else(|| {
                    let source = block.get("source")?;
                    if source.get("type").and_then(Value::as_str) == Some("base64") {
                        source.get("data")
                    } else {
                        None
                    }
                })
                .and_then(Value::as_str)
                .filter(|raw| !raw.is_empty())?;
            let mime = block
                .get("mimeType")
                .or_else(|| block.get("mediaType"))
                .or_else(|| block.get("media_type"))
                .or_else(|| block.get("source").and_then(|src| src.get("media_type")))
                .and_then(Value::as_str)
                .filter(|mime| mime.starts_with("image/"))?;
            Some(json!({ "data": data, "mimeType": mime }))
        }
        "resource" => {
            let resource = block.get("resource")?;
            let data = resource
                .get("blob")
                .and_then(Value::as_str)
                .filter(|raw| !raw.is_empty())?;
            let mime = resource
                .get("mimeType")
                .or_else(|| resource.get("mediaType"))
                .and_then(Value::as_str)
                .filter(|mime| mime.starts_with("image/"))?;
            Some(json!({ "data": data, "mimeType": mime }))
        }
        _ => None,
    }
}

fn tool_output_images(update: &Value) -> Vec<Value> {
    let Some(items) = update.get("content").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut images = Vec::new();
    for item in items {
        let block = if item.get("type").and_then(Value::as_str) == Some("content") {
            item.get("content").unwrap_or(item)
        } else {
            item
        };
        if let Some(image) = image_block(block) {
            images.push(image);
        }
    }
    images
}

fn tool_file_path(tool: &ToolState) -> Option<String> {
    if let Some(map) = tool.args.as_object()
        && let Some(path) = first_string_field(
            map,
            &[
                "path",
                "file_path",
                "Path",
                "AbsolutePath",
                "FilePath",
                "TargetFile",
            ],
        )
    {
        return Some(path.to_owned());
    }
    tool.location.as_ref().map(|(path, _)| path.clone())
}

fn has_image_extension(path: &str) -> bool {
    let Some(ext) = std::path::Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
    else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp"
    )
}

fn output_describes_image(output: &str) -> bool {
    output.lines().any(|line| {
        let trimmed = line.trim_start();
        trimmed.len() > "showing binary file of type image/".len()
            && trimmed
                .get(.."showing binary file of type image/".len())
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case("showing binary file of type image/"))
    })
}

fn local_image_read_path(tool: &ToolState) -> Option<String> {
    let is_read = matches!(tool.name.as_str(), "read" | "read_image")
        || tool.kind.eq_ignore_ascii_case("read");
    if !is_read {
        return None;
    }
    let path = tool_file_path(tool)?;
    if tool.name == "read_image" || output_describes_image(&tool.output) || has_image_extension(&path) {
        Some(path)
    } else {
        None
    }
}

fn tool_output_text(update: &Value, has_inline_images: bool) -> Option<String> {
    if let Some(items) = update.get("content").and_then(Value::as_array) {
        let mut chunks = Vec::new();
        for item in items {
            if let Some(text) = item
                .get("content")
                .and_then(|inner| inner.get("text"))
                .and_then(Value::as_str)
            {
                chunks.push(text.to_owned());
            } else if let Some(text) = item.get("text").and_then(Value::as_str) {
                chunks.push(text.to_owned());
            } else if item.get("type").and_then(Value::as_str) == Some("diff")
                && let Some(path) = item.get("path").and_then(Value::as_str)
            {
                chunks.push(format!("modified {path}"));
            }
        }
        if !chunks.is_empty() {
            return Some(chunks.join("\n"));
        }
    }
    if let Some(raw) = update.get("rawOutput")
        && !raw.is_null()
    {
        if let Some(text) = raw.as_str() {
            return Some(text.to_owned());
        }
        if !has_inline_images {
            return serde_json::to_string(raw).ok();
        }
    }
    None
}

fn with_bypass_mode(mut modes: Vec<WorkModeOption>) -> Vec<WorkModeOption> {
    if !modes.iter().any(|mode| mode.id == AGY_BYPASS) {
        modes.push(WorkModeOption::agy_bypass());
    }
    modes
}

fn parse_modes(modes: &Value) -> Vec<WorkModeOption> {
    modes
        .get("availableModes")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = item.get("id").and_then(Value::as_str)?.trim();
                    if id.is_empty() {
                        return None;
                    }
                    let name = item
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|name| !name.trim().is_empty())
                        .unwrap_or(id)
                        .to_owned();
                    let description = item
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    Some(WorkModeOption {
                        id: id.to_owned(),
                        name,
                        description,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_option_list(options: Option<&Value>) -> Vec<WorkModeOption> {
    options
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = item.get("value").and_then(Value::as_str)?.trim();
                    if id.is_empty() {
                        return None;
                    }
                    let name = item
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|name| !name.trim().is_empty())
                        .unwrap_or(id)
                        .to_owned();
                    let description = item
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    Some(WorkModeOption {
                        id: id.to_owned(),
                        name,
                        description,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_commands(update: &Value) -> Vec<SlashCommand> {
    update
        .get("availableCommands")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let name = item.get("name").and_then(Value::as_str)?.trim();
                    if name.is_empty() {
                        return None;
                    }
                    let description = item
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned();
                    Some(SlashCommand {
                        name: name.to_owned(),
                        description,
                        source: None,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_permission_options(options: Option<&Value>) -> Vec<PermissionOption> {
    options
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let option_id = item.get("optionId").and_then(Value::as_str)?.trim();
                    if option_id.is_empty() {
                        return None;
                    }
                    let name = item
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|name| !name.trim().is_empty())
                        .unwrap_or(option_id)
                        .to_owned();
                    let kind = item
                        .get("kind")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned();
                    Some(PermissionOption {
                        option_id: option_id.to_owned(),
                        name,
                        kind,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn display_permission_label(option: &PermissionOption) -> String {
    match option.kind.as_str() {
        "allow_once" => ALLOW_LABEL.to_owned(),
        "reject_once" => DENY_LABEL.to_owned(),
        _ => option.name.clone(),
    }
}

fn permission_message(tool_call: &Value) -> String {
    if let Some(raw_input) = tool_call.get("rawInput")
        && !raw_input.is_null()
    {
        if let Some(command) = raw_input.get("command").and_then(Value::as_str) {
            return command.to_owned();
        }
        if let Some(path) = raw_input.get("path").and_then(Value::as_str) {
            return path.to_owned();
        }
        if let Ok(text) = serde_json::to_string_pretty(raw_input) {
            return text;
        }
    }
    tool_call
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}

fn push_bounded(buf: &mut String, extra: &str, max_bytes: usize) {
    let remaining = max_bytes.saturating_sub(buf.len());
    if remaining == 0 || extra.is_empty() {
        return;
    }
    if extra.len() <= remaining {
        buf.push_str(extra);
    } else {
        let end = extra.floor_char_boundary(remaining);
        buf.push_str(&extra[..end]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_session_response() -> Value {
        json!({
            "sessionId": "e00217c1-feaa-4898-a87e-2795ff8e5ba4",
            "models": {
                "availableModels": [
                    { "modelId": "gemini-4-neon-high", "name": "Gemini Neon (High)" },
                    { "modelId": "gemini-4-neon-xhigh", "name": "Gemini Neon (XHigh)" },
                    { "modelId": "gemini-4-neon-low", "name": "Gemini Neon (Low)" },
                    { "modelId": "gemini-4-carbon-high", "name": "Gemini Carbon (High)" },
                    { "modelId": "gemini-4-carbon-low", "name": "Gemini Carbon (Low)" },
                    { "modelId": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)" }
                ],
                "currentModelId": "gemini-4-neon-high"
            },
            "modes": {
                "currentModeId": "default",
                "availableModes": [
                    { "id": "default", "name": "Default", "description": "Ask before edits and commands." },
                    { "id": "accept-edits", "name": "Accept edits", "description": "Approve edits." },
                    { "id": "auto", "name": "Auto", "description": "Approve safe commands." },
                    { "id": "plan", "name": "Plan", "description": "Plan first." }
                ]
            },
            "configOptions": [
                {
                    "id": "model",
                    "name": "Model",
                    "category": "model",
                    "type": "select",
                    "currentValue": "gemini-4-neon",
                    "options": [
                        { "value": "gemini-4-neon", "name": "Gemini Neon" },
                        { "value": "gemini-4-carbon", "name": "Gemini Carbon" },
                        { "value": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)" }
                    ]
                },
                {
                    "id": "thought_level",
                    "name": "Thinking Level",
                    "category": "thought_level",
                    "type": "select",
                    "currentValue": "high",
                    "options": [
                        { "value": "low", "name": "Low" },
                        { "value": "medium", "name": "Medium" },
                        { "value": "high", "name": "High" },
                        { "value": "xhigh", "name": "Extra" }
                    ]
                }
            ]
        })
    }

    #[test]
    fn adopts_session_models_efforts_and_modes() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        session.adopt_session(&sample_session_response());

        assert_eq!(session.session_id, "e00217c1-feaa-4898-a87e-2795ff8e5ba4");
        assert_eq!(session.work_mode, "default");
        assert_eq!(session.work_modes.len(), 5);
        assert!(session.work_modes.iter().any(|mode| mode.id == AGY_BYPASS && mode.name == "Bypass"));
        assert_eq!(session.model.as_ref().unwrap().id, "gemini-4-neon");
        assert_eq!(session.effort.as_deref(), Some("high"));

        let neon = session.catalog_row("gemini-4-neon").unwrap();
        assert_eq!(neon.efforts, vec!["low", "high", "xhigh"]);
        let orchestrator = session.catalog_row("gemini-pro-orchestrator-neon").unwrap();
        assert!(orchestrator.efforts.is_empty());
    }

    #[test]
    fn bypass_mode_survives_acp_mode_and_config_updates() {
        let mut session = Session::new(AGY_BYPASS.to_owned());
        assert!(session.bypass);
        session.adopt_session(&sample_session_response());
        assert_eq!(session.work_mode, AGY_BYPASS);
        assert!(session.work_modes.iter().any(|mode| mode.id == AGY_BYPASS));

        let current_update = notification(
            &mut session,
            "session/update",
            &json!({
                "sessionId": "e00217c1-feaa-4898-a87e-2795ff8e5ba4",
                "update": {
                    "sessionUpdate": "current_mode_update",
                    "currentModeId": "default"
                }
            }),
        );
        assert_eq!(session.work_mode, AGY_BYPASS);
        assert!(current_update.records.is_empty());

        let config_update = notification(
            &mut session,
            "session/update",
            &json!({
                "sessionId": "e00217c1-feaa-4898-a87e-2795ff8e5ba4",
                "update": {
                    "sessionUpdate": "config_option_update",
                    "configOptions": [
                        {
                            "id": "mode",
                            "name": "Mode",
                            "category": "mode",
                            "type": "select",
                            "currentValue": "default",
                            "options": [
                                { "value": "default", "name": "Default" },
                                { "value": "auto", "name": "Auto" }
                            ]
                        }
                    ]
                }
            }),
        );
        assert_eq!(session.work_mode, AGY_BYPASS);
        assert!(session.work_modes.iter().any(|mode| mode.id == AGY_BYPASS));
        assert!(
            !config_update
                .records
                .iter()
                .any(|record| record["type"] == json!("work_mode_update"))
        );
    }

    #[test]
    fn translates_streaming_thoughts_text_and_tools() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let start = session.start_turn("List files", &[]);
        assert_eq!(start[0]["type"], "agent_start");
        assert_eq!(start[1]["message"]["role"], "user");

        let thought = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "agent_thought_chunk",
                    "content": { "type": "text", "text": "Checking workspace" }
                }
            }),
        );
        assert_eq!(
            thought.records[0]["assistantMessageEvent"]["type"],
            "thinking_delta"
        );

        let tool_start = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-1",
                    "title": "run_command",
                    "kind": "execute",
                    "status": "in_progress",
                    "rawInput": { "command": "ls" }
                }
            }),
        );
        assert_eq!(tool_start.records[0]["type"], "message_end");
        assert_eq!(tool_start.records[1]["type"], "tool_execution_start");
        assert_eq!(tool_start.records[1]["toolName"], "bash");

        let tool_end = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "tc-1",
                    "status": "completed",
                    "content": [{ "type": "content", "content": { "type": "text", "text": "README.md" } }]
                }
            }),
        );
        assert_eq!(tool_end.records[0]["type"], "tool_execution_end");
        assert_eq!(tool_end.records[0]["isError"], false);
        assert_eq!(
            tool_end.records[0]["result"]["content"][0]["text"],
            "README.md"
        );

        let text = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "type": "text", "text": "Done." }
                }
            }),
        );
        assert_eq!(text.records[0]["assistantMessageEvent"]["type"], "text_delta");

        let settled = session.finish_turn(&json!({ "stopReason": "end_turn" }));
        assert_eq!(settled.records[0]["type"], "message_end");
        assert_eq!(settled.records[1], json!({ "type": "agent_settled" }));
    }

    #[test]
    fn maps_permission_request_and_answer_roundtrip() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let req = server_request(
            &mut session,
            RequestId::Number(7),
            "session/request_permission",
            &json!({
                "toolCall": { "title": "Run ls", "rawInput": { "command": "ls -la" } },
                "options": [
                    { "optionId": "allow-1", "name": "Allow once", "kind": "allow_once" },
                    { "optionId": "allow-all", "name": "Always allow", "kind": "allow_always" },
                    { "optionId": "deny-1", "name": "Deny", "kind": "reject_once" }
                ]
            }),
        );
        assert_eq!(req.records[0]["type"], "extension_ui_request");
        let dialog_id = req.records[0]["id"].as_str().unwrap().to_owned();
        let pending = session.take_permission(&dialog_id).unwrap();
        assert_eq!(
            permission_answer(&pending, Some(ALLOW_LABEL), false),
            json!({ "outcome": { "outcome": "selected", "optionId": "allow-1" } })
        );
        assert_eq!(
            permission_answer(&pending, Some("Always allow"), false),
            json!({ "outcome": { "outcome": "selected", "optionId": "allow-all" } })
        );
        assert_eq!(
            permission_answer(&pending, Some(DENY_LABEL), false),
            json!({ "outcome": { "outcome": "selected", "optionId": "deny-1" } })
        );
        assert_eq!(
            permission_answer(&pending, None, true),
            json!({ "outcome": { "outcome": "cancelled" } })
        );
    }

    #[test]
    fn drops_user_message_chunks_to_avoid_replay_duplicates() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let out = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "user_message_chunk",
                    "content": { "type": "text", "text": "replayed" }
                }
            }),
        );
        assert!(out.records.is_empty());
    }

    #[test]
    fn translates_usage_updates() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let out = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "usage_update",
                    "used": 1024,
                    "size": 1048576
                }
            }),
        );
        assert_eq!(
            out.records[0],
            json!({
                "type": "usage_update",
                "contextUsed": 1024,
                "contextSize": 1048576,
            })
        );
    }

    #[test]
    fn adds_login_hint_on_auth_errors() {
        let formatted = format_rpc_error("User is not authenticated");
        assert!(formatted.contains("agy login"));
        assert!(formatted.contains("agy acp --login"));
    }

    #[test]
    fn explains_unknown_model_when_session_started_with_empty_catalog() {
        let explained = format_set_model_error("Unknown model ID: gemini-4-neon", true);
        assert!(explained.contains("Unknown model ID: gemini-4-neon"));
        assert!(explained.contains("empty model list"));

        assert_eq!(
            format_set_model_error("Unknown model ID: gemini-4-neon", false),
            "Unknown model ID: gemini-4-neon"
        );
        assert_eq!(
            format_set_model_error("Antigravity ACP server is closed", true),
            "Antigravity ACP server is closed"
        );
    }

    #[test]
    fn translates_a_plan_update_into_the_threads_todo_list() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let out = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "plan",
                    "entries": [
                        { "content": "Read the parser", "priority": "high", "status": "completed" },
                        { "content": "Patch the fold", "priority": "medium", "status": "in_progress" },
                        { "content": "Run the tests", "priority": "low", "status": "pending" }
                    ]
                }
            }),
        );
        assert_eq!(out.records.len(), 1);
        assert_eq!(out.records[0]["type"], json!("todos_update"));
        assert_eq!(
            out.records[0]["todos"],
            json!([
                { "content": "Read the parser", "status": "completed" },
                { "content": "Patch the fold", "status": "in_progress" },
                { "content": "Run the tests", "status": "pending" },
            ])
        );
    }

    #[test]
    fn normalizes_agy_tool_calls_from_title_kind_and_locations() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());

        let read_call = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-read",
                    "title": "Inspect parser",
                    "kind": "read",
                    "locations": [{ "path": "/repo/src/main.rs", "line": 42 }],
                    "rawInput": { "StartLine": 42 }
                }
            }),
        );
        assert_eq!(read_call.records[0]["toolName"], "read");
        assert_eq!(read_call.records[0]["args"]["path"], "/repo/src/main.rs");
        assert_eq!(read_call.records[0]["args"]["offset"], 42);

        let edit_call = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-edit",
                    "title": "edit_file",
                    "kind": "edit",
                    "rawInput": {
                        "Path": "/repo/src/lib.rs",
                        "Target": "old",
                        "Replacement": "new"
                    }
                }
            }),
        );
        assert_eq!(edit_call.records[0]["toolName"], "edit");
        assert_eq!(edit_call.records[0]["args"]["path"], "/repo/src/lib.rs");
        assert_eq!(edit_call.records[0]["args"]["oldText"], "old");
        assert_eq!(edit_call.records[0]["args"]["newText"], "new");

        let write_call = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-write",
                    "title": "write_file",
                    "kind": "edit",
                    "rawInput": {
                        "Path": "/repo/src/new.rs",
                        "Content": "fn main() {}\n"
                    }
                }
            }),
        );
        assert_eq!(write_call.records[0]["args"]["path"], "/repo/src/new.rs");
        assert_eq!(write_call.records[0]["args"]["content"], "fn main() {}\n");

        let bash_call = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-bash",
                    "title": "Run cargo test",
                    "kind": "execute",
                    "rawInput": { "CommandLine": "cargo test" }
                }
            }),
        );
        assert_eq!(bash_call.records[0]["toolName"], "bash");
        assert_eq!(bash_call.records[0]["args"]["command"], "cargo test");
        assert_eq!(bash_call.records[0]["args"]["description"], "Run cargo test");

        let search_call = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-search",
                    "title": "search_web",
                    "kind": "search",
                    "rawInput": { "Query": "acp protocol" }
                }
            }),
        );
        assert_eq!(search_call.records[0]["toolName"], "websearch");
        assert_eq!(search_call.records[0]["args"]["pattern"], "acp protocol");

        let mcp_call = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-mcp",
                    "title": "MCP Tool lookup_color",
                    "kind": "execute",
                    "rawInput": {
                        "ServerName": "colors",
                        "ToolName": "lookup_color",
                        "Arguments": { "name": "navy" }
                    }
                }
            }),
        );
        assert_eq!(mcp_call.records[0]["toolName"], "colors:lookup_color");
    }

    #[test]
    fn push_bounded_keeps_head_on_utf8_boundaries() {
        let mut buf = String::new();
        push_bounded(&mut buf, "a你好b", 5); // "a" (1) + "你" (3) = 4 <= 5; "好" would exceed 5
        assert_eq!(buf, "a你");
        push_bounded(&mut buf, "more", 5); // remaining = 1 byte
        assert_eq!(buf, "a你m");
        push_bounded(&mut buf, "ignored", 5);
        assert_eq!(buf, "a你m");
    }

    #[test]
    fn extracts_inline_acp_tool_images_into_details() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let _ = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-img-inline",
                    "name": "read_image",
                    "kind": "read",
                    "status": "in_progress",
                    "rawInput": { "Path": "/repo/shot.png" }
                }
            }),
        );
        let _ = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "tc-img-inline",
                    "status": "in_progress",
                    "content": [
                        { "type": "content", "content": { "type": "image", "data": "AAEC", "mimeType": "image/png" } }
                    ]
                }
            }),
        );
        let end = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "tc-img-inline",
                    "status": "completed",
                    "content": [
                        { "type": "content", "content": { "type": "text", "text": "Read screenshot" } },
                        { "type": "content", "content": { "type": "image", "data": "AAEC", "mimeType": "image/png" } },
                        { "type": "content", "content": { "type": "resource", "resource": { "uri": "file:///repo/second.webp", "mimeType": "image/webp", "blob": "AQID" } } }
                    ]
                }
            }),
        );
        assert!(end.image_reads.is_empty(), "inline images do not trigger disk hydration");
        assert_eq!(end.records[0]["type"], "tool_execution_end");
        assert_eq!(
            end.records[0]["result"]["details"]["images"],
            json!([
                { "data": "AAEC", "mimeType": "image/png" },
                { "data": "AQID", "mimeType": "image/webp" },
            ])
        );
        assert_eq!(
            end.records[0]["result"]["content"][0]["text"],
            json!("Read screenshot")
        );
    }

    #[test]
    fn schedules_local_image_read_for_agy_read_file_binary_image_summary() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let start = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-read-png",
                    "name": "read_file",
                    "kind": "read",
                    "title": "File assets/icon.png",
                    "status": "in_progress",
                    "locations": [{ "path": "/repo/assets/icon.png" }],
                    "rawInput": { "Path": "/repo/assets/icon.png" }
                }
            }),
        );
        assert_eq!(start.records[0]["toolName"], "read");
        assert!(start.image_reads.is_empty());

        let end = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "tc-read-png",
                    "name": "read_file",
                    "kind": "read",
                    "title": "File assets/icon.png",
                    "status": "completed",
                    "locations": [{ "path": "/repo/assets/icon.png" }],
                    "rawInput": { "Path": "/repo/assets/icon.png" },
                    "rawOutput": "Showing binary file of type image/png (MediaResolution=high)",
                    "content": [{ "type": "content", "content": { "type": "text", "text": "Showing binary file of type image/png (MediaResolution=high)" } }]
                }
            }),
        );
        assert_eq!(
            end.image_reads,
            vec![LocalImageRead {
                tool_call_id: "tc-read-png".to_owned(),
                path: "/repo/assets/icon.png".to_owned(),
            }]
        );

        let mut record = end.records[0].clone();
        attach_result_images(&mut record, vec![json!({ "data": "AAEC", "mimeType": "image/png" })]);
        assert_eq!(
            record["result"]["details"]["images"],
            json!([{ "data": "AAEC", "mimeType": "image/png" }])
        );
        assert_eq!(
            record["result"]["content"][0]["text"],
            json!("Showing binary file of type image/png (MediaResolution=high)")
        );
    }

    #[test]
    fn schedules_extensionless_image_read_and_skips_code_and_failed_reads() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());

        let extless = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-extless",
                    "name": "read_file",
                    "kind": "read",
                    "status": "completed",
                    "rawInput": { "Path": "/tmp/captured-frame" },
                    "content": [{ "type": "content", "content": { "type": "text", "text": "Showing binary file of type image/webp (MediaResolution=medium)" } }]
                }
            }),
        );
        assert_eq!(
            extless.image_reads,
            vec![LocalImageRead {
                tool_call_id: "tc-extless".to_owned(),
                path: "/tmp/captured-frame".to_owned(),
            }]
        );

        let source_code = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-code",
                    "name": "read_file",
                    "kind": "read",
                    "status": "completed",
                    "rawInput": { "Path": "/repo/blobs.rs" },
                    "content": [{ "type": "content", "content": { "type": "text", "text": "const MIME: &str = \"image/png\";" } }]
                }
            }),
        );
        assert!(source_code.image_reads.is_empty());

        let failed = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-failed",
                    "name": "read_file",
                    "kind": "read",
                    "status": "failed",
                    "rawInput": { "Path": "/repo/missing.png" },
                    "content": [{ "type": "content", "content": { "type": "text", "text": "No such file" } }]
                }
            }),
        );
        assert!(failed.image_reads.is_empty());
    }

    #[test]
    fn queue_updates_report_steering_and_follow_up_and_drain_steering_first() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let first = session.enqueue(QueueKind::FollowUp, "later", &[]);
        assert_eq!(first["type"], json!("queue_update"));
        assert_eq!(first["steering"], json!([]));
        assert_eq!(first["followUp"], json!([{ "id": "agy-q1", "text": "later" }]));
        assert!(first.get("items").is_none());

        let second = session.enqueue(QueueKind::Steering, "urgent", &[]);
        assert_eq!(second["steering"], json!([{ "id": "agy-q2", "text": "urgent" }]));
        assert_eq!(second["followUp"], json!([{ "id": "agy-q1", "text": "later" }]));
        assert!(session.is_busy());

        let (popped_first, after_first) = session.pop_next().expect("steering pops first");
        assert_eq!(popped_first.text, "urgent");
        assert!(session.turn_active);
        assert_eq!(after_first["steering"], json!([]));
        assert_eq!(after_first["followUp"], json!([{ "id": "agy-q1", "text": "later" }]));

        let (popped_second, after_second) = session.pop_next().expect("follow-up pops second");
        assert_eq!(popped_second.text, "later");
        assert_eq!(after_second["steering"], json!([]));
        assert_eq!(after_second["followUp"], json!([]));

        let cleared = session.clear_queue();
        assert_eq!(cleared, json!({ "type": "queue_update", "steering": [], "followUp": [] }));
    }

    #[test]
    fn multibyte_tool_title_crossing_byte_nine_does_not_panic() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        // Byte index 9 falls inside the Chinese character '测' ("运行a测试": 3+3+1=7, '测' spans 7..10).
        let title = "运行a测试";
        assert!(!title.is_char_boundary(9));
        let out = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-utf8",
                    "title": title,
                    "kind": "execute",
                    "status": "in_progress",
                    "rawInput": { "CommandLine": "npm test" }
                }
            }),
        );
        assert!(
            out.records
                .iter()
                .any(|r| r["type"] == "tool_execution_start" && r["toolCallId"] == "tc-utf8")
        );
    }
}
