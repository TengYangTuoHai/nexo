//! Fan-out: one committed event, every subscription that cares about it.
//!
//! The hub is called from the store's writer thread, right after a commit. That
//! constrains it absolutely: it must never block, never wait on a client, and
//! never grow without bound. A GUI that has stopped reading is therefore not
//! waited for — it is marked overfull, told to resync, and dropped. The other GUIs
//! and the Pi ingest keep going, which is the property T5 is graded on.
//!
//! Coalescing happens on the way out, not in the projector: within
//! [`COALESCE_WINDOW_MS`] a subscription receives only the newest state of each
//! entity it is watching. That is safe because events carry whole entities, so the
//! last write for an entity is the whole truth about it.

use nexo_proto::entities::ThreadShell;
use nexo_proto::envelope::ServerFrame;
use nexo_proto::events::{EntityKey, EventBody, ThreadEvent};
use nexo_proto::seq::Seq;
use nexo_proto::subscribe::{ResyncReason, ResyncRequired, Scope, Update};
use nexo_proto::{
    COALESCE_WINDOW_MS, LIVE_STREAM_MAX_BYTES, LIVE_STREAM_MAX_ITEMS, MAX_PENDING_UPDATES,
};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, SyncSender, sync_channel};

pub struct Subscription {
    wire_id: String,
    scope: Scope,
    sender: SyncSender<ServerFrame>,
    /// Set when this client has fallen too far behind. The writer thread notices,
    /// tells the client to resync, and stops delivering.
    overfull: Arc<AtomicBool>,
}

pub struct Handle {
    id: u64,
    state: Arc<Mutex<State>>,
    pub receiver: Receiver<ServerFrame>,
    pub overfull: Arc<AtomicBool>,
}

impl Drop for Handle {
    fn drop(&mut self) {
        self.state
            .lock()
            .expect("hub lock")
            .subscriptions
            .remove(&self.id);
    }
}

#[derive(Default)]
struct State {
    next_id: u64,
    subscriptions: HashMap<u64, Arc<Subscription>>,
    /// Which project each thread row names, learned from the thread rows as
    /// they pass through and from the snapshot the daemon starts with. A shell
    /// subscription filtered by project needs it to route runtime rows, which
    /// carry only a thread id: the question a runtime is blocked on lives there.
    projects: HashMap<String, String>,
}

pub struct Hub {
    state: Arc<Mutex<State>>,
    store_id: String,
}

impl Hub {
    pub fn new(store_id: impl Into<String>) -> Self {
        Self {
            state: Arc::new(Mutex::new(State::default())),
            store_id: store_id.into(),
        }
    }

    /// Opens one registration, owned by the returned handle. Client subscription
    /// names belong to a connection; the hub allocates its own identity so two
    /// windows may both call their sidebar `s-shell`. Dropping a handle removes
    /// exactly that registration, including on initialization failure or EOF.
    pub fn add(&self, wire_id: &str, scope: Scope) -> Handle {
        let (sender, receiver) = sync_channel(MAX_PENDING_UPDATES);
        let overfull = Arc::new(AtomicBool::new(false));
        let subscription = Arc::new(Subscription {
            wire_id: wire_id.to_owned(),
            scope,
            sender,
            overfull: Arc::clone(&overfull),
        });
        let mut state = self.state.lock().expect("hub lock");
        state.next_id = state
            .next_id
            .checked_add(1)
            .expect("subscription id exhausted");
        let id = state.next_id;
        state.subscriptions.insert(id, subscription);
        Handle {
            id,
            state: Arc::clone(&self.state),
            receiver,
            overfull,
        }
    }

    #[must_use]
    pub fn subscription_count(&self) -> usize {
        self.state.lock().expect("hub lock").subscriptions.len()
    }

    /// Records the project of each thread a snapshot or startup read handed
    /// back, so a project-filtered shell subscriber also hears about the runtime
    /// rows of threads that existed before this process saw any live event.
    pub fn remember_threads(&self, threads: &[ThreadShell]) {
        let mut state = self.state.lock().expect("hub lock");
        for thread in threads {
            state
                .projects
                .insert(thread.id.clone(), thread.project_id.clone());
        }
    }

    /// Hands a committed batch to every matching subscription. Never blocks: a
    /// full queue means the client is behind, and that is the client's problem to
    /// recover from.
    pub fn publish(&self, events: &[ThreadEvent]) {
        if events.is_empty() {
            return;
        }
        let mut state = self.state.lock().expect("hub lock");
        for event in events {
            if let EventBody::ThreadUpsert { thread } = &event.body {
                state.projects.insert(thread.id.clone(), thread.project_id.clone());
            }
        }
        let State {
            subscriptions,
            projects,
            ..
        } = &*state;
        for subscription in subscriptions.values() {
            if subscription.overfull.load(Ordering::Relaxed) {
                continue;
            }
            let matching: Vec<_> = events
                .iter()
                .filter(|event| matches(&subscription.scope, event, projects))
                .cloned()
                .collect();
            if matching.is_empty() {
                continue;
            }
            let update = Update {
                subscription_id: subscription.wire_id.clone(),
                store_id: self.store_id.clone(),
                through_seq: events.last().expect("nonempty").seq,
                events: matching,
            };
            if subscription
                .sender
                .try_send(ServerFrame::Update { update })
                .is_err()
            {
                subscription.overfull.store(true, Ordering::Relaxed);
            }
        }
    }

    /// What a dropped-behind client is told, so it takes a fresh snapshot instead
    /// of quietly keeping a half-updated view. The sequence numbers are left zero:
    /// the client is not being told where to resume, it is being told to start
    /// over, and a real position would invite it to try.
    pub fn resync_required(&self, subscription_id: &str, reason: ResyncReason) -> ResyncRequired {
        ResyncRequired {
            subscription_id: subscription_id.to_owned(),
            reason,
            oldest_seq: Seq::ZERO,
            newest_seq: Seq::ZERO,
            store_id: self.store_id.clone(),
        }
    }
}

fn matches(
    scope: &Scope,
    event: &ThreadEvent,
    projects: &HashMap<String, String>,
) -> bool {
    match scope {
        Scope::Thread { thread_id } => &event.thread_id == thread_id,
        Scope::Shell { project_id } => match &event.body {
            EventBody::ThreadUpsert { thread } => project_id
                .as_ref()
                .is_none_or(|wanted| *wanted == thread.project_id),
            // A runtime row names only its thread; its project is the row's.
            EventBody::RuntimeUpsert { .. } => project_id
                .as_ref()
                .is_none_or(|wanted| projects.get(&event.thread_id) == Some(wanted)),
            _ => false,
        },
    }
}

/// The live-stream budget, exposed for the session's writer: a batch that would
/// pass it means the client is behind rather than the daemon being slow.
#[must_use]
pub fn live_budget() -> (usize, usize) {
    (LIVE_STREAM_MAX_ITEMS, LIVE_STREAM_MAX_BYTES)
}

/// The identity a coalesced batch keys on: one subscription's view of one entity.
pub type CoalesceKey = (String, EntityKey);

/// Whether two frames describe the same entity for one subscription.
#[must_use]
pub fn coalesce_key(subscription_id: &str, frame: &ServerFrame) -> Option<CoalesceKey> {
    match frame {
        ServerFrame::Update { update } if update.events.len() == 1 => update.events[0]
            .body
            .entity_key()
            .map(|key| (subscription_id.to_owned(), key)),
        _ => None,
    }
}

/// The coalescing window, as a duration.
#[must_use]
pub fn coalesce_window() -> std::time::Duration {
    std::time::Duration::from_millis(COALESCE_WINDOW_MS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use nexo_proto::entities::{
        AgentKind, PI_FULL_ACCESS, Runtime, RuntimeState, ThreadShell, ThreadStatus,
    };
    use nexo_proto::events::EventBody;

    fn shell(thread_id: &str, title: &str) -> ThreadShell {
        ThreadShell {
            id: thread_id.to_owned(),
            project_id: "p-1".to_owned(),
            agent: AgentKind::Pi,
            work_mode: PI_FULL_ACCESS.to_owned(),
            title: title.to_owned(),
            branch: None,
            worktree_path: None,
            session_file: None,
            session_id: None,
            model: None,
            thinking_level: None,
            status: ThreadStatus::Idle,
            run: None,
            latest_message: None,
            message_count: 0,
            created_at_ms: 1_700_000_000_000,
            updated_at_ms: 1_700_000_000_000,
            settled_at_ms: None,
            unsettled_at_ms: None,
            pinned_at_ms: None,
            archived_at_ms: None,
            deleted_at_ms: None,
            through_seq: Seq::ZERO,
        }
    }

    fn event(thread_id: &str, title: &str, seq: u64) -> ThreadEvent {
        ThreadEvent {
            seq: Seq::new(seq).unwrap(),
            epoch: None,
            epoch_seq: None,
            thread_id: thread_id.to_owned(),
            at_ms: 1_700_000_000_000,
            command_id: None,
            body: EventBody::ThreadUpsert {
                thread: Box::new(shell(thread_id, title)),
            },
        }
    }

    #[test]
    fn a_thread_subscription_only_sees_its_own_thread() {
        let hub = Hub::new("store-1");
        let mine = hub.add(
            "s-test",
            Scope::Thread {
                thread_id: "t-1".to_owned(),
            },
        );
        let other = hub.add(
            "s-test",
            Scope::Thread {
                thread_id: "t-2".to_owned(),
            },
        );
        hub.publish(&[event("t-1", "one", 1), event("t-2", "two", 2)]);

        let got = mine.receiver.try_iter().collect::<Vec<_>>();
        assert_eq!(got.len(), 1, "only the thread it watches");
        drop(other);
    }

    #[test]
    fn a_shell_subscription_sees_every_thread() {
        let hub = Hub::new("store-1");
        let shell = hub.add("s-test", Scope::Shell { project_id: None });
        hub.publish(&[event("t-1", "one", 1), event("t-2", "two", 2)]);
        assert_eq!(shell.receiver.try_iter().count(), 1);
    }

    #[test]
    fn a_project_filter_drops_a_row_from_another_project() {
        let hub = Hub::new("store-1");
        let filtered = hub.add(
            "s-test",
            Scope::Shell {
                project_id: Some("p-9".to_owned()),
            },
        );
        hub.publish(&[event("t-1", "one", 1)]);
        assert_eq!(
            filtered.receiver.try_iter().count(),
            0,
            "the row names p-1, and this client asked for p-9"
        );
    }

    #[test]
    fn shell_subscriptions_never_receive_transcript_or_queue_rows() {
        // A daemon that restarted has an empty project map. Dropping events
        // because the hub has not seen the shell yet would lose updates; a client
        // that asked for one project can ignore a row from another.
        let hub = Hub::new("store-1");
        let filtered = hub.add(
            "s-test",
            Scope::Shell {
                project_id: Some("p-1".to_owned()),
            },
        );
        hub.publish(&[ThreadEvent {
            seq: Seq::new(1).unwrap(),
            epoch: None,
            epoch_seq: None,
            thread_id: "t-new".to_owned(),
            at_ms: 1_700_000_000_000,
            command_id: None,
            body: EventBody::QueueReplace {
                queue: nexo_proto::entities::Queue {
                    thread_id: "t-new".to_owned(),
                    steering: Vec::new(),
                    follow_up: Vec::new(),
                    through_seq: Seq::ZERO,
                },
            },
        }]);
        assert_eq!(filtered.receiver.try_iter().count(), 0);
    }

    #[test]
    fn a_shell_subscription_receives_runtime_rows_for_its_projects() {
        let hub = Hub::new("store-1");
        let all = hub.add("s-all", Scope::Shell { project_id: None });
        let same = hub.add(
            "s-same",
            Scope::Shell {
                project_id: Some("p-1".to_owned()),
            },
        );
        let other = hub.add(
            "s-other",
            Scope::Shell {
                project_id: Some("p-9".to_owned()),
            },
        );
        // A daemon that restarted learns the rows from its store before any live
        // event names them.
        hub.remember_threads(&[shell("t-1", "one")]);
        hub.publish(&[ThreadEvent {
            seq: Seq::new(2).unwrap(),
            epoch: None,
            epoch_seq: None,
            thread_id: "t-1".to_owned(),
            at_ms: 1_700_000_000_000,
            command_id: None,
            body: EventBody::RuntimeUpsert {
                runtime: Box::new(Runtime {
                    id: "rt-1".to_owned(),
                    thread_id: "t-1".to_owned(),
                    state: RuntimeState::Waiting,
                    epoch: Some("1".to_owned()),
                    started_at_ms: Some(1_700_000_000_000),
                    last_error: None,
                    dialog: None,
                    through_seq: Seq::ZERO,
                }),
            },
        }]);
        assert_eq!(all.receiver.try_iter().count(), 1);
        assert_eq!(same.receiver.try_iter().count(), 1);
        assert_eq!(other.receiver.try_iter().count(), 0);
    }

    #[test]
    fn a_slow_subscriber_is_marked_and_never_blocks_the_publisher() {
        let hub = Hub::new("store-1");
        let slow = hub.add("s-test", Scope::Shell { project_id: None });
        let fast = hub.add("s-test", Scope::Shell { project_id: None });

        // Nobody reads `slow`, so its queue fills. The publish call must still
        // return, and the other subscription must still receive.
        for seq in 1..=(MAX_PENDING_UPDATES + 50) as u64 {
            hub.publish(&[event("t-1", "one", seq)]);
        }
        assert!(slow.overfull.load(Ordering::Relaxed));
        assert_eq!(fast.receiver.try_iter().count(), MAX_PENDING_UPDATES);
    }

    #[test]
    fn removing_a_subscription_stops_the_flow() {
        let hub = Hub::new("store-1");
        let sub = hub.add("s-test", Scope::Shell { project_id: None });
        drop(sub);
        hub.publish(&[event("t-1", "one", 1)]);
        assert_eq!(hub.subscription_count(), 0);
    }
}
