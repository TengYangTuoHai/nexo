//! Subscribing: a snapshot, then what was missed, then live.
//!
//! Two paths, because the two views need different things. The sidebar subscribes
//! to **shells** — every thread row, no transcripts. A thread view subscribes to
//! **one thread** — its rows, its transcript, its queue and its runtime.
//!
//! The handshake is the same on both, and it is the reason a reconnect cannot
//! lose an update:
//!
//! 1. the client sends `subscribe` with the last sequence it saw (`null` for a new
//!    subscription);
//! 2. the daemon sends a **snapshot** — whole entities, all taken from one read
//!    view, with the sequence they reflect;
//! 3. it replays events after that cursor, bounded by [`crate::RESUME_MAX_GAP`]
//!    and [`crate::REPLAY_PAYLOAD_BUDGET`];
//! 4. it sends `synchronized`, and only then starts streaming live.
//!
//! If the replay would be too big, the daemon says `resyncRequired` instead of
//! sending a partial history, and the client takes a fresh snapshot. A client that
//! is told to resync must not keep the entities it had: the snapshot it takes next
//! replaces them.

use crate::entities::{Queue, Runtime, StoreId, ThreadId, WorktreeSetup};
use crate::events::ThreadEvent;
use crate::pages::ThreadPage;
use crate::pages::TranscriptPage;
use crate::seq::Seq;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// What a subscription watches.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Scope {
    /// Every thread row, optionally within one project.
    Shell { project_id: Option<String> },
    /// One thread: its rows, transcript, queue and runtime.
    Thread { thread_id: ThreadId },
}

/// A client's subscribe request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Subscribe {
    pub subscription_id: String,
    pub scope: Scope,
    /// The last sequence the client still holds for this scope. `null` asks for a
    /// snapshot with no replay.
    pub cursor: Option<Seq>,
}

/// The whole-entity answer to a subscribe. Everything in it comes from one read
/// view, which is what `through_seq` names.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub subscription_id: String,
    pub scope: Scope,
    pub store_id: StoreId,
    pub through_seq: Seq,
    pub threads: ThreadPage,
    /// Present only for a thread subscription.
    pub transcript: Option<TranscriptPage>,
    pub queue: Option<Queue>,
    pub runtime: Option<Runtime>,
    /// A worktree setup this thread has in flight, or the last one it finished.
    /// Only for a thread subscription, and `null` for a thread that never made a
    /// checkout — a client then has nothing to show, which is the answer.
    pub setup: Option<WorktreeSetup>,
}

/// Events between the client's cursor and [`Snapshot::through_seq`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Replay {
    pub subscription_id: String,
    /// The first sequence in this batch, so a client can tell a gap from a run.
    pub from_seq: Seq,
    pub through_seq: Seq,
    pub events: Vec<ThreadEvent>,
    /// True when the replay was cut by a bound rather than finished. A cut replay
    /// is always followed by `resyncRequired`, never by `synchronized`.
    pub truncated: bool,
}

/// The stream is live from here on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Synchronized {
    pub subscription_id: String,
    pub through_seq: Seq,
    pub store_id: StoreId,
}

/// Resume is not possible; take a fresh snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ResyncRequired {
    pub subscription_id: String,
    pub reason: ResyncReason,
    /// The oldest event the daemon still has for this scope.
    pub oldest_seq: Seq,
    pub newest_seq: Seq,
    pub store_id: StoreId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ResyncReason {
    /// The client's cursor is older than the daemon keeps.
    CursorTooOld,
    /// The gap between the cursor and now is wider than [`crate::RESUME_MAX_GAP`].
    GapTooWide,
    /// The replay would not fit in [`crate::REPLAY_PAYLOAD_BUDGET`].
    ReplayTooLarge,
    /// The store behind the cursor is a different one — a different daemon, or the
    /// same daemon with a replaced store.
    StoreReplaced,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures;

    #[test]
    fn a_thread_subscription_carries_its_own_transcript() {
        let snapshot = fixtures::snapshot_thread();
        assert_eq!(snapshot.scope, Scope::Thread { thread_id: "t-1".to_owned() });
        assert!(snapshot.transcript.is_some());
        assert!(snapshot.queue.is_some());
        assert_eq!(snapshot.through_seq.get(), 12);
    }

    #[test]
    fn a_shell_subscription_carries_no_transcript() {
        let snapshot = fixtures::snapshot_shell();
        assert_eq!(snapshot.scope, Scope::Shell { project_id: None });
        assert!(snapshot.transcript.is_none());
        assert_eq!(snapshot.threads.items.len(), 2);
    }

    #[test]
    fn snapshot_replay_and_synchronized_name_the_same_position() {
        let snapshot = fixtures::snapshot_thread();
        let replay = fixtures::replay_after_cursor();
        let done = fixtures::synchronized();
        assert_eq!(replay.from_seq.get(), 10);
        assert_eq!(replay.through_seq, snapshot.through_seq);
        assert_eq!(done.through_seq, snapshot.through_seq);
        assert_eq!(done.store_id, snapshot.store_id);
        assert!(!replay.truncated);
    }

    #[test]
    fn a_cut_replay_is_never_called_synchronized() {
        let replay = fixtures::replay_truncated();
        assert!(replay.truncated);
        let resync = fixtures::resync_required();
        assert_eq!(resync.reason, ResyncReason::ReplayTooLarge);
        assert!(resync.oldest_seq.get() <= resync.newest_seq.get());
    }

    #[test]
    fn a_subscribe_with_no_cursor_asks_for_a_snapshot_only() {
        let text = r#"{"subscriptionId":"s-1","scope":{"kind":"thread","threadId":"t-1"},"cursor":null}"#;
        let parsed: Subscribe = serde_json::from_str(text).unwrap();
        assert_eq!(parsed.cursor, None);
    }
}
