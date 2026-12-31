//! Google Antigravity over its official Agent Client Protocol (ACP) stdio server
//! (`agy acp --stdio`).
//!
//! This transport runs the unmodified `agy` binary as one subprocess per thread
//! and talks standard JSON-RPC 2.0 over stdin/stdout:
//!
//! * **No credential extraction or proxying.** It relies on the user's own
//!   `agy login` / `agy acp --login` state and never reads `~/.gemini` tokens.
//! * **No override flags or custom endpoints.** It passes `acp --stdio` (plus
//!   `--dangerously-skip-permissions` only when the thread explicitly chooses
//!   `bypass`; never `--override_user_agent_name` or custom endpoints). Any
//!   permission request `agy` emits is surfaced as an `extension_ui_request`
//!   dialog so the person decides.
//! * **One queue worker per session.** `session/prompt` blocks until the turn
//!   settles, so running it on a dedicated worker keeps the stdout reader free
//!   to stream `session/update` notifications and answer permission requests.

mod subagents;
mod translate;

use crate::bridge::{BridgeError, MAX_RECORD_BYTES, Record, SlashCommand};
use crate::process;
use crate::records::{RecordSink, record_stream};
use crate::runtime::Transport;
use base64::Engine as _;
use nexo_proto::MAX_FRAME_BYTES;
use nexo_proto::entities::{AGY_BYPASS, WorkMode, WorkModeOption};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io::{BufReader, Read, Write};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;
use translate::{LocalImageRead, PendingDialog, QueueKind, RequestId, Session};

const INIT_TIMEOUT: Duration = Duration::from_secs(30);
const START_TIMEOUT: Duration = Duration::from_secs(90);
const SETTINGS_TIMEOUT: Duration = Duration::from_secs(30);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);
const STDERR_TAIL_BYTES: usize = 4096;
/// Same single-frame byte ceiling the daemon's image endpoints enforce, so a
/// tool-read image attached here always fits in one `threads.image` answer.
const MAX_TOOL_IMAGE_BYTES: u64 = (MAX_FRAME_BYTES as u64 - 16 * 1024) / 4 * 3;

/// How to spawn `agy acp --stdio`.
#[derive(Debug, Clone)]
pub struct AgyConfig {
    pub program: PathBuf,
    pub path: String,
    pub cwd: PathBuf,
    pub work_mode: WorkMode,
    pub resume_session: Option<String>,
}

/// One queued turn dispatched on the session worker thread.
enum TurnJob {
    Prompt {
        text: String,
        images: Vec<Value>,
    },
    Stop,
}

type PendingMap = HashMap<i64, Sender<Result<Value, String>>>;

struct RpcClient {
    stdin: Mutex<ChildStdin>,
    pending: Mutex<PendingMap>,
    next_id: AtomicI64,
    stderr_tail: Arc<Mutex<Vec<u8>>>,
    closed: AtomicBool,
}

impl RpcClient {
    fn send_raw(&self, payload: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(payload).map_err(|err| err.to_string())?;
        line.push('\n');
        let mut stdin = self.stdin.lock().expect("agy stdin");
        stdin
            .write_all(line.as_bytes())
            .and_then(|()| stdin.flush())
            .map_err(|err| err.to_string())
    }

    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        if self.closed.load(Ordering::SeqCst) {
            return Err("Antigravity ACP server is closed".to_owned());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = channel();
        self.pending.lock().expect("agy pending").insert(id, tx);
        if let Err(err) = self.send_raw(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        })) {
            self.pending.lock().expect("agy pending").remove(&id);
            return Err(err);
        }
        match rx.recv_timeout(timeout) {
            Ok(result) => result.map_err(|msg| translate::format_rpc_error(&msg)),
            Err(_) => {
                self.pending.lock().expect("agy pending").remove(&id);
                Err(format!(
                    "Antigravity did not answer `{method}` in time"
                ))
            }
        }
    }

    fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        if self.closed.load(Ordering::SeqCst) {
            return Err("Antigravity ACP server is closed".to_owned());
        }
        self.send_raw(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
    }

    fn respond(&self, id: &RequestId, result: Value) -> Result<(), String> {
        self.send_raw(&json!({
            "jsonrpc": "2.0",
            "id": id.value(),
            "result": result,
        }))
    }

    fn respond_error(&self, id: &RequestId, code: i64, message: &str) -> Result<(), String> {
        self.send_raw(&json!({
            "jsonrpc": "2.0",
            "id": id.value(),
            "error": { "code": code, "message": message },
        }))
    }

    fn fail_all(&self, reason: &str) {
        self.closed.store(true, Ordering::SeqCst);
        let mut pending = self.pending.lock().expect("agy pending");
        for (_, tx) in pending.drain() {
            let _ = tx.send(Err(reason.to_owned()));
        }
    }

    fn stderr_tail(&self) -> String {
        let tail = self.stderr_tail.lock().expect("agy stderr");
        String::from_utf8_lossy(&tail).into_owned()
    }
}

/// One live `agy acp --stdio` session backing a single daemon thread.
pub struct AgySession {
    epoch: String,
    cwd: PathBuf,
    rpc: Arc<RpcClient>,
    state: Arc<Mutex<Session>>,
    records: RecordSink,
    jobs: Sender<TurnJob>,
    closed: Arc<AtomicBool>,
    child: Mutex<Option<Child>>,
    subagent_wake: Arc<(Mutex<bool>, Condvar)>,
    subagent_poller: Mutex<Option<JoinHandle<()>>>,
    reader: Mutex<Option<JoinHandle<()>>>,
    stderr_reader: Mutex<Option<JoinHandle<()>>>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl AgySession {
    /// Spawns `agy acp --stdio`, runs `initialize`, opens or resumes the session,
    /// and starts streaming records.
    pub fn start(config: &AgyConfig, generation: u64) -> Result<(AgySession, Receiver<Record>), String> {
        let mut command = spawn_command(config);
        // A new process group, so stopping the session takes the tool calls
        // `agy` started with it rather than only the process we spawned.
        #[cfg(unix)]
        command.process_group(0);
        let mut child = command
            .spawn()
            .map_err(|err| format!("failed to start `{}`: {err}", config.program.display()))?;
        crate::process::track_child(&child);
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "agy acp stdin was not piped".to_owned())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "agy acp stdout was not piped".to_owned())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "agy acp stderr was not piped".to_owned())?;

        let started_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let epoch = format!("agy-{}-{started_at}-{generation}", child.id());
        let (records, record_rx) = record_stream(epoch.clone());
        let rpc = Arc::new(RpcClient {
            stdin: Mutex::new(stdin),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicI64::new(1),
            stderr_tail: Arc::new(Mutex::new(Vec::new())),
            closed: AtomicBool::new(false),
        });
        let state = Arc::new(Mutex::new(Session::new(config.work_mode.clone())));
        let closed = Arc::new(AtomicBool::new(false));
        let subagent_wake = Arc::new((Mutex::new(false), Condvar::new()));
        let (job_tx, job_rx) = channel();

        let stderr_reader = spawn_stderr_reader(stderr, Arc::clone(&rpc));
        let reader = spawn_stdout_reader(
            stdout,
            Arc::clone(&rpc),
            Arc::clone(&state),
            Arc::clone(&records),
            Arc::clone(&closed),
            Arc::clone(&subagent_wake),
            config.cwd.clone(),
        );
        let subagent_poller = spawn_subagent_poller(
            Arc::clone(&state),
            Arc::clone(&records),
            Arc::clone(&closed),
            Arc::clone(&subagent_wake),
        );

        let init_result = rpc.request(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {
                    "elicitation": {
                        "form": {}
                    }
                },
                "clientInfo": {
                    "name": "nexo-nsh",
                    "version": env!("CARGO_PKG_VERSION"),
                },
            }),
            INIT_TIMEOUT,
        );
        if let Err(err) = init_result {
            terminate_child(&rpc, &mut child, &closed);
            wake_poller(&subagent_wake);
            join_handles_within([subagent_poller, reader, stderr_reader], crate::catalog::PROBE_STOP_WAIT);
            return Err(err);
        }

        let cwd_str = config.cwd.to_string_lossy().into_owned();
        let open_result = match config.resume_session.as_deref().filter(|id| !id.is_empty()) {
            Some(session_id) => rpc.request(
                "session/resume",
                json!({
                    "sessionId": session_id,
                    "cwd": cwd_str,
                    "mcpServers": [],
                }),
                START_TIMEOUT,
            ),
            None => rpc.request(
                "session/new",
                json!({
                    "cwd": cwd_str,
                    "mcpServers": [],
                }),
                START_TIMEOUT,
            ),
        };
        let open_value = match open_result {
            Ok(value) => value,
            Err(err) => {
                terminate_child(&rpc, &mut child, &closed);
                wake_poller(&subagent_wake);
                join_handles_within([subagent_poller, reader, stderr_reader], crate::catalog::PROBE_STOP_WAIT);
                return Err(err);
            }
        };

        let (session_id, requested_mode, current_mode) = {
            let mut session = state.lock().expect("agy state");
            let requested = session.work_mode.clone();
            session.adopt_session(&open_value);
            if session.session_id.is_empty() {
                drop(session);
                terminate_child(&rpc, &mut child, &closed);
                wake_poller(&subagent_wake);
                join_handles_within([subagent_poller, reader, stderr_reader], crate::catalog::PROBE_STOP_WAIT);
                return Err("Antigravity opened a session without returning a sessionId".to_owned());
            }
            (session.session_id.clone(), requested, session.work_mode.clone())
        };

        if !requested_mode.is_empty()
            && requested_mode != AGY_BYPASS
            && requested_mode != current_mode
        {
            let _ = rpc.request(
                "session/set_mode",
                json!({
                    "sessionId": session_id,
                    "modeId": requested_mode,
                }),
                SETTINGS_TIMEOUT,
            );
            state.lock().expect("agy state").work_mode = requested_mode;
        }

        let worker = spawn_worker(
            job_rx,
            Arc::clone(&rpc),
            Arc::clone(&state),
            Arc::clone(&records),
            Arc::clone(&closed),
        );

        let session = AgySession {
            epoch,
            cwd: config.cwd.clone(),
            rpc,
            state,
            records,
            jobs: job_tx,
            closed,
            child: Mutex::new(Some(child)),
            subagent_wake,
            subagent_poller: Mutex::new(Some(subagent_poller)),
            reader: Mutex::new(Some(reader)),
            stderr_reader: Mutex::new(Some(stderr_reader)),
            worker: Mutex::new(Some(worker)),
        };
        session.emit_state();
        let mode = session.state.lock().expect("agy state").work_mode.clone();
        session.emit(json!({ "type": "work_mode_update", "mode": mode }));
        Ok((session, record_rx))
    }

    fn emit(&self, record: Value) {
        (self.records)(record);
    }

    fn emit_state(&self) {
        let record = self.state.lock().expect("agy state").state_record();
        self.emit(record);
    }

    fn command(&self, record: &Value, _timeout: Duration) -> Result<Value, BridgeError> {
        let command = record.get("type").and_then(Value::as_str).unwrap_or("");
        let answer = match command {
            "prompt" | "follow_up" => self.submit_prompt(record, QueueKind::FollowUp),
            // Antigravity ACP's `session/prompt` has no mid-turn injection; a steer
            // waits in the steering queue and runs before follow-ups when the turn ends.
            "steer" => self.submit_prompt(record, QueueKind::Steering),
            "abort" => self.abort(),
            "get_state" => Ok(json!({
                "success": true,
                "data": self.state.lock().expect("agy state").state_value(),
            })),
            "get_commands" => Ok(json!({
                "success": true,
                "data": { "commands": self.commands_value() },
            })),
            "set_model" => self.set_model(
                record.get("modelId").and_then(Value::as_str).unwrap_or(""),
            ),
            "set_thinking_level" => self.set_thinking_level(
                record.get("level").and_then(Value::as_str).unwrap_or(""),
            ),
            "get_available_models" => Ok(json!({
                "success": true,
                "data": { "models": self.state.lock().expect("agy state").models_value() },
            })),
            "get_available_thinking_levels" => Ok(json!({
                "success": true,
                "data": { "levels": self.state.lock().expect("agy state").efforts() },
            })),
            "available_work_modes" => Ok(json!({
                "success": true,
                "data": { "modes": self.state.lock().expect("agy state").work_modes.clone() },
            })),
            "available_agent_presets" => Ok(json!({
                "success": true,
                "data": { "presets": [], "selected": Value::Null },
            })),
            "set_agent_preset" => Ok(json!({
                "success": false,
                "error": "Antigravity ACP threads do not use agent presets",
            })),
            "set_work_mode" => self.set_work_mode(
                record.get("mode").and_then(Value::as_str).unwrap_or(""),
            ),
            "extension_ui_response" => self.answer_dialog(record),
            "clear_queue" => {
                let queue = self.state.lock().expect("agy state").clear_queue();
                self.emit(queue);
                Ok(json!({ "success": true }))
            }
            "get_messages" => Ok(json!({
                "success": false,
                "error": "Antigravity does not replay a session's transcript; this daemon's store is the transcript",
            })),
            "fork_session" => self.fork_session(record.get("atSeq").and_then(Value::as_u64)),
            "new_session" | "switch_session" => Ok(json!({
                "success": false,
                "error": "Antigravity keeps one conversation per thread",
            })),
            "job_output" | "kill_job" => Ok(json!({
                "success": false,
                "error": "Antigravity ACP has no separate background job channel",
            })),
            other => Ok(json!({
                "success": false,
                "error": format!("Antigravity has no answer for `{other}`"),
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

    fn commands_value(&self) -> Vec<Value> {
        self.state
            .lock()
            .expect("agy state")
            .commands
            .iter()
            .map(|cmd| {
                json!({
                    "name": cmd.name,
                    "description": cmd.description,
                })
            })
            .collect()
    }

    fn submit_prompt(&self, record: &Value, kind: QueueKind) -> Result<Value, BridgeError> {
        let text = record
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let images = record
            .get("images")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if text.trim().is_empty() && images.is_empty() {
            return Ok(json!({ "success": false, "error": "there is nothing to send" }));
        }
        let queued = {
            let mut state = self.state.lock().expect("agy state");
            if state.is_busy() {
                Some(state.enqueue(kind, &text, &images))
            } else {
                state.turn_active = true;
                None
            }
        };
        if let Some(queue_record) = queued {
            self.emit(queue_record);
            return Ok(json!({ "success": true, "data": { "disposition": "queued" } }));
        }
        self.jobs
            .send(TurnJob::Prompt { text, images })
            .map_err(|_| BridgeError::Gone("Antigravity session worker stopped".to_owned()))?;
        Ok(json!({ "success": true, "data": { "disposition": "started" } }))
    }

    fn abort(&self) -> Result<Value, BridgeError> {
        let (session_id, abandoned) = {
            let mut state = self.state.lock().expect("agy state");
            if !state.turn_active {
                return Ok(json!({ "success": true, "aborted": false }));
            }
            state.aborted = true;
            (state.session_id.clone(), state.drain_dialogs())
        };
        for (dialog_id, pending) in abandoned {
            let _ = self
                .rpc
                .respond(pending.rpc_id(), pending.cancelled_answer());
            self.emit(json!({
                "type": "extension_ui_response",
                "id": dialog_id,
                "cancelled": true,
            }));
        }
        let _ = self
            .rpc
            .notify("session/cancel", json!({ "sessionId": session_id }));
        Ok(json!({ "success": true, "aborted": true }))
    }

    fn fork_session(&self, at_seq: Option<u64>) -> Result<Value, BridgeError> {
        if at_seq.is_some() {
            return Ok(json!({
                "success": false,
                "error": "Antigravity forks only from the latest turn",
            }));
        }
        let session_id = self.state.lock().expect("agy state").session_id.clone();
        if session_id.is_empty() {
            return Ok(json!({
                "success": false,
                "error": "Antigravity has no active session to fork",
            }));
        }
        let result = match self.rpc.request(
            "session/fork",
            json!({
                "sessionId": session_id,
                "cwd": self.cwd.to_string_lossy(),
            }),
            START_TIMEOUT,
        ) {
            Ok(value) => value,
            Err(err) => return Ok(json!({ "success": false, "error": err })),
        };
        let Some(forked_id) = result
            .get("sessionId")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
        else {
            return Ok(json!({
                "success": false,
                "error": "Antigravity forked no session",
            }));
        };
        let _ = self.rpc.request(
            "session/close",
            json!({ "sessionId": forked_id }),
            CLOSE_TIMEOUT,
        );
        Ok(json!({
            "success": true,
            "data": { "sessionId": forked_id },
        }))
    }

    fn set_model(&self, model_id: &str) -> Result<Value, BridgeError> {
        if model_id.trim().is_empty() {
            return Ok(json!({ "success": false, "error": "that model carries no id to send" }));
        }
        let (session_id, has_config, catalog_empty) = {
            let state = self.state.lock().expect("agy state");
            (
                state.session_id.clone(),
                state.has_model_config(),
                state.catalog.is_empty(),
            )
        };
        let result = if has_config {
            self.rpc.request(
                "session/set_config_option",
                json!({
                    "sessionId": session_id,
                    "configId": "model",
                    "value": model_id,
                }),
                SETTINGS_TIMEOUT,
            )
        } else {
            self.rpc.request(
                "session/set_model",
                json!({
                    "sessionId": session_id,
                    "modelId": model_id,
                }),
                SETTINGS_TIMEOUT,
            )
        };
        match result {
            Ok(value) => {
                let model = {
                    let mut state = self.state.lock().expect("agy state");
                    state.adopt_catalog_and_selection(&value);
                    state.set_current_model_by_id(model_id);
                    state.model_value()
                };
                self.emit_state();
                Ok(json!({ "success": true, "data": { "model": model } }))
            }
            Err(err) => Ok(json!({
                "success": false,
                "error": translate::format_set_model_error(&err, catalog_empty),
            })),
        }
    }

    fn set_thinking_level(&self, level: &str) -> Result<Value, BridgeError> {
        if level.trim().is_empty() {
            return Ok(json!({ "success": false, "error": "that is not a thinking level" }));
        }
        let (session_id, has_config) = {
            let state = self.state.lock().expect("agy state");
            (state.session_id.clone(), state.has_effort_config())
        };
        if !has_config {
            return Ok(json!({
                "success": false,
                "error": "this Antigravity session does not advertise a thinking level option",
            }));
        }
        match self.rpc.request(
            "session/set_config_option",
            json!({
                "sessionId": session_id,
                "configId": "thought_level",
                "value": level,
            }),
            SETTINGS_TIMEOUT,
        ) {
            Ok(value) => {
                {
                    let mut state = self.state.lock().expect("agy state");
                    state.adopt_catalog_and_selection(&value);
                    state.effort = Some(level.to_owned());
                }
                self.emit(json!({ "type": "thinking_level_changed", "level": level }));
                Ok(json!({ "success": true }))
            }
            Err(err) => Ok(json!({ "success": false, "error": err })),
        }
    }

    fn set_work_mode(&self, mode: &str) -> Result<Value, BridgeError> {
        if mode.trim().is_empty() {
            return Ok(json!({ "success": false, "error": "that is not a work mode" }));
        }
        let (session_id, bypass) = {
            let state = self.state.lock().expect("agy state");
            (state.session_id.clone(), state.bypass)
        };
        let wants_bypass = mode == AGY_BYPASS;
        if wants_bypass && bypass {
            return Ok(json!({ "success": true }));
        }
        if wants_bypass != bypass {
            return Ok(json!({
                "success": false,
                "error": "switching Antigravity bypass mode requires restarting the session",
            }));
        }
        match self.rpc.request(
            "session/set_mode",
            json!({
                "sessionId": session_id,
                "modeId": mode,
            }),
            SETTINGS_TIMEOUT,
        ) {
            Ok(_) => {
                self.state.lock().expect("agy state").work_mode = mode.to_owned();
                self.emit(json!({ "type": "work_mode_update", "mode": mode }));
                Ok(json!({ "success": true }))
            }
            Err(err) => Ok(json!({ "success": false, "error": err })),
        }
    }

    fn answer_dialog(&self, record: &Value) -> Result<Value, BridgeError> {
        let dialog_id = record.get("id").and_then(Value::as_str).unwrap_or("");
        let cancelled = record
            .get("cancelled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let value = record.get("value").and_then(Value::as_str);
        let pending = self
            .state
            .lock()
            .expect("agy state")
            .take_dialog(dialog_id);
        let Some(pending) = pending else {
            return Ok(json!({
                "success": false,
                "error": "that dialog request has already been answered or cancelled",
            }));
        };
        let (rpc_id, answer) = match pending {
            PendingDialog::Permission { rpc_id, options } => (
                rpc_id,
                translate::permission_answer(&options, value, cancelled),
            ),
            PendingDialog::Elicitation { rpc_id, fields } => (
                rpc_id,
                translate::elicitation_answer(&fields, value, cancelled),
            ),
        };
        self.rpc
            .respond(&rpc_id, answer)
            .map_err(BridgeError::Gone)?;
        Ok(json!({ "success": true }))
    }
}

impl Transport for AgySession {
    fn epoch(&self) -> &str {
        &self.epoch
    }

    fn is_alive(&self) -> bool {
        !self.closed.load(Ordering::SeqCst)
            && !self.rpc.closed.load(Ordering::SeqCst)
            && !self.state.lock().expect("agy state").closed
    }

    fn stderr_tail(&self) -> String {
        self.rpc.stderr_tail()
    }

    fn request(&self, record: Value, timeout: Duration) -> Result<Value, BridgeError> {
        if !self.is_alive() {
            return Err(BridgeError::Gone("the Antigravity session is closed".to_owned()));
        }
        self.command(&record, timeout)
    }

    fn write(&self, record: Value) -> Result<(), BridgeError> {
        let _ = self.request(record, SETTINGS_TIMEOUT)?;
        Ok(())
    }

    fn work_modes(&self) -> Vec<WorkModeOption> {
        self.state.lock().expect("agy state").work_modes.clone()
    }

    fn commands(&self) -> Vec<SlashCommand> {
        self.state.lock().expect("agy state").commands.clone()
    }

    fn close(&self) {
        if self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        wake_poller(&self.subagent_wake);
        let (session_id, abandoned) = {
            let mut state = self.state.lock().expect("agy state");
            state.closed = true;
            (state.session_id.clone(), state.drain_dialogs())
        };
        for (_, pending) in abandoned {
            let _ = self
                .rpc
                .respond(pending.rpc_id(), pending.cancelled_answer());
        }
        let _ = self.jobs.send(TurnJob::Stop);
        if !session_id.is_empty() {
            let _ = self.rpc.request(
                "session/close",
                json!({ "sessionId": session_id }),
                CLOSE_TIMEOUT,
            );
        }
        if let Some(mut child) = self.child.lock().expect("agy child").take() {
            terminate_child(&self.rpc, &mut child, &self.closed);
        }
    }

    fn join(&self) {
        self.join_within(Duration::from_secs(60));
    }

    fn join_within(&self, timeout: Duration) {
        self.close();
        // A reader blocked on a pipe a child of `agy` still holds does not end
        // when `agy` exits, and a turn worker blocked on `session/prompt` does
        // not end when the worker is told to stop. Neither may hold a
        // retirement past `timeout`: the handles are dropped, not taken back,
        // so the threads finish on their own once the pipe closes.
        let deadline = std::time::Instant::now() + timeout;
        for slot in [
            self.subagent_poller.lock().expect("agy subagent poller").take(),
            self.worker.lock().expect("agy worker").take(),
            self.reader.lock().expect("agy reader").take(),
            self.stderr_reader.lock().expect("agy stderr").take(),
        ] {
            let Some(handle) = slot else { continue };
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() || !process::join_within(handle, remaining) {
                break;
            }
        }
    }
}

impl Drop for AgySession {
    fn drop(&mut self) {
        self.close();
    }
}

/// Builds the `agy acp --stdio` command both spawn sites share.
///
/// `SSH_CLIENT` and `SSH_CONNECTION` are dropped before `agy` starts. When
/// either is set, `agy` treats itself as an SSH session and switches its
/// credential store to the file-based one, never reading the macOS keychain
/// where the interactive CLI's sign-in lives — so every session comes back
/// `Authentication required` even though `agy` in a local terminal says it
/// is signed in. The daemon inherits those variables whenever it is started
/// from an SSH session, and the child would otherwise inherit them too.
fn spawn_command(config: &AgyConfig) -> Command {
    let mut command = Command::new(&config.program);
    command.arg("acp").arg("--stdio");
    if config.work_mode == AGY_BYPASS {
        command.arg("--dangerously-skip-permissions");
    }
    command
        .current_dir(&config.cwd)
        .env("PATH", &config.path)
        .env_remove("SSH_CLIENT")
        .env_remove("SSH_CONNECTION")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

/// Probes the models Antigravity currently offers by opening and immediately
/// closing a temporary ACP session (no prompt is sent and no credentials are
/// extracted).
pub fn models(config: &AgyConfig) -> Result<Vec<Value>, String> {
    let mut command = spawn_command(config);
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command
        .spawn()
        .map_err(|err| format!("failed to start `{}`: {err}", config.program.display()))?;
    crate::process::track_child(&child);
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "agy acp stdin was not piped".to_owned())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "agy acp stdout was not piped".to_owned())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "agy acp stderr was not piped".to_owned())?;

    let rpc = Arc::new(RpcClient {
        stdin: Mutex::new(stdin),
        pending: Mutex::new(HashMap::new()),
        next_id: AtomicI64::new(1),
        stderr_tail: Arc::new(Mutex::new(Vec::new())),
        closed: AtomicBool::new(false),
    });
    let closed = Arc::new(AtomicBool::new(false));
    let state = Arc::new(Mutex::new(Session::new(config.work_mode.clone())));
    let (records, _rx) = record_stream("agy-catalog".to_owned());

    let stderr_reader = spawn_stderr_reader(stderr, Arc::clone(&rpc));
    let probe_wake = Arc::new((Mutex::new(false), Condvar::new()));
    let reader = spawn_stdout_reader(
        stdout,
        Arc::clone(&rpc),
        Arc::clone(&state),
        records,
        Arc::clone(&closed),
        probe_wake,
        config.cwd.clone(),
    );

    let result = (|| {
        rpc.request(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {
                    "elicitation": {
                        "form": {}
                    }
                },
                "clientInfo": {
                    "name": "nexo-nsh",
                    "version": env!("CARGO_PKG_VERSION"),
                },
            }),
            INIT_TIMEOUT,
        )?;
        let opened = rpc.request(
            "session/new",
            json!({
                "cwd": config.cwd.to_string_lossy(),
                "mcpServers": [],
            }),
            START_TIMEOUT,
        )?;
        if let Some(session_id) = opened.get("sessionId").and_then(Value::as_str) {
            let _ = rpc.request(
                "session/close",
                json!({ "sessionId": session_id }),
                CLOSE_TIMEOUT,
            );
        }
        let mut catalog: Vec<Value> = translate::parse_catalog(&opened)
            .into_iter()
            .map(|row| row.value())
            .collect();
        if catalog.is_empty() {
            catalog = state.lock().expect("agy state").models_value();
        }
        Ok(catalog)
    })();

    terminate_child(&rpc, &mut child, &closed);
    join_handles_within([reader, stderr_reader], crate::catalog::PROBE_STOP_WAIT);
    result
}

fn spawn_worker(
    jobs: Receiver<TurnJob>,
    rpc: Arc<RpcClient>,
    state: Arc<Mutex<Session>>,
    records: RecordSink,
    closed: Arc<AtomicBool>,
) -> JoinHandle<()> {
    std::thread::Builder::new()
        .name("nexo-agy-worker".to_owned())
        .spawn(move || {
            while let Ok(job) = jobs.recv() {
                match job {
                    TurnJob::Stop => break,
                    TurnJob::Prompt { text, images } => {
                        run_turn(&rpc, &state, &records, &closed, text, images);
                    }
                }
            }
        })
        .expect("spawn agy worker")
}

fn run_turn(
    rpc: &RpcClient,
    state: &Arc<Mutex<Session>>,
    records: &RecordSink,
    closed: &AtomicBool,
    mut text: String,
    mut images: Vec<Value>,
) {
    loop {
        if closed.load(Ordering::SeqCst) {
            break;
        }
        let (session_id, started_records) = {
            let mut session = state.lock().expect("agy state");
            let started = session.start_turn(&text, &images);
            (session.session_id.clone(), started)
        };
        for record in started_records {
            records(record);
        }
        let blocks = translate::prompt_blocks(&text, &images);
        // `session/prompt` runs synchronously until the turn completes; keep a
        // generous ceiling so long coding turns are not cut off prematurely.
        let outcome = rpc.request(
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": blocks,
            }),
            Duration::from_secs(3600),
        );
        let translated = {
            let mut session = state.lock().expect("agy state");
            match outcome {
                Ok(result) => session.finish_turn(&result),
                Err(error) => session.fail_turn(&error),
            }
        };
        for record in translated.records {
            records(record);
        }
        for pending in translated.abandoned {
            let _ = rpc.respond(pending.rpc_id(), pending.cancelled_answer());
        }
        let next = {
            let mut session = state.lock().expect("agy state");
            if closed.load(Ordering::SeqCst) {
                None
            } else {
                session.pop_next()
            }
        };
        match next {
            Some((queued, queue_record)) => {
                records(queue_record);
                text = queued.text;
                images = queued.images;
            }
            None => break,
        }
    }
}

fn wake_poller(wake: &(Mutex<bool>, Condvar)) {
    let (lock, cvar) = wake;
    *lock.lock().expect("agy subagent wake") = true;
    cvar.notify_one();
}

fn spawn_subagent_poller(
    state: Arc<Mutex<Session>>,
    records: RecordSink,
    closed: Arc<AtomicBool>,
    wake: Arc<(Mutex<bool>, Condvar)>,
) -> JoinHandle<()> {
    let interval = Duration::from_millis(subagents::POLL_INTERVAL_MS);
    std::thread::Builder::new()
        .name("nexo-agy-subagents".to_owned())
        .spawn(move || {
            let (lock, cvar) = &*wake;
            loop {
                if closed.load(Ordering::SeqCst) {
                    break;
                }
                let (emitted, still_running) = {
                    let mut session = state.lock().expect("agy state");
                    if session.has_polling_subagents() {
                        session.scan_subagents()
                    } else {
                        (Vec::new(), false)
                    }
                };
                for record in emitted {
                    records(record);
                }
                if closed.load(Ordering::SeqCst) {
                    break;
                }
                let mut guard = lock.lock().expect("agy subagent wake");
                if *guard {
                    *guard = false;
                    continue;
                }
                if still_running {
                    let (next, _) = cvar.wait_timeout(guard, interval).expect("agy subagent wait");
                    guard = next;
                } else {
                    guard = cvar.wait(guard).expect("agy subagent wait");
                }
                *guard = false;
            }
        })
        .expect("spawn agy subagent poller")
}

fn spawn_stdout_reader<R: Read + Send + 'static>(
    stdout: R,
    rpc: Arc<RpcClient>,
    state: Arc<Mutex<Session>>,
    records: RecordSink,
    closed: Arc<AtomicBool>,
    subagent_wake: Arc<(Mutex<bool>, Condvar)>,
    cwd: PathBuf,
) -> JoinHandle<()> {
    std::thread::Builder::new()
        .name("nexo-agy-stdout".to_owned())
        .spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let line = match process::read_bounded_line(&mut reader, MAX_RECORD_BYTES) {
                    Ok(process::BoundedLine::Line(line)) => line,
                    Ok(process::BoundedLine::Oversize(_)) => {
                        eprintln!("nexo-agy: skipped a frame larger than {MAX_RECORD_BYTES} bytes");
                        continue;
                    }
                    Ok(process::BoundedLine::Eof) | Err(_) => break,
                };
                let trimmed = line.trim_ascii();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_slice::<Value>(trimmed) else {
                    continue;
                };
                let method = value.get("method").and_then(Value::as_str);
                let id = value.get("id").and_then(RequestId::from_value);
                match (method, id) {
                    (None, Some(RequestId::Number(num))) => {
                        let result = match value.get("error") {
                            Some(error) if !error.is_null() => {
                                let msg = error
                                    .get("message")
                                    .and_then(Value::as_str)
                                    .filter(|text| !text.is_empty())
                                    .unwrap_or("Antigravity refused the request")
                                    .to_owned();
                                Err(msg)
                            }
                            _ => Ok(value.get("result").cloned().unwrap_or(Value::Null)),
                        };
                        if let Some(tx) = rpc.pending.lock().expect("agy pending").remove(&num) {
                            let _ = tx.send(result);
                        }
                    }
                    (Some(method), None) => {
                        let params = value.get("params").cloned().unwrap_or(Value::Null);
                        let (mut translated, needs_poll) = {
                            let mut session = state.lock().expect("agy state");
                            let translated = translate::notification(&mut session, method, &params);
                            let needs_poll = session.has_polling_subagents();
                            (translated, needs_poll)
                        };
                        if !translated.image_reads.is_empty() {
                            hydrate_local_image_reads(
                                &cwd,
                                &translated.image_reads,
                                &mut translated.records,
                            );
                        }
                        for record in translated.records {
                            records(record);
                        }
                        if needs_poll {
                            wake_poller(&subagent_wake);
                        }
                    }
                    (Some(method), Some(req_id)) => {
                        let params = value.get("params").cloned().unwrap_or(Value::Null);
                        let translated = {
                            let mut session = state.lock().expect("agy state");
                            translate::server_request(&mut session, req_id, method, &params)
                        };
                        for record in translated.records {
                            records(record);
                        }
                        if let Some((reply_id, answer)) = translated.answer {
                            let _ = rpc.respond(&reply_id, answer);
                        }
                        if let Some((reply_id, code, message)) = translated.refuse {
                            let _ = rpc.respond_error(&reply_id, code, &message);
                        }
                    }
                    _ => {}
                }
            }
            let was_closed = closed.swap(true, Ordering::SeqCst);
            wake_poller(&subagent_wake);
            rpc.fail_all("Antigravity ACP server exited");
            let abandoned = {
                let mut session = state.lock().expect("agy state");
                session.closed = true;
                session.drain_dialogs()
            };
            for (_, pending) in abandoned {
                let _ = rpc.respond(pending.rpc_id(), pending.cancelled_answer());
            }
            if !was_closed {
                records(json!({
                    "type": "process_exit",
                    "code": Value::Null,
                    "stderr": rpc.stderr_tail(),
                }));
            }
        })
        .expect("spawn agy stdout reader")
}

/// Loads local image bytes for completed `agy` read tool calls (whose ACP
/// `tool_call_update` only reports a text summary like
/// `Showing binary file of type image/png` instead of inlining pixels) and
/// attaches them to `result.details.images`. A read that fails leaves the tool
/// result text intact without holding back the stream.
fn hydrate_local_image_reads(cwd: &Path, reads: &[LocalImageRead], records: &mut [Value]) {
    for read in reads {
        let Some(image) = read_local_image(cwd, &read.path) else {
            continue;
        };
        if let Some(record) = records.iter_mut().find(|record| {
            record.get("type").and_then(Value::as_str) == Some("tool_execution_end")
                && record.get("toolCallId").and_then(Value::as_str) == Some(read.tool_call_id.as_str())
        }) {
            translate::attach_result_images(record, vec![image]);
        }
    }
}

fn read_local_image(cwd: &Path, raw_path: &str) -> Option<Value> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    let cleaned = trimmed.strip_prefix("file://").filter(|rest| rest.starts_with('/')).unwrap_or(trimmed);
    let named = Path::new(cleaned);
    let candidate = if named.is_absolute() {
        named.to_path_buf()
    } else {
        cwd.join(named)
    };
    let info = fs::metadata(&candidate).ok()?;
    if !info.is_file() || info.len() == 0 || info.len() > MAX_TOOL_IMAGE_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(&candidate)
        .ok()?
        .take(MAX_TOOL_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.is_empty() || bytes.len() as u64 > MAX_TOOL_IMAGE_BYTES {
        return None;
    }
    let mime_type = detect_image_mime(&bytes)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(json!({
        "data": encoded,
        "mimeType": mime_type,
    }))
}

/// Identifies the four raster formats the daemon store and image endpoints
/// serve (matching `nexo-store/src/blobs.rs`), verifying each format's header
/// so non-image files with an image extension are never attached.
fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if is_png(bytes) {
        return Some("image/png");
    }
    if is_gif(bytes) {
        return Some("image/gif");
    }
    if is_jpeg(bytes) {
        return Some("image/jpeg");
    }
    if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

fn is_png(bytes: &[u8]) -> bool {
    const SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    if bytes.len() < 24 || bytes[..8] != SIGNATURE || &bytes[12..16] != b"IHDR" {
        return false;
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    width > 0 && height > 0
}

fn is_gif(bytes: &[u8]) -> bool {
    if bytes.len() < 10 || (&bytes[..6] != b"GIF87a" && &bytes[..6] != b"GIF89a") {
        return false;
    }
    let width = u16::from_le_bytes([bytes[6], bytes[7]]);
    let height = u16::from_le_bytes([bytes[8], bytes[9]]);
    width > 0 && height > 0
}

fn is_jpeg(bytes: &[u8]) -> bool {
    if bytes.len() < 4 || bytes[..2] != [0xFF, 0xD8] {
        return false;
    }
    let mut at = 2;
    while at + 9 <= bytes.len() {
        if bytes[at] != 0xFF {
            at += 1;
            continue;
        }
        let marker = bytes[at + 1];
        if marker == 0xD8 || (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            at += 2;
            continue;
        }
        if marker == 0xDA || marker == 0xD9 {
            return false;
        }
        let length = u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]) as usize;
        if length < 2 {
            return false;
        }
        let is_frame = matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if is_frame {
            let height = u16::from_be_bytes([bytes[at + 5], bytes[at + 6]]);
            let width = u16::from_be_bytes([bytes[at + 7], bytes[at + 8]]);
            return width > 0 && height > 0;
        }
        at += 2 + length;
    }
    false
}

fn spawn_stderr_reader<R: Read + Send + 'static>(stderr: R, rpc: Arc<RpcClient>) -> JoinHandle<()> {
    let tail = Arc::clone(&rpc.stderr_tail);
    std::thread::Builder::new()
        .name("nexo-agy-stderr".to_owned())
        .spawn(move || process::drain_stderr(stderr, tail, STDERR_TAIL_BYTES))
        .expect("spawn agy stderr reader")
}

/// Waits for a batch of helper threads to exit within one shared deadline so a
/// lingering grandchild holding stdout/stderr open cannot pin a catalog probe
/// or failed startup forever.
fn join_handles_within<const N: usize>(handles: [JoinHandle<()>; N], timeout: Duration) {
    let deadline = std::time::Instant::now() + timeout;
    for handle in handles {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() || !process::join_within(handle, remaining) {
            break;
        }
    }
}

fn terminate_child(rpc: &RpcClient, child: &mut Child, closed: &AtomicBool) {
    closed.store(true, Ordering::SeqCst);
    rpc.fail_all("Antigravity ACP server closed");
    // The whole process group, not only `agy`: a tool call it started holds
    // the pipes the readers wait on, and killing only the parent would leave
    // them blocked until the child on its own decides to end.
    crate::process::stop(child);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_line_skips_oversize_frames_and_keeps_following_ones() {
        let mut input = vec![b'a'; 32];
        input.extend_from_slice(b"\n{\"a\":1}\n");
        let mut reader = std::io::Cursor::new(input);
        assert_eq!(
            process::read_bounded_line(&mut reader, 8).expect("oversize"),
            process::BoundedLine::Oversize(32)
        );
        assert_eq!(
            process::read_bounded_line(&mut reader, 8).expect("next line"),
            process::BoundedLine::Line(b"{\"a\":1}".to_vec())
        );
        assert_eq!(
            process::read_bounded_line(&mut reader, 8).expect("eof"),
            process::BoundedLine::Eof
        );
    }

    fn sample_png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes
    }

    #[test]
    fn hydrates_local_image_reads_and_ignores_non_images() {
        let dir = tempfile::tempdir().expect("tempdir");
        let png_bytes = sample_png(32, 16);
        let rel_path = dir.path().join("shot.png");
        fs::write(&rel_path, &png_bytes).expect("write png");

        let fake_png = dir.path().join("not-really.png");
        fs::write(&fake_png, b"plain text pretending to be png").expect("write text");

        let mut records = vec![
            json!({
                "type": "tool_execution_end",
                "toolCallId": "tc-1",
                "isError": false,
                "result": { "content": [{ "type": "text", "text": "Showing binary file of type image/png" }] }
            }),
            json!({
                "type": "tool_execution_end",
                "toolCallId": "tc-2",
                "isError": false,
                "result": { "content": [{ "type": "text", "text": "plain" }] }
            }),
        ];
        hydrate_local_image_reads(
            dir.path(),
            &[
                LocalImageRead {
                    tool_call_id: "tc-1".to_owned(),
                    path: "shot.png".to_owned(),
                },
                LocalImageRead {
                    tool_call_id: "tc-2".to_owned(),
                    path: fake_png.to_string_lossy().into_owned(),
                },
            ],
            &mut records,
        );
        assert_eq!(
            records[0]["result"]["details"]["images"],
            json!([{
                "data": base64::engine::general_purpose::STANDARD.encode(&png_bytes),
                "mimeType": "image/png",
            }])
        );
        assert!(records[1]["result"].get("details").is_none());
    }

    #[test]
    fn detects_supported_raster_headers() {
        assert_eq!(detect_image_mime(&sample_png(10, 20)), Some("image/png"));
        assert_eq!(detect_image_mime(b"GIF89a\x10\x00\x20\x00"), Some("image/gif"));
        let jpeg = [
            0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00,
            0x20, 0x00, 0x40, 0x03,
        ];
        assert_eq!(detect_image_mime(&jpeg), Some("image/jpeg"));
        assert_eq!(detect_image_mime(b"RIFF\x20\x00\x00\x00WEBPxxxx"), Some("image/webp"));
        assert_eq!(detect_image_mime(b"not an image"), None);
    }
}
