//! Claude Code over its stream-json control channel: one process per thread,
//! translated into the records the daemon's fold already reads.
//!
//! Claude Code is a stdio agent like Pi and unlike the Harness host: a thread owns
//! one `claude` process, started in the thread's checkout and resumed by session
//! id. Its headless surface is not Pi's RPC, though, so this module carries the
//! differences:
//!
//! * **Two protocols on one pipe.** Assistant turns, tool results and the turn's
//!   `result` arrive as stream-json messages. Permission prompts, model switches
//!   and interrupts travel as `control_request` / `control_response` frames on the
//!   same stdin and stdout. [`translate`] owns the first; this module owns the
//!   second.
//! * **The catalog is the handshake.** The `initialize` control request answers
//!   with the models the session may run, the slash commands it offers and its
//!   account. That is what the picker opens with, so the startup waits for it:
//!   a process that cannot answer is not one a thread can use.
//! * **A decision is the client's.** Claude Code asks before a tool whose call the
//!   permission mode does not cover. That ask becomes the daemon's dialog, and its
//!   answer goes back with the same `updatedInput` the CLI sent, which is what its
//!   control channel requires for an allow.
//! * **A turn is not a session.** Closing stdin ends the session; a `result`
//!   message ends a turn. The process stays up for the next one, so a thread pays
//!   for its CLI start once.
//! * **The queue is this session's.** The CLI's stream-json input has no call
//!   that lists, edits or clears the prompts it queues while a turn runs, so a
//!   prompt sent while a turn is open is held here and written to the CLI when
//!   the turn's `result` arrives. The queue is reported as the fold's
//!   `queue_update` snapshot, which is what makes it visible and editable.
//! * **Background tasks are jobs.** The CLI's `system` task messages become the
//!   daemon's `job_update` rows; a task's log is read through the CLI's
//!   `get_task_output` (with its output file as a fallback), and Stop sends the
//!   CLI's `stop_task` control request.

pub mod translate;

pub use translate::{ALLOW_ALWAYS_LABEL, ALLOW_LABEL, DENY_LABEL};

use crate::bridge::{
    BridgeError, MAX_BUFFERED_RECORDS, MAX_RECORD_BYTES, REQUEST_TIMEOUT, Record,
    STDERR_TAIL_BYTES, SlashCommand,
};
use crate::process;
use crate::runtime::Transport;
use nexo_proto::entities::WorkModeOption;
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, SyncSender, TrySendError, sync_channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

/// What the agent is called in a message the daemon shows.
pub const DISPLAY_NAME: &str = "Claude Code";

/// How long the process gets to answer `initialize`. The handshake loads settings,
/// plugins and MCP servers, so it is slower than a request; it is still a bound on
/// a process that will never answer.
pub const INITIALIZE_TIMEOUT: Duration = Duration::from_secs(60);

/// How long the record that ends a session's stream waits for a slot in a full
/// queue, so a stalled fold becomes a visible gap rather than a silent one.
const FINAL_DELIVERY_WAIT: Duration = Duration::from_secs(5);

/// The entrypoint word the CLI's SDK host protocol is established under.
const SDK_ENTRYPOINT: &str = "sdk-ts";

/// What starting one thread's Claude Code needs.
#[derive(Debug, Clone)]
pub struct ClaudeConfig {
    /// The program to exec, already resolved.
    pub program: PathBuf,
    /// The PATH handed to the child; the daemon's own environment is never mutated.
    pub path: String,
    /// The checkout the process works in.
    pub cwd: PathBuf,
    /// The thread's permission mode, in Claude Code's own words.
    pub work_mode: String,
    /// A stored session to resume, by id.
    pub resume_session: Option<String>,
    /// Whether this process keeps a session that a later one can resume. A catalog
    /// probe says no: it exists to answer one question and must leave nothing in
    /// the person's own Claude Code store.
    pub persist_session: bool,
}

/// One model the CLI's catalog offers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelRow {
    /// The value `--model` and `set_model` take. This is what the picker shows and
    /// what the thread stores, because the resolved model id can change between
    /// Claude Code releases while the alias does not.
    pub id: String,
    /// The name a person reads.
    pub name: String,
    /// The effort levels the route declares, in its own order.
    pub levels: Vec<String>,
    /// The model the alias resolved to when the catalog was read, when the CLI
    /// named one. A session reports this id, so matching it back to the alias is
    /// what keeps the picker's current row and the thread's model the same.
    pub resolved_model: Option<String>,
}

/// One background task Claude Code reported through its `system` task messages.
/// The CLI names a task by `task_id`; the last state it described is what
/// `job_update` carried, and the output file is what `job_output` reads.
#[derive(Debug, Clone, Default)]
struct TaskState {
    label: String,
    kind: String,
    status: String,
    detail: Option<String>,
    output_file: Option<PathBuf>,
    started_at_ms: i64,
    completed_at_ms: Option<i64>,
}

/// A control request the CLI is blocked on.
#[derive(Debug, Clone)]
struct DialogWait {
    request_id: String,
    /// The input as the CLI sent it. An allow has to hand it back unchanged
    /// (and for `AskUserQuestion`, with the answers added).
    input: Value,
    /// The `AskUserQuestion` questions as (dialog id, the text the CLI keys its
    /// answer by). Empty for an ordinary tool permission ask.
    questions: Vec<(String, String)>,
    /// Permission updates Claude suggested for an "always allow" answer. Empty
    /// when the CLI offered none; a suggestion is returned unchanged as the
    /// answer's `updatedPermissions`.
    suggestions: Vec<Value>,
}

/// Why a control request had no success payload.
enum ControlFailure {
    /// Claude Code answered and refused; the words are its answer to show.
    Refused(String),
    /// The request did not reach the agent, or the process went away.
    Transport(BridgeError),
}

impl ControlFailure {
    fn into_answer(self) -> Result<Value, BridgeError> {
        match self {
            ControlFailure::Refused(problem) => Ok(json!({ "success": false, "error": problem })),
            ControlFailure::Transport(error) => Err(error),
        }
    }
}

/// One interrupt belongs to one accepted turn. A result that races the control
/// answer waits here until we know whether cancellation actually succeeded.
#[derive(Debug)]
struct PendingAbort {
    turn: u64,
    acknowledged: bool,
    terminal: Option<Value>,
}

/// One prompt the daemon holds for the next turn.
#[derive(Debug, Clone)]
struct QueuedPrompt {
    id: String,
    text: String,
    images: Vec<Value>,
}

/// Which of the two queues a prompt waits in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum QueueKind {
    Steering,
    FollowUp,
}

/// One nested tool call observed inside a Claude Code subagent.
#[derive(Debug, Clone, Default)]
pub struct SubagentCall {
    pub id: String,
    pub parent_id: String,
    pub name: String,
    pub arguments: Value,
    pub state: &'static str,
    pub output: Option<String>,
    pub started_at_ms: Option<i64>,
    pub ended_at_ms: Option<i64>,
}

/// Live state tracked for one Claude Code subagent (`Task` / `Agent` tool call).
#[derive(Debug, Clone, Default)]
pub struct SubagentState {
    pub id: Option<String>,
    pub role: String,
    pub kind: Option<String>,
    pub model: Option<String>,
    pub prompt: Option<String>,
    pub status: &'static str,
    pub activity: Option<String>,
    pub background: bool,
    pub steps: Vec<Value>,
    pub subcalls: Vec<SubagentCall>,
}

/// The session the reader thread and the commands share.
#[derive(Debug, Default)]
pub struct State {
    pub session_id: Option<String>,
    pub model: Option<String>,
    pub model_name: Option<String>,
    pub effort: Option<String>,
    pub permission_mode: Option<String>,
    pub models: Vec<ModelRow>,
    pub commands: Vec<SlashCommand>,
    /// The commands the CLI says are bound to a terminal (`exit`, `statusline`).
    /// They are not offered by the composer, whichever message named them first.
    terminal_commands: Vec<String>,
    /// The permission dialogs waiting on a person, by the id the daemon's dialog
    /// row carries.
    dialogs: HashMap<String, DialogWait>,
    next_question: u64,
    /// Whether a turn is open, so the many steps of one turn open one run.
    turn_open: bool,
    /// The thinking block currently open on the wire: its index and the text
    /// accumulated since `content_block_start`. A block is closed by
    /// `content_block_stop`, or by the next block starting; a stale block must
    /// not leak into the next turn, so the durable assistant message drops it.
    pub thinking_open: Option<(u32, String)>,
    /// Accepted prompts, including one whose first output has not arrived. The
    /// daemon writes one prompt at a time, so its front is the turn the CLI is
    /// running; each result retires one identity.
    pending_turns: VecDeque<u64>,
    next_turn: u64,
    pending_abort: Option<PendingAbort>,
    /// Prompts the daemon holds while a turn is open. Steering and follow-up are
    /// kept apart because the composer draws a pending steer in the transcript
    /// and a follow-up in the queue card; steering is written first when the turn
    /// ends.
    queued_steering: VecDeque<QueuedPrompt>,
    queued_follow_up: VecDeque<QueuedPrompt>,
    next_queue: u64,
    /// Live and background subagent states, keyed by the parent `Task` / `Agent`
    /// tool call id (`parent_tool_use_id`). Streamed via `tool_execution_update`
    /// while the subagent works, and finalized on its result (or `task_notification`
    /// for async background launches).
    pub subagents: HashMap<String, SubagentState>,
    /// Background subagent `agentId` / `task_id` -> parent `Task` / `Agent` tool call id.
    pub subagent_by_agent_id: HashMap<String, String>,
    /// Claude Code's background tasks, by the id its `task_*` messages use.
    tasks: HashMap<String, TaskState>,
    /// What the last assistant message's prompt and reply filled, and the
    /// selected model's context window when a result names one. Together they
    /// state how full the conversation's context is.
    pub context_used: Option<u64>,
    pub context_size: Option<u64>,
}

impl State {
    /// Takes the models, slash commands and account from the `initialize` answer.
    fn adopt_initialize(&mut self, response: &Value) {
        if let Some(models) = response.get("models").and_then(Value::as_array) {
            let mut rows: Vec<ModelRow> = models
                .iter()
                .filter_map(|model| {
                    let id = model.get("value").and_then(Value::as_str)?.to_owned();
                    let name = model
                        .get("displayName")
                        .and_then(Value::as_str)
                        .filter(|name| !name.is_empty())
                        .unwrap_or(&id)
                        .to_owned();
                    let levels = model
                        .get("supportedEffortLevels")
                        .and_then(Value::as_array)
                        .map(|levels| {
                            levels
                                .iter()
                                .filter_map(Value::as_str)
                                .map(str::to_owned)
                                .collect()
                        })
                        .filter(|levels: &Vec<String>| !levels.is_empty())
                        .or_else(|| {
                            // A route that does not support effort declares no
                            // levels; one that does but names none leaves the list
                            // empty, which is the same answer for a picker.
                            (model.get("supportsEffort").and_then(Value::as_bool) == Some(false))
                                .then(Vec::new)
                        })
                        .unwrap_or_default();
                    Some(ModelRow {
                        id,
                        name,
                        levels,
                        resolved_model: model
                            .get("resolvedModel")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                    })
                })
                .collect();
            /* An alias the CLI resolves to a model configured under its own id
             * can report that id as its display name. The catalog lists the route
             * itself under that id with the readable name, so the alias row shows
             * the same name instead of the id in the picker and the composer. A
             * route with no separate row (or no readable name) keeps what the CLI
             * gave it. */
            let readable: HashMap<String, String> = rows
                .iter()
                .filter(|row| row.name != row.id)
                .map(|row| (row.id.clone(), row.name.clone()))
                .collect();
            for row in &mut rows {
                if let Some(name) = readable.get(&row.name) {
                    row.name.clone_from(name);
                }
            }
            self.models = rows;
        }
        if let Some(commands) = response.get("commands").and_then(Value::as_array) {
            self.commands = commands
                .iter()
                .filter_map(|command| {
                    let name = command.get("name").and_then(Value::as_str)?.to_owned();
                    let description = command
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned();
                    Some(SlashCommand {
                        name,
                        description,
                        source: None,
                    })
                })
                .filter(|command| !self.terminal_commands.contains(&command.name))
                .collect();
        }
        // system/init may be read before this control answer is adopted. Resolve
        // its model again now that the alias catalog is available.
        if let Some(model) = self.model.clone() {
            self.adopt_reported_model(&model);
        }
    }

    fn take_dialogs(&mut self) -> Vec<String> {
        self.dialogs.drain().map(|(id, _)| id).collect()
    }

    fn reserve_turn(&mut self) -> u64 {
        self.next_turn += 1;
        self.pending_turns.push_back(self.next_turn);
        self.next_turn
    }

    /// Whether a prompt sent now has to wait: a turn is open or accepted, or
    /// queued prompts already have not started.
    fn busy(&self) -> bool {
        self.turn_open
            || !self.pending_turns.is_empty()
            || !self.queued_steering.is_empty()
            || !self.queued_follow_up.is_empty()
    }

    fn enqueue(&mut self, kind: QueueKind, text: &str, images: &[Value]) -> Value {
        self.next_queue += 1;
        let prompt = QueuedPrompt {
            id: format!("claude-q{}", self.next_queue),
            text: text.to_owned(),
            images: images.to_vec(),
        };
        match kind {
            QueueKind::Steering => self.queued_steering.push_back(prompt),
            QueueKind::FollowUp => self.queued_follow_up.push_back(prompt),
        }
        self.queue_record()
    }

    fn dequeue(&mut self) -> Option<QueuedPrompt> {
        self.queued_steering
            .pop_front()
            .or_else(|| self.queued_follow_up.pop_front())
    }

    fn queue_record(&self) -> Value {
        let items = |queue: &VecDeque<QueuedPrompt>| -> Vec<Value> {
            queue
                .iter()
                .map(|prompt| json!({ "id": prompt.id, "text": prompt.text }))
                .collect()
        };
        json!({
            "type": "queue_update",
            "steering": items(&self.queued_steering),
            "followUp": items(&self.queued_follow_up),
        })
    }

    fn clear_queue(&mut self) -> Value {
        self.queued_steering.clear();
        self.queued_follow_up.clear();
        self.queue_record()
    }

    /// The stream-json user frame for one prompt.
    fn prompt_frame(&self, text: &str, images: &[Value]) -> Value {
        let mut content = Vec::with_capacity(images.len() + 1);
        if !text.trim().is_empty() {
            content.push(json!({ "type": "text", "text": text }));
        }
        for image in images {
            content.push(json!({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": image.get("mimeType").and_then(Value::as_str).unwrap_or(""),
                    "data": image.get("data").and_then(Value::as_str).unwrap_or(""),
                },
            }));
        }
        json!({
            "type": "user",
            "session_id": self.session_id.clone().unwrap_or_default(),
            "message": { "role": "user", "content": content },
            "parent_tool_use_id": Value::Null,
        })
    }

    /// Resolves an interrupt without letting its late answer attach to a later
    /// turn. A refused or lost interrupt releases any result held while waiting.
    fn finish_abort(&mut self, turn: u64, succeeded: bool) -> Option<Value> {
        let pending = self
            .pending_abort
            .as_mut()
            .filter(|pending| pending.turn == turn)?;
        if succeeded && pending.terminal.is_none() {
            pending.acknowledged = true;
            return None;
        }
        let pending = self.pending_abort.take().expect("matching interrupt");
        if succeeded { None } else { pending.terminal }
    }

    /// Records a model the person picked, by the alias the picker offered. The
    /// alias is the choice; the id it resolves to can move between releases.
    fn adopt_model(&mut self, model: &str) {
        match self.models.iter().find(|row| row.id == model) {
            Some(row) => {
                self.model = Some(row.id.clone());
                self.model_name = Some(row.name.clone());
            }
            None => {
                self.model = Some(model.to_owned());
                self.model_name = None;
            }
        }
    }

    /// Records the model a session reports. A session reports the id an alias
    /// resolved to, and several aliases can resolve to the same model — a profile
    /// that points Opus and Sonnet at one upstream does exactly that. So an id
    /// that matches one alias is that alias; one that matches several leaves the
    /// current choice alone, because nothing in the report says which was chosen.
    fn adopt_reported_model(&mut self, model: &str) {
        if let Some(row) = self.models.iter().find(|row| row.id == model) {
            self.model = Some(row.id.clone());
            self.model_name = Some(row.name.clone());
            return;
        }
        let mut matches = self
            .models
            .iter()
            .filter(|row| row.resolved_model.as_deref() == Some(model));
        match (matches.next(), matches.next()) {
            (Some(row), None) => {
                self.model = Some(row.id.clone());
                self.model_name = Some(row.name.clone());
            }
            _ if self.model.is_some() => {}
            _ => {
                self.model = Some(model.to_owned());
                self.model_name = None;
            }
        }
    }
}

/// The parts the reader thread and the transport share.
struct Inner {
    generation: u64,
    epoch: String,
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    closed: Mutex<Option<String>>,
    stopped: AtomicBool,
    stderr_tail: Arc<Mutex<Vec<u8>>>,
    sink: SyncSender<Record>,
    next_seq: AtomicU64,
    next_request: AtomicU64,
    /// Control requests this daemon sent, by id, waiting for their answers.
    waiting: Mutex<HashMap<String, SyncSender<Result<Value, BridgeError>>>>,
    state: Mutex<State>,
    readers: Mutex<Vec<std::thread::JoinHandle<()>>>,
}

impl Inner {
    /// One record into the fold's queue, stamped with its position.
    fn emit(&self, record: Value) {
        let record = Record {
            epoch: self.epoch.clone(),
            epoch_seq: self.next_seq.fetch_add(1, Ordering::SeqCst) + 1,
            value: record,
        };
        match self.sink.try_send(record) {
            Ok(()) => {}
            Err(TrySendError::Full(record)) => {
                let final_record = Record {
                    epoch: record.epoch,
                    epoch_seq: self.next_seq.fetch_add(1, Ordering::SeqCst) + 1,
                    value: json!({
                        "type": "bridge_error",
                        "error": "the daemon's fold is not keeping up with this session",
                    }),
                };
                let deadline = Instant::now() + FINAL_DELIVERY_WAIT;
                let mut pending = final_record;
                loop {
                    match self.sink.try_send(pending) {
                        Ok(()) => break,
                        Err(TrySendError::Full(given)) => {
                            pending = given;
                            if Instant::now() >= deadline {
                                eprintln!(
                                    "nexo-claude: the fold never took this session's overflow notice"
                                );
                                return;
                            }
                            std::thread::sleep(Duration::from_millis(2));
                        }
                        Err(TrySendError::Disconnected(_)) => return,
                    }
                }
            }
            Err(TrySendError::Disconnected(_)) => {}
        }
    }

    /// Writes one frame to the CLI's stdin.
    fn write_value(&self, value: &Value) -> Result<(), BridgeError> {
        if let Some(reason) = self.closed.lock().expect("closed lock").clone() {
            return Err(BridgeError::Gone(reason));
        }
        let mut line =
            serde_json::to_string(value).map_err(|error| BridgeError::Write(error.to_string()))?;
        line.push('\n');
        let mut guard = self
            .stdin
            .lock()
            .map_err(|_| BridgeError::Gone("the input lock was poisoned".to_owned()))?;
        let stdin = guard
            .as_mut()
            .ok_or_else(|| BridgeError::Gone("Claude Code's input is closed".to_owned()))?;
        stdin
            .write_all(line.as_bytes())
            .and_then(|()| stdin.flush())
            .map_err(|error| {
                self.fail("Claude Code's input closed");
                BridgeError::Write(error.to_string())
            })
    }

    /// Hands one control answer to whoever is waiting for it.
    fn deliver(&self, response: &Value) {
        let Some(id) = response.get("request_id").and_then(Value::as_str) else {
            return;
        };
        let waiter = self.waiting.lock().expect("waiting lock").remove(id);
        if let Some(waiter) = waiter {
            let _ = waiter.send(Ok(response.clone()));
        }
    }

    /// Marks the session gone and resolves every control caller, so nobody waits
    /// out a timeout for a process that is not there.
    fn fail(&self, reason: &str) {
        {
            let mut closed = self.closed.lock().expect("closed lock");
            if closed.is_none() {
                *closed = Some(reason.to_owned());
            }
        }
        let waiters = std::mem::take(&mut *self.waiting.lock().expect("waiting lock"));
        for (_, waiter) in waiters {
            let _ = waiter.send(Err(BridgeError::Gone(reason.to_owned())));
        }
    }

    /// Starts the next queued prompt once the running turn has ended and no
    /// interrupt is waiting on its answer. It is called from the reader after a
    /// `result` and from an interrupt that finished a turn, so the queue drains
    /// without treating the reader as a request lock: the CLI answers nothing
    /// here, the prompt is only written.
    fn drain_queued(&self) {
        let (turn, frame, update) = {
            let mut state = self.state.lock().expect("session state");
            if state.pending_abort.is_some() || state.turn_open || !state.pending_turns.is_empty() {
                return;
            }
            let Some(prompt) = state.dequeue() else {
                return;
            };
            let turn = state.reserve_turn();
            let frame = state.prompt_frame(&prompt.text, &prompt.images);
            let update = state.queue_record();
            (turn, frame, update)
        };
        self.emit(update);
        if let Err(error) = self.write_value(&frame) {
            let update = {
                let mut state = self.state.lock().expect("session state");
                state.pending_turns.retain(|pending| *pending != turn);
                state.clear_queue()
            };
            self.emit(update);
            self.emit(json!({
                "type": "agent_failed",
                "error": format!("{DISPLAY_NAME} could not start a queued prompt: {error}"),
            }));
        }
    }
}

/// One Claude Code process, as the daemon's transport.
pub struct ClaudeSession {
    inner: Arc<Inner>,
}

impl std::fmt::Debug for ClaudeSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ClaudeSession")
            .field("epoch", &self.inner.epoch)
            .field("alive", &self.is_alive())
            .finish()
    }
}

impl ClaudeSession {
    /// Starts the CLI in a thread's checkout and waits for its handshake.
    pub fn start(
        config: &ClaudeConfig,
        generation: u64,
    ) -> Result<(ClaudeSession, Receiver<Record>), String> {
        Self::start_with_timeout(config, generation, INITIALIZE_TIMEOUT)
    }

    /// The same start with a caller-chosen handshake bound, for a catalog probe
    /// whose deadline is shorter than a thread's.
    pub fn start_with_timeout(
        config: &ClaudeConfig,
        generation: u64,
        timeout: Duration,
    ) -> Result<(ClaudeSession, Receiver<Record>), String> {
        if !config.cwd.is_dir() {
            return Err(format!(
                "the workspace directory {} does not exist",
                config.cwd.display()
            ));
        }

        let mut args = vec![
            "--print".to_owned(),
            "--verbose".to_owned(),
            "--input-format".to_owned(),
            "stream-json".to_owned(),
            "--output-format".to_owned(),
            "stream-json".to_owned(),
            // The deltas are what let the transcript write a row while it is being
            // said; the full message still closes it.
            "--include-partial-messages".to_owned(),
            // A prompt this daemon queued is echoed when the CLI takes it, which
            // is what makes a queued row appear at the moment it is delivered.
            "--replay-user-messages".to_owned(),
            // Permission asks travel over the control channel rather than being
            // denied with no one to answer them.
            "--permission-prompt-tool".to_owned(),
            "stdio".to_owned(),
            "--permission-mode".to_owned(),
            flag_permission_mode(&config.work_mode).to_owned(),
            // The option this permits is still off until the mode is chosen; the
            // catalog lists `bypassPermissions`, so it has to be selectable.
            "--allow-dangerously-skip-permissions".to_owned(),
        ];
        if let Some(session) = config
            .resume_session
            .as_deref()
            .map(str::trim)
            .filter(|session| !session.is_empty())
        {
            args.push("--resume".to_owned());
            args.push(session.to_owned());
        }
        if !config.persist_session {
            // A probe opens no conversation: it must not appear in the person's
            // own Claude Code session list.
            args.push("--no-session-persistence".to_owned());
        }

        let mut command = Command::new(&config.program);
        command
            .args(&args)
            .current_dir(&config.cwd)
            .env("PATH", &config.path)
            .env("PWD", &config.cwd)
            .env("CLAUDE_CODE_ENTRYPOINT", SDK_ENTRYPOINT)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        command.process_group(0);

        let mut child = command
            .spawn()
            .map_err(|error| format!("{DISPLAY_NAME} could not be started: {error}"))?;
        crate::process::track_child(&child);
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| format!("{DISPLAY_NAME}'s input was not piped"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| format!("{DISPLAY_NAME}'s output was not piped"))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| format!("{DISPLAY_NAME}'s stderr was not piped"))?;

        let (sink, records) = sync_channel(MAX_BUFFERED_RECORDS);
        let started_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        let epoch = format!("claude-{}-{started_at}", child.id());
        let inner = Arc::new(Inner {
            generation,
            epoch,
            stdin: Mutex::new(Some(stdin)),
            child: Mutex::new(Some(child)),
            closed: Mutex::new(None),
            stopped: AtomicBool::new(false),
            stderr_tail: Arc::new(Mutex::new(Vec::new())),
            sink,
            next_seq: AtomicU64::new(0),
            next_request: AtomicU64::new(1),
            waiting: Mutex::new(HashMap::new()),
            state: Mutex::new(State::default()),
            readers: Mutex::new(Vec::new()),
        });
        let session = ClaudeSession {
            inner: Arc::clone(&inner),
        };

        let reader = std::thread::Builder::new()
            .name(format!("nexo-claude-stdout-{generation}"))
            .spawn({
                let inner = Arc::clone(&inner);
                move || read_stdout(inner, stdout)
            })
            .map_err(|error| format!("{DISPLAY_NAME}'s reader could not start: {error}"))?;
        inner.readers.lock().expect("readers lock").push(reader);
        let stderr_reader = match std::thread::Builder::new()
            .name(format!("nexo-claude-stderr-{generation}"))
            .spawn({
                let tail = Arc::clone(&inner.stderr_tail);
                move || process::drain_stderr(stderr, tail, STDERR_TAIL_BYTES)
            }) {
            Ok(reader) => reader,
            Err(error) => {
                // The process and the reader that is already running would outlive
                // a start that never happens.
                session.close();
                session.join_within(crate::catalog::PROBE_STOP_WAIT);
                return Err(format!(
                    "{DISPLAY_NAME}'s stderr reader could not start: {error}"
                ));
            }
        };
        inner
            .readers
            .lock()
            .expect("readers lock")
            .push(stderr_reader);

        let initialized = session
            .control_request(json!({ "subtype": "initialize" }), timeout)
            .map_err(|error| error.to_string())
            .and_then(|response| success_value(&response));
        let initialized = match initialized {
            Ok(value) => value,
            Err(problem) => {
                session.close();
                session.join_within(crate::catalog::PROBE_STOP_WAIT);
                return Err(format!("{DISPLAY_NAME} did not initialize: {problem}"));
            }
        };
        session
            .inner
            .state
            .lock()
            .expect("session state")
            .adopt_initialize(&initialized);
        session.emit_state();
        Ok((session, records))
    }

    /// The models this process offers, for a catalog probe that wants nothing else.
    #[must_use]
    pub fn models(&self) -> Vec<Value> {
        self.inner.state.lock().expect("session state").catalog()
    }

    /// The `get_state` answer, emitted so the thread row learns the session.
    fn emit_state(&self) {
        let record = {
            let state = self.inner.state.lock().expect("session state");
            translate::state_record(&state)
        };
        self.inner.emit(record);
    }

    /// Sends a control request and waits for its answer object. A refusal is an
    /// answer too; [`success_value`] decides which it was.
    fn control_request(&self, request: Value, timeout: Duration) -> Result<Value, BridgeError> {
        let request_id = format!(
            "nexo-{}-{}",
            self.inner.generation,
            self.inner.next_request.fetch_add(1, Ordering::Relaxed)
        );
        let (reply, answer) = sync_channel(1);
        self.inner
            .waiting
            .lock()
            .expect("waiting lock")
            .insert(request_id.clone(), reply);
        let frame = json!({
            "type": "control_request",
            "request_id": request_id,
            "request": request,
        });
        if let Err(error) = self.inner.write_value(&frame) {
            self.inner
                .waiting
                .lock()
                .expect("waiting lock")
                .remove(&request_id);
            return Err(error);
        }
        match answer.recv_timeout(timeout) {
            Ok(response) => response,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                self.inner
                    .waiting
                    .lock()
                    .expect("waiting lock")
                    .remove(&request_id);
                Err(BridgeError::Timeout(request_id))
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err(BridgeError::Gone(
                self.inner
                    .closed
                    .lock()
                    .expect("closed lock")
                    .clone()
                    .unwrap_or_else(|| format!("{DISPLAY_NAME} went away")),
            )),
        }
    }

    /// A control request whose refusal is the caller's answer: `Ok` is the success
    /// payload, `Err` says whether Claude Code refused or the transport failed.
    fn control_call(&self, request: Value, timeout: Duration) -> Result<Value, ControlFailure> {
        match self.control_request(request, timeout) {
            Ok(response) => success_value(&response).map_err(ControlFailure::Refused),
            Err(error) => Err(ControlFailure::Transport(error)),
        }
    }

    /// One prompt: starts the turn when the session is idle, or joins the
    /// daemon's queue when a turn is open. A queued prompt is written to the CLI
    /// only when the result of the turn before it arrives, which is what keeps
    /// the CLI's hidden queue empty and the snapshot this daemon reports true.
    fn prompt(&self, record: &Value, kind: QueueKind) -> Result<Value, BridgeError> {
        let text = record.get("message").and_then(Value::as_str).unwrap_or("");
        let images = record
            .get("images")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default();
        if text.trim().is_empty() && images.is_empty() {
            return Ok(json!({ "success": false, "error": "there is nothing to send" }));
        }
        let (turn, frame, queued) = {
            let mut state = self.inner.state.lock().expect("session state");
            if state.busy() {
                let update = state.enqueue(kind, text, images);
                (None, None, Some(update))
            } else {
                // Register before writing: a fast CLI can finish the turn before
                // its write acknowledgement is mirrored into the fold.
                let turn = state.reserve_turn();
                let frame = state.prompt_frame(text, images);
                (Some(turn), Some(frame), None)
            }
        };
        if let Some(update) = queued {
            self.inner.emit(update);
            return Ok(json!({ "success": true, "data": { "disposition": "queued" } }));
        }
        let turn = turn.expect("an idle session reserves a turn");
        let frame = frame.expect("an idle session builds a prompt frame");
        if let Err(error) = self.inner.write_value(&frame) {
            self.inner
                .state
                .lock()
                .expect("session state")
                .pending_turns
                .retain(|pending| *pending != turn);
            return Err(error);
        }
        Ok(json!({ "success": true, "data": { "disposition": "started" } }))
    }

    /// Stops the accepted turn, including the wait before its first output. The
    /// marker is installed before the write so a result racing the answer remains
    /// attached to this turn; an idle abort installs no marker at all.
    fn abort(&self, timeout: Duration) -> Result<Value, BridgeError> {
        let turn = {
            let mut state = self.inner.state.lock().expect("session state");
            let Some(turn) = state.pending_turns.front().copied() else {
                return Ok(json!({ "success": true, "aborted": false }));
            };
            if state.pending_abort.is_some() {
                // The first response already owns the cancellation. Repeating it
                // must not cancel a later run admitted while its result is pending.
                return Ok(json!({ "success": true, "aborted": false }));
            }
            state.pending_abort = Some(PendingAbort {
                turn,
                acknowledged: false,
                terminal: None,
            });
            turn
        };
        let answer = self.control_call(json!({ "subtype": "interrupt" }), timeout);
        let released = self
            .inner
            .state
            .lock()
            .expect("session state")
            .finish_abort(turn, answer.is_ok());
        if let Some(terminal) = released {
            self.inner.emit(terminal);
        }
        if answer.is_ok() {
            let dialogs = {
                let mut state = self.inner.state.lock().expect("session state");
                state.take_dialogs()
            };
            for id in dialogs {
                // A question no process is waiting on any more: the projection clears
                // its dialog rather than leaving the composer paused forever.
                self.inner.emit(json!({
                    "type": "extension_ui_response",
                    "id": id,
                    "cancelled": true,
                }));
            }
        }
        // A result that raced the interrupt may already have ended the turn and
        // freed the queue; this starts its next prompt. While the turn is still
        // active, or the process is gone, it does nothing.
        if !matches!(answer, Err(ControlFailure::Transport(_))) {
            self.inner.drain_queued();
        }
        if let Err(failure) = answer {
            return failure.into_answer();
        }
        Ok(json!({ "success": true, "aborted": true }))
    }

    /// Points the session at one of the CLI's models.
    fn set_model(&self, model: &str, timeout: Duration) -> Result<Value, BridgeError> {
        if model.trim().is_empty() {
            return Ok(json!({ "success": false, "error": "the request names no model" }));
        }
        let answer = match self.control_call(
            json!({ "subtype": "set_model", "model": model.trim() }),
            timeout,
        ) {
            Ok(answer) => answer,
            Err(ControlFailure::Refused(problem)) => {
                return Ok(json!({ "success": false, "error": problem }));
            }
            Err(ControlFailure::Transport(error)) => return Err(error),
        };
        let applied = answer
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or(model)
            .to_owned();
        let mut state = self.inner.state.lock().expect("session state");
        // The request names the alias the picker offered; the answer names what it
        // resolved to, which may be a model several aliases share.
        if state.models.iter().any(|row| row.id == model.trim()) {
            state.adopt_model(model.trim());
        } else {
            state.adopt_reported_model(&applied);
        }
        let model = state.model_value();
        Ok(json!({ "success": true, "data": { "model": model } }))
    }

    /// The effort of the next turn. The CLI keeps it in its flag-settings layer,
    /// which is the one part of its settings a session can change while running.
    fn set_effort(&self, level: &str, timeout: Duration) -> Result<Value, BridgeError> {
        if level.trim().is_empty() {
            return Ok(json!({ "success": false, "error": "the request names no thinking level" }));
        }
        match self.control_call(
            json!({ "subtype": "apply_flag_settings", "settings": { "effortLevel": level.trim() } }),
            timeout,
        ) {
            Ok(_) => {
                let level = level.trim().to_owned();
                self.inner.state.lock().expect("session state").effort =
                    Some(level.clone());
                // Same change, in the fold's own vocabulary: the row follows the
                // effort the CLI just accepted.
                self.inner.emit(json!({ "type": "thinking_level_changed", "level": level }));
                Ok(json!({ "success": true }))
            }
            Err(failure) => failure.into_answer(),
        }
    }

    /// Applies a work mode by the id Claude Code's own catalog names.
    fn set_work_mode(&self, mode: &str, timeout: Duration) -> Result<Value, BridgeError> {
        if mode.trim().is_empty() {
            return Ok(json!({ "success": false, "error": "the request names no work mode" }));
        }
        let canonical = canonical_permission_mode(mode);
        match self.control_call(
            json!({ "subtype": "set_permission_mode", "mode": canonical }),
            timeout,
        ) {
            Ok(_) => {
                self.inner
                    .state
                    .lock()
                    .expect("session state")
                    .permission_mode = Some(canonical.to_owned());
                Ok(json!({ "success": true }))
            }
            Err(failure) => failure.into_answer(),
        }
    }

    /// Stops one background task through the CLI's own `stop_task` control
    /// request. The task's `task_notification` reports the outcome separately.
    fn stop_task(&self, job_id: &str, timeout: Duration) -> Result<Value, BridgeError> {
        if job_id.trim().is_empty() {
            return Ok(json!({ "success": false, "error": "the request names no job" }));
        }
        match self.control_call(
            json!({ "subtype": "stop_task", "task_id": job_id.trim() }),
            timeout,
        ) {
            Ok(_) => Ok(json!({ "success": true, "data": { "id": job_id.trim() } })),
            Err(ControlFailure::Refused(problem)) => {
                Ok(json!({ "success": false, "error": problem }))
            }
            Err(ControlFailure::Transport(error)) => Err(error),
        }
    }

    /// Answers one permission request: a plain tool allow hands back its input
    /// unchanged, while an `AskUserQuestion` hands it back with the person's
    /// answers under `answers`, keyed by the question text the CLI asked.
    fn answer_dialog(&self, record: &Value) -> Result<Value, String> {
        let dialog_id = record.get("id").and_then(Value::as_str).unwrap_or_default();
        let cancelled = record
            .get("cancelled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let value = record.get("value").and_then(Value::as_str);
        let wait = self
            .inner
            .state
            .lock()
            .expect("session state")
            .dialogs
            .remove(dialog_id)
            .ok_or_else(|| "that question has already been answered or replaced".to_owned())?;
        let permission = if wait.questions.is_empty() {
            let allow_always = !cancelled
                && !wait.suggestions.is_empty()
                && value.is_some_and(|label| label.eq_ignore_ascii_case(ALLOW_ALWAYS_LABEL));
            let allow_once =
                !cancelled && value.is_some_and(|label| label.eq_ignore_ascii_case(ALLOW_LABEL));
            if allow_always {
                json!({
                    "behavior": "allow",
                    "updatedInput": wait.input,
                    "updatedPermissions": wait.suggestions,
                })
            } else if allow_once {
                json!({ "behavior": "allow", "updatedInput": wait.input })
            } else {
                json!({
                    "behavior": "deny",
                    "message": "The person declined this tool call.",
                })
            }
        } else if cancelled {
            json!({
                "behavior": "deny",
                "message": "The person declined to answer the questions.",
            })
        } else {
            let answers = claude_answers(value, &wait.questions)?;
            let mut input = match wait.input {
                Value::Object(input) => input,
                _ => return Err("Claude Code asked a question with no input object".to_owned()),
            };
            input.insert("answers".to_owned(), Value::Object(answers));
            json!({ "behavior": "allow", "updatedInput": Value::Object(input) })
        };
        self.inner
            .write_value(&json!({
                "type": "control_response",
                "response": {
                    "subtype": "success",
                    "request_id": wait.request_id,
                    "response": permission,
                },
            }))
            .map_err(|error| error.to_string())?;
        Ok(json!({ "success": true }))
    }

    /// Runs one command in the daemon's vocabulary and returns its answer. The
    /// flag says whether the fold reads this command's `response` record: the ones
    /// that change a run or a session do, the reads do not.
    fn command(&self, record: &Value, timeout: Duration) -> Result<(Value, bool), BridgeError> {
        let command = record.get("type").and_then(Value::as_str).unwrap_or("");
        let (answer, mirrored) = match command {
            "prompt" | "follow_up" => (self.prompt(record, QueueKind::FollowUp)?, true),
            // Claude Code's stream-json input has no mid-turn injection; a steer
            // waits in the steering list and runs when the current turn ends.
            "steer" => (self.prompt(record, QueueKind::Steering)?, true),
            "abort" => (self.abort(timeout)?, true),
            "get_state" => {
                let answer = {
                    let state = self.inner.state.lock().expect("session state");
                    json!({ "success": true, "data": state.state_value() })
                };
                (answer, true)
            }
            "set_model" => {
                let model = record.get("modelId").and_then(Value::as_str).unwrap_or("");
                (self.set_model(model, timeout)?, true)
            }
            "set_thinking_level" => {
                let level = record.get("level").and_then(Value::as_str).unwrap_or("");
                (self.set_effort(level, timeout)?, false)
            }
            "get_available_models" => {
                let models = self.inner.state.lock().expect("session state").catalog();
                (
                    json!({ "success": true, "data": { "models": models } }),
                    false,
                )
            }
            "get_available_thinking_levels" => {
                let levels = self.inner.state.lock().expect("session state").levels();
                (
                    json!({ "success": true, "data": { "levels": levels } }),
                    false,
                )
            }
            "available_work_modes" => (
                json!({ "success": true, "data": { "modes": WorkModeOption::claude_catalog() } }),
                false,
            ),
            "set_work_mode" => {
                let mode = record.get("mode").and_then(Value::as_str).unwrap_or("");
                (self.set_work_mode(mode, timeout)?, false)
            }
            "set_session_name" => {
                let name = record.get("name").and_then(Value::as_str).unwrap_or("");
                if name.trim().is_empty() {
                    (
                        json!({ "success": false, "error": "a session needs a name" }),
                        false,
                    )
                } else {
                    match self.control_call(
                        json!({ "subtype": "rename_session", "title": name.trim() }),
                        timeout,
                    ) {
                        Ok(_) => (json!({ "success": true }), false),
                        Err(failure) => (failure.into_answer()?, false),
                    }
                }
            }
            "extension_ui_response" => (
                self.answer_dialog(record).map_err(BridgeError::Gone)?,
                false,
            ),
            "get_messages" => (
                json!({
                    "success": false,
                    "error": format!(
                        "{DISPLAY_NAME} does not replay a session's transcript; this daemon's store is the transcript"
                    ),
                }),
                false,
            ),
            "clear_queue" => {
                let update = self
                    .inner
                    .state
                    .lock()
                    .expect("session state")
                    .clear_queue();
                self.inner.emit(update);
                (json!({ "success": true }), false)
            }
            "new_session" | "switch_session" | "fork_session" => (
                json!({
                    "success": false,
                    "error": format!(
                        "{DISPLAY_NAME} continues a conversation by session id on the thread that owns it; start another thread for a different one"
                    ),
                }),
                false,
            ),
            "available_agent_presets" | "set_agent_preset" => (
                json!({
                    "success": false,
                    "error": format!("{DISPLAY_NAME} builds no session compositions"),
                }),
                false,
            ),
            "kill_job" => (
                self.stop_task(
                    record.get("jobId").and_then(Value::as_str).unwrap_or(""),
                    timeout,
                )?,
                false,
            ),
            "job_output" => (
                json!({
                    "success": false,
                    "error": format!("{DISPLAY_NAME} exposes a background task's log through `pi.jobOutput`, not this command"),
                }),
                false,
            ),
            other => (
                json!({
                    "success": false,
                    "error": format!("{DISPLAY_NAME} has no answer for `{other}`"),
                }),
                false,
            ),
        };
        Ok((answer, mirrored))
    }

    fn closed_reason(&self) -> Option<String> {
        self.inner.closed.lock().expect("closed lock").clone()
    }
}

impl Transport for ClaudeSession {
    fn epoch(&self) -> &str {
        &self.inner.epoch
    }

    fn is_alive(&self) -> bool {
        self.closed_reason().is_none()
    }

    fn stderr_tail(&self) -> String {
        let tail = self.inner.stderr_tail.lock().expect("stderr lock");
        String::from_utf8_lossy(&tail).into_owned()
    }

    fn request(&self, record: Value, timeout: Duration) -> Result<Value, BridgeError> {
        let command = record
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let (answer, mirrored) = self.command(&record, timeout)?;
        if mirrored {
            crate::records::emit_response(
                |record| self.inner.emit(record),
                &command,
                &answer,
                record.get("id"),
            );
        }
        Ok(answer)
    }

    fn write(&self, record: Value) -> Result<(), BridgeError> {
        match record.get("type").and_then(Value::as_str) {
            Some("extension_ui_response") => self.command(&record, REQUEST_TIMEOUT).map(|_| ()),
            _ => Ok(()),
        }
    }

    fn job_output(&self, job_id: &str) -> Option<String> {
        if job_id.trim().is_empty() {
            return None;
        }
        let from_cli = self
            .control_call(
                json!({ "subtype": "get_task_output", "task_id": job_id.trim() }),
                REQUEST_TIMEOUT,
            )
            .ok()
            .and_then(|answer| {
                answer
                    .get("output")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            });
        if let Some(output) = from_cli.as_deref().filter(|output| !output.is_empty()) {
            return Some(output.to_owned());
        }
        let output_file = self
            .inner
            .state
            .lock()
            .expect("session state")
            .tasks
            .get(job_id)
            .and_then(|task| task.output_file.clone());
        if let Some(output) = output_file
            .as_deref()
            .and_then(read_output_tail)
            .filter(|text| !text.is_empty())
        {
            return Some(output);
        }
        from_cli
    }

    fn close(&self) {
        if self.inner.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        // Closing the CLI's input is what ends its session; a process that ignores
        // it is signalled, and its process group takes its children with it.
        drop(self.inner.stdin.lock().expect("input lock").take());
        if let Some(mut child) = self.inner.child.lock().expect("child lock").take() {
            process::stop(&mut child);
        }
        self.inner.fail("the daemon retired this thread's runtime");
    }

    fn join(&self) {
        let readers = std::mem::take(&mut *self.inner.readers.lock().expect("readers lock"));
        for reader in readers {
            let _ = reader.join();
        }
    }

    fn join_within(&self, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        let readers = std::mem::take(&mut *self.inner.readers.lock().expect("readers lock"));
        for reader in readers {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() || !process::join_within(reader, remaining) {
                break;
            }
        }
    }

    fn work_modes(&self) -> Vec<WorkModeOption> {
        WorkModeOption::claude_catalog()
    }

    fn commands(&self) -> Vec<SlashCommand> {
        self.inner
            .state
            .lock()
            .expect("session state")
            .commands
            .clone()
    }
}

/* ------------------------------------------------------------------ reading ---- */

/// Reads the CLI's stdout until it ends, translating each frame.
fn read_stdout(inner: Arc<Inner>, stdout: impl Read) {
    let mut reader = BufReader::new(stdout);
    loop {
        match process::read_bounded_line(&mut reader, MAX_RECORD_BYTES) {
            Ok(process::BoundedLine::Line(line)) => {
                let line = line.trim_ascii();
                if line.is_empty() {
                    continue;
                }
                let frame: Value = match serde_json::from_slice(line) {
                    Ok(frame) => frame,
                    Err(error) => {
                        eprintln!("nexo-claude: a frame was not JSON: {error}");
                        continue;
                    }
                };
                handle_frame(&inner, frame);
            }
            Ok(process::BoundedLine::Oversize(_)) => {
                eprintln!("nexo-claude: skipped a frame larger than {MAX_RECORD_BYTES} bytes");
            }
            Ok(process::BoundedLine::Eof) => break,
            Err(error) => {
                eprintln!("nexo-claude: the output stream could not be read: {error}");
                break;
            }
        }
    }
    let stopped = inner.stopped.load(Ordering::SeqCst);
    let update = inner.state.lock().expect("session state").clear_queue();
    inner.emit(update);
    inner.emit(json!({
        "type": "process_exit",
        "epoch": inner.epoch,
        "reason": if stopped {
            "the daemon retired this thread's runtime".to_owned()
        } else {
            format!("{DISPLAY_NAME} closed its output stream")
        },
        "stopped": stopped,
    }));
    inner.fail("Claude Code closed its output stream");
}

/// One frame from stdout: an answer to a control request, a request of the CLI's
/// own, or a message in the stream-json vocabulary.
fn handle_frame(inner: &Arc<Inner>, frame: Value) {
    match frame.get("type").and_then(Value::as_str).unwrap_or("") {
        "control_response" => {
            if let Some(response) = frame.get("response") {
                inner.deliver(response);
            }
        }
        "control_request" => handle_control_request(inner, &frame),
        _ => {
            let ended_turn = frame.get("type").and_then(Value::as_str) == Some("result");
            let records = {
                let mut state = inner.state.lock().expect("session state");
                translate::message(&mut state, &frame)
            };
            for record in records {
                inner.emit(record);
            }
            if ended_turn {
                inner.drain_queued();
            }
        }
    }
}

/// One `AskUserQuestion` question, normalized to the daemon's `ask` dialog
/// record plus the question text the CLI keys its answer by.
struct ClaudeQuestion {
    /// The id the daemon's dialog answers by.
    id: String,
    /// The question text, which is the key in Claude's `updatedInput.answers`.
    prompt: String,
    /// The entry the daemon's projection reads.
    record: Value,
}

/// Reads Claude's `AskUserQuestion` input into the daemon's question records.
/// The CLI sends each question with a `header`, 2-4 described options and
/// `multiSelect`; a newer shape may mark `kind` as `text` or `number`, which
/// becomes a text question here. Anything without a question is skipped rather
/// than shown as an empty card.
fn claude_questions(input: &Value) -> Vec<ClaudeQuestion> {
    let Some(questions) = input.get("questions").and_then(Value::as_array) else {
        return Vec::new();
    };
    questions
        .iter()
        .enumerate()
        .filter_map(|(index, question)| {
            let prompt = question
                .get("question")
                .and_then(Value::as_str)
                .or_else(|| question.get("prompt").and_then(Value::as_str))
                .filter(|prompt| !prompt.trim().is_empty())?
                .to_owned();
            let mut options = Vec::new();
            if let Some(entries) = question.get("options").and_then(Value::as_array) {
                for entry in entries {
                    let (label, description) = match entry {
                        Value::String(label) => (label.as_str(), None),
                        Value::Object(detail) => {
                            let Some(label) = detail.get("label").and_then(Value::as_str) else {
                                continue;
                            };
                            (label, detail.get("description").and_then(Value::as_str))
                        }
                        _ => continue,
                    };
                    if label.trim().is_empty() {
                        continue;
                    }
                    let mut option = serde_json::Map::new();
                    option.insert("label".to_owned(), json!(label));
                    if let Some(description) = description.filter(|text| !text.trim().is_empty()) {
                        option.insert("description".to_owned(), json!(description));
                    }
                    options.push(Value::Object(option));
                }
            }
            let declared_kind = question.get("kind").and_then(Value::as_str);
            let text_question =
                matches!(declared_kind, Some("text" | "number")) || options.is_empty();
            let kind = if text_question { "text" } else { "select" };
            if text_question {
                options.clear();
            }
            let id = format!("q{}", index + 1);
            let mut record = serde_json::Map::new();
            record.insert("id".to_owned(), json!(id.clone()));
            record.insert("kind".to_owned(), json!(kind));
            record.insert("prompt".to_owned(), json!(prompt.clone()));
            if let Some(description) = question
                .get("description")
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
            if question
                .get("multiSelect")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                record.insert("multiSelect".to_owned(), json!(true));
            }
            // Claude always lets the person type a custom answer for a choice
            // question; the UI draws an extra text field for it.
            record.insert("freeform".to_owned(), json!(!text_question));
            let placeholder = question
                .get("placeholder")
                .and_then(Value::as_str)
                .filter(|text| !text.trim().is_empty())
                .map(str::to_owned)
                .or_else(|| {
                    if declared_kind != Some("number") {
                        return None;
                    }
                    match (
                        question.get("min").and_then(Value::as_f64),
                        question.get("max").and_then(Value::as_f64),
                    ) {
                        (Some(min), Some(max)) => Some(format!("{min}–{max}")),
                        _ => None,
                    }
                });
            if let Some(placeholder) = placeholder {
                record.insert("placeholder".to_owned(), json!(placeholder));
            }
            if let Some(prefill) = question.get("defaultValue").and_then(|value| match value {
                Value::String(text) => Some(text.clone()),
                Value::Number(number) => Some(number.to_string()),
                _ => None,
            }) {
                record.insert("prefill".to_owned(), json!(prefill));
            }
            if let Some(optional) = question.get("optional").and_then(Value::as_bool) {
                record.insert("optional".to_owned(), json!(optional));
            }
            Some(ClaudeQuestion {
                id,
                prompt,
                record: Value::Object(record),
            })
        })
        .collect()
}

/// The `answers` map for an `AskUserQuestion` allow, keyed by question text.
/// The daemon's dialog answers by question id, so each id is mapped back to the
/// prompt Claude keys its result by.
fn claude_answers(
    value: Option<&str>,
    questions: &[(String, String)],
) -> Result<serde_json::Map<String, Value>, String> {
    let value = value.ok_or_else(|| "the question was answered without a value".to_owned())?;
    let parsed: Value = serde_json::from_str(value)
        .map_err(|error| format!("the answer was not the expected JSON: {error}"))?;
    let answers = parsed
        .get("answers")
        .and_then(Value::as_array)
        .ok_or_else(|| "the answer carried no answers array".to_owned())?;
    let mut by_id = HashMap::new();
    for answer in answers {
        let Some(id) = answer.get("id").and_then(Value::as_str) else {
            continue;
        };
        let text = answer.get("answer").and_then(Value::as_str).unwrap_or("");
        by_id.insert(id, text);
    }
    let mut answers = serde_json::Map::new();
    for (id, prompt) in questions {
        let answer = by_id.get(id.as_str()).copied().unwrap_or("");
        answers.insert(prompt.clone(), json!(answer));
    }
    Ok(answers)
}

/// A request the CLI makes of this host. A permission ask becomes the daemon's
/// dialog; `AskUserQuestion` becomes the question card so the person answers
/// Claude's own questions through the dialog, and anything this host has no
/// surface for is refused so a turn is not left blocked on a question nobody
/// was shown.
fn handle_control_request(inner: &Arc<Inner>, frame: &Value) {
    let request_id = frame
        .get("request_id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let request = frame.get("request").unwrap_or(&Value::Null);
    match request.get("subtype").and_then(Value::as_str).unwrap_or("") {
        "can_use_tool" => {
            let tool_name = request
                .get("tool_name")
                .and_then(Value::as_str)
                .unwrap_or("");
            let input = request.get("input").cloned().unwrap_or(Value::Null);
            let questions = if tool_name == "AskUserQuestion" {
                claude_questions(&input)
            } else {
                Vec::new()
            };
            let suggestions: Vec<Value> = request
                .get("permission_suggestions")
                .and_then(Value::as_array)
                .map(|suggestions| {
                    suggestions
                        .iter()
                        .filter(|suggestion| suggestion.is_object())
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            let has_suggestions = !suggestions.is_empty();
            let dialog_id = {
                let mut state = inner.state.lock().expect("session state");
                state.next_question += 1;
                let dialog_id = format!("claude-q{}", state.next_question);
                state.dialogs.insert(
                    dialog_id.clone(),
                    DialogWait {
                        request_id,
                        input: input.clone(),
                        questions: questions
                            .iter()
                            .map(|question| (question.id.clone(), question.prompt.clone()))
                            .collect(),
                        suggestions,
                    },
                );
                dialog_id
            };
            if !questions.is_empty() {
                let title = input
                    .get("title")
                    .and_then(Value::as_str)
                    .or_else(|| request.get("title").and_then(Value::as_str))
                    .filter(|title| !title.trim().is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("{DISPLAY_NAME} is asking"));
                inner.emit(json!({
                    "type": "extension_ui_request",
                    "id": dialog_id,
                    "method": "ask",
                    "title": title,
                    "questions": questions.into_iter().map(|question| question.record).collect::<Vec<_>>(),
                }));
                return;
            }
            let tool = if tool_name.is_empty() {
                "a tool"
            } else {
                tool_name
            };
            let title = request
                .get("title")
                .and_then(Value::as_str)
                .filter(|title| !title.trim().is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("Allow {tool}?"));
            let mut message_parts = Vec::new();
            if let Some(description) = request
                .get("description")
                .and_then(Value::as_str)
                .or_else(|| request.get("decision_reason").and_then(Value::as_str))
                .filter(|text| !text.trim().is_empty())
            {
                message_parts.push(description.trim().to_owned());
            }
            if let Some(preview) = tool_input_preview(tool_name, &input)
                && !message_parts.iter().any(|part| part.contains(&preview))
            {
                message_parts.push(preview);
            }
            let message = (!message_parts.is_empty()).then(|| message_parts.join("\n\n"));
            inner.emit(json!({
                "type": "extension_ui_request",
                "id": dialog_id,
                "method": "select",
                "title": title,
                "message": message,
                "options": translate::permission_options(has_suggestions),
            }));
        }
        other => {
            eprintln!("nexo-claude: declining a `{other}` request the daemon cannot surface");
            let _ = inner.write_value(&json!({
                "type": "control_response",
                "response": {
                    "subtype": "error",
                    "request_id": request_id,
                    "error": format!("this daemon cannot answer a `{other}` request"),
                },
            }));
        }
    }
}

/// How much of a tool input the permission dialog shows. Enough to recognise
/// a command or edit; a very large write or plan keeps its opening lines.
const TOOL_PREVIEW_MAX_CHARS: usize = 2_000;

fn nonempty_field<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
}

fn clamp_preview(text: String) -> String {
    if text.chars().count() <= TOOL_PREVIEW_MAX_CHARS {
        return text;
    }
    let mut clipped: String = text.chars().take(TOOL_PREVIEW_MAX_CHARS).collect();
    clipped.push('…');
    clipped
}

/// The tool input as the person approving the call should read it. Common
/// tools get their own shape — a command, a file and its edit lines — and the
/// rest fall back to the formatted arguments rather than hiding what runs.
fn tool_input_preview(tool: &str, input: &Value) -> Option<String> {
    if input.as_object().is_none_or(|object| object.is_empty()) {
        return None;
    }
    let preview = match tool.to_ascii_lowercase().as_str() {
        "bash" => nonempty_field(input, "command").map(str::to_owned),
        "read" => nonempty_field(input, "file_path").map(|path| {
            let offset = input.get("offset").and_then(Value::as_u64);
            let limit = input.get("limit").and_then(Value::as_u64);
            match (offset, limit) {
                (Some(offset), Some(limit)) => format!(
                    "{path} (lines {offset}–{})",
                    offset.saturating_add(limit.saturating_sub(1))
                ),
                (Some(offset), None) => format!("{path} (from line {offset})"),
                (None, Some(limit)) => format!("{path} (first {limit} lines)"),
                (None, None) => path.to_owned(),
            }
        }),
        "edit" => match nonempty_field(input, "file_path") {
            Some(path) => {
                let mut lines = vec![path.to_owned()];
                if let Some(old) = nonempty_field(input, "old_string") {
                    for line in old.lines() {
                        lines.push(format!("- {line}"));
                    }
                }
                if let Some(new) = nonempty_field(input, "new_string") {
                    for line in new.lines() {
                        lines.push(format!("+ {line}"));
                    }
                }
                Some(lines.join("\n"))
            }
            None => serde_json::to_string_pretty(input).ok(),
        },
        "write" => nonempty_field(input, "file_path").map(|path| {
            nonempty_field(input, "content")
                .map_or_else(|| path.to_owned(), |content| format!("{path}\n{content}"))
        }),
        "notebookedit" => nonempty_field(input, "notebook_path").map(str::to_owned),
        "webfetch" => match (
            nonempty_field(input, "url"),
            nonempty_field(input, "prompt"),
        ) {
            (Some(url), Some(prompt)) => Some(format!("{url}\n{prompt}")),
            (Some(url), None) => Some(url.to_owned()),
            _ => serde_json::to_string_pretty(input).ok(),
        },
        "websearch" => nonempty_field(input, "query").map(str::to_owned),
        _ => serde_json::to_string_pretty(input).ok(),
    };
    preview
        .filter(|text| !text.trim().is_empty())
        .map(clamp_preview)
}

/// How much of a background task's output file a log read returns.
const TASK_LOG_CHARS: usize = 16_000;

/// Reads the tail of Claude Code's output file for a background task. The file
/// is the CLI's own log; a read takes the last `TASK_LOG_CHARS` bytes.
fn read_output_tail(path: &std::path::Path) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let length = file.metadata().ok()?.len();
    let start = length.saturating_sub(TASK_LOG_CHARS as u64);
    if start > 0 {
        file.seek(SeekFrom::Start(start)).ok()?;
    }
    let mut bytes = Vec::new();
    file.take((TASK_LOG_CHARS + 4) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/* ------------------------------------------------------------------ helpers ---- */

/// The success payload of a control answer, or the agent's words for why it
/// refused.
fn success_value(response: &Value) -> Result<Value, String> {
    if response.get("subtype").and_then(Value::as_str) == Some("success") {
        return Ok(response.get("response").cloned().unwrap_or(Value::Null));
    }
    Err(response
        .get("error")
        .and_then(Value::as_str)
        .filter(|error| !error.is_empty())
        .unwrap_or("Claude Code refused the request")
        .to_owned())
}

/// The word the CLI's `--permission-mode` flag takes. Its canonical `default` is
/// spelled `manual` on the flag, and the control protocol keeps the canonical word.
fn flag_permission_mode(mode: &str) -> &str {
    match mode.trim() {
        "" | "default" | "manual" => "manual",
        other => other,
    }
}

/// The canonical permission-mode id, which is what the control protocol accepts.
fn canonical_permission_mode(mode: &str) -> &str {
    match mode.trim() {
        "" | "manual" => "default",
        other => other,
    }
}

/// What this environment's Claude Code offers a thread that does not exist yet.
///
/// The models come from the same `initialize` handshake a thread's process makes;
/// the process is started in `cwd` because that is where a thread would run and
/// the CLI's answer can depend on the checkout it starts in.
pub fn models(config: &ClaudeConfig) -> Result<Vec<Value>, String> {
    let mut probe = config.clone();
    probe.persist_session = false;
    let (session, records) =
        ClaudeSession::start_with_timeout(&probe, 0, INITIALIZE_TIMEOUT)?;
    let models = session.models();
    drop(records);
    session.close();
    session.join_within(crate::catalog::PROBE_STOP_WAIT);
    Ok(models)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_flag_and_the_control_protocol_spell_the_ask_mode_differently() {
        assert_eq!(flag_permission_mode("default"), "manual");
        assert_eq!(canonical_permission_mode("manual"), "default");
        assert_eq!(flag_permission_mode("acceptEdits"), "acceptEdits");
        assert_eq!(canonical_permission_mode("acceptEdits"), "acceptEdits");
        assert_eq!(flag_permission_mode(""), "manual");
    }

    #[test]
    fn a_refusal_is_the_agents_words_rather_than_a_payload() {
        let refusal = json!({ "subtype": "error", "request_id": "r1", "error": "no such model" });
        assert_eq!(success_value(&refusal), Err("no such model".to_owned()));
        let success =
            json!({ "subtype": "success", "request_id": "r1", "response": { "model": "opus" } });
        assert_eq!(success_value(&success), Ok(json!({ "model": "opus" })));
    }

    #[test]
    fn a_line_is_bounded_and_keeps_its_content() {
        let mut reader = std::io::Cursor::new(b"{\"a\":1}\n{\"b\":2}\n".to_vec());
        assert_eq!(
            process::read_bounded_line(&mut reader, 1024).expect("line"),
            process::BoundedLine::Line(b"{\"a\":1}".to_vec())
        );
        assert_eq!(
            process::read_bounded_line(&mut reader, 1024).expect("line"),
            process::BoundedLine::Line(b"{\"b\":2}".to_vec())
        );
        assert_eq!(
            process::read_bounded_line(&mut reader, 1024).expect("end"),
            process::BoundedLine::Eof
        );
    }

    #[test]
    fn a_frame_past_the_limit_is_skipped_without_ending_the_stream() {
        let mut input = vec![b'x'; 32];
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
            process::read_bounded_line(&mut reader, 8).expect("end"),
            process::BoundedLine::Eof
        );

        let mut eof_only = std::io::Cursor::new(vec![b'y'; 32]);
        assert_eq!(
            process::read_bounded_line(&mut eof_only, 8).expect("oversize"),
            process::BoundedLine::Oversize(32)
        );
        assert_eq!(
            process::read_bounded_line(&mut eof_only, 8).expect("eof"),
            process::BoundedLine::Eof
        );
    }

    #[test]
    fn a_permission_preview_shows_what_the_tool_will_do() {
        assert_eq!(
            tool_input_preview("Bash", &json!({ "command": "ls -la" })).as_deref(),
            Some("ls -la")
        );
        assert_eq!(
            tool_input_preview(
                "Edit",
                &json!({
                    "file_path": "/repo/a.ts",
                    "old_string": "old",
                    "new_string": "new",
                })
            )
            .as_deref(),
            Some("/repo/a.ts\n- old\n+ new")
        );
        assert_eq!(
            tool_input_preview(
                "Write",
                &json!({ "file_path": "/repo/a.ts", "content": "x" })
            )
            .as_deref(),
            Some("/repo/a.ts\nx")
        );
        assert!(
            tool_input_preview("ExitPlanMode", &json!({ "allowedPrompts": [] }))
                .as_deref()
                .is_some_and(|preview| preview.contains("allowedPrompts"))
        );
        assert_eq!(tool_input_preview("Bash", &json!({})), None);
    }

    #[test]
    fn an_alias_named_by_its_resolved_model_id_shows_the_routes_readable_name() {
        let mut state = State::default();
        state.adopt_initialize(&json!({
            "models": [
                {
                    "value": "sonnet",
                    "displayName": "workbuddy/deepseek-v4.1-flash[1m]",
                    "resolvedModel": "workbuddy/deepseek-v4.1-flash[1m]",
                    "supportedEffortLevels": ["low", "high"],
                },
                {
                    "value": "workbuddy/deepseek-v4.1-flash[1m]",
                    "displayName": "DeepSeek V4.1 Flash · WorkBuddy",
                    "supportedEffortLevels": ["low", "high"],
                },
                {
                    "value": "opus",
                    "displayName": "opus-without-a-readable-row",
                },
                {
                    "value": "missing",
                    "displayName": "no-such-route",
                },
            ],
        }));
        assert_eq!(state.models[0].id, "sonnet");
        assert_eq!(state.models[0].name, "DeepSeek V4.1 Flash · WorkBuddy");
        assert_eq!(state.models[1].name, "DeepSeek V4.1 Flash · WorkBuddy");
        assert_eq!(state.models[2].name, "opus-without-a-readable-row");
        assert_eq!(state.models[3].name, "no-such-route");
    }
}
