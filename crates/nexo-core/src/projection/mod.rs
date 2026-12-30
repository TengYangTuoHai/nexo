//! The projector: Pi's RPC records in, thread state and entity updates out.
//!
//! This is the fold the daemon will own. It replaces the two half-projections the
//! GUI carries today — `src/threads.ts` folding records into sidebar rows, and
//! `App.tsx`'s `handlePiEvent` folding the same records into the transcript —
//! which is why the same event can be applied twice from two places and why a
//! record for a background thread used to land on whichever thread was selected.
//!
//! Three rules make the fold usable as a source of truth:
//!
//! * **Every call names the thread it is about.** Nothing here reads a "currently
//!   selected" thread; a record for one thread can never change another.
//! * **Ids are minted, not guessed.** Pi's `message_end` carries no message id, so
//!   the projector mints one from a per-thread counter. The counter advances only
//!   as records are folded, so replaying the same records produces the same ids —
//!   which is what lets a snapshot and a replay agree.
//! * **The output is whole entities.** Each fold returns [`EventBody`]s describing
//!   the entities it changed. The store stamps them with a sequence; a subscriber
//!   never has to apply a delta.
//!
//! What is *not* here: reading Pi's process (that is [`crate::bridge`]), the durable
//! log and sequence numbers (T3b), and the transport (T5).

mod history;
mod lifecycle;
pub mod raw;
mod stream;
mod submission;
mod tools;

pub use stream::MessageDelta;

use history::{apply_compaction, apply_compaction_end, apply_notice, refresh_shell};
use lifecycle::{
    apply_agent_aborted, apply_bridge_error, apply_process_exit, apply_response,
    apply_thinking_level, apply_work_mode,
};
use nexo_proto::entities::{
    AgentKind, Call, IdCounters, Job, Message, PromptImage, PromptIntent, Queue, Run, RunStatus,
    Runtime, RuntimeState, StoredFile, ThreadShell, ThreadStatus, TodoList, Usage, WorkMode,
};
use nexo_proto::events::EventBody;
use nexo_proto::seq::Seq;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;
use stream::{
    apply_agent_failed, apply_agent_settled, apply_agent_start, apply_live_reset,
    apply_message_end, apply_message_update, finalize_draft,
};
use tools::{
    apply_job, apply_job_remove, apply_queue_update, apply_todos, apply_tool_end, apply_tool_start,
    apply_tool_update, apply_ui_request, apply_ui_response, apply_usage,
};

/// How many transcript rows a thread keeps. Older rows stay in the store; they are
/// simply not held in the live projection.
pub const MESSAGES_PER_THREAD: usize = 200;
/// How much of a tool's output a row keeps. Pi hands the whole thing back when the
/// thread is read again.
pub const OUTPUT_CHARS: usize = 2_000;
/// How much of a thought a row keeps, for the same reason.
pub const THOUGHT_CHARS: usize = 4_000;
/// How much of a message the sidebar row previews.
pub const PREVIEW_CHARS: usize = 200;
/// One day, for the thresholds that are stated in days.
const MILLIS_PER_DAY: i64 = 24 * 60 * 60 * 1000;

/// How many locally-sent prompts are remembered for echo suppression. A prompt
/// that never echoes (dropped from the queue) leaves one stranded, so the list is
/// kept short rather than exhaustive.
pub const PENDING_PROMPTS_MAX: usize = 32;

/// A prompt this daemon sent and Pi has not echoed back yet.
///
/// The `intent` says what to do with the echo. `None` means the prompt is already
/// on screen as its own row, so Pi's copy is the duplicate to skip. `Some(intent)`
/// means the prompt is waiting in Pi's queue and has not been shown at all, so the
/// echo *is* its row, marked with the intent it went out with.
#[derive(Debug, Clone, PartialEq)]
pub struct PendingPrompt {
    /// What the agent was sent, including its file-path note.
    pub text: String,
    /// The words the row shows when this echo becomes it.
    pub display_text: String,
    pub images: Vec<PromptImage>,
    pub files: Vec<StoredFile>,
    pub intent: Option<PromptIntent>,
}

/// The turn in progress: the assistant message being written, the calls that have
/// started, and when the turn began. None of it is a transcript row until Pi ends
/// the message; all of it has to survive a reconnect, which is why it lives in the
/// projection rather than in a component's state.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct LiveTurn {
    pub draft: Option<Message>,
    pub live_calls: Vec<Call>,
    pub started_at_ms: Option<i64>,
    /// Pi's `stop_reason` from the last assistant message of this turn. `error`
    /// is how a provider or model failure ends a turn, and it decides whether the
    /// run ends `failed` rather than `completed`; the message itself may carry no
    /// text at all, so the reason cannot be read back off the transcript.
    pub stop_reason: Option<String>,
    /// Set when a thinking-block boundary arrives (`thinking_start`): the next
    /// thinking delta opens a new block instead of merging into the one before it.
    /// Consumed by the next thinking block write and never persisted.
    pub fresh_thinking_block: bool,
    /// The content index of the thinking block currently open, when the host
    /// names one. Tracked only so a later block's events can be told apart from
    /// the current one; the blocks themselves stay ordered, since the store keeps
    /// no index.
    pub thinking_block_index: Option<u32>,
    /// Whether the active thinking block has already been clipped at
    /// `THOUGHT_CHARS`, avoiding repeated character counts on subsequent deltas.
    pub thinking_clipped: bool,
}

/// One thread as the projection holds it.
#[derive(Debug, Clone, PartialEq)]
pub struct ThreadState {
    pub shell: ThreadShell,
    pub messages: Arc<Vec<Message>>,
    /// Every call this thread has made, in the order it was first seen. A call is
    /// an entity in its own right because its result can arrive before or after
    /// the message that asked for it.
    pub calls: Arc<Vec<Call>>,
    pub queue: Queue,
    /// What this thread's agent has spent. `None` until it reports anything: a
    /// thread that has not run a turn has no usage, which is not the same claim
    /// as having spent nothing.
    pub usage: Option<Usage>,
    /// The thread's current todo list, whole-value: Harness's `todo/write`
    /// records a complete replacement each time.
    pub todos: TodoList,
    /// The background jobs the agent still lists. A job is a row of its own while
    /// the host remembers it, and disappears when the host forgets it.
    pub jobs: Vec<Job>,
    pub runtime: Runtime,
    pub live: LiveTurn,
    pub pending_prompts: Vec<PendingPrompt>,
    /// How many rows this thread has, including the ones the window dropped. The
    /// store keeps the whole history; the projection keeps a window, and the row
    /// still has to report the true count.
    messages_total: u64,
    /// A hydrated thread starts with no in-memory transcript, so its stored
    /// `latest_message` preview is kept until a message this process folds
    /// replaces it (a system marker alone does not).
    hydrated_latest: bool,
    next_message: u64,
    next_run: u64,
    next_call: u64,
}

impl ThreadState {
    fn new(
        id: &str,
        project: &str,
        title: &str,
        agent: AgentKind,
        work_mode: WorkMode,
        at_ms: i64,
    ) -> Self {
        ThreadState {
            shell: ThreadShell {
                id: id.to_owned(),
                project_id: project.to_owned(),
                title: title.to_owned(),
                agent,
                work_mode,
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
                created_at_ms: at_ms,
                updated_at_ms: at_ms,
                settled_at_ms: None,
                unsettled_at_ms: None,
                pinned_at_ms: None,
                archived_at_ms: None,
                deleted_at_ms: None,
                through_seq: Seq::ZERO,
            },
            messages: Arc::default(),
            calls: Arc::default(),
            queue: Queue {
                thread_id: id.to_owned(),
                steering: Vec::new(),
                follow_up: Vec::new(),
                through_seq: Seq::ZERO,
            },
            usage: None,
            todos: TodoList {
                thread_id: id.to_owned(),
                items: Vec::new(),
                through_seq: Seq::ZERO,
            },
            jobs: Vec::new(),
            runtime: Runtime {
                id: format!("{id}-rt"),
                thread_id: id.to_owned(),
                state: RuntimeState::Absent,
                epoch: None,
                started_at_ms: None,
                last_error: None,
                dialog: None,
                through_seq: Seq::ZERO,
            },
            live: LiveTurn::default(),
            pending_prompts: Vec::new(),
            messages_total: 0,
            hydrated_latest: false,
            next_message: 0,
            next_run: 0,
            next_call: 0,
        }
    }
}

/// The projection over every thread the daemon knows.
#[derive(Debug, Default)]
pub struct Projector {
    threads: HashMap<String, ThreadState>,
    order: Vec<String>,
}

impl Projector {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Prepares one thread without changing the published projection. Historical
    /// rows are shared; a streaming update copies only the active turn and small
    /// thread metadata, not the transcript. The service installs this candidate
    /// only after its store transaction commits.
    pub fn stage(&self, thread_id: &str) -> Self {
        let mut staged = Self::new();
        if let Some(state) = self.threads.get(thread_id) {
            staged.threads.insert(thread_id.to_owned(), state.clone());
            staged.order.push(thread_id.to_owned());
        }
        staged
    }

    /// Publishes a successfully committed candidate. Candidates contain exactly
    /// the affected thread; other threads and their history retain their storage.
    pub fn commit(&mut self, staged: Self) {
        for (id, state) in staged.threads {
            if !self.threads.contains_key(&id) {
                self.order.push(id.clone());
            }
            self.threads.insert(id, state);
        }
    }

    /// Loads a thread the store already has, so a restarted daemon folds into the
    /// rows it wrote before rather than minting ids that collide with them.
    ///
    /// The counters are the part that matters: ids come from them, and a thread
    /// reloaded with counters at zero would mint `{thread}-m1` again.
    ///
    /// The order is the other part. Everything that walks the daemon's threads —
    /// recovering runs a previous process left open, settling threads that have gone
    /// idle — reads [`Projector::ids`], so a thread that was loaded without one is a
    /// thread those sweeps never see, and a restarted daemon would quietly stop
    /// looking after the threads this process created.
    pub fn hydrate(&mut self, shell: ThreadShell, counters: IdCounters, usage: Option<Usage>) {
        let thread_id = shell.id.clone();
        let message_count = shell.message_count;
        let has_latest = shell.latest_message.is_some();
        if !self.threads.contains_key(&thread_id) {
            self.order.push(thread_id.clone());
        }
        self.threads.insert(
            thread_id.clone(),
            ThreadState {
                shell,
                messages: Arc::default(),
                calls: Arc::default(),
                queue: Queue {
                    thread_id: thread_id.clone(),
                    steering: Vec::new(),
                    follow_up: Vec::new(),
                    through_seq: nexo_proto::seq::Seq::ZERO,
                },
                usage,
                todos: TodoList {
                    thread_id: thread_id.clone(),
                    items: Vec::new(),
                    through_seq: Seq::ZERO,
                },
                jobs: Vec::new(),
                runtime: Runtime {
                    id: format!("{thread_id}-rt"),
                    thread_id: thread_id.clone(),
                    state: RuntimeState::Absent,
                    epoch: None,
                    started_at_ms: None,
                    last_error: None,
                    dialog: None,
                    through_seq: nexo_proto::seq::Seq::ZERO,
                },
                live: LiveTurn::default(),
                pending_prompts: Vec::new(),
                // The count is the store's row count, not the id counter: a
                // minted-and-dropped draft advances the counter without leaving a
                // row, and using the counter here would inflate every row count.
                messages_total: message_count,
                hydrated_latest: has_latest,
                next_message: counters.next_message,
                next_run: counters.next_run,
                next_call: 0,
            },
        );
    }

    /// Threads in the order the daemon learned about them.
    #[must_use]
    pub fn ids(&self) -> &[String] {
        &self.order
    }

    /// How far this thread's minted ids have got, for a caller that persists them.
    #[must_use]
    pub fn counters(&self, thread_id: &str) -> Option<IdCounters> {
        self.threads.get(thread_id).map(|state| IdCounters {
            next_message: state.next_message,
            next_run: state.next_run,
        })
    }

    pub fn thread(&self, thread_id: &str) -> Option<&ThreadState> {
        self.threads.get(thread_id)
    }

    /// Folds one Pi record. Unknown record types are ignored rather than
    /// fatal: Pi adds notifications, and an unreadable one must not stop a thread.
    pub fn apply(&mut self, thread_id: &str, record: &Value, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        match record.get("type").and_then(Value::as_str).unwrap_or("") {
            "response" => apply_response(state, record, at_ms),
            "queue_update" => apply_queue_update(state, record),
            "message_update" => apply_message_update(state, record),
            "message_end" => apply_message_end(state, record, at_ms),
            "compaction" => apply_compaction(state, record, at_ms),
            "compaction_end" | "auto_compaction_end" | "manual_compaction_end" => {
                apply_compaction_end(state, record, at_ms)
            }
            "tool_execution_start" => apply_tool_start(state, record, at_ms),
            "tool_execution_end" => apply_tool_end(state, record, at_ms),
            "tool_execution_update" => apply_tool_update(state, record),
            "agent_start" => apply_agent_start(state, at_ms),
            "agent_settled" => apply_agent_settled(state, at_ms),
            "agent_aborted" => apply_agent_aborted(state, at_ms),
            "process_exit" => apply_process_exit(state, record, at_ms),
            "agent_failed" => apply_agent_failed(state, record, at_ms),
            "live_reset" => apply_live_reset(state, at_ms),
            "notice" => apply_notice(state, record, at_ms),
            "bridge_error" => apply_bridge_error(state, record),
            "usage_update" => apply_usage(state, record),
            "todos_update" => apply_todos(state, record),
            "work_mode_update" => apply_work_mode(state, record),
            "thinking_level_changed" => apply_thinking_level(state, record),
            "job_update" => apply_job(state, record),
            "job_remove" => apply_job_remove(state, record),
            "extension_ui_request" => apply_ui_request(state, record, at_ms),
            "extension_ui_response" => apply_ui_response(state, record, at_ms),
            _ => Vec::new(),
        }
    }

}

/// When a thread last did something: the row changed, or one of its runs was
/// requested, started, or finished. The row's own timestamp covers most of it,
/// because a fold touches it; the run timestamps are read too so the rule does not
/// depend on every fold remembering to touch the row.
pub fn last_activity_ms(state: &ThreadState) -> i64 {
    let mut at_ms = state.shell.created_at_ms.max(state.shell.updated_at_ms);
    if let Some(run) = state.shell.run.as_ref() {
        at_ms = at_ms
            .max(run.requested_at_ms.unwrap_or(0))
            .max(run.started_at_ms.unwrap_or(0))
            .max(run.completed_at_ms.unwrap_or(0));
    }
    at_ms
}


/* ------------------------------------------------------------------ helpers ---- */

fn thread_upsert(state: &ThreadState) -> EventBody {
    EventBody::ThreadUpsert {
        thread: Box::new(state.shell.clone()),
    }
}

fn run_upsert(state: &ThreadState) -> Option<EventBody> {
    state
        .shell
        .run
        .clone()
        .map(|run| EventBody::RunUpsert { run })
}

fn runtime_upsert(state: &ThreadState) -> EventBody {
    EventBody::RuntimeUpsert {
        runtime: Box::new(state.runtime.clone()),
    }
}

fn touch(state: &mut ThreadState, at_ms: i64) {
    state.shell.updated_at_ms = at_ms;
    refresh_shell(state);
}

fn is_open(status: RunStatus) -> bool {
    matches!(
        status,
        RunStatus::Preparing
            | RunStatus::Queued
            | RunStatus::Starting
            | RunStatus::Running
            | RunStatus::Waiting
    )
}

/// The run a record belongs to: the open one if there is one, otherwise a new one.
/// Ids come from a per-thread counter, so replaying the same records mints the
/// same run.
fn run_for(state: &mut ThreadState, at_ms: i64) -> &mut Run {
    let open = state
        .shell
        .run
        .as_ref()
        .is_some_and(|run| is_open(run.status)
            || (run.status == RunStatus::Interrupted && run.outcome_unknown));
    if !open {
        state.next_run += 1;
        state.shell.run = Some(Run {
            id: format!("{}-r{}", state.shell.id, state.next_run),
            thread_id: state.shell.id.clone(),
            status: RunStatus::Queued,
            requested_at_ms: Some(at_ms),
            started_at_ms: None,
            completed_at_ms: None,
            outcome_unknown: false,
        });
    }
    state
        .shell
        .run
        .as_mut()
        .expect("set just above or already open")
}

fn next_message_id(state: &mut ThreadState, thread_id: &str) -> String {
    state.next_message += 1;
    format!("{thread_id}-m{}", state.next_message)
}
