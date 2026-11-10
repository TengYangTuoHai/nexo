use nsh_core::prelude::*;
#[cfg(not(target_arch = "wasm32"))]
use serde_json::{json, Value};
#[cfg(not(target_arch = "wasm32"))]
use std::collections::VecDeque;
#[cfg(not(target_arch = "wasm32"))]
use std::io::{BufRead, BufReader, Write};
#[cfg(not(target_arch = "wasm32"))]
use std::process::{Child, ChildStdin, Command, Stdio};
#[cfg(not(target_arch = "wasm32"))]
use std::sync::{Arc, Mutex};
#[cfg(not(target_arch = "wasm32"))]
use std::thread;

#[cfg(not(target_arch = "wasm32"))]
const MAX_QUEUED_EVENTS: usize = 2_000;

#[cfg(not(target_arch = "wasm32"))]
type EventQueue = Arc<Mutex<VecDeque<Value>>>;

#[native_module("nexo/native")]
fn native(registry: &mut Registry) {
    registry.class::<PiSession>();
}

/// A local Pi RPC session, driven by the app's TSX interface.
#[cfg(not(target_arch = "wasm32"))]
#[class]
pub struct PiSession {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    events: EventQueue,
    next_request: u64,
    directory: String,
    /// Identifies one Pi process: the reader thread stamps it, with a per-process
    /// `seq`, onto every event so the app's durable log can order and dedupe them.
    epoch: String,
}

#[cfg(not(target_arch = "wasm32"))]
#[class]
impl PiSession {
    /// Creates a session controller without starting Pi.
    pub fn new() -> Self {
        Self {
            child: None,
            stdin: None,
            events: Arc::new(Mutex::new(VecDeque::new())),
            next_request: 1,
            epoch: String::new(),
            directory: std::env::current_dir()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_default(),
        }
    }

    /// The workspace directory used by Pi.
    #[getter]
    pub fn directory(&self) -> String {
        self.directory.clone()
    }

    /// The id of the current Pi process generation; empty before Pi is started.
    #[getter]
    pub fn epoch(&self) -> String {
        self.epoch.clone()
    }

    /// Starts `pi --mode rpc` in the current workspace and probes its state.
    /// Returns an empty string on success, or a user-readable error.
    pub fn start(&mut self) -> String {
        self.stop_process();
        if let Ok(mut events) = self.events.lock() {
            events.clear();
        }

        let cwd = match std::env::current_dir() {
            Ok(path) => path,
            Err(error) => return format!("Could not find the workspace directory: {error}"),
        };
        self.directory = cwd.to_string_lossy().into_owned();

        let binary = std::env::var("PI_BINARY").unwrap_or_else(|_| "pi".to_owned());
        let mut child = match Command::new(&binary)
            .arg("--mode")
            .arg("rpc")
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
        {
            Ok(child) => child,
            Err(error) => {
                return format!(
                    "Could not start Pi using `{binary}`: {error}. Install @earendil-works/pi-coding-agent or set PI_BINARY."
                )
            }
        };

        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return "Pi did not provide an RPC output stream.".to_owned();
        };
        let Some(stderr) = child.stderr.take() else {
            let _ = child.kill();
            return "Pi did not provide an error output stream.".to_owned();
        };
        let child_pid = child.id();
        self.stdin = child.stdin.take();
        self.child = Some(child);

        let event_queue = Arc::clone(&self.events);
        let epoch = format!(
            "{}-{}",
            child_pid,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|since| since.as_millis())
                .unwrap_or(0)
        );
        self.epoch = epoch.clone();
        let _ = thread::Builder::new()
            .name("nexo-pi-rpc-reader".to_owned())
            .spawn(move || {
                let mut seq: u64 = 0;
                for line in BufReader::new(stdout).lines() {
                    match line {
                        Ok(line) if line.len() <= 8 * 1024 * 1024 => {
                            match serde_json::from_str::<Value>(&line) {
                                Ok(mut event) if event.is_object() => {
                                    seq += 1;
                                    if let Some(object) = event.as_object_mut() {
                                        object.insert("seq".to_owned(), json!(seq));
                                        object.insert("epoch".to_owned(), json!(epoch));
                                    }
                                    push_event(&event_queue, event);
                                }
                                _ => push_event(
                                    &event_queue,
                                    json!({
                                        "type": "bridge_error",
                                        "error": "Pi returned an invalid RPC record."
                                    }),
                                ),
                            }
                        }
                        Ok(_) => push_event(
                            &event_queue,
                            json!({
                                "type": "bridge_error",
                                "error": "Pi returned an RPC record larger than 8 MiB."
                            }),
                        ),
                        Err(error) => {
                            push_event(
                                &event_queue,
                                json!({
                                    "type": "bridge_error",
                                    "error": format!("Could not read Pi's RPC stream: {error}")
                                }),
                            );
                            break;
                        }
                    }
                }
                push_event(&event_queue, json!({ "type": "process_exit" }));
            });

        // Drain stderr so a verbose Pi process cannot block on a full pipe.
        let _ = thread::Builder::new()
            .name("nexo-pi-stderr".to_owned())
            .spawn(move || {
                for line in BufReader::new(stderr).lines() {
                    if line.is_err() {
                        break;
                    }
                }
            });

        match self.write_rpc(json!({ "type": "get_state" })) {
            Ok(()) => String::new(),
            Err(error) => {
                self.stop_process();
                error
            }
        }
    }

    /// Sends a prompt to Pi. Prompts are sent only while the UI is idle.
    pub fn send(&mut self, message: String) -> String {
        if message.trim().is_empty() {
            return "Enter a message first.".to_owned();
        }
        self.write_rpc(json!({ "type": "prompt", "message": message }))
            .err()
            .unwrap_or_default()
    }

    /// Starts a new native Pi session in the current workspace.
    pub fn new_session(&mut self) -> String {
        self.write_rpc(json!({ "type": "new_session" }))
            .err()
            .unwrap_or_default()
    }

    /// Resumes a stored Pi session by its `.jsonl` path. The transcript is read
    /// with a following `get_messages` on the same event stream.
    pub fn switch_session(&mut self, path: String) -> String {
        if path.trim().is_empty() {
            return "That thread has no Pi session file to resume.".to_owned();
        }
        self.write_rpc(json!({ "type": "switch_session", "sessionPath": path }))
            .err()
            .unwrap_or_default()
    }

    /// Names the active Pi session, so Pi itself stores the thread title.
    pub fn set_session_name(&mut self, name: String) -> String {
        self.write_rpc(json!({ "type": "set_session_name", "name": name }))
            .err()
            .unwrap_or_default()
    }

    /// Asks Pi for the active session's messages; the answer comes back on the
    /// event stream as a `get_messages` response.
    pub fn get_messages(&mut self) -> String {
        self.write_rpc(json!({ "type": "get_messages" }))
            .err()
            .unwrap_or_default()
    }

    /// Asks Pi for its current state again; the answer arrives as a `get_state`
    /// response, which is how the app learns a session's file and id.
    pub fn refresh_state(&mut self) -> String {
        self.write_rpc(json!({ "type": "get_state" }))
            .err()
            .unwrap_or_default()
    }

    /// Stops the current Pi turn and leaves the RPC process available.
    pub fn abort(&mut self) -> String {
        self.write_rpc(json!({ "type": "abort" }))
            .err()
            .unwrap_or_default()
    }

    /// Queues a message into the running turn: Pi delivers it after the current
    /// assistant turn finishes its tool calls. Mirrors T3 Code's steer, which
    /// sends `prompt` with `streamingBehavior: "steer"`.
    pub fn steer(&mut self, message: String) -> String {
        if message.trim().is_empty() {
            return "Enter a message first.".to_owned();
        }
        self.write_rpc(json!({
            "type": "prompt",
            "message": message,
            "streamingBehavior": "steer",
        }))
        .err()
        .unwrap_or_default()
    }

    /// Queues a message for after the agent finishes the whole run.
    pub fn follow_up(&mut self, message: String) -> String {
        if message.trim().is_empty() {
            return "Enter a message first.".to_owned();
        }
        self.write_rpc(json!({ "type": "follow_up", "message": message }))
            .err()
            .unwrap_or_default()
    }

    /// Puts a message back in Pi's steering queue without starting anything: Pi's
    /// own `steer` command queues even while idle, unlike `prompt` with
    /// `streamingBehavior: "steer"`, which starts a run. Re-sending an edited
    /// queue uses this, so a rewrite cannot invent a turn.
    pub fn queue_steer(&mut self, message: String) -> String {
        if message.trim().is_empty() {
            return "Enter a message first.".to_owned();
        }
        self.write_rpc(json!({ "type": "steer", "message": message }))
            .err()
            .unwrap_or_default()
    }

    /// Drops Pi's queued steering and follow-up messages, as T3 Code does before
    /// an abort so a Stop does not leave the next turn primed.
    pub fn clear_queue(&mut self) -> String {
        self.write_rpc(json!({ "type": "clear_queue" }))
            .err()
            .unwrap_or_default()
    }

    /// Returns pending Pi RPC events as a JSON array.
    pub fn poll(&mut self) -> String {
        let mut batch = Vec::new();
        if let Ok(mut events) = self.events.lock() {
            while let Some(event) = events.pop_front() {
                batch.push(event);
            }
        }
        serde_json::to_string(&batch).unwrap_or_else(|_| "[]".to_owned())
    }

    /// Stops the Pi subprocess and releases its pipes.
    pub fn shutdown(&mut self) {
        self.stop_process();
    }

    fn write_rpc(&mut self, mut record: Value) -> Result<(), String> {
        let Some(object) = record.as_object_mut() else {
            return Err("The Pi RPC command was not an object.".to_owned());
        };
        object.insert(
            "id".to_owned(),
            Value::String(format!("nexo-{}", self.next_request)),
        );
        self.next_request = self.next_request.wrapping_add(1);

        let input = self
            .stdin
            .as_mut()
            .ok_or_else(|| "Pi is not running yet.".to_owned())?;
        let line = serde_json::to_string(&record)
            .map_err(|error| format!("Could not encode the Pi RPC command: {error}"))?;
        writeln!(input, "{line}").map_err(|error| format!("Could not send a command to Pi: {error}"))?;
        input
            .flush()
            .map_err(|error| format!("Could not flush a command to Pi: {error}"))
    }

    fn stop_process(&mut self) {
        self.stdin.take();
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Drop for PiSession {
    fn drop(&mut self) {
        self.stop_process();
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn push_event(queue: &EventQueue, event: Value) {
    if let Ok(mut events) = queue.lock() {
        while events.len() >= MAX_QUEUED_EVENTS {
            events.pop_front();
        }
        events.push_back(event);
    }
}

/// Browser preview placeholder. A browser cannot spawn the local Pi CLI.
#[cfg(target_arch = "wasm32")]
#[class]
pub struct PiSession {
    directory: String,
}

#[cfg(target_arch = "wasm32")]
#[class]
impl PiSession {
    pub fn new() -> Self {
        Self {
            directory: "nexo-nsh".to_owned(),
        }
    }

    #[getter]
    pub fn directory(&self) -> String {
        self.directory.clone()
    }

    #[getter]
    pub fn epoch(&self) -> String {
        String::new()
    }

    pub fn start(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn send(&mut self, _message: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn new_session(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn switch_session(&mut self, _path: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn set_session_name(&mut self, _name: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn get_messages(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn refresh_state(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn abort(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn steer(&mut self, _message: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn follow_up(&mut self, _message: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn queue_steer(&mut self, _message: String) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn clear_queue(&mut self) -> String {
        "Pi's local CLI is only available in the desktop host.".to_owned()
    }

    pub fn poll(&mut self) -> String {
        "[]".to_owned()
    }

    pub fn shutdown(&mut self) {}
}
