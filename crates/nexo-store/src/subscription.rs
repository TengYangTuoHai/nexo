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
                let after = cursor.get() as i64;
                let end = through.get() as i64;
                let limit = (RESUME_MAX_GAP + 1) as i64;
                let count: i64 = match &subscribe.scope {
                    Scope::Thread { thread_id } => view
                        .prepare_cached(
                            "SELECT count(*) FROM (SELECT 1 FROM events v \
                             WHERE v.thread_id = ?1 AND v.seq > ?2 AND v.seq <= ?3 LIMIT ?4)",
                        )?
                        .query_row(params![thread_id, after, end, limit], |row| row.get(0))?,
                    Scope::Shell { project_id: None } => view
                        .prepare_cached(
                            "SELECT count(*) FROM (SELECT 1 FROM events v \
                             WHERE v.seq > ?1 AND v.seq <= ?2 \
                               AND v.kind IN ('threadUpsert', 'runtimeUpsert') LIMIT ?3)",
                        )?
                        .query_row(params![after, end, limit], |row| row.get(0))?,
                    Scope::Shell {
                        project_id: Some(project_id),
                    } => view
                        .prepare_cached(
                            "SELECT count(*) FROM (SELECT 1 FROM events v \
                             WHERE v.seq > ?1 AND v.seq <= ?2 \
                               AND v.kind IN ('threadUpsert', 'runtimeUpsert') \
                               AND v.thread_id IN (SELECT id FROM threads WHERE project_id = ?3) \
                             LIMIT ?4)",
                        )?
                        .query_row(params![after, end, project_id, limit], |row| row.get(0))?,
                };
                if count <= RESUME_MAX_GAP as i64 {
                    let mut events = Vec::<ThreadEvent>::new();
                    let mut bytes = 0;
                    let budget = REPLAY_PAYLOAD_BUDGET.min(MAX_FRAME_BYTES - 16 * 1024);
                    let mut collect = |rows: &mut rusqlite::Rows<'_>| -> Result<(), StoreError> {
                        while let Some(row) = rows.next()? {
                            let payload: String = row.get(0)?;
                            bytes += payload.len();
                            if bytes > budget {
                                break;
                            }
                            events.push(serde_json::from_str(&payload)?);
                        }
                        Ok(())
                    };
                    match &subscribe.scope {
                        Scope::Thread { thread_id } => {
                            let mut statement = view.prepare_cached(
                                "SELECT v.payload_json FROM events v WHERE v.seq IN \
                                 (SELECT MAX(e.seq) FROM event_entities e JOIN events v ON v.seq = e.seq \
                                  WHERE v.thread_id = ?1 AND v.seq > ?2 AND v.seq <= ?3 \
                                  GROUP BY e.entity_kind, e.entity_id) ORDER BY v.seq",
                            )?;
                            let mut rows = statement.query(params![thread_id, after, end])?;
                            collect(&mut rows)?;
                        }
                        Scope::Shell { project_id: None } => {
                            let mut statement = view.prepare_cached(
                                "SELECT v.payload_json FROM events v WHERE v.seq IN \
                                 (SELECT MAX(e.seq) FROM event_entities e JOIN events v ON v.seq = e.seq \
                                  WHERE v.seq > ?1 AND v.seq <= ?2 \
                                    AND v.kind IN ('threadUpsert', 'runtimeUpsert') \
                                  GROUP BY e.entity_kind, e.entity_id) ORDER BY v.seq",
                            )?;
                            let mut rows = statement.query(params![after, end])?;
                            collect(&mut rows)?;
                        }
                        Scope::Shell {
                            project_id: Some(project_id),
                        } => {
                            let mut statement = view.prepare_cached(
                                "SELECT v.payload_json FROM events v WHERE v.seq IN \
                                 (SELECT MAX(e.seq) FROM event_entities e JOIN events v ON v.seq = e.seq \
                                  WHERE v.seq > ?1 AND v.seq <= ?2 \
                                    AND v.kind IN ('threadUpsert', 'runtimeUpsert') \
                                    AND v.thread_id IN (SELECT id FROM threads WHERE project_id = ?3) \
                                  GROUP BY e.entity_kind, e.entity_id) ORDER BY v.seq",
                            )?;
                            let mut rows = statement.query(params![after, end, project_id])?;
                            collect(&mut rows)?;
                        }
                    }
                    if bytes <= budget {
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
