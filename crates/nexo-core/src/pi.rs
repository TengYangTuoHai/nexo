//! One Pi RPC process, and the event stream read from it.
//!
//! The bridge owns the subprocess: it starts `pi --mode rpc` in a checkout,
//! writes one JSON record per line to its stdin, and reads one JSON record per
//! line back. Every record read is stamped with the process generation (`epoch`)
//! and a per-process `seq` before it reaches the queue, so the app's durable log
//! can order and dedupe events across a restart.
//!
//! Ownership: exactly one process per bridge, owned by this struct. Dropping the
//! bridge, or starting another checkout, stops the process it held. That is the
//! current GUI-coupled lifetime; T4 moves the process under the daemon, where it
//! outlives the window that started it.

use crate::events::{self, EventQueue};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

/// The largest RPC record the reader will parse; a runaway Pi cannot make the app
/// allocate past this.
const MAX_RECORD_BYTES: usize = 8 * 1024 * 1024;

/// A local Pi RPC session.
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

impl Default for PiSession {
    fn default() -> Self {
        Self::new()
    }
}

impl PiSession {
    /// Creates a session controller without starting Pi.
    pub fn new() -> Self {
        Self {
            child: None,
            stdin: None,
            events: events::new_queue(),
            next_request: 1,
            epoch: String::new(),
            directory: std::env::current_dir()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_default(),
        }
    }

    /// The workspace directory used by Pi.
    pub fn directory(&self) -> String {
        self.directory.clone()
    }

    /// The id of the current Pi process generation; empty before Pi is started.
    pub fn epoch(&self) -> String {
        self.epoch.clone()
    }

    /// Whether a Pi process is currently running.
    pub fn running(&self) -> bool {
        self.child.is_some()
    }

    /// Starts `pi --mode rpc` in the current workspace and probes its state.
    pub fn start(&mut self) -> Result<(), String> {
        let cwd = match std::env::current_dir() {
            Ok(path) => path,
            Err(error) => return Err(format!("Could not find the workspace directory: {error}")),
        };
        self.spawn_at(cwd)
    }

    /// Points Pi at another checkout, as T3 Code's per-thread workspace does: a
    /// thread in a worktree runs its own Pi process, because Pi's RPC has no way
    /// to move a running process to a new working directory. Already there, this
    /// is a no-op; otherwise the process restarts and the app resumes the
    /// thread's session file on the new stream, whose events carry a new epoch.
    pub fn open_for(&mut self, directory: &str) -> Result<(), String> {
        let requested = directory.trim();
        let cwd = if requested.is_empty() {
            match std::env::current_dir() {
                Ok(path) => path,
                Err(error) => return Err(format!("Could not find the workspace directory: {error}")),
            }
        } else {
            PathBuf::from(requested)
        };
        if !cwd.is_dir() {
            return Err(format!(
                "That thread's workspace is gone: {}",
                cwd.to_string_lossy()
            ));
        }
        if self.child.is_some() && self.directory == cwd.to_string_lossy() {
            return Ok(());
        }
        self.spawn_at(cwd)
    }

    /// Sends a prompt to Pi. Prompts are sent only while the UI is idle.
    pub fn send(&mut self, message: &str) -> Result<(), String> {
        if message.trim().is_empty() {
            return Err("Enter a message first.".to_owned());
        }
        self.write_rpc(json!({ "type": "prompt", "message": message }))
    }

    /// Starts a new native Pi session in the current workspace.
    pub fn new_session(&mut self) -> Result<(), String> {
        self.write_rpc(json!({ "type": "new_session" }))
    }

    /// Resumes a stored Pi session by its `.jsonl` path. The transcript is read
    /// with a following `get_messages` on the same event stream.
    pub fn switch_session(&mut self, path: &str) -> Result<(), String> {
        if path.trim().is_empty() {
            return Err("That thread has no Pi session file to resume.".to_owned());
        }
        self.write_rpc(json!({ "type": "switch_session", "sessionPath": path }))
    }

    /// Names the active Pi session, so Pi itself stores the thread title.
    pub fn set_session_name(&mut self, name: &str) -> Result<(), String> {
        self.write_rpc(json!({ "type": "set_session_name", "name": name }))
    }

    /// Asks Pi for the active session's messages; the answer comes back on the
    /// event stream as a `get_messages` response.
    pub fn get_messages(&mut self) -> Result<(), String> {
        self.write_rpc(json!({ "type": "get_messages" }))
    }

    /// Asks Pi for its current state again; the answer arrives as a `get_state`
    /// response, which is how the app learns a session's file and id.
    pub fn refresh_state(&mut self) -> Result<(), String> {
        self.write_rpc(json!({ "type": "get_state" }))
    }

    /// Asks Pi for every model it has configured. The answer comes back on the
    /// event stream as a `get_available_models` response, so opening the model
    /// picker never waits on Pi on the UI thread.
    pub fn available_models(&mut self) -> Result<(), String> {
        self.write_rpc(json!({ "type": "get_available_models" }))
    }

    /// Points the session at one of Pi's models. The thread's shell follows Pi's
    /// own `set_model` response rather than a guess made here.
    pub fn set_model(&mut self, provider: &str, model_id: &str) -> Result<(), String> {
        if provider.trim().is_empty() || model_id.trim().is_empty() {
            return Err("That model carries no provider and id to send.".to_owned());
        }
        self.write_rpc(json!({
            "type": "set_model",
            "provider": provider,
            "modelId": model_id,
        }))
    }

    /// Asks Pi which thinking levels the current model supports; the answer
    /// arrives as a `get_available_thinking_levels` response.
    pub fn available_thinking_levels(&mut self) -> Result<(), String> {
        self.write_rpc(json!({ "type": "get_available_thinking_levels" }))
    }

    /// Sets the session's thinking level. Pi answers with success alone, so the
    /// app re-reads `get_state` for the level the session settled on.
    pub fn set_thinking_level(&mut self, level: &str) -> Result<(), String> {
        if level.trim().is_empty() {
            return Err("That thinking level is empty.".to_owned());
        }
        self.write_rpc(json!({ "type": "set_thinking_level", "level": level }))
    }

    /// Stops the current Pi turn and leaves the RPC process available.
    pub fn abort(&mut self) -> Result<(), String> {
        self.write_rpc(json!({ "type": "abort" }))
    }

    /// Queues a message into the running turn: Pi delivers it after the current
    /// assistant turn finishes its tool calls. Mirrors T3 Code's steer, which
    /// sends `prompt` with `streamingBehavior: "steer"`.
    pub fn steer(&mut self, message: &str) -> Result<(), String> {
        if message.trim().is_empty() {
            return Err("Enter a message first.".to_owned());
        }
        self.write_rpc(json!({
            "type": "prompt",
            "message": message,
            "streamingBehavior": "steer",
        }))
    }

    /// Queues a message for after the agent finishes the whole run.
    pub fn follow_up(&mut self, message: &str) -> Result<(), String> {
        if message.trim().is_empty() {
            return Err("Enter a message first.".to_owned());
        }
        self.write_rpc(json!({ "type": "follow_up", "message": message }))
    }

    /// Puts a message back in Pi's steering queue without starting anything: Pi's
    /// own `steer` command queues even while idle, unlike `prompt` with
    /// `streamingBehavior: "steer"`, which starts a run. Re-sending an edited
    /// queue uses this, so a rewrite cannot invent a turn.
    ///
    /// Carried over from the current app, together with the queue rules in
    /// `src/composerQueue.ts`: Pi's queue is the source of truth, and a rewrite
    /// that fails partway leaves the old queue in place. T4 moves these rules into
    /// a command service with a receipt; they are not fixed here.
    pub fn queue_steer(&mut self, message: &str) -> Result<(), String> {
        if message.trim().is_empty() {
            return Err("Enter a message first.".to_owned());
        }
        self.write_rpc(json!({ "type": "steer", "message": message }))
    }

    /// Drops Pi's queued steering and follow-up messages, as T3 Code does before
    /// an abort so a Stop does not leave the next turn primed.
    pub fn clear_queue(&mut self) -> Result<(), String> {
        self.write_rpc(json!({ "type": "clear_queue" }))
    }

    /// Takes every pending Pi RPC event.
    pub fn poll(&mut self) -> Vec<Value> {
        events::drain(&self.events)
    }

    /// Stops the Pi subprocess and releases its pipes.
    pub fn shutdown(&mut self) {
        self.stop_process();
    }

    /// Restarts the Pi RPC process with `cwd` as its working directory.
    fn spawn_at(&mut self, cwd: PathBuf) -> Result<(), String> {
        let binary = std::env::var("PI_BINARY").unwrap_or_else(|_| "pi".to_owned());
        self.spawn_binary(&binary, cwd)
    }

    /// Restarts the Pi RPC process from `binary`, with `cwd` as its working
    /// directory. The binary is a parameter rather than an environment read here
    /// so the tests can drive a stand-in process without touching global state.
    fn spawn_binary(&mut self, binary: &str, cwd: PathBuf) -> Result<(), String> {
        self.stop_process();
        events::drain(&self.events);

        self.directory = cwd.to_string_lossy().into_owned();

        let mut child = match Command::new(binary)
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
                return Err(format!(
                    "Could not start Pi using `{binary}`: {error}. Install @earendil-works/pi-coding-agent or set PI_BINARY."
                ));
            }
        };

        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return Err("Pi did not provide an RPC output stream.".to_owned());
        };
        let Some(stderr) = child.stderr.take() else {
            let _ = child.kill();
            return Err("Pi did not provide an error output stream.".to_owned());
        };
        let child_pid = child.id();
        self.stdin = child.stdin.take();
        self.child = Some(child);

        let event_queue = events::EventQueue::clone(&self.events);
        let epoch = format!(
            "{}-{}",
            child_pid,
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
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
                        Ok(line) if line.len() <= MAX_RECORD_BYTES => {
                            match serde_json::from_str::<Value>(&line) {
                                Ok(mut event) if event.is_object() => {
                                    seq += 1;
                                    if let Some(object) = event.as_object_mut() {
                                        object.insert("seq".to_owned(), json!(seq));
                                        object.insert("epoch".to_owned(), json!(epoch));
                                    }
                                    events::push(&event_queue, event);
                                }
                                _ => events::push(
                                    &event_queue,
                                    json!({
                                        "type": "bridge_error",
                                        "error": "Pi returned an invalid RPC record."
                                    }),
                                ),
                            }
                        }
                        Ok(_) => events::push(
                            &event_queue,
                            json!({
                                "type": "bridge_error",
                                "error": "Pi returned an RPC record larger than 8 MiB."
                            }),
                        ),
                        Err(error) => {
                            events::push(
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
                // Carried over: the exit of the process is reported as one more
                // synthetic record rather than as a change in a runtime's state.
                // T4 replaces it with the runtime manager's exit transition.
                events::push(
                    &event_queue,
                    json!({ "type": "process_exit", "epoch": epoch, "seq": seq + 1 }),
                );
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
            Ok(()) => Ok(()),
            Err(error) => {
                self.stop_process();
                Err(error)
            }
        }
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
        writeln!(input, "{line}")
            .map_err(|error| format!("Could not send a command to Pi: {error}"))?;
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

impl Drop for PiSession {
    fn drop(&mut self) {
        self.stop_process();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A stand-in Pi: a script that ignores the RPC arguments and does what the
    /// test needs on its pipes. `/bin/cat` alone would treat `--mode rpc` as file
    /// names, which is not the contract the bridge relies on.
    fn fake_pi(name: &str, body: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!("nexo-fake-pi-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join(name);
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        path
    }

    /// Polls until `seen` answers, keeping every batch read along the way: a
    /// batch is taken once, so a test must not lose the records it did not match.
    fn poll_until(session: &mut PiSession, mut seen: impl FnMut(&[Value]) -> bool) -> Vec<Value> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut read: Vec<Value> = Vec::new();
        loop {
            let batch = session.poll();
            if !batch.is_empty() {
                read.extend(batch);
            }
            if seen(&read) {
                return read;
            }
            if std::time::Instant::now() > deadline {
                panic!("no matching Pi event within 5s; got {read:?}");
            }
            thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    #[test]
    fn a_command_without_a_running_process_is_reported_rather_than_queued() {
        let mut session = PiSession::new();
        assert!(!session.running());
        assert_eq!(
            session.send("hello").err(),
            Some("Pi is not running yet.".to_owned())
        );
        assert_eq!(session.epoch(), "");
    }

    #[test]
    fn an_empty_prompt_never_reaches_pi() {
        let mut session = PiSession::new();
        assert_eq!(
            session.send("   ").err(),
            Some("Enter a message first.".to_owned())
        );
        assert_eq!(
            session.switch_session(" ").err(),
            Some("That thread has no Pi session file to resume.".to_owned())
        );
        assert_eq!(
            session.set_model("", "gpt").err(),
            Some("That model carries no provider and id to send.".to_owned())
        );
        assert_eq!(
            session.set_thinking_level("").err(),
            Some("That thinking level is empty.".to_owned())
        );
    }

    #[test]
    fn a_missing_checkout_is_reported_before_anything_starts() {
        let mut session = PiSession::new();
        let missing = std::env::temp_dir().join(format!("nexo-missing-{}", std::process::id()));
        let error = session.open_for(missing.to_str().unwrap()).err().unwrap();
        assert!(error.starts_with("That thread's workspace is gone: "));
        assert!(!session.running());
    }

    #[test]
    fn a_missing_pi_binary_names_the_binary_it_tried() {
        let missing = "/nonexistent/pi-binary-for-nexo-tests";
        let mut session = PiSession::new();
        let error = session
            .spawn_binary(missing, std::env::temp_dir())
            .err()
            .unwrap();

        assert!(error.contains(missing), "{error}");
        assert!(error.contains("PI_BINARY"), "{error}");
        assert!(!session.running());
    }

    #[test]
    fn a_record_is_written_once_and_comes_back_stamped_with_epoch_and_seq() {
        let pi = fake_pi("echoing-pi", "cat");
        let mut session = PiSession::new();
        assert_eq!(session.spawn_binary(&pi.to_string_lossy(), std::env::temp_dir()), Ok(()));
        assert!(session.running());

        let epoch = session.epoch();
        assert!(!epoch.is_empty());
        assert_eq!(session.send("echo me").err(), None, "the prompt should reach the process");

        let read = poll_until(&mut session, |events| {
            events.iter().any(|event| event["message"] == json!("echo me"))
        });

        let echoed = read
            .iter()
            .find(|event| event["message"] == json!("echo me"))
            .unwrap();
        assert_eq!(echoed["type"], json!("prompt"));
        assert_eq!(echoed["id"], json!("nexo-2"), "get_state took nexo-1");
        assert_eq!(echoed["epoch"], json!(epoch));
        assert_eq!(echoed["seq"], json!(2));

        let state = read
            .iter()
            .find(|event| event["id"] == json!("nexo-1"))
            .expect("the get_state probe should come back too");
        assert_eq!(state["seq"], json!(1));
    }

    #[test]
    fn a_record_that_is_not_json_becomes_one_error_event() {
        let pi = fake_pi("noisy-pi", "echo 'not json'\ncat");
        let mut session = PiSession::new();
        assert_eq!(session.spawn_binary(&pi.to_string_lossy(), std::env::temp_dir()), Ok(()));

        let read = poll_until(&mut session, |events| {
            events.iter().any(|event| event["type"] == json!("bridge_error"))
        });
        let errors = read
            .iter()
            .filter(|event| event["type"] == json!("bridge_error"))
            .count();
        assert_eq!(errors, 1, "one bad record is one error event: {read:?}");
        assert_eq!(
            read.iter()
                .find(|event| event["type"] == json!("bridge_error"))
                .unwrap()["error"],
            json!("Pi returned an invalid RPC record.")
        );
    }

    #[test]
    fn a_process_that_goes_away_reports_its_exit_once() {
        let pi = fake_pi("echoing-pi", "cat");
        let mut session = PiSession::new();
        assert_eq!(session.spawn_binary(&pi.to_string_lossy(), std::env::temp_dir()), Ok(()));

        session.shutdown();
        let read = poll_until(&mut session, |events| {
            events.iter().any(|event| event["type"] == json!("process_exit"))
        });
        let exits = read
            .iter()
            .filter(|event| event["type"] == json!("process_exit"))
            .count();
        assert_eq!(exits, 1);
        assert!(!session.running());
    }

    #[test]
    fn a_process_that_exits_on_its_own_reports_it_once() {
        let pi = fake_pi("quick-pi", "exit 0");
        let mut session = PiSession::new();
        assert_eq!(session.spawn_binary(&pi.to_string_lossy(), std::env::temp_dir()), Ok(()));

        let read = poll_until(&mut session, |events| {
            events.iter().any(|event| event["type"] == json!("process_exit"))
        });
        let exit = read
            .iter()
            .find(|event| event["type"] == json!("process_exit"))
            .unwrap();
        assert_eq!(exit["epoch"], json!(session.epoch()));
        assert_eq!(exit["seq"], json!(1), "nothing else was read from it");
    }
}
