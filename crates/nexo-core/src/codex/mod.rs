//! OpenAI Codex over its resident app server: one thread on a shared
//! [`host::Host`], translated into the records the daemon's fold reads.
//!
//! Codex is a server, like DeepSeek Harness, but its wire is JSON-RPC rather than a
//! browser API. The shape of this module follows from that:
//!
//! * **The host is shared, the thread is not.** One `codex app-server` serves every
//!   thread and the model catalog; a thread is a name inside it.
//! * **A turn is a stream of item lifecycles.** `translate` turns them into the
//!   daemon's vocabulary, so the projection, the store and the protocol stay the
//!   same as for the other agents.
//! * **The queue is this session's.** App-server 0.169 exposes no client-facing
//!   queue methods, so a prompt sent while a turn runs is held here and started by
//!   the session's worker when the turn ends. The worker is a separate thread on
//!   purpose: the host's reader is the only thread that can deliver an answer, so
//!   nothing that waits for one may run on it.
//! * **Work modes are sandbox/approval pairs.** Codex owns the three ids; the
//!   mapping lives in `translate::sandbox_for` and is applied to every turn.

pub mod host;

mod jsonrpc;
mod translate;

use crate::bridge::{BridgeError, Record};
use crate::records::{RecordSink, record_stream};
use crate::runtime::Transport;
use host::{Host, HostConfig, HostEvent, Sink};
use jsonrpc::RpcFailure;
use nexo_proto::entities::WorkMode;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use translate::{Question, Session};

/// How long opening or resuming one thread may take. A first `thread/start` asks
/// Codex to load the user's configuration; it is seconds, not milliseconds.
const START_TIMEOUT: Duration = Duration::from_secs(90);
/// How long a turn request may wait for its answer. The turn itself streams after.
const TURN_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a settings request may take.
const SETTINGS_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a retiring session waits for the host: a stop is not a turn.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);

/// Why the session's worker woke.
enum Work {
    TurnFinished,
    Stop,
}

/// One thread of one host, as the daemon's transport.
pub struct CodexSession {
    host: Arc<Host>,
    epoch: String,
    thread_id: String,
    state: Arc<Mutex<Session>>,
    records: RecordSink,
    /// Held so the host keeps a live sink for this thread; `detach` drops it.
    #[allow(dead_code)]
    host_events: Sink,
    turn_done: Sender<Work>,
    closed: Arc<AtomicBool>,
}

impl CodexSession {
    /// Joins the host, opens or resumes this thread, and starts reading its stream.
    pub fn start(
        config: &HostConfig,
        generation: u64,
        cwd: &Path,
        resume: Option<&str>,
        work_mode: WorkMode,
    ) -> Result<(CodexSession, Receiver<Record>), String> {
        let host = host::acquire(config)?;
        let epoch = format!("codex-{}-{generation}", host.boot_id());
        let (records, record_rx) = record_stream(epoch.clone());
        let state = Arc::new(Mutex::new(Session::new(work_mode)));
        let (turn_done, work_rx) = channel();

        let host_events: Sink = {
            let state = Arc::clone(&state);
            let records = Arc::clone(&records);
            let host = Arc::clone(&host);
            let turn_done = turn_done.clone();
            Arc::new(move |event| match event {
                HostEvent::Notification { method, params } => {
                    let translated = {
                        let mut state = state.lock().expect("session state");
                        translate::notification(&mut state, &method, &params)
                    };
                    for record in translated.records {
                        records(record);
                    }
                    for question in translated.abandoned {
                        let _ = host.respond(
                            &question.rpc_id,
                            translate::approval_answer(&question, false),
                        );
                    }
                    if method == "thread/closed" {
                        let _ = turn_done.send(Work::Stop);
                    } else if translated.turn_finished {
                        let _ = turn_done.send(Work::TurnFinished);
                    }
                }
                HostEvent::Request { id, method, params } => {
                    // The answer is a write, never a request: this is the host's
                    // own reader thread, and waiting here would deadlock it.
                    let translated = {
                        let mut state = state.lock().expect("session state");
                        translate::server_request(&mut state, id, &method, &params)
                    };
                    for record in translated.records {
                        records(record);
                    }
                    if let Some((id, value)) = translated.answer {
                        let _ = host.respond(&id, value);
                    }
                    if let Some((id, message)) = translated.refuse {
                        let _ = host.respond_error(&id, -32601, &message);
                    }
                }
                HostEvent::Closed { reason } => {
                    let translated = {
                        let mut state = state.lock().expect("session state");
                        translate::closed(&mut state, &reason)
                    };
                    for record in translated.records {
                        records(record);
                    }
                    for question in translated.abandoned {
                        let _ = host.respond(
                            &question.rpc_id,
                            translate::approval_answer(&question, false),
                        );
                    }
                    let _ = turn_done.send(Work::Stop);
                }
            })
        };

        let response = match resume.filter(|id| !id.is_empty()) {
            Some(stored) => {
                let (sandbox, approval) = {
                    let state = state.lock().expect("session state");
                    translate::sandbox_for(&state.work_mode)
                };
                host.request(
                    "thread/resume",
                    json!({
                        "threadId": stored,
                        "excludeTurns": true,
                        "sandbox": sandbox,
                        "approvalPolicy": approval,
                    }),
                    START_TIMEOUT,
                )
            }
            None => {
                let (sandbox, approval) = {
                    let state = state.lock().expect("session state");
                    translate::sandbox_for(&state.work_mode)
                };
                host.request(
                    "thread/start",
                    json!({
                        "cwd": cwd.to_string_lossy(),
                        "sandbox": sandbox,
                        "approvalPolicy": approval,
                    }),
                    START_TIMEOUT,
                )
            }
        }
        .map_err(|error| error.to_string())?;

        let thread_id = {
            let mut state = state.lock().expect("session state");
            state.adopt_thread(&response);
            if state.thread_id.is_empty() {
                return Err("Codex opened a thread without naming it".to_owned());
            }
            state.thread_id.clone()
        };
        host.attach(&thread_id, Arc::clone(&host_events))?;

        let session = CodexSession {
            host: Arc::clone(&host),
            epoch,
            thread_id,
            state: Arc::clone(&state),
            records: Arc::clone(&records),
            host_events,
            turn_done: turn_done.clone(),
            closed: Arc::new(AtomicBool::new(false)),
        };
        session.spawn_worker(work_rx);
        session.emit_state();
        Ok((session, record_rx))
    }

    /// Starts the thread's queue worker.
    fn spawn_worker(&self, work: Receiver<Work>) {
        let host = Arc::clone(&self.host);
        let state = Arc::clone(&self.state);
        let records = Arc::clone(&self.records);
        let closed = Arc::clone(&self.closed);
        let thread_id = self.thread_id.clone();
        let _ = std::thread::Builder::new()
            .name(format!("nexo-codex-queue-{thread_id}"))
            .spawn(move || {
                while let Ok(work) = work.recv() {
                    match work {
                        Work::Stop => break,
                        Work::TurnFinished => {
                            if closed.load(Ordering::SeqCst) {
                                break;
                            }
                            let Some((generation, params, queue)) = take_next(&state) else {
                                continue;
                            };
                            records(queue);
                            match host.request("turn/start", params, TURN_TIMEOUT) {
                                Ok(response) => {
                                    state
                                        .lock()
                                        .expect("session state")
                                        .finish_turn_start(generation, &response);
                                }
                                Err(error) => {
                                    state
                                        .lock()
                                        .expect("session state")
                                        .fail_turn_start(generation);
                                    records(json!({
                                        "type": "agent_failed",
                                        "error": error.to_string(),
                                    }));
                                }
                            }
                        }
                    }
                }
            });
    }

    /// The state the fold needs about this session.
    fn state_value(&self) -> Value {
        self.state.lock().expect("session state").state_value()
    }

    fn emit_state(&self) {
        self.emit(json!({
            "type": "response",
            "command": "get_state",
            "success": true,
            "data": self.state_value(),
        }));
    }

    fn emit(&self, record: Value) {
        (self.records)(record);
    }

    fn command(&self, record: &Value, timeout: Duration) -> Result<Value, BridgeError> {
        let command = record.get("type").and_then(Value::as_str).unwrap_or("");
        let answer = match command {
            "prompt" => self.prompt(prompt_text(record), prompt_images(record), timeout),
            "steer" => self.steer(prompt_text(record), prompt_images(record), timeout),
            "follow_up" => self.follow_up(prompt_text(record), prompt_images(record), timeout),
            "abort" => self.abort(timeout),
            "get_state" => Ok(json!({ "success": true, "data": self.state_value() })),
            "set_model" => self
                .set_model(
                    record.get("provider").and_then(Value::as_str).unwrap_or(""),
                    record.get("modelId").and_then(Value::as_str).unwrap_or(""),
                )
                .map_err(BridgeError::Gone),
            "set_thinking_level" => self
                .set_effort(record.get("level").and_then(Value::as_str).unwrap_or(""))
                .map_err(BridgeError::Gone),
            "get_available_models" => self.models().map_err(BridgeError::Gone),
            "get_available_thinking_levels" => self.efforts().map_err(BridgeError::Gone),
            "available_work_modes" => Ok(json!({
                "success": true,
                "data": { "modes": self.state.lock().expect("session state").work_modes() },
            })),
            "available_agent_presets" => Ok(json!({
                "success": true,
                "data": { "presets": [], "selected": Value::Null },
            })),
            "set_agent_preset" => Ok(json!({
                "success": false,
                "error": "Codex threads are not composed from presets",
            })),
            "set_work_mode" => self
                .set_work_mode(record.get("mode").and_then(Value::as_str).unwrap_or(""))
                .map_err(BridgeError::Gone),
            "set_session_name" => self
                .rename(record.get("name").and_then(Value::as_str).unwrap_or(""))
                .map_err(BridgeError::Gone),
            "extension_ui_response" => self.answer(record).map_err(BridgeError::Gone),
            "clear_queue" => {
                let queue = self.state.lock().expect("session state").clear_queue();
                self.emit(queue);
                Ok(json!({ "success": true }))
            }
            "fork_session" => Ok(json!({
                "success": false,
                "error": "forking a Codex conversation is not part of this build yet",
            })),
            "new_session" | "switch_session" => Ok(json!({
                "success": false,
                "error": format!(
                    "{} keeps one conversation per thread; it has no session switch",
                    host::DISPLAY_NAME
                ),
            })),
            "job_output" | "kill_job" => Ok(json!({
                "success": false,
                "error": format!("{} has no background jobs here", host::DISPLAY_NAME),
            })),
            "get_messages" => Ok(json!({
                "success": false,
                "error": format!(
                    "{} does not replay a session's transcript; this daemon's store is the transcript",
                    host::DISPLAY_NAME
                ),
            })),
            other => Ok(json!({
                "success": false,
                "error": format!("{} has no answer for `{other}`", host::DISPLAY_NAME),
            })),
        }?;
        if matches!(
            command,
            "prompt" | "steer" | "follow_up" | "abort" | "get_state" | "set_model"
        ) {
            crate::records::emit_response(
                |record| self.emit(record),
                command,
                &answer,
                record.get("id"),
            );
        }
        Ok(answer)
    }

    /// Sends one prompt as a new turn, or queues it behind the running one.
    fn prompt(
        &self,
        text: &str,
        images: &[Value],
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        if text.trim().is_empty() && images.is_empty() {
            return Ok(json!({ "success": false, "error": "there is nothing to send" }));
        }
        self.start_or_queue(text, images, timeout)
    }

    /// A follow-up always means "after the current turn"; an idle thread runs it
    /// at once rather than making the user press send twice.
    fn follow_up(
        &self,
        text: &str,
        images: &[Value],
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        if text.trim().is_empty() && images.is_empty() {
            return Ok(json!({ "success": false, "error": "there is nothing to send" }));
        }
        self.start_or_queue(text, images, timeout)
    }

    fn start_or_queue(
        &self,
        text: &str,
        images: &[Value],
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        let (generation, params) = {
            let mut state = self.state.lock().expect("session state");
            if state.turn.is_some() || state.starting_turn {
                let record = state.enqueue_with(text, images);
                drop(state);
                self.emit(record);
                return Ok(json!({ "success": true, "data": { "disposition": "queued" } }));
            }
            let generation = state.begin_turn_start();
            (
                generation,
                turn_params(&state, text, images, &self.thread_id),
            )
        };
        match self.host.request("turn/start", params, timeout) {
            Ok(response) => {
                self.state
                    .lock()
                    .expect("session state")
                    .finish_turn_start(generation, &response);
                Ok(json!({ "success": true, "data": { "disposition": "started" } }))
            }
            Err(error) => {
                self.state
                    .lock()
                    .expect("session state")
                    .fail_turn_start(generation);
                rpc_failure(error)
            }
        }
    }

    /// Adds to the running turn; with no turn, this is a turn start.
    fn steer(&self, text: &str, images: &[Value], timeout: Duration) -> Result<Value, BridgeError> {
        if text.trim().is_empty() && images.is_empty() {
            return Ok(json!({ "success": false, "error": "there is nothing to send" }));
        }
        let turn_id = {
            let state = self.state.lock().expect("session state");
            state.turn.as_ref().map(|turn| turn.id.clone())
        };
        let Some(turn_id) = turn_id else {
            return self.start_or_queue(text, images, timeout);
        };
        match self.host.request(
            "turn/steer",
            json!({
                "threadId": self.thread_id,
                "expectedTurnId": turn_id,
                "input": input_of(text, images),
            }),
            timeout,
        ) {
            Ok(_) => Ok(json!({ "success": true, "data": { "disposition": "queued" } })),
            Err(error) => rpc_failure(error),
        }
    }

    fn abort(&self, timeout: Duration) -> Result<Value, BridgeError> {
        let turn_id = {
            let mut state = self.state.lock().expect("session state");
            let turn = state.turn.as_ref().map(|turn| turn.id.clone());
            if turn.is_some() {
                state.aborted = true;
            }
            turn
        };
        let Some(turn_id) = turn_id else {
            return Ok(json!({ "success": true, "aborted": false }));
        };
        match self.host.request(
            "turn/interrupt",
            json!({ "threadId": self.thread_id, "turnId": turn_id }),
            timeout,
        ) {
            Ok(_) => Ok(json!({ "success": true, "aborted": true })),
            Err(error) => {
                self.state.lock().expect("session state").aborted = false;
                let mut answer = rpc_failure(error)?;
                answer["aborted"] = json!(false);
                Ok(answer)
            }
        }
    }

    /// Remembers the model; Codex is told on the next turn, which is the only
    /// moment the app-server lets a client change it without rewriting the user's
    /// configuration.
    fn set_model(&self, provider: &str, model: &str) -> Result<Value, String> {
        if model.is_empty() {
            return Ok(json!({ "success": false, "error": "that model carries no id to send" }));
        }
        let mut state = self.state.lock().expect("session state");
        let (name, efforts) = state
            .catalog_row(model)
            .map(|row| (row.name.clone(), row.efforts.clone()))
            .unwrap_or_else(|| (model.to_owned(), Vec::new()));
        let provider = if provider.is_empty() {
            state.provider_or_codex()
        } else {
            provider.to_owned()
        };
        state.model = Some(translate::ModelRow {
            provider,
            id: model.to_owned(),
            name,
            efforts,
        });
        Ok(json!({
            "success": true,
            "data": { "model": state.model_value() },
        }))
    }

    fn set_effort(&self, level: &str) -> Result<Value, String> {
        if level.is_empty() {
            return Ok(json!({ "success": false, "error": "that is not a thinking level" }));
        }
        let mut state = self.state.lock().expect("session state");
        if state.model.is_none() {
            return Ok(json!({
                "success": false,
                "error": format!("{} has not named this session's model yet", host::DISPLAY_NAME),
            }));
        }
        state.effort = Some(level.to_owned());
        let level = level.to_owned();
        drop(state);
        // The shell follows the effort the session just accepted, the same way
        // every other subsystem reports a change it made.
        self.emit(json!({ "type": "thinking_level_changed", "level": level }));
        Ok(json!({ "success": true }))
    }

    fn models(&self) -> Result<Value, String> {
        let rows = self.host.model_rows().map_err(|error| error.to_string())?;
        let models = {
            let mut state = self.state.lock().expect("session state");
            state.adopt_catalog(rows);
            state.models()
        };
        // The route's display name and levels may have just become known.
        self.emit_state();
        Ok(json!({ "success": true, "data": { "models": models } }))
    }

    fn efforts(&self) -> Result<Value, String> {
        let needs_catalog = {
            let state = self.state.lock().expect("session state");
            state.models().is_empty()
        };
        if needs_catalog {
            let rows = self.host.model_rows().map_err(|error| error.to_string())?;
            self.state
                .lock()
                .expect("session state")
                .adopt_catalog(rows);
        }
        let levels = self.state.lock().expect("session state").efforts();
        Ok(json!({ "success": true, "data": { "levels": levels } }))
    }

    fn set_work_mode(&self, mode: &str) -> Result<Value, String> {
        Ok(self
            .state
            .lock()
            .expect("session state")
            .set_work_mode(mode))
    }

    fn rename(&self, name: &str) -> Result<Value, String> {
        if name.trim().is_empty() {
            return Ok(json!({ "success": false, "error": "a thread needs a name" }));
        }
        self.host
            .request(
                "thread/name/set",
                json!({ "threadId": self.thread_id, "name": name }),
                SETTINGS_TIMEOUT,
            )
            .map_err(|error| error.to_string())?;
        self.state.lock().expect("session state").title = Some(name.to_owned());
        Ok(json!({ "success": true }))
    }

    /// Answers a decision dialog with the shape the request that asked expects.
    fn answer(&self, record: &Value) -> Result<Value, String> {
        let dialog_id = record.get("id").and_then(Value::as_str).unwrap_or_default();
        let cancelled = record
            .get("cancelled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let value = record.get("value").and_then(Value::as_str);
        let allowed = !cancelled
            && value.is_some_and(|label| label.eq_ignore_ascii_case(crate::dialogs::ALLOW_LABEL));
        let question = {
            let mut state = self.state.lock().expect("session state");
            state.take_question(dialog_id)
        };
        let Some(question) = question else {
            return Ok(json!({
                "success": false,
                "error": "that question has already been answered or replaced",
            }));
        };
        let answer = match question.kind {
            // A user-input question offers the question's own options, not this
            // build's allow/deny words, so the chosen label is the answer.
            translate::QuestionKind::UserInput if !cancelled => {
                translate::user_input_answer(&question, value.unwrap_or_default())
            }
            _ => translate::approval_answer(&question, allowed),
        };
        self.host
            .respond(&question.rpc_id, answer)
            .map_err(|error| error.to_string())?;
        Ok(json!({ "success": true }))
    }
}

impl Transport for CodexSession {
    fn epoch(&self) -> &str {
        &self.epoch
    }

    fn is_alive(&self) -> bool {
        !self.closed.load(Ordering::SeqCst)
            && self.host.closed_reason().is_none()
            && !self.state.lock().expect("session state").closed
    }

    fn stderr_tail(&self) -> String {
        self.host.stderr_tail()
    }

    fn request(&self, record: Value, timeout: Duration) -> Result<Value, BridgeError> {
        if !self.is_alive() {
            return Err(BridgeError::Gone("the Codex session is closed".to_owned()));
        }
        match self.command(&record, timeout) {
            Err(error)
                if matches!(
                    record["type"].as_str(),
                    Some("get_available_models" | "get_available_thinking_levels")
                ) && self.is_alive() =>
            {
                // A catalog read can fail while the session keeps working. Report
                // that read's refusal rather than a dead runtime.
                Ok(json!({ "success": false, "error": error.to_string() }))
            }
            answer => answer,
        }
    }

    fn write(&self, record: Value) -> Result<(), BridgeError> {
        match record.get("type").and_then(Value::as_str) {
            Some("extension_ui_response") => self.command(&record, TURN_TIMEOUT).map(|_| ()),
            _ => Ok(()),
        }
    }

    fn work_modes(&self) -> Vec<nexo_proto::entities::WorkModeOption> {
        self.state.lock().expect("session state").work_modes()
    }

    fn close(&self) {
        if self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        let _ = self.turn_done.send(Work::Stop);
        // Questions belong to the turn that asked them. Answering them with a
        // refusal lets the host continue instead of holding a request forever.
        let questions: Vec<Question> = {
            let mut state = self.state.lock().expect("session state");
            state.cancel_all_questions()
        };
        for question in questions {
            let _ = self.host.respond(
                &question.rpc_id,
                translate::approval_answer(&question, false),
            );
        }
        let turn_id = {
            let state = self.state.lock().expect("session state");
            state.turn.as_ref().map(|turn| turn.id.clone())
        };
        if let Some(turn_id) = turn_id {
            let _ = self.host.request(
                "turn/interrupt",
                json!({ "threadId": self.thread_id, "turnId": turn_id }),
                CLOSE_TIMEOUT,
            );
        }
        let _ = self.host.request(
            "thread/unsubscribe",
            json!({ "threadId": self.thread_id }),
            CLOSE_TIMEOUT,
        );
        self.host.detach(&self.thread_id);
        // The host itself stays up: it serves every other thread.
        self.emit(json!({
            "type": "process_exit",
            "epoch": "",
            "reason": "the daemon retired this thread's session",
            "stopped": true,
        }));
    }

    fn join(&self) {}
}

impl Drop for CodexSession {
    fn drop(&mut self) {
        self.close();
    }
}

/// What Codex offers a thread that does not exist yet.
///
/// The resident `codex app-server` outlives individual threads. If a long-lived
/// host exited right before or during the read, or wedged while idle with no
/// active sessions, evict it and retry once on a fresh host rather than leaving
/// every subsequent picker open stuck against the same broken process.
pub fn offer(config: &HostConfig) -> Result<Vec<Value>, String> {
    let (host, reused) = host::acquire_status(config)?;
    match host.model_rows() {
        Ok(rows) => Ok(rows),
        Err(RpcFailure::Closed(_)) if reused => {
            host.close("the Codex host closed during catalog read");
            drop(host);
            let fresh = host::acquire(config)?;
            fresh.model_rows().map_err(|error| error.to_string())
        }
        Err(RpcFailure::Timeout(_)) if reused && !host.has_active_sessions() => {
            host.shutdown("the idle Codex host timed out during catalog read");
            drop(host);
            let fresh = host::acquire(config)?;
            fresh.model_rows().map_err(|error| error.to_string())
        }
        Err(error) => Err(error.to_string()),
    }
}

/// A refused RPC is a known answer. A lost or timed-out answer must retain its
/// type so submission admission can distinguish an unknown dispatch outcome.
fn rpc_failure(error: RpcFailure) -> Result<Value, BridgeError> {
    match error {
        RpcFailure::Refused(error) => Ok(json!({ "success": false, "error": error.to_string() })),
        RpcFailure::Closed(reason) => Err(BridgeError::Gone(reason)),
        RpcFailure::Timeout(id) => Err(BridgeError::Timeout(id.to_string())),
    }
}

/// The turn parameters one prompt sends: the input plus this thread's route and
/// work mode.
fn turn_params(state: &Session, text: &str, images: &[Value], thread_id: &str) -> Value {
    let (sandbox, approval) = translate::sandbox_for(&state.work_mode);
    let mut params = json!({
        "threadId": thread_id,
        "input": input_of(text, images),
        "approvalPolicy": approval,
        "sandboxPolicy": sandbox_policy(sandbox),
    });
    if let Some(model) = &state.model {
        params["model"] = json!(model.id);
    }
    if let Some(effort) = &state.effort {
        params["effort"] = json!(effort);
    }
    params
}

/// The object form `turn/start` takes for a sandbox mode.
fn sandbox_policy(mode: &str) -> Value {
    match mode {
        "read-only" => json!({ "type": "readOnly" }),
        "danger-full-access" => json!({ "type": "dangerFullAccess" }),
        _ => json!({ "type": "workspaceWrite" }),
    }
}

/// The turn input: the text, then the attached images as data URLs.
fn input_of(text: &str, images: &[Value]) -> Vec<Value> {
    let mut input = vec![json!({ "type": "text", "text": text })];
    for image in images {
        let Some(data) = image.get("data").and_then(Value::as_str) else {
            continue;
        };
        let mime = image
            .get("mimeType")
            .and_then(Value::as_str)
            .unwrap_or("image/png");
        input.push(json!({
            "type": "image",
            "url": format!("data:{mime};base64,{data}"),
        }));
    }
    input
}

fn prompt_text(record: &Value) -> &str {
    record.get("message").and_then(Value::as_str).unwrap_or("")
}

fn prompt_images(record: &Value) -> &[Value] {
    record
        .get("images")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

/// Dequeues the next prompt under the session's lock, without holding it across
/// the request.
fn take_next(state: &Mutex<Session>) -> Option<(u64, Value, Value)> {
    let mut state = state.lock().expect("session state");
    if state.closed || state.turn.is_some() || state.starting_turn {
        return None;
    }
    let prompt = state.dequeue()?;
    let generation = state.begin_turn_start();
    let thread_id = state.thread_id.clone();
    let params = turn_params(&state, &prompt.text, &prompt.images, &thread_id);
    let queue = state.queue_record();
    Some((generation, params, queue))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_read_only_turn_asks_for_the_read_only_sandbox() {
        assert_eq!(sandbox_policy("read-only"), json!({ "type": "readOnly" }));
        assert_eq!(
            sandbox_policy("workspace-write"),
            json!({ "type": "workspaceWrite" })
        );
        assert_eq!(
            sandbox_policy("danger-full-access"),
            json!({ "type": "dangerFullAccess" })
        );
    }

    #[test]
    fn images_travel_as_data_urls() {
        let input = input_of(
            "look",
            &[json!({ "data": "AAAA", "mimeType": "image/jpeg" })],
        );
        assert_eq!(input[0], json!({ "type": "text", "text": "look" }));
        assert_eq!(
            input[1],
            json!({ "type": "image", "url": "data:image/jpeg;base64,AAAA" })
        );
    }

    #[test]
    fn a_mode_chosen_during_a_turn_is_what_the_next_turn_names() {
        let mut state = Session::new("workspace-write".to_owned());
        state.thread_id = "t1".to_owned();
        state.turn = Some(translate::Turn {
            id: "active".to_owned(),
        });
        assert_eq!(state.set_work_mode("danger-full-access")["success"], true);
        let params = turn_params(&state, "next", &[], "t1");
        assert_eq!(params["approvalPolicy"], json!("never"));
        assert_eq!(
            params["sandboxPolicy"],
            json!({ "type": "dangerFullAccess" })
        );
    }

    #[test]
    fn the_turn_names_the_thread_the_route_and_the_mode() {
        let mut state = Session::new("workspace-write".to_owned());
        state.thread_id = "t1".to_owned();
        state.model = Some(translate::ModelRow {
            provider: "p".to_owned(),
            id: "gpt".to_owned(),
            name: "GPT".to_owned(),
            efforts: vec!["high".to_owned()],
        });
        state.effort = Some("high".to_owned());
        let params = turn_params(&state, "hi", &[], "t1");
        assert_eq!(params["threadId"], json!("t1"));
        assert_eq!(params["model"], json!("gpt"));
        assert_eq!(params["effort"], json!("high"));
        assert_eq!(params["approvalPolicy"], json!("on-request"));
        assert_eq!(params["sandboxPolicy"], json!({ "type": "workspaceWrite" }));
    }
}
