//! The store: the event log, the entity projections, and the command receipts.
//!
//! This is the piece that makes the daemon's memory outlast a window. Everything
//! the projector produces lands here, and everything a client sees is read back
//! out of here — which is what lets a reconnecting GUI get the same rows a GUI
//! that never disconnected still holds.
//!
//! Four rules shape the design:
//!
//! * **One writer.** Every statement, read or write, runs on a single dedicated
//!   thread. Writes are therefore serialised by construction, and no synchronous
//!   SQL can ever run on a UI thread or an async worker by accident. Callers that
//!   are themselves async must call through a blocking context (T5 does).
//! * **The projections hold durable state.** An append writes the event and
//!   updates the entity rows in one transaction. If either fails, neither
//!   happened, and nothing was published.
//! * **Nothing is published before it is committed.** [`Store::append`] returns
//!   the events it committed; a rolled-back append returns nothing, and a
//!   subscriber sees only events that were committed.
//! * **Replay is bounded.** Older events are pruned without changing the
//!   transcript. A cursor predating a prune takes a snapshot.
//!
//! What is deliberately *not* here: subscriptions, coalescing and network sends
//! (T5), the Pi runtime (T4), and the daemon's own lifecycle (T4/T5). The store
//! does not know who is listening — [`Store::set_listener`] is a post-commit
//! notification, not a subscription.

pub mod blobs;
mod error;
mod maintenance;
mod read;
mod rows;
mod schema;
mod sources;
mod subscription;
mod worker;
mod write;

pub use error::StoreError;
pub use read::Delta;
pub use subscription::InitialView;
pub use write::{Append, Appended, Claim, Source};

use nexo_proto::PROTOCOL_VERSION;
use nexo_proto::entities::{
    AgentKind, IdCounters, Message, Project, Queue, Runtime, StoreId, StoreInfo, ThreadShell,
    Usage, UsageRecord, WorktreeSetup,
};
use std::collections::BTreeMap;
use nexo_proto::events::ThreadEvent;
use nexo_proto::pages::{PageRequest, ThreadPage, TranscriptPage};
use nexo_proto::seq::Seq;
use nexo_proto::subscribe::{Scope, Snapshot};
use std::path::{Path, PathBuf};
mod message_search;
use std::sync::{Arc, Mutex};
use worker::{DbWorker, ReadPool};

/// Who hears about a commit.
pub type CommitListener = Arc<dyn Fn(&[ThreadEvent]) + Send + Sync>;

/// The metadata key that records the one-time move of inline call images out of
/// the rows and the log (see [`blobs`]).
const INLINE_IMAGES_EXTRACTED: &str = "inline_images_extracted";

/// Where the store keeps itself, and what it should call itself.
pub struct StoreOptions<'a> {
    /// The daemon's state directory. The database is `store.db` inside it.
    pub state_dir: &'a Path,
    /// Reported to clients so a mismatched build is visible rather than guessed.
    pub daemon_version: &'a str,
}

/// The event log and the projections over it.
///
/// Cloning is not supported; share it behind an `Arc`. Dropping it closes the
/// database and joins the writer thread.
pub struct Store {
    worker: DbWorker,
    read_pool: ReadPool,
    state_path: PathBuf,
    /// The daemon's state directory, where a call's images live beside the thread
    /// they belong to (see [`blobs`]).
    state_dir: PathBuf,
    store_id: StoreId,
    daemon_version: String,
    listener: Arc<Mutex<Option<CommitListener>>>,
    message_search: Mutex<()>,
}

impl Store {
    /// Opens (creating if necessary) the store in `options.state_dir`.
    ///
    /// A failed migration is an error, not a reset: the file is left exactly as it
    /// was, and no empty database is created to hide the failure.
    pub fn open(options: &StoreOptions<'_>) -> Result<Store, StoreError> {
        std::fs::create_dir_all(options.state_dir)
            .map_err(|error| StoreError::Io(options.state_dir.display().to_string(), error))?;
        let path = options.state_dir.join("store.db");
        let worker = DbWorker::open(&path)?;
        let state_dir = options.state_dir.to_path_buf();
        let backfill = state_dir.clone();
        let store_id = worker.call(move |conn| {
            schema::migrate(conn)?;
            let store_id = schema::ensure_store_id(conn)?;
            // A store written before call images lived beside the thread still holds
            // them inline, in its rows and in its log. Moving them out is a one-time
            // pass, recorded so a later start does not scan for nothing; the write
            // path keeps new rows free of them.
            if read::setting(conn, INLINE_IMAGES_EXTRACTED)?.is_none() {
                let transaction = conn.unchecked_transaction()?;
                blobs::extract_inline_everywhere(&transaction, &backfill)?;
                rows::write_setting(&transaction, INLINE_IMAGES_EXTRACTED, Some("1"))?;
                transaction.commit()?;
            }
            Ok(store_id)
        })?;
        let read_pool = ReadPool::new(path.clone());
        Ok(Store {
            worker,
            read_pool,
            state_path: path,
            state_dir,
            store_id,
            daemon_version: options.daemon_version.to_owned(),
            listener: Arc::new(Mutex::new(None)),
            message_search: Mutex::new(()),
        })
    }

    /// Says who to tell after a commit. Set once at startup, before anything is
    /// appended; a store with no listener simply keeps its events to itself, which
    /// is what the tests and any other embedder want.
    pub fn set_listener(&self, listener: CommitListener) {
        *self.listener.lock().expect("listener lock") = Some(listener);
    }

    /// The listener slot, cloned into the writer's closure so a notification
    /// happens *inside* the writer thread right after its commit. Notifying on the
    /// caller's thread instead would let two concurrent appends announce
    /// themselves out of commit order, and a subscriber coalescing by "last one
    /// seen" would then keep the older state.
    fn listener_slot(&self) -> Arc<Mutex<Option<CommitListener>>> {
        Arc::clone(&self.listener)
    }

    /// The database file, for diagnostics and tests.
    pub fn path(&self) -> &Path {
        &self.state_path
    }

    /// The identity of this store. It never changes for a given file: a client
    /// that sees a different id knows the store underneath it was replaced.
    pub fn store_id(&self) -> StoreId {
        self.store_id.clone()
    }

    /// What a client is told about the store. `newest_seq` is read live, so a
    /// caller never publishes a stale position.
    pub fn info(&self) -> Result<StoreInfo, StoreError> {
        let newest_seq = self.worker.call(read::newest_seq)?;
        Ok(StoreInfo {
            store_id: self.store_id.clone(),
            protocol_version: PROTOCOL_VERSION,
            daemon_version: self.daemon_version.clone(),
            newest_seq,
        })
    }

    /// The highest sequence committed so far.
    pub fn newest_seq(&self) -> Result<Seq, StoreError> {
        self.worker.call(read::newest_seq)
    }

    /// The oldest surviving event, for diagnostics.
    pub fn oldest_seq(&self, thread_id: Option<&str>) -> Result<Seq, StoreError> {
        let thread_id = thread_id.map(str::to_owned);
        self.worker
            .call(move |conn| read::oldest_seq(conn, thread_id.as_deref()))
    }

    /// A page of sidebar rows.
    pub fn thread_page(&self, request: PageRequest) -> Result<ThreadPage, StoreError> {
        self.worker
            .call(move |conn| read::thread_page(conn, &request))
    }

    /// A page of one thread's transcript, with the calls its messages asked for.
    pub fn transcript_page(
        &self,
        thread_id: &str,
        request: PageRequest,
    ) -> Result<TranscriptPage, StoreError> {
        let thread_id = thread_id.to_owned();
        self.worker
            .call(move |conn| read::transcript_page(conn, &thread_id, &request))
    }

    /// Events after a cursor, bounded by count and bytes. The second value says
    /// whether a bound cut the batch short, which is what turns a resume into a
    /// resync.
    pub fn events_after(
        &self,
        scope: &Scope,
        after: Seq,
        limit: usize,
        max_bytes: usize,
    ) -> Result<(Vec<ThreadEvent>, bool), StoreError> {
        let scope = scope.clone();
        self.worker
            .call(move |conn| read::events_after(conn, &scope, after, limit, max_bytes))
    }

    /// The entities that changed between two positions, each as it stood at the
    /// later one.
    pub fn delta(
        &self,
        thread_id: &str,
        from: Seq,
        through: Seq,
        max_entities: usize,
        max_bytes: usize,
    ) -> Result<Delta, StoreError> {
        let thread_id = thread_id.to_owned();
        self.worker
            .call(move |conn| read::delta(conn, &thread_id, from, through, max_entities, max_bytes))
    }

    /// A snapshot of one scope, read inside one transaction so that every
    /// `through_seq` in it names the same position. A subscription that resumes
    /// from that position cannot lose an update and cannot see one twice.
    pub fn snapshot(&self, subscription_id: &str, scope: &Scope) -> Result<Snapshot, StoreError> {
        let subscription_id = subscription_id.to_owned();
        let scope = scope.clone();
        let store_id = self.store_id.clone();
        self.worker.call(move |connection| {
            let transaction = connection.unchecked_transaction()?;
            let snapshot = read::snapshot(&transaction, &subscription_id, &scope, &store_id)?;
            transaction.commit()?;
            Ok(snapshot)
        })
    }

    pub fn thread_page_in_project(
        &self,
        request: PageRequest,
        project: Option<String>,
    ) -> Result<ThreadPage, StoreError> {
        self.worker.call(move |connection| {
            read::thread_page_in_project(connection, &request, project.as_deref())
        })
    }

    /// Every thread row, for a daemon that is starting up and needs its
    /// projection back in memory.
    pub fn threads(&self) -> Result<Vec<ThreadShell>, StoreError> {
        self.worker.call(read::all_threads)
    }

    /// Every live thread with its projector counters and latest usage, loaded
    /// in a single query for daemon startup hydration.
    pub fn hydrate_threads(&self) -> Result<Vec<(ThreadShell, IdCounters, Option<Usage>)>, StoreError> {
        self.worker.call(read::hydrate_threads)
    }

    /// Returns another live thread id that points at `worktree_path`, if any.
    pub fn other_thread_on_worktree(
        &self,
        exclude_thread_id: &str,
        worktree_path: &str,
    ) -> Result<Option<String>, StoreError> {
        let exclude_thread_id = exclude_thread_id.to_owned();
        let worktree_path = worktree_path.to_owned();
        self.worker
            .call(move |conn| read::other_thread_on_worktree(conn, &exclude_thread_id, &worktree_path))
    }

    pub fn thread(&self, thread_id: &str) -> Result<Option<ThreadShell>, StoreError> {
        let thread_id = thread_id.to_owned();
        self.worker
            .call(move |conn| read::thread_by_id(conn, &thread_id))
    }

    pub fn message(&self, message_id: &str) -> Result<Option<Message>, StoreError> {
        let message_id = message_id.to_owned();
        self.worker
            .call(move |conn| read::message_by_id(conn, &message_id))
    }

    pub fn runtime(&self, thread_id: &str) -> Result<Option<Runtime>, StoreError> {
        let thread_id = thread_id.to_owned();
        self.worker
            .call(move |conn| read::read_runtime(conn, &thread_id))
    }

    pub fn queue(&self, thread_id: &str) -> Result<Option<Queue>, StoreError> {
        let thread_id = thread_id.to_owned();
        self.worker
            .call(move |conn| read::read_queue(conn, &thread_id))
    }

    /// The worktree setup a thread has in flight, or the last one it finished.
    pub fn usage(&self, thread_id: &str) -> Result<Option<Usage>, StoreError> {
        let thread_id = thread_id.to_owned();
        self.worker
            .call(move |conn| read::read_usage(conn, &thread_id))
    }

    /// The recorded usage increases, oldest first, optionally limited to a time
    /// range in daemon milliseconds. A projection read like the meter: it folds
    /// no log and never changes the store.
    pub fn usage_records(
        &self,
        since_ms: Option<i64>,
        until_ms: Option<i64>,
    ) -> Result<Vec<UsageRecord>, StoreError> {
        self.worker
            .call(move |conn| read::read_usage_records(conn, since_ms, until_ms))
    }

    pub fn setup(&self, thread_id: &str) -> Result<Option<WorktreeSetup>, StoreError> {
        let thread_id = thread_id.to_owned();
        self.worker
            .call(move |conn| read::read_setup(conn, &thread_id))
    }

    /// Says which checkout a project is.
    ///
    /// A direct write rather than an event: the daemon is the only reader of this
    /// row, and a client that groups threads by `projectId` already gets that
    /// from the thread row in the log. See [`rows::write_project`].
    pub fn register_project(&self, project: &Project) -> Result<(), StoreError> {
        let project = project.clone();
        self.worker
            .call(move |conn| rows::write_project(conn, &project))
    }

    /// Path is the identity; a human label (including duplicate folder names)
    /// never chooses or overwrites an existing project's id.
    pub fn resolve_project(
        &self,
        path: &str,
        label: &str,
        requested_id: Option<&str>,
    ) -> Result<Project, StoreError> {
        let path = path.to_owned();
        let label = label.to_owned();
        let requested_id = requested_id.map(str::to_owned);
        self.worker.call(move |connection| {
            use rusqlite::OptionalExtension;
            let transaction = connection.unchecked_transaction()?;
            let existing: Option<String> = transaction
                .query_row(
                    "SELECT id FROM projects WHERE path = ?1 ORDER BY id LIMIT 1",
                    [&path],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(id) = existing {
                return read::read_project(&transaction, &id)?.ok_or(StoreError::Closed);
            }
            let id = requested_id.unwrap_or_else(|| format!("p{}", uuid::Uuid::new_v4()));
            if read::read_project(&transaction, &id)?.is_some() {
                return Err(StoreError::Conflict(format!(
                    "project {id} already names another directory"
                )));
            }
            let project = Project { id, path, label };
            rows::write_project(&transaction, &project)?;
            transaction.commit()?;
            Ok(project)
        })
    }

    /// Every project the store knows, with the checkout path each one names.
    pub fn projects(&self) -> Result<Vec<Project>, StoreError> {
        self.worker.call(read::all_projects)
    }

    /// The checkout one project names, or `None` when only a thread has ever
    /// mentioned it.
    pub fn project(&self, project_id: &str) -> Result<Option<Project>, StoreError> {
        let project_id = project_id.to_owned();
        self.worker
            .call(move |conn| read::read_project(conn, &project_id))
    }

    /// The live threads a project has, newest first. A deleted thread is not
    /// among them and is not retired again.
    pub fn threads_in_project(&self, project_id: &str) -> Result<Vec<ThreadShell>, StoreError> {
        let project_id = project_id.to_owned();
        self.worker
            .call(move |conn| read::all_threads_in_project(conn, &project_id))
    }

    /// Deletes one project's row and the script setting that names it. The
    /// threads it had are the caller's to retire: they go through the event log
    /// like any other thread delete.
    pub fn delete_project(&self, project_id: &str) -> Result<(), StoreError> {
        let project_id = project_id.to_owned();
        self.worker
            .call(move |conn| rows::delete_project(conn, &project_id))
    }

    pub fn project_scripts(&self, project_id: &str) -> Result<nexo_proto::project_scripts::ProjectScripts, StoreError> {
        let key = format!("project_scripts/{project_id}");
        self.worker.call(move |conn| read::project_scripts(conn, &key))
    }

    pub fn save_project_scripts(
        &self,
        project_id: &str,
        mut scripts: nexo_proto::project_scripts::ProjectScripts,
    ) -> Result<nexo_proto::project_scripts::ProjectScripts, StoreError> {
        let key = format!("project_scripts/{project_id}");
        self.worker.call(move |conn| {
            if read::project_scripts(conn, &key)?.revision != scripts.revision {
                return Err(StoreError::Conflict("Project scripts have changed. Reload them before saving.".into()));
            }
            scripts.revision = scripts.revision.checked_add(1)
                .ok_or_else(|| StoreError::Conflict("project script revision overflow".into()))?;
            rows::write_setting(conn, &key, Some(&serde_json::to_string(&scripts)?))?;
            Ok(scripts)
        })
    }

    /// Names (or clears) the Pi program the daemon starts.
    pub fn set_pi_program(&self, program: Option<&str>) -> Result<(), StoreError> {
        self.set_agent_binary(AgentKind::Pi, program)
    }

    /// The Pi program the user named, or `None` when the setting is empty.
    pub fn pi_program(&self) -> Result<Option<String>, StoreError> {
        self.agent_binary(AgentKind::Pi)
    }

    /// Names (or clears) the binary path for one adapted agent.
    pub fn set_agent_binary(
        &self,
        agent: AgentKind,
        program: Option<&str>,
    ) -> Result<(), StoreError> {
        let key = rows::agent_binary_key(agent);
        let program = program.map(str::to_owned);
        self.worker
            .call(move |conn| rows::write_setting(conn, &key, program.as_deref()))
    }

    /// The binary path configured for one adapted agent, or `None` when unset.
    pub fn agent_binary(&self, agent: AgentKind) -> Result<Option<String>, StoreError> {
        let key = rows::agent_binary_key(agent);
        self.worker.call(move |conn| read::setting(conn, &key))
    }

    /// Every configured agent binary path, keyed by `AgentKind::as_str()`.
    pub fn all_agent_binaries(&self) -> Result<BTreeMap<String, String>, StoreError> {
        self.worker.call(|conn| {
            let mut map = BTreeMap::new();
            for agent in AgentKind::ALL {
                let key = rows::agent_binary_key(agent);
                if let Some(value) = read::setting(conn, &key)? {
                    let trimmed = value.trim();
                    if !trimmed.is_empty() {
                        map.insert(agent.as_str().to_owned(), trimmed.to_owned());
                    }
                }
            }
            Ok(map)
        })
    }

    /// Enables or disables one adapted agent for new threads and model discovery.
    ///
    /// Agents default to enabled when absent, so enabling deletes the override row
    /// and disabling writes `"false"`.
    pub fn set_agent_enabled(&self, agent: AgentKind, enabled: bool) -> Result<(), StoreError> {
        let key = rows::agent_enabled_key(agent);
        let value = (!enabled).then_some("false");
        self.worker
            .call(move |conn| rows::write_setting(conn, &key, value))
    }

    /// Whether one adapted agent is enabled. Defaults to `true` when unset.
    pub fn agent_enabled(&self, agent: AgentKind) -> Result<bool, StoreError> {
        let key = rows::agent_enabled_key(agent);
        self.worker
            .call(move |conn| Ok(read::setting(conn, &key)?.as_deref() != Some("false")))
    }

    /// Names (or clears) the extra arguments the daemon appends when it starts
    /// one adapted agent.
    ///
    /// An empty list clears the setting: it means "the agent's own command line
    /// is the whole of it", which is the same as never having set anything.
    pub fn set_agent_args(&self, agent: AgentKind, args: Option<&[String]>) -> Result<(), StoreError> {
        let key = rows::agent_args_key(agent);
        let value = match args {
            Some(list) if !list.is_empty() => Some(serde_json::to_string(list)?),
            _ => None,
        };
        self.worker
            .call(move |conn| rows::write_setting(conn, &key, value.as_deref()))
    }

    /// The extra arguments configured for one adapted agent, or `None` when unset.
    pub fn agent_args(&self, agent: AgentKind) -> Result<Option<Vec<String>>, StoreError> {
        let key = rows::agent_args_key(agent);
        self.worker.call(move |conn| {
            let Some(raw) = read::setting(conn, &key)? else {
                return Ok(None);
            };
            let list: Vec<String> = serde_json::from_str(&raw)?;
            Ok((!list.is_empty()).then_some(list))
        })
    }

    /// Every configured agent argument list, keyed by `AgentKind::as_str()`.
    pub fn all_agent_args(&self) -> Result<BTreeMap<String, Vec<String>>, StoreError> {
        self.worker.call(|conn| {
            let mut map = BTreeMap::new();
            for agent in AgentKind::ALL {
                let key = rows::agent_args_key(agent);
                let Some(raw) = read::setting(conn, &key)? else {
                    continue;
                };
                let list: Vec<String> = serde_json::from_str(&raw)?;
                if !list.is_empty() {
                    map.insert(agent.as_str().to_owned(), list);
                }
            }
            Ok(map)
        })
    }

    /// Every adapted agent's enabled state, keyed by `AgentKind::as_str()`.
    pub fn all_agent_enabled(&self) -> Result<BTreeMap<String, bool>, StoreError> {
        self.worker.call(|conn| {
            let mut map = BTreeMap::new();
            for agent in AgentKind::ALL {
                let key = rows::agent_enabled_key(agent);
                let enabled = read::setting(conn, &key)?.as_deref() != Some("false");
                map.insert(agent.as_str().to_owned(), enabled);
            }
            Ok(map)
        })
    }
}
