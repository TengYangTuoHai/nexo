//! Events: what a subscription replays, and what it streams.
//!
//! An event carries one **whole entity**, not a diff. That is a deliberate choice
//! over the finer-grained deltas the current app folds from Pi: a client that
//! reconnects, missed three updates and resyncs must end up with the same row a
//! client that saw all three would have, and "replace this row with this one" is
//! the only rule that stays true when updates are coalesced, dropped or replayed
//! out of a page instead of a stream.
//!
//! Coalescing keeps the **survivor's** sequence number. If a later update took the
//! earlier one's `seq`, a client resuming from that `seq` would skip the update it
//! has not seen yet.

use crate::entities::{
    Call, EpochId, Job, Message, Queue, Run, Runtime, ThreadId, ThreadShell, TodoList, Usage,
    WorktreeSetup,
};
use crate::seq::Seq;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// One entry in a thread's event stream.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadEvent {
    /// The daemon's own monotonic position. This is what a cursor is made of.
    pub seq: Seq,
    /// The Pi process generation the event came from, `null` for an event the
    /// daemon produced itself (a rename, a queue rewrite).
    pub epoch: Option<EpochId>,
    /// Pi's own counter inside that process. Kept so a transcript row can be
    /// traced back to the raw record that made it; no client orders on it.
    pub epoch_seq: Option<Seq>,
    pub thread_id: ThreadId,
    /// When the daemon recorded it, in Unix ms.
    #[ts(type = "number")]
    pub at_ms: i64,
    /// The command that caused it, when a user action did. A client matching a
    /// receipt to its own action uses this.
    pub command_id: Option<String>,
    /// What changed. Nested rather than flattened, so the envelope's fields and
    /// the event's own fields can never collide on a key.
    pub body: EventBody,
}

/// What changed. Every payload is a complete entity.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum EventBody {
    /// A sidebar row, added or changed. Boxed because a row is far larger than
    /// any other payload — a thread row is ~512 bytes, and an event is moved
    /// through the queue, the coalescer and every subscriber. One allocation on a
    /// row update (rare, and coalesced) buys a fifth of the per-event copying.
    ThreadUpsert { thread: Box<ThreadShell> },
    /// A run's status moved.
    RunUpsert { run: Run },
    /// The Pi process serving a thread appeared, changed state, or went away.
    /// Boxed for the same reason a thread row is: the question Pi is blocked on
    /// made this the largest payload an event carries, and an event is moved
    /// through the queue, the coalescer and every subscriber.
    RuntimeUpsert { runtime: Box<Runtime> },
    /// A transcript row, added or changed — including a streaming assistant row,
    /// which is re-sent whole each time it grows.
    MessageUpsert { message: Message },
    /// A tool call, added or changed: its arguments, its result, or both.
    CallUpsert { call: Call },
    /// The thread's whole queue. Pi reports its queue in full, so a partial
    /// add/remove event would only invent a second source of truth.
    QueueReplace { queue: Queue },
    /// What the thread's agent has spent and how full its context is. Whole row,
    /// like every other entity: the agent reports the buckets cumulatively.
    UsageReplace { usage: Usage },
    /// The thread's whole todo list. Harness's `todo/write` records the complete
    /// list on every write, so a replace is its only shape.
    TodoReplace { todos: TodoList },
    /// A background job appeared or changed.
    JobUpsert { job: Job },
    /// The host no longer lists it — settled and forgotten, or gone with the
    /// process that owned it.
    JobRemove { job_id: String },
    /// A row that is no longer part of the transcript, e.g. after Pi's history was
    /// re-read and did not contain it.
    MessageRemove { message_id: String },
    /// The daemon came back and found a run it can no longer account for. The run
    /// is not "failed": what happened to it is unknown, and the GUI says so.
    Interrupted {
        runtime_id: String,
        run_id: Option<String>,
        reason: String,
    },
    /// The bridge itself had a problem reading Pi. Not a thread's failure — a
    /// degraded transcript, which the GUI shows as such.
    BridgeError { message: String },
    /// A managed worktree's setup moved a stage. The payload is the whole setup,
    /// not the stage that changed: a client that subscribed halfway through a
    /// checkout still has to be able to show every stage.
    WorktreeSetup { setup: WorktreeSetup },
}

impl EventBody {
    /// Whether this event replaces an entity wholesale, and so may be coalesced
    /// with a later one for the same entity.
    pub fn is_entity_update(&self) -> bool {
        matches!(
            self,
            EventBody::ThreadUpsert { .. }
                | EventBody::RunUpsert { .. }
                | EventBody::RuntimeUpsert { .. }
                | EventBody::MessageUpsert { .. }
                | EventBody::CallUpsert { .. }
                | EventBody::QueueReplace { .. }
                | EventBody::UsageReplace { .. }
                | EventBody::TodoReplace { .. }
                | EventBody::JobUpsert { .. }
                | EventBody::WorktreeSetup { .. }
        )
    }

    /// Points this body's entities at the sequence they were written under. The
    /// projector leaves them at zero; the store stamps them as it appends the
    /// event, so an entity always names the position it was read at. A `Run` has
    /// no field of its own: it travels inside a shell or under an event envelope,
    /// both of which carry the position.
    pub fn set_through_seq(&mut self, seq: Seq) {
        match self {
            EventBody::ThreadUpsert { thread } => thread.through_seq = seq,
            EventBody::RuntimeUpsert { runtime } => runtime.through_seq = seq,
            EventBody::MessageUpsert { message } => message.through_seq = seq,
            EventBody::CallUpsert { call } => call.through_seq = seq,
            EventBody::QueueReplace { queue } => queue.through_seq = seq,
            EventBody::UsageReplace { usage } => usage.through_seq = seq,
            EventBody::TodoReplace { todos } => todos.through_seq = seq,
            EventBody::JobUpsert { job } => job.through_seq = seq,
            EventBody::WorktreeSetup { setup } => setup.through_seq = seq,
            EventBody::RunUpsert { .. }
            | EventBody::JobRemove { .. }
            | EventBody::MessageRemove { .. }
            | EventBody::Interrupted { .. }
            | EventBody::BridgeError { .. } => {}
        }
    }

    /// What the event addresses, so a coalescer can tell two updates about the
    /// same row from two updates about different rows.
    pub fn entity_key(&self) -> Option<EntityKey> {
        match self {
            EventBody::ThreadUpsert { thread } => Some(EntityKey::Thread(thread.id.clone())),
            EventBody::RunUpsert { run } => Some(EntityKey::Run(run.id.clone())),
            EventBody::RuntimeUpsert { runtime } => Some(EntityKey::Runtime(runtime.id.clone())),
            EventBody::MessageUpsert { message } => Some(EntityKey::Message(message.id.clone())),
            EventBody::CallUpsert { call } => Some(EntityKey::Call(call.id.clone())),
            EventBody::QueueReplace { queue } => Some(EntityKey::Queue(queue.thread_id.clone())),
            EventBody::UsageReplace { usage } => Some(EntityKey::Usage(usage.thread_id.clone())),
            EventBody::TodoReplace { todos } => Some(EntityKey::Todos(todos.thread_id.clone())),
            EventBody::JobUpsert { job } => Some(EntityKey::Job(job.id.clone())),
            // One setup per thread, so the thread names the row.
            EventBody::WorktreeSetup { setup } => Some(EntityKey::Setup(setup.thread_id.clone())),
            _ => None,
        }
    }
}

/// The identity an entity update addresses.
///
/// Hashable because a subscriber's coalescing window is a map from this to "the
/// newest state I have not written yet".
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum EntityKey {
    Thread(String),
    Run(String),
    Runtime(String),
    Message(String),
    Call(String),
    Queue(String),
    Usage(String),
    Todos(String),
    Job(String),
    Setup(String),
}

impl EntityKey {
    /// The id part, which together with the kind names one entity.
    pub fn id(&self) -> &str {
        match self {
            EntityKey::Thread(id)
            | EntityKey::Run(id)
            | EntityKey::Runtime(id)
            | EntityKey::Message(id)
            | EntityKey::Call(id)
            | EntityKey::Queue(id)
            | EntityKey::Usage(id)
            | EntityKey::Todos(id)
                | EntityKey::Job(id)
                | EntityKey::Setup(id) => id,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::seq::Seq;
    use serde_json::json;

    fn message(id: &str, text: &str, seq: u64) -> Message {
        Message {
            id: id.to_owned(),
            thread_id: "t-1".to_owned(),
            run_id: None,
            role: crate::entities::MessageRole::Assistant,
            content: crate::entities::MessageContent::Text(text.to_owned()),
            thinking: vec![],
            at_ms: Some(1_700_000_000_000),
            intent: None,
            stop_reason: None,
            output_tokens: None,
            duration_ms: None,
            streaming: false,
            through_seq: Seq::new(seq).unwrap(),
        }
    }

    #[test]
    fn stamping_points_every_entity_in_the_body_at_one_position() {
        let mut bodies = vec![
            EventBody::MessageUpsert {
                message: message("m-1", "half a sentence", 0),
            },
            EventBody::QueueReplace {
                queue: Queue {
                    thread_id: "t-1".to_owned(),
                    steering: vec![],
                    follow_up: vec![],
                    through_seq: Seq::new(0).unwrap(),
                },
            },
            EventBody::BridgeError {
                message: "Pi sent a record that did not parse.".to_owned(),
            },
        ];
        for body in &mut bodies {
            body.set_through_seq(Seq::new(41).unwrap());
        }
        match &bodies[0] {
            EventBody::MessageUpsert { message } => assert_eq!(message.through_seq.get(), 41),
            _ => panic!("wrong body"),
        }
        match &bodies[1] {
            EventBody::QueueReplace { queue } => assert_eq!(queue.through_seq.get(), 41),
            _ => panic!("wrong body"),
        }
        // A body with no entity of its own has nothing to point.
        assert!(bodies[2].entity_key().is_none());
    }

    #[test]
    fn an_event_tags_itself_by_kind_and_keeps_its_position() {
        let event = ThreadEvent {
            seq: Seq::new(7).unwrap(),
            epoch: Some("42-1700".to_owned()),
            epoch_seq: Some(Seq::new(3).unwrap()),
            thread_id: "t-1".to_owned(),
            at_ms: 1_700_000_000_000,
            command_id: None,
            body: EventBody::MessageUpsert {
                message: message("m-1", "half a sentence", 7),
            },
        };
        let text = serde_json::to_string(&event).unwrap();
        let parsed: ThreadEvent = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed, event);
        assert!(text.contains(r#""kind":"messageUpsert""#), "{text}");
        assert!(text.contains(r#""seq":7"#), "{text}");
        assert!(
            text.contains(r#""body":{"kind":"messageUpsert""#),
            "the event body stays nested: {text}"
        );
    }

    #[test]
    fn two_updates_about_the_same_row_are_the_same_entity() {
        let first = EventBody::MessageUpsert {
            message: message("m-1", "half", 7),
        };
        let second = EventBody::MessageUpsert {
            message: message("m-1", "half a sentence", 9),
        };
        assert_eq!(first.entity_key(), second.entity_key());
        assert!(first.is_entity_update() && second.is_entity_update());

        let other = EventBody::MessageUpsert {
            message: message("m-2", "another row", 8),
        };
        assert_ne!(first.entity_key(), other.entity_key());
    }

    #[test]
    fn a_bridge_error_or_an_interruption_is_not_coalescable() {
        let bridge = EventBody::BridgeError {
            message: "Pi returned an invalid RPC record.".to_owned(),
        };
        assert!(!bridge.is_entity_update());
        assert_eq!(bridge.entity_key(), None);

        let interrupted = EventBody::Interrupted {
            runtime_id: "r-1".to_owned(),
            run_id: Some("run-1".to_owned()),
            reason: "the daemon restarted mid-turn".to_owned(),
        };
        assert!(!interrupted.is_entity_update());
    }

    #[test]
    fn an_unknown_event_kind_is_refused_as_a_version_problem() {
        let text = json!({
            "seq": 1, "epoch": null, "epochSeq": null, "threadId": "t-1",
            "atMs": 0, "commandId": null,
            "body": { "kind": "somethingNew", "whatever": 1 },
        });
        assert!(serde_json::from_value::<ThreadEvent>(text).is_err());
    }
}
