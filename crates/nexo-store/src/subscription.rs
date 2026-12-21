//! Subscription initialization from one SQLite read view. Registration in the
//! hub precedes this call; live changes at or below the returned H are discarded.

use crate::{Store, StoreError, read};
use nexo_proto::events::ThreadEvent;
use nexo_proto::seq::Seq;
use nexo_proto::subscribe::{Replay, Scope, Snapshot, Subscribe};
use nexo_proto::{MAX_FRAME_BYTES, REPLAY_PAYLOAD_BUDGET, RESUME_MAX_GAP};
use rusqlite::params;

pub enum InitialView {
    Snapshot(Box<Snapshot>),
    Replay(Replay),
}

impl InitialView {
    pub fn through_seq(&self) -> Seq {
        match self {
            Self::Snapshot(snapshot) => snapshot.through_seq,
            Self::Replay(replay) => replay.through_seq,
        }
    }
}

impl Store {
    pub fn initialize(&self, subscribe: Subscribe) -> Result<InitialView, StoreError> {
        let store_id = self.store_id();
        self.worker.call(move |connection| {
            let view = connection.unchecked_transaction()?;
            let through = read::newest_seq(&view)?;
            let (thread, shell_only, project) = match &subscribe.scope {
                Scope::Thread { thread_id } => (Some(thread_id.as_str()), false, None),
                Scope::Shell { project_id } => (None, true, project_id.as_deref()),
            };
            let cursor = subscribe.cursor.filter(|cursor| {
                subscribe.store_id.as_ref() == Some(&store_id) && *cursor <= through
            });
            let pruned_through = read::pruned_through(&view)?;
            if let Some(cursor) = cursor.filter(|cursor| *cursor >= pruned_through) {
                // Global sequences have holes in filtered scopes. Bound the
                // number of relevant events scanned, never H minus cursor.
                // A deleted thread's events stay in its project's replay: the
                // tombstone is how a resuming subscriber learns the row is gone.
                // Reads filter deleted threads out; the log does not. A shell
                // subscription also replays each thread's runtime row: a question
                // waiting on a person lives there, and the sidebar row needs it
                // to say "Input" rather than the time.
                let predicate = "v.seq > ?1 AND v.seq <= ?2 \
                    AND (?3 IS NULL OR v.thread_id = ?3) \
                    AND (?4 = 0 OR v.kind IN ('threadUpsert', 'runtimeUpsert')) \
                    AND (?5 IS NULL OR v.thread_id IN \
                        (SELECT id FROM threads WHERE project_id = ?5))";
                let count: i64 = view.query_row(
                    &format!(
                        "SELECT count(*) FROM (SELECT 1 FROM events v WHERE {predicate} LIMIT ?6)"
                    ),
                    params![
                        cursor.get() as i64,
                        through.get() as i64,
                        thread,
                        shell_only,
                        project,
                        (RESUME_MAX_GAP + 1) as i64
                    ],
                    |row| row.get(0),
                )?;
                if count <= RESUME_MAX_GAP as i64 {
                    let mut statement = view.prepare(&format!(
                        "SELECT v.payload_json FROM events v WHERE v.seq IN \
                         (SELECT MAX(e.seq) FROM event_entities e JOIN events v ON v.seq = e.seq \
                          WHERE {predicate} GROUP BY e.entity_kind, e.entity_id) ORDER BY v.seq"
                    ))?;
                    let mut rows = statement.query(params![
                        cursor.get() as i64,
                        through.get() as i64,
                        thread,
                        shell_only,
                        project,
                    ])?;
                    let mut events = Vec::<ThreadEvent>::new();
                    let mut bytes = 0;
                    while let Some(row) = rows.next()? {
                        let payload: String = row.get(0)?;
                        bytes += payload.len();
                        if bytes > REPLAY_PAYLOAD_BUDGET.min(MAX_FRAME_BYTES - 16 * 1024) {
                            break;
                        }
                        events.push(serde_json::from_str(&payload)?);
                    }
                    if bytes <= REPLAY_PAYLOAD_BUDGET.min(MAX_FRAME_BYTES - 16 * 1024) {
                        return Ok(InitialView::Replay(Replay {
                            subscription_id: subscribe.subscription_id,
                            store_id,
                            from_seq: cursor,
                            through_seq: through,
                            events,
                            truncated: false,
                        }));
                    }
                }
            }
            let snapshot = read::snapshot(
                &view,
                &subscribe.subscription_id,
                &subscribe.scope,
                &store_id,
            )?;
            Ok(InitialView::Snapshot(Box::new(snapshot)))
        })
    }
}
