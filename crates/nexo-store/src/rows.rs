//! Mapping between protocol entities and rows.
//!
//! One place owns the column order and the spelling of every stored enum, so a
//! query in `read.rs` and a write in `write.rs` cannot drift apart. Enum values
//! are stored as their serde spelling, which is the same spelling they travel the
//! wire under — one name, not a second one to keep in step.

use crate::error::StoreError;
use nexo_proto::entities::{
    AgentKind, Call, Job, JobStatus, LatestMessage, Message, Model, Project, Queue, QueuedPrompt,
    Run, RunStatus, Runtime, StoredFile, ThreadShell, TodoList, Usage, WorktreeSetup,
};
use nexo_proto::seq::Seq;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

pub const THREAD_COLUMNS: &str = "id, project_id, title, branch, worktree_path, session_file, \
     session_id, model_provider, model_id, model_name, thinking_level, status, run_id, \
     latest_message_id, latest_message_role, latest_message_text, latest_message_at_ms, \
     message_count, created_at_ms, updated_at_ms, settled_at_ms, unsettled_at_ms, pinned_at_ms, \
     archived_at_ms, deleted_at_ms, through_seq, agent, work_mode";
pub const THREAD_JOIN_COLUMNS: &str = "t.id, t.project_id, t.title, t.branch, t.worktree_path, \
     t.session_file, t.session_id, t.model_provider, t.model_id, t.model_name, t.thinking_level, \
     t.status, t.run_id, t.latest_message_id, t.latest_message_role, t.latest_message_text, \
     t.latest_message_at_ms, t.message_count, t.created_at_ms, t.updated_at_ms, t.settled_at_ms, \
     t.unsettled_at_ms, t.pinned_at_ms, t.archived_at_ms, t.deleted_at_ms, t.through_seq, \
     t.agent, t.work_mode, \
     r.id, r.thread_id, r.status, r.requested_at_ms, r.started_at_ms, r.completed_at_ms, \
     r.outcome_unknown";
pub const THREAD_JOIN_RUN_OFFSET: usize = 28;
pub const THREAD_HYDRATE_COLUMNS: &str = "t.id, t.project_id, t.title, t.branch, t.worktree_path, \
     t.session_file, t.session_id, t.model_provider, t.model_id, t.model_name, t.thinking_level, \
     t.status, t.run_id, t.latest_message_id, t.latest_message_role, t.latest_message_text, \
     t.latest_message_at_ms, t.message_count, t.created_at_ms, t.updated_at_ms, t.settled_at_ms, \
     t.unsettled_at_ms, t.pinned_at_ms, t.archived_at_ms, t.deleted_at_ms, t.through_seq, \
     t.agent, t.work_mode, \
     r.id, r.thread_id, r.status, r.requested_at_ms, r.started_at_ms, r.completed_at_ms, \
     r.outcome_unknown, \
     t.next_message, t.next_run, \
     u.thread_id, u.context_used, u.context_size, u.input_tokens, u.output_tokens, \
     u.cache_read_tokens, u.cache_write_tokens, u.through_seq";
pub const THREAD_HYDRATE_COUNTERS_OFFSET: usize = 35;
pub const THREAD_HYDRATE_USAGE_OFFSET: usize = 37;
pub const MESSAGE_COLUMNS: &str = "id, thread_id, run_id, role, content_json, thinking_json, \
     at_ms, intent, stop_reason, output_tokens, duration_ms, streaming, through_seq";
pub const CALL_COLUMNS: &str = "id, thread_id, message_id, name, arguments_json, state, output, \
     details_json, started_at_ms, ended_at_ms, through_seq";
pub const RUNTIME_COLUMNS: &str =
    "id, thread_id, state, epoch, started_at_ms, last_error, dialog_json, through_seq";
pub const RUN_COLUMNS: &str = "id, thread_id, status, requested_at_ms, started_at_ms, \
     completed_at_ms, outcome_unknown";
pub const JOB_COLUMNS: &str = "id, thread_id, label, kind, status, detail, output, \
     started_at_ms, completed_at_ms, through_seq";
pub const USAGE_COLUMNS: &str = "thread_id, context_used, context_size, input_tokens, \
     output_tokens, cache_read_tokens, cache_write_tokens, through_seq";
pub const SETUP_COLUMNS: &str = "thread_id, sequence, phase, started_at_ms, ended_at_ms, branch, \
     base_ref, worktree_path, stages_json, error, through_seq";

/* --------------------------------------------------------------- conversions ---- */

/// Reads at most one row. `rusqlite`'s own row mappers insist on returning their
/// own error type, which would force every entity reader to pretend a corrupt row
/// is a SQLite problem; this lets them say what they mean.
pub fn one<T, P>(
    connection: &Connection,
    sql: &str,
    params: P,
    read: impl FnOnce(&Row) -> Result<T, StoreError>,
) -> Result<Option<T>, StoreError>
where
    P: rusqlite::Params,
{
    let mut statement = connection.prepare(sql)?;
    let mut rows = statement.query(params)?;
    match rows.next()? {
        Some(row) => read(row).map(Some),
        None => Ok(None),
    }
}

/// A sequence number as SQLite stores it. The protocol already refuses anything
/// above `2^53 - 1`, so it always fits an `i64`.
pub fn seq_to_i64(seq: Seq) -> i64 {
    i64::try_from(seq.get()).unwrap_or(i64::MAX)
}

/// A stored sequence read back, with the range checked again on the way in.
pub fn seq_of(stored: i64) -> Result<Seq, StoreError> {
    u64::try_from(stored)
        .map_err(|_| StoreError::Corrupt(format!("sequence {stored} is negative")))
        .and_then(|value| Seq::new(value).map_err(|error| StoreError::Corrupt(error.to_string())))
}

/// The other way, with the range checked again on the way in: a hand-edited or
/// future-written file must not smuggle a sequence a client cannot represent.
pub fn seq_from_row(row: &Row, index: usize) -> Result<Seq, StoreError> {
    let stored: i64 = row.get(index)?;
    u64::try_from(stored)
        .map_err(|_| StoreError::Corrupt(format!("sequence {stored} is negative")))
        .and_then(|value| Seq::new(value).map_err(|error| StoreError::Corrupt(error.to_string())))
}

/// An enum as the word the wire uses for it.
fn tag<T: Serialize>(value: &T) -> Result<String, StoreError> {
    serde_json::to_string(value)
        .map(|text| text.trim_matches('"').to_owned())
        .map_err(|error| StoreError::Corrupt(error.to_string()))
}

fn untag<T: DeserializeOwned>(text: String) -> Result<T, StoreError> {
    serde_json::from_str(&format!("\"{text}\""))
        .map_err(|error| StoreError::Corrupt(format!("{text} is not a value this build knows: {error}")))
}

/// A column that may be empty where the protocol says the field is optional.
fn untag_opt<T: DeserializeOwned>(text: Option<String>) -> Result<Option<T>, StoreError> {
    text.map(untag).transpose()
}

fn to_json<T: Serialize>(value: &T) -> Result<String, StoreError> {
    serde_json::to_string(value).map_err(|error| StoreError::Corrupt(error.to_string()))
}

fn from_json<T: DeserializeOwned>(text: Option<String>, what: &str) -> Result<T, StoreError> {
    let Some(text) = text else {
        return Err(StoreError::Corrupt(format!("{what} was missing")));
    };
    serde_json::from_str(&text).map_err(|error| StoreError::Corrupt(format!("{what} is unreadable: {error}")))
}

/* ------------------------------------------------------------------ threads ---- */

/* ----------------------------------------------------------------- projects ---- */

pub const PROJECT_COLUMNS: &str = "id, path, label";

/// Records which checkout a project is.
///
/// This row is not written through the event log, and that is deliberate. A
/// project is not something a client subscribes to and reconciles by sequence:
/// the sidebar groups by `projectId`, which travels on the thread row and *is*
/// in the log. What this table answers is a question only the daemon asks —
/// "where does this thread's Pi process start?" — and it has to survive a daemon
/// restart, which is why it is a row rather than something a GUI re-sends.
pub fn write_project(connection: &Connection, project: &Project) -> Result<(), StoreError> {
    connection.execute(
        "INSERT INTO projects(id, label, path, updated_at_ms) VALUES(?1, ?2, ?3, 0) \
         ON CONFLICT(id) DO UPDATE SET label=excluded.label, path=excluded.path",
        params![project.id, project.label, project.path],
    )?;
    Ok(())
}

/// Deletes one project's row and the script setting that names it. The threads in
/// it are not this function's to touch: they are retired through the event log,
/// like any other thread delete, so the sidebar hears about them the same way.
pub fn delete_project(connection: &Connection, project_id: &str) -> Result<(), StoreError> {
    connection.execute(
        "DELETE FROM projects WHERE id = ?1",
        params![project_id],
    )?;
    connection.execute(
        "DELETE FROM metadata WHERE key = ?1",
        params![format!("project_scripts/{project_id}")],
    )?;
    Ok(())
}

pub fn read_project(row: &Row) -> Result<Project, StoreError> {
    let path: Option<String> = row.get(1)?;
    Ok(Project {
        id: row.get(0)?,
        // A row created by `write_thread` before anyone named its checkout. The
        // protocol's `Project.path` is not optional, so the answer is the empty
        // string, which every caller reads as "this project has no path yet".
        path: path.unwrap_or_default(),
        label: row.get(2)?,
    })
}

/* ---------------------------------------------------------------- settings ---- */

/// The setting key for the Pi program the user named.
pub const PI_PROGRAM_KEY: &str = "pi_program";

/// The setting key for an agent's configured binary path.
///
/// Pi keeps its legacy `"pi_program"` key so existing stores and `--pi-binary`
/// seeds stay compatible without a migration.
pub fn agent_binary_key(agent: AgentKind) -> String {
    match agent {
        AgentKind::Pi => PI_PROGRAM_KEY.to_owned(),
        other => format!("agent_binary/{}", other.as_str()),
    }
}

/// The setting key for whether an agent is enabled.
///
/// Absent means enabled (the default for all adapted agents).
pub fn agent_enabled_key(agent: AgentKind) -> String {
    format!("agent_enabled/{}", agent.as_str())
}

/// The setting key for an agent's configured launch arguments.
///
/// The value is the argument list as a JSON array: an argument is a word the
/// daemon passes to the process untouched, so the store keeps the list rather
/// than one shell-quoted string that would have to be parsed back.
pub fn agent_args_key(agent: AgentKind) -> String {
    format!("agent_args/{}", agent.as_str())
}

/// Names the Pi program the daemon should start, or clears the setting.
///
/// Like `projects`, this is a direct write and not an event: no client reconciles
/// it by sequence, and it has to outlive the daemon that wrote it. It lives in
/// `metadata` rather than its own table because it is one string with no rows to
/// query — a second table for one key would be a place to forget a migration.
pub fn write_setting(
    connection: &Connection,
    key: &str,
    value: Option<&str>,
) -> Result<(), StoreError> {
    match value {
        Some(value) => connection.execute(
            "INSERT INTO metadata(key, value) VALUES(?1, ?2) \
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?,
        None => connection.execute("DELETE FROM metadata WHERE key = ?1", [key])?,
    };
    Ok(())
}

pub fn write_thread(connection: &Connection, thread: &ThreadShell) -> Result<(), StoreError> {
    // The row names its project, and a thread can be seen before the project was
    // ever described, so the project is created on the way with what is known.
    connection.execute(
        "INSERT INTO projects(id, label, path, updated_at_ms) VALUES(?1, ?1, NULL, ?2)
         ON CONFLICT(id) DO UPDATE SET updated_at_ms = MAX(excluded.updated_at_ms, updated_at_ms)",
        params![thread.project_id, thread.updated_at_ms],
    )?;
    if let Some(run) = &thread.run {
        write_run(connection, run)?;
    }
    connection.execute(
        "INSERT INTO threads(id, project_id, title, branch, worktree_path, session_file, session_id, \
             model_provider, model_id, model_name, thinking_level, status, run_id, \
             latest_message_id, latest_message_role, latest_message_text, latest_message_at_ms, \
             message_count, created_at_ms, updated_at_ms, settled_at_ms, unsettled_at_ms, \
             pinned_at_ms, archived_at_ms, deleted_at_ms, through_seq, agent, work_mode) \
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27,?28) \
         ON CONFLICT(id) DO UPDATE SET \
             project_id=excluded.project_id, title=excluded.title, branch=excluded.branch, \
             worktree_path=excluded.worktree_path, session_file=excluded.session_file, \
             session_id=excluded.session_id, model_provider=excluded.model_provider, \
             model_id=excluded.model_id, model_name=excluded.model_name, \
             thinking_level=excluded.thinking_level, status=excluded.status, run_id=excluded.run_id, \
             latest_message_id=excluded.latest_message_id, latest_message_role=excluded.latest_message_role, \
             latest_message_text=excluded.latest_message_text, latest_message_at_ms=excluded.latest_message_at_ms, \
             message_count=excluded.message_count, created_at_ms=excluded.created_at_ms, \
             updated_at_ms=excluded.updated_at_ms, settled_at_ms=excluded.settled_at_ms, \
             unsettled_at_ms=excluded.unsettled_at_ms, pinned_at_ms=excluded.pinned_at_ms, \
             archived_at_ms=excluded.archived_at_ms, deleted_at_ms=excluded.deleted_at_ms, \
             through_seq=excluded.through_seq, agent=excluded.agent, \
             work_mode=excluded.work_mode",
        params![
            thread.id,
            thread.project_id,
            thread.title,
            thread.branch,
            thread.worktree_path,
            thread.session_file,
            thread.session_id,
            thread.model.as_ref().map(|model| model.provider.clone()),
            thread.model.as_ref().map(|model| model.id.clone()),
            thread.model.as_ref().map(|model| model.name.clone()),
            thread.thinking_level,
            tag(&thread.status)?,
            thread.run.as_ref().map(|run| run.id.clone()),
            thread.latest_message.as_ref().map(|latest| latest.id.clone()),
            thread
                .latest_message
                .as_ref()
                .map(|latest| tag(&latest.role))
                .transpose()?,
            thread.latest_message.as_ref().map(|latest| latest.text.clone()),
            thread.latest_message.as_ref().and_then(|latest| latest.at_ms),
            i64::try_from(thread.message_count).unwrap_or(i64::MAX),
            thread.created_at_ms,
            thread.updated_at_ms,
            thread.settled_at_ms,
            thread.unsettled_at_ms,
            thread.pinned_at_ms,
            thread.archived_at_ms,
            thread.deleted_at_ms,
            seq_to_i64(thread.through_seq),
            thread.agent.as_str(),
            thread.work_mode.as_str(),
        ],
    )?;
    Ok(())
}

pub fn read_thread(row: &Row, connection: &Connection) -> Result<ThreadShell, StoreError> {
    let run_id: Option<String> = row.get(12)?;
    let run = match run_id {
        Some(run_id) => Some(read_run_by_id(connection, &run_id)?),
        None => None,
    };
    build_thread(row, run)
}

pub fn read_thread_joined(row: &Row) -> Result<ThreadShell, StoreError> {
    let run_id: Option<String> = row.get(12)?;
    let run = match run_id {
        Some(run_id) => {
            let joined_id: Option<String> = row.get(THREAD_JOIN_RUN_OFFSET)?;
            if joined_id.is_none() {
                return Err(StoreError::Corrupt(format!(
                    "a thread row points at run {run_id}, which is not there"
                )));
            }
            Some(read_run_at(row, THREAD_JOIN_RUN_OFFSET)?)
        }
        None => None,
    };
    build_thread(row, run)
}

fn build_thread(row: &Row, run: Option<Run>) -> Result<ThreadShell, StoreError> {
    let model = match (row.get::<_, Option<String>>(7)?, row.get::<_, Option<String>>(8)?) {
        (Some(provider), Some(id)) => Some(Model {
            provider,
            id,
            name: row.get::<_, Option<String>>(9)?.unwrap_or_default(),
        }),
        _ => None,
    };
    let latest = match row.get::<_, Option<String>>(13)? {
        Some(id) => Some(LatestMessage {
            id,
            role: untag(row.get::<_, String>(14)?)?,
            text: row.get(15)?,
            at_ms: row.get(16)?,
        }),
        None => None,
    };
    let count: i64 = row.get(17)?;
    Ok(ThreadShell {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        branch: row.get(3)?,
        worktree_path: row.get(4)?,
        session_file: row.get(5)?,
        session_id: row.get(6)?,
        model,
        thinking_level: row.get(10)?,
        status: untag(row.get::<_, String>(11)?)?,
        run,
        latest_message: latest,
        message_count: count.max(0) as u64,
        created_at_ms: row.get(18)?,
        updated_at_ms: row.get(19)?,
        settled_at_ms: row.get(20)?,
        unsettled_at_ms: row.get(21)?,
        pinned_at_ms: row.get(22)?,
        archived_at_ms: row.get(23)?,
        deleted_at_ms: row.get(24)?,
        through_seq: seq_from_row(row, 25)?,
        // A word this build does not know is a row a newer daemon wrote; reading
        // it as Pi would start the wrong agent on a thread, so it is refused.
        agent: AgentKind::from_stored(&row.get::<_, String>(26)?).ok_or_else(|| {
            StoreError::Corrupt("a thread names an agent this build does not know".to_owned())
        })?,
        // The work mode's ids belong to the agent, so any word is a mode: the
        // catalog that says which are real is the agent's, not the store's.
        work_mode: row.get::<_, String>(27)?,
    })
}

/* --------------------------------------------------------------------- jobs ---- */

pub fn write_job(connection: &Connection, job: &Job) -> Result<(), StoreError> {
    connection.execute(
        "INSERT INTO jobs(id, thread_id, label, kind, status, detail, output, started_at_ms, \
             completed_at_ms, through_seq) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) \
         ON CONFLICT(id) DO UPDATE SET thread_id=excluded.thread_id, label=excluded.label, \
             kind=excluded.kind, status=excluded.status, detail=excluded.detail, \
             output=excluded.output, started_at_ms=excluded.started_at_ms, \
             completed_at_ms=excluded.completed_at_ms, through_seq=excluded.through_seq",
        params![
            job.id,
            job.thread_id,
            job.label,
            job.kind,
            tag(&job.status)?,
            job.detail,
            job.output,
            job.started_at_ms,
            job.completed_at_ms,
            seq_to_i64(job.through_seq),
        ],
    )?;
    Ok(())
}

pub fn read_job(row: &Row) -> Result<Job, StoreError> {
    Ok(Job {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        label: row.get(2)?,
        kind: row.get(3)?,
        status: JobStatus::from_stored(&row.get::<_, String>(4)?).ok_or_else(|| {
            StoreError::Corrupt("a job names a status this build does not know".to_owned())
        })?,
        detail: row.get(5)?,
        output: row.get(6)?,
        started_at_ms: row.get(7)?,
        completed_at_ms: row.get(8)?,
        through_seq: seq_from_row(row, 9)?,
    })
}

/* -------------------------------------------------------------------- usage ---- */

/// One bucket's growth since its last reported value, and the baseline to keep.
/// A first report is all growth; a repeat or a lower value after a session reset
/// is none. An absent bucket keeps the old baseline, because a host omitting a
/// field in one snapshot does not mean its earlier count was never spent.
fn usage_channel(previous: Option<i64>, next: Option<u64>) -> (u64, Option<i64>) {
    match next {
        None => (0, previous),
        Some(next) => {
            let counted = previous.and_then(|value| u64::try_from(value).ok());
            let delta = match counted {
                Some(previous) if next > previous => next - previous,
                None => next,
                _ => 0,
            };
            let baseline = i64::try_from(next).unwrap_or(i64::MAX);
            (delta, Some(baseline))
        }
    }
}

pub fn write_usage(connection: &Connection, usage: &Usage, at_ms: i64) -> Result<(), StoreError> {
    // A record is one observed *increase* of the cumulative meter. Agents report
    // the same totals repeatedly (and context-only updates replace the row too),
    // so writing a ledger row for every replace would count a turn many times.
    let baseline = connection
        .query_row(
            "SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens \
             FROM usage_baselines WHERE thread_id = ?1",
            [&usage.thread_id],
            |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                ))
            },
        )
        .optional()?;
    let previous = baseline.unwrap_or((None, None, None, None));
    let (input, input_baseline) = usage_channel(previous.0, usage.input_tokens);
    let (output, output_baseline) = usage_channel(previous.1, usage.output_tokens);
    let (cache_read, cache_read_baseline) = usage_channel(previous.2, usage.cache_read_tokens);
    let (cache_write, cache_write_baseline) = usage_channel(previous.3, usage.cache_write_tokens);
    connection.execute(
        "INSERT INTO usage_baselines(thread_id, input_tokens, output_tokens, cache_read_tokens, \
             cache_write_tokens) VALUES(?1,?2,?3,?4,?5) \
         ON CONFLICT(thread_id) DO UPDATE SET input_tokens=excluded.input_tokens, \
             output_tokens=excluded.output_tokens, cache_read_tokens=excluded.cache_read_tokens, \
             cache_write_tokens=excluded.cache_write_tokens",
        params![
            usage.thread_id,
            input_baseline,
            output_baseline,
            cache_read_baseline,
            cache_write_baseline,
        ],
    )?;
    if input + output + cache_read + cache_write > 0 {
        // The thread row carries the model when this report was committed; a
        // model is a fact about the turn, not something a later pick may rewrite.
        let model = connection
            .query_row(
                "SELECT model_provider, model_id FROM threads WHERE id = ?1",
                [&usage.thread_id],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                    ))
                },
            )
            .optional()?;
        if let Some((provider, model_id)) = model {
            let count = |value: u64| i64::try_from(value).unwrap_or(i64::MAX);
            connection.execute(
                "INSERT INTO usage_records(thread_id, at_ms, model_provider, model_id, \
                     input_tokens, output_tokens, cache_read_tokens, cache_write_tokens) \
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                params![
                    usage.thread_id,
                    at_ms,
                    provider,
                    model_id,
                    count(input),
                    count(output),
                    count(cache_read),
                    count(cache_write),
                ],
            )?;
        }
    }
    connection.execute(
        "INSERT INTO usages(thread_id, context_used, context_size, input_tokens, output_tokens, \
             cache_read_tokens, cache_write_tokens, through_seq) \
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8) \
         ON CONFLICT(thread_id) DO UPDATE SET context_used=excluded.context_used, \
             context_size=excluded.context_size, input_tokens=excluded.input_tokens, \
             output_tokens=excluded.output_tokens, cache_read_tokens=excluded.cache_read_tokens, \
             cache_write_tokens=excluded.cache_write_tokens, through_seq=excluded.through_seq",
        params![
            usage.thread_id,
            usage.context_used.map(|value| value as i64),
            usage.context_size.map(|value| value as i64),
            usage.input_tokens.map(|value| value as i64),
            usage.output_tokens.map(|value| value as i64),
            usage.cache_read_tokens.map(|value| value as i64),
            usage.cache_write_tokens.map(|value| value as i64),
            seq_to_i64(usage.through_seq),
        ],
    )?;
    Ok(())
}

pub fn read_usage(row: &Row) -> Result<Usage, StoreError> {
    read_usage_at(row, 0)
}

pub fn read_usage_at(row: &Row, offset: usize) -> Result<Usage, StoreError> {
    let count = |index: usize| -> Result<Option<u64>, StoreError> {
        let value: Option<i64> = row.get(offset + index)?;
        Ok(value.and_then(|value| u64::try_from(value).ok()))
    };
    Ok(Usage {
        thread_id: row.get(offset)?,
        context_used: count(1)?,
        context_size: count(2)?,
        input_tokens: count(3)?,
        output_tokens: count(4)?,
        cache_read_tokens: count(5)?,
        cache_write_tokens: count(6)?,
        through_seq: seq_from_row(row, offset + 7)?,
    })
}

/* -------------------------------------------------------------------- todos ---- */

pub fn write_todos(connection: &Connection, todos: &TodoList) -> Result<(), StoreError> {
    connection.execute(
        "UPDATE threads SET todos_json = ?1 WHERE id = ?2",
        params![to_json(todos)?, todos.thread_id],
    )?;
    Ok(())
}

pub fn read_todos(row: &Row) -> Result<TodoList, StoreError> {
    from_json(row.get(0)?, "a thread's todo list")
}

/* --------------------------------------------------------------------- runs ---- */

pub fn write_run(connection: &Connection, run: &Run) -> Result<(), StoreError> {
    connection.execute(
        "INSERT INTO runs(id, thread_id, status, requested_at_ms, started_at_ms, completed_at_ms, \
             outcome_unknown) VALUES(?1,?2,?3,?4,?5,?6,?7) \
         ON CONFLICT(id) DO UPDATE SET status=excluded.status, \
             requested_at_ms=excluded.requested_at_ms, started_at_ms=excluded.started_at_ms, \
             completed_at_ms=excluded.completed_at_ms, outcome_unknown=excluded.outcome_unknown",
        params![
            run.id,
            run.thread_id,
            tag(&run.status)?,
            run.requested_at_ms,
            run.started_at_ms,
            run.completed_at_ms,
            run.outcome_unknown as i64,
        ],
    )?;
    Ok(())
}

pub fn read_run_by_id(connection: &Connection, run_id: &str) -> Result<Run, StoreError> {
    let run = one(connection, &format!("SELECT {RUN_COLUMNS} FROM runs WHERE id = ?1"), [run_id], read_run)?
        .ok_or_else(|| StoreError::Corrupt(format!("a thread row points at run {run_id}, which is not there")))?;
    Ok(run)
}

pub fn read_run(row: &Row) -> Result<Run, StoreError> {
    read_run_at(row, 0)
}

pub fn read_run_at(row: &Row, offset: usize) -> Result<Run, StoreError> {
    Ok(Run {
        id: row.get(offset)?,
        thread_id: row.get(offset + 1)?,
        status: untag(row.get::<_, String>(offset + 2)?)?,
        requested_at_ms: row.get(offset + 3)?,
        started_at_ms: row.get(offset + 4)?,
        completed_at_ms: row.get(offset + 5)?,
        outcome_unknown: row.get::<_, i64>(offset + 6)? != 0,
    })
}

/* ---------------------------------------------------------------- runtimes ---- */

pub fn write_runtime(connection: &Connection, runtime: &Runtime) -> Result<(), StoreError> {
    connection.execute(
        "INSERT INTO runtimes(id, thread_id, state, epoch, started_at_ms, last_error, dialog_json, \
         through_seq) \
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8) \
         ON CONFLICT(id) DO UPDATE SET thread_id=excluded.thread_id, state=excluded.state, \
             epoch=excluded.epoch, started_at_ms=excluded.started_at_ms, \
             last_error=excluded.last_error, dialog_json=excluded.dialog_json, \
             through_seq=excluded.through_seq",
        params![
            runtime.id,
            runtime.thread_id,
            tag(&runtime.state)?,
            runtime.epoch,
            runtime.started_at_ms,
            runtime.last_error,
            // The question as a unit: nothing queries one field of it on its own,
            // and a dialog is either being asked or it is not.
            runtime
                .dialog
                .as_ref()
                .map(to_json)
                .transpose()?,
            seq_to_i64(runtime.through_seq),
        ],
    )?;
    Ok(())
}

pub fn read_runtime(row: &Row) -> Result<Runtime, StoreError> {
    Ok(Runtime {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        state: untag(row.get::<_, String>(2)?)?,
        epoch: row.get(3)?,
        started_at_ms: row.get(4)?,
        last_error: row.get(5)?,
        dialog: row
            .get::<_, Option<String>>(6)?
            .map(|text| from_json(Some(text), "runtime dialog"))
            .transpose()?,
        through_seq: seq_from_row(row, 7)?,
    })
}

/* ---------------------------------------------------------------- messages ---- */

pub fn write_message(connection: &Connection, message: &Message) -> Result<(), StoreError> {
    let rowid: i64 = connection.query_row(
        "INSERT INTO messages(id, thread_id, run_id, role, content_json, thinking_json, at_ms, \
             intent, stop_reason, output_tokens, duration_ms, streaming, through_seq) \
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13) \
         ON CONFLICT(id) DO UPDATE SET thread_id=excluded.thread_id, run_id=excluded.run_id, \
             role=excluded.role, content_json=excluded.content_json, \
             thinking_json=excluded.thinking_json, at_ms=excluded.at_ms, intent=excluded.intent, \
             stop_reason=excluded.stop_reason, output_tokens=excluded.output_tokens, \
             duration_ms=excluded.duration_ms, streaming=excluded.streaming, \
             through_seq=excluded.through_seq
         RETURNING rowid",
        params![
            message.id,
            message.thread_id,
            message.run_id,
            tag(&message.role)?,
            to_json(&message.content)?,
            to_json(&message.thinking)?,
            message.at_ms,
            message
                .intent
                .as_ref()
                .map(tag)
                .transpose()?,
            message.stop_reason,
            message.output_tokens.map(|value| value as i64),
            message.duration_ms.map(|value| value as i64),
            i64::from(message.streaming),
            seq_to_i64(message.through_seq),
        ],
        |row| row.get(0),
    )?;
    if !message.streaming {
        crate::message_search::update(connection, rowid, &message.content)?;
    }
    Ok(())
}

pub fn read_message(row: &Row) -> Result<Message, StoreError> {
    let intent: Option<String> = row.get(7)?;
    Ok(Message {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        run_id: row.get(2)?,
        role: untag(row.get::<_, String>(3)?)?,
        content: from_json(row.get(4)?, "a message body")?,
        thinking: from_json(row.get(5)?, "a message's thoughts")?,
        at_ms: row.get(6)?,
        intent: untag_opt(intent)?,
        stop_reason: row.get(8)?,
        output_tokens: row
            .get::<_, Option<i64>>(9)?
            .and_then(|value| u64::try_from(value).ok()),
        duration_ms: row
            .get::<_, Option<i64>>(10)?
            .and_then(|value| u64::try_from(value).ok()),
        streaming: row.get::<_, i64>(11)? != 0,
        through_seq: seq_from_row(row, 12)?,
    })
}

/* ------------------------------------------------------------------- calls ---- */

pub fn write_call(connection: &Connection, call: &Call) -> Result<(), StoreError> {
    connection.execute(
        "INSERT INTO calls(id, thread_id, message_id, name, arguments_json, state, output, \
             details_json, started_at_ms, ended_at_ms, through_seq) \
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) \
         ON CONFLICT(id) DO UPDATE SET thread_id=excluded.thread_id, \
             message_id=excluded.message_id, name=excluded.name, \
             arguments_json=excluded.arguments_json, state=excluded.state, output=excluded.output, \
             details_json=excluded.details_json, \
             started_at_ms=excluded.started_at_ms, ended_at_ms=excluded.ended_at_ms, \
             through_seq=excluded.through_seq",
        params![
            call.id,
            call.thread_id,
            call.message_id,
            call.name,
            call.arguments.as_ref().map(to_json).transpose()?,
            tag(&call.state)?,
            call.output,
            call.details.as_ref().map(to_json).transpose()?,
            call.started_at_ms,
            call.ended_at_ms,
            seq_to_i64(call.through_seq),
        ],
    )?;
    Ok(())
}

pub fn read_call(row: &Row) -> Result<Call, StoreError> {
    let arguments: Option<String> = row.get(4)?;
    let details: Option<String> = row.get(7)?;
    Ok(Call {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        message_id: row.get(2)?,
        name: row.get(3)?,
        arguments: arguments
            .map(|text| from_json(Some(text), "a tool call's arguments"))
            .transpose()?,
        state: untag(row.get::<_, String>(5)?)?,
        output: row.get(6)?,
        details: details
            .map(|text| from_json(Some(text), "a tool call's details"))
            .transpose()?,
        started_at_ms: row.get(8)?,
        ended_at_ms: row.get(9)?,
        through_seq: seq_from_row(row, 10)?,
    })
}

/* ------------------------------------------------------------------ queues ---- */

pub fn write_queue(connection: &Connection, queue: &Queue) -> Result<(), StoreError> {
    // The queue itself is recorded even when it is empty, so "nothing queued" is
    // an answer rather than an absence the reader has to guess at.
    connection.execute(
        "INSERT INTO queues(thread_id, through_seq) VALUES(?1, ?2) \
         ON CONFLICT(thread_id) DO UPDATE SET through_seq = excluded.through_seq",
        params![queue.thread_id, seq_to_i64(queue.through_seq)],
    )?;
    connection.execute(
        "DELETE FROM queue_items WHERE thread_id = ?1",
        [&queue.thread_id],
    )?;
    for (kind, items) in [("steering", &queue.steering), ("followUp", &queue.follow_up)] {
        for (position, item) in items.iter().enumerate() {
            connection.execute(
                "INSERT INTO queue_items(thread_id, kind, position, id, text, prompt_text, files_json, through_seq) \
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                params![
                    queue.thread_id,
                    kind,
                    position as i64,
                    item.id,
                    item.text,
                    if item.prompt_text.is_empty() { None } else { Some(&item.prompt_text) },
                    serde_json::to_string(&item.files).expect("queue files are JSON"),
                    seq_to_i64(queue.through_seq),
                ],
            )?;
        }
    }
    Ok(())
}

pub fn read_queue(connection: &Connection, thread_id: &str) -> Result<Option<Queue>, StoreError> {
    let stored: Option<i64> = connection
        .query_row(
            "SELECT through_seq FROM queues WHERE thread_id = ?1",
            [thread_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(stored) = stored else {
        // A thread whose queue has never been reported has no answer yet.
        return Ok(None);
    };
    let through_seq = seq_of(stored)?;
    let mut steering = Vec::new();
    let mut follow_up = Vec::new();
    let mut statement = connection.prepare(
        "SELECT kind, id, text, prompt_text, files_json FROM queue_items WHERE thread_id = ?1 ORDER BY kind, position",
    )?;
    let mut rows = statement.query([thread_id])?;
    while let Some(row) = rows.next()? {
        let kind: String = row.get(0)?;
        let text: String = row.get(2)?;
        let prompt_text: Option<String> = row.get(3)?;
        let files: Option<String> = row.get(4)?;
        let item = QueuedPrompt {
            id: row.get(1)?,
            text,
            prompt_text: prompt_text.unwrap_or_default(),
            files: files
                .as_deref()
                .and_then(|json| serde_json::from_str::<Vec<StoredFile>>(json).ok())
                .unwrap_or_default(),
        };
        match kind.as_str() {
            "steering" => steering.push(item),
            _ => follow_up.push(item),
        }
    }
    Ok(Some(Queue {
        thread_id: thread_id.to_owned(),
        steering,
        follow_up,
        through_seq,
    }))
}

/* ----------------------------------------------------------------- receipts ---- */

/* ---------------------------------------------------------- worktree setups ---- */

pub fn write_setup(connection: &Connection, setup: &WorktreeSetup) -> Result<(), StoreError> {
    connection.execute(
        "INSERT INTO worktree_setups(thread_id, sequence, phase, started_at_ms, ended_at_ms, \
             branch, base_ref, worktree_path, stages_json, error, through_seq) \
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) \
         ON CONFLICT(thread_id) DO UPDATE SET sequence=excluded.sequence, phase=excluded.phase, \
             started_at_ms=excluded.started_at_ms, ended_at_ms=excluded.ended_at_ms, \
             branch=excluded.branch, base_ref=excluded.base_ref, \
             worktree_path=excluded.worktree_path, stages_json=excluded.stages_json, \
             error=excluded.error, through_seq=excluded.through_seq",
        params![
            setup.thread_id,
            i64::try_from(setup.sequence).unwrap_or(i64::MAX),
            tag(&setup.phase)?,
            setup.started_at_ms,
            setup.ended_at_ms,
            setup.branch,
            setup.base_ref,
            setup.worktree_path,
            to_json(&setup.stages)?,
            setup.error,
            seq_to_i64(setup.through_seq),
        ],
    )?;
    Ok(())
}

pub fn read_setup(row: &Row) -> Result<WorktreeSetup, StoreError> {
    let sequence: i64 = row.get(1)?;
    Ok(WorktreeSetup {
        thread_id: row.get(0)?,
        sequence: u64::try_from(sequence)
            .map_err(|_| StoreError::Corrupt(format!("setup sequence {sequence} is negative")))?,
        phase: untag(row.get::<_, String>(2)?)?,
        started_at_ms: row.get(3)?,
        ended_at_ms: row.get(4)?,
        branch: row.get(5)?,
        base_ref: row.get(6)?,
        worktree_path: row.get(7)?,
        stages: from_json(row.get(8)?, "worktree setup stages")?,
        error: row.get(9)?,
        through_seq: seq_from_row(row, 10)?,
    })
}

/// A receipt as stored. The payload is kept so a repeat can be recognised; it is
/// never sent to a client.
pub struct StoredReceipt {
    pub command_id: String,
    pub thread_id: Option<String>,
    pub method: String,
    pub state: String,
    pub fingerprint: String,
    pub payload: Option<Value>,
    pub response: Option<Value>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

pub fn read_receipt(
    connection: &Connection,
    command_id: &str,
) -> Result<Option<StoredReceipt>, StoreError> {
    let mut statement = connection.prepare(
        "SELECT command_id, thread_id, method, state, fingerprint, payload_json, response_json, \
         created_at_ms, updated_at_ms FROM command_receipts WHERE command_id = ?1",
    )?;
    let mut rows = statement.query([command_id])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let payload: Option<String> = row.get(5)?;
    let response: Option<String> = row.get(6)?;
    Ok(Some(StoredReceipt {
        command_id: row.get(0)?,
        thread_id: row.get(1)?,
        method: row.get(2)?,
        state: row.get(3)?,
        fingerprint: row.get(4)?,
        payload: payload
            .map(|text| serde_json::from_str(&text))
            .transpose()
            .map_err(|error| StoreError::Corrupt(error.to_string()))?,
        response: response
            .map(|text| serde_json::from_str(&text))
            .transpose()
            .map_err(|error| StoreError::Corrupt(error.to_string()))?,
        created_at_ms: row.get(7)?,
        updated_at_ms: row.get(8)?,
    }))
}

pub fn write_receipt(connection: &Connection, receipt: &StoredReceipt) -> Result<(), StoreError> {
    connection.execute(
        "INSERT INTO command_receipts(command_id, thread_id, method, state, fingerprint, \
             payload_json, response_json, created_at_ms, updated_at_ms) \
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9) \
         ON CONFLICT(command_id) DO UPDATE SET state=excluded.state, \
             response_json=excluded.response_json, updated_at_ms=excluded.updated_at_ms",
        params![
            receipt.command_id,
            receipt.thread_id,
            receipt.method,
            receipt.state,
            receipt.fingerprint,
            receipt
                .payload
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            receipt
                .response
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            receipt.created_at_ms,
            receipt.updated_at_ms,
        ],
    )?;
    Ok(())
}

/* ------------------------------------------------------------------ exports ---- */

/// The spellings the store uses for the states a run can be in while it is still
/// going. Startup recovery looks for exactly these.
pub fn open_run_statuses() -> Result<Vec<String>, StoreError> {
    [
        RunStatus::Preparing,
        RunStatus::Queued,
        RunStatus::Starting,
        RunStatus::Running,
        RunStatus::Waiting,
    ]
    .iter()
    .map(tag)
    .collect()
}
