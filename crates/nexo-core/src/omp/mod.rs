//! omp's RPC process: Pi's line protocol, with omp's own word for a settled turn.
//!
//! omp is a fork of Pi, so the process, the request/answer correlation, the
//! session file, the record shapes and the prompt queue are Pi's. Two things are
//! omp's, and both live here:
//!
//! * **A turn ends with `session_settled`.** Pi ends one with `agent_settled`, and
//!   the fold settles a thread on that record; a stream that says the other word
//!   would leave every omp thread "running" with nothing left to read. The
//!   translation sits in [`translate`], which the bridge applies to every record
//!   it reads, so one process stream is one vocabulary.
//! * **The queue is removed one prompt at a time.** `clear_queue` is Pi's way of
//!   emptying it; omp answers `remove_queued_message` by queue-chip text instead.
//!   [`OmpSession::request`] answers the daemon's `clear_queue` from that, which
//!   keeps a queue rewrite (clear, then re-send) the same sequence for every
//!   agent.
//!
//! The approval mode is omp's `tools.approvalMode`, and omp reads it when its
//! process starts — it has no RPC to change it afterwards. It therefore travels on
//! the launch line ([`OmpConfig::work_mode`]), and the daemon restarts an idle
//! process when a thread changes it.
//!
//! A session is a file, exactly as for Pi: `get_state` answers `sessionFile`, and
//! `switch_session` takes that path. That is why the runtime opens an omp thread
//! with the same `open_pi` order as a Pi one.

use crate::bridge::{Bridge, BridgeConfig, BridgeError, Record, SlashCommand};
use crate::runtime::Transport;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::Receiver;
use std::time::Duration;

/// How to start one omp RPC process.
#[derive(Debug, Clone)]
pub struct OmpConfig {
    /// The program to exec, already resolved.
    pub program: PathBuf,
    /// The PATH handed to the child.
    pub path: String,
    /// The checkout the thread works in.
    pub cwd: PathBuf,
    /// The approval mode omp starts on. It is a launch option, not a record: omp
    /// has no RPC that changes it for a running process.
    pub work_mode: String,
}

/// One omp process, and the record stream read from it.
pub struct OmpSession {
    bridge: Bridge,
}

impl OmpSession {
    /// Starts omp and returns the session and every record it will read.
    ///
    /// The records are the bridge's own stream, already in the daemon's
    /// vocabulary: `session_settled` arrives as `agent_settled`.
    pub fn start(
        config: &OmpConfig,
        generation: u64,
    ) -> Result<(OmpSession, Receiver<Record>), BridgeError> {
        let bridge_config = BridgeConfig {
            program: config.program.clone(),
            path: config.path.clone(),
            cwd: config.cwd.clone(),
            args: launch_args(&config.work_mode),
            extra_env: Vec::new(),
            translate: crate::bridge::passthrough,
        };
        let mut translator = OmpTranslator::default();
        let (bridge, records) =
            Bridge::start_with_translator(&bridge_config, generation, move |record| {
                translator.translate(record)
            })?;
        // Opt into omp's live subagent progress frames when the installed omp
        // version supports it; older hosts answer Unknown command and we ignore it.
        let _ = bridge.request(
            json!({ "type": "set_subagent_subscription", "level": "progress" }),
            Duration::from_secs(2),
        );
        Ok((OmpSession { bridge }, records))
    }

    /// Empties the session's queue, one entry at a time.
    ///
    /// omp has no `clear_queue`; it removes a named prompt from a named queue. The
    /// queue itself is read from `get_state`, because that is where omp reports it
    /// and the daemon's copy is the fold's, not this transport's. An entry that
    /// started running between the read and the removal is no longer queued, and
    /// `remove_queued_message` saying `removed: false` is that answer, not an
    /// error.
    fn clear_queue(&self, timeout: Duration) -> Result<Value, BridgeError> {
        let state = self.bridge.request(json!({ "type": "get_state" }), timeout)?;
        if state.get("success").and_then(Value::as_bool) != Some(true) {
            return Ok(state);
        }
        let queued = queued_prompts(&state);
        for (queue, message) in queued {
            let answer = self.bridge.request(
                json!({
                    "type": "remove_queued_message",
                    "message": message,
                    "queue": queue,
                }),
                timeout,
            )?;
            if answer.get("success").and_then(Value::as_bool) != Some(true) {
                return Ok(answer);
            }
        }
        Ok(json!({ "type": "response", "command": "clear_queue", "success": true }))
    }
}

impl Transport for OmpSession {
    fn epoch(&self) -> &str {
        self.bridge.epoch()
    }

    fn is_alive(&self) -> bool {
        self.bridge.is_alive()
    }

    fn stderr_tail(&self) -> String {
        self.bridge.stderr_tail()
    }

    fn request(&self, record: Value, timeout: Duration) -> Result<Value, BridgeError> {
        if record.get("type").and_then(Value::as_str) == Some("clear_queue") {
            return self.clear_queue(timeout);
        }
        self.bridge.request(record, timeout)
    }

    fn write(&self, record: Value) -> Result<(), BridgeError> {
        self.bridge.write(record).map(|_id| ())
    }

    fn commands(&self) -> Vec<SlashCommand> {
        self.bridge.commands()
    }

    fn close(&self) {
        self.bridge.close();
    }

    fn join(&self) {
        self.bridge.join();
    }

    fn join_within(&self, timeout: Duration) {
        self.bridge.join_within(timeout);
    }
}

/// The line omp is started with.
///
/// The approval mode belongs here rather than in a record: omp reads
/// `tools.approvalMode` once, when the process starts, and has no RPC that changes
/// it afterwards. A thread's row says what it may do without asking, and this is
/// the only place omp accepts that answer.
fn launch_args(work_mode: &str) -> Vec<String> {
    vec![
        "--mode".to_owned(),
        "rpc".to_owned(),
        "--approval-mode".to_owned(),
        work_mode.to_owned(),
    ]
}

#[derive(Debug, Clone, Default)]
struct OmpChildState {
    id: String,
    role: String,
    kind: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    status: String,
    prompt: Option<String>,
    activity: Option<String>,
    subcalls: Vec<Value>,
    steps: Vec<Value>,
}

#[derive(Debug, Clone)]
struct OmpTaskState {
    role: String,
    kind: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    status: String,
    prompt: Option<String>,
    activity: Option<String>,
    background: bool,
    children: Vec<OmpChildState>,
}

impl OmpTaskState {
    fn details_value(&self) -> Value {
        let (status, role, kind, model, effort, prompt, activity, id) =
            if self.children.len() == 1 {
                let child = &self.children[0];
                (
                    child.status.clone(),
                    if !child.role.is_empty() {
                        child.role.clone()
                    } else {
                        self.role.clone()
                    },
                    child.kind.clone().or_else(|| self.kind.clone()),
                    child.model.clone().or_else(|| self.model.clone()),
                    child.effort.clone().or_else(|| self.effort.clone()),
                    child.prompt.clone().or_else(|| self.prompt.clone()),
                    child.activity.clone().or_else(|| self.activity.clone()),
                    (!child.id.is_empty()).then(|| child.id.clone()),
                )
            } else if self.children.len() > 1 {
                let status = if self.children.iter().any(|child| child.status == "running") {
                    "running".to_owned()
                } else if self.children.iter().any(|child| child.status == "failed") {
                    "failed".to_owned()
                } else if self.children.iter().any(|child| child.status == "cancelled") {
                    "cancelled".to_owned()
                } else {
                    "completed".to_owned()
                };
                let running_count = self
                    .children
                    .iter()
                    .filter(|child| child.status == "running")
                    .count();
                let activity = self
                    .children
                    .iter()
                    .rev()
                    .find_map(|child| child.activity.clone())
                    .or_else(|| {
                        (running_count > 0).then(|| {
                            format!("{running_count}/{} running", self.children.len())
                        })
                    });
                (
                    status,
                    self.role.clone(),
                    self.kind.clone(),
                    self.model.clone(),
                    self.effort.clone(),
                    self.prompt.clone(),
                    activity,
                    None,
                )
            } else {
                (
                    self.status.clone(),
                    self.role.clone(),
                    self.kind.clone(),
                    self.model.clone(),
                    self.effort.clone(),
                    self.prompt.clone(),
                    self.activity.clone(),
                    None,
                )
            };

        let mut subagent = serde_json::Map::new();
        if let Some(id) = id {
            subagent.insert("id".to_owned(), json!(id));
        }
        subagent.insert("role".to_owned(), json!(role));
        if let Some(kind) = kind.filter(|text| !text.is_empty()) {
            subagent.insert("kind".to_owned(), json!(kind));
        }
        if let Some(model) = model.filter(|text| !text.is_empty()) {
            subagent.insert("model".to_owned(), json!(model));
        }
        if let Some(effort) = effort.filter(|text| !text.is_empty()) {
            subagent.insert("effort".to_owned(), json!(effort));
        }
        subagent.insert("status".to_owned(), json!(status));
        if self.background {
            subagent.insert("background".to_owned(), json!(true));
        }
        if let Some(prompt) = prompt.filter(|text| !text.is_empty()) {
            subagent.insert("prompt".to_owned(), json!(prompt));
        }
        if let Some(activity) = activity.filter(|text| !text.is_empty()) {
            subagent.insert("activity".to_owned(), json!(activity));
        }

        let mut subcalls = Vec::new();
        let mut steps = Vec::new();
        for child in &self.children {
            subcalls.extend(child.subcalls.iter().cloned());
            steps.extend(child.steps.iter().cloned());
        }
        if !steps.is_empty() {
            subagent.insert("steps".to_owned(), Value::Array(steps));
        }

        let mut out = serde_json::Map::new();
        out.insert("subagent".to_owned(), Value::Object(subagent));
        if !subcalls.is_empty() {
            out.insert("subCalls".to_owned(), Value::Array(subcalls));
        }
        Value::Object(out)
    }

    fn upsert_child(&mut self, id: &str) -> &mut OmpChildState {
        if let Some(index) = self.children.iter().position(|child| child.id == id) {
            return &mut self.children[index];
        }
        self.children.push(OmpChildState {
            id: id.to_owned(),
            status: "running".to_owned(),
            ..OmpChildState::default()
        });
        self.children.last_mut().expect("pushed child")
    }
}

#[derive(Default)]
struct OmpTranslator {
    tool_names: HashMap<String, String>,
    tasks: HashMap<String, OmpTaskState>,
    call_by_agent: HashMap<String, String>,
}

fn omp_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn normalize_omp_status(raw: &str) -> &'static str {
    match raw {
        "started" | "pending" | "running" => "running",
        "completed" | "success" => "completed",
        "failed" | "error" => "failed",
        "aborted" | "cancelled" => "cancelled",
        _ => "running",
    }
}

fn is_omp_subagent_tool(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "task" | "agent" | "subagent" | "spawn_agent"
    )
}

fn omp_first_line(text: &str) -> String {
    let line = text.lines().next().unwrap_or(text).trim();
    crate::projection::raw::clip(line, 80)
}

fn omp_subcalls_from_progress(parent_id: &str, progress: &Value) -> Vec<Value> {
    let mut calls = Vec::new();
    let child_id = omp_str(progress, "id").unwrap_or("sub");
    if let Some(recent) = progress.get("recentTools").and_then(Value::as_array) {
        for (index, item) in recent.iter().enumerate() {
            let Some(name) = omp_str(item, "tool") else {
                continue;
            };
            let args_preview = omp_str(item, "args").unwrap_or_default();
            let args_key = omp_str(item, "argsKey").unwrap_or("input");
            let args = if args_preview.is_empty() {
                Value::Null
            } else {
                json!({ args_key: args_preview })
            };
            let failed = item
                .get("isError")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            calls.push(json!({
                "id": format!("{parent_id}:{child_id}:t{index}"),
                "parentId": parent_id,
                "name": name,
                "arguments": args,
                "state": if failed { "failed" } else { "done" },
                "output": omp_str(item, "intent").map(str::to_owned),
                "details": Value::Null,
                "startedAtMs": Value::Null,
                "endedAtMs": item.get("endMs").and_then(Value::as_i64),
            }));
        }
    }
    let status = omp_str(progress, "status").unwrap_or("running");
    if matches!(status, "running" | "pending")
        && let Some(current) = omp_str(progress, "currentTool")
    {
        let args_preview = omp_str(progress, "currentToolArgs").unwrap_or_default();
        let args_key = omp_str(progress, "currentToolArgsKey").unwrap_or("input");
        let args = if args_preview.is_empty() {
            Value::Null
        } else {
            json!({ args_key: args_preview })
        };
        calls.push(json!({
            "id": format!("{parent_id}:{child_id}:active"),
            "parentId": parent_id,
            "name": current,
            "arguments": args,
            "state": "running",
            "output": omp_str(progress, "currentToolIntent").map(str::to_owned),
            "details": Value::Null,
            "startedAtMs": progress.get("currentToolStartMs").and_then(Value::as_i64),
            "endedAtMs": Value::Null,
        }));
    }
    calls
}

fn apply_omp_progress(parent_id: &str, child: &mut OmpChildState, progress: &Value) {
    if let Some(description) = omp_str(progress, "description") {
        child.role = omp_first_line(description);
    } else if child.role.is_empty()
        && let Some(task) = omp_str(progress, "task")
    {
        child.role = omp_first_line(task);
    }
    if let Some(agent) = omp_str(progress, "agent") {
        child.kind = Some(agent.to_owned());
    }
    if let Some(model) =
        omp_str(progress, "resolvedModelIdentity").or_else(|| omp_str(progress, "resolvedModel"))
    {
        child.model = Some(model.to_owned());
    }
    if let Some(effort) = omp_str(progress, "resolvedThinkingLevel") {
        child.effort = Some(effort.to_owned());
    }
    if let Some(status) = omp_str(progress, "status") {
        child.status = normalize_omp_status(status).to_owned();
    }
    if let Some(task) = omp_str(progress, "task") {
        child.prompt = Some(task.to_owned());
    }
    let activity = omp_str(progress, "stage")
        .map(str::to_owned)
        .or_else(|| omp_str(progress, "currentToolIntent").map(str::to_owned))
        .or_else(|| {
            omp_str(progress, "currentTool").map(|tool| {
                match omp_str(progress, "currentToolArgs") {
                    Some(args) => format!("{tool} · {}", omp_first_line(args)),
                    None => tool.to_owned(),
                }
            })
        })
        .or_else(|| omp_str(progress, "lastIntent").map(str::to_owned));
    if let Some(activity) = activity {
        child.activity = Some(activity);
    }
    let subcalls = omp_subcalls_from_progress(parent_id, progress);
    if !subcalls.is_empty() {
        child.subcalls = subcalls;
    }
    if let Some(lines) = progress.get("recentOutput").and_then(Value::as_array) {
        let joined: String = lines
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if !joined.is_empty() {
            child.steps = vec![json!({
                "kind": "text",
                "text": crate::projection::raw::clip(&joined, 1_000),
            })];
        }
    }
}

fn apply_omp_single_result(child: &mut OmpChildState, result: &Value) {
    if let Some(description) = omp_str(result, "description") {
        child.role = omp_first_line(description);
    } else if child.role.is_empty()
        && let Some(task) = omp_str(result, "task")
    {
        child.role = omp_first_line(task);
    }
    if let Some(agent) = omp_str(result, "agent") {
        child.kind = Some(agent.to_owned());
    }
    if let Some(model) =
        omp_str(result, "resolvedModelIdentity").or_else(|| omp_str(result, "resolvedModel"))
    {
        child.model = Some(model.to_owned());
    }
    if let Some(effort) = omp_str(result, "resolvedThinkingLevel") {
        child.effort = Some(effort.to_owned());
    }
    if let Some(task) = omp_str(result, "task") {
        child.prompt = Some(task.to_owned());
    }
    let aborted = result
        .get("aborted")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let exit_code = result.get("exitCode").and_then(Value::as_i64).unwrap_or(0);
    let has_error = omp_str(result, "error").is_some();
    child.status = if aborted {
        "cancelled".to_owned()
    } else if has_error || exit_code != 0 {
        "failed".to_owned()
    } else {
        "completed".to_owned()
    };
}

fn merge_omp_details(target: &mut Value, incoming: Value) {
    let Some(incoming_map) = incoming.as_object() else {
        return;
    };
    match target {
        Value::Object(existing) => {
            for (key, value) in incoming_map {
                existing.insert(key.clone(), value.clone());
            }
        }
        _ => *target = Value::Object(incoming_map.clone()),
    }
}

impl OmpTranslator {
    fn translate(&mut self, mut record: Value) -> Vec<Value> {
        let Some(kind) = record.get("type").and_then(Value::as_str) else {
            return vec![record];
        };
        match kind {
            "session_settled" => {
                record["type"] = json!("agent_settled");
                vec![record]
            }
            "tool_execution_start" => {
                self.handle_tool_start(&mut record);
                vec![record]
            }
            "tool_execution_update" => {
                self.handle_tool_update(&mut record);
                vec![record]
            }
            "tool_execution_end" => {
                self.handle_tool_end(&mut record);
                vec![record]
            }
            "subagent_lifecycle" => self.handle_lifecycle(&record),
            "subagent_progress" => self.handle_progress(&record),
            _ => vec![record],
        }
    }

    fn handle_tool_start(&mut self, record: &mut Value) {
        let Some(call_id) = omp_str(record, "toolCallId").map(str::to_owned) else {
            return;
        };
        let Some(tool_name) = omp_str(record, "toolName").map(str::to_owned) else {
            return;
        };
        self.tool_names.insert(call_id.clone(), tool_name.clone());
        if !is_omp_subagent_tool(&tool_name) {
            return;
        }
        let args = record.get("args").unwrap_or(&Value::Null);
        let first_item = args
            .get("tasks")
            .and_then(Value::as_array)
            .and_then(|items| items.first());
        let batch_len = args
            .get("tasks")
            .and_then(Value::as_array)
            .map(Vec::len)
            .unwrap_or(0);
        let role = omp_str(args, "description")
            .or_else(|| omp_str(args, "name"))
            .or_else(|| first_item.and_then(|item| omp_str(item, "name")))
            .or_else(|| omp_str(args, "task"))
            .or_else(|| omp_str(args, "context"))
            .map(omp_first_line)
            .unwrap_or_else(|| {
                if batch_len > 1 {
                    format!("{batch_len} subagents")
                } else {
                    "Subagent".to_owned()
                }
            });
        let kind = omp_str(args, "agent")
            .or_else(|| first_item.and_then(|item| omp_str(item, "agent")))
            .map(str::to_owned);
        let model = omp_str(args, "model")
            .or_else(|| first_item.and_then(|item| omp_str(item, "model")))
            .map(str::to_owned);
        let effort = omp_str(args, "effort")
            .or_else(|| first_item.and_then(|item| omp_str(item, "effort")))
            .map(str::to_owned);
        let prompt = omp_str(args, "task")
            .or_else(|| omp_str(args, "context"))
            .or_else(|| first_item.and_then(|item| omp_str(item, "task")))
            .map(str::to_owned);
        let state = OmpTaskState {
            role,
            kind,
            model,
            effort,
            status: "running".to_owned(),
            prompt,
            activity: None,
            background: false,
            children: Vec::new(),
        };
        let details = state.details_value();
        self.tasks.insert(call_id, state);
        if let Some(object) = record.as_object_mut() {
            object.insert("details".to_owned(), details);
        }
    }

    fn apply_task_details(&mut self, call_id: &str, details: &Value, is_end: bool, failed: bool) {
        let Some(state) = self.tasks.get_mut(call_id) else {
            return;
        };
        if let Some(items) = details.get("progress").and_then(Value::as_array) {
            for item in items {
                let id = omp_str(item, "id").unwrap_or("0").to_owned();
                self.call_by_agent.insert(id.clone(), call_id.to_owned());
                let child = state.upsert_child(&id);
                apply_omp_progress(call_id, child, item);
            }
        }
        if let Some(results) = details.get("results").and_then(Value::as_array) {
            for item in results {
                let id = omp_str(item, "id").unwrap_or("0").to_owned();
                self.call_by_agent.insert(id.clone(), call_id.to_owned());
                let child = state.upsert_child(&id);
                apply_omp_single_result(child, item);
            }
        }
        if let Some(async_info) = details.get("async") {
            state.background = true;
            if let Some(async_state) = omp_str(async_info, "state") {
                state.status = normalize_omp_status(async_state).to_owned();
            }
        } else if is_end && state.children.is_empty() {
            state.status = if failed {
                "failed".to_owned()
            } else {
                "completed".to_owned()
            };
        }
    }

    fn handle_tool_update(&mut self, record: &mut Value) {
        let Some(call_id) = omp_str(record, "toolCallId").map(str::to_owned) else {
            return;
        };
        if !self.tasks.contains_key(&call_id) {
            return;
        }
        let incoming = record
            .pointer("/partialResult/details")
            .or_else(|| record.get("details"))
            .cloned()
            .unwrap_or(Value::Null);
        self.apply_task_details(&call_id, &incoming, false, false);
        if let Some(state) = self.tasks.get(&call_id) {
            let details = state.details_value();
            if let Some(partial) = record
                .get_mut("partialResult")
                .and_then(Value::as_object_mut)
            {
                let slot = partial.entry("details").or_insert(Value::Null);
                merge_omp_details(slot, details);
            } else if let Some(object) = record.as_object_mut() {
                let slot = object.entry("details").or_insert(Value::Null);
                merge_omp_details(slot, details);
            }
        }
    }

    fn handle_tool_end(&mut self, record: &mut Value) {
        let Some(call_id) = omp_str(record, "toolCallId").map(str::to_owned) else {
            return;
        };
        let _ = self.tool_names.remove(&call_id);
        if !self.tasks.contains_key(&call_id) {
            return;
        }
        let failed = record
            .get("isError")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let incoming = record
            .pointer("/result/details")
            .cloned()
            .unwrap_or(Value::Null);
        self.apply_task_details(&call_id, &incoming, true, failed);
        if let Some(state) = self.tasks.get(&call_id) {
            let details = state.details_value();
            if let Some(result) = record.get_mut("result").and_then(Value::as_object_mut) {
                let slot = result.entry("details").or_insert(Value::Null);
                merge_omp_details(slot, details);
            } else if let Some(object) = record.as_object_mut() {
                object.insert("result".to_owned(), json!({ "details": details }));
            }
        }
    }

    fn handle_lifecycle(&mut self, record: &Value) -> Vec<Value> {
        let Some(payload) = record.get("payload") else {
            return Vec::new();
        };
        let Some(agent_id) = omp_str(payload, "id") else {
            return Vec::new();
        };
        let Some(call_id) = omp_str(payload, "parentToolCallId")
            .map(str::to_owned)
            .or_else(|| self.call_by_agent.get(agent_id).cloned())
        else {
            return Vec::new();
        };
        self.call_by_agent
            .insert(agent_id.to_owned(), call_id.clone());
        let state = self
            .tasks
            .entry(call_id.clone())
            .or_insert_with(|| OmpTaskState {
                role: omp_str(payload, "description")
                    .map(omp_first_line)
                    .unwrap_or_else(|| agent_id.to_owned()),
                kind: omp_str(payload, "agent").map(str::to_owned),
                model: None,
                effort: None,
                status: "running".to_owned(),
                prompt: None,
                activity: None,
                background: false,
                children: Vec::new(),
            });
        let child = state.upsert_child(agent_id);
        if let Some(description) = omp_str(payload, "description") {
            child.role = omp_first_line(description);
        } else if child.role.is_empty() {
            child.role = agent_id.to_owned();
        }
        if let Some(agent) = omp_str(payload, "agent") {
            child.kind = Some(agent.to_owned());
        }
        if let Some(status) = omp_str(payload, "status") {
            child.status = normalize_omp_status(status).to_owned();
        }
        vec![json!({
            "type": "tool_execution_update",
            "toolCallId": call_id,
            "details": state.details_value(),
        })]
    }

    fn handle_progress(&mut self, record: &Value) -> Vec<Value> {
        let Some(payload) = record.get("payload") else {
            return Vec::new();
        };
        let Some(progress) = payload.get("progress") else {
            return Vec::new();
        };
        let Some(agent_id) = omp_str(progress, "id") else {
            return Vec::new();
        };
        let Some(call_id) = omp_str(payload, "parentToolCallId")
            .map(str::to_owned)
            .or_else(|| self.call_by_agent.get(agent_id).cloned())
        else {
            return Vec::new();
        };
        self.call_by_agent
            .insert(agent_id.to_owned(), call_id.clone());
        let state = self
            .tasks
            .entry(call_id.clone())
            .or_insert_with(|| OmpTaskState {
                role: omp_str(progress, "description")
                    .or_else(|| omp_str(payload, "task"))
                    .map(omp_first_line)
                    .unwrap_or_else(|| agent_id.to_owned()),
                kind: omp_str(payload, "agent").map(str::to_owned),
                model: None,
                effort: None,
                status: "running".to_owned(),
                prompt: omp_str(payload, "task").map(str::to_owned),
                activity: None,
                background: false,
                children: Vec::new(),
            });
        let child = state.upsert_child(agent_id);
        if let Some(agent) = omp_str(payload, "agent") {
            child.kind = Some(agent.to_owned());
        }
        if let Some(task) = omp_str(payload, "task") {
            child.prompt = Some(task.to_owned());
        }
        apply_omp_progress(&call_id, child, progress);
        vec![json!({
            "type": "tool_execution_update",
            "toolCallId": call_id,
            "details": state.details_value(),
        })]
    }
}

#[cfg(test)]
fn translate(record: Value) -> Option<Value> {
    OmpTranslator::default().translate(record).into_iter().next()
}

/// The prompts a `get_state` answer says are queued, each with the queue that holds
/// it, in the order omp reports them.
fn queued_prompts(state: &Value) -> Vec<(&'static str, String)> {
    let queued = state.get("data").and_then(|data| data.get("queuedMessages"));
    let mut prompts = Vec::new();
    // The queue's own name is `steering` or `followUp`, while the record that
    // carries it spells the second `follow_up`; omp accepts only the first here.
    for (queue, field) in [("steering", "steering"), ("followUp", "followUp")] {
        let Some(rows) = queued.and_then(|queued| queued.get(field)).and_then(Value::as_array)
        else {
            continue;
        };
        prompts.extend(
            rows.iter()
                .filter_map(Value::as_str)
                .filter(|message| !message.is_empty())
                .map(|message| (queue, message.to_owned())),
        );
    }
    prompts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_launch_line_carries_the_approval_mode() {
        assert_eq!(
            launch_args("always-ask"),
            vec!["--mode", "rpc", "--approval-mode", "always-ask"]
        );
    }

    #[test]
    fn a_settled_session_reads_as_a_settled_turn() {
        let record = json!({ "type": "session_settled" });
        assert_eq!(translate(record), Some(json!({ "type": "agent_settled" })));
    }

    #[test]
    fn every_other_record_keeps_its_own_word() {
        let update = json!({ "type": "message_update", "assistantMessageEvent": { "type": "text_delta" } });
        assert_eq!(translate(update.clone()), Some(update));
        let prompt = json!({ "type": "prompt_result", "status": "completed" });
        assert_eq!(translate(prompt.clone()), Some(prompt));
    }

    #[test]
    fn a_queue_is_read_in_the_order_omp_reports_it() {
        let state = json!({
            "data": { "queuedMessages": {
                "steering": ["one", ""],
                "followUp": ["two"],
                "liveSteered": 0
            } }
        });
        assert_eq!(
            queued_prompts(&state),
            vec![
                ("steering", "one".to_owned()),
                ("followUp", "two".to_owned())
            ]
        );
    }

    #[test]
    fn a_state_without_a_queue_holds_nothing() {
        assert!(queued_prompts(&json!({ "data": {} })).is_empty());
        assert!(queued_prompts(&json!({ "success": false })).is_empty());
    }

    #[test]
    fn subagent_lifecycle_and_progress_update_the_parent_task_call() {
        let mut translator = OmpTranslator::default();
        let started = translator.translate(json!({
            "type": "tool_execution_start",
            "toolCallId": "task-1",
            "toolName": "task",
            "args": { "agent": "scout", "name": "CodeScout", "task": "Scan src/" },
        }));
        assert_eq!(started[0]["details"]["subagent"]["role"], json!("CodeScout"));
        assert_eq!(started[0]["details"]["subagent"]["kind"], json!("scout"));

        let lifecycle = translator.translate(json!({
            "type": "subagent_lifecycle",
            "payload": {
                "id": "CodeScout",
                "index": 0,
                "agent": "scout",
                "description": "Scan src/",
                "status": "started",
                "parentToolCallId": "task-1",
            },
        }));
        assert_eq!(lifecycle[0]["type"], json!("tool_execution_update"));
        assert_eq!(lifecycle[0]["toolCallId"], json!("task-1"));
        assert_eq!(lifecycle[0]["details"]["subagent"]["status"], json!("running"));

        let progress = translator.translate(json!({
            "type": "subagent_progress",
            "payload": {
                "index": 0,
                "agent": "scout",
                "task": "Scan src/",
                "parentToolCallId": "task-1",
                "progress": {
                    "id": "CodeScout",
                    "agent": "scout",
                    "status": "running",
                    "task": "Scan src/",
                    "stage": "Reading timeline.ts",
                    "resolvedModelIdentity": "anthropic/claude-sonnet-4",
                    "resolvedThinkingLevel": "medium",
                    "currentTool": "read",
                    "currentToolArgs": "src/timeline.ts",
                    "currentToolArgsKey": "path",
                    "currentToolStartMs": 1000,
                    "recentTools": [
                        { "tool": "grep", "args": "subagent", "argsKey": "pattern", "endMs": 900 }
                    ],
                    "recentOutput": ["Found 3 files"],
                },
            },
        }));
        let details = &progress[0]["details"];
        assert_eq!(details["subagent"]["activity"], json!("Reading timeline.ts"));
        assert_eq!(
            details["subagent"]["model"],
            json!("anthropic/claude-sonnet-4")
        );
        assert_eq!(details["subagent"]["effort"], json!("medium"));
        assert_eq!(details["subCalls"].as_array().unwrap().len(), 2);
        assert_eq!(details["subCalls"][0]["name"], json!("grep"));
        assert_eq!(details["subCalls"][0]["state"], json!("done"));
        assert_eq!(details["subCalls"][1]["name"], json!("read"));
        assert_eq!(details["subCalls"][1]["state"], json!("running"));

        let done = translator.translate(json!({
            "type": "subagent_lifecycle",
            "payload": {
                "id": "CodeScout",
                "index": 0,
                "agent": "scout",
                "status": "completed",
                "parentToolCallId": "task-1",
            },
        }));
        assert_eq!(done[0]["details"]["subagent"]["status"], json!("completed"));
    }
}
