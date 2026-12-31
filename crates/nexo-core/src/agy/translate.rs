//! Pure translation between Google Antigravity's Agent Client Protocol (ACP)
//! frames and the daemon's single record vocabulary.
//!
//! Keeping every wire translation here — with zero subprocess or I/O ownership —
//! lets the tests exercise session metadata, model/effort derivation, streaming
//! text/thought chunks, tool lifecycles, permission requests, usage updates and
//! turn completion directly against real `agy acp --stdio` shapes.

use super::subagents::{AgySubagents, FoldOutcome};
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

/// One selectable option offered by an ACP form elicitation property.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ElicitationOption {
    pub const_value: String,
    pub label: String,
    pub description: Option<String>,
}

/// Schema kind for one form elicitation field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ElicitationFieldKind {
    Select {
        options: Vec<ElicitationOption>,
        multi_select: bool,
        other_key: Option<String>,
    },
    Boolean,
    Text,
    Integer,
    Number,
}

/// One parsed field from an ACP `elicitation/create` `requestedSchema`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ElicitationField {
    pub key: String,
    pub kind: ElicitationFieldKind,
}

/// A pending ACP agent-initiated dialog waiting for a user decision.
#[derive(Debug, Clone)]
pub enum PendingDialog {
    Permission {
        rpc_id: RequestId,
        options: Vec<PermissionOption>,
    },
    Elicitation {
        rpc_id: RequestId,
        fields: Vec<ElicitationField>,
    },
}

impl PendingDialog {
    #[must_use]
    pub fn rpc_id(&self) -> &RequestId {
        match self {
            PendingDialog::Permission { rpc_id, .. }
            | PendingDialog::Elicitation { rpc_id, .. } => rpc_id,
        }
    }

    #[must_use]
    pub fn cancelled_answer(&self) -> Value {
        match self {
            PendingDialog::Permission { .. } => cancelled_permission_answer(),
            PendingDialog::Elicitation { .. } => cancelled_elicitation_answer(),
        }
    }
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

/// Cumulative token counters for one turn or finished turns in a session.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TokenBuckets {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

/// Current context window usage and cumulative session token counters.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Meter {
    pub context_used: Option<u64>,
    pub context_size: Option<u64>,
    /// Tokens committed from completed or failed turns in this session.
    pub committed: TokenBuckets,
    /// High-water token counters reported for the active turn.
    pub turn: TokenBuckets,
    /// Whether any token usage payload has been observed in this session.
    pub has_tokens: bool,
}

impl Meter {
    #[must_use]
    pub fn total_tokens(&self) -> TokenBuckets {
        TokenBuckets {
            input: self.committed.input.saturating_add(self.turn.input),
            output: self.committed.output.saturating_add(self.turn.output),
            cache_read: self.committed.cache_read.saturating_add(self.turn.cache_read),
            cache_write: self.committed.cache_write.saturating_add(self.turn.cache_write),
        }
    }

    /// Incorporates an ACP `turnUsage` / `PromptResponse.usage` payload for the
    /// active turn using channel-wise max so stale frames never shrink totals.
    /// Returns `true` when token state was first seen or increased.
    pub fn observe_turn_usage(&mut self, payload: &Value) -> bool {
        let input = payload.get("inputTokens").and_then(Value::as_u64);
        let output = payload.get("outputTokens").and_then(Value::as_u64);
        let cache_read = payload
            .get("cachedReadTokens")
            .or_else(|| payload.get("cacheReadTokens"))
            .and_then(Value::as_u64);
        let cache_write = payload
            .get("cachedWriteTokens")
            .or_else(|| payload.get("cacheWriteTokens"))
            .and_then(Value::as_u64);
        if input.is_none() && output.is_none() && cache_read.is_none() && cache_write.is_none() {
            return false;
        }
        let prev_has = self.has_tokens;
        let prev_turn = self.turn;
        if let Some(value) = input {
            self.turn.input = self.turn.input.max(value);
        }
        if let Some(value) = output {
            self.turn.output = self.turn.output.max(value);
        }
        if let Some(value) = cache_read {
            self.turn.cache_read = self.turn.cache_read.max(value);
        }
        if let Some(value) = cache_write {
            self.turn.cache_write = self.turn.cache_write.max(value);
        }
        self.has_tokens = true;
        self.has_tokens != prev_has || self.turn != prev_turn
    }

    /// Moves the active turn's high-water counters into committed session totals.
    pub fn commit_turn(&mut self) {
        self.committed = self.total_tokens();
        self.turn = TokenBuckets::default();
    }

    /// Builds a whole-row `usage_update` record, keeping cumulative token keys
    /// once any token usage payload has been observed so context-only frames
    /// never wipe token totals.
    #[must_use]
    pub fn usage_record(&self) -> Value {
        let mut record = json!({
            "type": "usage_update",
            "contextUsed": self.context_used,
            "contextSize": self.context_size,
        });
        if self.has_tokens {
            let total = self.total_tokens();
            record["inputTokens"] = json!(total.input);
            record["outputTokens"] = json!(total.output);
            record["cacheReadTokens"] = json!(total.cache_read);
            record["cacheWriteTokens"] = json!(total.cache_write);
        }
        record
    }
}

#[derive(Debug, Clone)]
enum StepBlock {
    Thinking(String),
    Text(String),
    Image { data: String, mime_type: String },
}

impl StepBlock {
    fn into_value(self) -> Value {
        match self {
            StepBlock::Thinking(thinking) => json!({ "type": "thinking", "thinking": thinking }),
            StepBlock::Text(text) => json!({ "type": "text", "text": text }),
            StepBlock::Image { data, mime_type } => {
                json!({ "type": "image", "data": data, "mimeType": mime_type })
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct DiffBlock {
    path: String,
    old_text: Option<String>,
    new_text: Option<String>,
}

#[derive(Debug, Default)]
struct ToolState {
    name: String,
    raw_name: String,
    title: String,
    kind: String,
    args: Value,
    location: Option<(String, Option<u64>)>,
    diffs: Vec<DiffBlock>,
    output: String,
    images: Vec<Value>,
    emitted_name: String,
    emitted_args: Value,
    emitted_images: Vec<Value>,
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

/// Records and pending-dialog side effects produced by one ACP frame.
#[derive(Debug, Default)]
pub struct Translated {
    pub records: Vec<Value>,
    /// Completed read tool calls whose images live on disk rather than inline
    /// in the ACP frame.
    pub image_reads: Vec<LocalImageRead>,
    /// Pending dialogs that should be answered as cancelled because the turn
    /// or session ended before the person answered.
    pub abandoned: Vec<PendingDialog>,
    /// Answer to send back immediately to an agent-initiated JSON-RPC request.
    pub answer: Option<(RequestId, Value)>,
    /// JSON-RPC error `(id, code, message)` to send back for unsupported agent requests.
    pub refuse: Option<(RequestId, i64, String)>,
}

/// Mutable state for one `agy acp` session.
#[derive(Debug)]
pub struct Session {
    pub session_id: String,
    pub session_name: Option<String>,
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
    /// Subagents launched via `invoke_subagent` during the active turn.
    subagents: AgySubagents,
    /// Pending dialogs (permission requests and elicitations) keyed by daemon dialog id.
    dialogs: HashMap<String, PendingDialog>,
    next_permission: u64,
    next_elicitation: u64,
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
            session_name: None,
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
            subagents: AgySubagents::new(),
            dialogs: HashMap::new(),
            next_permission: 0,
            next_elicitation: 0,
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
            self.subagents.set_session_id(&self.session_id);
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
        let mut value = json!({
            "sessionId": (!self.session_id.is_empty()).then_some(&self.session_id),
            "model": self.model_value(),
            "thinkingLevel": self.effort,
            "isStreaming": self.turn_active,
        });
        if let Some(name) = &self.session_name {
            value["sessionName"] = json!(name);
        }
        value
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

    pub fn take_dialog(&mut self, dialog_id: &str) -> Option<PendingDialog> {
        self.dialogs.remove(dialog_id)
    }

    pub fn drain_dialogs(&mut self) -> Vec<(String, PendingDialog)> {
        let mut drained: Vec<(String, PendingDialog)> = self.dialogs.drain().collect();
        drained.sort_by(|a, b| a.0.cmp(&b.0));
        drained
    }

    /// Whether at least one launched subagent needs on-disk transcript polling.
    #[must_use]
    pub fn has_polling_subagents(&self) -> bool {
        self.subagents.has_polling_tasks()
    }

    /// Scans running agy subagents' on-disk transcripts once.
    pub fn scan_subagents(&mut self) -> (Vec<Value>, bool) {
        self.subagents.scan()
    }

    /// Overrides the on-disk agy data roots (for deterministic tests).
    #[allow(dead_code)]
    pub fn set_subagent_roots(&mut self, roots: Vec<std::path::PathBuf>) {
        self.subagents.set_roots_override(roots);
    }

    /// Marks a prompt turn as started and emits the daemon's `agent_start` plus
    /// the echoed user message row.
    pub fn start_turn(&mut self, text: &str, images: &[Value]) -> Vec<Value> {
        self.meter.commit_turn();
        self.turn_active = true;
        self.aborted = false;
        self.blocks.clear();
        self.tools.clear();
        self.subagents.set_session_id(&self.session_id);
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
        self.abandon_dialogs(&mut out);
        if let Some(usage) = result
            .get("usage")
            .or_else(|| result.pointer("/_meta/antigravity/turnUsage"))
            && self.meter.observe_turn_usage(usage)
        {
            out.records.push(self.meter.usage_record());
        }
        self.meter.commit_turn();
        self.turn_active = false;
        let stop_reason = result
            .get("stopReason")
            .and_then(Value::as_str)
            .filter(|reason| !reason.is_empty())
            .unwrap_or("end_turn");
        let was_aborted = self.aborted || stop_reason == "cancelled";
        let subagent_records = self
            .subagents
            .end_turn(!was_aborted && stop_reason != "refusal");
        out.records.extend(subagent_records);
        self.aborted = false;
        if was_aborted {
            out.records.push(json!({ "type": "agent_aborted" }));
        } else {
            match stop_reason {
                "end_turn" => {
                    out.records.push(json!({ "type": "agent_settled" }));
                }
                "max_tokens" => {
                    out.records.push(json!({
                        "type": "notice",
                        "text": "Antigravity stopped because the output reached the token limit.",
                    }));
                    out.records.push(json!({ "type": "agent_settled" }));
                }
                "max_turn_requests" => {
                    out.records.push(json!({
                        "type": "notice",
                        "text": "Antigravity stopped because the turn reached its request limit.",
                    }));
                    out.records.push(json!({ "type": "agent_settled" }));
                }
                "refusal" => {
                    out.records.push(json!({
                        "type": "agent_failed",
                        "error": "Antigravity refused to complete this turn",
                    }));
                }
                other => {
                    out.records.push(json!({
                        "type": "notice",
                        "text": format!("Antigravity ended the turn ({other})."),
                    }));
                    out.records.push(json!({ "type": "agent_settled" }));
                }
            }
        }
        out
    }

    /// Fails the active turn when `session/prompt` returns an RPC error or the
    /// transport closes unexpectedly.
    pub fn fail_turn(&mut self, message: &str) -> Translated {
        let mut out = Translated::default();
        self.flush_blocks(&mut out.records);
        out.records.extend(self.subagents.end_turn(false));
        self.abandon_dialogs(&mut out);
        self.meter.commit_turn();
        self.turn_active = false;
        self.aborted = false;
        out.records.push(json!({
            "type": "agent_failed",
            "error": message,
        }));
        out
    }

    fn abandon_dialogs(&mut self, out: &mut Translated) {
        for (dialog_id, pending) in self.drain_dialogs() {
            out.records.push(json!({
                "type": "extension_ui_response",
                "id": dialog_id,
                "cancelled": true,
            }));
            out.abandoned.push(pending);
        }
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
    match method {
        "session/update" => {}
        "elicitation/complete" => return out,
        _ => return out,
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
            for (data, mime_type) in chunk_images(&update["content"]) {
                state.blocks.push(StepBlock::Image { data, mime_type });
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
            let sid = params
                .get("sessionId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&state.session_id)
                .to_owned();
            match state.subagents.fold(&sid, update, super::subagents::now_ms()) {
                FoldOutcome::Handled(records) => out.records.extend(records),
                FoldOutcome::PassThrough(extra) => {
                    out.records.extend(extra);
                    handle_tool_update(state, update, &mut out);
                }
            }
        }
        "tool_call_update" => {
            let sid = params
                .get("sessionId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&state.session_id)
                .to_owned();
            match state.subagents.fold(&sid, update, super::subagents::now_ms()) {
                FoldOutcome::Handled(records) => out.records.extend(records),
                FoldOutcome::PassThrough(extra) => {
                    out.records.extend(extra);
                    handle_tool_update(state, update, &mut out);
                }
            }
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
        "session_info_update" => {
            if let Some(title) = update
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|title| !title.is_empty())
                && state.session_name.as_deref() != Some(title)
            {
                state.session_name = Some(title.to_owned());
                out.records.push(state.state_record());
            }
        }
        "usage_update" => {
            let used = update.get("used").and_then(Value::as_u64);
            let size = update.get("size").and_then(Value::as_u64);
            let context_updated = used.is_some() || size.is_some();
            if used.is_some() {
                state.meter.context_used = used;
            }
            if size.is_some() {
                state.meter.context_size = size;
            }
            let tokens_changed = update
                .pointer("/_meta/antigravity/turnUsage")
                .or_else(|| update.get("usage"))
                .is_some_and(|usage| state.meter.observe_turn_usage(usage));
            if context_updated || tokens_changed {
                out.records.push(state.meter.usage_record());
            }
        }
        _ => {}
    }
    out
}

/// Parses an agent-initiated JSON-RPC request (`session/request_permission`,
/// `elicitation/create`, etc.).
#[must_use]
pub fn server_request(state: &mut Session, id: RequestId, method: &str, params: &Value) -> Translated {
    match method {
        "session/request_permission" => permission_request(state, id, params),
        "elicitation/create" => elicitation_request(state, id, params),
        _ => Translated {
            refuse: Some((id, -32601, format!("unsupported ACP client method: {method}"))),
            ..Translated::default()
        },
    }
}

fn permission_request(state: &mut Session, id: RequestId, params: &Value) -> Translated {
    let mut out = Translated::default();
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
    state.dialogs.insert(
        dialog_id.clone(),
        PendingDialog::Permission {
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

fn elicitation_request(state: &mut Session, id: RequestId, params: &Value) -> Translated {
    let mut out = Translated::default();
    let mode = match params.get("mode") {
        None | Some(Value::Null) => "form",
        Some(value) => value.as_str().unwrap_or(""),
    };
    if mode != "form" {
        out.refuse = Some((
            id,
            -32602,
            format!("unsupported ACP elicitation mode: {mode}"),
        ));
        return out;
    }
    let (fields, questions) = parse_elicitation_schema(params.get("requestedSchema"));
    if fields.is_empty() {
        out.answer = Some((id, cancelled_elicitation_answer()));
        return out;
    }
    state.next_elicitation += 1;
    let dialog_id = format!("agy-q{}", state.next_elicitation);
    let title = params
        .get("message")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or("Antigravity is asking");
    state.dialogs.insert(
        dialog_id.clone(),
        PendingDialog::Elicitation { rpc_id: id, fields },
    );
    out.records.push(json!({
        "type": "extension_ui_request",
        "id": dialog_id,
        "method": "ask",
        "title": title,
        "questions": questions,
    }));
    out
}

/// Turns a user's dialog answer back into an ACP `RequestPermissionResponse`.
#[must_use]
pub fn permission_answer(options: &[PermissionOption], label: Option<&str>, cancelled: bool) -> Value {
    if cancelled {
        return cancelled_permission_answer();
    }
    let Some(label) = label else {
        return cancelled_permission_answer();
    };
    let chosen = options
        .iter()
        .find(|option| display_permission_label(option).eq_ignore_ascii_case(label))
        .or_else(|| {
            options
                .iter()
                .find(|option| option.name.eq_ignore_ascii_case(label))
        })
        .or_else(|| {
            if label.eq_ignore_ascii_case(ALLOW_LABEL) {
                options.iter().find(|option| option.kind == "allow_once")
            } else if label.eq_ignore_ascii_case(DENY_LABEL) {
                options.iter().find(|option| option.kind == "reject_once")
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

/// Turns a user's `ask` dialog answer back into an ACP `ElicitationResponse`.
#[must_use]
pub fn elicitation_answer(fields: &[ElicitationField], value: Option<&str>, cancelled: bool) -> Value {
    if cancelled {
        return cancelled_elicitation_answer();
    }
    let answers: HashMap<String, String> = value
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|parsed| parsed.get("answers").and_then(Value::as_array).cloned())
        .map(|items| {
            items
                .into_iter()
                .filter_map(|item| {
                    let id = item.get("id")?.as_str()?.to_owned();
                    let answer = item
                        .get("answer")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned();
                    Some((id, answer))
                })
                .collect()
        })
        .unwrap_or_default();
    let mut content = serde_json::Map::new();
    for field in fields {
        let Some(raw) = answers.get(&field.key).map(String::as_str) else {
            continue;
        };
        match &field.kind {
            ElicitationFieldKind::Select {
                options,
                multi_select: false,
                other_key,
            } => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Some(opt) = options
                    .iter()
                    .find(|opt| opt.label.eq_ignore_ascii_case(trimmed) || opt.const_value == trimmed)
                {
                    content.insert(field.key.clone(), json!(opt.const_value));
                } else if let Some(ok) = other_key {
                    content.insert(ok.clone(), json!(trimmed));
                } else {
                    content.insert(field.key.clone(), json!(trimmed));
                }
            }
            ElicitationFieldKind::Select {
                options,
                multi_select: true,
                other_key,
            } => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let (selected, unmatched) = parse_multi_select_answer(trimmed, options);
                if !selected.is_empty() {
                    content.insert(field.key.clone(), json!(selected));
                }
                if let Some(extra) = unmatched
                    && let Some(ok) = other_key
                {
                    content.insert(ok.clone(), json!(extra));
                }
            }
            ElicitationFieldKind::Boolean => match raw.trim().to_ascii_lowercase().as_str() {
                "yes" | "true" => {
                    content.insert(field.key.clone(), json!(true));
                }
                "no" | "false" => {
                    content.insert(field.key.clone(), json!(false));
                }
                _ => {}
            },
            ElicitationFieldKind::Text => {
                if !raw.is_empty() {
                    content.insert(field.key.clone(), json!(raw));
                }
            }
            ElicitationFieldKind::Integer => {
                if let Ok(number) = raw.trim().parse::<i64>() {
                    content.insert(field.key.clone(), json!(number));
                }
            }
            ElicitationFieldKind::Number => {
                if let Ok(number) = raw.trim().parse::<f64>()
                    && number.is_finite()
                {
                    content.insert(field.key.clone(), json!(number));
                }
            }
        }
    }
    json!({
        "action": "accept",
        "content": content,
    })
}

#[must_use]
pub fn cancelled_elicitation_answer() -> Value {
    json!({ "action": "cancel" })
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
    let inline_images = tool_output_images(update);
    let had_inline_images = !inline_images.is_empty();
    for image in inline_images {
        if !tool.images.contains(&image) {
            tool.images.push(image);
        }
    }
    for diff in tool_output_diffs(update) {
        if !tool.diffs.contains(&diff) {
            tool.diffs.push(diff);
        }
    }
    let name = canonical_tool_name(&tool.raw_name, &tool.title, &tool.kind, &tool.args);
    let args = normalize_tool_args(
        &name,
        &tool.title,
        &tool.args,
        tool.location.as_ref(),
        &tool.diffs,
    );
    tool.name = name.clone();
    if !tool.started {
        tool.started = true;
        tool.emitted_name = name.clone();
        tool.emitted_args = args.clone();
        tool.emitted_images = tool.images.clone();
        out.records.push(json!({
            "type": "tool_execution_start",
            "toolCallId": id,
            "toolName": name,
            "args": args,
        }));
    } else if !tool.finished {
        let name_changed = name != tool.emitted_name;
        let args_changed = args != tool.emitted_args;
        let images_changed = !tool.images.is_empty() && tool.images != tool.emitted_images;
        if name_changed || args_changed || images_changed {
            let mut update_record = json!({
                "type": "tool_execution_update",
                "toolCallId": id,
            });
            if name_changed {
                update_record["toolName"] = json!(name);
                tool.emitted_name = name;
            }
            if args_changed {
                update_record["args"] = args.clone();
                tool.emitted_args = args;
            }
            if images_changed {
                update_record["details"] = json!({ "images": tool.images });
                tool.emitted_images = tool.images.clone();
            }
            out.records.push(update_record);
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

pub(super) fn canonical_tool_name(raw_name: &str, title: &str, kind: &str, raw_input: &Value) -> String {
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

pub(super) fn normalize_tool_args(
    name: &str,
    title: &str,
    raw_input: &Value,
    location: Option<&(String, Option<u64>)>,
    diffs: &[DiffBlock],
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

    if !diffs.is_empty() {
        if !map.contains_key("path")
            && !map.contains_key("file_path")
            && !map.contains_key("notebook_path")
            && !map.contains_key("url")
            && let Some(path) = diffs
                .iter()
                .map(|diff| diff.path.as_str())
                .find(|path| !path.is_empty())
        {
            map.insert("path".to_owned(), Value::String(path.to_owned()));
        }
        let has_content_fields = map.contains_key("oldText")
            || map.contains_key("old_string")
            || map.contains_key("newText")
            || map.contains_key("new_string")
            || map.contains_key("edits")
            || map.contains_key("content");
        if !has_content_fields {
            if diffs.len() == 1 {
                let diff = &diffs[0];
                if let Some(old) = &diff.old_text {
                    map.insert("oldText".to_owned(), Value::String(old.clone()));
                    map.insert(
                        "newText".to_owned(),
                        Value::String(diff.new_text.clone().unwrap_or_default()),
                    );
                } else if let Some(new) = &diff.new_text {
                    if name == "write" {
                        map.insert("content".to_owned(), Value::String(new.clone()));
                    } else {
                        map.insert("oldText".to_owned(), Value::String(String::new()));
                        map.insert("newText".to_owned(), Value::String(new.clone()));
                    }
                }
            } else {
                let edits: Vec<Value> = diffs
                    .iter()
                    .map(|diff| {
                        json!({
                            "oldText": diff.old_text.as_deref().unwrap_or(""),
                            "newText": diff.new_text.as_deref().unwrap_or(""),
                        })
                    })
                    .collect();
                map.insert("edits".to_owned(), Value::Array(edits));
            }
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

fn block_text(block: &Value) -> Option<String> {
    let kind = block.get("type").and_then(Value::as_str);
    match kind {
        Some("resource") => block
            .get("resource")
            .and_then(|resource| resource.get("text"))
            .and_then(Value::as_str)
            .map(str::to_owned),
        Some("resource_link") => {
            let uri = trimmed_nonempty(block.get("uri"))?;
            let label = trimmed_nonempty(block.get("name"))
                .or_else(|| trimmed_nonempty(block.get("title")));
            Some(match label {
                Some(label) => format!("[{label}]({uri})"),
                None => uri.to_owned(),
            })
        }
        Some("text") | None => block.get("text").and_then(Value::as_str).map(str::to_owned),
        _ => None,
    }
}

fn chunk_text(content: &Value) -> String {
    if content.is_object() {
        return block_text(content).unwrap_or_default();
    }
    if let Some(parts) = content.as_array() {
        return parts
            .iter()
            .filter_map(block_text)
            .collect::<Vec<String>>()
            .join("");
    }
    String::new()
}

fn chunk_images(content: &Value) -> Vec<(String, String)> {
    let extract = |block: &Value| -> Option<(String, String)> {
        let image = image_block(block)?;
        let data = image.get("data")?.as_str()?.to_owned();
        let mime_type = image.get("mimeType")?.as_str()?.to_owned();
        Some((data, mime_type))
    };
    if content.is_object() {
        return extract(content).into_iter().collect();
    }
    if let Some(parts) = content.as_array() {
        return parts.iter().filter_map(extract).collect();
    }
    Vec::new()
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

fn tool_output_diffs(update: &Value) -> Vec<DiffBlock> {
    let Some(items) = update.get("content").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut diffs = Vec::new();
    for item in items {
        if item.get("type").and_then(Value::as_str) != Some("diff") {
            continue;
        }
        let path = item
            .get("path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .unwrap_or("")
            .to_owned();
        let old_text = item.get("oldText").and_then(Value::as_str).map(str::to_owned);
        let new_text = item.get("newText").and_then(Value::as_str).map(str::to_owned);
        if !path.is_empty() || old_text.is_some() || new_text.is_some() {
            diffs.push(DiffBlock {
                path,
                old_text,
                new_text,
            });
        }
    }
    diffs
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

pub(super) fn tool_output_text(update: &Value, has_inline_images: bool) -> Option<String> {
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
            } else if item.get("type").and_then(Value::as_str) == Some("terminal")
                && let Some(tid) = item.get("terminalId").and_then(Value::as_str)
                && !tid.trim().is_empty()
            {
                chunks.push(format!("terminal {}", tid.trim()));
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

fn natural_key(key: &str) -> (&str, Option<u64>, &str) {
    let digit_start = key
        .bytes()
        .rposition(|byte| !byte.is_ascii_digit())
        .map_or(0, |pos| pos + 1);
    if digit_start < key.len()
        && let Ok(num) = key[digit_start..].parse::<u64>()
    {
        (&key[..digit_start], Some(num), key)
    } else {
        (key, None, key)
    }
}

fn trimmed_nonempty(value: Option<&Value>) -> Option<&str> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn parse_schema_options(schema: &Value) -> Vec<ElicitationOption> {
    if let Some(items) = schema
        .get("oneOf")
        .or_else(|| schema.get("anyOf"))
        .and_then(Value::as_array)
    {
        let parsed: Vec<ElicitationOption> = items
            .iter()
            .filter_map(|item| {
                let const_value = item
                    .get("const")
                    .and_then(Value::as_str)
                    .filter(|val| !val.is_empty())?;
                let label = trimmed_nonempty(item.get("title"))
                    .unwrap_or(const_value)
                    .to_owned();
                let description = trimmed_nonempty(item.get("description")).map(str::to_owned);
                Some(ElicitationOption {
                    const_value: const_value.to_owned(),
                    label,
                    description,
                })
            })
            .collect();
        if !parsed.is_empty() {
            return parsed;
        }
    }
    if let Some(values) = schema.get("enum").and_then(Value::as_array) {
        let names = schema.get("enumNames").and_then(Value::as_array);
        return values
            .iter()
            .enumerate()
            .filter_map(|(idx, value)| {
                let const_value = value.as_str().filter(|val| !val.is_empty())?;
                let label = names
                    .and_then(|list| trimmed_nonempty(list.get(idx)))
                    .unwrap_or(const_value)
                    .to_owned();
                Some(ElicitationOption {
                    const_value: const_value.to_owned(),
                    label,
                    description: None,
                })
            })
            .collect();
    }
    Vec::new()
}

fn is_choice_property(prop: &Value) -> bool {
    let prop_type = prop.get("type").and_then(Value::as_str);
    if prop_type == Some("array") {
        prop.get("items")
            .is_some_and(|items| !parse_schema_options(items).is_empty())
    } else {
        matches!(prop_type, None | Some("string")) && !parse_schema_options(prop).is_empty()
    }
}

fn is_plain_string_property(prop: &Value) -> bool {
    prop.get("type").and_then(Value::as_str) == Some("string")
        && prop.get("oneOf").is_none()
        && prop.get("anyOf").is_none()
        && prop.get("enum").is_none()
}

fn option_values_json(options: &[ElicitationOption]) -> Vec<Value> {
    options
        .iter()
        .map(|opt| match &opt.description {
            Some(description) => json!({ "label": opt.label, "description": description }),
            None => json!({ "label": opt.label }),
        })
        .collect()
}

fn parse_elicitation_schema(schema: Option<&Value>) -> (Vec<ElicitationField>, Vec<Value>) {
    let Some(schema) = schema else {
        return (Vec::new(), Vec::new());
    };
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
        return (Vec::new(), Vec::new());
    };
    let required: HashSet<&str> = schema
        .get("required")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();

    let mut keys: Vec<&str> = properties.keys().map(String::as_str).collect();
    keys.sort_unstable_by_key(|key| natural_key(key));

    let mut folded_keys: HashSet<String> = HashSet::new();
    for key in &keys {
        if is_choice_property(&properties[*key]) {
            let other = format!("{key}_other");
            if properties.get(&other).is_some_and(is_plain_string_property) {
                folded_keys.insert(other);
            }
        }
    }

    let mut fields = Vec::new();
    let mut questions = Vec::new();
    for key in keys {
        if folded_keys.contains(key) {
            continue;
        }
        let prop = &properties[key];
        let title = trimmed_nonempty(prop.get("title"));
        let desc = trimmed_nonempty(prop.get("description"));
        let prompt = title.or(desc).unwrap_or(key);
        let description = desc.filter(|text| *text != prompt);
        let optional = !required.is_empty() && !required.contains(key);
        let prop_type = prop.get("type").and_then(Value::as_str);

        let (field_kind, mut question) = if prop_type == Some("array") {
            let Some(options) = prop
                .get("items")
                .map(parse_schema_options)
                .filter(|opts| !opts.is_empty())
            else {
                continue;
            };
            let candidate = format!("{key}_other");
            let other_key = folded_keys.contains(&candidate).then_some(candidate);
            let question = json!({
                "id": key,
                "kind": "select",
                "prompt": prompt,
                "options": option_values_json(&options),
                "multiSelect": true,
                "freeform": other_key.is_some(),
            });
            (
                ElicitationFieldKind::Select {
                    options,
                    multi_select: true,
                    other_key,
                },
                question,
            )
        } else if prop_type == Some("boolean") {
            let question = json!({
                "id": key,
                "kind": "select",
                "prompt": prompt,
                "options": [{ "label": "Yes" }, { "label": "No" }],
                "multiSelect": false,
                "freeform": false,
            });
            (ElicitationFieldKind::Boolean, question)
        } else if matches!(prop_type, None | Some("string")) {
            let options = parse_schema_options(prop);
            if !options.is_empty() {
                let candidate = format!("{key}_other");
                let other_key = folded_keys.contains(&candidate).then_some(candidate);
                let question = json!({
                    "id": key,
                    "kind": "select",
                    "prompt": prompt,
                    "options": option_values_json(&options),
                    "multiSelect": false,
                    "freeform": other_key.is_some(),
                });
                (
                    ElicitationFieldKind::Select {
                        options,
                        multi_select: false,
                        other_key,
                    },
                    question,
                )
            } else if prop_type == Some("string") {
                let mut question = json!({
                    "id": key,
                    "kind": "text",
                    "prompt": prompt,
                });
                if let Some(prefill) = prop.get("default").and_then(Value::as_str) {
                    question["prefill"] = json!(prefill);
                }
                (ElicitationFieldKind::Text, question)
            } else {
                continue;
            }
        } else if prop_type == Some("integer") {
            let mut question = json!({
                "id": key,
                "kind": "text",
                "prompt": prompt,
            });
            if let Some(prefill) = prop.get("default").and_then(|val| match val {
                Value::Number(num) => num.as_i64().map(|n| n.to_string()),
                Value::String(text) => Some(text.clone()),
                _ => None,
            }) {
                question["prefill"] = json!(prefill);
            }
            (ElicitationFieldKind::Integer, question)
        } else if prop_type == Some("number") {
            let mut question = json!({
                "id": key,
                "kind": "text",
                "prompt": prompt,
            });
            if let Some(prefill) = prop.get("default").and_then(|val| match val {
                Value::Number(num) => num.as_f64().filter(|n| n.is_finite()).map(|_| num.to_string()),
                Value::String(text) => Some(text.clone()),
                _ => None,
            }) {
                question["prefill"] = json!(prefill);
            }
            (ElicitationFieldKind::Number, question)
        } else {
            continue;
        };

        if let Some(description) = description {
            question["description"] = json!(description);
        }
        if optional {
            question["optional"] = json!(true);
        }
        fields.push(ElicitationField {
            key: key.to_owned(),
            kind: field_kind,
        });
        questions.push(question);
    }
    (fields, questions)
}

fn parse_multi_select_answer(raw: &str, options: &[ElicitationOption]) -> (Vec<String>, Option<String>) {
    // `(pattern, case_insensitive, const_value)` sorted longest-first so an
    // option containing a comma matches before a shorter prefix option.
    let mut patterns: Vec<(&str, bool, &str)> = Vec::with_capacity(options.len() * 2);
    for opt in options {
        patterns.push((opt.label.as_str(), true, opt.const_value.as_str()));
        if opt.const_value != opt.label {
            patterns.push((opt.const_value.as_str(), false, opt.const_value.as_str()));
        }
    }
    patterns.sort_by_key(|a| std::cmp::Reverse(a.0.len()));

    let mut selected: Vec<String> = Vec::new();
    let mut unmatched: Vec<&str> = Vec::new();
    let mut rest = raw.trim();

    while !rest.is_empty() {
        rest = rest.trim_start();
        if rest.is_empty() {
            break;
        }
        let mut matched = None;
        for &(pat, ignore_case, const_value) in &patterns {
            if pat.is_empty() || !rest.is_char_boundary(pat.len()) {
                continue;
            }
            let prefix = &rest[..pat.len()];
            let equals = if ignore_case {
                prefix.eq_ignore_ascii_case(pat)
            } else {
                prefix == pat
            };
            if !equals {
                continue;
            }
            let after = &rest[pat.len()..];
            let after_trimmed = after.trim_start();
            if after_trimmed.is_empty() || after_trimmed.starts_with(',') {
                matched = Some((const_value, after_trimmed));
                break;
            }
        }
        if let Some((const_value, after)) = matched {
            if !selected.iter().any(|existing| existing == const_value) {
                selected.push(const_value.to_owned());
            }
            rest = after.strip_prefix(',').unwrap_or(after);
        } else if let Some((head, tail)) = rest.split_once(',') {
            let piece = head.trim();
            if !piece.is_empty() {
                unmatched.push(piece);
            }
            rest = tail;
        } else {
            let piece = rest.trim();
            if !piece.is_empty() {
                unmatched.push(piece);
            }
            break;
        }
    }
    let extra = (!unmatched.is_empty()).then(|| unmatched.join(", "));
    (selected, extra)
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
        let PendingDialog::Permission { options, .. } = session.take_dialog(&dialog_id).unwrap() else {
            panic!("expected pending permission dialog");
        };
        assert_eq!(
            permission_answer(&options, Some(ALLOW_LABEL), false),
            json!({ "outcome": { "outcome": "selected", "optionId": "allow-1" } })
        );
        assert_eq!(
            permission_answer(&options, Some("Always allow"), false),
            json!({ "outcome": { "outcome": "selected", "optionId": "allow-all" } })
        );
        assert_eq!(
            permission_answer(&options, Some(DENY_LABEL), false),
            json!({ "outcome": { "outcome": "selected", "optionId": "deny-1" } })
        );
        assert_eq!(
            permission_answer(&options, None, true),
            json!({ "outcome": { "outcome": "cancelled" } })
        );
    }

    #[test]
    fn translates_agy_ask_question_elicitation_and_sorts_naturally() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let mut properties = serde_json::Map::new();
        for idx in [10, 2, 1] {
            properties.insert(
                format!("q{idx}"),
                json!({
                    "type": "string",
                    "title": format!("Question {idx}"),
                    "oneOf": [
                        { "const": "1", "title": "First", "description": "First choice" },
                        { "const": "2", "title": "Second" }
                    ]
                }),
            );
            properties.insert(
                format!("q{idx}_other"),
                json!({
                    "type": "string",
                    "title": "Other",
                    "description": format!("Optional free-form answer to: Question {idx}")
                }),
            );
        }
        properties.insert(
            "q3".to_owned(),
            json!({
                "type": "array",
                "title": "Pick fruits",
                "items": {
                    "anyOf": [
                        { "const": "1", "title": "Apple" },
                        { "const": "2", "title": "Banana" }
                    ]
                }
            }),
        );
        properties.insert(
            "q3_other".to_owned(),
            json!({
                "type": "string",
                "title": "Other",
                "description": "Optional free-form answer to: Pick fruits"
            }),
        );

        let out = server_request(
            &mut session,
            RequestId::String("1".to_owned()),
            "elicitation/create",
            &json!({
                "sessionId": "s-1",
                "toolCallId": "call_1",
                "mode": "form",
                "message": "The agent has 4 questions.",
                "requestedSchema": {
                    "type": "object",
                    "properties": properties
                }
            }),
        );
        assert!(out.refuse.is_none());
        assert!(out.answer.is_none());
        assert_eq!(out.records.len(), 1);
        let req = &out.records[0];
        let dialog_id = req["id"].as_str().unwrap();
        assert!(dialog_id.starts_with("agy-q"));
        assert_eq!(req["type"], json!("extension_ui_request"));
        assert_eq!(req["method"], json!("ask"));
        assert_eq!(req["title"], json!("The agent has 4 questions."));

        let questions = req["questions"].as_array().unwrap();
        let ids: Vec<&str> = questions.iter().map(|q| q["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["q1", "q2", "q3", "q10"]);
        assert_eq!(
            questions[0],
            json!({
                "id": "q1",
                "kind": "select",
                "prompt": "Question 1",
                "options": [
                    { "label": "First", "description": "First choice" },
                    { "label": "Second" }
                ],
                "multiSelect": false,
                "freeform": true,
            })
        );
        assert_eq!(questions[2]["multiSelect"], json!(true));
        assert_eq!(questions[2]["freeform"], json!(true));

        let pending = session.take_dialog(dialog_id).unwrap();
        assert_eq!(pending.rpc_id(), &RequestId::String("1".to_owned()));
        assert_eq!(pending.cancelled_answer(), json!({ "action": "cancel" }));
    }

    #[test]
    fn decodes_elicitation_options_commas_freeform_and_cancel() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let out = server_request(
            &mut session,
            RequestId::String("42".to_owned()),
            "elicitation/create",
            &json!({
                "mode": "form",
                "requestedSchema": {
                    "type": "object",
                    "properties": {
                        "q1": {
                            "type": "string",
                            "title": "Pick a color",
                            "oneOf": [
                                { "const": "1", "title": "Red" },
                                { "const": "2", "title": "Blue" }
                            ]
                        },
                        "q1_other": {
                            "type": "string",
                            "title": "Other"
                        },
                        "q2": {
                            "type": "array",
                            "title": "Pick snacks",
                            "items": {
                                "anyOf": [
                                    { "const": "a", "title": "Apples, red" },
                                    { "const": "b", "title": "Apples" },
                                    { "const": "c", "title": "Bananas" }
                                ]
                            }
                        },
                        "q2_other": {
                            "type": "string",
                            "title": "Other"
                        },
                        "q3": {
                            "type": "string",
                            "title": "No other slot",
                            "oneOf": [
                                { "const": "x", "title": "Exact" }
                            ]
                        }
                    }
                }
            }),
        );
        assert_eq!(out.records[0]["title"], json!("Antigravity is asking"));
        let dialog_id = out.records[0]["id"].as_str().unwrap().to_owned();
        let PendingDialog::Elicitation { fields, .. } = session.take_dialog(&dialog_id).unwrap() else {
            panic!("expected pending elicitation dialog");
        };

        let answer = elicitation_answer(
            &fields,
            Some(
                &json!({
                    "answers": [
                        { "id": "q1", "answer": "red" },
                        { "id": "q2", "answer": "Apples, red, Bananas, Apples, red" },
                        { "id": "q3", "answer": "custom" }
                    ]
                })
                .to_string(),
            ),
            false,
        );
        assert_eq!(
            answer,
            json!({
                "action": "accept",
                "content": {
                    "q1": "1",
                    "q2": ["a", "c"],
                    "q3": "custom"
                }
            })
        );

        let freeform = elicitation_answer(
            &fields,
            Some(
                &json!({
                    "answers": [
                        { "id": "q1", "answer": "Purple" },
                        { "id": "q2", "answer": "Mango, guava" }
                    ]
                })
                .to_string(),
            ),
            false,
        );
        assert_eq!(
            freeform,
            json!({
                "action": "accept",
                "content": {
                    "q1_other": "Purple",
                    "q2_other": "Mango, guava"
                }
            })
        );

        let mixed = elicitation_answer(
            &fields,
            Some(
                &json!({
                    "answers": [
                        { "id": "q2", "answer": "Apples, red, Mango" }
                    ]
                })
                .to_string(),
            ),
            false,
        );
        assert_eq!(
            mixed,
            json!({
                "action": "accept",
                "content": {
                    "q2": ["a"],
                    "q2_other": "Mango"
                }
            })
        );

        assert_eq!(
            elicitation_answer(&fields, None, true),
            json!({ "action": "cancel" })
        );
    }

    #[test]
    fn supports_general_acp_form_elicitation_schema_types() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let out = server_request(
            &mut session,
            RequestId::Number(9),
            "elicitation/create",
            &json!({
                "message": "Configure run",
                "requestedSchema": {
                    "type": "object",
                    "required": ["env", "retries"],
                    "properties": {
                        "env": {
                            "type": "string",
                            "title": "Environment",
                            "description": "Target environment",
                            "enum": ["dev", "prod"],
                            "enumNames": ["Development", "Production"]
                        },
                        "confirm": {
                            "type": "boolean",
                            "description": "Run immediately?"
                        },
                        "name": {
                            "type": "string",
                            "title": "Run name",
                            "description": "Run name",
                            "default": "smoke"
                        },
                        "retries": {
                            "type": "integer",
                            "title": "Retries",
                            "default": 3
                        },
                        "ratio": {
                            "type": "number",
                            "title": "Ratio",
                            "default": 0.5
                        }
                    }
                }
            }),
        );
        let req = &out.records[0];
        let questions = req["questions"].as_array().unwrap();
        let by_id: HashMap<&str, &Value> = questions
            .iter()
            .map(|q| (q["id"].as_str().unwrap(), q))
            .collect();

        assert_eq!(by_id["env"]["options"], json!([{ "label": "Development" }, { "label": "Production" }]));
        assert_eq!(by_id["env"]["description"], json!("Target environment"));
        assert!(by_id["env"].get("optional").is_none());

        assert_eq!(by_id["confirm"]["prompt"], json!("Run immediately?"));
        assert!(by_id["confirm"].get("description").is_none());
        assert_eq!(by_id["confirm"]["options"], json!([{ "label": "Yes" }, { "label": "No" }]));
        assert_eq!(by_id["confirm"]["optional"], json!(true));

        assert_eq!(by_id["name"]["kind"], json!("text"));
        assert!(by_id["name"].get("description").is_none());
        assert_eq!(by_id["name"]["prefill"], json!("smoke"));
        assert_eq!(by_id["name"]["optional"], json!(true));

        assert_eq!(by_id["retries"]["prefill"], json!("3"));
        assert!(by_id["retries"].get("optional").is_none());

        assert_eq!(by_id["ratio"]["prefill"], json!("0.5"));
        assert_eq!(by_id["ratio"]["optional"], json!(true));

        let dialog_id = req["id"].as_str().unwrap().to_owned();
        let PendingDialog::Elicitation { fields, .. } = session.take_dialog(&dialog_id).unwrap() else {
            panic!("expected pending elicitation dialog");
        };
        let answer = elicitation_answer(
            &fields,
            Some(
                &json!({
                    "answers": [
                        { "id": "env", "answer": "Production" },
                        { "id": "confirm", "answer": "Yes" },
                        { "id": "name", "answer": "nightly" },
                        { "id": "retries", "answer": "5" },
                        { "id": "ratio", "answer": "0.25" }
                    ]
                })
                .to_string(),
            ),
            false,
        );
        assert_eq!(
            answer,
            json!({
                "action": "accept",
                "content": {
                    "env": "prod",
                    "confirm": true,
                    "name": "nightly",
                    "retries": 5,
                    "ratio": 0.25
                }
            })
        );
    }

    #[test]
    fn refuses_unsupported_elicitation_mode_and_unknown_methods_and_cancels_empty_schema() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let url_req = server_request(
            &mut session,
            RequestId::String("u1".to_owned()),
            "elicitation/create",
            &json!({ "mode": "url", "url": "https://example.com" }),
        );
        assert_eq!(
            url_req.refuse,
            Some((
                RequestId::String("u1".to_owned()),
                -32602,
                "unsupported ACP elicitation mode: url".to_owned()
            ))
        );

        let unknown = server_request(
            &mut session,
            RequestId::Number(12),
            "fs/write_text_file",
            &json!({}),
        );
        assert_eq!(
            unknown.refuse,
            Some((
                RequestId::Number(12),
                -32601,
                "unsupported ACP client method: fs/write_text_file".to_owned()
            ))
        );

        let empty = server_request(
            &mut session,
            RequestId::String("e1".to_owned()),
            "elicitation/create",
            &json!({ "mode": "form", "requestedSchema": { "type": "object", "properties": {} } }),
        );
        assert!(empty.records.is_empty());
        assert_eq!(
            empty.answer,
            Some((RequestId::String("e1".to_owned()), json!({ "action": "cancel" })))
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
    fn accumulates_turn_usage_across_steps_and_turns_without_double_counting() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let _ = session.start_turn("turn 1", &[]);

        // Step 1 of turn 1.
        let step1 = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "usage_update",
                    "used": 14503,
                    "size": 1048576,
                    "_meta": {
                        "antigravity": {
                            "turnUsage": {
                                "inputTokens": 10000,
                                "outputTokens": 300,
                                "cachedReadTokens": 15000,
                                "cachedWriteTokens": 0,
                                "thoughtTokens": 150,
                                "totalTokens": 25300
                            }
                        }
                    }
                }
            }),
        );
        assert_eq!(
            step1.records,
            vec![json!({
                "type": "usage_update",
                "contextUsed": 14503,
                "contextSize": 1048576,
                "inputTokens": 10000,
                "outputTokens": 300,
                "cacheReadTokens": 15000,
                "cacheWriteTokens": 0,
            })]
        );

        // Stale lower frame within the same turn must not shrink token totals.
        let stale = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "usage_update",
                    "_meta": {
                        "antigravity": {
                            "turnUsage": {
                                "inputTokens": 5000,
                                "outputTokens": 100,
                                "cachedReadTokens": 10000,
                                "cachedWriteTokens": 0
                            }
                        }
                    }
                }
            }),
        );
        assert!(stale.records.is_empty());

        // Turn 1 finishes with higher PromptResponse.usage -> emits final update before agent_settled.
        let t1_done = session.finish_turn(&json!({
            "stopReason": "end_turn",
            "usage": {
                "inputTokens": 20813,
                "outputTokens": 671,
                "cachedReadTokens": 35432,
                "cachedWriteTokens": 12,
                "thoughtTokens": 368,
                "totalTokens": 56928
            }
        }));
        assert_eq!(
            t1_done.records,
            vec![
                json!({
                    "type": "usage_update",
                    "contextUsed": 14503,
                    "contextSize": 1048576,
                    "inputTokens": 20813,
                    "outputTokens": 671,
                    "cacheReadTokens": 35432,
                    "cacheWriteTokens": 12,
                }),
                json!({ "type": "agent_settled" }),
            ]
        );

        // Context-only frame after tokens were seen must still carry cumulative token fields.
        let context_only = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "usage_update",
                    "used": 16000,
                    "size": 1048576
                }
            }),
        );
        assert_eq!(
            context_only.records,
            vec![json!({
                "type": "usage_update",
                "contextUsed": 16000,
                "contextSize": 1048576,
                "inputTokens": 20813,
                "outputTokens": 671,
                "cacheReadTokens": 35432,
                "cacheWriteTokens": 12,
            })]
        );

        // Turn 2 starts fresh: agy resets turnUsage to lower values, and our meter adds to Turn 1.
        let _ = session.start_turn("turn 2", &[]);
        let t2_step = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "usage_update",
                    "used": 18000,
                    "size": 1048576,
                    "_meta": {
                        "antigravity": {
                            "turnUsage": {
                                "inputTokens": 2163,
                                "outputTokens": 100,
                                "cacheReadTokens": 4000,
                                "cacheWriteTokens": 5
                            }
                        }
                    }
                }
            }),
        );
        assert_eq!(
            t2_step.records,
            vec![json!({
                "type": "usage_update",
                "contextUsed": 18000,
                "contextSize": 1048576,
                "inputTokens": 22976,
                "outputTokens": 771,
                "cacheReadTokens": 39432,
                "cacheWriteTokens": 17,
            })]
        );

        // Exact same usage in PromptResponse.usage is deduplicated (no redundant usage_update).
        let t2_done = session.finish_turn(&json!({
            "stopReason": "end_turn",
            "usage": {
                "inputTokens": 2163,
                "outputTokens": 100,
                "cachedReadTokens": 4000,
                "cachedWriteTokens": 5
            }
        }));
        assert_eq!(t2_done.records, vec![json!({ "type": "agent_settled" })]);

        // Turn 3 fails mid-turn; partial tokens are committed and preserved into Turn 4.
        let _ = session.start_turn("turn 3", &[]);
        let _ = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "usage_update",
                    "_meta": {
                        "antigravity": {
                            "turnUsage": {
                                "inputTokens": 100,
                                "outputTokens": 20,
                                "cachedReadTokens": 300,
                                "cachedWriteTokens": 1
                            }
                        }
                    }
                }
            }),
        );
        let t3_fail = session.fail_turn("network drop");
        assert_eq!(t3_fail.records, vec![json!({ "type": "agent_failed", "error": "network drop" })]);

        let _ = session.start_turn("turn 4", &[]);
        let t4_step = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "usage_update",
                    "_meta": {
                        "antigravity": {
                            "turnUsage": {
                                "inputTokens": 50,
                                "outputTokens": 10,
                                "cachedReadTokens": 70,
                                "cachedWriteTokens": 2
                            }
                        }
                    }
                }
            }),
        );
        assert_eq!(
            t4_step.records,
            vec![json!({
                "type": "usage_update",
                "contextUsed": 18000,
                "contextSize": 1048576,
                "inputTokens": 23126,
                "outputTokens": 801,
                "cacheReadTokens": 39802,
                "cacheWriteTokens": 20,
            })]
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
        assert_eq!(end.records.len(), 2);
        assert_eq!(end.records[0]["type"], "tool_execution_update");
        assert_eq!(
            end.records[0]["details"]["images"],
            json!([
                { "data": "AAEC", "mimeType": "image/png" },
                { "data": "AQID", "mimeType": "image/webp" },
            ])
        );
        assert_eq!(end.records[1]["type"], "tool_execution_end");
        assert_eq!(
            end.records[1]["result"]["details"]["images"],
            json!([
                { "data": "AAEC", "mimeType": "image/png" },
                { "data": "AQID", "mimeType": "image/webp" },
            ])
        );
        assert_eq!(
            end.records[1]["result"]["content"][0]["text"],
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

    #[test]
    fn finish_turn_and_fail_turn_cancel_abandoned_dialogs_and_emit_agent_aborted() {
        // Case 1: stopReason == "cancelled" with both permission and elicitation pending.
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        session.turn_active = true;
        let perm = server_request(
            &mut session,
            RequestId::Number(1),
            "session/request_permission",
            &json!({
                "options": [{ "optionId": "allow-1", "name": "Allow once", "kind": "allow_once" }]
            }),
        );
        let elicit = server_request(
            &mut session,
            RequestId::String("e1".to_owned()),
            "elicitation/create",
            &json!({
                "mode": "form",
                "requestedSchema": {
                    "type": "object",
                    "properties": { "q1": { "type": "string", "title": "Name" } }
                }
            }),
        );
        let perm_id = perm.records[0]["id"].as_str().unwrap();
        let elicit_id = elicit.records[0]["id"].as_str().unwrap();

        let out = session.finish_turn(&json!({ "stopReason": "cancelled" }));
        assert_eq!(out.abandoned.len(), 2);
        assert_eq!(
            out.records,
            vec![
                json!({ "type": "extension_ui_response", "id": perm_id, "cancelled": true }),
                json!({ "type": "extension_ui_response", "id": elicit_id, "cancelled": true }),
                json!({ "type": "agent_aborted" }),
            ]
        );
        assert_eq!(out.abandoned[0].cancelled_answer(), cancelled_permission_answer());
        assert_eq!(out.abandoned[1].cancelled_answer(), cancelled_elicitation_answer());

        // Case 2: self.aborted == true even if stopReason is "end_turn".
        let mut aborted_session = Session::new(AGY_DEFAULT.to_owned());
        aborted_session.turn_active = true;
        aborted_session.aborted = true;
        let elicit2 = server_request(
            &mut aborted_session,
            RequestId::String("e2".to_owned()),
            "elicitation/create",
            &json!({
                "mode": "form",
                "requestedSchema": {
                    "type": "object",
                    "properties": { "q1": { "type": "string", "title": "Name" } }
                }
            }),
        );
        let elicit2_id = elicit2.records[0]["id"].as_str().unwrap();
        let aborted_out = aborted_session.finish_turn(&json!({ "stopReason": "end_turn" }));
        assert_eq!(
            aborted_out.records,
            vec![
                json!({ "type": "extension_ui_response", "id": elicit2_id, "cancelled": true }),
                json!({ "type": "agent_aborted" }),
            ]
        );

        // Case 3: fail_turn also emits extension_ui_response alongside agent_failed.
        let mut failing_session = Session::new(AGY_DEFAULT.to_owned());
        failing_session.turn_active = true;
        let perm2 = server_request(
            &mut failing_session,
            RequestId::Number(2),
            "session/request_permission",
            &json!({
                "options": [{ "optionId": "allow-1", "name": "Allow once", "kind": "allow_once" }]
            }),
        );
        let perm2_id = perm2.records[0]["id"].as_str().unwrap();
        let failed_out = failing_session.fail_turn("stream broke");
        assert_eq!(failed_out.abandoned.len(), 1);
        assert_eq!(
            failed_out.records,
            vec![
                json!({ "type": "extension_ui_response", "id": perm2_id, "cancelled": true }),
                json!({ "type": "agent_failed", "error": "stream broke" }),
            ]
        );
    }

    #[test]
    fn distinguishes_non_normal_stop_reasons() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());

        let max_tokens = session.finish_turn(&json!({ "stopReason": "max_tokens" }));
        assert_eq!(
            max_tokens.records,
            vec![
                json!({
                    "type": "notice",
                    "text": "Antigravity stopped because the output reached the token limit.",
                }),
                json!({ "type": "agent_settled" }),
            ]
        );

        let max_requests = session.finish_turn(&json!({ "stopReason": "max_turn_requests" }));
        assert_eq!(
            max_requests.records,
            vec![
                json!({
                    "type": "notice",
                    "text": "Antigravity stopped because the turn reached its request limit.",
                }),
                json!({ "type": "agent_settled" }),
            ]
        );

        let refusal = session.finish_turn(&json!({ "stopReason": "refusal" }));
        assert_eq!(
            refusal.records,
            vec![json!({
                "type": "agent_failed",
                "error": "Antigravity refused to complete this turn",
            })]
        );

        let unknown = session.finish_turn(&json!({ "stopReason": "content_filter" }));
        assert_eq!(
            unknown.records,
            vec![
                json!({
                    "type": "notice",
                    "text": "Antigravity ended the turn (content_filter).",
                }),
                json!({ "type": "agent_settled" }),
            ]
        );

        let complete_notif = notification(&mut session, "elicitation/complete", &json!({}));
        assert!(complete_notif.records.is_empty());
    }

    #[test]
    fn multi_select_allows_whitespace_before_comma() {
        let options = vec![
            ElicitationOption {
                const_value: "1".to_owned(),
                label: "Red".to_owned(),
                description: None,
            },
            ElicitationOption {
                const_value: "2".to_owned(),
                label: "Blue".to_owned(),
                description: None,
            },
        ];
        assert_eq!(
            parse_multi_select_answer("Red , Blue", &options),
            (vec!["1".to_owned(), "2".to_owned()], None)
        );
    }

    #[test]
    fn translates_session_info_update_and_deduplicates_title() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        assert!(session.state_value().get("sessionName").is_none());

        let first = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "session_info_update",
                    "title": "  Create and edit hello.txt  "
                }
            }),
        );
        assert_eq!(first.records.len(), 1);
        assert_eq!(first.records[0]["type"], json!("response"));
        assert_eq!(first.records[0]["command"], json!("get_state"));
        assert_eq!(
            first.records[0]["data"]["sessionName"],
            json!("Create and edit hello.txt")
        );

        let repeat = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "session_info_update",
                    "title": "Create and edit hello.txt"
                }
            }),
        );
        assert!(repeat.records.is_empty());

        let blank = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "session_info_update",
                    "title": "   "
                }
            }),
        );
        assert!(blank.records.is_empty());
    }

    #[test]
    fn emits_tool_execution_update_for_late_raw_input_diff_and_terminal() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let start = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-edit-diff",
                    "kind": "edit",
                    "title": "Edit hello.txt",
                    "status": "pending"
                }
            }),
        );
        assert_eq!(start.records[0]["type"], json!("tool_execution_start"));
        assert_eq!(start.records[0]["toolName"], json!("edit"));
        assert_eq!(start.records[0]["args"], json!({}));

        let end = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "tc-edit-diff",
                    "status": "completed",
                    "content": [
                        {
                            "type": "diff",
                            "path": "/repo/hello.txt",
                            "oldText": "hi",
                            "newText": "hello"
                        },
                        {
                            "type": "terminal",
                            "terminalId": "term-7"
                        }
                    ]
                }
            }),
        );
        assert_eq!(end.records.len(), 2);
        assert_eq!(
            end.records[0],
            json!({
                "type": "tool_execution_update",
                "toolCallId": "tc-edit-diff",
                "args": {
                    "path": "/repo/hello.txt",
                    "oldText": "hi",
                    "newText": "hello"
                }
            })
        );
        assert_eq!(end.records[1]["type"], json!("tool_execution_end"));
        assert_eq!(
            end.records[1]["result"]["content"][0]["text"],
            json!("modified /repo/hello.txt\nterminal term-7")
        );

        let write_diff = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-write-diff",
                    "name": "write_file",
                    "status": "completed",
                    "content": [
                        {
                            "type": "diff",
                            "path": "/repo/new.txt",
                            "newText": "brand new"
                        }
                    ]
                }
            }),
        );
        assert_eq!(write_diff.records[0]["toolName"], json!("write"));
        assert_eq!(
            write_diff.records[0]["args"],
            json!({
                "path": "/repo/new.txt",
                "content": "brand new"
            })
        );
    }

    #[test]
    fn preserves_image_resource_and_resource_link_blocks_in_agent_message_chunk() {
        let mut session = Session::new(AGY_DEFAULT.to_owned());
        let _ = session.start_turn("Show assets", &[]);

        let out = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": [
                        { "type": "resource", "resource": { "text": "Inline notes\n" } },
                        { "type": "resource_link", "name": "Spec", "uri": "file:///repo/spec.md" },
                        { "type": "image", "data": "AAEC", "mimeType": "image/png" }
                    ]
                }
            }),
        );
        assert_eq!(
            out.records[0]["assistantMessageEvent"]["delta"],
            json!("Inline notes\n[Spec](file:///repo/spec.md)")
        );

        let settled = session.finish_turn(&json!({ "stopReason": "end_turn" }));
        assert_eq!(
            settled.records[0],
            json!({
                "type": "message_end",
                "message": {
                    "role": "assistant",
                    "content": [
                        { "type": "text", "text": "Inline notes\n[Spec](file:///repo/spec.md)" },
                        { "type": "image", "data": "AAEC", "mimeType": "image/png" }
                    ]
                }
            })
        );

        // Image-only chunk emits no text_delta but still flushes an image block.
        let _ = session.start_turn("Image only", &[]);
        let img_only = notification(
            &mut session,
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "type": "image", "data": "AQID", "mimeType": "image/webp" }
                }
            }),
        );
        assert!(img_only.records.is_empty());
        let img_settled = session.finish_turn(&json!({ "stopReason": "end_turn" }));
        assert_eq!(
            img_settled.records[0]["message"]["content"],
            json!([{ "type": "image", "data": "AQID", "mimeType": "image/webp" }])
        );
    }
}
