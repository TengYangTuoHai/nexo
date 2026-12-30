//! Reading: pages, snapshots, replay, and the differential resync package.
//!
//! Every read here is bounded — by item count and by bytes — because one tool
//! result can be megabytes while a title is a dozen characters. The bounds come
//! from [`nexo_proto`], so the daemon, the store and the client all agree on what
//! "too big" means without any of them redefining it.
//!
//! Cursors are opaque to the client and keyset-based inside: a page names where
//! it stopped by the sort key of its last row, so a page boundary cannot split a
//! run of updates and a growing transcript cannot shift rows onto the wrong page.

use crate::error::StoreError;
use crate::rows;
use nexo_proto::entities::{
    AgentKind, Call, IdCounters, Job, Message, Project, Queue, Runtime, ThreadShell, TodoList,
    Usage, UsageRecord, WorktreeSetup,
};
use nexo_proto::events::{EventBody, ThreadEvent};
use nexo_proto::pages::{PageRequest, ThreadPage, TranscriptPage};
use nexo_proto::seq::Seq;
use nexo_proto::subscribe::{Scope, Snapshot};
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::BTreeSet;

/// The highest committed sequence, even when every event has been pruned.
pub fn newest_seq(connection: &Connection) -> Result<Seq, StoreError> {
    read_log_position(
        connection,
        "SELECT MAX(newest_seq, COALESCE((SELECT MAX(seq) FROM events), 0))
         FROM event_log_position WHERE singleton = 1",
    )
}

pub fn pruned_through(connection: &Connection) -> Result<Seq, StoreError> {
    read_log_position(
        connection,
        "SELECT pruned_through FROM event_log_position WHERE singleton = 1",
    )
}

fn read_log_position(connection: &Connection, sql: &str) -> Result<Seq, StoreError> {
    to_seq(connection.prepare_cached(sql)?.query_row([], |row| row.get(0))?)
}

/// The oldest surviving row in a scope. Replay uses the prune position instead.
pub fn oldest_seq(connection: &Connection, thread_id: Option<&str>) -> Result<Seq, StoreError> {
    let oldest: i64 = match thread_id {
        Some(thread_id) => connection
            .prepare_cached("SELECT COALESCE(MIN(seq), 0) FROM events WHERE thread_id = ?1")?
            .query_row([thread_id], |row| row.get(0))?,
        None => connection
            .prepare_cached("SELECT COALESCE(MIN(seq), 0) FROM events")?
            .query_row([], |row| row.get(0))?,
    };
    to_seq(oldest)
}

/* ------------------------------------------------------------------ threads ---- */

/// The order the sidebar pages in: pinned first, then most recently touched.
/// `COALESCE` puts unpinned rows on the same side of the ordering key as pinned
/// ones, so a cursor never has to compare against a null.
const THREAD_ORDER: &str = "COALESCE(t.pinned_at_ms, 0) DESC, t.updated_at_ms DESC, t.id DESC";

/// The rows a listing read returns. A deleted thread is not a thread the sidebar
/// can act on, and it is left out here rather than in each caller so no read can
/// forget it — the row itself stays, because the event log points at it.
const THREADS_LIVE: &str = "t.deleted_at_ms IS NULL";

pub fn thread_page(
    connection: &Connection,
    request: &PageRequest,
) -> Result<ThreadPage, StoreError> {
    thread_page_in_project(connection, request, None)
}

pub fn thread_page_in_project(
    connection: &Connection,
    request: &PageRequest,
    project: Option<&str>,
) -> Result<ThreadPage, StoreError> {
    let limit = bounded_limit(request.limit)?;
    let max_bytes = bounded_bytes(request.max_bytes)?;
    let through_seq = newest_seq(connection)?;
    let total = match project {
        Some(project_id) => connection
            .prepare_cached("SELECT count(*) FROM threads WHERE deleted_at_ms IS NULL AND project_id = ?1")?
            .query_row([project_id], |row| row.get::<_, i64>(0))?,
        None => connection
            .prepare_cached("SELECT count(*) FROM threads WHERE deleted_at_ms IS NULL")?
            .query_row([], |row| row.get::<_, i64>(0))?,
    };

    let cursor = request
        .cursor
        .as_deref()
        .map(SortCursor::parse)
        .transpose()?;

    let mut items: Vec<ThreadShell> = Vec::new();
    let mut used_bytes = 0usize;
    let mut truncated = false;

    let mut statement = match (project, &cursor) {
        (Some(_), Some(_)) => connection.prepare_cached(&format!(
            "SELECT {} FROM threads t LEFT JOIN runs r ON r.id = t.run_id \
             WHERE {THREADS_LIVE} AND t.project_id = ?4 \
               AND (COALESCE(t.pinned_at_ms, 0), t.updated_at_ms, t.id) < (?1, ?2, ?3) \
             ORDER BY {THREAD_ORDER}",
            rows::THREAD_JOIN_COLUMNS
        ))?,
        (Some(_), None) => connection.prepare_cached(&format!(
            "SELECT {} FROM threads t LEFT JOIN runs r ON r.id = t.run_id \
             WHERE {THREADS_LIVE} AND t.project_id = ?1 \
             ORDER BY {THREAD_ORDER}",
            rows::THREAD_JOIN_COLUMNS
        ))?,
        (None, Some(_)) => connection.prepare_cached(&format!(
            "SELECT {} FROM threads t LEFT JOIN runs r ON r.id = t.run_id \
             WHERE {THREADS_LIVE} \
               AND (COALESCE(t.pinned_at_ms, 0), t.updated_at_ms, t.id) < (?1, ?2, ?3) \
             ORDER BY {THREAD_ORDER}",
            rows::THREAD_JOIN_COLUMNS
        ))?,
        (None, None) => connection.prepare_cached(&format!(
            "SELECT {} FROM threads t LEFT JOIN runs r ON r.id = t.run_id \
             WHERE {THREADS_LIVE} ORDER BY {THREAD_ORDER}",
            rows::THREAD_JOIN_COLUMNS
        ))?,
    };
    let mut rows = match (project, &cursor) {
        (Some(project_id), Some(cursor)) => statement.query(params![
            cursor.sort_key,
            cursor.updated_at_ms,
            cursor.id,
            project_id
        ])?,
        (Some(project_id), None) => statement.query([project_id])?,
        (None, Some(cursor)) => statement.query(params![
            cursor.sort_key,
            cursor.updated_at_ms,
            cursor.id
        ])?,
        (None, None) => statement.query([])?,
    };
    while let Some(row) = rows.next()? {
        let thread = rows::read_thread_joined(row)?;
        let size = serialized_size(&thread)?;
        if !items.is_empty() && (items.len() >= limit || used_bytes + size > max_bytes) {
            truncated = true;
            break;
        }
        used_bytes += size;
        items.push(thread);
    }
    drop(rows);
    drop(statement);

    Ok(ThreadPage {
        next_cursor: if truncated {
            items
                .last()
                .map(SortCursor::from_thread)
                .map(|cursor| cursor.encode())
        } else {
            None
        },
        items,
        through_seq,
        truncated,
        total: total.max(0) as u64,
    })
}

/// Every thread a daemon still has to account for, so a restarted daemon folds
/// into the rows it wrote before. A deleted thread is deliberately not among them:
/// nothing will ever speak about it again, and a projection holding it would be a
/// row the sidebar cannot reach but the sweeps can.
pub fn all_threads(connection: &Connection) -> Result<Vec<ThreadShell>, StoreError> {
    let mut statement = connection.prepare_cached(&format!(
        "SELECT {} FROM threads t LEFT JOIN runs r ON r.id = t.run_id \
         WHERE {THREADS_LIVE} ORDER BY {THREAD_ORDER}",
        rows::THREAD_JOIN_COLUMNS
    ))?;
    let mut rows = statement.query([])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        out.push(rows::read_thread_joined(row)?);
    }
    Ok(out)
}

/// Every thread row including deleted ones (live threads first), used when
/// attributing historical transcript files to the Nexo thread that owns them so
/// deleted threads are not double-counted in `usage.list`.
pub fn all_threads_including_deleted(
    connection: &Connection,
) -> Result<Vec<ThreadShell>, StoreError> {
    let mut statement = connection.prepare_cached(&format!(
        "SELECT {} FROM threads t LEFT JOIN runs r ON r.id = t.run_id \
         ORDER BY (t.deleted_at_ms IS NOT NULL) ASC, {THREAD_ORDER}",
        rows::THREAD_JOIN_COLUMNS
    ))?;
    let mut rows = statement.query([])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        out.push(rows::read_thread_joined(row)?);
    }
    Ok(out)
}

/// Every live thread with its projector counters and latest usage, in one query
/// for startup hydration.
pub fn hydrate_threads(
    connection: &Connection,
) -> Result<Vec<(ThreadShell, IdCounters, Option<Usage>)>, StoreError> {
    let mut statement = connection.prepare_cached(&format!(
        "SELECT {} FROM threads t \
         LEFT JOIN runs r ON r.id = t.run_id \
         LEFT JOIN usages u ON u.thread_id = t.id \
         WHERE {THREADS_LIVE} ORDER BY {THREAD_ORDER}",
        rows::THREAD_HYDRATE_COLUMNS
    ))?;
    let mut rows = statement.query([])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let thread = rows::read_thread_joined(row)?;
        let next_message: i64 = row.get(rows::THREAD_HYDRATE_COUNTERS_OFFSET)?;
        let next_run: i64 = row.get(rows::THREAD_HYDRATE_COUNTERS_OFFSET + 1)?;
        let counters = IdCounters {
            next_message: next_message.max(0) as u64,
            next_run: next_run.max(0) as u64,
        };
        let usage = row
            .get::<_, Option<String>>(rows::THREAD_HYDRATE_USAGE_OFFSET)?
            .map(|_| rows::read_usage_at(row, rows::THREAD_HYDRATE_USAGE_OFFSET))
            .transpose()?;
        out.push((thread, counters, usage));
    }
    Ok(out)
}

/// Returns another live thread id that uses `worktree_path`, if any.
/// Compares both raw paths and canonicalized paths so symlink aliases (such as
/// `/var` vs `/private/var` on macOS) cannot miss another thread sharing the
/// same checkout.
pub fn other_thread_on_worktree(
    connection: &Connection,
    exclude_thread_id: &str,
    worktree_path: &str,
) -> Result<Option<String>, StoreError> {
    if let Some(exact) = connection
        .prepare_cached(
            "SELECT id FROM threads \
             WHERE id != ?1 AND deleted_at_ms IS NULL AND worktree_path = ?2 \
             LIMIT 1",
        )?
        .query_row(params![exclude_thread_id, worktree_path], |row| row.get(0))
        .optional()?
    {
        return Ok(Some(exact));
    }
    let Ok(wanted) = std::fs::canonicalize(worktree_path) else {
        return Ok(None);
    };
    let mut statement = connection.prepare_cached(
        "SELECT id, worktree_path FROM threads \
         WHERE id != ?1 AND deleted_at_ms IS NULL AND worktree_path IS NOT NULL",
    )?;
    let mut rows = statement.query(params![exclude_thread_id])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let candidate: String = row.get(1)?;
        if std::fs::canonicalize(&candidate).is_ok_and(|path| path == wanted) {
            return Ok(Some(id));
        }
    }
    Ok(None)
}

/// Every live thread a project has, newest first. A deleted thread is not among
/// them, and a project with none answers with an empty list.
pub fn all_threads_in_project(
    connection: &Connection,
    project_id: &str,
) -> Result<Vec<ThreadShell>, StoreError> {
    let mut statement = connection.prepare_cached(&format!(
        "SELECT {} FROM threads t LEFT JOIN runs r ON r.id = t.run_id \
         WHERE {THREADS_LIVE} AND t.project_id = ?1 ORDER BY {THREAD_ORDER}",
        rows::THREAD_JOIN_COLUMNS
    ))?;
    let mut rows = statement.query([project_id])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        out.push(rows::read_thread_joined(row)?);
    }
    Ok(out)
}

/* -------------------------------------------------------------- transcript ---- */

pub fn transcript_page(
    connection: &Connection,
    thread_id: &str,
    request: &PageRequest,
) -> Result<TranscriptPage, StoreError> {
    let limit = bounded_limit(request.limit)?;
    let max_bytes = bounded_bytes(request.max_bytes)?;
    let through_seq = newest_seq(connection)?;
    let before_rowid = match request.cursor.as_deref() {
        Some(cursor) => TranscriptCursor::parse(cursor, thread_id)?.rowid,
        None => i64::MAX,
    };

    // A message and its calls are one unit of the page: the wire carries both, and
    // a call's details can be megabytes on their own — a tool that read an image
    // keeps the pixels here, whole, because a card is drawn from them. The budget
    // therefore counts the pair. Counting messages alone let an image-heavy thread
    // build a page whose frame was past `MAX_FRAME_BYTES`, which the daemon refuses
    // to write: it dropped the socket instead, every reconnect asked for the same
    // page, and the thread only ever showed its spinner.
    let mut messages: Vec<Message> = Vec::new();
    let mut calls_of: Vec<Vec<Call>> = Vec::new();
    let mut used_bytes = 0usize;
    let mut truncated = false;
    let mut last_rowid = before_rowid;

    {
        let mut calls_statement = connection.prepare_cached(&format!(
            "SELECT {} FROM calls WHERE message_id = ?1 ORDER BY rowid",
            rows::CALL_COLUMNS
        ))?;
        let mut statement = connection.prepare_cached(&format!(
            "SELECT {}, rowid FROM messages WHERE thread_id = ?1 AND rowid < ?2 ORDER BY rowid DESC",
            rows::MESSAGE_COLUMNS
        ))?;
        let mut rows = statement.query(params![thread_id, before_rowid])?;
        while let Some(row) = rows.next()? {
            let rowid: i64 = row.get("rowid")?;
            let message = rows::read_message(row)?;
            let calls = calls_of_message(&mut calls_statement, &message.id)?;
            let mut size = serialized_size(&message)?;
            for call in &calls {
                size += serialized_size(call)?;
            }
            // The first row is taken whatever it weighs: a page that stopped before
            // it held anything would say the thread has no transcript, and the client
            // would have nothing to page back from.
            if !messages.is_empty() && (messages.len() >= limit || used_bytes + size > max_bytes) {
                truncated = true;
                break;
            }
            used_bytes += size;
            last_rowid = rowid;
            messages.push(message);
            calls_of.push(calls);
        }
    }

    messages.reverse();
    // The calls belonging to the messages on this page, in the order their messages
    // asked for them, so a page cannot end between a call and its result.
    calls_of.reverse();
    let calls: Vec<Call> = calls_of.into_iter().flatten().collect();

    let total = connection
        .prepare_cached("SELECT count(*) FROM messages WHERE thread_id = ?1")?
        .query_row([thread_id], |row| row.get::<_, i64>(0))?;

    let run_ids: BTreeSet<_> = messages.iter().filter_map(|message| message.run_id.as_deref()).collect();
    let mut runs = Vec::new();
    if !run_ids.is_empty() {
        let placeholders = vec!["?"; run_ids.len()].join(",");
        let mut statement = connection.prepare(&format!(
            "SELECT {} FROM runs WHERE thread_id = ? AND id IN ({placeholders}) ORDER BY id",
            rows::RUN_COLUMNS
        ))?;
        let mut rows = statement.query(rusqlite::params_from_iter(
            std::iter::once(thread_id).chain(run_ids),
        ))?;
        while let Some(row) = rows.next()? {
            runs.push(rows::read_run(row)?);
        }
    }

    Ok(TranscriptPage {
        thread_id: thread_id.to_owned(),
        through_seq,
        truncated,
        total_messages: total.max(0) as u64,
        next_cursor: if truncated {
            Some(TranscriptCursor { rowid: last_rowid }.encode(thread_id))
        } else {
            None
        },
        messages,
        calls,
        runs: (!runs.is_empty()).then_some(runs),
    })
}

/// The calls one message asked for, in the order it asked. Read through
/// the prepared statement it is handed, one message at a time: a page needs each
/// message's own weight before it can decide whether that message fits, and
/// preparing that query per message cost more than the read itself (measured:
/// 2.2 ms to 5.1 ms for a 200-row page).
fn calls_of_message(
    statement: &mut rusqlite::Statement<'_>,
    message_id: &str,
) -> Result<Vec<Call>, StoreError> {
    let mut rows = statement.query([message_id])?;
    let mut calls = Vec::new();
    while let Some(row) = rows.next()? {
        calls.push(rows::read_call(row)?);
    }
    Ok(calls)
}

/* ------------------------------------------------------------------ events ---- */

/// Events after a cursor, for a subscription resuming where it left off.
pub fn events_after(
    connection: &Connection,
    scope: &Scope,
    after: Seq,
    limit: usize,
    max_bytes: usize,
) -> Result<(Vec<ThreadEvent>, bool), StoreError> {
    if after < pruned_through(connection)? {
        return Ok((Vec::new(), true));
    }
    let sql = match scope {
        Scope::Thread { .. } => {
            "SELECT payload_json FROM events WHERE thread_id = ?1 AND seq > ?2 ORDER BY seq"
        }
        Scope::Shell { .. } => "SELECT payload_json FROM events WHERE seq > ?1 ORDER BY seq",
    };

    let mut events = Vec::new();
    let mut used_bytes = 0usize;
    let mut truncated = false;

    {
        let mut statement = connection.prepare_cached(sql)?;
        let mut rows = match scope {
            Scope::Thread { thread_id } => {
                statement.query(params![thread_id, seq_to_i64(after)])?
            }
            Scope::Shell { .. } => statement.query(params![seq_to_i64(after)])?,
        };
        while let Some(row) = rows.next()? {
            let text: String = row.get(0)?;
            if !events.is_empty() && (events.len() >= limit || used_bytes + text.len() > max_bytes)
            {
                truncated = true;
                break;
            }
            used_bytes += text.len();
            events.push(parse_event(&text)?);
        }
    }
    Ok((events, truncated))
}

/// A differential resync package: the entities that changed between two
/// positions, each as it stood at the later one.
///
/// The values come from the log — the last event at or before `through` that
/// touched each entity — so the package describes *that* position rather than
/// whatever the store holds now. That is what makes it safe to hand to a client
/// that is behind. A package cut by a bound is never applied: the caller takes a
/// fresh snapshot instead.
#[derive(Debug, Clone, PartialEq)]
pub struct Delta {
    pub from_seq: Seq,
    pub through_seq: Seq,
    pub upserts: Vec<EventBody>,
    pub removes: Vec<String>,
    pub truncated: bool,
}

pub fn delta(
    connection: &Connection,
    thread_id: &str,
    from: Seq,
    through: Seq,
    max_entities: usize,
    max_bytes: usize,
) -> Result<Delta, StoreError> {
    if from < pruned_through(connection)? {
        return Ok(Delta {
            from_seq: from,
            through_seq: through,
            upserts: Vec::new(),
            removes: Vec::new(),
            truncated: true,
        });
    }
    let mut upserts = Vec::new();
    let mut removes = Vec::new();
    let mut used_bytes = 0usize;
    let mut truncated = false;

    let mut statement = connection.prepare_cached(
        "SELECT v.payload_json \
         FROM events v \
         JOIN ( \
             SELECT e.entity_kind, e.entity_id, MAX(e.seq) AS max_seq \
             FROM event_entities e \
             JOIN events ev ON ev.seq = e.seq \
             WHERE ev.seq > ?1 AND ev.seq <= ?2 AND ev.thread_id = ?3 \
               AND e.entity_kind <> 'queue' \
             GROUP BY e.entity_kind, e.entity_id \
         ) latest ON latest.max_seq = v.seq \
         ORDER BY latest.entity_kind, latest.entity_id",
    )?;
    let mut rows = statement.query(params![seq_to_i64(from), seq_to_i64(through), thread_id])?;
    while let Some(row) = rows.next()? {
        if upserts.len() + removes.len() >= max_entities {
            truncated = true;
            break;
        }
        let payload: String = row.get(0)?;
        used_bytes += payload.len();
        match parse_event(&payload)?.body {
            EventBody::MessageRemove { message_id } => removes.push(message_id),
            body if body.is_entity_update() => upserts.push(body),
            // A notification touched the entity without changing it.
            _ => {}
        }
        if used_bytes > max_bytes {
            truncated = true;
            break;
        }
    }

    Ok(Delta {
        from_seq: from,
        through_seq: through,
        upserts,
        removes,
        truncated,
    })
}

/* --------------------------------------------------------------- snapshot ---- */

/// A snapshot of one scope. The caller runs it inside one read view, which is
/// what lets every `through_seq` in it name the same position.
pub fn snapshot(
    connection: &Connection,
    subscription_id: &str,
    scope: &Scope,
    store_id: &str,
) -> Result<Snapshot, StoreError> {
    let page_request = PageRequest {
        cursor: None,
        limit: Some(nexo_proto::MAX_PAGE_ITEMS as u32),
        max_bytes: Some(nexo_proto::MAX_PAGE_BYTES as u32),
    };
    // A shell lists rows the sidebar draws at once, so its page is the page
    // bound. A thread's transcript is paged backwards by the window, so the
    // snapshot carries an opening screen and nothing more.
    let transcript_request = PageRequest {
        cursor: None,
        limit: Some(nexo_proto::OPENING_TRANSCRIPT_ITEMS as u32),
        max_bytes: Some(nexo_proto::OPENING_TRANSCRIPT_BYTES as u32),
    };
    let threads = match scope {
        Scope::Thread { thread_id } => {
            let items: Vec<_> = thread_by_id(connection, thread_id)?.into_iter().collect();
            ThreadPage {
                total: items.len() as u64,
                items,
                next_cursor: None,
                through_seq: newest_seq(connection)?,
                truncated: false,
            }
        }
        Scope::Shell { project_id } => {
            thread_page_in_project(connection, &page_request, project_id.as_deref())?
        }
    };
    let (transcript, queue, usage, todos, jobs, runtime, setup) = match scope {
        // A shell scope lists rows; it never carries one thread's transcript,
        // queue, usage, jobs, runtime or in-flight checkout. The runtimes of the
        // rows it lists travel in `runtimes`, so a shell subscriber can see a
        // question that is waiting on a person.
        Scope::Shell { .. } => (None, None, None, None, Vec::new(), None, None),
        Scope::Thread { thread_id } => (
            Some(transcript_page(connection, thread_id, &transcript_request)?),
            rows::read_queue(connection, thread_id)?,
            read_usage(connection, thread_id)?,
            read_todos(connection, thread_id)?,
            read_jobs(connection, thread_id)?,
            read_runtime(connection, thread_id)?,
            read_setup(connection, thread_id)?,
        ),
    };
    let runtimes = match scope {
        Scope::Thread { .. } => Vec::new(),
        Scope::Shell { .. } => read_runtimes_of(connection, &threads.items)?,
    };
    Ok(Snapshot {
        subscription_id: subscription_id.to_owned(),
        scope: scope.clone(),
        store_id: store_id.to_owned(),
        through_seq: threads.through_seq,
        threads,
        transcript,
        queue,
        usage,
        todos,
        jobs,
        runtime,
        runtimes,
        setup,
    })
}

/// The latest todo list one thread wrote, or `None` before its first write.
pub fn read_todos(connection: &Connection, thread_id: &str) -> Result<Option<TodoList>, StoreError> {
    rows::one(
        connection,
        "SELECT todos_json FROM threads WHERE id = ?1 AND todos_json IS NOT NULL",
        [thread_id],
        rows::read_todos,
    )
}

/// The runtime row of each thread in one shell page, so its question (a dialog
/// the agent is blocked on) reaches a subscriber that only asked for rows.
/// Loaded in a single batched query bounded by the page size.
fn read_runtimes_of(
    connection: &Connection,
    threads: &[ThreadShell],
) -> Result<Vec<Runtime>, StoreError> {
    if threads.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; threads.len()].join(",");
    let mut statement = connection.prepare(&format!(
        "SELECT {} FROM runtimes WHERE thread_id IN ({placeholders})",
        rows::RUNTIME_COLUMNS
    ))?;
    let mut rows = statement.query(rusqlite::params_from_iter(
        threads.iter().map(|thread| thread.id.as_str()),
    ))?;
    let mut runtimes = Vec::new();
    while let Some(row) = rows.next()? {
        runtimes.push(rows::read_runtime(row)?);
    }
    Ok(runtimes)
}

pub fn read_runtime(
    connection: &Connection,
    thread_id: &str,
) -> Result<Option<Runtime>, StoreError> {
    rows::one(
        connection,
        &format!(
            "SELECT {} FROM runtimes WHERE thread_id = ?1",
            rows::RUNTIME_COLUMNS
        ),
        [thread_id],
        rows::read_runtime,
    )
}

pub fn read_queue(connection: &Connection, thread_id: &str) -> Result<Option<Queue>, StoreError> {
    rows::read_queue(connection, thread_id)
}

/// The background jobs a thread's agent still lists, newest first.
pub fn read_jobs(connection: &Connection, thread_id: &str) -> Result<Vec<Job>, StoreError> {
    let mut statement = connection.prepare_cached(&format!(
        "SELECT {} FROM jobs WHERE thread_id = ?1 ORDER BY started_at_ms DESC, id",
        rows::JOB_COLUMNS
    ))?;
    let mut rows = statement.query([thread_id])?;
    let mut jobs = Vec::new();
    while let Some(row) = rows.next()? {
        jobs.push(rows::read_job(row)?);
    }
    Ok(jobs)
}

/// What the thread's agent has spent, or `None` for a thread that never reported.
pub fn read_usage(connection: &Connection, thread_id: &str) -> Result<Option<Usage>, StoreError> {
    rows::one(
        connection,
        &format!(
            "SELECT {} FROM usages WHERE thread_id = ?1",
            rows::USAGE_COLUMNS
        ),
        [thread_id],
        rows::read_usage,
    )
}

/// The recorded increases of every thread's usage meter, oldest first, optionally
/// bounded by daemon time. The thread's project label is read live so a rename
/// after the fact names the same project; the model stays the one recorded with
/// the increase, because a later pick did not run then.
pub fn read_usage_records(
    connection: &Connection,
    since_ms: Option<i64>,
    until_ms: Option<i64>,
) -> Result<Vec<UsageRecord>, StoreError> {
    let mut statement = connection.prepare_cached(
        "SELECT r.at_ms, r.thread_id, t.project_id, COALESCE(p.label, t.project_id), \
                t.agent, r.model_provider, r.model_id, \
                r.input_tokens, r.output_tokens, r.cache_read_tokens, r.cache_write_tokens \
         FROM usage_records r \
         JOIN threads t ON t.id = r.thread_id \
         LEFT JOIN projects p ON p.id = t.project_id \
         WHERE r.at_ms >= ?1 AND r.at_ms <= ?2 \
         ORDER BY r.at_ms ASC, r.id ASC",
    )?;
    let count = |row: &rusqlite::Row<'_>, index: usize| -> Result<u64, rusqlite::Error> {
        let value: i64 = row.get(index)?;
        Ok(u64::try_from(value).unwrap_or(0))
    };
    let records = statement.query_map(
        params![since_ms.unwrap_or(i64::MIN), until_ms.unwrap_or(i64::MAX)],
        |row| {
        Ok(UsageRecord {
            at_ms: row.get(0)?,
            thread_id: row.get(1)?,
            project_id: row.get(2)?,
            project_label: row.get(3)?,
            agent: AgentKind::from_stored(&row.get::<_, String>(4)?).unwrap_or_default(),
            model_provider: row.get(5)?,
            model_id: row.get(6)?,
            input_tokens: count(row, 7)?,
            output_tokens: count(row, 8)?,
            cache_read_tokens: count(row, 9)?,
            cache_write_tokens: count(row, 10)?,
        })
    })?;
    let mut out = Vec::new();
    for record in records {
        out.push(record?);
    }
    Ok(out)
}

/// The worktree setup a thread has in flight, or the last one it finished. `None`
/// means the thread never asked for a checkout.
pub fn read_setup(
    connection: &Connection,
    thread_id: &str,
) -> Result<Option<WorktreeSetup>, StoreError> {
    rows::one(
        connection,
        &format!(
            "SELECT {} FROM worktree_setups WHERE thread_id = ?1",
            rows::SETUP_COLUMNS
        ),
        [thread_id],
        rows::read_setup,
    )
}

/* ---------------------------------------------------------------- projects ---- */

/// The checkout a project names, or `None` when the project has only ever been
/// mentioned by a thread.
pub fn read_project(
    connection: &Connection,
    project_id: &str,
) -> Result<Option<Project>, StoreError> {
    rows::one(
        connection,
        &format!(
            "SELECT {} FROM projects WHERE id = ?1",
            rows::PROJECT_COLUMNS
        ),
        [project_id],
        rows::read_project,
    )
}

/// Every project the store knows, oldest id first so the list is stable between
/// reads.
pub fn all_projects(connection: &Connection) -> Result<Vec<Project>, StoreError> {
    let mut statement = connection.prepare(&format!(
        "SELECT {} FROM projects ORDER BY id",
        rows::PROJECT_COLUMNS
    ))?;
    let mut rows = statement.query([])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        out.push(rows::read_project(row)?);
    }
    Ok(out)
}

/* ---------------------------------------------------------------- settings ---- */

/// One value from the `metadata` table, or `None` when nobody has written it.
///
/// Settings are read rather than subscribed to: a client asks for the Pi program
/// when it opens the settings, and the answer has to outlive the daemon that was
/// asked.
pub fn setting(connection: &Connection, key: &str) -> Result<Option<String>, StoreError> {
    Ok(connection
        .prepare_cached("SELECT value FROM metadata WHERE key = ?1")?
        .query_row([key], |row| row.get::<_, String>(0))
        .optional()?)
}

pub fn project_scripts(
    connection: &Connection,
    key: &str,
) -> Result<nexo_proto::project_scripts::ProjectScripts, StoreError> {
    match setting(connection, key)? {
        Some(value) => Ok(serde_json::from_str(&value)?),
        None => Ok(nexo_proto::project_scripts::ProjectScripts::default()),
    }
}

/* ------------------------------------------------------------------ helpers ---- */

fn parse_event(text: &str) -> Result<ThreadEvent, StoreError> {
    serde_json::from_str(text)
        .map_err(|error| StoreError::Corrupt(format!("a stored event is unreadable: {error}")))
}

fn to_seq(stored: i64) -> Result<Seq, StoreError> {
    u64::try_from(stored)
        .map_err(|_| StoreError::Corrupt("a sequence number was negative".to_owned()))
        .and_then(|value| Seq::new(value).map_err(|error| StoreError::Corrupt(error.to_string())))
}

fn seq_to_i64(seq: Seq) -> i64 {
    i64::try_from(seq.get()).unwrap_or(i64::MAX)
}

fn bounded_limit(limit: Option<u32>) -> Result<usize, StoreError> {
    let requested = limit.unwrap_or(nexo_proto::MAX_PAGE_ITEMS as u32) as usize;
    if requested == 0 {
        return Err(StoreError::Corrupt(
            "a page must ask for at least one item".to_owned(),
        ));
    }
    Ok(requested.min(nexo_proto::MAX_PAGE_ITEMS))
}

fn bounded_bytes(max_bytes: Option<u32>) -> Result<usize, StoreError> {
    let requested = max_bytes.unwrap_or(nexo_proto::MAX_PAGE_BYTES as u32) as usize;
    if requested == 0 {
        return Err(StoreError::Corrupt(
            "a page must allow at least one byte".to_owned(),
        ));
    }
    Ok(requested.min(nexo_proto::MAX_PAGE_BYTES))
}

struct ByteCounter(usize);

impl std::io::Write for ByteCounter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0 += buf.len();
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn serialized_size<T: serde::Serialize>(value: &T) -> Result<usize, StoreError> {
    let mut counter = ByteCounter(0);
    serde_json::to_writer(&mut counter, value)
        .map_err(|error| StoreError::Corrupt(error.to_string()))?;
    Ok(counter.0)
}

/// Where a thread page stopped, as the three values its order is made of.
struct SortCursor {
    sort_key: i64,
    updated_at_ms: i64,
    id: String,
}

impl SortCursor {
    fn parse(text: &str) -> Result<SortCursor, StoreError> {
        let mut parts = text.split(';');
        let sort_key = parts.next().and_then(|part| part.parse::<i64>().ok());
        let updated_at_ms = parts.next().and_then(|part| part.parse::<i64>().ok());
        let id = parts.next().filter(|id| !id.is_empty());
        match (sort_key, updated_at_ms, id) {
            (Some(sort_key), Some(updated_at_ms), Some(id)) if parts.next().is_none() => {
                Ok(SortCursor {
                    sort_key,
                    updated_at_ms,
                    id: id.to_owned(),
                })
            }
            _ => Err(StoreError::Corrupt(format!(
                "{text} is not a thread cursor this store wrote"
            ))),
        }
    }

    fn from_thread(thread: &ThreadShell) -> SortCursor {
        SortCursor {
            sort_key: thread.pinned_at_ms.unwrap_or(0),
            updated_at_ms: thread.updated_at_ms,
            id: thread.id.clone(),
        }
    }

    fn encode(&self) -> String {
        format!("{};{};{}", self.sort_key, self.updated_at_ms, self.id)
    }
}

/// Where a transcript page stopped, in the order the records were folded in.
struct TranscriptCursor {
    rowid: i64,
}

impl TranscriptCursor {
    fn parse(text: &str, thread_id: &str) -> Result<TranscriptCursor, StoreError> {
        let mut parts = text.split(';');
        let version = parts.next();
        let owner = parts.next();
        let rowid = parts.next().and_then(|part| part.parse::<i64>().ok());
        match (owner, rowid) {
            (Some(owner), Some(rowid))
                if version == Some("older") && parts.next().is_none() && owner == thread_id =>
            {
                Ok(TranscriptCursor { rowid })
            }
            _ => Err(StoreError::Corrupt(format!(
                "{text} is not a transcript cursor for {thread_id}"
            ))),
        }
    }

    fn encode(&self, thread_id: &str) -> String {
        format!("older;{thread_id};{}", self.rowid)
    }
}

/// Reads one thread row, for callers that have a [`Row`] in hand.
///
/// A deleted thread answers `None`: this is the read behind "does this thread
/// exist?" for every command that acts on one, and a deleted thread is one no
/// command may act on. The row is still in the table — the log points at it — and
/// [`all_threads`] is the read that walks every live row.
pub fn thread_by_id(
    connection: &Connection,
    thread_id: &str,
) -> Result<Option<ThreadShell>, StoreError> {
    rows::one(
        connection,
        &format!(
            "SELECT {} FROM threads t LEFT JOIN runs r ON r.id = t.run_id \
             WHERE t.id = ?1 AND {THREADS_LIVE}",
            rows::THREAD_JOIN_COLUMNS
        ),
        [thread_id],
        rows::read_thread_joined,
    )
}

/// Reads one transcript row, for tests and for a caller that needs a single row.
pub fn message_by_id(
    connection: &Connection,
    message_id: &str,
) -> Result<Option<Message>, StoreError> {
    rows::one(
        connection,
        &format!(
            "SELECT {} FROM messages WHERE id = ?1",
            rows::MESSAGE_COLUMNS
        ),
        [message_id],
        rows::read_message,
    )
}
