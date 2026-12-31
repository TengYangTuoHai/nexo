//! What one Codex thread says, in the records the daemon's fold already reads.
//!
//! Codex streams a turn as item lifecycles: a message starts and deltas arrive,
//! a command starts and finishes, reasoning arrives beside both, and the turn ends
//! with a status. None of that is the daemon's vocabulary, so this module turns it
//! into `agent_start`, `message_update`, `message_end`, `tool_execution_start`,
//! `tool_execution_end`, `agent_settled`, `agent_failed`, `usage_update`,
//! `extension_ui_request` and the response records a command answers with.
//!
//! Two of Codex's shapes need care:
//!
//! * **Tool calls are items, not message content.** The fold's assistant
//!   `message_end` takes its content from the record, so this module accumulates a
//!   reasoning item and the calls it asked for as one step, then closes that step
//!   when the next item or the reply begins. Each step keeps its own Think row
//!   instead of every reasoning chain of a turn collapsing into one.
//! * **A turn can end without a message.** A step that only called a tool, or only
//!   reasoned, still leaves a draft open; the close of the turn flushes those
//!   blocks as one assistant message so the transcript does not lose them at the
//!   end of the run.
//!
//! Every function here is pure over a session's state and one frame, which is what
//! lets the tests drive them without a host.

use super::host::DISPLAY_NAME;
use super::jsonrpc::RequestId;
use crate::dialogs::{ALLOW_LABEL, DENY_LABEL};
use nexo_proto::entities::{CODEX_WORKSPACE_WRITE, WorkModeOption};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};

/// How much of a tool's output a row keeps.
pub const TOOL_OUTPUT_CHARS: usize = 16_000;

/// One model as the picker draws it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelRow {
    pub provider: String,
    pub id: String,
    pub name: String,
    pub efforts: Vec<String>,
}

impl ModelRow {
    /// The row as the wire carries it.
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

/// What a session has learned about itself.
#[derive(Debug, Default)]
pub struct Session {
    pub thread_id: String,
    pub title: Option<String>,
    pub model: Option<ModelRow>,
    pub effort: Option<String>,
    /// The provider the thread reported. Catalog rows are attributed to it so the
    /// picker marks the running model as current.
    pub provider: String,
    catalog: Vec<ModelRow>,
    /// The sandbox/approval pairing the row names.
    pub work_mode: String,
    /// The turn that is running, if one is.
    pub turn: Option<Turn>,
    /// The host unloaded this thread; the transport still owns detach cleanup.
    pub closed: bool,
    /// A turn request is in flight; a prompt that arrives now joins the queue
    /// rather than racing a second `turn/start`.
    pub starting_turn: bool,
    /// Orders turn-start responses against later starts from the queue worker.
    start_generation: u64,
    /// The daemon asked for the interruption. Its answer already closed the run,
    /// so the turn's completion must not re-label it.
    pub aborted: bool,
    /// Prompts waiting for the running turn to end. The queue is this session's:
    /// app-server 0.169 has no client-facing queue methods.
    pub queue: VecDeque<QueuedPrompt>,
    next_queue: u64,
    /// The ids of the user items already shown.
    user_items: HashSet<String>,
    /// Which reasoning item already streamed, and whether it was the summary or
    /// the raw text. The first kind an item sends wins, so the two do not double.
    reasoning: HashMap<String, &'static str>,
    /// The reasoning item whose deltas are being written into the last thinking
    /// block of `blocks`.
    reasoning_item: Option<String>,
    /// The assistant step being accumulated, in the order Codex produced it: a
    /// reasoning item, then the calls it asked for. A new reasoning item or the
    /// reply closes the step, so each Think row keeps the calls that followed it.
    blocks: Vec<StepBlock>,
    /// Output of the tools that are running, by item id, for the end record.
    tools: HashMap<String, ToolItem>,
    /// Spawned Codex subagents tracked across collab tool calls and activity
    /// notifications, keyed by the `spawn_agent` tool call id.
    subagents: HashMap<String, CodexSubagent>,
    /// Child Codex thread id -> `spawn_agent` tool call id.
    subagent_by_thread: HashMap<String, String>,
    /// Decisions the server is waiting on, by the dialog id a client was shown.
    questions: HashMap<String, Question>,
    next_question: u64,
    pub meter: Meter,
}

/// One block of the assistant step Codex is streaming.
#[derive(Debug, Clone)]
enum StepBlock {
    Thinking(String),
    ToolCall(Value),
}

impl StepBlock {
    fn into_value(self) -> Value {
        match self {
            StepBlock::Thinking(thinking) => {
                json!({ "type": "thinking", "thinking": thinking })
            }
            StepBlock::ToolCall(call) => call,
        }
    }
}

/// One turn in flight.
#[derive(Debug, Clone)]
pub struct Turn {
    pub id: String,
}

/// A prompt this session holds for the next turn.
#[derive(Debug, Clone)]
pub struct QueuedPrompt {
    pub id: String,
    pub text: String,
    pub images: Vec<Value>,
}

#[derive(Debug)]
struct ToolItem {
    output: String,
}

#[derive(Debug, Clone, Default)]
struct CodexSubagent {
    thread_id: Option<String>,
    role: String,
    model: Option<String>,
    effort: Option<String>,
    prompt: Option<String>,
    status: &'static str,
    activity: Option<String>,
    steps: Vec<Value>,
}

impl CodexSubagent {
    fn details(&self) -> Value {
        let mut info = serde_json::Map::new();
        if let Some(id) = &self.thread_id
            && !id.is_empty()
        {
            info.insert("id".to_owned(), json!(id));
        }
        info.insert("role".to_owned(), json!(self.role));
        info.insert("kind".to_owned(), json!("codex"));
        if let Some(model) = &self.model {
            info.insert("model".to_owned(), json!(model));
        }
        if let Some(effort) = &self.effort {
            info.insert("effort".to_owned(), json!(effort));
        }
        if let Some(prompt) = &self.prompt {
            info.insert("prompt".to_owned(), json!(prompt));
        }
        info.insert(
            "status".to_owned(),
            json!(if self.status.is_empty() { "running" } else { self.status }),
        );
        info.insert("background".to_owned(), json!(true));
        if let Some(activity) = &self.activity
            && !activity.is_empty()
        {
            info.insert("activity".to_owned(), json!(activity));
        }
        if !self.steps.is_empty() {
            info.insert("steps".to_owned(), Value::Array(self.steps.clone()));
        }
        json!({ "subagent": Value::Object(info) })
    }
}

/// What one notification produced.
#[derive(Debug, Default)]
pub struct Translated {
    pub records: Vec<Value>,
    /// A server request the daemon cannot show, and the answer to send it.
    pub answer: Option<(RequestId, Value)>,
    /// A server request this build does not understand; the host gets an error.
    pub refuse: Option<(RequestId, String)>,
    /// Questions the turn ended with. The transport declines them so the host is
    /// not left waiting on a decision nobody will make.
    pub abandoned: Vec<Question>,
    /// The turn just ended; the session's worker should start the next queued one.
    pub turn_finished: bool,
}

/// Why a dialog is open, which decides the answer's shape.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuestionKind {
    Command,
    FileChange,
    LegacyExec,
    LegacyPatch,
    UserInput,
}

/// One question the server is blocked on.
#[derive(Debug, Clone)]
pub struct Question {
    pub rpc_id: RequestId,
    pub kind: QuestionKind,
    /// The question a `requestUserInput` answer is keyed by.
    pub question_id: Option<String>,
}

/// What the session has spent, as Codex's meter reports it.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Meter {
    pub context_used: Option<u64>,
    pub context_size: Option<u64>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cache_read_tokens: Option<u64>,
    pub cache_write_tokens: Option<u64>,
}

impl Meter {
    fn is_empty(&self) -> bool {
        self.context_used.is_none()
            && self.context_size.is_none()
            && self.input_tokens.is_none()
            && self.output_tokens.is_none()
            && self.cache_read_tokens.is_none()
            && self.cache_write_tokens.is_none()
    }
}

impl Session {
    /// A session that has not opened its thread yet.
    #[must_use]
    pub fn new(work_mode: String) -> Session {
        Session {
            work_mode,
            ..Session::default()
        }
    }
    /// Takes on the thread a start or resume answer named.
    pub fn adopt_thread(&mut self, response: &Value) {
        let thread = &response["thread"];
        if let Some(id) = thread.get("id").and_then(Value::as_str) {
            self.thread_id = id.to_owned();
        }
        if let Some(name) = thread
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.trim().is_empty())
        {
            self.title = Some(name.to_owned());
        }
        if let Some(provider) = response
            .get("modelProvider")
            .and_then(Value::as_str)
            .filter(|provider| !provider.is_empty())
        {
            self.provider = provider.to_owned();
        }
        if let Some(model) = response
            .get("model")
            .and_then(Value::as_str)
            .filter(|model| !model.is_empty())
        {
            let name = thread
                .get("model")
                .and_then(Value::as_str)
                .filter(|model| !model.is_empty())
                .unwrap_or(model);
            self.model = Some(ModelRow {
                provider: if self.provider.is_empty() {
                    "codex".to_owned()
                } else {
                    self.provider.clone()
                },
                id: model.to_owned(),
                name: name.to_owned(),
                efforts: self
                    .catalog
                    .iter()
                    .find(|row| row.id == model)
                    .map(|row| row.efforts.clone())
                    .unwrap_or_default(),
            });
        }
        if let Some(effort) = response
            .get("reasoningEffort")
            .and_then(Value::as_str)
            .filter(|effort| !effort.is_empty())
        {
            self.effort = Some(effort.to_owned());
        }
    }

    /// The model as the row names it.
    #[must_use]
    pub fn model_value(&self) -> Value {
        match &self.model {
            Some(model) => json!({
                "provider": model.provider,
                "id": model.id,
                "name": model.name,
            }),
            None => Value::Null,
        }
    }

    /// Every route the catalog offers, flattened for the picker.
    #[must_use]
    pub fn models(&self) -> Vec<Value> {
        self.catalog.iter().map(ModelRow::value).collect()
    }

    /// The efforts the current route declares.
    #[must_use]
    pub fn efforts(&self) -> Vec<String> {
        self.model
            .as_ref()
            .map(|current| {
                self.catalog
                    .iter()
                    .find(|row| row.id == current.id)
                    .map(|row| row.efforts.clone())
                    .unwrap_or_default()
            })
            .unwrap_or_default()
    }

    /// Takes on the host's catalog for this thread.
    pub fn adopt_catalog(&mut self, rows: Vec<Value>) {
        self.catalog = rows
            .iter()
            .filter_map(|row| {
                Some(ModelRow {
                    provider: row
                        .get("provider")
                        .and_then(Value::as_str)
                        .filter(|provider| !provider.is_empty())?
                        .to_owned(),
                    id: row.get("id").and_then(Value::as_str)?.to_owned(),
                    name: row
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or_else(|| row.get("id").and_then(Value::as_str).unwrap_or(""))
                        .to_owned(),
                    efforts: row
                        .get("levels")
                        .and_then(Value::as_array)
                        .map(|levels| {
                            levels
                                .iter()
                                .filter_map(Value::as_str)
                                .map(str::to_owned)
                                .collect()
                        })
                        .unwrap_or_default(),
                })
            })
            .collect();
        // A route initially names itself; the catalog knows what a person reads.
        if let Some(current) = &mut self.model
            && let Some(row) = self.catalog.iter().find(|row| row.id == current.id)
        {
            current.name = row.name.clone();
            current.efforts = row.efforts.clone();
            current.provider = row.provider.clone();
            self.provider = row.provider.clone();
        }
    }

    /// The state the fold needs about this session.
    #[must_use]
    pub fn state_value(&self) -> Value {
        let mut value = json!({
            "sessionId": self.thread_id,
            "sessionFile": Value::Null,
            "model": self.model_value(),
            "thinkingLevel": self.effort,
        });
        if let Some(title) = &self.title {
            value["sessionName"] = json!(title);
        }
        value
    }

    /// The work modes a Codex thread offers.
    #[must_use]
    pub fn work_modes(&self) -> Vec<WorkModeOption> {
        WorkModeOption::codex_catalog()
    }

    /// Takes the mode the next turn starts with. A running or starting turn was
    /// sent its sandbox/approval pair already, so it keeps that pair; the value
    /// read by the next `turn/start` is this one. A change made mid-turn is
    /// therefore recorded rather than refused.
    pub fn set_work_mode(&mut self, mode: &str) -> Value {
        if !self.work_modes().iter().any(|option| option.id == mode) {
            return json!({
                "success": false,
                "error": format!("Codex has no work mode called {mode}"),
            });
        }
        self.work_mode = mode.to_owned();
        json!({ "success": true })
    }

    /// One catalog row by model id.
    pub fn catalog_row(&self, id: &str) -> Option<&ModelRow> {
        self.catalog.iter().find(|row| row.id == id)
    }

    /// The provider to attribute a row to when nothing better is known.
    #[must_use]
    pub fn provider_or_codex(&self) -> String {
        if self.provider.is_empty() {
            "codex".to_owned()
        } else {
            self.provider.clone()
        }
    }

    /// Reserves one turn start before its request leaves the session lock.
    pub fn begin_turn_start(&mut self) -> u64 {
        self.start_generation += 1;
        self.starting_turn = true;
        self.start_generation
    }

    /// Uses the acknowledgement only while no lifecycle event has already supplied
    /// its answer. A completed turn or a later queued start owns the state now.
    pub fn finish_turn_start(&mut self, generation: u64, response: &Value) {
        if generation != self.start_generation || self.closed {
            return;
        }
        if std::mem::replace(&mut self.starting_turn, false)
            && self.turn.is_none()
            && let Some(id) = response["turn"]["id"].as_str()
        {
            self.turn = Some(Turn { id: id.to_owned() });
        }
    }

    pub fn fail_turn_start(&mut self, generation: u64) {
        if generation == self.start_generation {
            self.starting_turn = false;
        }
    }

    /// Adds one prompt with its images to the follow-up queue.
    pub fn enqueue_with(&mut self, text: &str, images: &[Value]) -> Value {
        self.next_queue += 1;
        let id = format!("codex-q{}", self.next_queue);
        self.queue.push_back(QueuedPrompt {
            id,
            text: text.to_owned(),
            images: images.to_vec(),
        });
        self.queue_record()
    }

    /// The queue as the fold's one queue event.
    #[must_use]
    pub fn queue_record(&self) -> Value {
        json!({
            "type": "queue_update",
            "steering": [],
            "followUp": self.staging(),
        })
    }

    fn staging(&self) -> Vec<Value> {
        self.queue
            .iter()
            .map(|prompt| json!({ "id": prompt.id, "text": prompt.text }))
            .collect()
    }

    /// Removes the next prompt that should run, if any.
    pub fn dequeue(&mut self) -> Option<QueuedPrompt> {
        self.queue.pop_front()
    }

    /// Drops every queued prompt.
    pub fn clear_queue(&mut self) -> Value {
        self.queue.clear();
        self.queue_record()
    }

    /// Removes the decision a dialog id was showing.
    pub fn take_question(&mut self, dialog_id: &str) -> Option<Question> {
        self.questions.remove(dialog_id)
    }

    /// Ends every open question, returning them so the transport can tell the
    /// server nobody is answering. The fold clears its dialogs from the records
    /// the caller emits.
    pub fn cancel_all_questions(&mut self) -> Vec<Question> {
        self.questions
            .drain()
            .map(|(_, question)| question)
            .collect()
    }

    /// The dialog id showing one JSON-RPC request, if any.
    fn dialog_for(&self, rpc_id: &RequestId) -> Option<String> {
        self.questions
            .iter()
            .find(|(_, question)| &question.rpc_id == rpc_id)
            .map(|(dialog, _)| dialog.clone())
    }

    /// Ends every open question, so the fold clears the dialog it is showing, and
    /// returns them so the transport can tell the server nobody is answering.
    fn cancel_questions(&mut self, records: &mut Vec<Value>) -> Vec<Question> {
        let questions: Vec<(String, Question)> = self.questions.drain().collect();
        for (dialog, _) in &questions {
            records.push(json!({
                "type": "extension_ui_response",
                "id": dialog,
                "cancelled": true,
            }));
        }
        questions
            .into_iter()
            .map(|(_, question)| question)
            .collect()
    }
}

/// One notification from the host.
pub fn notification(state: &mut Session, method: &str, params: &Value) -> Translated {
    let mut out = Translated::default();
    match method {
        "turn/started" => {
            let id = params["turn"]["id"].as_str().unwrap_or("").to_owned();
            state.turn = Some(Turn { id });
            state.starting_turn = false;
            state.aborted = false;
            out.records.push(json!({ "type": "agent_start" }));
        }
        "turn/completed" => {
            flush_blocks(state, &mut out.records);
            state.turn = None;
            state.starting_turn = false;
            out.abandoned = state.cancel_questions(&mut out.records);
            match params["turn"]["status"].as_str().unwrap_or("completed") {
                "completed" => out.records.push(json!({ "type": "agent_settled" })),
                "interrupted" => {
                    settle_open_subagents(state, "cancelled", &mut out.records);
                    // The abort answer already closed the run as cancelled; a
                    // settle here would overwrite that with completed.
                    if !state.aborted {
                        out.records.push(json!({
                            "type": "agent_failed",
                            "error": "the turn was interrupted",
                        }));
                    }
                }
                _ => {
                    settle_open_subagents(state, "failed", &mut out.records);
                    let message = params["turn"]["error"]["message"]
                        .as_str()
                        .filter(|message| !message.is_empty())
                        .unwrap_or("Codex failed this turn");
                    out.records
                        .push(json!({ "type": "agent_failed", "error": message }));
                }
            }
            state.aborted = false;
            // Item ids are scoped to one turn; keeping them for the session's life
            // would grow three maps with every turn a person runs.
            state.reasoning.clear();
            state.user_items.clear();
            state.tools.clear();
            out.turn_finished = true;
        }
        "item/started" => item_started(state, params, &mut out.records),
        "item/completed" => item_completed(state, params, &mut out.records),
        "turn/plan/updated" => {
            if let Some(plan) = params["plan"].as_array() {
                let todos: Vec<Value> = plan
                    .iter()
                    .filter_map(|step| {
                        let content = step.get("step").and_then(Value::as_str)?.trim();
                        if content.is_empty() {
                            return None;
                        }
                        let status = match step.get("status").and_then(Value::as_str).unwrap_or("pending") {
                            "completed" => "completed",
                            "inProgress" | "in_progress" => "in_progress",
                            _ => "pending",
                        };
                        Some(json!({ "content": content, "status": status }))
                    })
                    .collect();
                out.records.push(json!({ "type": "todos_update", "todos": todos }));
            }
        }
        "item/agentMessage/delta" => {
            if let Some(delta) = params["delta"].as_str().filter(|text| !text.is_empty()) {
                out.records.push(text_delta(delta));
            }
        }
        "item/reasoning/summaryTextDelta" => reasoning_delta(state, params, &mut out.records, true),
        "item/reasoning/textDelta" => reasoning_delta(state, params, &mut out.records, false),
        "item/commandExecution/outputDelta" | "item/fileChange/outputDelta" => {
            let Some(item_id) = params["itemId"].as_str() else {
                return out;
            };
            if let Some(delta) = params["delta"].as_str()
                && let Some(tool) = state.tools.get_mut(item_id)
            {
                push_bounded(&mut tool.output, delta, TOOL_OUTPUT_CHARS);
            }
        }
        "thread/tokenUsage/updated" => {
            let usage = &params["tokenUsage"];
            let total = &usage["total"];
            let input = total["inputTokens"].as_u64();
            let cached = total["cachedInputTokens"].as_u64();
            /* Codex's `inputTokens` is OpenAI's inclusive prompt count: the
             * cached tokens are already inside it, while the daemon's
             * `inputTokens` is the uncached part. Leaving them in bills the
             * cached tokens twice and halves the cache share. */
            state.meter = Meter {
                context_used: usage["last"]["totalTokens"].as_u64(),
                context_size: usage["modelContextWindow"].as_u64(),
                input_tokens: input.map(|input| input.saturating_sub(cached.unwrap_or(0))),
                output_tokens: total["outputTokens"].as_u64(),
                cache_read_tokens: cached,
                cache_write_tokens: total["cacheWriteInputTokens"].as_u64(),
            };
            if !state.meter.is_empty() {
                out.records.push(usage_record(state));
            }
        }
        "thread/name/updated" => {
            if let Some(name) = params["threadName"]
                .as_str()
                .filter(|name| !name.trim().is_empty())
            {
                state.title = Some(name.to_owned());
                out.records.push(state_record(state));
            }
        }
        "thread/settings/updated" => {
            let settings = &params["threadSettings"];
            if let Some(model) = settings["model"].as_str().filter(|model| !model.is_empty()) {
                let provider = settings["modelProvider"]
                    .as_str()
                    .filter(|provider| !provider.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| state.provider.clone());
                let (name, efforts) = state
                    .catalog
                    .iter()
                    .find(|row| row.id == model)
                    .map(|row| (row.name.clone(), row.efforts.clone()))
                    .unwrap_or_else(|| (model.to_owned(), Vec::new()));
                state.model = Some(ModelRow {
                    provider: provider.clone(),
                    id: model.to_owned(),
                    name,
                    efforts,
                });
                state.provider = provider;
            }
            if let Some(effort) = settings["effort"]
                .as_str()
                .filter(|effort| !effort.is_empty())
            {
                state.effort = Some(effort.to_owned());
            }
            out.records.push(state_record(state));
        }
        "thread/closed" => return closed(state, "Codex unloaded this thread"),
        "serverRequest/resolved" => {
            if let Some(id) = RequestId::from_value(&params["requestId"])
                && let Some(dialog) = state.dialog_for(&id)
            {
                state.questions.remove(&dialog);
                out.records.push(json!({
                    "type": "extension_ui_response",
                    "id": dialog,
                    "cancelled": true,
                }));
            }
        }
        "error" => {
            let message = params["message"]
                .as_str()
                .or_else(|| params["error"].as_str())
                .unwrap_or("Codex reported an error");
            out.records
                .push(json!({ "type": "bridge_error", "error": message }));
        }
        _ => {}
    }
    out
}

/// A server request: an approval, a question, or something this build cannot run.
pub fn server_request(
    state: &mut Session,
    id: RequestId,
    method: &str,
    params: &Value,
) -> Translated {
    let mut out = Translated::default();
    match method {
        "item/commandExecution/requestApproval" => {
            let command = params["command"]
                .as_str()
                .filter(|command| !command.trim().is_empty())
                .map(str::to_owned)
                .or_else(|| {
                    params["reason"]
                        .as_str()
                        .filter(|reason| !reason.trim().is_empty())
                        .map(str::to_owned)
                })
                .unwrap_or_else(|| "Codex wants to run a command".to_owned());
            open_question(
                state,
                id,
                QuestionKind::Command,
                None,
                "Allow this command?",
                &command,
                &mut out.records,
            );
        }
        "item/fileChange/requestApproval" => {
            let message = params["reason"]
                .as_str()
                .filter(|reason| !reason.trim().is_empty())
                .unwrap_or("Codex wants to change files in this workspace");
            open_question(
                state,
                id,
                QuestionKind::FileChange,
                None,
                "Allow these file changes?",
                message,
                &mut out.records,
            );
        }
        "execCommandApproval" => {
            let command = params["command"]
                .as_array()
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<&str>>()
                        .join(" ")
                })
                .filter(|command| !command.trim().is_empty())
                .unwrap_or_else(|| "Codex wants to run a command".to_owned());
            open_question(
                state,
                id,
                QuestionKind::LegacyExec,
                None,
                "Allow this command?",
                &command,
                &mut out.records,
            );
        }
        "applyPatchApproval" => {
            let message = params["reason"]
                .as_str()
                .filter(|reason| !reason.trim().is_empty())
                .unwrap_or("Codex wants to change files in this workspace");
            open_question(
                state,
                id,
                QuestionKind::LegacyPatch,
                None,
                "Allow these file changes?",
                message,
                &mut out.records,
            );
        }
        "item/tool/requestUserInput" => {
            let questions = params["questions"].as_array().cloned().unwrap_or_default();
            match questions.as_slice() {
                [question] => {
                    let options: Vec<String> = question["options"]
                        .as_array()
                        .map(|options| {
                            options
                                .iter()
                                .filter_map(|option| option["label"].as_str())
                                .map(str::to_owned)
                                .collect()
                        })
                        .unwrap_or_default();
                    if options.is_empty() {
                        out.records.push(json!({
                            "type": "bridge_error",
                            "error": format!(
                                "{} asked a question this build has no field for: {}",
                                DISPLAY_NAME,
                                question["question"].as_str().unwrap_or("a question"),
                            ),
                        }));
                        out.answer = Some((id, json!({ "answers": {} })));
                    } else {
                        let question_id = question["id"].as_str().map(str::to_owned);
                        let message = question["question"]
                            .as_str()
                            .filter(|text| !text.trim().is_empty())
                            .unwrap_or("Codex needs an answer");
                        open_question(
                            state,
                            id,
                            QuestionKind::UserInput,
                            question_id,
                            "Codex is asking",
                            message,
                            &mut out.records,
                        );
                        if let Some(record) = out.records.last_mut() {
                            record["options"] = json!(options);
                        }
                    }
                }
                _ => {
                    out.records.push(json!({
                        "type": "bridge_error",
                        "error": format!(
                            "{} asked {} questions at once; this build can show one",
                            DISPLAY_NAME,
                            questions.len(),
                        ),
                    }));
                    out.answer = Some((id, json!({ "answers": {} })));
                }
            }
        }
        _ => {
            out.refuse = Some((id, "this build does not run that request".to_owned()));
        }
    }
    out
}

/// The host stopped, or the thread was unloaded.
pub fn closed(state: &mut Session, reason: &str) -> Translated {
    state.closed = true;
    let mut out = Translated::default();
    flush_blocks(state, &mut out.records);
    settle_open_subagents(state, "cancelled", &mut out.records);
    state.turn = None;
    state.starting_turn = false;
    state.queue.clear();
    out.records.push(json!({
        "type": "queue_update",
        "steering": [],
        "followUp": [],
    }));
    out.abandoned = state.cancel_questions(&mut out.records);
    out.records.push(json!({
        "type": "process_exit",        "epoch": "",
        "reason": reason,
        "stopped": false,
    }));
    out
}

/// The `/permission` control's ids, as Codex pairs a sandbox with an approval
/// policy. One place owns the mapping, so startup, a mode change and the answer to
/// a work-mode read cannot disagree.
#[must_use]
pub fn sandbox_for(mode: &str) -> (&'static str, &'static str) {
    match mode {
        "read-only" => ("read-only", "never"),
        "danger-full-access" => ("danger-full-access", "never"),
        _ => (CODEX_WORKSPACE_WRITE, "on-request"),
    }
}

/// The answer to an approval, in the shape the method that asked expects.
#[must_use]
pub fn approval_answer(question: &Question, allowed: bool) -> Value {
    match question.kind {
        QuestionKind::Command | QuestionKind::FileChange => {
            json!({ "decision": if allowed { "accept" } else { "decline" } })
        }
        QuestionKind::LegacyExec | QuestionKind::LegacyPatch => {
            if allowed {
                json!({ "decision": "approved" })
            } else {
                json!({ "decision": { "denied": { "rejection": "Denied by the user" } } })
            }
        }
        QuestionKind::UserInput => {
            // Reaching here without a label means the question was cancelled; an
            // empty answer is the shape that lets Codex continue.
            json!({ "answers": {} })
        }
    }
}

/// The answer to a user-input question, keyed by the question's own id.
#[must_use]
pub fn user_input_answer(question: &Question, value: &str) -> Value {
    match &question.question_id {
        Some(id) => json!({ "answers": { id: { "answers": [value] } } }),
        None => json!({ "answers": {} }),
    }
}

fn open_question(
    state: &mut Session,
    id: RequestId,
    kind: QuestionKind,
    question_id: Option<String>,
    title: &str,
    message: &str,
    records: &mut Vec<Value>,
) {
    state.next_question += 1;
    let dialog = format!("codex-q{}", state.next_question);
    state.questions.insert(
        dialog.clone(),
        Question {
            rpc_id: id,
            kind,
            question_id,
        },
    );
    records.push(json!({
        "type": "extension_ui_request",
        "id": dialog,
        "method": "select",
        "title": title,
        "message": message,
        "options": [ALLOW_LABEL, DENY_LABEL],
    }));
}

fn item_started(state: &mut Session, params: &Value, records: &mut Vec<Value>) {
    let item = &params["item"];
    let Some(id) = item.get("id").and_then(Value::as_str) else {
        return;
    };
    match item["type"].as_str().unwrap_or("") {
        "reasoning" => {
            records.push(json!({
                "type": "message_update",
                "assistantMessageEvent": { "type": "thinking_start" },
            }));
        }
        "userMessage" => {
            if !state.user_items.insert(id.to_owned()) {
                return;
            }
            let text = user_text(&item["content"]);
            if text.trim().is_empty() {
                return;
            }
            if handle_subagent_notifications(state, &text, records) {
                return;
            }
            records.push(json!({
                "type": "message_end",
                "message": { "role": "user", "content": [{ "type": "text", "text": text }] },
            }));
        }
        "agentMessage" => {
            // The reply stands outside the step that produced it. Closing the
            // step before the first text delta is what keeps the prose after the
            // thinking and calls it followed, instead of inside their group.
            flush_blocks(state, records);
        }
        "commandExecution" => {
            let command = item["command"].as_str().unwrap_or("");
            let cwd = item["cwd"].as_str().unwrap_or("");
            let args = json!({ "command": command, "cwd": cwd });
            start_tool(records, id, "bash", args.clone());
            state.blocks.push(StepBlock::ToolCall(json!({
                "type": "toolCall",
                "id": id,
                "name": "bash",
                "arguments": args,
            })));
            state.tools.insert(
                id.to_owned(),
                ToolItem {
                    output: String::new(),
                },
            );
        }
        "fileChange" => {
            let changes = item["changes"].clone();
            let args = json!({ "changes": changes });
            start_tool(records, id, "edit", args.clone());
            state.blocks.push(StepBlock::ToolCall(json!({
                "type": "toolCall",
                "id": id,
                "name": "edit",
                "arguments": args,
            })));
            state.tools.insert(
                id.to_owned(),
                ToolItem {
                    output: String::new(),
                },
            );
        }
        "mcpToolCall" => {
            let name = format!(
                "{}:{}",
                item["server"].as_str().unwrap_or("mcp"),
                item["tool"].as_str().unwrap_or("tool"),
            );
            let args = item["arguments"].clone();
            start_tool(records, id, &name, args.clone());
            state.blocks.push(StepBlock::ToolCall(json!({
                "type": "toolCall",
                "id": id,
                "name": name,
                "arguments": args,
            })));
            state.tools.insert(
                id.to_owned(),
                ToolItem {
                    output: String::new(),
                },
            );
        }
        "collabAgentToolCall" => {
            collab_tool_started(state, id, item, records);
        }
        "subAgentActivity" => {
            subagent_activity_event(state, item, records);
        }
        _ => {}
    }
}

fn item_completed(state: &mut Session, params: &Value, records: &mut Vec<Value>) {
    let item = &params["item"];
    // A compaction names no tool and has no result to settle: it is the whole
    // report the app server gives, so it becomes a record before the id guard
    // every other item needs.
    if item["type"].as_str() == Some("contextCompaction") {
        records.push(json!({
            "type": "compaction",
            "summary": "",
            "items": Value::Null,
            "tokensBefore": Value::Null,
        }));
        return;
    }
    let Some(id) = item.get("id").and_then(Value::as_str) else {
        return;
    };
    match item["type"].as_str().unwrap_or("") {
        "reasoning" => {
            let mut thinking = String::new();
            for part in item["summary"]
                .as_array()
                .into_iter()
                .flatten()
                .chain(item["content"].as_array().into_iter().flatten())
            {
                let text = part
                    .get("text")
                    .and_then(Value::as_str)
                    .or_else(|| part.as_str())
                    .unwrap_or("");
                if !text.is_empty() {
                    if !thinking.is_empty() {
                        thinking.push('\n');
                    }
                    thinking.push_str(text);
                }
            }
            // The item's own text is the authority on the block just ended,
            // streamed or not: a delta-reconstructed copy is a rough estimate.
            if !thinking.trim().is_empty() {
                records.push(json!({
                    "type": "message_update",
                    "assistantMessageEvent": { "type": "thinking_end", "content": thinking },
                }));
            }
            if state.reasoning.contains_key(id) {
                return;
            }
            // Some app-server versions deliver the whole reasoning item only on
            // completion, without a delta notification. Preserve its summaries
            // and raw content as one step instead of dropping the item.
            if !thinking.trim().is_empty() {
                flush_blocks(state, records);
                state.blocks.push(StepBlock::Thinking(thinking));
                state.reasoning.insert(id.to_owned(), "completed");
            }
        }
        "agentMessage" => {
            let text = item["text"].as_str().unwrap_or("");
            // Deltas can arrive without an `item/started` frame on older hosts;
            // close any step still open so the reply is never mixed with it.
            flush_blocks(state, records);
            if text.trim().is_empty() {
                return;
            }
            records.push(json!({
                "type": "message_end",
                "message": {
                    "role": "assistant",
                    "content": [{ "type": "text", "text": text }],
                },
            }));
        }
        "commandExecution" | "fileChange" | "mcpToolCall" => {
            let Some(tool) = state.tools.remove(id) else {
                return;
            };
            let status = item["status"].as_str().unwrap_or("completed");
            let failed = matches!(status, "failed" | "declined");
            let mut output = tool.output;
            let summary = match item["type"].as_str().unwrap_or("") {
                "commandExecution" => match item["aggregatedOutput"]
                    .as_str()
                    .filter(|output| !output.is_empty())
                {
                    Some(aggregate) => {
                        output.clear();
                        Some(aggregate.to_owned())
                    }
                    None if output.is_empty() => {
                        item["exitCode"].as_i64().map(|code| format!("exit {code}"))
                    }
                    None => None,
                },
                "fileChange" => Some(file_changes_text(&item["changes"])),
                _ => item["result"]
                    .as_str()
                    .map(str::to_owned)
                    .or_else(|| {
                        (!item["result"].is_null())
                            .then(|| serde_json::to_string(&item["result"]).ok())
                            .flatten()
                    })
                    .or_else(|| item["error"]["message"].as_str().map(str::to_owned)),
            };
            if let Some(summary) = summary.filter(|summary| !summary.is_empty()) {
                push_bounded(&mut output, &summary, TOOL_OUTPUT_CHARS);
            }
            records.push(json!({
                "type": "tool_execution_end",
                "toolCallId": id,
                "isError": failed,
                "result": {
                    "content": [{ "type": "text", "text": output }],
                },
            }));
        }
        "collabAgentToolCall" => {
            collab_tool_completed(state, id, item, records);
        }
        "subAgentActivity" => {
            subagent_activity_event(state, item, records);
        }
        _ => {}
    }
}

fn collab_tool_name(tool: &str) -> &'static str {
    match tool {
        "spawnAgent" => "spawn_agent",
        "sendInput" => "send_input",
        "resumeAgent" => "resume_agent",
        "wait" => "wait_agent",
        "closeAgent" => "close_agent",
        "sendMessage" => "send_message",
        "followupTask" => "followup_task",
        "interruptAgent" => "interrupt_agent",
        "listAgents" => "list_agents",
        _ => "collab_agent",
    }
}

fn collab_status_word(status: &str) -> &'static str {
    match status {
        "pendingInit" | "running" => "running",
        "completed" => "completed",
        "errored" => "failed",
        "interrupted" | "shutdown" | "notFound" => "cancelled",
        _ => "running",
    }
}

fn collab_first_line(text: &str) -> String {
    let line = text.trim().lines().next().unwrap_or("").trim();
    let chars: Vec<char> = line.chars().collect();
    if chars.len() > 80 {
        let mut s: String = chars[..79].iter().collect();
        s.push('…');
        s
    } else {
        line.to_owned()
    }
}

fn collab_args(item: &Value) -> Value {
    let mut map = serde_json::Map::new();
    if let Some(prompt) = item.get("prompt").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
        map.insert("prompt".to_owned(), json!(prompt));
        map.insert("description".to_owned(), json!(collab_first_line(prompt)));
    }
    if let Some(model) = item.get("model").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
        map.insert("model".to_owned(), json!(model));
    }
    if let Some(effort) = item
        .get("reasoningEffort")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    {
        map.insert("reasoningEffort".to_owned(), json!(effort));
    }
    if let Some(receivers) = item.get("receiverThreadIds").and_then(Value::as_array)
        && !receivers.is_empty()
    {
        map.insert("receiverThreadIds".to_owned(), Value::Array(receivers.clone()));
    }
    Value::Object(map)
}

fn collab_tool_started(state: &mut Session, id: &str, item: &Value, records: &mut Vec<Value>) {
    let raw_tool = item.get("tool").and_then(Value::as_str).unwrap_or("");
    let name = collab_tool_name(raw_tool);
    let args = collab_args(item);
    let mut start = json!({
        "type": "tool_execution_start",
        "toolCallId": id,
        "toolName": name,
        "args": args,
    });
    if raw_tool == "spawnAgent" {
        let prompt = item
            .get("prompt")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let role = prompt
            .as_deref()
            .map(collab_first_line)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Codex subagent".to_owned());
        let sub = CodexSubagent {
            thread_id: item
                .get("receiverThreadIds")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(Value::as_str)
                .map(str::to_owned),
            role,
            model: item
                .get("model")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
            effort: item
                .get("reasoningEffort")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
            prompt,
            status: "running",
            activity: None,
            steps: Vec::new(),
        };
        if let Some(tid) = &sub.thread_id {
            state.subagent_by_thread.insert(tid.clone(), id.to_owned());
        }
        start["details"] = sub.details();
        state.subagents.insert(id.to_owned(), sub);
    }
    records.push(start);
    state.blocks.push(StepBlock::ToolCall(json!({
        "type": "toolCall",
        "id": id,
        "name": name,
        "arguments": args,
    })));
    state.tools.insert(
        id.to_owned(),
        ToolItem {
            output: String::new(),
        },
    );
}

fn collab_tool_completed(state: &mut Session, id: &str, item: &Value, records: &mut Vec<Value>) {
    let raw_tool = item.get("tool").and_then(Value::as_str).unwrap_or("");
    let name = collab_tool_name(raw_tool);
    if !state.tools.contains_key(id) {
        collab_tool_started(state, id, item, records);
    }
    let _ = state.tools.remove(id);
    let status = item.get("status").and_then(Value::as_str).unwrap_or("completed");
    let failed = matches!(status, "failed" | "interrupted");
    let receivers: Vec<String> = item
        .get("receiverThreadIds")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let states_map = item.get("agentsStates").and_then(Value::as_object);

    if raw_tool == "spawnAgent" {
        for tid in &receivers {
            state.subagent_by_thread.insert(tid.clone(), id.to_owned());
        }
        let mut details = Value::Null;
        let mut output_lines = Vec::new();
        if let Some(sub) = state.subagents.get_mut(id) {
            if sub.thread_id.is_none()
                && let Some(first) = receivers.first()
            {
                sub.thread_id = Some(first.clone());
            }
            if failed {
                sub.status = if status == "interrupted" { "cancelled" } else { "failed" };
            } else if let Some(map) = states_map {
                let mut any_running = false;
                let mut resolved_status = "running";
                for (tid, st) in map {
                    let s = st.get("status").and_then(Value::as_str).unwrap_or("running");
                    let mapped = collab_status_word(s);
                    if mapped == "running" {
                        any_running = true;
                    } else {
                        resolved_status = mapped;
                    }
                    if let Some(msg) = st.get("message").and_then(Value::as_str).filter(|m| !m.trim().is_empty()) {
                        output_lines.push(msg.trim().to_owned());
                        sub.steps.push(json!({ "kind": "text", "text": msg.trim() }));
                    } else {
                        output_lines.push(format!("{tid}: {s}"));
                    }
                }
                sub.status = if any_running || map.is_empty() {
                    "running"
                } else {
                    resolved_status
                };
            } else {
                sub.status = "running";
            }
            details = sub.details();
        }
        if output_lines.is_empty() && !receivers.is_empty() {
            output_lines.push(format!("Agent {}", receivers.join(", ")));
        }
        records.push(json!({
            "type": "tool_execution_end",
            "toolCallId": id,
            "isError": failed,
            "result": {
                "content": [{ "type": "text", "text": output_lines.join("\n") }],
                "details": details,
            },
        }));
        return;
    }

    // Non-spawn collab tool (`wait`, `closeAgent`, `sendInput`, `resumeAgent`, …):
    // propagate updated agent states back onto the originating `spawn_agent` call.
    let mut summary_lines = Vec::new();
    let mut affected_calls: Vec<String> = Vec::new();
    if let Some(map) = states_map {
        for (tid, st) in map {
            let raw_st = st.get("status").and_then(Value::as_str).unwrap_or("running");
            let mapped = collab_status_word(raw_st);
            let msg = st
                .get("message")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|m| !m.is_empty());
            match msg {
                Some(m) => summary_lines.push(format!("{raw_st}: {m}")),
                None => summary_lines.push(format!("{tid}: {raw_st}")),
            }
            if let Some(spawn_id) = state.subagent_by_thread.get(tid).cloned()
                && let Some(sub) = state.subagents.get_mut(&spawn_id)
            {
                sub.status = mapped;
                if let Some(m) = msg {
                    sub.steps.push(json!({ "kind": "text", "text": m }));
                    if mapped == "running" {
                        sub.activity = Some(collab_first_line(m));
                    } else {
                        sub.activity = None;
                    }
                } else if mapped != "running" {
                    sub.activity = None;
                }
                if !affected_calls.contains(&spawn_id) {
                    affected_calls.push(spawn_id);
                }
            }
        }
    } else if matches!(raw_tool, "closeAgent" | "interruptAgent") {
        for tid in &receivers {
            if let Some(spawn_id) = state.subagent_by_thread.get(tid).cloned()
                && let Some(sub) = state.subagents.get_mut(&spawn_id)
            {
                sub.status = "cancelled";
                sub.activity = None;
                if !affected_calls.contains(&spawn_id) {
                    affected_calls.push(spawn_id);
                }
            }
        }
    } else if matches!(raw_tool, "sendInput" | "resumeAgent" | "followupTask") && !failed {
        for tid in &receivers {
            if let Some(spawn_id) = state.subagent_by_thread.get(tid).cloned()
                && let Some(sub) = state.subagents.get_mut(&spawn_id)
            {
                sub.status = "running";
                if !affected_calls.contains(&spawn_id) {
                    affected_calls.push(spawn_id);
                }
            }
        }
    }

    for spawn_id in affected_calls {
        if let Some(sub) = state.subagents.get(&spawn_id) {
            records.push(json!({
                "type": "tool_execution_update",
                "toolCallId": spawn_id,
                "details": sub.details(),
            }));
        }
    }

    let output = if summary_lines.is_empty() {
        format!("{name}: {status}")
    } else {
        summary_lines.join("\n")
    };
    records.push(json!({
        "type": "tool_execution_end",
        "toolCallId": id,
        "isError": failed,
        "result": {
            "content": [{ "type": "text", "text": output }],
        },
    }));
}

fn subagent_activity_event(state: &mut Session, item: &Value, records: &mut Vec<Value>) {
    let Some(agent_thread) = item
        .get("agentThreadId")
        .or_else(|| item.get("threadId"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    else {
        return;
    };
    let kind = item
        .get("kind")
        .or_else(|| item.get("status"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let next_status = match kind {
        "started" | "interacted" => "running",
        "completed" => "completed",
        "interrupted" => "cancelled",
        _ => return,
    };
    let Some(spawn_id) = state.subagent_by_thread.get(agent_thread).cloned() else {
        return;
    };
    if let Some(sub) = state.subagents.get_mut(&spawn_id) {
        if let Some(path) = item
            .get("agentPath")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            && (sub.role.is_empty() || sub.role == "Codex subagent")
        {
            sub.role = path.to_owned();
        }
        if let Some(model) = item
            .get("model")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            sub.model = Some(model.to_owned());
        }
        if let Some(effort) = item
            .get("reasoningEffort")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            sub.effort = Some(effort.to_owned());
        }
        sub.status = next_status;
        if next_status == "running" {
            if let Some(message) = item
                .get("message")
                .or_else(|| item.get("summary"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                sub.activity = Some(collab_first_line(message));
            }
        } else {
            sub.activity = None;
        }
        records.push(json!({
            "type": "tool_execution_update",
            "toolCallId": spawn_id,
            "details": sub.details(),
        }));
    }
}

/// Parses `<subagent_notification>{...}</subagent_notification>` envelopes Codex
/// injects as synthetic user messages, updating the originating subagent call
/// instead of showing raw XML as a user prompt.
fn handle_subagent_notifications(state: &mut Session, text: &str, records: &mut Vec<Value>) -> bool {
    let trimmed = text.trim();
    if !trimmed.starts_with("<subagent_notification>") || !trimmed.ends_with("</subagent_notification>") {
        return false;
    }
    let mut rest = trimmed;
    let mut matched = false;
    while let Some(start) = rest.find("<subagent_notification>") {
        let after = &rest[start + "<subagent_notification>".len()..];
        let Some(end) = after.find("</subagent_notification>") else {
            break;
        };
        let body = after[..end].trim();
        rest = &after[end + "</subagent_notification>".len()..];
        matched = true;
        let Ok(payload) = serde_json::from_str::<Value>(body) else {
            continue;
        };
        let Some(agent_id) = payload
            .get("agent_id")
            .or_else(|| payload.get("agentId"))
            .or_else(|| payload.get("thread_id"))
            .and_then(Value::as_str)
        else {
            continue;
        };
        let Some(spawn_id) = state.subagent_by_thread.get(agent_id).cloned() else {
            continue;
        };
        let status_val = payload.get("status").unwrap_or(&Value::Null);
        let (next_status, msg) = match status_val {
            Value::String(s) => (collab_status_word(s), None),
            Value::Object(map) => {
                if let Some((k, v)) = map.iter().next() {
                    let text = v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
                    (collab_status_word(k), text)
                } else {
                    ("completed", None)
                }
            }
            _ => ("completed", None),
        };
        if let Some(sub) = state.subagents.get_mut(&spawn_id) {
            sub.status = next_status;
            if let Some(m) = &msg {
                sub.steps.push(json!({ "kind": "text", "text": m }));
            }
            if next_status != "running" {
                sub.activity = None;
            }
            let mut update = json!({
                "type": "tool_execution_update",
                "toolCallId": spawn_id,
                "details": sub.details(),
            });
            if let Some(m) = msg {
                update["output"] = json!(m);
            }
            records.push(update);
        }
    }
    matched
}

fn settle_open_subagents(state: &mut Session, status: &'static str, records: &mut Vec<Value>) {
    let open: Vec<String> = state
        .subagents
        .iter()
        .filter(|(_, sub)| sub.status == "running")
        .map(|(id, _)| id.clone())
        .collect();
    for id in open {
        if let Some(sub) = state.subagents.get_mut(&id) {
            sub.status = status;
            sub.activity = None;
            records.push(json!({
                "type": "tool_execution_update",
                "toolCallId": id,
                "details": sub.details(),
            }));
        }
    }
}

fn start_tool(records: &mut Vec<Value>, id: &str, name: &str, args: Value) {
    records.push(json!({
        "type": "tool_execution_start",
        "toolCallId": id,
        "toolName": name,
        "args": args,
    }));
}

fn reasoning_delta(state: &mut Session, params: &Value, records: &mut Vec<Value>, summary: bool) {
    let Some(item_id) = params["itemId"].as_str() else {
        return;
    };
    let Some(delta) = params["delta"].as_str().filter(|text| !text.is_empty()) else {
        return;
    };
    let source = if summary { "summary" } else { "text" };
    match state.reasoning.get(item_id) {
        Some(seen) if *seen != source => return,
        Some(_) => {}
        None => {
            state.reasoning.insert(item_id.to_owned(), source);
        }
    }
    /* A reasoning item is its own step. Closing the previous one here is what
     * keeps a turn's chains apart: the next item's deltas open a new Think row
     * instead of rewriting the row that already holds this item's calls. */
    let continues = state.reasoning_item.as_deref() == Some(item_id)
        && matches!(state.blocks.last(), Some(StepBlock::Thinking(_)));
    if !continues {
        flush_blocks(state, records);
        state.blocks.push(StepBlock::Thinking(String::new()));
        state.reasoning_item = Some(item_id.to_owned());
    }
    if let Some(StepBlock::Thinking(thinking)) = state.blocks.last_mut() {
        thinking.push_str(delta);
    }
    records.push(json!({
        "type": "message_update",
        "assistantMessageEvent": { "type": "thinking_delta", "delta": delta },
    }));
}

fn text_delta(delta: &str) -> Value {
    json!({
        "type": "message_update",
        "assistantMessageEvent": { "type": "text_delta", "delta": delta },
    })
}

/// Closes an open draft with the blocks a turn accumulated but no message carried.
fn flush_blocks(state: &mut Session, records: &mut Vec<Value>) {
    state.reasoning_item = None;
    if state.blocks.is_empty() {
        return;
    }
    let content: Vec<Value> = state.blocks.drain(..).map(StepBlock::into_value).collect();
    records.push(json!({
        "type": "message_end",
        "message": { "role": "assistant", "content": content },
    }));
}

fn usage_record(state: &Session) -> Value {
    json!({
        "type": "usage_update",
        "contextUsed": state.meter.context_used,
        "contextSize": state.meter.context_size,
        "inputTokens": state.meter.input_tokens,
        "outputTokens": state.meter.output_tokens,
        "cacheReadTokens": state.meter.cache_read_tokens,
        "cacheWriteTokens": state.meter.cache_write_tokens,
    })
}

fn state_record(state: &Session) -> Value {
    json!({
        "type": "response",
        "command": "get_state",
        "success": true,
        "data": state.state_value(),
    })
}

fn user_text(content: &Value) -> String {
    content
        .as_array()
        .map(|parts| {
            parts
                .iter()
                .filter(|part| part["type"].as_str() == Some("text"))
                .filter_map(|part| part["text"].as_str())
                .collect::<Vec<&str>>()
                .join("")
        })
        .unwrap_or_default()
}

fn file_changes_text(changes: &Value) -> String {
    changes
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    let path = row["path"].as_str()?;
                    let kind = row["kind"]
                        .as_str()
                        .or_else(|| row["type"].as_str())
                        .unwrap_or("changed");
                    Some(format!("{kind} {path}"))
                })
                .collect::<Vec<String>>()
                .join("\n")
        })
        .unwrap_or_default()
}

fn push_bounded(buffer: &mut String, text: &str, limit: usize) {
    if limit == 0 {
        buffer.clear();
        return;
    }
    if text.len() >= limit {
        let start = text.ceil_char_boundary(text.len() - limit);
        buffer.clear();
        buffer.push_str(&text[start..]);
        return;
    }
    buffer.push_str(text);
    if buffer.len() > limit {
        let start = buffer.ceil_char_boundary(buffer.len() - limit);
        buffer.drain(..start);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> Session {
        Session {
            thread_id: "t1".to_owned(),
            provider: "p".to_owned(),
            work_mode: CODEX_WORKSPACE_WRITE.to_owned(),
            ..Session::default()
        }
    }

    #[test]
    fn a_context_compaction_item_becomes_the_marker_record() {
        let mut state = session();
        let completed = notification(
            &mut state,
            "item/completed",
            &json!({ "item": { "id": "compaction-1", "type": "contextCompaction" } }),
        );
        assert_eq!(
            completed.records,
            vec![json!({
                "type": "compaction",
                "summary": "",
                "items": Value::Null,
                "tokensBefore": Value::Null,
            })]
        );
    }

    #[test]
    fn a_turn_starts_and_settles_from_its_own_events() {
        let mut state = session();
        let started = notification(
            &mut state,
            "turn/started",
            &json!({ "turn": { "id": "turn-1" } }),
        );
        assert_eq!(started.records, vec![json!({ "type": "agent_start" })]);
        assert_eq!(
            state.turn.as_ref().map(|turn| turn.id.as_str()),
            Some("turn-1")
        );

        let completed = notification(
            &mut state,
            "turn/completed",
            &json!({ "turn": { "id": "turn-1", "status": "completed" } }),
        );
        assert_eq!(completed.records, vec![json!({ "type": "agent_settled" })]);
        assert!(completed.turn_finished);
    }

    #[test]
    fn a_late_start_answer_cannot_replace_a_completed_turn_or_a_newer_start() {
        let mut state = session();
        let first = state.begin_turn_start();
        notification(
            &mut state,
            "turn/started",
            &json!({ "turn": { "id": "first" } }),
        );
        notification(
            &mut state,
            "turn/completed",
            &json!({ "turn": { "id": "first", "status": "completed" } }),
        );
        state.finish_turn_start(first, &json!({ "turn": { "id": "first" } }));
        assert!(state.turn.is_none());

        let next = state.begin_turn_start();
        state.finish_turn_start(first, &json!({ "turn": { "id": "first" } }));
        assert!(state.starting_turn);
        assert!(state.turn.is_none());
        state.finish_turn_start(next, &json!({ "turn": { "id": "next" } }));
        assert_eq!(state.turn.as_ref().unwrap().id, "next");
        assert!(!state.starting_turn);
    }

    #[test]
    fn a_failed_turn_carries_codexs_reason() {
        let mut state = session();
        let completed = notification(
            &mut state,
            "turn/completed",
            &json!({
                "turn": {
                    "status": "failed",
                    "error": { "message": "the provider refused" }
                }
            }),
        );
        assert_eq!(
            completed.records[0],
            json!({ "type": "agent_failed", "error": "the provider refused" })
        );
    }

    #[test]
    fn an_aborted_turns_completion_does_not_relabel_the_run() {
        let mut state = session();
        state.aborted = true;
        let completed = notification(
            &mut state,
            "turn/completed",
            &json!({ "turn": { "status": "interrupted" } }),
        );
        assert!(completed.records.is_empty());
        assert!(!state.aborted);
    }

    #[test]
    fn an_external_interruption_is_reported_as_failed() {
        let mut state = session();
        let completed = notification(
            &mut state,
            "turn/completed",
            &json!({ "turn": { "status": "interrupted" } }),
        );
        assert_eq!(
            completed.records[0],
            json!({ "type": "agent_failed", "error": "the turn was interrupted" })
        );
    }

    #[test]
    fn an_idle_session_can_change_its_work_mode() {
        let mut state = session();
        assert_eq!(state.set_work_mode("read-only")["success"], true);
        assert_eq!(state.work_mode, "read-only");
        assert_eq!(state.set_work_mode("danger-full-access")["success"], true);
        assert_eq!(state.work_mode, "danger-full-access");
    }

    #[test]
    fn a_starting_turn_records_the_next_mode_without_losing_its_start() {
        let mut state = session();
        state.begin_turn_start();
        assert_eq!(state.set_work_mode("read-only")["success"], true);
        assert_eq!(state.work_mode, "read-only");
        assert!(state.starting_turn);
        assert_eq!(state.set_work_mode(CODEX_WORKSPACE_WRITE)["success"], true);
    }

    #[test]
    fn an_active_turn_records_the_next_mode() {
        let mut state = session();
        notification(
            &mut state,
            "turn/started",
            &json!({ "turn": { "id": "active" } }),
        );
        assert_eq!(state.set_work_mode("danger-full-access")["success"], true);
        assert_eq!(state.work_mode, "danger-full-access");
        notification(
            &mut state,
            "turn/completed",
            &json!({ "turn": { "id": "active", "status": "completed" } }),
        );
        assert_eq!(state.set_work_mode("read-only")["success"], true);
        assert_eq!(state.work_mode, "read-only");
    }

    fn completed_command_output(deltas: &[&str], aggregate: Option<&str>, exit_code: i64) -> Value {
        let mut state = session();
        notification(
            &mut state,
            "item/started",
            &json!({
                "item": { "type": "commandExecution", "id": "command", "command": "printf output", "cwd": "/tmp" },
            }),
        );
        for delta in deltas {
            notification(
                &mut state,
                "item/commandExecution/outputDelta",
                &json!({
                    "itemId": "command", "delta": delta,
                }),
            );
        }
        let completed = notification(
            &mut state,
            "item/completed",
            &json!({
                "item": { "type": "commandExecution", "id": "command", "status": "completed",
                    "aggregatedOutput": aggregate, "exitCode": exit_code },
            }),
        );
        assert_eq!(completed.records.len(), 1);
        assert_eq!(completed.records[0]["type"], "tool_execution_end");
        completed.records[0]["result"]["content"][0]["text"].clone()
    }

    #[test]
    fn a_commands_complete_output_replaces_its_streamed_parts() {
        assert_eq!(
            completed_command_output(&["first\n", "second\n"], Some("first\nsecond\nfinal\n"), 0),
            "first\nsecond\nfinal\n"
        );
    }

    #[test]
    fn command_deltas_survive_without_an_aggregate_and_do_not_append_an_exit_code() {
        assert_eq!(
            completed_command_output(&["first\n", "second\n"], None, 7),
            "first\nsecond\n"
        );
    }

    #[test]
    fn a_command_with_no_output_reports_its_exit_code() {
        assert_eq!(completed_command_output(&[], None, 7), "exit 7");
    }

    #[test]
    fn a_reply_closes_the_call_step_that_preceded_it() {
        let mut state = session();
        notification(
            &mut state,
            "item/started",
            &json!({
                "item": {
                    "type": "commandExecution",
                    "id": "call-1",
                    "command": "ls",
                    "cwd": "/tmp",
                    "status": "inProgress"
                }
            }),
        );
        let completed = notification(
            &mut state,
            "item/completed",
            &json!({
                "item": {
                    "type": "agentMessage",
                    "id": "msg-1",
                    "text": "done"
                }
            }),
        );
        assert_eq!(completed.records.len(), 2);
        let content = &completed.records[0]["message"]["content"];
        assert_eq!(content[0]["type"], json!("toolCall"));
        assert_eq!(content[0]["id"], json!("call-1"));
        assert_eq!(
            completed.records[1]["message"]["content"],
            json!([{ "type": "text", "text": "done" }])
        );
    }

    #[test]
    fn a_tool_only_turn_flushes_its_call_at_the_end() {
        let mut state = session();
        notification(
            &mut state,
            "item/started",
            &json!({
                "item": {
                    "type": "commandExecution",
                    "id": "call-1",
                    "command": "ls",
                    "cwd": "/tmp",
                    "status": "inProgress"
                }
            }),
        );
        let completed = notification(
            &mut state,
            "turn/completed",
            &json!({ "turn": { "status": "completed" } }),
        );
        assert_eq!(completed.records[0]["type"], json!("message_end"));
        assert_eq!(
            completed.records[0]["message"]["content"][0]["type"],
            json!("toolCall")
        );
        assert_eq!(completed.records[1], json!({ "type": "agent_settled" }));
    }

    #[test]
    fn reasoning_streams_once_whichever_form_arrives_first() {
        let mut state = session();
        notification(
            &mut state,
            "item/reasoning/summaryTextDelta",
            &json!({ "itemId": "r1", "delta": "thinking" }),
        );
        notification(
            &mut state,
            "item/reasoning/textDelta",
            &json!({ "itemId": "r1", "delta": "raw" }),
        );
        let completed = notification(
            &mut state,
            "turn/completed",
            &json!({ "turn": { "status": "completed" } }),
        );
        assert_eq!(
            completed.records[0]["message"]["content"][0],
            json!({ "type": "thinking", "thinking": "thinking" })
        );
    }

    #[test]
    fn an_empty_delta_does_not_hide_a_later_reasoning_source() {
        let mut state = session();
        notification(
            &mut state,
            "item/reasoning/textDelta",
            &json!({ "itemId": "r1", "delta": "" }),
        );
        let streamed = notification(
            &mut state,
            "item/reasoning/summaryTextDelta",
            &json!({ "itemId": "r1", "delta": "summary" }),
        );
        assert_eq!(
            streamed.records[0]["assistantMessageEvent"]["delta"],
            json!("summary")
        );
    }

    #[test]
    fn a_reasoning_block_start_and_completion_are_the_block_boundary() {
        let mut state = session();
        let started = notification(
            &mut state,
            "item/started",
            &json!({ "item": { "type": "reasoning", "id": "r1" } }),
        );
        assert_eq!(started.records.len(), 1);
        assert_eq!(started.records[0]["assistantMessageEvent"]["type"], json!("thinking_start"));

        notification(
            &mut state,
            "item/reasoning/summaryTextDelta",
            &json!({ "itemId": "r1", "delta": "looked" }),
        );

        let completed = notification(
            &mut state,
            "item/completed",
            &json!({
                "item": {
                    "type": "reasoning",
                    "id": "r1",
                    "summary": [{"type": "summary_text", "text": "looked"}],
                }
            }),
        );
        let end = completed.records.iter().find(|record| record["assistantMessageEvent"]["type"] == json!("thinking_end")).expect("thinking_end");
        assert_eq!(end["assistantMessageEvent"]["content"], json!("looked"));
    }

    #[test]
    fn reasoning_completed_payload_becomes_a_thinking_step() {
        let mut state = session();
        let completed = notification(
            &mut state,
            "item/completed",
            &json!({
                "item": {
                    "type": "reasoning",
                    "id": "r1",
                    "summary": [{"type": "summary_text", "text": "First line."}],
                    "content": [{"type": "input_text", "text": "Second line."}]
                }
            }),
        );
        assert_eq!(completed.records.len(), 1);
        assert_eq!(completed.records[0]["type"], json!("message_update"));
        assert_eq!(completed.records[0]["assistantMessageEvent"]["type"], json!("thinking_end"));
        assert_eq!(completed.records[0]["assistantMessageEvent"]["content"], json!("First line.\nSecond line."));

        let settled = notification(
            &mut state,
            "turn/completed",
            &json!({ "turn": { "status": "completed" } }),
        );
        assert_eq!(
            settled.records[0]["message"]["content"],
            json!([{ "type": "thinking", "thinking": "First line.\nSecond line." }])
        );
    }

    #[test]
    fn each_reasoning_item_keeps_its_step_and_the_reply_is_its_own() {
        let mut state = session();
        let first = notification(
            &mut state,
            "item/reasoning/summaryTextDelta",
            &json!({ "itemId": "r1", "delta": "look" }),
        );
        assert_eq!(first.records[0]["type"], json!("message_update"));

        for (id, command) in [("call-1", "ls"), ("call-2", "pwd")] {
            notification(
                &mut state,
                "item/started",
                &json!({
                    "item": {
                        "type": "commandExecution",
                        "id": id,
                        "command": command,
                        "cwd": "/tmp",
                    }
                }),
            );
        }

        let second = notification(
            &mut state,
            "item/reasoning/summaryTextDelta",
            &json!({ "itemId": "r2", "delta": "look again" }),
        );
        assert_eq!(second.records.len(), 2);
        assert_eq!(second.records[0]["type"], json!("message_end"));
        assert_eq!(
            second.records[0]["message"]["content"],
            json!([
                { "type": "thinking", "thinking": "look" },
                { "type": "toolCall", "id": "call-1", "name": "bash",
                    "arguments": { "command": "ls", "cwd": "/tmp" } },
                { "type": "toolCall", "id": "call-2", "name": "bash",
                    "arguments": { "command": "pwd", "cwd": "/tmp" } }
            ])
        );
        assert_eq!(second.records[1]["type"], json!("message_update"));

        let reply_started = notification(
            &mut state,
            "item/started",
            &json!({ "item": { "type": "agentMessage", "id": "msg-1", "text": "" } }),
        );
        assert_eq!(
            reply_started.records[0]["message"]["content"],
            json!([{ "type": "thinking", "thinking": "look again" }])
        );

        let reply = notification(
            &mut state,
            "item/completed",
            &json!({ "item": { "type": "agentMessage", "id": "msg-1", "text": "done" } }),
        );
        assert_eq!(
            reply.records[0]["message"]["content"],
            json!([{ "type": "text", "text": "done" }])
        );
    }

    #[test]
    fn a_user_item_is_shown_once() {
        let mut state = session();
        let params = json!({
            "item": {
                "type": "userMessage",
                "id": "u1",
                "content": [{ "type": "text", "text": "hello" }]
            }
        });
        let first = notification(&mut state, "item/started", &params);
        let second = notification(&mut state, "item/started", &params);
        assert_eq!(first.records.len(), 1);
        assert!(second.records.is_empty());
    }

    #[test]
    fn an_approval_becomes_a_select_dialog_and_keeps_its_rpc_id() {
        let mut state = session();
        let out = server_request(
            &mut state,
            RequestId::Number(7),
            "item/commandExecution/requestApproval",
            &json!({ "threadId": "t1", "command": "rm -rf /tmp/x" }),
        );
        assert_eq!(out.records[0]["type"], json!("extension_ui_request"));
        assert_eq!(out.records[0]["options"], json!([ALLOW_LABEL, DENY_LABEL]));
        let dialog = out.records[0]["id"].as_str().expect("a dialog id");
        let question = state.take_question(dialog).expect("a question");
        assert_eq!(question.rpc_id, RequestId::Number(7));
        assert_eq!(
            approval_answer(&question, true),
            json!({ "decision": "accept" })
        );
        assert_eq!(
            approval_answer(&question, false),
            json!({ "decision": "decline" })
        );
    }

    #[test]
    fn a_turn_end_declines_the_question_it_abandons() {
        let mut state = session();
        server_request(
            &mut state,
            RequestId::Number(8),
            "item/commandExecution/requestApproval",
            &json!({ "threadId": "t1", "command": "ls" }),
        );
        let completed = notification(
            &mut state,
            "turn/completed",
            &json!({ "turn": { "status": "completed" } }),
        );
        assert_eq!(completed.abandoned.len(), 1);
        assert!(
            completed
                .records
                .iter()
                .any(|record| record["type"] == json!("extension_ui_response")
                    && record["cancelled"] == json!(true))
        );
    }

    #[test]
    fn a_legacy_approval_uses_the_legacy_decision_shape() {
        let mut state = session();
        let out = server_request(
            &mut state,
            RequestId::String("a".to_owned()),
            "execCommandApproval",
            &json!({ "conversationId": "t1", "command": ["ls", "-la"] }),
        );
        let dialog = out.records[0]["id"].as_str().expect("a dialog id");
        let question = state.take_question(dialog).expect("a question");
        assert_eq!(
            approval_answer(&question, false)["decision"]["denied"]["rejection"],
            json!("Denied by the user")
        );
    }

    #[test]
    fn an_unsupported_request_is_answered_rather_than_left_blocking() {
        let mut state = session();
        let out = server_request(
            &mut state,
            RequestId::Number(3),
            "item/tool/call",
            &json!({ "threadId": "t1" }),
        );
        assert!(out.refuse.is_some());
        assert!(out.records.is_empty());
    }

    #[test]
    fn usage_is_one_row_with_the_figures_codex_reports() {
        let mut state = session();
        let out = notification(
            &mut state,
            "thread/tokenUsage/updated",
            &json!({
                "tokenUsage": {
                    "last": { "totalTokens": 1200 },
                    "total": {
                        "inputTokens": 9000,
                        "outputTokens": 300,
                        "cachedInputTokens": 4000,
                        "cacheWriteInputTokens": 0
                    },
                    "modelContextWindow": 200000
                }
            }),
        );
        assert_eq!(out.records[0]["type"], json!("usage_update"));
        assert_eq!(out.records[0]["contextUsed"], json!(1200));
        assert_eq!(out.records[0]["contextSize"], json!(200000));
        /* The cached share is inside Codex's input total, so the uncached part
         * is 9000 - 4000. */
        assert_eq!(out.records[0]["inputTokens"], json!(5000));
        assert_eq!(out.records[0]["cacheReadTokens"], json!(4000));
    }

    #[test]
    fn a_closed_host_ends_the_stream_and_the_queue() {
        let mut state = session();
        state.enqueue_with("later", &[]);
        let out = closed(&mut state, "the host stopped");
        assert!(
            out.records
                .iter()
                .any(|record| record["type"] == json!("process_exit"))
        );
        assert!(state.queue.is_empty());
    }

    #[test]
    fn the_three_work_modes_pair_a_sandbox_with_an_approval_policy() {
        assert_eq!(sandbox_for("read-only"), ("read-only", "never"));
        assert_eq!(
            sandbox_for("workspace-write"),
            ("workspace-write", "on-request")
        );
        assert_eq!(
            sandbox_for("danger-full-access"),
            ("danger-full-access", "never")
        );
        assert_eq!(
            sandbox_for("something else"),
            ("workspace-write", "on-request")
        );
    }

    #[test]
    fn a_turn_plan_update_becomes_the_threads_todo_list() {
        let mut state = session();
        let out = notification(
            &mut state,
            "turn/plan/updated",
            &json!({
                "threadId": "t-1",
                "turnId": "turn-1",
                "explanation": null,
                "plan": [
                    { "step": "Read the parser", "status": "completed" },
                    { "step": "Patch the fold", "status": "inProgress" },
                    { "step": "Run the tests", "status": "pending" },
                ],
            }),
        );
        let record = out
            .records
            .iter()
            .find(|record| record["type"] == json!("todos_update"))
            .expect("a todos update");
        assert_eq!(
            record["todos"],
            json!([
                { "content": "Read the parser", "status": "completed" },
                { "content": "Patch the fold", "status": "in_progress" },
                { "content": "Run the tests", "status": "pending" },
            ])
        );

        let cleared = notification(
            &mut state,
            "turn/plan/updated",
            &json!({ "plan": [] }),
        );
        assert_eq!(cleared.records[0]["type"], json!("todos_update"));
        assert_eq!(cleared.records[0]["todos"], json!([]));
    }

    #[test]
    fn push_bounded_keeps_tail_on_utf8_boundaries() {
        let mut buf = String::new();
        push_bounded(&mut buf, "abc", 6);
        push_bounded(&mut buf, "你好", 6); // 3 + 6 = 9 bytes -> keep last <= 6 bytes ("你好")
        assert_eq!(buf, "你好");
        assert!(buf.len() <= 6);

        push_bounded(&mut buf, "ab你好cd", 5); // "a"(1)+"b"(1)+"你"(3)+"好"(3)+"cd"(2)=10 -> index 5 is '好' -> "好cd" (5 bytes)
        assert_eq!(buf, "好cd");
        assert!(buf.len() <= 5);

        push_bounded(&mut buf, "ab你好cd", 4); // index 6 is inside '好' -> ceil_char_boundary(6) = 8 -> "cd" (2 bytes)
        assert_eq!(buf, "cd");
        assert!(buf.len() <= 4);
    }

    #[test]
    fn collab_spawn_activity_wait_and_notification_update_subagent_details() {
        let mut state = session();
        let started = notification(
            &mut state,
            "item/started",
            &json!({
                "item": {
                    "type": "collabAgentToolCall",
                    "id": "collab-1",
                    "tool": "spawnAgent",
                    "status": "inProgress",
                    "senderThreadId": "t-1",
                    "receiverThreadIds": ["child-t1"],
                    "prompt": "Check parser edge cases",
                    "model": "gpt-5.4",
                    "reasoningEffort": "high",
                    "agentsStates": {
                        "child-t1": { "status": "running", "message": "Starting" }
                    }
                }
            }),
        );
        assert_eq!(started.records[0]["type"], json!("tool_execution_start"));
        assert_eq!(started.records[0]["toolName"], json!("spawn_agent"));
        assert_eq!(
            started.records[0]["details"]["subagent"]["role"],
            json!("Check parser edge cases")
        );
        assert_eq!(
            started.records[0]["details"]["subagent"]["model"],
            json!("gpt-5.4")
        );

        let spawned = notification(
            &mut state,
            "item/completed",
            &json!({
                "item": {
                    "type": "collabAgentToolCall",
                    "id": "collab-1",
                    "tool": "spawnAgent",
                    "status": "completed",
                    "senderThreadId": "t-1",
                    "receiverThreadIds": ["child-t1"],
                    "prompt": "Check parser edge cases",
                    "agentsStates": {
                        "child-t1": { "status": "running", "message": "Scanning files" }
                    }
                }
            }),
        );
        let end = spawned
            .records
            .iter()
            .find(|r| r["type"] == json!("tool_execution_end"))
            .expect("tool_execution_end");
        assert_eq!(
            end["result"]["details"]["subagent"]["status"],
            json!("running")
        );
        assert_eq!(
            end["result"]["details"]["subagent"]["background"],
            json!(true)
        );

        let activity = notification(
            &mut state,
            "item/started",
            &json!({
                "item": {
                    "type": "subAgentActivity",
                    "id": "act-1",
                    "agentThreadId": "child-t1",
                    "kind": "interacted",
                    "model": "gpt-5.4-mini",
                    "reasoningEffort": "medium",
                    "message": "Inspecting translate.rs"
                }
            }),
        );
        assert_eq!(activity.records[0]["type"], json!("tool_execution_update"));
        assert_eq!(activity.records[0]["toolCallId"], json!("collab-1"));
        assert_eq!(
            activity.records[0]["details"]["subagent"]["model"],
            json!("gpt-5.4-mini")
        );
        assert_eq!(
            activity.records[0]["details"]["subagent"]["effort"],
            json!("medium")
        );
        assert_eq!(
            activity.records[0]["details"]["subagent"]["activity"],
            json!("Inspecting translate.rs")
        );

        // Synthetic <subagent_notification> userMessage settles the child instead
        // of polluting the transcript with a fake user bubble.
        let notif = notification(
            &mut state,
            "item/started",
            &json!({
                "item": {
                    "type": "userMessage",
                    "id": "u-notif-1",
                    "content": [{
                        "type": "text",
                        "text": "<subagent_notification>{\"agent_id\":\"child-t1\",\"status\":{\"completed\":\"Found 2 edge cases.\"}}</subagent_notification>"
                    }]
                }
            }),
        );
        assert!(
            !notif.records.iter().any(|r| r["type"] == json!("message_end")),
            "notification must not create a user message"
        );
        assert_eq!(notif.records[0]["type"], json!("tool_execution_update"));
        assert_eq!(notif.records[0]["toolCallId"], json!("collab-1"));
        assert_eq!(
            notif.records[0]["details"]["subagent"]["status"],
            json!("completed")
        );
        assert_eq!(notif.records[0]["output"], json!("Found 2 edge cases."));
    }
}
