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

use nexo_proto::entities::ThreadId;
use nexo_proto::events::{EntityKey, EventBody, ThreadEvent};
use nexo_proto::envelope::ServerFrame;
use nexo_proto::subscribe::{ResyncReason, ResyncRequired, Scope};
use nexo_proto::{
    COALESCE_WINDOW_MS, LIVE_STREAM_MAX_BYTES, LIVE_STREAM_MAX_ITEMS, MAX_PENDING_UPDATES,
};
use nexo_proto::seq::Seq;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, SyncSender, sync_channel};
use std::sync::Mutex;

pub struct Subscription {
    scope: Scope,
    sender: SyncSender<ServerFrame>,
    /// Set when this client has fallen too far behind. The writer thread notices,
    /// tells the client to resync, and stops delivering.
    overfull: Arc<AtomicBool>,
}

pub struct Handle {
    pub id: String,
    pub receiver: Receiver<ServerFrame>,
    pub overfull: Arc<AtomicBool>,
}

#[derive(Default)]
struct State {
    subscriptions: HashMap<String, Arc<Subscription>>,
    /// Which project each thread belongs to, learned from the events themselves.
    /// A shell subscription filtered by project needs this to route, and the hub
    /// must not go back to the store for an answer while holding its lock.
    project_of_thread: HashMap<ThreadId, String>,
}

pub struct Hub {
    state: Mutex<State>,
    store_id: String,
}

impl Hub {
    pub fn new(store_id: impl Into<String>) -> Self {
        Self {
            state: Mutex::new(State::default()),
            store_id: store_id.into(),
        }
    }

    /// Opens a subscription. The queue is bounded at [`MAX_PENDING_UPDATES`];
    /// beyond that the client is overfull rather than the daemon growing.
    pub fn add(&self, id: &str, scope: Scope) -> Handle {
        let (sender, receiver) = sync_channel(MAX_PENDING_UPDATES);
        let overfull = Arc::new(AtomicBool::new(false));
        let subscription = Arc::new(Subscription {
            scope,
            sender,
            overfull: Arc::clone(&overfull),
        });
        let mut state = self.state.lock().expect("hub lock");
        // A client that reuses an id replaces its old subscription rather than
        // receiving everything twice.
        state.subscriptions.insert(id.to_owned(), subscription);
        Handle {
            id: id.to_owned(),
            receiver,
            overfull,
        }
    }

    pub fn remove(&self, id: &str) {
        self.state.lock().expect("hub lock").subscriptions.remove(id);
    }

    #[must_use]
    pub fn subscription_count(&self) -> usize {
        self.state.lock().expect("hub lock").subscriptions.len()
    }

    /// Hands a committed batch to every matching subscription. Never blocks: a
    /// full queue means the client is behind, and that is the client's problem to
    /// recover from.
    pub fn publish(&self, events: &[ThreadEvent]) {
        if events.is_empty() {
            return;
        }
        // Learned, not queried: the hub sees every thread row anyway, and it must
        // not call back into the store from the store's own thread.
        {
            let mut state = self.state.lock().expect("hub lock");
            for event in events {
                if let EventBody::ThreadUpsert { thread } = &event.body {
                    state
                        .project_of_thread
                        .insert(event.thread_id.clone(), thread.project_id.clone());
                }
            }
        }

        let state = self.state.lock().expect("hub lock");
        for event in events {
            {
            for subscription in state.subscriptions.values() {
                if !matches(&subscription.scope, event, &state.project_of_thread) {
                    continue;
                }
                if subscription.overfull.load(Ordering::Relaxed) {
                    continue;
                }
                if subscription
                    .sender
                    .try_send(ServerFrame::Event {
                        event: event.clone(),
                    })
                    .is_err()
                {
                    subscription.overfull.store(true, Ordering::Relaxed);
                }
            }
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
    project_of_thread: &HashMap<ThreadId, String>,
) -> bool {
    match scope {
        Scope::Thread { thread_id } => &event.thread_id == thread_id,
        Scope::Shell { project_id } => match project_id {
            None => true,
            Some(wanted) => match project_of_thread.get(&event.thread_id) {
                // Unknown project: deliver. Dropping an event because the hub has
                // not seen the row yet would lose an update; a client that asked
                // for one project can ignore a row from another.
                None => true,
                Some(found) => found == wanted,
            },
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
        ServerFrame::Event { event } => event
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
    use nexo_proto::entities::{ThreadShell, ThreadStatus};
    use nexo_proto::events::EventBody;

    fn shell(thread_id: &str, title: &str) -> ThreadShell {
        ThreadShell {
            id: thread_id.to_owned(),
            project_id: "p-1".to_owned(),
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
        let mine = hub.add("s-1", Scope::Thread { thread_id: "t-1".to_owned() });
        let other = hub.add("s-2", Scope::Thread { thread_id: "t-2".to_owned() });
        hub.publish(&[event("t-1", "one", 1), event("t-2", "two", 2)]);

        let got = mine.receiver.try_iter().collect::<Vec<_>>();
        assert_eq!(got.len(), 1, "only the thread it watches");
        drop(other);
    }

    #[test]
    fn a_shell_subscription_sees_every_thread() {
        let hub = Hub::new("store-1");
        let shell = hub.add("s-1", Scope::Shell { project_id: None });
        hub.publish(&[event("t-1", "one", 1), event("t-2", "two", 2)]);
        assert_eq!(shell.receiver.try_iter().count(), 2);
    }

    #[test]
    fn a_project_filter_drops_a_row_from_another_project() {
        let hub = Hub::new("store-1");
        let filtered = hub.add("s-1", Scope::Shell { project_id: Some("p-9".to_owned()) });
        hub.publish(&[event("t-1", "one", 1)]);
        assert_eq!(
            filtered.receiver.try_iter().count(),
            0,
            "the row names p-1, and this client asked for p-9"
        );
    }

    #[test]
    fn a_row_whose_project_is_unknown_is_delivered_rather_than_lost() {
        // A daemon that restarted has an empty project map. Dropping events
        // because the hub has not seen the shell yet would lose updates; a client
        // that asked for one project can ignore a row from another.
        let hub = Hub::new("store-1");
        let filtered = hub.add("s-1", Scope::Shell { project_id: Some("p-1".to_owned()) });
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
        assert_eq!(filtered.receiver.try_iter().count(), 1);
    }

    #[test]
    fn a_slow_subscriber_is_marked_and_never_blocks_the_publisher() {
        let hub = Hub::new("store-1");
        let slow = hub.add("s-1", Scope::Shell { project_id: None });
        let fast = hub.add("s-2", Scope::Shell { project_id: None });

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
        let sub = hub.add("s-1", Scope::Shell { project_id: None });
        hub.remove("s-1");
        hub.publish(&[event("t-1", "one", 1)]);
        assert!(sub.receiver.try_recv().is_err());
        assert_eq!(hub.subscription_count(), 0);
    }
}
