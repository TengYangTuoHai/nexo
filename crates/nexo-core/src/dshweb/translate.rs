//! What one Harness session says, in the records the daemon's fold reads.
//!
//! The journal is durable events; the deltas are process-local frames on the same
//! socket. Both land here, and neither is forwarded as it is: the fold above this
//! speaks one vocabulary (`message_update`, `message_end`, `tool_execution_start`,
//! `agent_start`, `extension_ui_request`, `process_exit`), and this module is
//! where Harness's own words become those.
//!
//! Every function here is pure over a session's state and one frame, which is what
//! lets the tests drive them without a host.

use super::host::{self, Sink};
use crate::dialogs::{ALLOW_LABEL, DENY_LABEL};
use nexo_proto::entities::WorkModeOption;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

/// The host's two usage projections, folded into the one row the transcript keeps.
///
/// They arrive as separate keys and can name different moments — the buckets are
/// cumulative for the whole session, the context figures are the latest request —
/// so each is kept as it comes and the row is re-sent whenever either moves.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Meter {
    pub input_tokens: Count,
    pub output_tokens: Count,
    pub cache_read_tokens: Count,
    pub cache_write_tokens: Count,
    /// What the next request's prompt would cost, and the window it would fill.
    pub context_used: Count,
    pub context_size: Count,
}

/// One job as the roster and its output stream describe it together.
///
/// The roster carries the lifecycle and the output stream carries the bytes, so the
/// row is the two folded: a roster frame that changed nothing still keeps the tail
/// that was already read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JobRow {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub status: String,
    pub detail: Option<String>,
    pub started_at: Stamp,
    pub completed_at: Stamp,
    /// The last chunk of what it printed, clipped.
    pub output: String,
}

impl JobRow {
    /// The row as the fold's record.
    fn record(&self) -> Value {
        json!({
            "type": "job_update",
            "id": self.id,
            "label": self.label,
            "kind": self.kind,
            "status": self.status,
            "detail": self.detail,
            "output": if self.output.is_empty() { Value::Null } else { json!(self.output) },
            "startedAt": self.started_at,
            "completedAt": self.completed_at,
        })
    }

    /// Whether a follow stream for it is still worth reading.
    fn is_open(&self) -> bool {
        matches!(self.status.as_str(), "running" | "stopping")
    }
}

/// An epoch-millisecond stamp the roster may or may not have carried.
type Stamp = Option<i64>;

/// How much of a job's output a row keeps. A job is a status line, not a terminal:
/// the tail says what it is doing now.
pub const JOB_OUTPUT_CHARS: usize = 600;
/// How much of a job's output is kept for the panel that opens on it. The whole log
/// lives in the host; this is what a reader can scroll without asking again.
pub const JOB_LOG_CHARS: usize = 16_000;

/// One of the host's slash commands, as it describes itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandRow {
    pub name: String,
    pub description: String,
    /// The host's word for the kind of command, when it has one.
    pub source: Option<String>,
}

/// One tool a `run_code` program dispatched, as the pair of PTC events describes
/// it.
///
/// Harness logs these beside the program rather than in the assistant message:
/// they never enter model context, so a `tool/call` never names them. The row for
/// the program carries them, which is what lets the chain show what the program
/// ran instead of only the program text.
#[derive(Debug, Clone)]
struct PtcCall {
    id: String,
    /// The dispatch that made this call: the program itself, or another sub-call
    /// when one program calls another.
    parent: String,
    name: String,
    arguments: Value,
    /// `running`, `done` or `failed`, in the vocabulary the transcript's call rows
    /// already use.
    state: &'static str,
    output: Option<String>,
    details: Option<Value>,
    started_at: Stamp,
    ended_at: Stamp,
}

impl PtcCall {
    fn record(&self) -> Value {
        json!({
            "id": self.id,
            "parentId": self.parent,
            "name": self.name,
            "arguments": self.arguments,
            "state": self.state,
            "output": self.output,
            "details": self.details,
            "startedAtMs": self.started_at,
            "endedAtMs": self.ended_at,
        })
    }
}

/// How many programs one session tracks sub-calls for at once. A program's
/// sub-calls are dropped when its result lands, so this only bounds a turn that
/// starts programs without settling them.
const PTC_ROOTS_MAX: usize = 32;
/// How much of one sub-call's text a row keeps, the same budget a root call's
/// output has.
const PTC_OUTPUT_CHARS: usize = 2_000;

/// A token figure the host may or may not have reported.
type Count = Option<u64>;

impl Meter {
    /// Whether the host has said anything at all.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.input_tokens.is_none()
            && self.output_tokens.is_none()
            && self.cache_read_tokens.is_none()
            && self.cache_write_tokens.is_none()
            && self.context_used.is_none()
            && self.context_size.is_none()
    }
}

/// One model as the host's catalog names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelRow {
    pub provider: String,
    pub id: String,
    pub name: String,
    /// The efforts this exact route declares, in the host's order.
    pub efforts: Vec<String>,
}

/// One composition the host can build a session from, as its roster describes it.
///
/// A preset is not a permission: it decides which plugins (and so which tools) the
/// session is composed of — `ptc`, for instance, runs tools through `run_code`
/// programs. The ids and any words come from the host.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentPresetRow {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    /// Whether a session that names no preset composes this one.
    pub is_default: bool,
    /// Why this preset cannot compose a session, when the host says.
    pub broken: Option<String>,
}

impl AgentPresetRow {
    #[must_use]
    pub fn value(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "isDefault": self.is_default,
            "broken": self.broken,
        })
    }
}

/// The route a session runs with, until the host names one.
type MaybeModel = Option<ModelRow>;

/// One question of a hosted `user-questions/request`, kept in the shape needed to
/// turn the daemon's one-string answer back into the host's structured answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AskedQuestion {
    pub id: String,
    pub options: Vec<String>,
    pub multi_select: bool,
}

impl AskedQuestion {
    /// The host's answer item for a question the person skipped.
    fn skipped(&self) -> Value {
        json!({ "id": self.id, "selected": [] })
    }

    /// The host's answer item for one question. The daemon's `ask` dialog carries
    /// one string per question, while the host distinguishes a chosen label from
    /// free text and a multi-select carries a list. A string equal to one offered
    /// label is a selection; anything else is the custom answer.
    fn answer(&self, answer: &str) -> Value {
        let (selected, custom) = self.split_answer(answer);
        let mut item = serde_json::Map::new();
        item.insert("id".to_owned(), json!(self.id));
        item.insert("selected".to_owned(), json!(selected));
        if let Some(custom) = custom {
            item.insert("custom".to_owned(), json!(custom));
        }
        Value::Object(item)
    }

    fn split_answer(&self, answer: &str) -> (Vec<String>, Option<String>) {
        if answer.is_empty() {
            return (Vec::new(), None);
        }
        if self.options.is_empty() {
            return (Vec::new(), Some(answer.to_owned()));
        }
        if self.multi_select {
            if let Some(selected) = split_multi_select(answer, &self.options) {
                return (selected, None);
            }
            return (Vec::new(), Some(answer.to_owned()));
        }
        if self.options.iter().any(|option| option == answer) {
            (vec![answer.to_owned()], None)
        } else {
            (Vec::new(), Some(answer.to_owned()))
        }
    }
}

/// Reads the UI's joined multi-select answer back into the labels it chose. The
/// daemon's `ask` answer is one string joined with `, `, and a label may itself
/// contain `, `, so splitting on the delimiter would cut an option in two; match
/// the labels this question actually offered instead.
fn split_multi_select(answer: &str, options: &[String]) -> Option<Vec<String>> {
    fn walk(rest: &str, options: &[&String], chosen: &mut Vec<String>) -> bool {
        if rest.is_empty() {
            return true;
        }
        for option in options {
            if chosen.contains(option) {
                continue;
            }
            let Some(after) = rest.strip_prefix(option.as_str()) else {
                continue;
            };
            if !after.is_empty() && !after.starts_with(", ") {
                continue;
            }
            chosen.push((*option).clone());
            let remaining = after.strip_prefix(", ").unwrap_or("");
            if walk(remaining, options, chosen) {
                return true;
            }
            chosen.pop();
        }
        false
    }

    // A longer label wins over a shorter one that is its prefix; both parses are
    // equally valid joins, and the longer one keeps an offered label whole.
    let mut ordered: Vec<&String> = options.iter().collect();
    ordered.sort_by_key(|option| std::cmp::Reverse(option.len()));
    let mut chosen = Vec::new();
    walk(answer, &ordered, &mut chosen).then_some(chosen)
}

/// A host waterfall this session has surfaced as a dialog, kept by the dialog id
/// the client was shown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PendingQuestion {
    /// A tool permission decision, answered with `allowed-once` or `rejected`.
    Approval { event_id: String },
    /// A `user-questions/request`, answered with a structured answer batch.
    Ask {
        event_id: String,
        questions: Vec<AskedQuestion>,
    },
}

impl PendingQuestion {
    /// The host's id for the event this dialog answers.
    #[must_use]
    pub fn event_id(&self) -> &str {
        match self {
            PendingQuestion::Approval { event_id } | PendingQuestion::Ask { event_id, .. } => {
                event_id
            }
        }
    }

    /// The `$events/result` outcome for one `extension_ui_response` the daemon
    /// sent back. Approval and question waterfalls answer in different shapes.
    pub fn outcome(&self, cancelled: bool, value: Option<&str>) -> Result<Value, String> {
        match self {
            PendingQuestion::Approval { .. } => {
                let allowed = !cancelled
                    && value.is_some_and(|label| label.eq_ignore_ascii_case(ALLOW_LABEL));
                Ok(json!({
                    "kind": "result",
                    "value": if allowed { "allowed-once" } else { "rejected" },
                }))
            }
            PendingQuestion::Ask { questions, .. } => {
                let answers: Vec<Value> = if cancelled {
                    questions.iter().map(AskedQuestion::skipped).collect()
                } else {
                    let value = value
                        .ok_or_else(|| "the question was answered without a value".to_owned())?;
                    let parsed: Value = serde_json::from_str(value).map_err(|error| {
                        format!("the answer was not the expected JSON: {error}")
                    })?;
                    let rows = parsed
                        .get("answers")
                        .and_then(Value::as_array)
                        .ok_or_else(|| "the answer carried no answers array".to_owned())?;
                    let mut by_id = HashMap::new();
                    for row in rows {
                        if let Some(id) = row.get("id").and_then(Value::as_str) {
                            by_id.insert(
                                id,
                                row.get("answer").and_then(Value::as_str).unwrap_or(""),
                            );
                        }
                    }
                    questions
                        .iter()
                        .map(|question| {
                            question.answer(
                                by_id.get(question.id.as_str()).copied().unwrap_or(""),
                            )
                        })
                        .collect()
                };
                Ok(json!({
                    "kind": "result",
                    "value": { "answers": answers },
                }))
            }
        }
    }
}

/// One delegated subagent call in a Harness session.
#[derive(Debug, Clone)]
struct DshSubagent {
    id: Option<String>,
    role: String,
    kind: String,
    model: Option<String>,
    effort: Option<String>,
    status: String,
    prompt: Option<String>,
    activity: Option<String>,
    background: bool,
    steps: Vec<Value>,
}

impl DshSubagent {
    fn to_value(&self) -> Value {
        let mut map = serde_json::Map::new();
        if let Some(id) = &self.id
            && !id.is_empty()
        {
            map.insert("id".to_owned(), json!(id));
        }
        map.insert("role".to_owned(), json!(self.role));
        map.insert("kind".to_owned(), json!(self.kind));
        if let Some(model) = &self.model
            && !model.is_empty()
        {
            map.insert("model".to_owned(), json!(model));
        }
        if let Some(effort) = &self.effort
            && !effort.is_empty()
        {
            map.insert("effort".to_owned(), json!(effort));
        }
        map.insert("status".to_owned(), json!(self.status));
        if self.background {
            map.insert("background".to_owned(), json!(true));
        }
        if let Some(prompt) = &self.prompt
            && !prompt.is_empty()
        {
            map.insert("prompt".to_owned(), json!(prompt));
        }
        if let Some(activity) = &self.activity
            && !activity.is_empty()
        {
            map.insert("activity".to_owned(), json!(activity));
        }
        if !self.steps.is_empty() {
            map.insert("steps".to_owned(), Value::Array(self.steps.clone()));
        }
        Value::Object(map)
    }
}

/// One active `tool-workflow/*` run attached to an in-flight tool call.
#[derive(Debug, Clone)]
struct DshWorkflow {
    call_id: String,
    synthetic: bool,
    name: String,
    status: String,
    agents: Vec<PtcCall>,
}

impl DshWorkflow {
    fn details_value(&self) -> Value {
        let activity = self
            .agents
            .iter()
            .rev()
            .find(|agent| agent.state == "running")
            .or_else(|| self.agents.last())
            .map(|agent| agent.name.clone());
        let mut subagent = serde_json::Map::new();
        subagent.insert("role".to_owned(), json!(self.name));
        subagent.insert("kind".to_owned(), json!("workflow"));
        subagent.insert("status".to_owned(), json!(self.status));
        if let Some(activity) = activity {
            subagent.insert("activity".to_owned(), json!(activity));
        }
        json!({
            "subagent": Value::Object(subagent),
            "subCalls": self.agents.iter().map(PtcCall::record).collect::<Vec<_>>(),
        })
    }
}

/// What one session has learned about itself.
#[derive(Debug, Default)]
pub struct Session {
    pub id: String,
    pub model: MaybeModel,
    pub effort: Option<String>,
    /// The host's permission preset, e.g. `workspace-write`.
    pub preset: Option<String>,
    /// The name the host gave the session, once it has one.
    pub title: Option<String>,
    /// Loaded when a picker asks, rather than before the first prompt. `None`
    /// differs from a successfully loaded catalog with no routes.
    catalog: Option<Vec<ModelRow>>,
    /// The permission presets the host offers, from its own catalog.
    pub presets: Vec<WorkModeOption>,
    /// The composition the host recorded for this session (`standard`, `ptc`, …),
    /// from its `agentPreset` projection. `None` until one is recorded.
    pub agent_preset: Option<String>,
    /// The compositions the host can build, from its own roster.
    pub agent_presets: Vec<AgentPresetRow>,
    /// Whether a turn is running, so an abort can say whether it stopped one.
    pub turn_open: bool,
    /// Attempts whose text already streamed, so a committed message only closes
    /// the row it belongs to.
    streamed: HashSet<String>,
    /// Decisions the host is waiting on, by the dialog id a client was shown.
    questions: HashMap<String, PendingQuestion>,
    /// The prompts the host is holding, as it holds them: steering first, then the
    /// next turn's. Their ids are the host's, which is what an edit or a removal
    /// names.
    pub steering: Vec<(String, String)>,
    pub follow_up: Vec<(String, String)>,
    /// What this session has spent, as the host's own meter reports it.
    pub meter: Meter,
    /// The slash commands this session's host advertises.
    pub commands: Vec<CommandRow>,
    /// The jobs the host listed last, with the tail of what each printed.
    jobs: Vec<JobRow>,
    /// The sub-calls each `run_code` program dispatched, by the program's own call
    /// id. A program drops its list when its result lands.
    subcalls: HashMap<String, Vec<PtcCall>>,
    /// Open `tool/call` ids and names in start order, used to anchor `tool-workflow/*`.
    open_calls: Vec<(String, String)>,
    /// Delegated subagent calls by their `tool/call` id.
    subagents: HashMap<String, DshSubagent>,
    /// Maps a background job id to the `tool/call` id that launched it.
    subagent_by_job: HashMap<String, String>,
    /// Maps a continuable child session id to the `tool/call` id that launched it.
    subagent_by_child: HashMap<String, String>,
    /// Active `tool-workflow/*` runs keyed by `runId`.
    workflows: HashMap<String, DshWorkflow>,
    /// The last plan-mode value a durable `plan/mode` event stated, so a repeated
    /// write does not add another notice to the transcript.
    plan_active: Option<bool>,
    /// More of what each printed, for a panel that opens on one job. Bounded: a job
    /// that printed for an hour must not keep an hour of bytes.
    job_logs: std::collections::HashMap<String, String>,
    next_question: u64,
    next_prompt: u64,
}

impl Session {
    /// A prompt request id. The host keeps it on the message it accepts, which is
    /// how a client tells its own prompt apart from injected context.
    ///
    /// The host also uses it to refuse a request it has already admitted, and it
    /// reads that history from the whole session log — not only from this process's
    /// life. The id therefore carries the stream's epoch, which names this host and
    /// generation: a counter alone restarts at 1 after a daemon restart, and the
    /// first prompt of a resumed conversation would be taken for the one that opened
    /// it, accepted, and silently dropped.
    pub fn next_prompt(&mut self, epoch: &str) -> String {
        self.next_prompt += 1;
        format!("{epoch}-p{}", self.next_prompt)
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

    #[must_use]
    pub fn has_catalog(&self) -> bool {
        self.catalog.is_some()
    }

    /// Adopts picker metadata without changing the session's route or effort. A
    /// selection can arrive while the catalog is being read, so enrich the model
    /// that is current now, not the one that was current before that read.
    pub fn adopt_catalog(&mut self, catalog: &Value) {
        let rows = catalog_models(catalog);
        if let Some(current) = &mut self.model
            && let Some(row) = rows.iter()
                .find(|row| row.provider == current.provider && row.id == current.id)
        {
            current.name.clone_from(&row.name);
        }
        self.catalog = Some(rows);
    }

    /// Every route the catalog offers, flattened for the picker.
    #[must_use]
    pub fn models(&self) -> Vec<Value> {
        model_values(self.catalog.as_deref().unwrap_or_default())
    }

    /// The efforts the current route declares.
    #[must_use]
    pub fn efforts(&self) -> Vec<String> {
        self.model
            .as_ref()
            .map(|current| {
                self.catalog
                    .as_deref()
                    .unwrap_or_default()
                    .iter()
                    .find(|row| row.provider == current.provider && row.id == current.id)
                    .map(|row| row.efforts.clone())
                    .unwrap_or_default()
            })
            .unwrap_or_default()
    }

    /// Takes on the host's pending prompts: the ones it will deliver into the
    /// running turn, and the ones queued for the next.
    pub fn adopt_inbox(&mut self, inbox: &Value) {
        let rows = |key: &str| -> Vec<(String, String)> {
            inbox
                .get(key)
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| {
                            let id = item.get("id").and_then(Value::as_str)?;
                            let text = item
                                .get("content")?
                                .as_array()?
                                .iter()
                                .filter_map(|block| block.get("text").and_then(Value::as_str))
                                .collect::<Vec<&str>>()
                                .join("");
                            (!text.trim().is_empty()).then(|| (id.to_owned(), text))
                        })
                        .collect()
                })
                .unwrap_or_default()
        };
        self.steering = rows("next-step");
        self.follow_up = rows("next-turn");
    }

    /// Reconciles the host's job roster with the rows this session already sent.
    ///
    /// The host re-sends the whole set after every lifecycle change, so the diff is
    /// the work: a job that is new or moved becomes an update, and one the host no
    /// longer lists is gone.
    pub fn adopt_jobs(&mut self, roster: &Value) -> Vec<Value> {
        let Some(rows) = roster.as_array() else {
            return Vec::new();
        };
        let previous = std::mem::take(&mut self.jobs);
        let mut next: Vec<JobRow> = Vec::with_capacity(rows.len());
        for row in rows {
            let Some(id) = row.get("id").and_then(Value::as_str) else {
                continue;
            };
            let keep = previous.iter().find(|known| known.id == id);
            next.push(JobRow {
                id: id.to_owned(),
                label: row
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or(id)
                    .to_owned(),
                kind: row
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                status: row
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("running")
                    .to_owned(),
                detail: row
                    .get("detail")
                    .or_else(|| row.get("progress"))
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                started_at: row.get("startedAt").and_then(Value::as_i64),
                completed_at: row.get("finishedAt").and_then(Value::as_i64),
                // The roster says nothing about bytes; the tail already read stays.
                output: keep.map(|known| known.output.clone()).unwrap_or_default(),
            });
        }
        let mut records: Vec<Value> = next.iter().map(JobRow::record).collect();
        for row in &next {
            if let Some(call_id) = self
                .subagent_by_job
                .get(&row.id)
                .or_else(|| self.subagent_by_child.get(&row.id))
                .cloned()
                && let Some(subagent) = self.subagents.get_mut(&call_id)
            {
                let status = dsh_subagent_status_from_job(&row.status);
                let changed = subagent.status != status
                    || (row.detail.is_some() && subagent.activity != row.detail);
                subagent.status = status.to_owned();
                if let Some(detail) = &row.detail
                    && !detail.trim().is_empty()
                {
                    subagent.activity = Some(detail.clone());
                }
                if changed {
                    let mut update = json!({
                        "type": "tool_execution_update",
                        "toolCallId": call_id,
                        "details": { "subagent": subagent.to_value() },
                    });
                    if status != "running"
                        && let Some(detail) = &row.detail
                        && !detail.trim().is_empty()
                    {
                        update["output"] = json!(detail);
                    }
                    records.push(update);
                }
            }
        }
        for gone in previous {
            if !next.iter().any(|row| row.id == gone.id) {
                // A job the host forgot takes its retained output with it.
                self.job_logs.remove(&gone.id);
                records.push(json!({ "type": "job_remove", "id": gone.id }));
                if let Some(call_id) = self.subagent_by_job.remove(&gone.id)
                    && let Some(subagent) = self.subagents.get_mut(&call_id)
                    && subagent.status == "running"
                {
                    subagent.status = "completed".to_owned();
                    records.push(json!({
                        "type": "tool_execution_update",
                        "toolCallId": call_id,
                        "details": { "subagent": subagent.to_value() },
                    }));
                }
            }
        }
        self.jobs = next;
        records
    }

    /// One job's retained output, if this session read it.
    #[must_use]
    pub fn job_log(&self, job_id: &str) -> Option<String> {
        self.job_logs.get(job_id).cloned()
    }

    /// The jobs whose output stream is still worth reading.
    #[must_use]
    pub fn open_job_ids(&self) -> Vec<String> {
        self.jobs
            .iter()
            .filter(|row| row.is_open())
            .map(|row| row.id.clone())
            .collect()
    }

    /// One frame of a job's output stream: the bytes it printed, or its settled
    /// status. Either way the row is re-sent with its tail.
    pub fn job_frame(&mut self, job_id: &str, frame: &Value) -> Option<Value> {
        let index = self.jobs.iter().position(|row| row.id == job_id)?;
        match frame.get("type").and_then(Value::as_str)? {
            "opened" => None,
            "output" => {
                let chunks = frame.get("chunks").and_then(Value::as_array)?;
                let added: String = chunks
                    .iter()
                    .filter_map(|chunk| chunk.get("text").and_then(Value::as_str))
                    .collect();
                if added.is_empty() {
                    return None;
                }
                let row = &mut self.jobs[index];
                row.output.push_str(&added);
                // Keep the tail: a job can print for hours.
                let count = row.output.chars().count();
                if count > JOB_OUTPUT_CHARS {
                    let kept: String = row.output.chars().skip(count - JOB_OUTPUT_CHARS).collect();
                    row.output = kept;
                }
                let log = self.job_logs.entry(job_id.to_owned()).or_default();
                log.push_str(&added);
                let logged = log.chars().count();
                if logged > JOB_LOG_CHARS {
                    let kept: String = log.chars().skip(logged - JOB_LOG_CHARS).collect();
                    *log = kept;
                }
                Some(row.record())
            }
            "status" => {
                let view = frame.get("job")?;
                let row = &mut self.jobs[index];
                row.status = view
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or(row.status.as_str())
                    .to_owned();
                row.detail = view
                    .get("detail")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or_else(|| row.detail.clone());
                row.completed_at = view.get("finishedAt").and_then(Value::as_i64);
                Some(row.record())
            }
            _ => None,
        }
    }

    /// Takes on the host's usage projections, as a bag of projection values.
    pub fn adopt_usage(&mut self, values: &Value) {
        if let Some(buckets) = values.get("tokenUsage").filter(|value| value.is_object()) {
            let bucket = |key: &str| buckets.get(key).and_then(Value::as_u64);
            self.meter.input_tokens = bucket("uncachedInputTokens");
            self.meter.output_tokens = bucket("outputTokens");
            self.meter.cache_read_tokens = bucket("cacheReadTokens");
            self.meter.cache_write_tokens = bucket("cacheWriteTokens");
        }
        if let Some(pressure) = values.get("contextPressure").filter(|value| value.is_object()) {
            let figure = |key: &str| pressure.get(key).and_then(Value::as_u64);
            // What the next request would cost, when the meter has estimated it;
            // the provider-anchored figure is the fallback.
            self.meter.context_used = figure("projectedTokens").or_else(|| figure("pressureTokens"));
            self.meter.context_size = figure("contextWindow");
        }
    }

    /// Takes on the compositions the host can build. An empty roster is the
    /// host's answer that it composes sessions with no preset at all.
    pub fn adopt_agent_presets(&mut self, roster: &Value) {
        let Some(rows) = roster.get("presets").and_then(Value::as_array) else {
            return;
        };
        self.agent_presets = rows
            .iter()
            .filter_map(|row| {
                let id = row.get("id").and_then(Value::as_str).filter(|id| !id.is_empty())?;
                Some(AgentPresetRow {
                    id: id.to_owned(),
                    name: row
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|name| !name.is_empty())
                        .unwrap_or(id)
                        .to_owned(),
                    description: row
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    is_default: row.get("isDefault").and_then(Value::as_bool) == Some(true),
                    broken: row
                        .get("broken")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                })
            })
            .collect();
    }

    /// What the picker draws for the compositions: the roster, and the one this
    /// session was composed with.
    #[must_use]
    pub fn agent_preset_value(&self) -> Value {
        json!({
            "presets": self.agent_presets.iter().map(AgentPresetRow::value).collect::<Vec<_>>(),
            "selected": self.agent_preset,
        })
    }

    /// Takes on the host's slash-command catalog.
    pub fn adopt_commands(&mut self, catalog: &Value) {
        let rows = catalog
            .as_array()
            .cloned()
            .or_else(|| catalog.get("commands").and_then(Value::as_array).cloned())
            .unwrap_or_default();
        self.commands = rows
            .iter()
            .filter_map(|row| {
                let name = row.get("name").and_then(Value::as_str)?;
                Some(CommandRow {
                    name: name.to_owned(),
                    description: row
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned(),
                    source: row.get("source").and_then(Value::as_str).map(str::to_owned),
                })
            })
            .collect();
    }

    /// The command a typed line names, when it names one this session has. A line
    /// that merely starts with a slash is not a command: `/tmp/x is broken` is a
    /// sentence, and sending it through the command runner would lose it.
    #[must_use]
    pub fn command_in(&self, line: &str) -> Option<String> {
        let rest = line.trim_start().strip_prefix('/')?;
        let name = rest.split_whitespace().next()?;
        self.commands
            .iter()
            .find(|known| known.name.eq_ignore_ascii_case(name))
            .map(|known| known.name.clone())
    }

    /// Takes on the host's permission presets.
    pub fn adopt_presets(&mut self, catalog: &Value) {
        let Some(options) = catalog.get("options").and_then(Value::as_array) else {
            return;
        };
        self.presets = options
            .iter()
            .filter_map(|option| {
                let id = option.get("value").and_then(Value::as_str)?;
                let name = option
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|name| !name.is_empty())
                    .unwrap_or(id);
                Some(WorkModeOption {
                    id: id.to_owned(),
                    name: name.to_owned(),
                    description: option
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                })
            })
            .collect();
    }

    /// Reads the host's projections: the route the session runs with, its effort,
    /// and its permission preset.
    pub fn adopt_projections(&mut self, values: &Value) {
        if let Some(selection) = values.get("modelSelection") {
            if let Some(used) = selection.get("lastUsed").filter(|value| value.is_object()) {
                self.adopt_selection(used);
            } else if let Some(next) = selection.get("next").filter(|value| value.is_object()) {
                self.adopt_selection(next);
            }
        }
        if let Some(preset) = values
            .get("permissions")
            .and_then(|permissions| permissions.get("currentValue"))
            .and_then(Value::as_str)
        {
            self.preset = Some(preset.to_owned());
        }
    }

    /// Takes on a route a projection just named. The projection carries either
    /// the selection itself or the `lastUsed`/`next` pair around it.
    pub fn adopt_projection_selection(&mut self, value: &Value) {
        let selection = value
            .get("lastUsed")
            .filter(|value| value.is_object())
            .or_else(|| value.get("next").filter(|value| value.is_object()))
            .unwrap_or(value);
        self.adopt_selection(selection);
    }

    /// Takes on a route the host accepted.
    pub fn adopt_selection(&mut self, selection: &Value) {
        let Some(provider) = selection.get("provider").and_then(Value::as_str) else {
            return;
        };
        let Some(model) = selection.get("model").and_then(Value::as_str) else {
            return;
        };
        let name = self
            .catalog
            .as_deref()
            .unwrap_or_default()
            .iter()
            .find(|row| row.provider == provider && row.id == model)
            .map(|row| row.name.clone())
            .unwrap_or_else(|| model.to_owned());
        self.model = Some(ModelRow {
            provider: provider.to_owned(),
            id: model.to_owned(),
            name,
            efforts: Vec::new(),
        });
        self.effort = selection
            .get("reasoningEffort")
            .and_then(Value::as_str)
            .map(str::to_owned);
    }

    /// Removes the decision a dialog id was showing. `None` means nothing was
    /// waiting on that question any more.
    pub fn take_question(&mut self, dialog_id: &str) -> Option<PendingQuestion> {
        self.questions.remove(dialog_id)
    }
}

/// One frame from any of this session's streams, translated.
pub fn route(state: &Mutex<Session>, sink: &Sink, frame: Value) {
    let mut records = match frame.get("type").and_then(Value::as_str).unwrap_or("") {
        // The job roster: the whole set, after every lifecycle change.
        "rows" => {
            let mut state = state.lock().expect("session state");
            state.adopt_jobs(frame.get("jobs").unwrap_or(&Value::Null))
        }
        "snapshot" => snapshot(&mut state.lock().expect("session state"), &frame),
        "event" => {
            let mut state = state.lock().expect("session state");
            event(&mut state, frame.get("event").unwrap_or(&Value::Null))
        }
        "assistant-stream" => {
            let mut state = state.lock().expect("session state");
            chunk(&mut state, frame.get("frame").unwrap_or(&Value::Null))
        }
        "projection" => {
            let mut state = state.lock().expect("session state");
            projection(&mut state, &frame)
        }
        "baseline" => {
            let mut state = state.lock().expect("session state");
            baseline(&mut state, &frame)
        }
        "waterfall" => {
            let mut state = state.lock().expect("session state");
            waterfall(&mut state, &frame)
        }
        "cancel" => {
            let mut state = state.lock().expect("session state");
            cancelled(&mut state, frame.get("eventId").and_then(Value::as_str).unwrap_or(""))
        }
        "closed" => vec![json!({
            "type": "process_exit",
            "epoch": "",
            "reason": frame["reason"].as_str().unwrap_or("the harness stopped"),
            "stopped": false,
        })],
        "error" => vec![json!({
            "type": "bridge_error",
            "error": frame["error"]["message"]
                .as_str()
                .or_else(|| frame["message"].as_str())
                .unwrap_or("DeepSeek Harness rejected a stream request"),
        })],
        // A stream generation ended: nothing more will arrive on it. The session
        // keeps its rows; the fold learns nothing new from an end.
        "end" => Vec::new(),
        other => {
            eprintln!("nexo-dsh: an unhandled session frame `{other}`");
            Vec::new()
        }
    };
    records.retain(|record| record.get("type").is_some());
    for record in records {
        sink(record);
    }
}

/// The opening frame of a follow stream: the session's header and its state.
///
/// The records it carries are deliberately dropped. They are the host's copy of
/// the conversation, and this daemon owns one already — replaying them would
/// duplicate every row of a resumed session.
fn snapshot(state: &mut Session, frame: &Value) -> Vec<Value> {
    if state.id.is_empty()
        && let Some(id) = frame["header"]["id"].as_str()
    {
        state.id = id.to_owned();
    }
    let mut records = Vec::new();
    if let Some(projections) = frame.get("projections")
        && let Some(values) = projections.get("values")
    {
        // Session snapshots leave the separately loaded picker catalog intact.
        adopt_values(state, values);
        if let Some(todos) = values.get("todos").filter(|todos| todos.is_array()) {
            records.push(todos_update(todos));
        }
    }
    /* A resumed conversation already has a work mode, and the row has to follow it:
     * the daemon's record of a thread it has never run would otherwise disagree with
     * the conversation it just adopted. */
    if let Some(preset) = &state.preset {
        records.push(json!({ "type": "work_mode_update", "mode": preset }));
    }
    records
}

fn adopt_values(state: &mut Session, values: &Value) {
    if let Some(preset) = values.get("agentPreset").and_then(Value::as_str) {
        state.agent_preset = Some(preset.to_owned());
    }
    if let Some(inbox) = values.get("inbox").filter(|value| value.is_object()) {
        state.adopt_inbox(inbox);
    }
    state.adopt_usage(values);
    if let Some(selection) = values.get("modelSelection")
        && let Some(used) = selection.get("lastUsed").filter(|value| value.is_object())
    {
        state.adopt_selection(used);
    }
    if let Some(preset) = values
        .get("permissions")
        .and_then(|permissions| permissions.get("currentValue"))
        .and_then(Value::as_str)
    {
        state.preset = Some(preset.to_owned());
    }
}

/// The host-wide control stream's opening frame, for every session it names.
fn baseline(state: &mut Session, frame: &Value) -> Vec<Value> {
    let Some(projections) = frame["value"]["projections"].as_object() else {
        return Vec::new();
    };
    let Some(entry) = projections.get(&state.id) else {
        return Vec::new();
    };
    if let Some(values) = entry.get("values") {
        adopt_values(state, values);
    }
    Vec::new()
}

/// One projection frame: the route, the effort, the permission preset, or the
/// title. The host batches changes per frame under `changes`.
fn projection(state: &mut Session, frame: &Value) -> Vec<Value> {
    let changes = frame["changes"]
        .as_array()
        .map(|changes| changes.as_slice())
        .unwrap_or_default();
    let mut named = false;
    let mut queues = false;
    let mut usage = false;
    let mut preset_changed: Option<String> = None;
    let mut todos_changed: Option<Value> = None;
    for change in changes {
        let key = change["key"].as_str().unwrap_or("");
        let value = &change["val"];
        match key {
            "permissions" => {
                if let Some(preset) = value.get("currentValue").and_then(Value::as_str) {
                    if state.preset.as_deref() != Some(preset) {
                        preset_changed = Some(preset.to_owned());
                    }
                    state.preset = Some(preset.to_owned());
                }
            }
            "modelSelection" => {
                if value.get("lastUsed").is_some() || value.get("provider").is_some() {
                    state.adopt_projection_selection(value);
                    named = true;
                }
            }
            "title" => {
                if let Some(title) = value.as_str().filter(|title| !title.trim().is_empty()) {
                    state.title = Some(title.to_owned());
                }
            }
            "tokenUsage" | "contextPressure" => {
                let mut bag = serde_json::Map::new();
                bag.insert(key.to_owned(), value.clone());
                state.adopt_usage(&Value::Object(bag));
                usage = true;
            }
            // The prompts the host is holding, addressed by its own item ids.
            "inbox" if value.is_object() => {
                state.adopt_inbox(value);
                queues = true;
            }
            "todos" if value.is_array() || value.is_null() => {
                todos_changed = Some(value.clone());
            }
            _ => {}
        }
    }
    let mut records = Vec::new();
    if let Some(preset) = &preset_changed {
        records.push(json!({ "type": "work_mode_update", "mode": preset }));
    }
    if named {
        records.push(state_record(state));
    }
    if queues {
        records.push(queue_record(state));
    }
    if usage && !state.meter.is_empty() {
        records.push(usage_record(state));
    }
    if let Some(todos) = todos_changed {
        records.push(todos_update(&todos));
    }
    records
}

/// What the session has spent, in the row the fold keeps.
fn usage_record(state: &Session) -> Value {
    let meter = &state.meter;
    json!({
        "type": "usage_update",
        "contextUsed": meter.context_used,
        "contextSize": meter.context_size,
        "inputTokens": meter.input_tokens,
        "outputTokens": meter.output_tokens,
        "cacheReadTokens": meter.cache_read_tokens,
        "cacheWriteTokens": meter.cache_write_tokens,
    })
}

/// The two queues, as the fold's one queue event.
fn queue_record(state: &Session) -> Value {
    let rows = |items: &[(String, String)]| -> Vec<Value> {
        items
            .iter()
            .map(|(id, text)| json!({ "id": id, "text": text }))
            .collect()
    };
    json!({
        "type": "queue_update",
        "steering": rows(&state.steering),
        "followUp": rows(&state.follow_up),
    })
}

fn state_record(state: &Session) -> Value {
    json!({
        "type": "response",
        "command": "get_state",
        "success": true,
        "data": {
            "sessionId": state.id,
            "sessionFile": Value::Null,
            "model": state.model_value(),
            "thinkingLevel": state.effort,
        },
    })
}

/// A non-empty field of one event's payload.
fn field<'a>(data: &'a Value, key: &str) -> Option<&'a str> {
    data.get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
}

/// The text of one PTC outcome: text blocks joined, anything else named rather
/// than dropped, clipped like any other tool output.
fn ptc_output(content: Option<&Value>) -> Option<String> {
    let mut parts = Vec::new();
    for block in content?.as_array()? {
        let kind = block.get("type").and_then(Value::as_str).unwrap_or("");
        if let Some(text) = block.get("text").and_then(Value::as_str) {
            if !text.is_empty() {
                parts.push(text.to_owned());
            }
        } else if !kind.is_empty() {
            parts.push(format!("[{kind}]"));
        }
    }
    let text = parts.join("\n");
    (!text.trim().is_empty()).then(|| crate::projection::raw::clip(&text, PTC_OUTPUT_CHARS))
}

/// The one line a failed sub-call still has when its content is empty.
fn ptc_failure(error: Option<&Value>) -> Option<String> {
    let error = error?;
    let name = error
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Error");
    let code = error.get("code").and_then(Value::as_str).unwrap_or("");
    Some(if code.is_empty() {
        name.to_owned()
    } else {
        format!("{name}: {code}")
    })
}

/// The details a program's result publishes: its own presentation metadata with
/// the sub-calls it dispatched beside it, under one key.
fn details_with_subcalls(meta: Option<&Value>, subcalls: Option<Vec<PtcCall>>) -> Option<Value> {
    let subcalls = subcalls.filter(|calls| !calls.is_empty());
    match (meta, subcalls) {
        (Some(Value::Object(map)), Some(calls)) => {
            let mut map = map.clone();
            map.insert(
                "subCalls".to_owned(),
                Value::Array(calls.iter().map(PtcCall::record).collect()),
            );
            Some(Value::Object(map))
        }
        (Some(Value::Object(map)), None) => Some(Value::Object(map.clone())),
        (Some(meta), Some(calls)) => Some(json!({
            "presentation": meta,
            "subCalls": calls.iter().map(PtcCall::record).collect::<Vec<_>>(),
        })),
        (Some(meta), None) => Some(meta.clone()),
        (None, Some(calls)) => Some(json!({
            "subCalls": calls.iter().map(PtcCall::record).collect::<Vec<_>>(),
        })),
        (None, None) => None,
    }
}

/// Records one start or settle, keeping the order the program dispatched them.
fn record_ptc(state: &mut Session, root: &str, call: PtcCall) {
    if !state.subcalls.contains_key(root) && state.subcalls.len() >= PTC_ROOTS_MAX {
        return;
    }
    let calls = state.subcalls.entry(root.to_owned()).or_default();
    match calls.iter_mut().find(|existing| existing.id == call.id) {
        Some(existing) => *existing = call,
        None => calls.push(call),
    }
}

/// The one record that publishes a program's sub-calls: a partial result, not an
/// end, so the program itself keeps running.
fn ptc_update(root: &str, calls: &[PtcCall]) -> Value {
    json!({
        "type": "tool_execution_update",
        "toolCallId": root,
        "details": {
            "subCalls": calls.iter().map(PtcCall::record).collect::<Vec<_>>(),
        },
    })
}

/// The start time a sub-call's earlier event recorded, when this is its settle.
fn ptc_started(state: &Session, root: &str, id: &str) -> Stamp {
    state
        .subcalls
        .get(root)
        .and_then(|calls| calls.iter().find(|call| call.id == id))
        .and_then(|call| call.started_at)
}

/// One `tool/ptc-dispatch-start`: a tool the program has just begun to run.
fn ptc_dispatch_start(state: &mut Session, event: &Value) -> Vec<Value> {
    let data = event.get("data").unwrap_or(&Value::Null);
    let (Some(root), Some(id)) = (field(data, "rootCallId"), field(data, "subCallId")) else {
        return Vec::new();
    };
    let call = PtcCall {
        id: id.to_owned(),
        parent: field(data, "parentCallId").unwrap_or(root).to_owned(),
        name: field(data, "name").unwrap_or("a tool").to_owned(),
        arguments: data
            .get("arguments")
            .filter(|value| value.is_object())
            .cloned()
            .unwrap_or(Value::Null),
        state: "running",
        output: None,
        details: None,
        started_at: event.get("time").and_then(Value::as_i64),
        ended_at: None,
    };
    record_ptc(state, root, call);
    let calls = state.subcalls.get(root).cloned().unwrap_or_default();
    vec![ptc_update(root, &calls)]
}

/// One `tool/ptc-dispatch`: the same tool settled, with what it returned.
fn ptc_dispatch_settled(state: &mut Session, event: &Value) -> Vec<Value> {
    let data = event.get("data").unwrap_or(&Value::Null);
    let (Some(root), Some(id)) = (field(data, "rootCallId"), field(data, "subCallId")) else {
        return Vec::new();
    };
    let time = event.get("time").and_then(Value::as_i64);
    let failed = data
        .get("isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let output = ptc_output(data.get("content")).or_else(|| {
        if failed {
            ptc_failure(data.get("error"))
        } else {
            None
        }
    });
    let call = PtcCall {
        id: id.to_owned(),
        parent: field(data, "parentCallId").unwrap_or(root).to_owned(),
        name: field(data, "name").unwrap_or("a tool").to_owned(),
        arguments: data
            .get("arguments")
            .filter(|value| value.is_object())
            .cloned()
            .unwrap_or(Value::Null),
        state: if failed { "failed" } else { "done" },
        output,
        details: data.get("meta").filter(|value| !value.is_null()).cloned(),
        started_at: ptc_started(state, root, id).or(time),
        ended_at: time,
    };
    record_ptc(state, root, call);
    let calls = state.subcalls.get(root).cloned().unwrap_or_default();
    vec![ptc_update(root, &calls)]
}

/// One daemon-owned line for the transcript: a retry, a plan change, a todo
/// update or a goal change. It is not agent prose and never enters model
/// context; the fold draws it as a system notice row.
fn notice(text: impl Into<String>) -> Value {
    json!({ "type": "notice", "text": text.into() })
}

fn clip_notice(text: &str, max_chars: usize) -> String {
    crate::projection::raw::clip(text, max_chars)
}

fn first_line(text: &str) -> &str {
    text.lines().next().unwrap_or(text).trim()
}

fn dsh_subagent_status_from_job(status: &str) -> &'static str {
    match status {
        "running" | "stopping" => "running",
        "completed" | "done" => "completed",
        "failed" | "error" => "failed",
        "killed" | "cancelled" | "aborted" => "cancelled",
        _ => "running",
    }
}

fn is_dsh_subagent_tool(name: &str, args: &Value) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "subagent" | "task" | "agent" | "spawn_agent" | "delegate_task"
    ) || (field(args, "prompt").is_some() && args.get("run_in_background").is_some())
}

fn dsh_content_text(content: Option<&Value>) -> String {
    let Some(blocks) = content.and_then(Value::as_array) else {
        return String::new();
    };
    blocks
        .iter()
        .filter_map(|block| block.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("")
}

fn merge_subagent_into_details(details: Option<Value>, subagent: Value) -> Option<Value> {
    match details {
        Some(Value::Object(mut map)) => {
            map.insert("subagent".to_owned(), subagent);
            Some(Value::Object(map))
        }
        Some(other) => Some(json!({
            "presentation": other,
            "subagent": subagent,
        })),
        None => Some(json!({ "subagent": subagent })),
    }
}

fn dsh_workflow_run_start(state: &mut Session, data: &Value) -> Vec<Value> {
    let Some(run_id) = field(data, "runId") else {
        return Vec::new();
    };
    let name = field(data, "name").unwrap_or("Workflow").to_owned();
    let attached = state
        .open_calls
        .iter()
        .rev()
        .find(|(_, tool_name)| tool_name.eq_ignore_ascii_case(&name))
        .or_else(|| state.open_calls.last())
        .map(|(call_id, _)| call_id.clone());
    let (call_id, synthetic) = match attached {
        Some(call_id) => (call_id, false),
        None => (format!("dsh-workflow:{run_id}"), true),
    };
    let workflow = DshWorkflow {
        call_id: call_id.clone(),
        synthetic,
        name: name.clone(),
        status: "running".to_owned(),
        agents: Vec::new(),
    };
    let details = workflow.details_value();
    state.workflows.insert(run_id.to_owned(), workflow);
    if synthetic {
        vec![json!({
            "type": "tool_execution_start",
            "toolCallId": call_id,
            "toolName": "Task",
            "args": { "description": name },
            "details": details,
        })]
    } else {
        vec![json!({
            "type": "tool_execution_update",
            "toolCallId": call_id,
            "details": details,
        })]
    }
}

fn dsh_workflow_agent_start(state: &mut Session, event: &Value, data: &Value) -> Vec<Value> {
    let Some(run_id) = field(data, "runId") else {
        return Vec::new();
    };
    let Some(workflow) = state.workflows.get_mut(run_id) else {
        return Vec::new();
    };
    let seq = data.get("seq").and_then(Value::as_u64).unwrap_or(0);
    let child_id = field(data, "childId").unwrap_or("");
    let label = field(data, "label").unwrap_or("Subagent");
    let phase = field(data, "phase");
    let id = if child_id.is_empty() {
        format!("{}:{seq}", workflow.call_id)
    } else {
        child_id.to_owned()
    };
    let mut args = serde_json::Map::new();
    args.insert("description".to_owned(), json!(label));
    if let Some(phase) = phase {
        args.insert("phase".to_owned(), json!(phase));
    }
    let call = PtcCall {
        id: id.clone(),
        parent: workflow.call_id.clone(),
        name: label.to_owned(),
        arguments: Value::Object(args),
        state: "running",
        output: None,
        details: None,
        started_at: event.get("time").and_then(Value::as_i64),
        ended_at: None,
    };
    match workflow.agents.iter_mut().find(|existing| existing.id == id) {
        Some(existing) => *existing = call,
        None => workflow.agents.push(call),
    }
    vec![json!({
        "type": "tool_execution_update",
        "toolCallId": workflow.call_id,
        "details": workflow.details_value(),
    })]
}

fn dsh_workflow_agent_end(state: &mut Session, event: &Value, data: &Value) -> Vec<Value> {
    let Some(run_id) = field(data, "runId") else {
        return Vec::new();
    };
    let Some(workflow) = state.workflows.get_mut(run_id) else {
        return Vec::new();
    };
    let seq = data.get("seq").and_then(Value::as_u64).unwrap_or(0);
    let outcome = field(data, "outcome").unwrap_or("completed");
    let state_word = match outcome {
        "failed" | "cancelled" => "failed",
        _ => "done",
    };
    let ended_at = event.get("time").and_then(Value::as_i64);
    let seq_suffix = format!(":{seq}");
    let index = workflow
        .agents
        .iter()
        .position(|agent| agent.id.ends_with(&seq_suffix))
        .or_else(|| {
            workflow
                .agents
                .iter()
                .rposition(|agent| agent.state == "running")
        });
    if let Some(index) = index {
        let agent = &mut workflow.agents[index];
        agent.state = state_word;
        agent.ended_at = ended_at;
    }
    vec![json!({
        "type": "tool_execution_update",
        "toolCallId": workflow.call_id,
        "details": workflow.details_value(),
    })]
}

fn dsh_workflow_run_end(state: &mut Session, data: &Value) -> Vec<Value> {
    let Some(run_id) = field(data, "runId") else {
        return Vec::new();
    };
    let Some(mut workflow) = state.workflows.remove(run_id) else {
        return Vec::new();
    };
    let stop_reason = field(data, "stopReason").unwrap_or("completed");
    workflow.status = match stop_reason {
        "error" => "failed".to_owned(),
        "cancelled" => "cancelled".to_owned(),
        _ => "completed".to_owned(),
    };
    for agent in &mut workflow.agents {
        if agent.state == "running" {
            agent.state = if stop_reason == "completed" {
                "done"
            } else {
                "failed"
            };
        }
    }
    let details = workflow.details_value();
    if workflow.synthetic {
        vec![json!({
            "type": "tool_execution_end",
            "toolCallId": workflow.call_id,
            "isError": stop_reason == "error",
            "result": {
                "content": [],
                "details": details,
            },
        })]
    } else {
        vec![json!({
            "type": "tool_execution_update",
            "toolCallId": workflow.call_id,
            "details": details,
        })]
    }
}

/* Every durable event type the installed Harness defines, including the ones
 * plugin packages merge into SessionEventMap. A new event from a host upgrade
 * is logged rather than silently dropped; adding it here makes the omission
 * visible in this one list. */
const KNOWN_SESSION_EVENTS: &[&str] = &[
    "action-cards/decision",
    "agent-preset/selected",
    "agent/inbox/spliced",
    "approval/asked",
    "approval/decided",
    "approval/policy",
    "assistant/attempt",
    "assistant/message",
    "command/done",
    "command/run",
    "compaction/end",
    "compaction/prune",
    "compaction/start",
    "compaction/summary",
    "deliverables/presented",
    "developer/message",
    "feedback/message-delete",
    "feedback/message-put",
    "feedback/record",
    "goal/change",
    "image/offload",
    "job/registered",
    "job/settled",
    "llm/retry",
    "llm/retry-started",
    "model/selection",
    "permission/preset",
    "plan/mode",
    "request/context",
    "request/header",
    "sandbox/mode",
    "schedule/change",
    "session-log-deepseek/delivery-accepted",
    "session/end-seed",
    "session/title",
    "session/title-llm-request",
    "step/end",
    "step/start",
    "subagent/catalog",
    "subagent/descriptor",
    "subagent/model-selection-policy",
    "system/message",
    "team/member",
    "team/message/delivered",
    "team/message/queued",
    "team/mode",
    "team/task",
    "todo/write",
    "tool-workflow/agent-end",
    "tool-workflow/agent-start",
    "tool-workflow/run-end",
    "tool-workflow/run-start",
    "tool/call",
    "tool/ptc-dispatch",
    "tool/ptc-dispatch-start",
    "tool/result",
    "turn/end",
    "turn/start",
    "user/message",
    "web/deepseek-search-llm-request",
    "working-directory/change",
    "workspace-root/change",
    "workspace/changes",
];

fn known_session_event(kind: &str) -> bool {
    KNOWN_SESSION_EVENTS.contains(&kind)
}

/// The line one scheduled model retry leaves in the chain: the provider's
/// failure and when the next attempt starts.
fn retry_notice(data: &Value) -> Value {
    let failure = data.get("failure").unwrap_or(&Value::Null);
    let code = failure
        .get("code")
        .and_then(Value::as_str)
        .filter(|code| !code.is_empty());
    let failure_message = failure
        .get("message")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|message| !message.is_empty());
    let message = match (code, failure_message) {
        (Some("AUTH"), _) => "authentication failed",
        (_, Some(message)) => message,
        (_, None) => "the model request failed",
    };
    let retry = data.get("retry").and_then(Value::as_u64).unwrap_or(1);
    let attempt = match data.get("maxRetries").and_then(Value::as_u64) {
        Some(max) => format!("{retry}/{max}"),
        None => retry.to_string(),
    };
    let mut text = format!("Retrying model request (attempt {attempt})");
    if let Some(code) = code {
        text.push_str(&format!(" [{code}]"));
    }
    text.push_str(": ");
    text.push_str(first_line(message));
    if let Some(delay) = data.get("delayMs").and_then(Value::as_u64).filter(|delay| *delay > 0) {
        text.push_str(&format!(" (next attempt in {:.1}s)", delay as f64 / 1000.0));
    }
    notice(clip_notice(&text, 600))
}

/// One todo snapshot as the daemon's whole-list record. The fold keeps the latest
/// list as thread state; it is not a transcript row, so changing it never pushes
/// the conversation around.
fn todos_update(todos: &Value) -> Value {
    let items: Vec<Value> = todos
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let content = item.get("content").and_then(Value::as_str)?.trim();
                    if content.is_empty() {
                        return None;
                    }
                    let status = match item.get("status").and_then(Value::as_str).unwrap_or("pending") {
                        "completed" | "in_progress" => item.get("status").and_then(Value::as_str)?,
                        _ => "pending",
                    };
                    Some(json!({ "content": content, "status": status }))
                })
                .collect()
        })
        .unwrap_or_default();
    json!({ "type": "todos_update", "todos": items })
}

/// One goal mutation as a notice. The snapshot is complete, so this reads the
/// objective and phase the event states rather than keeping a second goal copy.
fn goal_notice(data: &Value) -> Option<Value> {
    let operation = data.get("operation").and_then(Value::as_str).unwrap_or("");
    if operation == "clear" {
        return Some(notice("Goal cleared"));
    }
    let goal = data.get("goal")?;
    let objective = goal
        .get("objective")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if objective.is_empty() {
        return None;
    }
    let label = match operation {
        "complete" => "Goal completed",
        "block" => "Goal blocked",
        "pause" => "Goal paused",
        "resume" => "Goal resumed",
        "edit" => "Goal updated",
        "create" => "Goal",
        _ => "Goal",
    };
    let blocked = goal
        .get("blockedReason")
        .and_then(|reason| reason.as_str().or_else(|| reason.get("message").and_then(Value::as_str)))
        .filter(|reason| !reason.trim().is_empty());
    let text = match blocked {
        Some(reason) => format!("{label}: {objective} — {}", first_line(reason)),
        None => format!("{label}: {objective}"),
    };
    Some(notice(clip_notice(&text, 800)))
}

/// Keeps the plan-mode flag and reports only a real transition.
fn plan_notice(state: &mut Session, data: &Value) -> Vec<Value> {
    let active = data.get("active").and_then(Value::as_bool).unwrap_or(false);
    if state.plan_active == Some(active) {
        return Vec::new();
    }
    state.plan_active = Some(active);
    vec![notice(if active { "Plan mode is on" } else { "Plan mode is off" })]
}

/// Adopts one route from an event and reports whether the app-visible model or
/// effort changed, so the sidebar and picker follow the session's own log.
fn adopt_route(state: &mut Session, selection: &Value) -> bool {
    let before_model = state.model_value();
    let before_effort = state.effort.clone();
    state.adopt_selection(selection);
    state.model_value() != before_model || state.effort != before_effort
}

/// One durable event of the journal.
fn event(state: &mut Session, event: &Value) -> Vec<Value> {
    let kind = event.get("type").and_then(Value::as_str).unwrap_or("");
    let data = event.get("data").cloned().unwrap_or(Value::Null);
    match kind {
        "turn/start" => {
            state.turn_open = true;
            vec![json!({ "type": "agent_start" })]
        }
        "turn/end" => {
            state.turn_open = false;
            // A program's sub-calls are only worth keeping while it runs; a turn
            // that ended without their result must not leave them to the next one.
            state.subcalls.clear();
            state.open_calls.clear();
            state.workflows.clear();
            let reason = data.get("reason").cloned().unwrap_or(Value::Null);
            let kind = reason.get("kind").and_then(Value::as_str).unwrap_or("completed");
            match kind {
                "completed" | "max-tokens" | "blocked" | "forked" => {
                    vec![json!({ "type": "agent_settled" })]
                }
                "aborted" => vec![json!({ "type": "agent_aborted" })],
                "error" => {
                    let failure = reason.get("error").unwrap_or(&Value::Null);
                    let message = failure
                        .get("message")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|message| !message.is_empty())
                        .unwrap_or("DeepSeek Harness ended the turn with an error");
                    let code = failure.get("code").and_then(Value::as_str).filter(|code| !code.is_empty());
                    let text = match code {
                        Some("AUTH") => "Authentication failed for the model route.".to_owned(),
                        Some(code) if !message.contains(code) => format!("{message} ({code})"),
                        _ => message.to_owned(),
                    };
                    vec![json!({
                        "type": "agent_failed",
                        "error": clip_notice(&text, 2_000),
                    })]
                }
                "interrupted" => vec![json!({
                    "type": "agent_failed",
                    "error": "The DSH process exited before this turn finished.",
                })],
                other => vec![json!({
                    "type": "agent_failed",
                    "error": format!("{} ended the turn: {other}", host::DISPLAY_NAME),
                })],
            }
        }
        // A failed model attempt carries streamed blocks that must not survive
        // into the retried step; the fold drops its draft. The retry itself
        // then says why and when the next attempt starts.
        "assistant/attempt" => vec![json!({ "type": "live_reset" })],
        "llm/retry" => vec![retry_notice(&data)],
        "llm/retry-started" => Vec::new(),
        // Steps are boundaries, not rows: the transcript groups the thinking
        // and calls each assistant message carries.
        "step/start" | "step/end" => Vec::new(),
        // A landed compaction: the host summarised the earlier transcript and
        // replaced it for its own context. The rows stay on screen; the summary
        // and what it replaced become the marker the transcript draws. The
        // `compaction/start` and `compaction/end` events around it say nothing
        // the summary does not, and a failed attempt never reaches this arm.
        "compaction/summary" => {
            let summary = data["summary"]
                .as_array()
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter_map(|block| block.get("text").and_then(Value::as_str))
                        .collect::<Vec<&str>>()
                        .join("")
                })
                .unwrap_or_default();
            let items = data["shadowedSeqs"]
                .as_array()
                .map(|seqs| u64::try_from(seqs.len()).unwrap_or(u64::MAX));
            let tokens_before = data["shadowedTokenCount"].as_u64();
            vec![json!({
                "type": "compaction",
                "summary": summary,
                "items": items,
                "tokensBefore": tokens_before,
            })]
        }
        // The committed message closes the row the deltas opened. It is sent even
        // when its text already streamed: the fold's row is only a row once it is
        // closed, and a step that said nothing but called a tool is exactly the
        // case where that matters.
        "assistant/message" => {
            let message = &data["message"];
            let Some(id) = message.get("id").and_then(Value::as_str) else {
                return Vec::new();
            };
            let content = message["content"]
                .as_array()
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter_map(block_value)
                        .collect::<Vec<Value>>()
                })
                .unwrap_or_default();
            vec![json!({
                "type": "message_end",
                "message": {
                    "role": "assistant",
                    "id": id,
                    "content": content,
                    "timestamp": event["time"].as_i64(),
                },
            })]
        }
        "tool/call" => {
            let Some(id) = data.get("callId").and_then(Value::as_str) else {
                return Vec::new();
            };
            let tool_name = data
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("a tool");
            let arguments = data
                .get("arguments")
                .and_then(Value::as_str)
                .and_then(|text| serde_json::from_str::<Value>(text).ok())
                .filter(Value::is_object)
                .unwrap_or(Value::Null);
            state.open_calls.push((id.to_owned(), tool_name.to_owned()));
            let mut record = json!({
                "type": "tool_execution_start",
                "toolCallId": id,
                "toolName": tool_name,
                "args": arguments,
            });
            if is_dsh_subagent_tool(tool_name, &arguments) {
                let prompt = field(&arguments, "prompt")
                    .or_else(|| field(&arguments, "task"))
                    .map(str::to_owned);
                let role = field(&arguments, "description")
                    .or(prompt.as_deref())
                    .map(|text| clip_notice(first_line(text), 80))
                    .unwrap_or_else(|| "Subagent".to_owned());
                let model = match (field(&arguments, "provider"), field(&arguments, "model")) {
                    (Some(provider), Some(model)) => Some(format!("{provider}/{model}")),
                    (None, Some(model)) => Some(model.to_owned()),
                    _ => None,
                };
                let effort = field(&arguments, "reasoning_effort")
                    .or_else(|| field(&arguments, "effort"))
                    .map(str::to_owned);
                let background = arguments
                    .get("run_in_background")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let subagent = DshSubagent {
                    id: None,
                    role,
                    kind: tool_name.to_owned(),
                    model,
                    effort,
                    status: "running".to_owned(),
                    prompt,
                    activity: None,
                    background,
                    steps: Vec::new(),
                };
                record["details"] = json!({ "subagent": subagent.to_value() });
                state.subagents.insert(id.to_owned(), subagent);
            }
            vec![record]
        }
        "tool/result" => {
            let Some(id) = data.get("message")
                .and_then(|message| message.get("toolCallId"))
                .and_then(Value::as_str)
            else {
                return Vec::new();
            };
            state.open_calls.retain(|(open_id, _)| open_id != id);
            let failed = data["message"]["isError"].as_bool().unwrap_or(false);
            let mut details = details_with_subcalls(
                data.get("meta").filter(|value| !value.is_null()),
                state.subcalls.remove(id),
            );
            if let Some(subagent) = state.subagents.get_mut(id) {
                let text = dsh_content_text(data["message"].get("content"));
                let trimmed = text.trim();
                let meta = data.get("meta").unwrap_or(&Value::Null);
                let meta_job = field(meta, "jobId");
                let meta_child = field(meta, "subagentId").or_else(|| field(meta, "childId"));
                let meta_kind = field(meta, "kind");
                let parsed_job = meta_job.or_else(|| {
                    trimmed
                        .strip_prefix("started background subagent job ")
                        .and_then(|rest| rest.split_whitespace().next())
                        .filter(|word| !word.is_empty())
                });
                let parsed_child = meta_child.or_else(|| {
                    trimmed
                        .strip_prefix("started subagent ")
                        .and_then(|rest| rest.split_whitespace().next())
                        .filter(|word| !word.is_empty())
                });
                let launched_async = !failed
                    && (matches!(meta_kind, Some("background" | "continuable"))
                        || parsed_job.is_some()
                        || parsed_child.is_some());
                if launched_async {
                    subagent.background = true;
                    subagent.status = "running".to_owned();
                    if let Some(job_id) = parsed_job {
                        subagent.id = Some(job_id.to_owned());
                        state.subagent_by_job.insert(job_id.to_owned(), id.to_owned());
                    }
                    if let Some(child_id) = parsed_child {
                        subagent.id = Some(child_id.to_owned());
                        state
                            .subagent_by_child
                            .insert(child_id.to_owned(), id.to_owned());
                    }
                } else {
                    subagent.status = if failed {
                        "failed".to_owned()
                    } else {
                        "completed".to_owned()
                    };
                }
                details = merge_subagent_into_details(details, subagent.to_value());
            }
            let result = json!({
                "content": data["message"]["content"].clone(),
                "details": details,
            });
            vec![json!({
                "type": "tool_execution_end",
                "toolCallId": id,
                "isError": failed,
                "result": result,
            })]
        }
        "tool-workflow/run-start" => dsh_workflow_run_start(state, &data),
        "tool-workflow/agent-start" => dsh_workflow_agent_start(state, event, &data),
        "tool-workflow/agent-end" => dsh_workflow_agent_end(state, event, &data),
        "tool-workflow/run-end" => dsh_workflow_run_end(state, &data),
        // A program's sub-call is a call of its own while the program runs, but it
        // never enters the assistant message: Harness logs it here instead. Both
        // halves publish the program's whole list, so the row is one value rather
        // than a sequence a client has to splice.
        "tool/ptc-dispatch-start" => ptc_dispatch_start(state, event),
        "tool/ptc-dispatch" => ptc_dispatch_settled(state, event),
        // The user's own prompt, echoed when the host delivers it into a turn —
        // immediately for a turn start, later for a queued one. That is the row the
        // transcript shows, and the intent it was sent with comes from the daemon's
        // own expectation of it.
        "user/message" => {
            let source_kind = data["source"]["kind"].as_str();
            let text = data["content"]
                .as_array()
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter_map(|block| block.get("text").and_then(Value::as_str))
                        .collect::<Vec<&str>>()
                        .join("")
                })
                .unwrap_or_default();
            if matches!(source_kind, Some("subagent-settled" | "subagent-report"))
                && let Some(sender) = data["source"]["senderSessionId"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                && let Some(call_id) = state.subagent_by_child.get(sender).cloned()
                && let Some(subagent) = state.subagents.get_mut(&call_id)
            {
                let summary = data["source"]["summary"]
                    .as_str()
                    .map(str::trim)
                    .filter(|text| !text.is_empty());
                let lower = summary.unwrap_or(text.as_str()).to_ascii_lowercase();
                subagent.status = if lower.contains("failed") || lower.contains("error") {
                    "failed".to_owned()
                } else if lower.contains("cancel") || lower.contains("abort") {
                    "cancelled".to_owned()
                } else {
                    "completed".to_owned()
                };
                let report = if !text.trim().is_empty() {
                    text.trim()
                } else {
                    summary.unwrap_or_default()
                };
                if !report.is_empty() {
                    subagent.activity = Some(clip_notice(first_line(report), 120));
                    let step = json!({
                        "kind": "text",
                        "text": clip_notice(report, 1_000),
                    });
                    if subagent.steps.last() != Some(&step) {
                        subagent.steps.push(step);
                    }
                }
                let mut update = json!({
                    "type": "tool_execution_update",
                    "toolCallId": call_id,
                    "details": { "subagent": subagent.to_value() },
                });
                if !report.is_empty() {
                    update["output"] = json!(report);
                }
                return vec![update];
            }
            if source_kind != Some("user") || text.trim().is_empty() {
                return Vec::new();
            }
            vec![json!({
                "type": "message_end",
                "message": { "role": "user", "content": [{ "type": "text", "text": text }] },
            })]
        }
        // Harness names its own sessions, and the row follows that name while it
        // is still the default: the projection records it from a `get_state`
        // answer, which is the same route a renamed session takes.
        "session/title" => match data.get("title").and_then(Value::as_str) {
            Some(title) if !title.trim().is_empty() => {
                let mut record = state_record(state);
                record["data"]["sessionName"] = json!(title);
                vec![record]
            }
            _ => Vec::new(),
        },
        "model/selection" => {
            if adopt_route(state, &data) {
                vec![state_record(state)]
            } else {
                Vec::new()
            }
        }
        "request/header" => {
            let config = data.get("header").and_then(|header| header.get("config"));
            match config {
                Some(config) if adopt_route(state, config) => vec![state_record(state)],
                _ => Vec::new(),
            }
        }
        "request/context" => {
            let Some(window) = data.get("contextWindow").and_then(Value::as_u64) else {
                return Vec::new();
            };
            if state.meter.context_size == Some(window) {
                return Vec::new();
            }
            state.meter.context_size = Some(window);
            vec![usage_record(state)]
        }
        "permission/preset" => {
            let Some(preset) = data.get("preset").and_then(Value::as_str).filter(|preset| !preset.is_empty()) else {
                return Vec::new();
            };
            if state.preset.as_deref() == Some(preset) {
                return Vec::new();
            }
            state.preset = Some(preset.to_owned());
            vec![json!({ "type": "work_mode_update", "mode": preset })]
        }
        "agent-preset/selected" => {
            if let Some(preset) = data.get("agentPreset").and_then(Value::as_str).filter(|preset| !preset.is_empty()) {
                state.agent_preset = Some(preset.to_owned());
            }
            Vec::new()
        }
        "plan/mode" => plan_notice(state, &data),
        "todo/write" => vec![todos_update(data.get("todos").unwrap_or(&Value::Null))],
        "goal/change" => goal_notice(&data).into_iter().collect(),
        /* Durable records whose effect already reaches this app by its own route:
         * tool results and sub-calls, the job roster stream, command responses,
         * interactive approval waterfalls, permission projections, the compaction
         * summary, or the model catalog. Context messages, feedback, schedules,
         * team/workflow internals and child-session metadata have no transcript or
         * control in this app; they are still known so a newer host logs only a
         * genuinely new event type. */
        kind if known_session_event(kind) => Vec::new(),
        other => {
            eprintln!("nexo-dsh: an unhandled session event `{other}`");
            Vec::new()
        }
    }
}

/// One content block, in the shape the transcript's blocks have.
fn block_value(block: &Value) -> Option<Value> {
    match block.get("type").and_then(Value::as_str)? {
        "text" => Some(json!({
            "type": "text",
            "text": block.get("text").and_then(Value::as_str).unwrap_or_default(),
        })),
        "reasoning" => Some(json!({
            "type": "thinking",
            "thinking": block.get("text").and_then(Value::as_str).unwrap_or_default(),
        })),
        "tool-call" => {
            let id = block.get("id").and_then(Value::as_str)?;
            let name = block.get("name").and_then(Value::as_str)?;
            let arguments = block
                .get("arguments")
                .and_then(Value::as_str)
                .and_then(|text| serde_json::from_str::<Value>(text).ok())
                .filter(Value::is_object)
                .unwrap_or(Value::Null);
            Some(json!({
                "type": "toolCall",
                "id": id,
                "name": name,
                "arguments": arguments,
            }))
        }
        _ => None,
    }
}

/// One process-local assistant frame: the token deltas.
fn chunk(state: &mut Session, frame: &Value) -> Vec<Value> {
    match frame.get("type").and_then(Value::as_str).unwrap_or("") {
        "start" => {
            if let Some(attempt) = frame.get("attemptId").and_then(Value::as_str) {
                state.streamed.remove(attempt);
            }
            Vec::new()
        }
        "end" => {
            if let Some(attempt) = frame.get("attemptId").and_then(Value::as_str) {
                state.streamed.insert(attempt.to_owned());
            }
            Vec::new()
        }
        "chunk" => {
            let chunk = &frame["chunk"];
            match chunk.get("type").and_then(Value::as_str).unwrap_or("") {
                "text-delta" => delta("text_delta", chunk),
                "reasoning-delta" => delta("thinking_delta", chunk),
                "block-start" => {
                    if chunk.get("blockType").and_then(Value::as_str) != Some("reasoning") {
                        return Vec::new();
                    }
                    let index = chunk.get("index").and_then(Value::as_u64).unwrap_or(0) as u32;
                    vec![json!({
                        "type": "message_update",
                        "assistantMessageEvent": { "type": "thinking_start", "contentIndex": index },
                    })]
                }
                "block-end" => {
                    let block = chunk.get("block").unwrap_or(&Value::Null);
                    if block.get("type").and_then(Value::as_str) != Some("reasoning") {
                        return Vec::new();
                    }
                    let index = chunk.get("index").and_then(Value::as_u64).unwrap_or(0) as u32;
                    let content = block.get("text").and_then(Value::as_str).unwrap_or("");
                    vec![json!({
                        "type": "message_update",
                        "assistantMessageEvent": {
                            "type": "thinking_end",
                            "contentIndex": index,
                            "content": content,
                        },
                    })]
                }
                _ => Vec::new(),
            }
        }
        _ => Vec::new(),
    }
}

fn delta(kind: &str, chunk: &Value) -> Vec<Value> {
    let text = chunk.get("text").and_then(Value::as_str).unwrap_or("");
    if text.is_empty() {
        return Vec::new();
    }
    let mut event = json!({ "type": kind, "delta": text });
    if let Some(index) = chunk.get("index").and_then(Value::as_u64) {
        event["contentIndex"] = json!(index);
    }
    vec![json!({
        "type": "message_update",
        "assistantMessageEvent": event,
    })]
}

/// A decision the host wants made: it becomes the daemon's dialog, and the answer
/// goes back with the host's own event id.
fn waterfall(state: &mut Session, frame: &Value) -> Vec<Value> {
    let Some(event_id) = frame.get("eventId").and_then(Value::as_str) else {
        return Vec::new();
    };
    match frame.get("event").and_then(Value::as_str).unwrap_or("") {
        "approval/request" => {
            state.next_question += 1;
            let dialog_id = format!("dsh-q{}", state.next_question);
            state.questions.insert(
                dialog_id.clone(),
                PendingQuestion::Approval {
                    event_id: event_id.to_owned(),
                },
            );
            let tool = frame["request"]["toolName"]
                .as_str()
                .filter(|name| !name.is_empty())
                .unwrap_or("a tool");
            let reason = frame["request"]["reason"]
                .as_str()
                .filter(|text| !text.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{} is asking to run {tool}", host::DISPLAY_NAME));
            vec![json!({
                "type": "extension_ui_request",
                "id": dialog_id,
                "method": "select",
                "title": format!("Allow {tool}?"),
                "message": reason,
                "options": [ALLOW_LABEL, DENY_LABEL],
            })]
        }
        "user-questions/request" => {
            let Some((asked, questions)) = user_questions(&frame["request"]) else {
                eprintln!("nexo-dsh: a user-questions/request carried no displayable question");
                return Vec::new();
            };
            state.next_question += 1;
            let dialog_id = format!("dsh-q{}", state.next_question);
            state.questions.insert(
                dialog_id.clone(),
                PendingQuestion::Ask {
                    event_id: event_id.to_owned(),
                    questions: asked,
                },
            );
            vec![json!({
                "type": "extension_ui_request",
                "id": dialog_id,
                "method": "ask",
                "title": format!("{} is asking", host::DISPLAY_NAME),
                "questions": questions,
            })]
        }
        other => {
            eprintln!("nexo-dsh: declining a `{other}` the daemon cannot surface");
            Vec::new()
        }
    }
}

/// The host's structured questions, in the two forms the daemon's dialog needs:
/// the `ask` questions the UI draws, and the smaller record that maps the answer
/// strings back to the host's structured answer items.
///
/// The host's vocabulary is a selection plus optional custom text, so a question
/// with options is a `select` with free text; one without is a text question.
fn user_questions(request: &Value) -> Option<(Vec<AskedQuestion>, Vec<Value>)> {
    let raw = request.get("questions").and_then(Value::as_array)?;
    let mut asked = Vec::with_capacity(raw.len());
    let mut records = Vec::with_capacity(raw.len());
    for question in raw {
        let Some(id) = question
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        else {
            continue;
        };
        let Some(prompt) = question
            .get("question")
            .and_then(Value::as_str)
            .filter(|prompt| !prompt.trim().is_empty())
        else {
            continue;
        };
        let mut option_labels = Vec::new();
        let mut options = Vec::new();
        for entry in question
            .get("options")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let (label, description) = match entry {
                Value::String(label) => (label.as_str(), None),
                Value::Object(detail) => {
                    let Some(label) = detail.get("label").and_then(Value::as_str) else {
                        continue;
                    };
                    (
                        label,
                        detail.get("description").and_then(Value::as_str),
                    )
                }
                _ => continue,
            };
            if label.trim().is_empty() {
                continue;
            }
            option_labels.push(label.to_owned());
            let mut option = serde_json::Map::new();
            option.insert("label".to_owned(), json!(label));
            if let Some(description) = description.filter(|text| !text.trim().is_empty()) {
                option.insert("description".to_owned(), json!(description));
            }
            options.push(Value::Object(option));
        }
        let multi_select = question
            .get("multiSelect")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let text_question = option_labels.is_empty();
        let mut record = serde_json::Map::new();
        record.insert("id".to_owned(), json!(id));
        record.insert(
            "kind".to_owned(),
            json!(if text_question { "text" } else { "select" }),
        );
        record.insert("prompt".to_owned(), json!(prompt));
        if let Some(description) = question
            .get("detail")
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty())
        {
            record.insert("description".to_owned(), json!(description));
        }
        if let Some(header) = question
            .get("header")
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty())
        {
            record.insert("header".to_owned(), json!(header));
        }
        if !options.is_empty() {
            record.insert("options".to_owned(), Value::Array(options));
        }
        if multi_select {
            record.insert("multiSelect".to_owned(), json!(true));
        }
        // Like Claude's question card, a choice also accepts a custom answer. An
        // approval intent is the host's fixed decision menu, not an invitation to
        // type one: its caller only accepts an exact offered label.
        let approval_intent = question
            .get("intent")
            .and_then(|intent| intent.get("kind"))
            .and_then(Value::as_str)
            == Some("approval");
        record.insert(
            "freeform".to_owned(),
            json!(!text_question && !approval_intent),
        );
        asked.push(AskedQuestion {
            id: id.to_owned(),
            options: option_labels,
            multi_select,
        });
        records.push(Value::Object(record));
    }
    (!records.is_empty()).then_some((asked, records))
}

/// The host settled or cancelled a pending waterfall without this daemon
/// answering it: its deadline passed, another client answered, or its agent
/// context was released. Clear the dialog a client may still be showing.
fn cancelled(state: &mut Session, event_id: &str) -> Vec<Value> {
    let dialogs: Vec<String> = state
        .questions
        .iter()
        .filter(|(_, pending)| pending.event_id() == event_id)
        .map(|(dialog, _)| dialog.clone())
        .collect();
    dialogs
        .into_iter()
        .map(|dialog| {
            state.questions.remove(&dialog);
            json!({
                "type": "extension_ui_response",
                "id": dialog,
                "cancelled": true,
            })
        })
        .collect()
}

/// The host's model catalog, flattened to the rows the picker draws, straight from
/// the value a host call answered with.
#[must_use]
pub fn catalog_values(catalog: &Value) -> Vec<Value> {
    model_values(&catalog_models(catalog))
}

/// The same rows, for a session that already flattened its catalog.
///
/// The efforts travel with the row because they belong to the route, not to the
/// session that runs it: a composer whose thread does not exist yet has no session
/// to ask, and the host's catalog already knows which levels each route declares.
#[must_use]
pub fn model_values(rows: &[ModelRow]) -> Vec<Value> {
    rows.iter()
        .map(|model| {
            json!({
                "provider": model.provider,
                "id": model.id,
                "name": model.name,
                "levels": model.efforts,
            })
        })
        .collect()
}

/// The host's model catalog, flattened to the rows the picker draws.
fn catalog_models(catalog: &Value) -> Vec<ModelRow> {
    let mut rows = Vec::new();
    let Some(groups) = catalog.get("groups").and_then(Value::as_array) else {
        return rows;
    };
    for group in groups {
        let provider = group.get("id").and_then(Value::as_str).unwrap_or_default();
        let Some(models) = group.get("models").and_then(Value::as_array) else {
            continue;
        };
        for model in models {
            let Some(id) = model.get("id").and_then(Value::as_str) else {
                continue;
            };
            let name = model
                .get("name")
                .and_then(Value::as_str)
                .filter(|name| !name.is_empty())
                .unwrap_or(id);
            let efforts = model["reasoning"]["efforts"]
                .as_array()
                .map(|efforts| {
                    efforts
                        .iter()
                        .filter_map(|effort| effort.get("id").and_then(Value::as_str))
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            rows.push(ModelRow {
                provider: provider.to_owned(),
                id: id.to_owned(),
                name: name.to_owned(),
                efforts,
            });
        }
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_prompt_id_names_the_stream_that_minted_it() {
        // The host refuses a request id it finds in the session's own log, so the
        // prompt that resumes a conversation must not carry the id of the prompt
        // that opened it — a counter alone restarts at 1 with every daemon.
        let mut first = Session::default();
        assert_eq!(first.next_prompt("dsh-1-100-1"), "dsh-1-100-1-p1");
        assert_eq!(first.next_prompt("dsh-1-100-1"), "dsh-1-100-1-p2");

        let mut resumed = Session::default();
        assert_eq!(resumed.next_prompt("dsh-2-200-1"), "dsh-2-200-1-p1");
        assert_ne!(resumed.next_prompt("dsh-2-200-1"), "dsh-1-100-1-p1");
    }

    fn session() -> Session {
        Session {
            id: "session-1".to_owned(),
            ..Session::default()
        }
    }

    #[test]
    fn a_reasoning_block_boundary_becomes_the_boundary_records() {
        let mut state = session();
        let started = chunk(
            &mut state,
            &json!({
                "type": "chunk",
                "chunk": { "type": "block-start", "index": 2, "blockType": "reasoning" },
            }),
        );
        assert_eq!(
            started,
            vec![json!({
                "type": "message_update",
                "assistantMessageEvent": { "type": "thinking_start", "contentIndex": 2 },
            })]
        );
        let ended = chunk(
            &mut state,
            &json!({
                "type": "chunk",
                "chunk": {
                    "type": "block-end",
                    "index": 2,
                    "block": { "type": "reasoning", "text": "full final chain" },
                },
            }),
        );
        assert_eq!(
            ended,
            vec![json!({
                "type": "message_update",
                "assistantMessageEvent": {
                    "type": "thinking_end",
                    "contentIndex": 2,
                    "content": "full final chain",
                },
            })]
        );
    }

    #[test]
    fn the_hosts_preset_catalog_keeps_the_live_options_in_order() {
        // The catalog is the host's own: `options` is what a session can
        // switch to, including the experimental `auto` while its integration
        // is live. `defaultOptions` is only the default table, so adopting
        // it would drop `auto` from a picker that should offer it.
        let mut state = session();
        state.adopt_presets(&json!({
            "options": [
                { "value": "workspace-write", "name": "workspace-write",
                  "description": "Write inside the workspace and permitted temporary directories; wider retries require approval." },
                { "value": "danger-full-access", "name": "danger-full-access",
                  "description": "Full file access without approval prompts." },
                { "value": "auto", "name": "auto",
                  "description": "Run without a sandbox after an experimental same-model review of every tool call." },
            ],
            "defaultOptions": [
                { "value": "workspace-write", "name": "workspace-write",
                  "description": "Write inside the workspace and permitted temporary directories; wider retries require approval." },
                { "value": "danger-full-access", "name": "danger-full-access",
                  "description": "Full file access without approval prompts." },
            ],
            "defaultPreset": "workspace-write",
        }));
        assert_eq!(
            state.presets,
            vec![
                WorkModeOption {
                    id: "workspace-write".to_owned(),
                    name: "workspace-write".to_owned(),
                    description: Some("Write inside the workspace and permitted temporary directories; wider retries require approval.".to_owned()),
                },
                WorkModeOption {
                    id: "danger-full-access".to_owned(),
                    name: "danger-full-access".to_owned(),
                    description: Some("Full file access without approval prompts.".to_owned()),
                },
                WorkModeOption {
                    id: "auto".to_owned(),
                    name: "auto".to_owned(),
                    description: Some("Run without a sandbox after an experimental same-model review of every tool call.".to_owned()),
                },
            ]
        );
    }

    #[test]
    fn a_catalog_without_options_leaves_the_presets_as_they_were() {
        // A host that answers with a shape this build does not read keeps the
        // last catalog it did answer with, rather than emptying the picker.
        let mut state = session();
        state.adopt_presets(&json!({
            "options": [{ "value": "workspace-write", "name": "workspace-write" }],
        }));
        state.adopt_presets(&json!({ "defaultPreset": "workspace-write" }));
        assert_eq!(state.presets.len(), 1);
        assert_eq!(state.presets[0].id, "workspace-write");
    }

    #[test]
    fn a_block_boundary_of_some_other_block_type_is_not_a_thinking_record() {
        let mut state = session();
        let started = chunk(
            &mut state,
            &json!({
                "type": "chunk",
                "chunk": { "type": "block-start", "index": 0, "blockType": "text" },
            }),
        );
        assert!(started.is_empty());
        let ended = chunk(
            &mut state,
            &json!({
                "type": "chunk",
                "chunk": {
                    "type": "block-end",
                    "index": 0,
                    "block": { "type": "text", "text": "answer" },
                },
            }),
        );
        assert!(ended.is_empty());
    }

    #[test]
    fn a_streamed_text_delta_becomes_a_text_delta_record() {
        let mut state = session();
        let records = chunk(
            &mut state,
            &json!({
                "type": "chunk",
                "chunk": { "type": "text-delta", "text": "Hel" },
            }),
        );
        assert_eq!(
            records,
            vec![json!({
                "type": "message_update",
                "assistantMessageEvent": { "type": "text_delta", "delta": "Hel" },
            })]
        );
        let thoughts = chunk(
            &mut state,
            &json!({
                "type": "chunk",
                "chunk": { "type": "reasoning-delta", "text": "thinking" },
            }),
        );
        assert_eq!(thoughts[0]["assistantMessageEvent"]["type"], json!("thinking_delta"));
    }

    #[test]
    fn a_committed_message_carries_its_blocks_in_the_transcripts_shape() {
        let mut state = session();
        let records = event(
            &mut state,
            &json!({
                "type": "assistant/message",
                "time": 1_700_000_000_000_i64,
                "data": {
                    "message": {
                        "id": "a-1",
                        "role": "assistant",
                        "content": [
                            { "type": "reasoning", "text": "plan" },
                            { "type": "text", "text": "Listing them." },
                            { "type": "tool-call", "id": "call-1", "name": "bash",
                              "arguments": "{\"command\":\"ls\"}" },
                        ],
                    },
                },
            }),
        );
        let content = &records[0]["message"]["content"];
        assert_eq!(content[0], json!({ "type": "thinking", "thinking": "plan" }));
        assert_eq!(content[1], json!({ "type": "text", "text": "Listing them." }));
        assert_eq!(
            content[2],
            json!({ "type": "toolCall", "id": "call-1", "name": "bash",
                     "arguments": { "command": "ls" } })
        );
    }

    #[test]
    fn a_tool_call_and_its_result_are_one_lifecycle() {
        let mut state = session();
        let started = event(
            &mut state,
            &json!({
                "type": "tool/call",
                "data": { "callId": "c-1", "name": "bash", "arguments": "{\"command\":\"ls\"}" },
            }),
        );
        assert_eq!(started[0]["type"], json!("tool_execution_start"));
        assert_eq!(started[0]["args"], json!({ "command": "ls" }));

        let ended = event(
            &mut state,
            &json!({
                "type": "tool/result",
                "data": { "message": { "toolCallId": "c-1", "isError": false,
                                       "content": [{ "type": "text", "text": "a.txt" }] } },
            }),
        );
        assert_eq!(ended[0]["type"], json!("tool_execution_end"));
        assert_eq!(ended[0]["isError"], json!(false));
    }

    #[test]
    fn a_program_reports_the_subcalls_it_dispatched_and_the_result_keeps_them() {
        let mut state = session();
        event(
            &mut state,
            &json!({
                "type": "tool/call",
                "data": {
                    "callId": "run-1",
                    "name": "run_code",
                    "arguments": "{\"code\":\"tools.bash({command: 'ls'})\",\"description\":\"List files\"}",
                },
            }),
        );
        let started = event(
            &mut state,
            &json!({
                "type": "tool/ptc-dispatch-start",
                "time": 10,
                "data": {
                    "rootCallId": "run-1",
                    "parentCallId": "run-1",
                    "subCallId": "run-1:ptc:1",
                    "name": "bash",
                    "arguments": { "command": "ls" },
                },
            }),
        );
        // The program itself keeps running; the update only says what it called.
        assert_eq!(started[0]["type"], json!("tool_execution_update"));
        assert_eq!(started[0]["toolCallId"], json!("run-1"));
        assert_eq!(started[0]["details"]["subCalls"][0]["id"], json!("run-1:ptc:1"));
        assert_eq!(started[0]["details"]["subCalls"][0]["state"], json!("running"));

        let settled = event(
            &mut state,
            &json!({
                "type": "tool/ptc-dispatch",
                "time": 12,
                "data": {
                    "rootCallId": "run-1",
                    "parentCallId": "run-1",
                    "subCallId": "run-1:ptc:1",
                    "name": "bash",
                    "arguments": { "command": "ls" },
                    "isError": false,
                    "content": [{ "type": "text", "text": "a.txt\n" }],
                },
            }),
        );
        let called = &settled[0]["details"]["subCalls"][0];
        assert_eq!(called["state"], json!("done"));
        assert_eq!(called["output"], json!("a.txt\n"));
        assert_eq!(called["startedAtMs"], json!(10));
        assert_eq!(called["endedAtMs"], json!(12));

        let ended = event(
            &mut state,
            &json!({
                "type": "tool/result",
                "data": {
                    "meta": { "language": "typescript" },
                    "message": {
                        "toolCallId": "run-1",
                        "isError": false,
                        "content": [{ "type": "text", "text": "listed" }],
                    },
                },
            }),
        );
        let details = &ended[0]["result"]["details"];
        assert_eq!(details["language"], json!("typescript"));
        assert_eq!(details["subCalls"][0]["name"], json!("bash"));
        assert!(!state.subcalls.contains_key("run-1"), "a settled program drops its list");
    }

    #[test]
    fn a_failed_subcall_still_names_its_error() {
        let mut state = session();
        event(
            &mut state,
            &json!({
                "type": "tool/ptc-dispatch",
                "data": {
                    "rootCallId": "run-1",
                    "parentCallId": "run-1",
                    "subCallId": "run-1:ptc:1",
                    "name": "bash",
                    "arguments": { "command": "false" },
                    "isError": true,
                    "content": [],
                    "error": { "name": "ToolError", "code": "NONZERO_EXIT" },
                },
            }),
        );
        let update = ptc_update(
            "run-1",
            state.subcalls.get("run-1").expect("the dispatched call"),
        );
        let call = &update["details"]["subCalls"][0];
        assert_eq!(call["state"], json!("failed"));
        assert_eq!(call["output"], json!("ToolError: NONZERO_EXIT"));
    }

    #[test]
    fn a_turn_that_failed_is_closed_as_failed_not_completed() {
        let mut state = session();
        let records = event(
            &mut state,
            &json!({ "type": "turn/end", "data": { "reason": { "kind": "error" } } }),
        );
        assert_eq!(records[0]["type"], json!("agent_failed"));
        assert!(!state.turn_open);
    }

    #[test]
    fn a_compaction_summary_becomes_the_marker_record() {
        let mut state = session();
        let records = event(
            &mut state,
            &json!({
                "type": "compaction/summary",
                "data": {
                    "compactionId": "c-1",
                    "summary": [
                        { "type": "text", "text": "Earlier: listed the checkout." },
                        { "type": "text", "text": " Then started the transport." },
                    ],
                    "shadowedRange": { "start": 1, "end": 9 },
                    "shadowedSeqs": [1, 3, 5, 7, 9],
                    "shadowedTokenCount": 48_210,
                    "provider": "deepseek",
                    "model": "deepseek-v4-flash",
                },
            }),
        );
        assert_eq!(
            records,
            vec![json!({
                "type": "compaction",
                "summary": "Earlier: listed the checkout. Then started the transport.",
                "items": 5,
                "tokensBefore": 48_210,
            })]
        );
    }

    #[test]
    fn only_a_line_that_names_a_known_command_is_one() {
        let mut state = session();
        state.adopt_commands(&json!([
            { "name": "permission", "description": "switch access" },
            { "name": "model" },
        ]));
        assert_eq!(state.commands[0].description, "switch access");
        assert_eq!(state.command_in("/permission read-only"), Some("permission".to_owned()));
        assert_eq!(state.command_in("  /MODEL x"), Some("model".to_owned()));
        // A sentence starting with a path is a sentence.
        assert_eq!(state.command_in("/tmp/x is broken"), None);
        // An unknown word is not a command this session has.
        assert_eq!(state.command_in("/deploy now"), None);
        assert_eq!(state.command_in("no slash at all"), None);
    }

    #[test]
    fn the_meters_two_projections_become_one_row() {
        let mut state = session();
        let records = projection(
            &mut state,
            &json!({
                "type": "projection",
                "sessionId": "session-1",
                "changes": [{
                    "key": "tokenUsage",
                    "val": {
                        "uncachedInputTokens": 9_100,
                        "outputTokens": 1_250,
                        "cacheReadTokens": 31_000,
                        "cacheWriteTokens": 0,
                    },
                }],
            }),
        );
        assert_eq!(records.len(), 1);
        assert_eq!(records[0]["type"], json!("usage_update"));
        assert_eq!(records[0]["inputTokens"], json!(9_100));

        let more = projection(
            &mut state,
            &json!({
                "type": "projection",
                "sessionId": "session-1",
                "changes": [{
                    "key": "contextPressure",
                    "val": { "projectedTokens": 12_400, "contextWindow": 200_000 },
                }],
            }),
        );
        // The buckets are still there: the row is the whole picture, not the key
        // that just moved.
        assert_eq!(more[0]["inputTokens"], json!(9_100));
        assert_eq!(more[0]["contextUsed"], json!(12_400));
        assert_eq!(more[0]["contextSize"], json!(200_000));
    }

    #[test]
    fn a_jobs_output_stream_fills_the_tail_the_roster_does_not_carry() {
        let mut state = session();
        state.adopt_jobs(&json!([
            { "id": "bash-1", "kind": "bash", "label": "npm run dev", "status": "running",
              "startedAt": 1_700_000_000_000i64 },
        ]));
        assert_eq!(state.open_job_ids(), vec!["bash-1".to_owned()]);

        let first = state
            .job_frame(
                "bash-1",
                &json!({ "type": "output", "chunks": [
                    { "at": 0, "text": "ready in 412 ms\n", "channel": "stdout" },
                ], "next": 17 }),
            )
            .expect("a row");
        assert_eq!(first["output"], json!("ready in 412 ms\n"));

        // A roster frame that repeats the job keeps the bytes already read.
        let again = state.adopt_jobs(&json!([
            { "id": "bash-1", "kind": "bash", "label": "npm run dev", "status": "running",
              "startedAt": 1_700_000_000_000i64 },
        ]));
        assert_eq!(again[0]["output"], json!("ready in 412 ms\n"));

        // The settled status closes the row, and no output stream is worth opening.
        let settled = state
            .job_frame(
                "bash-1",
                &json!({ "type": "status", "job": {
                    "id": "bash-1", "status": "completed", "detail": "exit code: 0",
                    "finishedAt": 1_700_000_002_000i64,
                }}),
            )
            .expect("a row");
        assert_eq!(settled["status"], json!("completed"));
        assert_eq!(settled["completedAt"], json!(1_700_000_002_000i64));
        assert!(state.open_job_ids().is_empty());
    }

    #[test]
    fn the_job_roster_is_reconciled_by_id() {
        let mut state = session();
        let first = state.adopt_jobs(&json!([
            { "id": "bash-1", "kind": "bash", "label": "npm run dev", "status": "running",
              "progress": "compiling", "startedAt": 1_700_000_000_000i64 },
        ]));
        assert_eq!(first.len(), 1);
        assert_eq!(first[0]["type"], json!("job_update"));
        assert_eq!(first[0]["detail"], json!("compiling"));

        // The host re-sends the whole set; a job that settled is an update, and one
        // it dropped is a removal.
        let second = state.adopt_jobs(&json!([
            { "id": "bash-1", "kind": "bash", "label": "npm run dev", "status": "completed",
              "detail": "exit code: 0", "startedAt": 1_700_000_000_000i64,
              "finishedAt": 1_700_000_002_000i64 },
            { "id": "bash-2", "kind": "bash", "label": "sleep 30", "status": "running",
              "startedAt": 1_700_000_001_000i64 },
        ]));
        assert_eq!(second.len(), 2, "{second:?}");
        assert_eq!(second[0]["status"], json!("completed"));
        assert_eq!(second[1]["id"], json!("bash-2"));

        let empty = state.adopt_jobs(&json!([]));
        assert_eq!(empty.len(), 2, "both are gone now");
        assert!(empty.iter().all(|record| record["type"] == json!("job_remove")));
    }

    #[test]
    fn the_hosts_queue_rows_keep_their_own_ids() {
        let mut state = session();
        let records = projection(
            &mut state,
            &json!({
                "type": "projection",
                "sessionId": "session-1",
                "changes": [{
                    "key": "inbox",
                    "val": {
                        "next-step": [{
                            "id": "item-1",
                            "role": "user",
                            "content": [{ "type": "text", "text": "this instead" }],
                            "source": { "kind": "user" },
                        }],
                        "next-turn": [{
                            "id": "item-2",
                            "role": "user",
                            "content": [{ "type": "text", "text": "and then that" }],
                            "source": { "kind": "user" },
                        }],
                    },
                }],
            }),
        );
        assert_eq!(records.len(), 1);
        assert_eq!(records[0]["type"], json!("queue_update"));
        assert_eq!(
            records[0]["steering"],
            json!([{ "id": "item-1", "text": "this instead" }])
        );
        assert_eq!(
            records[0]["followUp"],
            json!([{ "id": "item-2", "text": "and then that" }])
        );
    }

    #[test]
    fn a_prompt_is_echoed_when_the_host_delivers_it_and_context_is_not() {
        let mut state = session();
        let prompt = event(
            &mut state,
            &json!({
                "type": "user/message",
                "data": {
                    "role": "user",
                    "content": [{ "type": "text", "text": "list the files" }],
                    "source": { "kind": "user", "rpcId": "nexo-1" },
                },
            }),
        );
        assert_eq!(prompt[0]["type"], json!("message_end"));
        assert_eq!(prompt[0]["message"]["role"], json!("user"));

        // The host also writes context in as user messages; those are not rows.
        let context = event(
            &mut state,
            &json!({
                "type": "user/message",
                "data": {
                    "role": "user",
                    "content": [{ "type": "text", "text": "Current runtime context." }],
                    "source": { "kind": "runtime-context" },
                },
            }),
        );
        assert!(context.is_empty());
    }

    #[test]
    fn a_permission_ask_becomes_a_dialog_and_keeps_the_hosts_id() {
        let mut state = session();
        let records = waterfall(
            &mut state,
            &json!({
                "type": "waterfall",
                "eventId": "evt-1",
                "event": "approval/request",
                "request": { "toolName": "bash", "reason": "writes outside the workspace" },
                "agentId": "session-1",
            }),
        );
        let dialog = &records[0];
        assert_eq!(dialog["type"], json!("extension_ui_request"));
        assert_eq!(dialog["method"], json!("select"));
        assert_eq!(dialog["options"], json!([ALLOW_LABEL, DENY_LABEL]));
        let id = dialog["id"].as_str().expect("a dialog id").to_owned();
        let pending = state.take_question(&id).expect("the pending decision");
        assert_eq!(pending.event_id(), "evt-1");
        assert!(matches!(pending, PendingQuestion::Approval { .. }));
        assert_eq!(state.take_question(&id), None, "an answer is taken once");
    }

    #[test]
    fn a_user_question_becomes_the_ask_dialog() {
        let mut state = session();
        let records = waterfall(
            &mut state,
            &json!({
                "type": "waterfall",
                "eventId": "evt-2",
                "event": "user-questions/request",
                "request": {
                    "questions": [
                        {
                            "id": "approach",
                            "question": "Which approach should we use?",
                            "header": "Approach",
                            "detail": "Pick one.",
                            "options": [
                                { "label": "Fast", "description": "Smaller change." },
                                { "label": "Thorough" }
                            ]
                        },
                        {
                            "id": "extras",
                            "question": "Which extras do you want?",
                            "options": [{ "label": "Tests" }, { "label": "Docs" }],
                            "multiSelect": true
                        },
                        {
                            "id": "note",
                            "question": "Anything else?"
                        }
                    ]
                },
                "agentId": "session-1",
            }),
        );
        assert_eq!(records.len(), 1);
        let dialog = &records[0];
        assert_eq!(dialog["type"], json!("extension_ui_request"));
        assert_eq!(dialog["method"], json!("ask"));
        assert_eq!(dialog["title"], json!("DeepSeek Harness is asking"));
        let questions = dialog["questions"].as_array().expect("questions");
        assert_eq!(questions.len(), 3);
        assert_eq!(questions[0]["id"], json!("approach"));
        assert_eq!(questions[0]["kind"], json!("select"));
        assert_eq!(questions[0]["prompt"], json!("Which approach should we use?"));
        assert_eq!(questions[0]["header"], json!("Approach"));
        assert_eq!(questions[0]["description"], json!("Pick one."));
        assert_eq!(questions[0]["freeform"], json!(true));
        assert_eq!(
            questions[0]["options"],
            json!([
                { "label": "Fast", "description": "Smaller change." },
                { "label": "Thorough" }
            ])
        );
        assert_eq!(questions[1]["multiSelect"], json!(true));
        assert_eq!(questions[2]["kind"], json!("text"));
        assert_eq!(questions[2]["freeform"], json!(false));
        assert!(questions[2].get("options").is_none());

        let id = dialog["id"].as_str().expect("a dialog id").to_owned();
        let pending = state.take_question(&id).expect("the pending question");
        assert_eq!(pending.event_id(), "evt-2");
        assert!(matches!(pending, PendingQuestion::Ask { .. }));
    }

    #[test]
    fn a_user_question_answer_takes_the_hosts_structured_shape() {
        let mut state = session();
        let records = waterfall(
            &mut state,
            &json!({
                "type": "waterfall",
                "eventId": "evt-3",
                "event": "user-questions/request",
                "request": {
                    "questions": [
                        {
                            "id": "approach",
                            "question": "Which approach?",
                            "options": [{ "label": "Fast" }, { "label": "Thorough" }]
                        },
                        {
                            "id": "extras",
                            "question": "Which extras?",
                            "options": [{ "label": "Tests" }, { "label": "Docs" }],
                            "multiSelect": true
                        },
                        {
                            "id": "note",
                            "question": "Anything else?"
                        }
                    ]
                },
                "agentId": "session-1",
            }),
        );
        let id = records[0]["id"].as_str().expect("a dialog id");
        let pending = state.take_question(id).expect("the pending question");
        let value = json!({
            "answers": [
                { "id": "approach", "answer": "Thorough" },
                { "id": "extras", "answer": "Tests, Docs" },
                { "id": "note", "answer": "Use the fast path" }
            ]
        })
        .to_string();
        let outcome = pending.outcome(false, Some(&value)).expect("an outcome");
        assert_eq!(outcome["kind"], json!("result"));
        assert_eq!(
            outcome["value"]["answers"],
            json!([
                { "id": "approach", "selected": ["Thorough"] },
                { "id": "extras", "selected": ["Tests", "Docs"] },
                { "id": "note", "selected": [], "custom": "Use the fast path" }
            ])
        );
    }

    #[test]
    fn a_custom_user_question_answer_is_not_forced_into_an_option() {
        let mut state = session();
        let records = waterfall(
            &mut state,
            &json!({
                "type": "waterfall",
                "eventId": "evt-4",
                "event": "user-questions/request",
                "request": {
                    "questions": [{
                        "id": "approach",
                        "question": "Which approach?",
                        "options": [{ "label": "Fast" }, { "label": "Thorough" }]
                    }],
                },
                "agentId": "session-1",
            }),
        );
        let id = records[0]["id"].as_str().expect("a dialog id");
        let pending = state.take_question(id).expect("the pending question");
        let value = json!({
            "answers": [{ "id": "approach", "answer": "Something else entirely" }]
        })
        .to_string();
        let outcome = pending.outcome(false, Some(&value)).expect("an outcome");
        assert_eq!(
            outcome["value"]["answers"][0],
            json!({ "id": "approach", "selected": [], "custom": "Something else entirely" })
        );
    }

    #[test]
    fn a_question_option_with_a_comma_stays_one_multi_select_choice() {
        assert_eq!(
            split_multi_select(
                "Plan, then go, Tests",
                &[
                    "Plan, then go".to_owned(),
                    "Plan".to_owned(),
                    "Tests".to_owned(),
                ],
            ),
            Some(vec!["Plan, then go".to_owned(), "Tests".to_owned()])
        );
    }

    #[test]
    fn a_cancelled_user_question_clears_its_dialog_and_skips_every_question() {
        let mut state = session();
        let records = waterfall(
            &mut state,
            &json!({
                "type": "waterfall",
                "eventId": "evt-5",
                "event": "user-questions/request",
                "request": {
                    "questions": [
                        { "id": "approach", "question": "Which approach?",
                          "options": [{ "label": "Fast" }] },
                        { "id": "note", "question": "Anything else?" }
                    ],
                },
                "agentId": "session-1",
            }),
        );
        let id = records[0]["id"].as_str().expect("a dialog id");
        let pending = state.take_question(id).expect("the pending question");
        let outcome = pending.outcome(true, None).expect("an outcome");
        assert_eq!(
            outcome["value"]["answers"],
            json!([
                { "id": "approach", "selected": [] },
                { "id": "note", "selected": [] }
            ])
        );

        // A host withdrawal arrives by event id, not dialog id; the session finds
        // the dialog it showed and tells the fold it is gone.
        let records = waterfall(
            &mut state,
            &json!({
                "type": "waterfall",
                "eventId": "evt-6",
                "event": "user-questions/request",
                "request": {
                    "questions": [{ "id": "again", "question": "Again?" }],
                },
                "agentId": "session-1",
            }),
        );
        let id = records[0]["id"].as_str().expect("a dialog id").to_owned();
        let cleared = cancelled(&mut state, "evt-6");
        assert_eq!(
            cleared,
            vec![json!({
                "type": "extension_ui_response",
                "id": id,
                "cancelled": true,
            })]
        );
        assert_eq!(state.take_question(&id), None);
        assert!(cancelled(&mut state, "evt-6").is_empty());
    }

    #[test]
    fn the_rows_carry_the_efforts_so_a_threadless_picker_can_offer_them() {
        let rows = catalog_models(&json!({
            "groups": [{
                "id": "magpie",
                "models": [
                    { "id": "a", "name": "A", "reasoning": { "efforts": [{ "id": "low" }, { "id": "high" }] } },
                    { "id": "b", "name": "B" },
                ],
            }],
        }));
        assert_eq!(
            model_values(&rows),
            vec![
                json!({ "provider": "magpie", "id": "a", "name": "A", "levels": ["low", "high"] }),
                json!({ "provider": "magpie", "id": "b", "name": "B", "levels": [] }),
            ]
        );
    }

    #[test]
    fn the_catalog_is_flattened_with_the_efforts_each_route_declares() {
        let rows = catalog_models(&json!({
            "groups": [{
                "id": "magpie",
                "name": "Magpie",
                "models": [
                    { "id": "a", "name": "A", "reasoning": { "efforts": [{ "id": "low" }, { "id": "high" }] } },
                    { "id": "b" },
                ],
            }],
        }));
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].provider, "magpie");
        assert_eq!(rows[0].efforts, vec!["low".to_owned(), "high".to_owned()]);
        assert_eq!(rows[1].name, "b");
    }

    #[test]
    fn a_late_catalog_enriches_the_current_route_without_changing_its_effort() {
        let mut state = session();
        state.adopt_selection(&json!({ "provider": "old", "model": "m", "reasoningEffort": "low" }));
        assert!(!state.has_catalog());
        assert_eq!(state.model_value()["name"], "m");
        // The selected route changed while the picker was reading the catalog.
        state.adopt_selection(&json!({ "provider": "current", "model": "m", "reasoningEffort": "high" }));
        state.adopt_catalog(&json!({ "groups": [
            { "id": "old", "models": [{ "id": "m", "name": "Old Model" }] },
            { "id": "current", "models": [{ "id": "m", "name": "Current Model" }] },
        ] }));
        assert!(state.has_catalog());
        assert_eq!(state.model_value(), json!({ "provider": "current", "id": "m", "name": "Current Model" }));
        assert_eq!(state.effort.as_deref(), Some("high"));
        // A loaded empty catalog is a result, and cannot erase a session's route.
        state.adopt_catalog(&json!({ "groups": [] }));
        assert!(state.has_catalog());
        assert!(state.models().is_empty());
        assert_eq!(state.model_value()["name"], "Current Model");
        assert_eq!(state.effort.as_deref(), Some("high"));
    }

    #[test]
    fn the_rows_model_and_efforts_follow_the_projection() {
        let mut state = session();
        state.adopt_catalog(&json!({
            "groups": [{ "id": "p", "models": [
                { "id": "m", "name": "Model M", "reasoning": { "efforts": [{ "id": "low" }] } },
            ]}],
        }));
        state.adopt_projections(&json!({
            "modelSelection": { "lastUsed": { "provider": "p", "model": "m", "reasoningEffort": "low" } },
            "permissions": { "currentValue": "workspace-write" },
        }));
        assert_eq!(
            state.model_value(),
            json!({ "provider": "p", "id": "m", "name": "Model M" })
        );
        assert_eq!(state.effort.as_deref(), Some("low"));
        assert_eq!(state.efforts(), vec!["low".to_owned()]);
        assert_eq!(state.preset.as_deref(), Some("workspace-write"));
    }

    #[test]
    fn a_roster_frame_that_is_not_a_list_retracts_nothing() {
        let mut state = session();
        state.adopt_jobs(&json!([
            { "id": "bash-1", "kind": "bash", "label": "npm run dev", "status": "running" },
        ]));
        // The route passes `Value::Null` for a frame that carries no roster. An
        // absent container is not an empty one: only a list says what is left.
        for absent in [json!(null), json!({ "jobs": [] })] {
            assert!(state.adopt_jobs(&absent).is_empty(), "{absent}");
            assert_eq!(state.open_job_ids(), vec!["bash-1".to_owned()], "{absent}");
        }
    }

    #[test]
    fn a_removed_job_takes_the_output_kept_for_it() {
        let mut state = session();
        state.adopt_jobs(&json!([
            { "id": "bash-1", "kind": "bash", "label": "npm run dev", "status": "running" },
        ]));
        let _ = state.job_frame(
            "bash-1",
            &json!({ "type": "output", "chunks": [
                { "at": 0, "text": "ready in 412 ms\n", "channel": "stdout" },
            ], "next": 17 }),
        );
        assert!(state.job_log("bash-1").is_some());

        let removed = state.adopt_jobs(&json!([]));
        assert_eq!(
            removed,
            vec![json!({ "type": "job_remove", "id": "bash-1" })]
        );
        // Nothing can open a job the host stopped listing, so its log goes too.
        assert_eq!(state.job_log("bash-1"), None);
    }

    #[test]
    fn a_roster_frame_that_moved_a_job_is_an_update() {
        let mut state = session();
        state.adopt_jobs(&json!([
            { "id": "bash-1", "kind": "bash", "label": "npm run dev", "status": "running",
              "startedAt": 1_700_000_000_000i64 },
        ]));
        // The roster is the only place a job's lifecycle arrives, so a settled
        // status has to be reported even though nothing else about the row moved.
        let settled = state.adopt_jobs(&json!([
            { "id": "bash-1", "kind": "bash", "label": "npm run dev", "status": "completed",
              "startedAt": 1_700_000_000_000i64, "finishedAt": 1_700_000_002_000i64 },
        ]));
        assert_eq!(settled.len(), 1, "{settled:?}");
        assert_eq!(settled[0]["type"], json!("job_update"));
        assert_eq!(settled[0]["status"], json!("completed"));
        assert_eq!(settled[0]["completedAt"], json!(1_700_000_002_000i64));
        assert!(state.open_job_ids().is_empty());
    }

    #[test]
    fn every_installed_harness_session_event_has_a_handler() {
        assert_eq!(KNOWN_SESSION_EVENTS.len(), 63);
        for kind in KNOWN_SESSION_EVENTS {
            assert!(known_session_event(kind), "{kind}");
            let mut state = session();
            let _ = event(&mut state, &json!({ "type": kind, "data": {} }));
        }
        assert!(!known_session_event("a/new-event"));
    }

    #[test]
    fn a_failed_attempt_resets_the_draft_and_a_retry_leaves_a_notice() {
        let mut state = session();
        let reset = event(
            &mut state,
            &json!({ "type": "assistant/attempt", "data": { "stream": [] } }),
        );
        assert_eq!(reset, vec![json!({ "type": "live_reset" })]);

        let retry = event(
            &mut state,
            &json!({
                "type": "llm/retry",
                "data": {
                    "retry": 2,
                    "maxRetries": 5,
                    "delayMs": 1500,
                    "failure": { "message": "rate limited", "code": "RATE_LIMIT" },
                },
            }),
        );
        assert_eq!(retry[0]["type"], json!("notice"));
        let text = retry[0]["text"].as_str().expect("notice text");
        assert!(text.contains("attempt 2/5"), "{text}");
        assert!(text.contains("RATE_LIMIT"), "{text}");
        assert!(text.contains("rate limited"), "{text}");
        assert!(text.contains("1.5s"), "{text}");

        assert!(event(&mut state, &json!({ "type": "llm/retry-started", "data": {} })).is_empty());
    }

    #[test]
    fn a_turn_end_keeps_the_reasons_apart() {
        let mut state = session();
        let aborted = event(
            &mut state,
            &json!({ "type": "turn/end", "data": { "reason": { "kind": "aborted" } } }),
        );
        assert_eq!(aborted[0]["type"], json!("agent_aborted"));

        let blocked = event(
            &mut state,
            &json!({ "type": "turn/end", "data": { "reason": { "kind": "blocked" } } }),
        );
        assert_eq!(blocked[0]["type"], json!("agent_settled"));

        let failed = event(
            &mut state,
            &json!({
                "type": "turn/end",
                "data": { "reason": { "kind": "error", "error": {
                    "message": "quota exhausted", "code": "RATE_LIMIT",
                } } },
            }),
        );
        assert_eq!(failed[0]["type"], json!("agent_failed"));
        assert_eq!(failed[0]["error"], json!("quota exhausted (RATE_LIMIT)"));

        let auth = event(
            &mut state,
            &json!({
                "type": "turn/end",
                "data": { "reason": { "kind": "error", "error": {
                    "message": "Bearer sk-secret rejected", "code": "AUTH",
                } } },
            }),
        );
        assert_eq!(
            auth[0]["error"],
            json!("Authentication failed for the model route.")
        );

        let interrupted = event(
            &mut state,
            &json!({ "type": "turn/end", "data": { "reason": { "kind": "interrupted" } } }),
        );
        assert_eq!(
            interrupted[0]["error"],
            json!("The DSH process exited before this turn finished.")
        );
    }

    #[test]
    fn route_permission_plan_todo_and_goal_events_reach_the_state_or_chain() {
        let mut state = session();
        let routed = event(
            &mut state,
            &json!({
                "type": "model/selection",
                "data": {
                    "provider": "deepseek", "model": "deepseek-v4",
                    "reasoningEffort": "high",
                },
            }),
        );
        assert_eq!(routed[0]["type"], json!("response"));
        assert_eq!(routed[0]["data"]["model"]["id"], json!("deepseek-v4"));
        assert_eq!(routed[0]["data"]["thinkingLevel"], json!("high"));
        assert!(event(
            &mut state,
            &json!({ "type": "model/selection", "data": {
                "provider": "deepseek", "model": "deepseek-v4",
                "reasoningEffort": "high",
            } }),
        ).is_empty());

        let header = event(
            &mut state,
            &json!({
                "type": "request/header",
                "data": { "header": { "config": {
                    "provider": "deepseek", "model": "deepseek-v5",
                    "reasoningEffort": "low",
                } } },
            }),
        );
        assert_eq!(header[0]["data"]["model"]["id"], json!("deepseek-v5"));
        assert_eq!(header[0]["data"]["thinkingLevel"], json!("low"));

        let context = event(
            &mut state,
            &json!({
                "type": "request/context",
                "data": { "provider": "deepseek", "model": "deepseek-v5",
                          "contextWindow": 128000 },
            }),
        );
        assert_eq!(context[0]["type"], json!("usage_update"));
        assert_eq!(context[0]["contextSize"], json!(128000));

        let preset = event(
            &mut state,
            &json!({ "type": "permission/preset", "data": { "preset": "workspace-write" } }),
        );
        assert_eq!(preset[0], json!({ "type": "work_mode_update", "mode": "workspace-write" }));
        assert!(event(
            &mut state,
            &json!({ "type": "permission/preset", "data": { "preset": "workspace-write" } }),
        ).is_empty());

        let selected = event(
            &mut state,
            &json!({ "type": "agent-preset/selected", "data": { "agentPreset": "ptc" } }),
        );
        assert!(selected.is_empty());
        assert_eq!(state.agent_preset.as_deref(), Some("ptc"));

        let plan = event(
            &mut state,
            &json!({ "type": "plan/mode", "data": { "active": true } }),
        );
        assert_eq!(plan[0]["text"], json!("Plan mode is on"));
        assert!(event(
            &mut state,
            &json!({ "type": "plan/mode", "data": { "active": true } }),
        ).is_empty());
        let off = event(
            &mut state,
            &json!({ "type": "plan/mode", "data": { "active": false } }),
        );
        assert_eq!(off[0]["text"], json!("Plan mode is off"));

        let todos = event(
            &mut state,
            &json!({
                "type": "todo/write",
                "data": { "todos": [
                    { "content": "Read the parser", "status": "completed" },
                    { "content": "Patch the fold", "status": "in_progress" },
                    { "content": "Run the tests", "status": "pending" },
                ] },
            }),
        );
        assert_eq!(todos[0]["type"], json!("todos_update"));
        assert_eq!(
            todos[0]["todos"],
            json!([
                { "content": "Read the parser", "status": "completed" },
                { "content": "Patch the fold", "status": "in_progress" },
                { "content": "Run the tests", "status": "pending" },
            ])
        );
        let projected = projection(
            &mut state,
            &json!({ "changes": [{
                "key": "todos",
                "val": [{ "content": "Ship it", "status": "in_progress" }],
            }] }),
        );
        assert_eq!(projected[0]["type"], json!("todos_update"));
        assert_eq!(projected[0]["todos"][0]["content"], json!("Ship it"));
        let opened = snapshot(
            &mut state,
            &json!({ "header": { "id": "s-1" }, "projections": { "values": {
                "todos": [{ "content": "From snapshot", "status": "pending" }],
            } } }),
        );
        assert!(opened.iter().any(|record| record["type"] == json!("todos_update")
            && record["todos"][0]["content"] == json!("From snapshot")), "{opened:?}");

        let goal = event(
            &mut state,
            &json!({
                "type": "goal/change",
                "data": { "operation": "create", "goal": {
                    "objective": "Ship DSH event coverage", "phase": "active",
                } },
            }),
        );
        assert_eq!(
            goal[0]["text"],
            json!("Goal: Ship DSH event coverage")
        );
        let cleared = event(
            &mut state,
            &json!({
                "type": "goal/change",
                "data": { "operation": "clear", "cleared": "goal-1" },
            }),
        );
        assert_eq!(cleared[0]["text"], json!("Goal cleared"));
    }

    #[test]
    fn background_subagent_syncs_with_jobs_and_continuable_settlement() {
        let mut state = session();
        let started = event(
            &mut state,
            &json!({
                "type": "tool/call",
                "data": {
                    "callId": "sub-1",
                    "name": "subagent",
                    "arguments": "{\"description\":\"Scan repo\",\"prompt\":\"Find callers\",\"provider\":\"deepseek\",\"model\":\"deepseek-r1\",\"reasoning_effort\":\"high\",\"run_in_background\":true}",
                },
            }),
        );
        assert_eq!(started[0]["details"]["subagent"]["role"], json!("Scan repo"));
        assert_eq!(
            started[0]["details"]["subagent"]["model"],
            json!("deepseek/deepseek-r1")
        );
        assert_eq!(started[0]["details"]["subagent"]["effort"], json!("high"));
        assert_eq!(started[0]["details"]["subagent"]["background"], json!(true));

        let launched = event(
            &mut state,
            &json!({
                "type": "tool/result",
                "data": {
                    "message": {
                        "toolCallId": "sub-1",
                        "isError": false,
                        "content": [{ "type": "text", "text": "started subagent child-42" }],
                    },
                },
            }),
        );
        assert_eq!(
            launched[0]["result"]["details"]["subagent"]["id"],
            json!("child-42")
        );
        assert_eq!(
            launched[0]["result"]["details"]["subagent"]["status"],
            json!("running")
        );

        let settled = event(
            &mut state,
            &json!({
                "type": "user/message",
                "data": {
                    "source": {
                        "kind": "subagent-settled",
                        "form": "notice",
                        "summary": "completed",
                        "senderSessionId": "child-42",
                    },
                    "content": [{ "type": "text", "text": "Found 5 callers." }],
                },
            }),
        );
        assert_eq!(settled.len(), 1);
        assert_eq!(settled[0]["type"], json!("tool_execution_update"));
        assert_eq!(settled[0]["toolCallId"], json!("sub-1"));
        assert_eq!(settled[0]["output"], json!("Found 5 callers."));
        assert_eq!(
            settled[0]["details"]["subagent"]["status"],
            json!("completed")
        );
    }

    #[test]
    fn workflow_events_attach_live_subcalls_to_the_open_call() {
        let mut state = session();
        event(
            &mut state,
            &json!({
                "type": "tool/call",
                "data": { "callId": "wf-call", "name": "review_workflow", "arguments": "{}" },
            }),
        );
        let run_start = event(
            &mut state,
            &json!({
                "type": "tool-workflow/run-start",
                "data": { "runId": "r-1", "name": "review_workflow" },
            }),
        );
        assert_eq!(run_start[0]["toolCallId"], json!("wf-call"));
        assert_eq!(run_start[0]["details"]["subagent"]["kind"], json!("workflow"));

        let agent_start = event(
            &mut state,
            &json!({
                "type": "tool-workflow/agent-start",
                "time": 100,
                "data": { "runId": "r-1", "seq": 1, "label": "Security audit", "phase": "audit", "childId": "c-1" },
            }),
        );
        assert_eq!(agent_start[0]["details"]["subCalls"][0]["name"], json!("Security audit"));
        assert_eq!(agent_start[0]["details"]["subCalls"][0]["state"], json!("running"));

        let agent_end = event(
            &mut state,
            &json!({
                "type": "tool-workflow/agent-end",
                "time": 250,
                "data": { "runId": "r-1", "seq": 1, "outcome": "completed" },
            }),
        );
        assert_eq!(agent_end[0]["details"]["subCalls"][0]["state"], json!("done"));

        let run_end = event(
            &mut state,
            &json!({
                "type": "tool-workflow/run-end",
                "data": { "runId": "r-1", "stopReason": "completed" },
            }),
        );
        assert_eq!(run_end[0]["details"]["subagent"]["status"], json!("completed"));
    }
}
