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
    /// The user's extra arguments for this agent, appended after omp's own.
    pub args: Vec<String>,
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
            args: launch_args(&config.work_mode)
                .into_iter()
                .chain(config.args.iter().cloned())
                .collect(),
            extra_env: Vec::new(),
            translate,
        };
        let (bridge, records) = Bridge::start(&bridge_config, generation)?;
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

/// The daemon's word for what omp just said.
///
/// A turn ends with `session_settled` in omp; everything else it emits is already
/// the vocabulary the fold reads. The record keeps its stamp and its other fields,
/// so an id or a status omp adds later still reaches whoever reads it.
fn translate(mut record: Value) -> Option<Value> {
    if record.get("type").and_then(Value::as_str) == Some("session_settled") {
        record["type"] = json!("agent_settled");
    }
    Some(record)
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
}
