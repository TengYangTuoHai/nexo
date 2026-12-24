//! The schema and the migrations over it.
//!
//! One table per entity the protocol names, plus the log and its affected-entity
//! index. The projections are not a cache of something held elsewhere: they are
//! the reason a page of rows costs an indexed read instead of a fold over every
//! record the thread ever produced.
//!
//! Migrations are numbered and each runs in its own transaction. A store whose
//! migration fails is left exactly as it was — an empty database that hides a
//! failed migration is worse than a daemon that refuses to start.

use crate::error::StoreError;
use rusqlite::{Connection, OptionalExtension};
use uuid::Uuid;

/// The schema this build knows how to use.
const SCHEMA_VERSION: i64 = 21;

/// Brings the file up to this build's schema.
pub fn migrate(connection: &Connection) -> Result<(), StoreError> {
    let version = current_version(connection)?;
    if version > SCHEMA_VERSION {
        // A newer daemon wrote this file. Reading it with a schema that predates
        // its changes would silently lose columns, so refuse instead.
        return Err(StoreError::Corrupt(format!(
            "the store was written by a newer version (schema {version})"
        )));
    }
    for target in (version + 1)..=SCHEMA_VERSION {
        // One transaction per step: a step that fails halfway leaves the previous
        // steps applied and the failing one not applied at all.
        // `unchecked_transaction` because the store's writer thread is the only
        // holder of this connection; rusqlite's ordinary `transaction` asks for
        // `&mut Connection`, which the worker thread does not have.
        let transaction = connection.unchecked_transaction()?;
        apply(&transaction, target)?;
        set_version(&transaction, target)?;
        transaction
            .commit()
            .map_err(|error| StoreError::Migration(error.to_string()))?;
    }
    Ok(())
}

fn current_version(connection: &Connection) -> Result<i64, StoreError> {
    let table: Option<String> = connection
        .query_row(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'metadata'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if table.is_none() {
        return Ok(0);
    }
    Ok(connection
        .query_row(
            "SELECT value FROM metadata WHERE key = 'schema_version'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .map(|value| value.parse::<i64>().unwrap_or(-1))
        .unwrap_or(0))
}

fn set_version(connection: &Connection, version: i64) -> Result<(), StoreError> {
    connection.execute(
        "INSERT INTO metadata(key, value) VALUES('schema_version', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [version.to_string()],
    )?;
    Ok(())
}

/// The store's identity: minted once, then never changed. A client that sees a
/// different id knows the store underneath it was replaced, which is a resync
/// reason rather than a mystery.
pub fn ensure_store_id(connection: &Connection) -> Result<String, StoreError> {
    let existing: Option<String> = connection
        .query_row(
            "SELECT value FROM metadata WHERE key = 'store_id'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(existing) = existing {
        return Ok(existing);
    }
    let minted = Uuid::new_v4().to_string();
    connection.execute(
        "INSERT INTO metadata(key, value) VALUES('store_id', ?1)",
        [&minted],
    )?;
    Ok(minted)
}

fn apply(connection: &Connection, target: i64) -> Result<(), StoreError> {
    match target {
        1 => connection
            .execute_batch(SCHEMA_V1)
            .map_err(|error| StoreError::Migration(error.to_string())),
        // A worktree setup is a row now: a client that subscribes in the middle
        // of one has to be able to see how far it got, and a snapshot is the only
        // answer to that. The stages travel as one JSON array because nothing ever
        // queries a stage on its own — the whole snapshot is the unit.
        2 => connection
            .execute_batch(SCHEMA_V2)
            .map_err(|error| StoreError::Migration(error.to_string())),
        // A dialog is part of the runtime row, not its own table: it cannot
        // outlive the process that asked, and a client that reconnects mid-question
        // has to be told what Pi is waiting for. One nullable column, because the
        // whole question is read or replaced as a unit.
        3 => connection
            .execute_batch(SCHEMA_V3)
            .map_err(|error| StoreError::Migration(error.to_string())),
        // A transcript row can be the reply still being written. A client draws
        // that row without a timestamp or the actions under a finished turn, and a
        // page of history has to say so without folding the log; one integer,
        // defaulting to "finished", which is what every row written before this
        // existed already is.
        4 => connection
            .execute_batch(SCHEMA_V4)
            .map_err(|error| StoreError::Migration(error.to_string())),
        5 => connection
            .execute_batch(SCHEMA_V5)
            .map_err(|error| StoreError::Migration(error.to_string())),
        6 => connection.execute_batch("UPDATE command_receipts SET state = 'dispatching' WHERE state = 'dispatched'")
            .map_err(|error| StoreError::Migration(error.to_string())),
        7 => connection.execute_batch("CREATE INDEX projects_path ON projects(path); DROP INDEX threads_order; CREATE INDEX threads_order ON threads(COALESCE(pinned_at_ms, 0) DESC, updated_at_ms DESC, id DESC)")
            .map_err(|error| StoreError::Migration(error.to_string())),
        // A thread's lifecycle: archived out of the sidebar, and deleted for good.
        // Both are nullable timestamps on the row rather than a status variant or a
        // second table, because the row is what the log points at —
        // `events.thread_id` is a foreign key — so a thread that is no longer
        // showable still has to exist for its own history to be replayable. The
        // sidebar's order index becomes a partial one for the same reason: every
        // query that lists threads now asks for the live ones, and an index that
        // already leaves the rest out is what keeps that an index walk rather than
        // a scan that throws rows away.
        8 => connection.execute_batch("ALTER TABLE threads ADD COLUMN archived_at_ms INTEGER; ALTER TABLE threads ADD COLUMN deleted_at_ms INTEGER; DROP INDEX threads_order; CREATE INDEX threads_live ON threads(COALESCE(pinned_at_ms, 0) DESC, updated_at_ms DESC, id DESC) WHERE deleted_at_ms IS NULL")
            .map_err(|error| StoreError::Migration(error.to_string())),
        // Which agent a thread runs. A row written before this existed ran Pi,
        // the only agent that build could start, so the column defaults to it and
        // every existing thread keeps working without a backfill pass.
        9 => connection
            .execute_batch("ALTER TABLE threads ADD COLUMN agent TEXT NOT NULL DEFAULT 'pi'")
            .map_err(|error| StoreError::Migration(error.to_string())),
        // How much this thread may do without asking. Every thread written before
        // this ran with no permission prompts at all — Pi asks nothing — so the
        // column defaults to full access, which is what those rows already were.
        10 => connection
            .execute_batch("ALTER TABLE threads ADD COLUMN work_mode TEXT NOT NULL DEFAULT 'fullAccess'")
            .map_err(|error| StoreError::Migration(error.to_string())),
        // What a thread's agent has spent, and how full its context is. One row
        // per thread, replaced whole: the agent reports the buckets cumulatively,
        // so a delta would only be a way to get the sum wrong.
        11 => connection
            .execute_batch(
                "CREATE TABLE usages (
                    thread_id TEXT PRIMARY KEY REFERENCES threads(id) DEFERRABLE INITIALLY DEFERRED,
                    context_used INTEGER,
                    context_size INTEGER,
                    input_tokens INTEGER,
                    output_tokens INTEGER,
                    cache_read_tokens INTEGER,
                    cache_write_tokens INTEGER,
                    through_seq INTEGER NOT NULL
                ) WITHOUT ROWID",
            )
            .map_err(|error| StoreError::Migration(error.to_string())),
        // Background jobs: one row per job the agent still lists, replaced whole
        // and removed when the host forgets it.
        12 => connection
            .execute_batch(
                "CREATE TABLE jobs (
                    id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL REFERENCES threads(id) DEFERRABLE INITIALLY DEFERRED,
                    label TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    status TEXT NOT NULL,
                    detail TEXT,
                    started_at_ms INTEGER NOT NULL,
                    completed_at_ms INTEGER,
                    through_seq INTEGER NOT NULL
                ) WITHOUT ROWID;
                CREATE INDEX jobs_thread ON jobs(thread_id, started_at_ms DESC);",
            )
            .map_err(|error| StoreError::Migration(error.to_string())),
        // A job's output tail: the last few hundred characters it printed, so a
        // row can say what it is doing without the whole log crossing the wire.
        13 => connection
            .execute_batch("ALTER TABLE jobs ADD COLUMN output TEXT")
            .map_err(|error| StoreError::Migration(error.to_string())),
        // A finished reply's own rate: Pi reports how many tokens it generated
        // and how long the response took, and the transcript states the quotient
        // under the reply. Both are nullable, because rows Pi wrote before it
        // measured this, and rows from agents that do not report it, have no rate.
        14 => connection
            .execute_batch(
                "ALTER TABLE messages ADD COLUMN output_tokens INTEGER;
                 ALTER TABLE messages ADD COLUMN duration_ms INTEGER",
            )
            .map_err(|error| StoreError::Migration(error.to_string())),
        15 => crate::message_search::migrate(connection)
            .map_err(|error| StoreError::Migration(error.to_string())),
        16 => connection
            .execute_batch(SCHEMA_V16)
            .map_err(|error| StoreError::Migration(error.to_string())),
        // A queued prompt keeps the text the agent was sent and the file cards
        // its row will show. Both are defaulted so queues written before this
        // migration still load as text-only prompts.
        17 => connection
            .execute_batch(
                "ALTER TABLE queue_items ADD COLUMN prompt_text TEXT;
                 ALTER TABLE queue_items ADD COLUMN files_json TEXT",
            )
            .map_err(|error| StoreError::Migration(error.to_string())),
        // A tool call keeps ei's structured result beside its text, so a client
        // can draw a tool-specific card after a reconnect. Nullable: rows written
        // before this existed carried text only.
        18 => connection
            .execute_batch("ALTER TABLE calls ADD COLUMN details_json TEXT")
            .map_err(|error| StoreError::Migration(error.to_string())),
        // A thread keeps the latest todo snapshot beside its row: the whole list
        // replaces the previous one, and a snapshot has to carry it without
        // folding the event log. Nullable for threads that never wrote a list.
        19 => connection
            .execute_batch("ALTER TABLE threads ADD COLUMN todos_json TEXT")
            .map_err(|error| StoreError::Migration(error.to_string())),
        // Usage history: each positive change to a thread's cumulative meter is
        // recorded once with its time and the model then running. The live meter
        // stays on `usages`; this table is what survives its replacement, so a
        // usage page can show days and models without folding the pruned log.
        20 => connection
            .execute_batch(
                "CREATE TABLE usage_records (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    thread_id TEXT NOT NULL,
                    at_ms INTEGER NOT NULL,
                    model_provider TEXT,
                    model_id TEXT,
                    input_tokens INTEGER NOT NULL,
                    output_tokens INTEGER NOT NULL,
                    cache_read_tokens INTEGER NOT NULL,
                    cache_write_tokens INTEGER NOT NULL
                );
                CREATE INDEX usage_records_at ON usage_records(at_ms, id);
                CREATE TABLE usage_baselines (
                    thread_id TEXT PRIMARY KEY,
                    input_tokens INTEGER,
                    output_tokens INTEGER,
                    cache_read_tokens INTEGER,
                    cache_write_tokens INTEGER
                ) WITHOUT ROWID;
                INSERT INTO usage_baselines(thread_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
                SELECT thread_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens FROM usages;",
            )
            .map_err(|error| StoreError::Migration(error.to_string())),
        // Drop the dead `events_source` index (dedup reads `source_ranges`),
        // add a partial index for project-filtered live thread paging, and add
        // a partial index for open command receipts per thread.
        21 => connection
            .execute_batch(
                "DROP INDEX IF EXISTS events_source;
                 CREATE INDEX IF NOT EXISTS threads_live_project ON threads(project_id, COALESCE(pinned_at_ms, 0) DESC, updated_at_ms DESC, id DESC) WHERE deleted_at_ms IS NULL;
                 CREATE INDEX IF NOT EXISTS receipts_open_thread ON command_receipts(thread_id) WHERE state IN ('received', 'dispatching');",
            )
            .map_err(|error| StoreError::Migration(error.to_string())),
        other => Err(StoreError::Migration(format!(
            "no migration is defined for schema {other}"
        ))),
    }
}

const SCHEMA_V16: &str = r#"
CREATE TABLE event_log_position (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    newest_seq INTEGER NOT NULL,
    pruned_through INTEGER NOT NULL
);
INSERT INTO event_log_position SELECT 1, COALESCE(MAX(seq), 0), 0 FROM events;

CREATE TABLE source_ranges (
    epoch TEXT NOT NULL,
    first_seq INTEGER NOT NULL,
    last_seq INTEGER NOT NULL CHECK (last_seq >= first_seq),
    PRIMARY KEY (epoch, first_seq)
) WITHOUT ROWID;
INSERT INTO source_ranges(epoch, first_seq, last_seq)
SELECT epoch, MIN(epoch_seq), MAX(epoch_seq)
FROM (
    SELECT epoch, epoch_seq,
           epoch_seq - ROW_NUMBER() OVER (PARTITION BY epoch ORDER BY epoch_seq) AS island
    FROM source_records
)
GROUP BY epoch, island;
DROP TABLE source_records;
"#;

/// The first schema. Every entity the protocol names has a row; the log has an
/// index by thread and by source, and an index of which entities each event
/// touched, which is what a differential resync reads.
const SCHEMA_V1: &str = r#"
CREATE TABLE metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    path TEXT,
    updated_at_ms INTEGER NOT NULL
);

CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) DEFERRABLE INITIALLY DEFERRED,
    status TEXT NOT NULL,
    requested_at_ms INTEGER,
    started_at_ms INTEGER,
    completed_at_ms INTEGER,
    outcome_unknown INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX runs_thread ON runs(thread_id, requested_at_ms);

CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    title TEXT NOT NULL,
    branch TEXT,
    worktree_path TEXT,
    session_file TEXT,
    session_id TEXT,
    model_provider TEXT,
    model_id TEXT,
    model_name TEXT,
    thinking_level TEXT,
    status TEXT NOT NULL,
    run_id TEXT,
    latest_message_id TEXT,
    latest_message_role TEXT,
    latest_message_text TEXT,
    latest_message_at_ms INTEGER,
    message_count INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    settled_at_ms INTEGER,
    unsettled_at_ms INTEGER,
    pinned_at_ms INTEGER,
    through_seq INTEGER NOT NULL,
    -- How far the projector has got minting this thread's ids. Not part of the
    -- thread a client sees; it is what lets a restarted daemon keep minting ids
    -- that do not collide with rows it already has.
    next_message INTEGER NOT NULL DEFAULT 0,
    next_run INTEGER NOT NULL DEFAULT 0
);
-- The order the sidebar pages in: pinned first, then most recently touched. The
-- index is on the same expression the query orders by, which is what lets a page
-- be an index walk rather than a sort of every row.
CREATE INDEX threads_order ON threads(COALESCE(pinned_at_ms, 0) DESC, updated_at_ms DESC, id);

CREATE TABLE runtimes (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL UNIQUE REFERENCES threads(id) DEFERRABLE INITIALLY DEFERRED,
    state TEXT NOT NULL,
    epoch TEXT,
    started_at_ms INTEGER,
    last_error TEXT,
    through_seq INTEGER NOT NULL
);

CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    -- A transcript row belongs to a thread the store has seen. Deferred, because
    -- one append writes the row and the row's thread in either order.
    thread_id TEXT NOT NULL REFERENCES threads(id) DEFERRABLE INITIALLY DEFERRED,
    run_id TEXT,
    role TEXT NOT NULL,
    content_json TEXT NOT NULL,
    thinking_json TEXT NOT NULL,
    at_ms INTEGER,
    intent TEXT,
    stop_reason TEXT,
    through_seq INTEGER NOT NULL
);
-- A secondary index already carries the rowid as its tie-break, and the rowid is
-- the order the records were folded in — which is the order the transcript reads
-- back in.
CREATE INDEX messages_thread ON messages(thread_id);

CREATE TABLE calls (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) DEFERRABLE INITIALLY DEFERRED,
    message_id TEXT NOT NULL,
    name TEXT NOT NULL,
    arguments_json TEXT,
    state TEXT NOT NULL,
    output TEXT,
    started_at_ms INTEGER,
    ended_at_ms INTEGER,
    through_seq INTEGER NOT NULL
);
CREATE INDEX calls_message ON calls(message_id);
CREATE INDEX calls_thread ON calls(thread_id);

-- The queue as a whole: its existence is the answer, its rows are the items.
CREATE TABLE queues (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) DEFERRABLE INITIALLY DEFERRED,
    through_seq INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE queue_items (
    thread_id TEXT NOT NULL REFERENCES threads(id) DEFERRABLE INITIALLY DEFERRED,
    kind TEXT NOT NULL,
    position INTEGER NOT NULL,
    id TEXT NOT NULL,
    text TEXT NOT NULL,
    through_seq INTEGER NOT NULL,
    PRIMARY KEY (thread_id, kind, position)
) WITHOUT ROWID;

CREATE TABLE events (
    seq INTEGER PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) DEFERRABLE INITIALLY DEFERRED,
    kind TEXT NOT NULL,
    epoch TEXT,
    epoch_seq INTEGER,
    schema_version INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    occurred_at_ms INTEGER NOT NULL,
    command_id TEXT
);
-- The same Pi record, read twice, must not become two events. The key is the
-- process generation and Pi's counter inside it: a runtime id alone would be
-- wrong, because a thread's next Pi process restarts that counter from one.
--
-- The claim is its own table, not an index on `events`: one Pi record can speak
-- about several entities — `agent_start` alone produces a run, a thread and a
-- runtime row — so several events legitimately carry the same source pair.
CREATE TABLE source_records (
    epoch TEXT NOT NULL,
    epoch_seq INTEGER NOT NULL,
    seq INTEGER NOT NULL REFERENCES events(seq) ON DELETE CASCADE,
    PRIMARY KEY (epoch, epoch_seq)
) WITHOUT ROWID;
-- Traceability the other way: which events came from which process generation.
CREATE INDEX events_source ON events(epoch, epoch_seq) WHERE epoch_seq IS NOT NULL;
CREATE INDEX events_thread ON events(thread_id, seq);

CREATE TABLE event_entities (
    seq INTEGER NOT NULL REFERENCES events(seq) ON DELETE CASCADE,
    entity_kind TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    PRIMARY KEY (seq, entity_kind, entity_id)
) WITHOUT ROWID;
CREATE INDEX event_entities_entity ON event_entities(entity_kind, entity_id, seq);

CREATE TABLE command_receipts (
    command_id TEXT PRIMARY KEY,
    thread_id TEXT,
    method TEXT NOT NULL,
    state TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    payload_json TEXT,
    response_json TEXT,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE INDEX receipts_thread ON command_receipts(thread_id, created_at_ms);
"#;

/// The worktree setup row: one per thread, replaced at every stage change.
const SCHEMA_V2: &str = r#"
CREATE TABLE worktree_setups (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) DEFERRABLE INITIALLY DEFERRED,
    sequence INTEGER NOT NULL,
    phase TEXT NOT NULL,
    started_at_ms INTEGER NOT NULL,
    ended_at_ms INTEGER,
    branch TEXT NOT NULL,
    base_ref TEXT NOT NULL,
    worktree_path TEXT,
    stages_json TEXT NOT NULL,
    error TEXT,
    through_seq INTEGER NOT NULL
) WITHOUT ROWID;
"#;

/// Schema 3: what Pi is blocked on, carried with the runtime that asked.
const SCHEMA_V3: &str = r#"
ALTER TABLE runtimes ADD COLUMN dialog_json TEXT;
"#;

const SCHEMA_V4: &str = r#"
ALTER TABLE messages ADD COLUMN streaming INTEGER NOT NULL DEFAULT 0;
"#;

// A consumed record can change only private projection state (for example,
// suppressing a prompt echo). It still needs durable deduplication even when no
// public event is produced. Existing claims retain their event association.
const SCHEMA_V5: &str = r#"
CREATE TABLE source_records_v5 (
    epoch TEXT NOT NULL,
    epoch_seq INTEGER NOT NULL,
    seq INTEGER REFERENCES events(seq) ON DELETE CASCADE,
    PRIMARY KEY (epoch, epoch_seq)
) WITHOUT ROWID;
INSERT INTO source_records_v5 SELECT epoch, epoch_seq, seq FROM source_records;
DROP TABLE source_records;
ALTER TABLE source_records_v5 RENAME TO source_records;
"#;
#[cfg(test)]
mod tests {
    use super::*;

    fn memory() -> Connection {
        Connection::open_in_memory().expect("in-memory database")
    }

    #[test]
    fn migrating_twice_is_not_a_problem() {
        let connection = memory();
        migrate(&connection).expect("first migration");
        migrate(&connection).expect("second migration");
        assert_eq!(
            current_version(&connection).expect("version"),
            SCHEMA_VERSION
        );
    }

    #[test]
    fn source_migration_preserves_exact_gaps_and_epoch_boundaries() {
        let connection = memory();
        for target in 1..=15 {
            apply(&connection, target).unwrap();
            set_version(&connection, target).unwrap();
        }
        connection.execute_batch(
            "INSERT INTO source_records(epoch, epoch_seq) VALUES
             ('alpha', 1), ('alpha', 2), ('alpha', 4), ('alpha', 5), ('beta', 3);",
        ).unwrap();
        migrate(&connection).unwrap();
        for sequence in [1, 2, 4, 5] {
            assert!(crate::sources::contains(&connection, "alpha", sequence).unwrap());
        }
        assert!(!crate::sources::contains(&connection, "alpha", 3).unwrap());
        assert!(crate::sources::contains(&connection, "beta", 3).unwrap());
        assert!(!crate::sources::contains(&connection, "beta", 2).unwrap());
        crate::sources::record(&connection, "alpha", 3, 3).unwrap();
        let range = connection.query_row(
            "SELECT first_seq, last_seq FROM source_ranges WHERE epoch = 'alpha'",
            [],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        ).unwrap();
        assert_eq!(range, (1, 5));
    }

    #[test]
    fn a_newer_schema_is_refused_rather_than_read_wrongly() {
        let connection = memory();
        migrate(&connection).expect("migration");
        connection
            .execute(
                "UPDATE metadata SET value = '99' WHERE key = 'schema_version'",
                [],
            )
            .expect("update");
        let error = migrate(&connection).expect_err("a newer schema must not be read");
        assert!(matches!(error, StoreError::Corrupt(_)), "{error}");
    }

    #[test]
    fn a_v8_store_gains_the_agent_column_and_its_threads_read_as_pi() {
        // Every thread written before this existed ran Pi: it was the only agent
        // that build could start. So the column defaults to it rather than
        // leaving rows that name nothing, and no backfill pass is needed.
        let connection = memory();
        for target in 1..=8 {
            apply(&connection, target).expect("schema step");
            set_version(&connection, target).expect("stamp the step");
        }
        connection
            .execute(
                "INSERT INTO threads(id, project_id, title, status, created_at_ms, updated_at_ms, \
                 through_seq) VALUES('t-1', 'nexo', 'from before', 'idle', 1, 1, 1)",
                [],
            )
            .expect("seed a thread");

        migrate(&connection).expect("v8 to v9");

        let agent: String = connection
            .query_row("SELECT agent FROM threads WHERE id = 't-1'", [], |row| row.get(0))
            .expect("the column exists");
        assert_eq!(agent, "pi");
    }

    #[test]
    fn a_v7_store_gains_the_lifecycle_columns_with_every_thread_still_live() {
        // The upgrade from the build before this one. Both columns arrive NULL,
        // which reads as live, so nobody's sidebar empties on the way up. The
        // index that ordered the page is replaced by a partial one over the live
        // rows, which is what keeps the page an index walk afterwards rather than
        // a scan that throws the retired rows away.
        let connection = memory();
        for target in 1..=7 {
            apply(&connection, target).expect("schema step");
            set_version(&connection, target).expect("stamp the step");
        }
        connection
            .execute(
                "INSERT INTO threads(id, project_id, title, status, created_at_ms, updated_at_ms, \
                 through_seq) VALUES('t-1', 'nexo', 'keep me', 'idle', 1, 1, 1)",
                [],
            )
            .expect("seed a thread");

        migrate(&connection).expect("v7 to v8");

        let live: i64 = connection
            .query_row(
                "SELECT count(*) FROM threads \
                 WHERE deleted_at_ms IS NULL AND archived_at_ms IS NULL",
                [],
                |row| row.get(0),
            )
            .expect("the new columns are there");
        assert_eq!(live, 1, "a thread written before the change was not left live");

        let mut statement = connection
            .prepare(
                "EXPLAIN QUERY PLAN SELECT id FROM threads WHERE deleted_at_ms IS NULL \
                 ORDER BY COALESCE(pinned_at_ms, 0) DESC, updated_at_ms DESC, id LIMIT 5",
            )
            .expect("a plan");
        let plan = statement
            .query_map([], |row| row.get::<_, String>(3))
            .expect("a plan")
            .collect::<Result<Vec<String>, _>>()
            .expect("its rows")
            .join("\n");
        assert!(
            plan.contains("threads_live"),
            "the migrated store no longer walks an index for the sidebar page: {plan}"
        );
    }

    #[test]
    fn a_v20_store_migrates_to_v21_indexes_and_drops_events_source() {
        let connection = memory();
        for target in 1..=20 {
            apply(&connection, target).expect("schema step");
            set_version(&connection, target).expect("stamp the step");
        }
        let had_events_source: i64 = connection
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'events_source'",
                [],
                |row| row.get(0),
            )
            .expect("check old index");
        assert_eq!(had_events_source, 1);

        migrate(&connection).expect("v20 to v21");
        assert_eq!(current_version(&connection).expect("version"), 21);

        let has_events_source: i64 = connection
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'events_source'",
                [],
                |row| row.get(0),
            )
            .expect("check dropped index");
        assert_eq!(has_events_source, 0);

        let has_project_index: i64 = connection
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'threads_live_project'",
                [],
                |row| row.get(0),
            )
            .expect("check project index");
        assert_eq!(has_project_index, 1);

        let has_receipts_index: i64 = connection
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'receipts_open_thread'",
                [],
                |row| row.get(0),
            )
            .expect("check receipts index");
        assert_eq!(has_receipts_index, 1);

        let mut statement = connection
            .prepare(
                "EXPLAIN QUERY PLAN SELECT id FROM threads \
                 WHERE deleted_at_ms IS NULL AND project_id = ?1 \
                 ORDER BY COALESCE(pinned_at_ms, 0) DESC, updated_at_ms DESC, id DESC",
            )
            .expect("project plan");
        let plan = statement
            .query_map(["p1"], |row| row.get::<_, String>(3))
            .expect("plan rows")
            .collect::<Result<Vec<String>, _>>()
            .expect("collect")
            .join("\n");
        assert!(
            plan.contains("threads_live_project"),
            "expected threads_live_project in plan: {plan}"
        );
    }

    #[test]
    fn a_v1_store_gains_the_setup_row_and_keeps_its_threads() {
        // The upgrade path a real user takes: a store written by the previous
        // build opens, gains the new table, and keeps what it already held.
        let connection = memory();
        connection.execute_batch(SCHEMA_V1).expect("v1");
        set_version(&connection, 1).expect("v1 stamped");
        connection
            .execute(
                "INSERT INTO threads(id, project_id, title, status, created_at_ms, updated_at_ms, \
                 through_seq) VALUES('t-1', 'nexo', 'keep me', 'idle', 1, 1, 1)",
                [],
            )
            .expect("seed a thread");

        migrate(&connection).expect("v1 to v2");
        assert_eq!(
            current_version(&connection).expect("version"),
            SCHEMA_VERSION
        );

        let title: String = connection
            .query_row("SELECT title FROM threads WHERE id = 't-1'", [], |row| {
                row.get(0)
            })
            .expect("the thread is still there");
        assert_eq!(title, "keep me");
        // The new table is there and empty, ready for the next stage change.
        let setups: i64 = connection
            .query_row("SELECT COUNT(*) FROM worktree_setups", [], |row| row.get(0))
            .expect("the setup table exists");
        assert_eq!(setups, 0);
    }

    #[test]
    fn a_v2_store_gains_the_dialog_column_and_keeps_its_runtimes() {
        // The v2 to v3 step a real user takes: a store that already has runtime
        // rows gains the column, and the rows keep what they held. A question
        // cannot survive a restart anyway, so an old row simply reads as asking
        // nothing.
        let connection = memory();
        connection.execute_batch(SCHEMA_V1).expect("v1");
        connection.execute_batch(SCHEMA_V2).expect("v2");
        set_version(&connection, 2).expect("v2 stamped");
        connection
            .execute(
                "INSERT INTO threads(id, project_id, title, status, created_at_ms, updated_at_ms, \
                 through_seq) VALUES('t-1', 'nexo', 'keep me', 'idle', 1, 1, 1)",
                [],
            )
            .expect("seed a thread");
        connection
            .execute(
                "INSERT INTO runtimes(id, thread_id, state, through_seq) \
                 VALUES('rt-1', 't-1', 'running', 1)",
                [],
            )
            .expect("seed a runtime");

        migrate(&connection).expect("v2 to v3");
        assert_eq!(
            current_version(&connection).expect("version"),
            SCHEMA_VERSION
        );

        let state: String = connection
            .query_row(
                "SELECT state || '|' || COALESCE(dialog_json, 'nothing') FROM runtimes \
                 WHERE id = 'rt-1'",
                [],
                |row| row.get(0),
            )
            .expect("the runtime is still there");
        assert_eq!(state, "running|nothing");
    }

    #[test]
    fn a_v3_store_gains_the_streaming_column_and_keeps_its_messages() {
        // The v3 to v4 step a real user takes: a store with transcripts already
        // written gains the column, and every row written before it existed reads
        // back as a finished row — which is what it was.
        let connection = memory();
        connection.execute_batch(SCHEMA_V1).expect("v1");
        connection.execute_batch(SCHEMA_V2).expect("v2");
        connection.execute_batch(SCHEMA_V3).expect("v3");
        set_version(&connection, 3).expect("v3 stamped");
        connection
            .execute(
                "INSERT INTO threads(id, project_id, title, status, created_at_ms, updated_at_ms, \
                 through_seq) VALUES('t-1', 'nexo', 'keep me', 'idle', 1, 1, 1)",
                [],
            )
            .expect("seed a thread");
        connection
            .execute(
                "INSERT INTO messages(id, thread_id, role, content_json, thinking_json, at_ms, \
                 through_seq) VALUES('m-1', 't-1', 'assistant', '\"a reply\"', '[]', 1, 1)",
                [],
            )
            .expect("seed a message");

        migrate(&connection).expect("v3 to v4");
        assert_eq!(
            current_version(&connection).expect("version"),
            SCHEMA_VERSION
        );

        let row: (String, i64) = connection
            .query_row(
                "SELECT content_json, streaming FROM messages WHERE id = 'm-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("the message is still there");
        assert_eq!(row.0, "\"a reply\"");
        assert_eq!(
            row.1, 0,
            "a row written before the column existed is finished"
        );
    }

    #[test]
    fn a_failed_migration_leaves_the_file_alone() {
        // The failure mode that matters: a step that cannot be applied must not
        // move the version, and must not replace what was already on disk with an
        // empty database that looks like a fresh start.
        let path = std::env::temp_dir().join(format!(
            "nexo-schema-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        ));
        let _ = std::fs::remove_file(&path);
        {
            let connection = Connection::open(&path).expect("open");
            connection
                .execute_batch(
                    "CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                     INSERT INTO metadata(key, value) VALUES('schema_version', '0');
                     CREATE TABLE threads(id TEXT PRIMARY KEY, note TEXT NOT NULL);
                     INSERT INTO threads(id, note) VALUES('t-1', 'keep me');",
                )
                .expect("seed");
        }

        let connection = Connection::open(&path).expect("reopen");
        let error = migrate(&connection).expect_err("schema 1 cannot create a table that exists");
        assert!(matches!(error, StoreError::Migration(_)), "{error}");
        assert_eq!(current_version(&connection).expect("version"), 0);
        let note: String = connection
            .query_row("SELECT note FROM threads WHERE id = 't-1'", [], |row| {
                row.get(0)
            })
            .expect("the row is still there");
        assert_eq!(note, "keep me");
        drop(connection);
        let _ = std::fs::remove_file(&path);
    }
}
