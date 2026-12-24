use rusqlite::{params, Connection};

use crate::{message_search, read, Store, StoreError};

const REPLAY_AGE_MS: i64 = 24 * 60 * 60 * 1_000;
const REPLAY_SEQUENCES: u64 = 50_000;
const PRUNE_BATCH: i64 = 1_000;
const RECEIPT_AGE_MS: i64 = 7 * 24 * 60 * 60 * 1_000;
const RECEIPT_KEEP_RECENT: i64 = 500;

impl Store {
    pub fn prune_replay_page(&self, now_ms: i64) -> Result<bool, StoreError> {
        self.worker.call(move |connection| {
            let transaction = connection.unchecked_transaction()?;
            let count_cutoff = read::newest_seq(&transaction)?
                .get()
                .saturating_sub(REPLAY_SEQUENCES);
            let before_ms = now_ms.saturating_sub(REPLAY_AGE_MS);
            let cutoff: Option<i64> = transaction.query_row(
                "SELECT MAX(seq) FROM (
                     SELECT seq, occurred_at_ms FROM events ORDER BY seq LIMIT ?1
                 ) WHERE seq <= ?2 OR occurred_at_ms <= ?3",
                params![PRUNE_BATCH, count_cutoff as i64, before_ms],
                |row| row.get(0),
            )?;
            let pruned_events = if let Some(cutoff) = cutoff {
                mark_pruned(&transaction, cutoff)?;
                transaction.execute("DELETE FROM events WHERE seq <= ?1", [cutoff])?;
                true
            } else {
                false
            };
            let pruned_receipts = prune_receipts(&transaction, now_ms)? > 0;
            transaction.commit()?;
            Ok(pruned_events || pruned_receipts)
        })
    }

    pub fn reclaim_replay_pages(&self) -> Result<(), StoreError> {
        self.worker.call(|connection| {
            let mut statement = connection.prepare("PRAGMA incremental_vacuum(256)")?;
            let mut pages = statement.query([])?;
            while pages.next()?.is_some() {}
            drop(pages);
            drop(statement);
            // Fold freed WAL frames back into the main database file so `-wal`
            // does not grow unboundedly across long daemon uptimes.
            let _ = connection.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |_| Ok(()))?;
            Ok(())
        })
    }

    /// Runs under the daemon's offline state-directory lock.
    pub fn compact_replay(&self) -> Result<usize, StoreError> {
        self.read_pool.clear();
        self.worker.call(|connection| {
            let transaction = connection.unchecked_transaction()?;
            let deleted = transaction.execute(
                "DELETE FROM events WHERE seq IN (
                    SELECT e.seq FROM messages AS m
                    CROSS JOIN event_entities AS e ON e.entity_kind = 'message'
                        AND e.entity_id = m.id AND e.seq < m.through_seq
                    JOIN events AS v ON v.seq = e.seq
                    WHERE m.streaming = 0 AND v.kind = 'messageUpsert'
                      AND json_extract(v.payload_json, '$.body.message.streaming') = 1
                 )",
                [],
            )?;
            if deleted != 0 {
                mark_pruned(&transaction, read::newest_seq(&transaction)?.get() as i64)?;
            }
            transaction.commit()?;
            checkpoint(connection)?;
            connection.execute_batch("PRAGMA auto_vacuum=INCREMENTAL; VACUUM")?;
            let transaction = connection.unchecked_transaction()?;
            message_search::rebuild(&transaction)?;
            transaction.commit()?;
            checkpoint(connection)?;
            Ok(deleted)
        })
    }
}

fn mark_pruned(connection: &Connection, through: i64) -> Result<(), StoreError> {
    connection.execute(
        "UPDATE event_log_position
         SET newest_seq = MAX(newest_seq, ?1), pruned_through = MAX(pruned_through, ?1)
         WHERE singleton = 1",
        [through],
    )?;
    Ok(())
}

/// Removes terminal command receipts older than `RECEIPT_AGE_MS`, while
/// keeping at least the most recent `RECEIPT_KEEP_RECENT` terminal receipts.
/// In-flight receipts (`received`, `dispatching`) are never removed.
fn prune_receipts(connection: &Connection, now_ms: i64) -> Result<usize, StoreError> {
    let before_ms = now_ms.saturating_sub(RECEIPT_AGE_MS);
    Ok(connection.execute(
        "DELETE FROM command_receipts
         WHERE state IN ('completed', 'failed', 'unknown')
           AND updated_at_ms <= ?1
           AND command_id NOT IN (
               SELECT command_id FROM command_receipts
               WHERE state IN ('completed', 'failed', 'unknown')
               ORDER BY updated_at_ms DESC, command_id DESC
               LIMIT ?2
           )",
        params![before_ms, RECEIPT_KEEP_RECENT],
    )?)
}

fn checkpoint(connection: &Connection) -> Result<(), StoreError> {
    let busy: i64 =
        connection.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))?;
    if busy != 0 {
        return Err(StoreError::Conflict(
            "Another connection holds the database open.".to_owned(),
        ));
    }
    Ok(())
}
