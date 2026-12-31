//! DeepSeek Harness over its resident web host: one session on a shared
//! [`host::Host`], translated into the records the daemon's fold already reads.
//!
//! Harness is not a stdio agent. Its client surface is the browser's own: unary
//! calls over HTTP, and one multiplexed socket that carries every stream of every
//! session. That shape is why this module looks the way it does:
//!
//! * **The host is shared, the session is not.** One `dsh web` process serves
//!   every thread; a thread is a session id inside it (see [`host`]).
//! * **A turn is a journal, not a reply.** `session/follow` streams durable
//!   events (the user's message, each model step, tool calls and results, the
//!   turn's end) plus process-local `assistant-stream` frames that carry the
//!   token deltas. Both are translated here into the record vocabulary the fold
//!   knows, which is what keeps the projection, the store and the protocol
//!   unchanged by a second agent.
//! * **The durable message wins.** A streamed step also commits an
//!   `assistant/message`; the text was already sent, so the committed copy only
//!   closes the row — including a step that said nothing and only called a tool.
//! * **A decision is the client's.** When Harness wants to run something its
//!   sandbox does not cover, or its `ask_user_question` tool needs an answer, it
//!   asks the client (a `waterfall` on the host-wide events stream) and waits.
//!   The daemon turns either into its dialog and answers with `$events/result`:
//!   an approval decision, or for user questions the host's structured answer
//!   batch, keyed by the question id and split into selected labels and custom
//!   text.
//! * **Work modes are the host's presets.** `workspace-write` and
//!   `danger-full-access` are the stock table and bundle the sandbox and the
//!   approval policy; a profile may configure others (including `read-only`), and
//!   `auto` joins a live catalog while its experimental review integration is
//!   registered. Switching is the `/permission` command, and the current value is
//!   the `permissions` projection. `custom` is the host's derived not-a-preset
//!   state, so it is never a switch target.

pub mod host;
mod translate;

pub use crate::dialogs::ALLOW_LABEL;

use crate::bridge::Record;
use crate::runtime::{InitialSessionOptions, Transport};
use host::{Host, HostConfig, Sink};
use nexo_proto::entities::{WorkMode, WorkModeOption};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use translate::Session;

/// One session of one host, as the daemon's transport.
pub struct DshSession {
    host: Arc<Host>,
    /// The generation stamped on this session's records. The daemon compares it
    /// against the live runtime's, so it has to be the same string the sink mints.
    epoch: String,
    state: Arc<Mutex<Session>>,
    records: Sink,
    /// The same records, wrapped in this session's translation. Host-wide frames
    /// (a projection, a decision) arrive on their own streams and take this road.
    host_frames: Sink,
    cwd: PathBuf,
    /// The `session/follow` stream this session is reading, so a reopened
    /// session stops the old generation.
    follow: Mutex<Option<String>>,
    /// Per-session ordered queue for `session/follow` records so blocking image
    /// fetches run off the shared mux reader thread.
    follow_tx: Arc<Mutex<Option<std::sync::mpsc::Sender<Value>>>>,
    follow_worker: Mutex<Option<std::thread::JoinHandle<()>>>,
    /// The `job/list` roster stream, closed with the session.
    jobs_stream: Mutex<Option<String>>,
    /// The job ids whose output stream this session opened, mapped to their
    /// stream id so they can be closed when a job leaves the roster or the
    /// session closes.
    job_follows: Arc<Mutex<std::collections::HashMap<String, String>>>,
    closed: Arc<AtomicBool>,
}

impl DshSession {
    /// Boots or joins a host, opens this thread's session there, and starts
    /// reading its journal.
    pub fn start(
        config: &HostConfig,
        generation: u64,
        cwd: &Path,
        resume: Option<&str>,
        work_mode: WorkMode,
        agent_preset: Option<&str>,
    ) -> Result<(DshSession, Receiver<Record>), String> {
        let host = host::acquire(config)?;
        let (sink, records, epoch) = record_sink(host.boot_id(), generation);
        let state = Arc::new(Mutex::new(Session::default()));
        let host_frames: Sink = {
            let state = Arc::clone(&state);
            let sink = Arc::clone(&sink);
            Arc::new(move |frame| translate::route(&state, &sink, frame))
        };
        let session = DshSession {
            host: Arc::clone(&host),
            epoch: epoch.clone(),
            state: Arc::clone(&state),
            records: Arc::clone(&sink),
            host_frames: Arc::clone(&host_frames),
            cwd: cwd.to_path_buf(),
            follow: Mutex::new(None),
            follow_tx: Arc::new(Mutex::new(None)),
            follow_worker: Mutex::new(None),
            jobs_stream: Mutex::new(None),
            job_follows: Arc::new(Mutex::new(std::collections::HashMap::new())),
            closed: Arc::new(AtomicBool::new(false)),
        };

        /* A stored conversation is adopted by id, not created: the host composes an
         * Agent for it on first use, so resuming is "open its streams and prompt it".
         * `session/create` only reuses a *blank* session, which is why it cannot be
         * the way in. */
        let (session_id, resumed) = match resume.filter(|id| !id.is_empty()) {
            Some(stored) => {
                session.state.lock().expect("session state").id = stored.to_owned();
                (stored.to_owned(), true)
            }
            None => (session.create(agent_preset)?, false),
        };
        // The host-wide frames this session cares about (`waterfall` decisions
        // and `projection` changes) name it, and the host routes them here.
        host.attach_session(&session_id, Arc::clone(&host_frames));
        session.follow()?;
        session.refresh()?;
        /* A resumed conversation already holds its own work mode, and its snapshot
         * reports it; a fresh one starts on the row's. */
        if !resumed {
            session.apply_work_mode(&work_mode)?;
        }
        session.emit_state();
        Ok((session, records))
    }

    /// Opens a blank session, composed from `agent_preset` when one is named.
    ///
    /// The composition is the host's to mount: `standard` without a preset, and a
    /// preset whose id it cannot resolve is a refusal rather than a fallback. A
    /// resumed session keeps the composition its log records, which is why this is
    /// only the way in for a fresh one.
    fn create(&self, agent_preset: Option<&str>) -> Result<String, String> {
        let mut request = json!({ "cwd": self.cwd.to_string_lossy() });
        if let Some(preset) = agent_preset.filter(|id| !id.is_empty()) {
            request["agentPreset"] = json!(preset);
        }
        let answer = self.host.rpc("session/create", json!({ "request": request }))?;
        let id = answer["sessionId"]
            .as_str()
            .ok_or_else(|| format!("{} opened no session", host::DISPLAY_NAME))?
            .to_owned();
        self.state.lock().expect("session state").id = id.clone();
        Ok(id)
    }

    /// Releases every host-side stream and session registration owned by this
    /// session. Returns `true` the first time it runs so `close()` emits
    /// `process_exit` once while `Drop` cleans up a failed startup silently.
    fn cleanup(&self) -> bool {
        if self.closed.swap(true, Ordering::SeqCst) {
            return false;
        }
        let previous = self.follow.lock().expect("follow lock").take();
        if let Some(stream) = previous {
            self.host.close_stream(&stream);
        }
        // The job roster is a stream of its own and the session owns it. Closing it
        // is also what drops its sink, which is the one that opens a stream per
        // running job and therefore holds the host: leaving it registered would keep
        // a retired thread's host alive for as long as the daemon runs.
        let roster = self.jobs_stream.lock().expect("jobs lock").take();
        if let Some(stream) = roster {
            self.host.close_stream(&stream);
        }
        let job_streams: Vec<String> = self
            .job_follows
            .lock()
            .expect("follows lock")
            .drain()
            .map(|(_, stream_id)| stream_id)
            .filter(|id| !id.is_empty())
            .collect();
        for stream in job_streams {
            self.host.close_stream(&stream);
        }
        let session_id = self.state.lock().expect("session state").id.clone();
        if !session_id.is_empty() {
            self.host.detach_session(&session_id);
        }
        self.follow_tx.lock().expect("follow tx").take();
        true
    }

    fn stop_follow_worker(&self) {
        self.follow_tx.lock().expect("follow tx").take();
        if let Some(worker) = self.follow_worker.lock().expect("follow worker").take() {
            crate::process::join_within(worker, Duration::from_secs(5));
        }
    }

    /// Reads this session's journal, with the process-local assistant stream the
    /// token deltas travel on.
    fn follow(&self) -> Result<(), String> {
        let session_id = self.state.lock().expect("session state").id.clone();
        if let Some(previous) = self.follow.lock().expect("follow lock").take() {
            self.host.close_stream(&previous);
        }
        self.stop_follow_worker();
        /* Harness names a tool result's image by a durable attachment reference;
         * the transcript draws data URIs, so read each image's bytes through
         * the host on a per-session worker before the result reaches the fold,
         * keeping strict ordering without stalling the shared mux reader. */
        let records = Arc::clone(&self.records);
        let host = Arc::clone(&self.host);
        let session = session_id.clone();
        let (tx, rx) = std::sync::mpsc::channel::<Value>();
        let worker = std::thread::Builder::new()
            .name("nexo-dsh-follow".to_owned())
            .spawn(move || {
                while let Ok(mut record) = rx.recv() {
                    let images = result_images(&host, &session, &record);
                    attach_result_images(&mut record, images);
                    records(record);
                }
            })
            .map_err(|error| format!("could not start session follow worker: {error}"))?;
        *self.follow_tx.lock().expect("follow tx") = Some(tx);
        *self.follow_worker.lock().expect("follow worker") = Some(worker);
        let sink_tx = Arc::clone(&self.follow_tx);
        let sink: Sink = Arc::new(move |record: Value| {
            if let Some(tx) = sink_tx.lock().expect("follow tx").as_ref() {
                let _ = tx.send(record);
            }
        });
        let state = Arc::clone(&self.state);
        let stream = match self.host.open_stream(
            "session/follow",
            json!({
                "request": {
                    "address": { "kind": "session", "sessionId": session_id },
                    // Without this the socket carries the durable journal only:
                    // the text would arrive once, when the step is over.
                    "assistantStream": true,
                },
            }),
            Arc::new(move |frame| translate::route(&state, &sink, frame)),
        ) {
            Ok(stream) => stream,
            Err(error) => {
                self.stop_follow_worker();
                return Err(error);
            }
        };
        *self.follow.lock().expect("follow lock") = Some(stream);

        // The job roster is a stream of its own: the registry is fenced by session
        // and keeps settled jobs for the owner's whole life, so it is not part of
        // the conversation.
        if let Some(previous) = self.jobs_stream.lock().expect("jobs lock").take() {
            self.host.close_stream(&previous);
        }
        let stale_job_follows: Vec<String> = {
            let mut follows = self.job_follows.lock().expect("follows lock");
            std::mem::take(&mut *follows)
                .into_values()
                .filter(|id| !id.is_empty())
                .collect()
        };
        for stream_id in stale_job_follows {
            self.host.close_stream(&stream_id);
        }
        let sink = Arc::clone(&self.records);
        let state = Arc::clone(&self.state);
        // Hold a weak reference to `Host` inside the roster callback so a failed
        // or lingering stream entry can never form an unbreakable `Host -> streams
        // -> Sink -> Arc<Host>` reference cycle.
        let host = Arc::downgrade(&self.host);
        let follows = Arc::clone(&self.job_follows);
        let closed = Arc::clone(&self.closed);
        let roster = self.host.open_stream(
            "job/list",
            json!({ "request": { "sessionId": session_id } }),
            Arc::new(move |frame| {
                if frame.get("type").and_then(Value::as_str) != Some("rows") {
                    translate::route(&state, &sink, frame);
                    return;
                }
                let Some(host) = host.upgrade() else {
                    return;
                };
                let records = state
                    .lock()
                    .expect("session state")
                    .adopt_jobs(frame.get("jobs").unwrap_or(&Value::Null));
                // Close follow streams for jobs that disappeared from the roster.
                for record in &records {
                    if record.get("type").and_then(Value::as_str) == Some("job_remove")
                        && let Some(job_id) = record.get("id").and_then(Value::as_str)
                    {
                        let stream_id = follows.lock().expect("follows lock").remove(job_id);
                        if let Some(stream_id) = stream_id.filter(|id| !id.is_empty()) {
                            host.close_stream(&stream_id);
                        }
                    }
                }
                // A running job has bytes to read; its stream is tracked so it can
                // be closed when the job leaves the roster or this session closes.
                let open = state.lock().expect("session state").open_job_ids();
                for job_id in open {
                    if closed.load(Ordering::SeqCst) {
                        break;
                    }
                    {
                        let mut follows = follows.lock().expect("follows lock");
                        if follows.contains_key(&job_id) {
                            continue;
                        }
                        follows.insert(job_id.clone(), String::new());
                    }
                    let sink = Arc::clone(&sink);
                    let state = Arc::clone(&state);
                    let id = job_id.clone();
                    let opened = host.open_stream(
                        "job/follow",
                        json!({
                            "request": { "sessionId": session_id, "jobId": job_id },
                        }),
                        Arc::new(move |frame| {
                            if let Some(record) =
                                state.lock().expect("session state").job_frame(&id, &frame)
                            {
                                sink(record);
                            }
                        }),
                    );
                    match opened {
                        Ok(stream_id) => {
                            let close_now = if closed.load(Ordering::SeqCst) {
                                follows.lock().expect("follows lock").remove(&job_id);
                                true
                            } else {
                                let mut follows = follows.lock().expect("follows lock");
                                match follows.get_mut(&job_id) {
                                    Some(slot) if slot.is_empty() => {
                                        *slot = stream_id.clone();
                                        false
                                    }
                                    _ => true,
                                }
                            };
                            if close_now {
                                host.close_stream(&stream_id);
                            }
                        }
                        Err(_) => {
                            let mut follows = follows.lock().expect("follows lock");
                            if follows.get(&job_id).is_some_and(String::is_empty) {
                                follows.remove(&job_id);
                            }
                        }
                    }
                }
                for record in records {
                    sink(record);
                }
            }),
        )?;
        *self.jobs_stream.lock().expect("jobs lock") = Some(roster);
        Ok(())
    }

    /// Reads the session baseline and the local command and preset metadata.
    ///
    /// The full model catalog may discover remote providers. It belongs to a
    /// picker read, so opening or resuming a session never waits on that discovery.
    fn refresh(&self) -> Result<(), String> {
        let session_id = self.state.lock().expect("session state").id.clone();
        // A resumed conversation may have no live agent yet. Its stored
        // projections and follow snapshot still name its route and permissions.
        let projections = self
            .host
            .rpc(
                "session/projections",
                json!({ "request": { "sessionId": session_id } }),
            )
            .unwrap_or(Value::Null);
        let values = &projections["values"];
        let presets = self.host.rpc("permissionPresets/catalog", json!({}))?;
        let agent_presets = self
            .host
            .rpc("agentPresets/list", json!({}))
            .unwrap_or(Value::Null);
        let commands = self
            .host
            .rpc("commands/list", json!({ "agentId": session_id }))
            .unwrap_or(Value::Null);
        let mut state = self.state.lock().expect("session state");
        state.adopt_projections(values);
        state.adopt_presets(&presets);
        state.adopt_agent_presets(&agent_presets);
        state.adopt_commands(&commands);
        Ok(())
    }

    /// Fetches the model picker's metadata on demand. Never hold the session
    /// lock across provider discovery: projections must keep following the host.
    fn refresh_catalog(&self) -> Result<(), String> {
        let catalog = self.host.rpc("models/catalog", json!({}))?;
        self.state.lock().expect("session state").adopt_catalog(&catalog);
        // A route initially uses its id as its display name. Publish the name
        // learned from the catalog through the same state record as any selection.
        self.emit_state();
        Ok(())
    }

    fn ensure_catalog(&self) -> Result<(), String> {
        if !self.state.lock().expect("session state").has_catalog() {
            self.refresh_catalog()?;
        }
        Ok(())
    }

    /// Applies the app's work mode as the host preset it stands for.
    fn apply_work_mode(&self, mode: &WorkMode) -> Result<(), String> {
        let preset = preset_id(mode);
        let current = self
            .state
            .lock()
            .expect("session state")
            .preset
            .clone();
        if current.as_deref() == Some(preset) {
            return Ok(());
        }
        let session_id = self.state.lock().expect("session state").id.clone();
        self.host.rpc(
            "commands/execute",
            json!({
                "agentId": session_id,
                "line": format!("/permission {preset}"),
                "submittedAttachments": [],
            }),
        )?;
        self.state.lock().expect("session state").preset = Some(preset.to_owned());
        Ok(())
    }

    /// The state the fold needs about this session: which one it is, what it runs
    /// with, and what it may do without asking.
    fn state_value(&self) -> Value {
        let state = self.state.lock().expect("session state");
        json!({
            "sessionId": state.id,
            "sessionFile": Value::Null,
            "model": state.model_value(),
            "thinkingLevel": state.effort,
        })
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
        self.records(record);
    }

    /// One record into the fold's queue. The sink owns the queue and the
    /// sequence; this is the one place a session writes to it.
    fn records(&self, record: Value) {
        (self.records)(record);
    }

    fn command(&self, record: &Value) -> Result<Value, String> {
        let command = record.get("type").and_then(Value::as_str).unwrap_or("");
        let answer = match command {
            "prompt" => self.prompt(prompt_text(record), prompt_images(record), "queue"),
            "steer" => self.prompt(prompt_text(record), prompt_images(record), "steer"),
            "follow_up" => self.prompt(prompt_text(record), prompt_images(record), "queue"),
            "abort" => self.abort(),
            "get_state" => Ok(self.state_value_answer()),
            "set_model" => self.set_model(
                record.get("provider").and_then(Value::as_str).unwrap_or(""),
                record.get("modelId").and_then(Value::as_str).unwrap_or(""),
                None,
            ),
            "set_thinking_level" => self.set_effort(
                record.get("level").and_then(Value::as_str).unwrap_or(""),
            ),
            "get_available_models" => {
                self.refresh_catalog()?;
                Ok(json!({
                    "success": true,
                    "data": { "models": self.state.lock().expect("session state").models() },
                }))
            }
            "get_available_thinking_levels" => {
                self.ensure_catalog()?;
                Ok(json!({
                    "success": true,
                    "data": { "levels": self.state.lock().expect("session state").efforts() },
                }))
            }
            "available_work_modes" => Ok(json!({
                "success": true,
                "data": { "modes": self.state.lock().expect("session state").presets.clone() },
            })),
            "available_agent_presets" => Ok(json!({
                "success": true,
                "data": self.state.lock().expect("session state").agent_preset_value(),
            })),
            "set_agent_preset" => self.set_agent_preset(
                record.get("preset").and_then(Value::as_str).unwrap_or(""),
            ),
            "set_work_mode" => self.set_work_mode(
                record.get("mode").and_then(Value::as_str).unwrap_or(""),
            ),
            "new_session" => self.new_session(),
            "switch_session" => self.switch_session(
                record.get("sessionPath").and_then(Value::as_str).unwrap_or(""),
            ),
            "set_session_name" => self.rename(
                record.get("name").and_then(Value::as_str).unwrap_or(""),
            ),
            "extension_ui_response" => self.answer(record),
            "fork_session" => self.fork_session(
                record.get("atSeq").and_then(Value::as_u64),
            ),
            "job_output" => Ok(json!({
                "success": true,
                "data": {
                    "output": self
                        .state
                        .lock()
                        .expect("session state")
                        .job_log(
                            record.get("jobId").and_then(Value::as_str).unwrap_or(""),
                        ),
                },
            })),
            "kill_job" => self.kill_job(
                record.get("jobId").and_then(Value::as_str).unwrap_or(""),
            ),
            // Harness addresses one queued item at a time, so clearing is one
            // removal per item. The daemon's own callers (`pi.clearQueue`, and the
            // queue rewrite behind `threads.replaceQueue`) only need the result:
            // the queue itself reaches every client through the host's projection.
            "clear_queue" => self.clear_queue(),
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

    fn state_value_answer(&self) -> Value {
        json!({ "success": true, "data": self.state_value() })
    }

    /// One prompt into the session's inbox: `queue` for the next turn, `steer`
    /// for the running one. Harness takes the prompt at once and runs it in its
    /// own time, which is the same contract Pi's `prompt` has.
    ///
    /// A line that names one of the host's slash commands is a command, not a
    /// message: it runs through `commands/execute` and answers "handled", which is
    /// how the fold learns no turn is coming. What the command said becomes a row,
    /// because a command whose output nobody sees is a command nobody can use.
    fn prompt(&self, text: &str, images: &[Value], mode: &str) -> Result<Value, String> {
        if text.trim().is_empty() && images.is_empty() {
            return Ok(json!({ "success": false, "error": "there is nothing to send" }));
        }
        // A line that names a command is a command, not a message; images ride on
        // messages, so a line carrying them is never read as one.
        let command = if images.is_empty() {
            self.state
                .lock()
                .expect("session state")
                .command_in(text)
        } else {
            None
        };
        if let Some(command) = command {
            return self.run_command(&command, text);
        }
        let session_id = self.state.lock().expect("session state").id.clone();
        let request_id = self
            .state
            .lock()
            .expect("session state")
            .next_prompt(&self.epoch);
        self.host.rpc(
            "session/prompt",
            json!({
                "request": {
                    "requestId": request_id,
                    "sessionId": session_id,
                    "mode": mode,
                    "content": prompt_content(text, images),
                },
            }),
        )?;
        // The row is the host's own echo, which arrives on the journal when the
        // prompt is delivered — immediately for a turn start, later for a queued
        // one. Sending one here as well would put every prompt on screen twice.
        Ok(json!({ "success": true, "data": { "disposition": "started" } }))
    }

    /// Runs one of the host's slash commands, and shows what it said.
    fn run_command(&self, command: &str, line: &str) -> Result<Value, String> {
        let session_id = self.state.lock().expect("session state").id.clone();
        let answer = self.host.rpc(
            "commands/execute",
            json!({
                "agentId": session_id,
                "line": line.trim(),
                "submittedAttachments": [],
            }),
        )?;
        let text = answer["result"]["text"]
            .as_str()
            .filter(|text| !text.trim().is_empty());
        // A command that says nothing (a model picker, a mode switch) leaves the
        // row the user typed, and nothing else.
        if let Some(text) = text {
            self.emit(json!({
                "type": "message_end",
                "message": {
                    "role": "assistant",
                    "content": [{ "type": "text", "text": text }],
                },
            }));
        }
        let _ = command;
        Ok(json!({ "success": true, "data": { "disposition": "handled" } }))
    }

    /// Stops the running turn. Harness reports the end through the journal, so
    /// this only asks; the fold learns how it ended from `turn/end`.
    fn abort(&self) -> Result<Value, String> {
        let session_id = self.state.lock().expect("session state").id.clone();
        let running = self.state.lock().expect("session state").turn_open;
        self.host.rpc(
            "session/cancel",
            json!({ "request": { "sessionId": session_id } }),
        )?;
        Ok(json!({ "success": true, "aborted": running }))
    }

    fn set_model(
        &self,
        provider: &str,
        model: &str,
        effort: Option<&str>,
    ) -> Result<Value, String> {
        if provider.is_empty() || model.is_empty() {
            return Ok(json!({
                "success": false,
                "error": "that model carries no provider and id to send",
            }));
        }
        let session_id = self.state.lock().expect("session state").id.clone();
        let effort = effort
            .map(str::to_owned)
            .or_else(|| self.state.lock().expect("session state").effort.clone());
        let mut selection = json!({ "sessionId": session_id, "provider": provider, "model": model });
        if let Some(effort) = &effort {
            selection["reasoningEffort"] = json!(effort);
        }
        let answer = self
            .host
            .rpc("session/selectModel", json!({ "request": selection }))?;
        let selected = &answer["selected"];
        let mut state = self.state.lock().expect("session state");
        state.adopt_selection(selected);
        Ok(json!({
            "success": true,
            "data": { "model": state.model_value() },
        }))
    }

    /// Sets the reasoning effort of the current route. The effort belongs to the
    /// model, so the host is asked to select the same model with a new effort
    /// rather than told about an effort on its own.
    fn set_effort(&self, level: &str) -> Result<Value, String> {
        let (provider, model) = {
            let state = self.state.lock().expect("session state");
            match &state.model {
                Some(model) => (model.provider.clone(), model.id.clone()),
                None => {
                    return Ok(json!({
                        "success": false,
                        "error": format!("{} has not named this session's model yet", host::DISPLAY_NAME),
                    }));
                }
            }
        };
        if level.is_empty() {
            return Ok(json!({
                "success": false,
                "error": "the request names no thinking level",
            }));
        }
        let answer = self.set_model(&provider, &model, Some(level))?;
        // The host is authoritative on the level it accepted: emit the effective
        // one, so the row follows the change the same way every session reports
        // a change it made.
        let effective = self.state.lock().expect("session state").effort.clone();
        if let Some(level) = effective.filter(|level| !level.is_empty()) {
            self.emit(json!({ "type": "thinking_level_changed", "level": level }));
        }
        Ok(answer)
    }

    /// Composes this session from one of the host's preset ids.
    ///
    /// A selection is the host's to accept: it only applies to a session that has
    /// not started its first turn, and the host says so itself rather than this
    /// module keeping a second copy of the rule. What comes back is the id the host
    /// resolved, which is what the picker then shows.
    fn set_agent_preset(&self, preset: &str) -> Result<Value, String> {
        if preset.is_empty() {
            return Err("a preset has to be named".to_owned());
        }
        let session_id = self.state.lock().expect("session state").id.clone();
        let chosen = self.host.rpc(
            "agentPresets/select",
            json!({ "agentId": session_id, "agentPreset": preset }),
        )?;
        let chosen = chosen.as_str().unwrap_or(preset).to_owned();
        self.state.lock().expect("session state").agent_preset = Some(chosen.clone());
        Ok(json!({ "success": true, "data": { "preset": chosen } }))
    }

    /// Applies a work mode by the preset id the host's catalog lists.
    fn set_work_mode(&self, mode: &str) -> Result<Value, String> {
        let mode = mode.to_owned();
        let offered = self.state.lock().expect("session state").presets.clone();
        if !mode_is_switchable(&mode, &offered) {
            let names: Vec<&str> = offered.iter().map(|option| option.id.as_str()).collect();
            return Ok(json!({
                "success": false,
                "error": format!(
                    "{} has no work mode called {mode}; it offers {}",
                    host::DISPLAY_NAME,
                    names.join(", ")
                ),
            }));
        }
        self.apply_work_mode(&mode)?;
        Ok(json!({ "success": true }))
    }

    fn new_session(&self) -> Result<Value, String> {
        /* A new conversation in the same thread keeps the composition the thread
         * was made with; the host records it on the session it opens. */
        let (previous, preset) = {
            let state = self.state.lock().expect("session state");
            (state.id.clone(), state.agent_preset.clone())
        };
        let id = self.create(preset.as_deref())?;
        self.rebind(&previous, &id)?;
        Ok(json!({ "success": true, "data": { "sessionId": id } }))
    }

    fn switch_session(&self, session_id: &str) -> Result<Value, String> {
        if session_id.is_empty() {
            return Ok(json!({
                "success": false,
                "error": "the request names no session to switch to",
            }));
        }
        // Adopted by id, like a resume: the host composes an Agent for a stored
        // session when it is first used, so there is nothing to create.
        let previous = {
            let mut state = self.state.lock().expect("session state");
            std::mem::replace(&mut state.id, session_id.to_owned())
        };
        self.rebind(&previous, session_id)?;
        Ok(json!({ "success": true, "data": self.state_value() }))
    }

    /// Points every registration at a session that replaced this one: the old
    /// follow stream and the old host routing are for a conversation that is no
    /// longer on screen.
    fn rebind(&self, previous: &str, session_id: &str) -> Result<(), String> {
        if !previous.is_empty() && previous != session_id {
            self.host.detach_session(previous);
        }
        self.host
            .attach_session(session_id, Arc::clone(&self.host_frames));
        self.follow()?;
        self.refresh()?;
        self.emit_state();
        Ok(())
    }

    fn rename(&self, name: &str) -> Result<Value, String> {
        if name.trim().is_empty() {
            return Ok(json!({ "success": false, "error": "a session needs a name" }));
        }
        let session_id = self.state.lock().expect("session state").id.clone();
        self.host.rpc(
            "session/rename",
            json!({ "request": { "sessionId": session_id, "title": name } }),
        )?;
        Ok(json!({ "success": true }))
    }

    /// Drops every prompt the host is holding.
    ///
    /// The removals go in one at a time because that is the shape the host gives —
    /// and a removal that fails is reported rather than retried, since the queue
    /// shown by the next projection is the truth either way.
    fn clear_queue(&self) -> Result<Value, String> {
        let (session_id, items) = {
            let state = self.state.lock().expect("session state");
            (
                state.id.clone(),
                state
                    .steering
                    .iter()
                    .chain(state.follow_up.iter())
                    .map(|(id, _)| id.clone())
                    .collect::<Vec<String>>(),
            )
        };
        let mut removed = 0usize;
        for item in items {
            self.host.rpc(
                "session/updateQueue",
                json!({
                    "request": {
                        "sessionId": session_id,
                        "itemId": item,
                        "action": { "kind": "remove" },
                    },
                }),
            )?;
            removed += 1;
        }
        let mut state = self.state.lock().expect("session state");
        state.steering.clear();
        state.follow_up.clear();
        Ok(json!({ "success": true, "data": { "removed": removed } }))
    }

    /// Branches this conversation at a point, and reports the branch's id.
    fn fork_session(&self, at_seq: Option<u64>) -> Result<Value, String> {
        let session_id = self.state.lock().expect("session state").id.clone();
        let mut request = json!({ "sessionId": session_id });
        if let Some(at) = at_seq {
            request["atSeq"] = json!(at);
        }
        // A refusal here is an answer, not a broken transport: a conversation with
        // no completed turn has nothing to branch from, and the client says so.
        let answer = match self.host.rpc("session/fork", json!({ "request": request })) {
            Ok(answer) => answer,
            Err(error) => return Ok(json!({ "success": false, "error": error })),
        };
        let Some(forked) = answer.get("sessionId").and_then(Value::as_str) else {
            return Ok(json!({
                "success": false,
                "error": format!("{} forked no session", host::DISPLAY_NAME),
            }));
        };
        Ok(json!({
            "success": true,
            "data": { "sessionId": forked },
        }))
    }

    /// Stops one background job on a person's behalf. The host records the kill and
    /// reports the settled status on the roster, which is what the row follows.
    fn kill_job(&self, job_id: &str) -> Result<Value, String> {
        if job_id.is_empty() {
            return Ok(json!({
                "success": false,
                "error": "the request names no job",
            }));
        }
        let session_id = self.state.lock().expect("session state").id.clone();
        let answer = self.host.rpc(
            "job/kill",
            json!({ "request": { "sessionId": session_id, "jobId": job_id } }),
        )?;
        Ok(json!({
            "success": true,
            "data": { "outcome": answer.get("outcome").cloned().unwrap_or(json!("requested")) },
        }))
    }

    /// Answers the decision the host is blocked on.
    fn answer(&self, record: &Value) -> Result<Value, String> {
        let dialog_id = record.get("id").and_then(Value::as_str).unwrap_or_default();
        let cancelled = record
            .get("cancelled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let value = record.get("value").and_then(Value::as_str);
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
        let outcome = question.outcome(cancelled, value)?;
        self.host.answer(question.event_id(), outcome)?;
        Ok(json!({ "success": true }))
    }
}

impl Transport for DshSession {
    fn epoch(&self) -> &str {
        &self.epoch
    }

    fn is_alive(&self) -> bool {
        !self.closed.load(Ordering::SeqCst) && self.host.closed_reason().is_none()
    }

    fn stderr_tail(&self) -> String {
        self.host.stderr_tail()
    }

    fn configure_initial(
        &self,
        options: &InitialSessionOptions,
        _timeout: Duration,
    ) -> Result<Value, crate::bridge::BridgeError> {
        if options.is_empty() {
            return Ok(json!({ "success": true }));
        }
        // The session already knows its provider and route. Selecting both the
        // model and effort takes one host call and never needs the full catalog.
        let answer = match &options.model {
            Some(model) => self.set_model(
                &model.provider,
                &model.id,
                options.thinking_level.as_deref(),
            ),
            None => self.set_effort(options.thinking_level.as_deref().unwrap_or_default()),
        };
        match answer {
            Ok(answer) => {
                if answer.get("success").and_then(Value::as_bool) == Some(true) {
                    self.emit_state();
                }
                Ok(answer)
            }
            Err(error) if self.is_alive() => Ok(json!({ "success": false, "error": error })),
            Err(error) => Err(crate::bridge::BridgeError::Gone(error)),
        }
    }

    fn request(&self, record: Value, _timeout: Duration) -> Result<Value, crate::bridge::BridgeError> {
        // The command is translated, not forwarded: Harness has no request/reply
        // per turn, and the answer here is this module's.
        match self.command(&record) {
            Err(error)
                if matches!(record["type"].as_str(),
                    Some("get_available_models" | "get_available_thinking_levels"))
                    && self.is_alive() =>
            {
                // A provider's catalog can fail while the session keeps working.
                // Report that read's refusal, rather than a dead runtime.
                Ok(json!({ "success": false, "error": error }))
            }
            answer => answer.map_err(crate::bridge::BridgeError::Gone),
        }
    }

    fn write(&self, record: Value) -> Result<(), crate::bridge::BridgeError> {
        match record.get("type").and_then(Value::as_str) {
            Some("extension_ui_response") => self
                .command(&record)
                .map(|_| ())
                .map_err(crate::bridge::BridgeError::Gone),
            _ => Ok(()),
        }
    }

    fn close(&self) {
        if !self.cleanup() {
            return;
        }
        // The runtime row is told the process is gone. The host itself stays up:
        // it serves every other thread, and stopping it here would take them down
        // with this one.
        self.emit(json!({
            "type": "process_exit",
            "epoch": "",
            "reason": "the daemon retired this thread's session",
            "stopped": true,
        }));
    }

    fn join(&self) {
        if let Some(worker) = self.follow_worker.lock().expect("follow worker").take() {
            let _ = worker.join();
        }
    }

    fn join_within(&self, timeout: Duration) {
        if let Some(worker) = self.follow_worker.lock().expect("follow worker").take() {
            crate::process::join_within(worker, timeout);
        }
    }

    /// The host's slash commands, in the order its catalog lists them.
    fn commands(&self) -> Vec<crate::bridge::SlashCommand> {
        self.state
            .lock()
            .expect("session state")
            .commands
            .iter()
            .map(|command| crate::bridge::SlashCommand {
                name: command.name.clone(),
                description: command.description.clone(),
                source: command.source.clone(),
            })
            .collect()
    }

    /// One job's retained output, for a panel that wants more than the row's tail.
    fn job_output(&self, job_id: &str) -> Option<String> {
        self.state.lock().expect("session state").job_log(job_id)
    }

    /// The presets this host offers. The daemon answers the picker from here, so a
    /// mode the host defines shows up without a build of this app knowing its name.
    fn work_modes(&self) -> Vec<nexo_proto::entities::WorkModeOption> {
        self.state.lock().expect("session state").presets.clone()
    }
}

impl Drop for DshSession {
    fn drop(&mut self) {
        let _ = self.cleanup();
        self.stop_follow_worker();
    }
}

/* ------------------------------------------------------------------ plumbing ---- */

/// One credential the host's providers name, and whether it is set.
///
/// The refs come from the host's own settings: every provider that declares an
/// `apiKeyEnv` needs that reference. Values never come back — the host describes
/// presence, never content — which is why this is a read of state, not of secrets.
pub fn credentials(config: &HostConfig) -> Result<Vec<Value>, String> {
    let host = host::acquire(config)?;
    let settings = host.rpc("settings/describe", json!({}))?;
    let mut refs: Vec<(String, String)> = Vec::new();
    for namespace in settings
        .get("namespaces")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(value) = namespace.get("value") else {
            continue;
        };
        // Two shapes declare a reference: a namespace with one provider names it
        // directly, and a namespace holding several names one per provider.
        let mut declared: Vec<(String, String)> = Vec::new();
        if let Some(reference) = value.get("apiKeyEnv").and_then(Value::as_str) {
            let provider = namespace
                .get("ns")
                .and_then(Value::as_str)
                .unwrap_or("harness");
            declared.push((reference.to_owned(), provider.to_owned()));
        }
        for (provider, entry) in value
            .get("providers")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            if let Some(reference) = entry.get("apiKeyEnv").and_then(Value::as_str) {
                declared.push((reference.to_owned(), provider.clone()));
            }
        }
        for (reference, provider) in declared {
            if reference.is_empty() || refs.iter().any(|(known, _)| known == &reference) {
                continue;
            }
            refs.push((reference, provider));
        }
    }
    if refs.is_empty() {
        return Ok(Vec::new());
    }
    let names: Vec<&str> = refs.iter().map(|(reference, _)| reference.as_str()).collect();
    let described = host.rpc("credentials/describe", json!({ "refs": names }))?;
    Ok(refs
        .into_iter()
        .map(|(reference, provider)| {
            let info = &described[&reference];
            json!({
                "reference": reference,
                "provider": provider,
                "configured": info.get("configured").and_then(Value::as_bool).unwrap_or(false),
                "source": info.get("source").and_then(Value::as_str),
                "writable": info.get("writable").and_then(Value::as_bool).unwrap_or(false),
            })
        })
        .collect())
}

/// Stores one credential in the host's own store.
pub fn set_credential(config: &HostConfig, reference: &str, value: &str) -> Result<(), String> {
    let host = host::acquire(config)?;
    host.rpc(
        "credentials/set",
        json!({ "ref": reference, "value": value }),
    )
    .map(|_| ())
}

/// Removes one credential from the host's own store.
pub fn clear_credential(config: &HostConfig, reference: &str) -> Result<(), String> {
    let host = host::acquire(config)?;
    host.rpc("credentials/unset", json!({ "ref": reference }))
        .map(|_| ())
}

/// The work mode is the host's own preset, and the host's catalog is the list of
/// ids that exist: a preset this build has never heard of is still a preset, and
/// one the host does not offer is refused where it is applied rather than guessed
/// at here.
fn preset_id(mode: &WorkMode) -> &str {
    mode.as_str()
}

/// Whether a mode may be written to the host.
///
/// `custom` is the host's derived not-a-preset state, so it is never a switch
/// target — even before a catalog has loaded, and even if a host listed it.
/// Once a catalog has arrived, only the ids it lists are accepted.
fn mode_is_switchable(mode: &str, offered: &[WorkModeOption]) -> bool {
    mode != "custom" && (offered.is_empty() || offered.iter().any(|option| option.id == mode))
}

/// What this environment's harness host offers a thread that does not exist yet.
///
/// Both halves are host-wide and both are creation-time choices: the routes the
/// picker lists (`models/catalog`) and the compositions a session is built
/// from (`agentPresets/list`). A draft is where the two are chosen together, so
/// one lease answers both — asking twice would be a second read of the same host,
/// and, on a host that is not up yet, a second boot.
pub struct Offer {
    /// The picker's rows: provider, id, name, and the efforts the route declares.
    pub models: Vec<Value>,
    /// The roster in the shape a session reports it: `{ presets, selected }`.
    pub presets: Value,
}

fn read_offer(host: &Host) -> Result<Offer, host::RpcError> {
    let catalog = host.rpc_checked("models/catalog", json!({}))?;
    let roster = host.rpc_checked("agentPresets/list", json!({}))?;
    Ok(Offer {
        models: translate::catalog_values(&catalog),
        presets: preset_roster(&roster),
    })
}

pub fn offer(config: &HostConfig) -> Result<Offer, String> {
    let (host, reused) = host::acquire_status(config)?;
    match read_offer(&host) {
        Ok(offer) => Ok(offer),
        Err(host::RpcError::Transport(reason)) if reused => {
            if !host.is_alive() {
                host.close("the harness host exited during catalog read");
            } else if !host.shutdown_if_idle("the idle harness host failed a catalog read") {
                return Err(reason);
            }
            drop(host);
            let fresh = host::acquire(config)?;
            read_offer(&fresh).map_err(|error| error.to_string())
        }
        Err(error) => Err(error.to_string()),
    }
}

/// The compositions alone, for a caller whose routes are already known.
///
/// The roster belongs to the host, so a composer that has no thread yet can offer
/// it before anything exists: the same call a session makes when it opens.
pub fn presets(config: &HostConfig) -> Result<Value, String> {
    let (host, reused) = host::acquire_status(config)?;
    match host.rpc_checked("agentPresets/list", json!({})) {
        Ok(roster) => Ok(preset_roster(&roster)),
        Err(host::RpcError::Transport(reason)) if reused => {
            if !host.is_alive() {
                host.close("the harness host exited during preset read");
            } else if !host.shutdown_if_idle("the idle harness host failed a preset read") {
                return Err(reason);
            }
            drop(host);
            let fresh = host::acquire(config)?;
            let roster = fresh
                .rpc_checked("agentPresets/list", json!({}))
                .map_err(|error| error.to_string())?;
            Ok(preset_roster(&roster))
        }
        Err(error) => Err(error.to_string()),
    }
}

/// The host's roster folded into the shape a session reports, so a draft and a
/// thread read the same field.
fn preset_roster(roster: &Value) -> Value {
    let mut session = translate::Session::default();
    session.adopt_agent_presets(roster);
    session.agent_preset_value()
}

pub fn list_sessions(config: &HostConfig) -> Result<Vec<Value>, String> {
    let host = host::acquire(config)?;
    let listed = host.rpc("session/list", json!({ "_request": {} }))?;
    let rows = listed
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let sessions = rows
        .iter()
        .filter(|row| row.get("blank").and_then(Value::as_bool) != Some(true))
        .filter(|row| row.get("parentSessionId").is_none_or(Value::is_null))
        .filter(|row| row.get("origin").and_then(Value::as_str) != Some("subagent"))
        .filter_map(|row| {
            let id = row.get("sessionId").and_then(Value::as_str)?;
            let cwd = row.get("cwd").and_then(Value::as_str)?;
            if !cwd.starts_with('/') {
                return None;
            }
            // Its own generated title, else the directory it worked in, else the id:
            // a session that never got a title is still worth resuming by where it
            // ran.
            let title = row["projections"]["values"]["title"]
                .as_str()
                .map(str::trim)
                .filter(|title| !title.is_empty())
                .map(str::to_owned)
                .or_else(|| {
                    std::path::Path::new(cwd)
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                })
                .unwrap_or_else(|| id.chars().take(8).collect());
            Some(json!({
                "sessionId": id,
                "title": title,
                "cwd": cwd,
                "updatedAtMs": row.get("updatedAt").and_then(Value::as_f64),
                "running": row.get("running").and_then(Value::as_bool).unwrap_or(false),
            }))
        })
        .collect();
    Ok(sessions)
}

fn prompt_text(record: &Value) -> &str {
    record.get("message").and_then(Value::as_str).unwrap_or("")
}

/// The images a prompt carries, in the daemon's own `{ data, mimeType }` shape.
///
/// Forwarded rather than dropped: the host accepts raster parts in a prompt and
/// says so itself when one is not an image it takes, which is better than a
/// prompt that quietly arrived without what the person attached to it.
fn prompt_images(record: &Value) -> &[Value] {
    record
        .get("images")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

/// One prompt's content, in the host's own part vocabulary: the words, if there
/// are any, then the images.
fn prompt_content(text: &str, images: &[Value]) -> Vec<Value> {
    let mut content = Vec::with_capacity(images.len() + 1);
    if !text.trim().is_empty() {
        content.push(json!({ "type": "text", "text": text }));
    }
    for image in images {
        content.push(json!({
            "type": "image",
            "mediaType": image.get("mimeType").and_then(Value::as_str).unwrap_or_default(),
            "data": image.get("data").and_then(Value::as_str).unwrap_or_default(),
        }));
    }
    content
}

/// The bounded queue and sequence a session's records travel on, shaped like the
/// stdio bridge's so the fold sees one kind of stream.
///
/// The epoch names the host process *and* the session in it. The store dedupes a
/// record by `(epoch, epoch_seq)` and keeps that key across daemon runs, so a
/// generation number alone — which restarts at 1 with every daemon — would make a
/// new daemon's first harness stream look like a repeat of an old one, and every
/// record on it would be dropped in silence.
fn record_sink(boot_id: &str, generation: u64) -> (Sink, Receiver<Record>, String) {
    let epoch = format!("dsh-{boot_id}-{generation}");
    let (sink, records) = crate::records::record_stream(epoch.clone());
    (sink, records, epoch)
}

/// The image attachments a Harness tool result names: its content blocks carry
/// durable `attachment` references instead of bytes. Any other record, or a
/// result without an image block, names none.
fn result_attachment_refs(record: &Value) -> Vec<Value> {
    if record.get("type").and_then(Value::as_str) != Some("tool_execution_end") {
        return Vec::new();
    }
    let Some(blocks) = record.pointer("/result/content").and_then(Value::as_array) else {
        return Vec::new();
    };
    blocks
        .iter()
        .filter(|block| block.get("type").and_then(Value::as_str) == Some("image"))
        .filter_map(|block| block.get("attachment").filter(|attachment| attachment.is_object()).cloned())
        .collect()
}

/// Reads a tool result's attachment references through the host's own
/// `session/attachment` method, as the Harness web client does, into the
/// `{ data, mimeType }` shape the transcript's image cards draw. A read that
/// fails leaves that image off rather than holding back the result.
fn result_images(host: &Host, session_id: &str, record: &Value) -> Vec<Value> {
    let mut images = Vec::new();
    for attachment in result_attachment_refs(record) {
        let declared = attachment
            .get("mediaType")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let answer = host.rpc(
            "session/attachment",
            json!({ "request": { "sessionId": session_id, "attachment": attachment } }),
        );
        let answer = match answer {
            Ok(answer) => answer,
            Err(error) => {
                eprintln!("nexo-dsh: could not read a tool result's image: {error}");
                continue;
            }
        };
        let data = answer.get("data").and_then(Value::as_str).unwrap_or_default();
        let mime = answer
            .pointer("/attachment/mediaType")
            .and_then(Value::as_str)
            .unwrap_or(&declared);
        if !data.is_empty() && !mime.is_empty() {
            images.push(json!({ "data": data, "mimeType": mime }));
        }
    }
    images
}

/// Puts the images read from a tool result beside its text, in the same
/// `details.images` place the other agents' tool results carry them, where the
/// process chain's image grid looks for them.
fn attach_result_images(record: &mut Value, images: Vec<Value>) {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_mode_is_the_preset_the_host_names() {
        // No translation table lives here any more: whatever the host's catalog
        // lists is what the row stores and what `/permission` is given.
        assert_eq!(preset_id(&"workspace-write".to_owned()), "workspace-write");
        assert_eq!(preset_id(&"danger-full-access".to_owned()), "danger-full-access");
        assert_eq!(preset_id(&"read-only".to_owned()), "read-only");
        // The experimental reviewer preset is a preset id too, and `custom`
        // is the host's derived state: both travel through the same path, and
        // `set_work_mode` refuses the second through `mode_is_switchable`.
        assert_eq!(preset_id(&"auto".to_owned()), "auto");
        assert_eq!(preset_id(&"custom".to_owned()), "custom");
    }

    #[test]
    fn custom_is_never_a_switch_target_and_other_modes_follow_the_catalog() {
        let option = |id: &str| WorkModeOption {
            id: id.to_owned(),
            name: id.to_owned(),
            description: None,
        };
        let stock = vec![option("workspace-write"), option("danger-full-access")];
        let with_auto = vec![option("auto"), option("workspace-write")];
        let with_custom = vec![option("custom"), option("workspace-write")];

        // Before a catalog arrives any non-derived mode can be written; `custom`
        // still cannot.
        assert!(mode_is_switchable("workspace-write", &[]));
        assert!(!mode_is_switchable("custom", &[]));

        // Once the catalog is known, only its ids are accepted, and `custom` is
        // refused even if a host were to list it.
        assert!(mode_is_switchable("danger-full-access", &stock));
        assert!(!mode_is_switchable("read-only", &stock));
        assert!(mode_is_switchable("auto", &with_auto));
        assert!(!mode_is_switchable("custom", &with_custom));
    }

    #[test]
    fn a_stream_is_named_by_its_host_and_not_only_its_generation() {
        // The store remembers `(epoch, epoch_seq)` across daemon runs. Two daemons
        // both start their first harness runtime on generation 1, so naming a stream
        // by the generation alone would let a new daemon's records be read as
        // repeats of an old daemon's and dropped.
        let (_, _, first) = record_sink("100-1700000000000", 1);
        let (_, _, second) = record_sink("100-1700000000000", 2);
        let (_, _, later) = record_sink("200-1800000000000", 1);
        assert_eq!(first, "dsh-100-1700000000000-1");
        assert_ne!(first, second, "two sessions of one host share a name");
        assert_ne!(
            first, later,
            "a new host's first generation reuses the old host's stream"
        );
    }

    #[test]
    fn a_tool_results_image_attachment_is_read_into_details_images() {
        let mut record = json!({
            "type": "tool_execution_end",
            "toolCallId": "call-1",
            "isError": false,
            "result": { "content": [
                { "type": "text", "text": "Read image: cat.png (1x1)" },
                { "type": "image", "attachment": {
                    "attachmentId": "cat", "mediaType": "image/png",
                    "bytes": 68, "width": 1, "height": 1, "name": "cat.png",
                } },
            ] },
        });
        assert_eq!(result_attachment_refs(&record), vec![json!({
            "attachmentId": "cat", "mediaType": "image/png",
            "bytes": 68, "width": 1, "height": 1, "name": "cat.png",
        })]);

        attach_result_images(&mut record, vec![json!({
            "data": "aGVsbG8=", "mimeType": "image/png",
        })]);
        assert_eq!(record["result"]["details"]["images"], json!([
            { "data": "aGVsbG8=", "mimeType": "image/png" },
        ]));
        // The result's text is still in place beside the images.
        assert_eq!(record["result"]["content"][0]["text"], json!("Read image: cat.png (1x1)"));
    }

    #[test]
    fn a_record_without_images_leaves_the_result_alone() {
        let mut record = json!({
            "type": "tool_execution_end",
            "toolCallId": "call-2",
            "isError": false,
            "result": { "content": [{ "type": "text", "text": "plain" }] },
        });
        assert!(result_attachment_refs(&record).is_empty());
        attach_result_images(&mut record, Vec::new());
        assert_eq!(record["result"], json!({ "content": [{ "type": "text", "text": "plain" }] }));

        let other = json!({ "type": "message_end", "message": {} });
        assert!(result_attachment_refs(&other).is_empty());
    }
}
