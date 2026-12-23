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
//! What is *not* here: reading Pi's process (that is [`crate::pi`]), the durable
//! log and sequence numbers (T3b), and the transport (T5).

pub mod raw;
mod submission;

use nexo_proto::AUTO_SETTLE_AFTER_DAYS;
use nexo_proto::entities::{
    AgentKind, AskOption, AskQuestion, AskQuestionKind, Call, CallState, ContentBlock, Dialog,
    DialogKind, IdCounters, Job, JobStatus, LatestMessage, Message, MessageContent, MessageRole,
    Model, PromptImage, PromptIntent, Queue, QueuedPrompt, Run, RunStatus, Runtime, RuntimeState,
    StoredFile, ThreadShell, ThreadStatus, TodoItem, TodoList, TodoStatus, Usage, WorkMode,
    work_mode_for_agent,
};
use nexo_proto::events::EventBody;
use nexo_proto::seq::Seq;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;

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

/// The Pi requests that block until a person answers, as the protocol names them.
/// Everything else Pi sends over the extension channel is a notification.
fn dialog_kind(method: &str) -> Option<DialogKind> {
    match method {
        "select" => Some(DialogKind::Select),
        "confirm" => Some(DialogKind::Confirm),
        "input" => Some(DialogKind::Input),
        "editor" => Some(DialogKind::Editor),
        // ei's multi-question form: one request carrying a `questions` array,
        // answered by id rather than as a single value.
        "ask" => Some(DialogKind::Ask),
        _ => None,
    }
}

/// The questions of an `ask`, read from the record the transport emits. ei
/// sends its own shape and Claude's transport normalizes `AskUserQuestion`
/// into the same one; both are kept whole so the UI draws each by kind and
/// answers by id.
fn ask_questions(record: &Value) -> Vec<AskQuestion> {
    record
        .get("questions")
        .and_then(Value::as_array)
        .map(|questions| {
            questions
                .iter()
                .filter_map(|question| {
                    let kind = match question.get("kind").and_then(Value::as_str) {
                        Some("select") => AskQuestionKind::Select,
                        Some("text") => AskQuestionKind::Text,
                        _ => return None,
                    };
                    let options = question
                        .get("options")
                        .and_then(Value::as_array)
                        .map(|options| {
                            options
                                .iter()
                                .filter_map(|option| match option {
                                    Value::String(label) => Some(AskOption {
                                        label: label.clone(),
                                        description: None,
                                    }),
                                    Value::Object(detail) => Some(AskOption {
                                        label: detail.get("label")?.as_str()?.to_owned(),
                                        description: detail
                                            .get("description")
                                            .and_then(Value::as_str)
                                            .map(str::to_owned),
                                    }),
                                    _ => None,
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(AskQuestion {
                        id: question.get("id")?.as_str()?.to_owned(),
                        kind,
                        prompt: question.get("prompt")?.as_str()?.to_owned(),
                        description: question
                            .get("description")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                        header: question
                            .get("header")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                        options,
                        multi_select: question
                            .get("multiSelect")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                        freeform: question
                            .get("freeform")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                        placeholder: question
                            .get("placeholder")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                        prefill: question
                            .get("prefill")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                        optional: question
                            .get("optional")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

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

    /// Adds a thread, and returns the row the daemon should publish. The store
    /// needs that row before anything else about the thread can be recorded.
    pub fn open(
        &mut self,
        thread_id: &str,
        project: &str,
        title: &str,
        agent: AgentKind,
        at_ms: i64,
    ) -> Option<EventBody> {
        if self.threads.contains_key(thread_id) {
            return None;
        }
        // A thread starts on the strictest mode its agent can honour: Pi cannot
        // ask before a tool, so its threads start on what they ran with before the
        // field existed.
        let work_mode = work_mode_for_agent(agent);
        let state = ThreadState::new(thread_id, project, title, agent, work_mode, at_ms);
        let row = thread_upsert(&state).clone();
        self.threads.insert(thread_id.to_owned(), state);
        self.order.push(thread_id.to_owned());
        Some(row)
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
            "extension_ui_response" => apply_ui_response(state, at_ms),
            _ => Vec::new(),
        }
    }

    pub fn apply_message_deltas(
        &mut self,
        thread_id: &str,
        deltas: impl IntoIterator<Item = MessageDelta>,
    ) -> Vec<EventBody> {
        self.threads.get_mut(thread_id).map_or_else(Vec::new, |state| {
            apply_message_deltas(state, deltas)
        })
    }

    /// Records a prompt this client is sending, before Pi has seen it. The user
    /// should see their own words immediately; Pi's echo of them is suppressed.
    pub fn record_prompt(
        &mut self,
        thread_id: &str,
        text: &str,
        images: &[PromptImage],
        intent: Option<PromptIntent>,
        at_ms: i64,
    ) -> Vec<EventBody> {
        self.record_prompt_attached(thread_id, text, text, images, &[], intent, at_ms)
    }

    /// Records a prompt with files and the text the agent was actually sent.
    /// The row keeps the user's text and file cards; `agent_text` is only what
    /// the echo is matched against.
    #[allow(clippy::too_many_arguments)]
    pub fn record_prompt_attached(
        &mut self,
        thread_id: &str,
        text: &str,
        agent_text: &str,
        images: &[PromptImage],
        files: &[StoredFile],
        intent: Option<PromptIntent>,
        at_ms: i64,
    ) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        let message = push_message(
            state,
            MessageRole::User,
            prompt_content(text, images, files),
            at_ms,
            intent,
            None,
        );
        // The row is on screen now, so the echo has nothing left to add.
        remember(state, agent_text, text, images, files, None);
        // A settled thread a user just wrote into is not settled any more.
        let mut events = vec![EventBody::MessageUpsert { message }];
        if state.shell.settled_at_ms.is_some() {
            state.shell.settled_at_ms = None;
            state.shell.unsettled_at_ms = Some(at_ms);
        }
        touch(state, at_ms);
        events.push(thread_upsert(state));
        events
    }

    /// Remembers a prompt Pi is holding in its queue and has not shown yet. The
    /// echo is the row: it appears when the prompt is delivered, marked with the
    /// intent it went out with.
    pub fn expect_prompt(&mut self, thread_id: &str, text: &str, intent: PromptIntent) {
        self.expect_prompt_attached(thread_id, text, text, &[], &[], intent);
    }

    /// Remembers a queued prompt with the files its eventual echo must show.
    pub fn expect_prompt_attached(
        &mut self,
        thread_id: &str,
        agent_text: &str,
        display_text: &str,
        images: &[PromptImage],
        files: &[StoredFile],
        intent: PromptIntent,
    ) {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return;
        };
        remember(state, agent_text, display_text, images, files, Some(intent));
    }

    /// Drops the memory of a prompt whose echo will never come, because Pi
    /// consumed the prompt itself (`disposition: "handled"`) instead of running it.
    /// The row the user typed stays; only the expected echo goes.
    pub fn forget_prompt(&mut self, thread_id: &str, text: &str) {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return;
        };
        if let Some(index) = state
            .pending_prompts
            .iter()
            .position(|pending| pending.text == text)
        {
            state.pending_prompts.remove(index);
        }
    }

    /// Drops the memory of every prompt Pi's *queue* was holding.
    ///
    /// A queue change reaches Pi as clear-and-re-send, and a process that dies
    /// takes its queue with it, so the prompts remembered for the queue it had will
    /// never echo. Leaving them behind would let a later echo be answered by a
    /// prompt that is no longer queued. Prompts already on screen are not the
    /// queue's, so they stay.
    pub fn forget_queued_prompts(&mut self, thread_id: &str) {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return;
        };
        forget_queued(state);
    }

    pub fn set_workspace(
        &mut self,
        thread_id: &str,
        branch: Option<String>,
        worktree_path: Option<String>,
        at_ms: i64,
    ) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        state.shell.branch = branch;
        state.shell.worktree_path = worktree_path;
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    /// T3 Code's rename rule, kept so every caller shares it: a blank title is
    /// rejected, and an unchanged one is a no-op rather than a fresh `updatedAt`.
    pub fn rename(&mut self, thread_id: &str, title: &str, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        let next = title.trim();
        if next.is_empty() || state.shell.title == next {
            return Vec::new();
        }
        state.shell.title = next.to_owned();
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    pub fn set_model(&mut self, thread_id: &str, model: Model, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        state.shell.model = Some(model);
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    /// Changes what this thread may do without asking. The store keeps it with the
    /// row; the runtime is told separately, because the value outlives a process.
    pub fn set_work_mode(&mut self, thread_id: &str, mode: &str, at_ms: i64) -> Vec<EventBody> {
        let mode = mode.to_owned();
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.work_mode == mode {
            return Vec::new();
        }
        state.shell.work_mode = mode;
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    pub fn set_thinking_level(
        &mut self,
        thread_id: &str,
        level: &str,
        at_ms: i64,
    ) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        state.shell.thinking_level = Some(level.to_owned());
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    pub fn settle(&mut self, thread_id: &str, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.settled_at_ms.is_some() && state.shell.pinned_at_ms.is_none() {
            return Vec::new();
        }
        state.shell.settled_at_ms = Some(at_ms);
        state.shell.pinned_at_ms = None;
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    pub fn unsettle(&mut self, thread_id: &str, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.settled_at_ms.is_none() {
            return Vec::new();
        }
        state.shell.settled_at_ms = None;
        state.shell.unsettled_at_ms = Some(at_ms);
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    /// Pins a thread, or unpins it if it was pinned.
    pub fn toggle_pin(&mut self, thread_id: &str, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get(thread_id) else {
            return Vec::new();
        };
        self.set_pinned(thread_id, state.shell.pinned_at_ms.is_none(), at_ms)
    }

    /// An explicit menu action stays idempotent even when two windows act on a stale row.
    pub fn set_pinned(&mut self, thread_id: &str, pinned: bool, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.pinned_at_ms.is_some() == pinned
            && (!pinned || state.shell.settled_at_ms.is_none())
        {
            return Vec::new();
        }
        state.shell.pinned_at_ms = if pinned {
            Some(state.shell.pinned_at_ms.unwrap_or(at_ms))
        } else {
            None
        };
        if pinned && state.shell.settled_at_ms.take().is_some() {
            state.shell.unsettled_at_ms = Some(at_ms);
        }
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    /// Moves a thread out of, or back into, the sidebar's list.
    ///
    /// Idempotent for the same reason pinning is: a menu can outlive another
    /// window's change, and a second archive must not rewrite `archivedAtMs` or
    /// publish a row that says the same thing twice. A deleted thread has no
    /// archive state to change — deletion is the end of what can be done to it.
    pub fn set_archived(&mut self, thread_id: &str, archived: bool, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.is_deleted() || state.shell.is_archived() == archived {
            return Vec::new();
        }
        state.shell.archived_at_ms = if archived { Some(at_ms) } else { None };
        touch(state, at_ms);
        vec![thread_upsert(state)]
    }

    /// Ends a thread.
    ///
    /// The row is not removed: it gains a timestamp saying when it stopped being a
    /// thread, because the event log points at it (`events.thread_id` is a foreign
    /// key) and that update is the only thing a client behind on its cursor can
    /// replay to learn the row is gone. Removing the row would remove the answer.
    ///
    /// A run still going is closed as cancelled in the same batch. The daemon's
    /// recovery sweep and the sidebar's Working shelf both key on a run being open,
    /// so a deleted thread that left one behind would keep reading as work in
    /// progress that nobody can reach.
    pub fn remove(&mut self, thread_id: &str, at_ms: i64) -> Vec<EventBody> {
        let Some(state) = self.threads.get_mut(thread_id) else {
            return Vec::new();
        };
        if state.shell.is_deleted() {
            return Vec::new();
        }
        let mut bodies = Vec::new();
        if let Some(run) = state.shell.run.as_mut().filter(|run| run.is_open()) {
            run.status = RunStatus::Cancelled;
            run.completed_at_ms = Some(at_ms);
            state.shell.status = ThreadStatus::Cancelled;
            bodies.push(EventBody::RunUpsert { run: run.clone() });
        }
        state.shell.deleted_at_ms = Some(at_ms);
        touch(state, at_ms);
        bodies.push(thread_upsert(state));
        bodies
    }

    /// Records that a dialog was answered, and returns what to publish.
    ///
    /// `None` means there is nothing to answer: the thread is unknown, or it is
    /// not blocked on a question, or the question it is blocked on is a different
    /// one. The last case matters — Pi matches an answer by id, so forwarding an
    /// answer for a dialog that has gone would be a write whose effect nobody can
    /// say. The caller refuses instead.
    ///
    /// The write to Pi happens before this is called: the daemon should not claim
    /// a question is answered until the answer has actually reached the process.
    pub fn answer_dialog(
        &mut self,
        thread_id: &str,
        dialog_id: &str,
        at_ms: i64,
    ) -> Option<Vec<EventBody>> {
        let state = self.threads.get_mut(thread_id)?;
        if state
            .runtime
            .dialog
            .as_ref()
            .is_none_or(|dialog| dialog.id != dialog_id)
        {
            return None;
        }
        Some(end_dialog_wait(state, at_ms))
    }

    /// Marks every run that was going when the daemon stopped as interrupted. A
    /// run cannot outlive the process that ran it, and the daemon must not pretend
    /// it can still tell how it ended.
    pub fn recover(&mut self, at_ms: i64) -> Vec<(String, Vec<EventBody>)> {
        let mut out = Vec::new();
        for thread_id in self.order.clone() {
            let Some(state) = self.threads.get_mut(&thread_id) else {
                continue;
            };
            let Some(run) = state.shell.run.clone() else {
                continue;
            };
            if !is_open(run.status) {
                continue;
            }
            let mut events = Vec::new();
            finalize_draft(state, at_ms, &mut events);
            state.live = LiveTurn::default();
            let run_id = run.id.clone();
            if let Some(run) = state.shell.run.as_mut() {
                run.status = RunStatus::Interrupted;
                run.completed_at_ms = Some(at_ms);
                // The process that could still have answered went with the
                // daemon. Nothing can settle this run later, so it must not keep
                // the thread closed to another submission.
                run.outcome_unknown = false;
            }
            state.shell.status = ThreadStatus::Interrupted;
            state.runtime.state = RuntimeState::Gone;
            state.runtime.last_error =
                Some("the daemon restarted; the Pi process did not survive it".to_owned());
            // A question belongs to the process that asked it. Nothing is waiting
            // for an answer any more, and a client that sent one would have it
            // refused.
            state.runtime.dialog = None;
            touch(state, at_ms);
            events.push(EventBody::Interrupted {
                runtime_id: state.runtime.id.clone(),
                run_id: Some(run_id),
                reason: "the daemon restarted while this run was going".to_owned(),
            });
            events.push(thread_upsert(state));
            events.push(EventBody::RuntimeUpsert {
                runtime: Box::new(state.runtime.clone()),
            });
            out.push((thread_id, events));
        }
        out
    }

    /// Settles the threads that have been idle long enough, returning what to
    /// publish for each.
    ///
    /// The sidebar is a to-do list, so a thread nobody has touched for
    /// [`AUTO_SETTLE_AFTER_DAYS`] days is not something they are working on. This
    /// is the daemon's decision rather than a window's: a thread has to settle the
    /// same whether or not someone is looking at it, and two windows that each ran
    /// their own sweep would put different rows on the shelf.
    ///
    /// What is skipped, and why:
    ///
    /// * pinned — a pin means "keep this where I can see it";
    /// * already settled — there is nothing to do;
    /// * settled once and then brought back — a person put that thread in the list
    ///   deliberately, and the daemon does not overrule them again;
    /// * blocked on a dialog — the same reason the sidebar keeps it out of Working;
    /// * a run that is still open — the thread is doing something, or is blocked
    ///   waiting for a person to answer, which is the same kind of not-idle. This is
    ///   the guard that matters: a run that started days ago and is still going has
    ///   old timestamps, so the activity cutoff alone would settle the row out from
    ///   under the agent. A dialog cannot outlive an open run, so the run says this
    ///   on its own.
    /// * a thread with recent activity, by [`last_activity_ms`]. A run that ended a
    ///   moment ago is covered by this, because a fold stamps the row at the same
    ///   instant it stamps the run.
    ///
    /// The candidates are collected before anything is written so the rule is read
    /// once over a stable projection; [`Projector::settle`] stays the only place
    /// that knows how a row becomes settled.
    pub fn auto_settle(&mut self, now_ms: i64) -> Vec<(String, Vec<EventBody>)> {
        let cutoff = now_ms - AUTO_SETTLE_AFTER_DAYS * MILLIS_PER_DAY;
        let idle: Vec<String> = self
            .order
            .iter()
            .filter(|thread_id| {
                self.threads
                    .get(thread_id.as_str())
                    .is_some_and(|state| is_auto_settle_candidate(state, cutoff))
            })
            .cloned()
            .collect();

        idle.into_iter()
            .map(|thread_id| {
                let events = self.settle(&thread_id, now_ms);
                (thread_id, events)
            })
            .filter(|(_, events)| !events.is_empty())
            .collect()
    }
}

/// Whether a thread is due to be settled by itself. See [`Projector::auto_settle`].
fn is_auto_settle_candidate(state: &ThreadState, cutoff: i64) -> bool {
    // A deleted thread has no shelf to be settled into, and writing a row nobody
    // can read again is work with no reader.
    if state.shell.is_deleted() {
        return false;
    }
    if state.shell.pinned_at_ms.is_some() || state.shell.settled_at_ms.is_some() {
        return false;
    }
    if state.shell.unsettled_at_ms.is_some() {
        return false;
    }
    if state.shell.run.as_ref().is_some_and(|run| run.is_open()) {
        return false;
    }
    last_activity_ms(state) < cutoff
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

/// Keeps the row's derived columns in step with the transcript, so a page of rows
/// needs no transcript of its own.
fn refresh_shell(state: &mut ThreadState) {
    state.shell.message_count = state.messages_total;
    /* A system row is the daemon's own marker, not something either side said, so
     * it never becomes what the sidebar previews. */
    let latest = state
        .messages
        .iter()
        .rev()
        .find(|message| message.role != MessageRole::System)
        .map(|message| LatestMessage {
            id: message.id.clone(),
            role: message.role,
            text: preview(&message_text(message), PREVIEW_CHARS),
            at_ms: message.at_ms,
        });
    if latest.is_some() {
        state.shell.latest_message = latest;
        state.hydrated_latest = false;
    } else if !state.hydrated_latest {
        // The transcript this process holds has no preview to show. Before any
        // message is folded after a hydrate, the stored preview is still the
        // newest thing the sidebar knows and is kept.
        state.shell.latest_message = None;
    }
}

fn message_text(message: &Message) -> String {
    match &message.content {
        MessageContent::Text(text) => text.clone(),
        MessageContent::Blocks(blocks) => blocks
            .iter()
            .filter_map(|block| match block {
                ContentBlock::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<&str>>()
            .join(""),
    }
}

fn preview(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    text.chars().take(max_chars).collect()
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

/// Remembers a prompt whose echo from Pi has not arrived yet.
fn remember(
    state: &mut ThreadState,
    agent_text: &str,
    display_text: &str,
    images: &[PromptImage],
    files: &[StoredFile],
    intent: Option<PromptIntent>,
) {
    state.pending_prompts.push(PendingPrompt {
        text: agent_text.to_owned(),
        display_text: display_text.to_owned(),
        images: images.to_vec(),
        files: files.to_vec(),
        intent,
    });
    if state.pending_prompts.len() > PENDING_PROMPTS_MAX {
        let excess = state.pending_prompts.len() - PENDING_PROMPTS_MAX;
        state.pending_prompts.drain(0..excess);
    }
}

/// Answers one echoed user message with what this daemon remembers sending.
///
/// `Some(None)` says the echo duplicates a row already on screen; `Some(Some(_))`
/// says the echo *is* the row and carries the intent it was queued with; `None`
/// says this daemon never sent the prompt, so the row is Pi's to show unmarked.
///
/// Matching is by text rather than by position because Pi delivers a steer before
/// a follow-up sent earlier: position would mark each row with the other one's
/// intent. Pi's own additions to the text are answered: after the prompt it took,
/// it writes a note on a blank line — the dimensions it resized an image to, or
/// that it left one out — so an echo whose first paragraph is a prompt this daemon
/// remembers is that prompt, and the row on screen keeps the user's own words.
/// A prompt whose text Pi replaced outright — a skill command or template is
/// expanded before it is sent — is still not recognised, and its row is shown
/// unmarked rather than given an intent this daemon cannot point at.
fn take_pending(state: &mut ThreadState, text: &str) -> Option<PendingPrompt> {
    let index = state
        .pending_prompts
        .iter()
        .position(|pending| pending.text == text)
        .or_else(|| {
            state
                .pending_prompts
                .iter()
                .enumerate()
                .filter(|(_, pending)| has_note_after(&pending.text, text))
                .max_by_key(|(_, pending)| pending.text.len())
                .map(|(index, _)| index)
        })?;
    Some(state.pending_prompts.remove(index))
}

/// Whether an echo is the prompt plus a note Pi wrote after a blank line.
fn has_note_after(prompt: &str, echo: &str) -> bool {
    echo.strip_prefix(prompt)
        .is_some_and(|rest| rest.starts_with("\n\n"))
}

/// Drops the memory of every prompt Pi's queue was holding.
fn forget_queued(state: &mut ThreadState) {
    state
        .pending_prompts
        .retain(|pending| pending.intent.is_none());
}

/// Adds a row to the transcript, keeping only the most recent window.
fn push_message(
    state: &mut ThreadState,
    role: MessageRole,
    content: MessageContent,
    at_ms: i64,
    intent: Option<PromptIntent>,
    stop_reason: Option<String>,
) -> Message {
    let id = next_message_id(state, &state.shell.id.clone());
    let message = Message {
        id,
        thread_id: state.shell.id.clone(),
        run_id: state.shell.run.as_ref().map(|run| run.id.clone()),
        role,
        content,
        thinking: Vec::new(),
        at_ms: Some(at_ms),
        intent,
        stop_reason,
        output_tokens: None,
        duration_ms: None,
        streaming: false,
        through_seq: Seq::ZERO,
    };
    Arc::make_mut(&mut state.messages).push(message.clone());
    state.messages_total += 1;
    if state.messages.len() > MESSAGES_PER_THREAD {
        let excess = state.messages.len() - MESSAGES_PER_THREAD;
        Arc::make_mut(&mut state.messages).drain(0..excess);
    }
    refresh_shell(state);
    message
}

/// The assistant row being written. Created on the first thing it says, and given
/// the id it will keep when Pi ends it.
fn draft(state: &mut ThreadState, at_ms: i64) -> &mut Message {
    if state.live.draft.is_none() {
        let id = next_message_id(state, &state.shell.id.clone());
        state.live.draft = Some(Message {
            id,
            thread_id: state.shell.id.clone(),
            run_id: state.shell.run.as_ref().map(|run| run.id.clone()),
            role: MessageRole::Assistant,
            content: MessageContent::Blocks(Vec::new()),
            thinking: Vec::new(),
            at_ms: Some(at_ms),
            intent: None,
            stop_reason: None,
            output_tokens: None,
            duration_ms: None,
            // The row a client has to draw as still being written: more text,
            // thoughts and calls can still land on it, and it has no ending of its
            // own until Pi or the daemon gives it one.
            streaming: true,
            through_seq: Seq::ZERO,
        });
    }
    state.live.draft.as_mut().expect("set just above")
}

/// Appends streamed text to the draft's last text block, opening a new one when
/// the previous block was something else (a tool call, a thought).
fn append_block(state: &mut ThreadState, block: ContentBlock, at_ms: i64) -> bool {
    // A block boundary seals the previous block: a fresh block opens rather
    // than merging into whatever the draft ends with.
    let fresh = std::mem::take(&mut state.live.fresh_thinking_block);
    let draft = draft(state, at_ms);
    let MessageContent::Blocks(blocks) = &mut draft.content else {
        return false;
    };
    let mergeable = matches!(
        (&block, blocks.last()),
        (ContentBlock::Text { .. }, Some(ContentBlock::Text { .. }))
            | (
                ContentBlock::Thinking { .. },
                Some(ContentBlock::Thinking { .. })
            )
    ) && !(fresh && matches!(block, ContentBlock::Thinking { .. }));
    if mergeable {
        match (block, blocks.last_mut().expect("non-empty")) {
            (ContentBlock::Text { text }, ContentBlock::Text { text: existing }) => {
                existing.push_str(&text);
            }
            (
                ContentBlock::Thinking { thinking },
                ContentBlock::Thinking { thinking: existing },
            ) => {
                if existing.ends_with("\n…") && existing.chars().count() > THOUGHT_CHARS {
                    return false;
                }
                existing.push_str(&thinking);
                if existing.chars().count() > THOUGHT_CHARS {
                    *existing = raw::clip(existing, THOUGHT_CHARS);
                }
            }
            _ => {}
        }
    } else {
        blocks.push(match block {
            ContentBlock::Thinking { thinking } if thinking.chars().count() > THOUGHT_CHARS => {
                ContentBlock::Thinking { thinking: raw::clip(&thinking, THOUGHT_CHARS) }
            }
            block => block,
        });
    }
    true
}

fn upsert_call(state: &mut ThreadState, call: &Call) {
    match Arc::make_mut(&mut state.calls)
        .iter_mut()
        .position(|existing| existing.id == call.id)
    {
        Some(index) => Arc::make_mut(&mut state.calls)[index] = call.clone(),
        None => Arc::make_mut(&mut state.calls).push(call.clone()),
    }
}

fn find_call(state: &mut ThreadState, call_id: &str) -> Option<Call> {
    state.calls.iter().find(|call| call.id == call_id).cloned()
}

/* ------------------------------------------------------------- record folds ---- */

fn apply_response(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let command = record.get("command").and_then(Value::as_str).unwrap_or("");
    let succeeded = record
        .get("success")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let data = record.get("data");
    if command == "prompt"
        && let Some(run_id) = record
            .get("id")
            .and_then(Value::as_str)
            .and_then(|id| id.strip_prefix("nexo-submit:"))
        && state.shell.run.as_ref().is_none_or(|run| run.id != run_id)
    {
        return Vec::new();
    }

    match command {
        "get_state" if succeeded => {
            if let Some(file) = data
                .and_then(|d| d.get("sessionFile"))
                .and_then(Value::as_str)
            {
                state.shell.session_file = Some(file.to_owned());
            }
            if let Some(id) = data
                .and_then(|d| d.get("sessionId"))
                .and_then(Value::as_str)
            {
                state.shell.session_id = Some(id.to_owned());
            }
            // A thread still called "New thread" takes Pi's own session name.
            let session_name = data
                .and_then(|d| d.get("sessionName"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if state.shell.title == "New thread" && !session_name.is_empty() {
                state.shell.title = session_name.to_owned();
            }
            // Pi is the source of truth for what a session runs with, so the row
            // mirrors its answer rather than keeping a choice the client made.
            if let Some(model) = raw::model_from_pi(data.and_then(|d| d.get("model"))) {
                state.shell.model = Some(model);
            }
            if let Some(level) = data
                .and_then(|d| d.get("thinkingLevel"))
                .and_then(Value::as_str)
            {
                state.shell.thinking_level = Some(level.to_owned());
            }
            touch(state, at_ms);
            vec![thread_upsert(state)]
        }
        "set_model" if succeeded => {
            let model = raw::model_from_pi(data.and_then(|d| d.get("model")).or(data));
            match model {
                Some(model) => {
                    state.shell.model = Some(model);
                    touch(state, at_ms);
                    vec![thread_upsert(state)]
                }
                None => Vec::new(),
            }
        }
        "prompt" if succeeded => {
            let handled = data
                .and_then(|d| d.get("disposition"))
                .and_then(Value::as_str)
                == Some("handled");
            if handled {
                // Pi consumed the prompt itself; no run is coming, so whatever the
                // live turn had accumulated is finished.
                let mut events = Vec::new();
                finalize_draft(state, at_ms, &mut events);
                state.live = LiveTurn::default();
                if let Some(run) = state.shell.run.as_mut().filter(|run| {
                    matches!(run.status, RunStatus::Preparing | RunStatus::Starting | RunStatus::Queued)
                        || (run.status == RunStatus::Interrupted && run.outcome_unknown)
                }) {
                    run.status = RunStatus::Completed;
                    run.completed_at_ms = Some(at_ms);
                    run.outcome_unknown = false;
                    state.pending_prompts.clear();
                    state.shell.status = ThreadStatus::Completed;
                    touch(state, at_ms);
                    events.extend(run_upsert(state));
                    events.push(thread_upsert(state));
                }
                return events;
            }
            // A fast turn may already have settled before the transport's prompt
            // acknowledgement arrives. That response belongs to the closed run.
            if state.shell.run.as_ref().is_some_and(|run| !run.is_open()) {
                return Vec::new();
            }
            let run = run_for(state, at_ms);
            if run.requested_at_ms.is_none() {
                run.requested_at_ms = Some(at_ms);
            }
            // agent_start can precede this acknowledgement. Never move a running
            // or waiting turn back into the queue when that late response arrives.
            if matches!(run.status, RunStatus::Preparing | RunStatus::Starting | RunStatus::Queued) {
                run.status = RunStatus::Queued;
                state.shell.status = ThreadStatus::Queued;
            }
            touch(state, at_ms);
            let mut events: Vec<_> = run_upsert(state).into_iter().collect();
            events.push(thread_upsert(state));
            events
        }
        "prompt" if !succeeded => {
            // The turn never started; nothing it had begun should stay on screen —
            // including a row a client was already shown as still being written.
            let mut events = Vec::new();
            drop_draft(state, &mut events);
            state.live = LiveTurn::default();
            if let Some(run) = state.shell.run.as_mut().filter(|run| {
                matches!(run.status, RunStatus::Preparing | RunStatus::Starting | RunStatus::Queued)
                    && run.started_at_ms.is_none()
            }) {
                run.status = RunStatus::Failed;
                run.completed_at_ms = Some(at_ms);
                state.shell.status = ThreadStatus::Failed;
                state.pending_prompts.clear();
                touch(state, at_ms);
                events.extend(run_upsert(state));
                events.push(thread_upsert(state));
            }
            events
        }
        "abort" => {
            let aborted = record
                .get("aborted")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if !aborted {
                return Vec::new();
            }
            let mut events = Vec::new();
            finalize_draft(state, at_ms, &mut events);
            state.live = LiveTurn::default();
            if let Some(run) = state.shell.run.as_mut() {
                run.status = RunStatus::Cancelled;
                run.completed_at_ms = Some(at_ms);
                run.outcome_unknown = false;
            }
            state.shell.status = ThreadStatus::Cancelled;
            touch(state, at_ms);
            events.extend(run_upsert(state));
            events.push(thread_upsert(state));
            events
        }
        "get_messages" if succeeded => apply_get_messages(state, data, at_ms),
        _ => Vec::new(),
    }
}

/// Pi's history read: the transcript, with each call's outcome taken from the
/// `toolResult` message that answers it rather than from a row of its own.
fn apply_get_messages(state: &mut ThreadState, data: Option<&Value>, at_ms: i64) -> Vec<EventBody> {
    // A history request may have passed its service guard just before admission.
    // Its late response must not replace a durable prompt whose delivery is
    // still being prepared or whose dispatch outcome is not yet known.
    if state.shell.run.as_ref().is_some_and(|run| {
        run.outcome_unknown || matches!(run.status, RunStatus::Preparing | RunStatus::Starting)
    }) {
        return Vec::new();
    }
    let messages = data
        .and_then(|d| d.get("messages"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut results = Vec::new();
    for message in &messages {
        if message.get("role").and_then(Value::as_str) != Some("toolResult") {
            continue;
        }
        let Some(call_id) = message.get("toolCallId").and_then(Value::as_str) else {
            continue;
        };
        results.push((
            call_id.to_owned(),
            (
                message
                    .get("isError")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                raw::clip(&raw::result_text(message.get("content")), OUTPUT_CHARS),
            ),
        ));
    }
    let results: HashMap<String, (bool, String)> = results.into_iter().collect();

    Arc::make_mut(&mut state.messages).clear();
    Arc::make_mut(&mut state.calls).clear();
    state.next_message = 0;
    state.messages_total = 0;
    // This history read is authoritative: it replaces whatever preview the row
    // carried from before, even when Pi reports no messages.
    state.hydrated_latest = false;

    let mut events = Vec::new();
    for message in &messages {
        let at = message.get("timestamp").and_then(Value::as_i64);
        /* Pi and omp keep a compaction as a row of the context they hand back:
         * the summary that replaced the earlier messages. It is not a message
         * either side wrote, so it becomes the same system marker a live
         * compaction leaves. */
        if message.get("role").and_then(Value::as_str) == Some("compactionSummary") {
            let summary = message
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_owned();
            let tokens_before = message.get("tokensBefore").and_then(Value::as_u64);
            let row = push_message(
                state,
                MessageRole::System,
                MessageContent::Blocks(vec![ContentBlock::Compaction {
                    summary,
                    items: None,
                    tokens_before,
                }]),
                at.unwrap_or(at_ms),
                None,
                None,
            );
            events.push(EventBody::MessageUpsert { message: row });
            continue;
        }
        let role = match message.get("role").and_then(Value::as_str) {
            Some("user") => MessageRole::User,
            Some("assistant") => MessageRole::Assistant,
            _ => continue,
        };
        let content = message.get("content");
        let calls = raw::content_calls(content);
        let thoughts = raw::content_thoughts(content);
        let (output_tokens, duration_ms) =
            raw::response_timing((role == MessageRole::Assistant).then_some(message));

        let mut row = push_message(
            state,
            role,
            blocks_from_content(content),
            at.unwrap_or(at_ms),
            None,
            message
                .get("stopReason")
                .and_then(Value::as_str)
                .map(str::to_owned),
        );
        // A row that asked for tools is a row even when it said nothing.
        let text_is_empty = message_text(&row).is_empty();
        if text_is_empty && calls.is_empty() && thoughts.is_empty() {
            if let Some(index) = state.messages.iter().rposition(|m| m.id == row.id) {
                Arc::make_mut(&mut state.messages).remove(index);
            }
            state.messages_total -= 1;
            refresh_shell(state);
            continue;
        }

        for spec in &calls {
            let result = results.get(&spec.id);
            let call = Call {
                id: spec.id.clone(),
                thread_id: state.shell.id.clone(),
                message_id: row.id.clone(),
                name: spec.name.clone(),
                arguments: spec.arguments.clone(),
                state: match result {
                    Some((true, _)) => CallState::Failed,
                    Some((false, _)) => CallState::Done,
                    // No result yet: the run is still inside it, or Pi ended
                    // before one was written.
                    None => CallState::Running,
                },
                output: result
                    .map(|(_, output)| output.clone())
                    .filter(|output| output != &String::new()),
                details: None,
                started_at_ms: at,
                ended_at_ms: at,
                through_seq: Seq::ZERO,
            };
            upsert_call(state, &call);
            events.push(EventBody::CallUpsert { call });
        }

        // The thoughts Pi kept in its history are part of the row, not a separate
        // one, so they have to be written back where the row lives.
        let thinking: Vec<String> = thoughts
            .iter()
            .map(|thought| raw::clip(thought, THOUGHT_CHARS))
            .collect();
        if let Some(stored) = Arc::make_mut(&mut state.messages)
            .iter_mut()
            .find(|stored| stored.id == row.id)
        {
            stored.thinking = thinking.clone();
            stored.output_tokens = output_tokens;
            stored.duration_ms = duration_ms;
        }
        row.thinking = thinking;
        row.output_tokens = output_tokens;
        row.duration_ms = duration_ms;
        events.push(EventBody::MessageUpsert { message: row });
    }

    touch(state, at_ms);
    events.push(thread_upsert(state));
    events
}

/// The body a prompt's row is written with: the prose alone when nothing is
/// attached, and a block list — the text first, then images, then files — when
/// something is. Pi supplies the image shape; files are this daemon's metadata
/// for bytes it wrote beside the thread.
fn prompt_content(text: &str, images: &[PromptImage], files: &[StoredFile]) -> MessageContent {
    if images.is_empty() && files.is_empty() {
        return MessageContent::Text(text.to_owned());
    }
    let mut blocks = Vec::with_capacity(images.len() + files.len() + 1);
    blocks.push(ContentBlock::Text {
        text: text.to_owned(),
    });
    blocks.extend(images.iter().map(|image| ContentBlock::Image {
        data: image.data.clone(),
        mime_type: image.mime_type.clone(),
    }));
    blocks.extend(files.iter().map(|file| ContentBlock::File {
        name: file.name.clone(),
        mime_type: file.mime_type.clone(),
        size: file.size,
        path: file.path.clone(),
    }));
    MessageContent::Blocks(blocks)
}

/// Pi's content blocks, read as protocol blocks. A block of a kind this
/// projection does not know is dropped rather than guessed at.
fn blocks_from_content(content: Option<&Value>) -> MessageContent {
    let Some(value) = content else {
        return MessageContent::Text(String::new());
    };
    if let Value::String(text) = value {
        return MessageContent::Text(text.clone());
    }
    let Value::Array(blocks) = value else {
        return MessageContent::Text(String::new());
    };
    let mut out = Vec::new();
    for block in blocks {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => out.push(ContentBlock::Text {
                text: block
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
            }),
            Some("image") => out.push(ContentBlock::Image {
                data: block
                    .get("data")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                mime_type: block
                    .get("mimeType")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
            }),
            Some("file") => out.push(ContentBlock::File {
                name: block
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                mime_type: block
                    .get("mime_type")
                    .or_else(|| block.get("mimeType"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                size: block.get("size").and_then(Value::as_u64).unwrap_or(0),
                path: block
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
            }),
            Some("thinking") => out.push(ContentBlock::Thinking {
                thinking: block
                    .get("thinking")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
            }),
            Some("toolCall") => out.push(ContentBlock::ToolCall {
                id: block
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                name: block
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                arguments: block.get("arguments").cloned().unwrap_or(Value::Null),
            }),
            Some("toolResult") => out.push(ContentBlock::ToolResult {
                tool_call_id: block
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                tool_name: block
                    .get("toolName")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                is_error: block
                    .get("isError")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                result: block.get("result").cloned().unwrap_or(Value::Null),
            }),
            _ => {}
        }
    }
    MessageContent::Blocks(out)
}

fn apply_queue_update(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    // Pi reports its queues in full, so the mirror is a snapshot, not a tally.
    let steering = read_queue(record, "steering", "s", &state.shell.id, &state.pending_prompts);
    let follow_up = read_queue(record, "followUp", "f", &state.shell.id, &state.pending_prompts);
    state.queue.steering = steering;
    state.queue.follow_up = follow_up;
    let queue = state.queue.clone();
    vec![EventBody::QueueReplace { queue }]
}

/// One of the two queues, as rows.
///
/// Pi reports the whole queue each time as plain text, so its ids are positional:
/// they only have to be stable within one snapshot, which is the only thing a
/// client compares them across. An agent that owns the queue's items — DeepSeek
/// Harness addresses them one at a time — sends `{ id, text }` instead, and its ids
/// are kept verbatim because they are what an edit or a removal names.
fn read_queue(
    record: &Value,
    key: &str,
    kind: &str,
    thread_id: &str,
    pending: &[PendingPrompt],
) -> Vec<QueuedPrompt> {
    let queue_item = |id: String, text: String| {
        let matched = pending
            .iter()
            .find(|prompt| prompt.intent.is_some() && prompt.text == text);
        QueuedPrompt {
            id,
            text: matched.map_or_else(|| text.clone(), |prompt| prompt.display_text.clone()),
            prompt_text: text,
            files: matched.map_or_else(Vec::new, |prompt| prompt.files.clone()),
        }
    };
    record
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .enumerate()
                .filter_map(|(index, item)| match item {
                    Value::String(text) => Some(queue_item(
                        format!("{thread_id}-q{kind}{index}"),
                        text.clone(),
                    )),
                    Value::Object(fields) => fields
                        .get("text")
                        .and_then(Value::as_str)
                        .map(|text| queue_item(
                            fields
                                .get("id")
                                .and_then(Value::as_str)
                                .filter(|id| !id.is_empty())
                                .map(str::to_owned)
                                .unwrap_or_else(|| format!("{thread_id}-q{kind}{index}")),
                            text.to_owned(),
                        )),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default()
}

pub enum MessageDelta {
    Text(String),
    /// A thinking delta for a named block, when the host says which.
    Thinking {
        content_index: Option<u32>,
        thinking: String,
    },
    /// A thinking block started; the next thinking delta opens a new block.
    ThinkingStart {
        content_index: Option<u32>,
    },
    /// A thinking block ended, carrying its authoritative content.
    ThinkingEnd {
        content_index: Option<u32>,
        content: String,
    },
}

impl MessageDelta {
    pub fn from_record(record: &Value) -> Option<Self> {
        if record.get("type")?.as_str()? != "message_update" {
            return None;
        }
        let update = record.get("assistantMessageEvent")?;
        let index = index_from(update);
        match update.get("type")?.as_str()? {
            "text_delta" => Some(Self::Text(update.get("delta")?.as_str()?.to_owned())),
            "thinking_delta" => Some(Self::Thinking {
                content_index: index,
                thinking: update.get("delta")?.as_str()?.to_owned(),
            }),
            "thinking_start" => Some(Self::ThinkingStart {
                content_index: index,
            }),
            "thinking_end" => Some(Self::ThinkingEnd {
                content_index: index,
                content: update
                    .get("content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
            }),
            _ => None,
        }
    }

    pub fn text(&self) -> &str {
        match self {
            Self::Text(text) => text,
            Self::Thinking { thinking, .. } => thinking,
            Self::ThinkingStart { .. } => "",
            Self::ThinkingEnd { content, .. } => content,
        }
    }
}

/// The host's own index for the block an update belongs to, when it carries one.
fn index_from(update: &Value) -> Option<u32> {
    update
        .get("contentIndex")
        .and_then(Value::as_u64)
        .map(|index| index as u32)
}

fn apply_message_update(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    apply_message_deltas(state, MessageDelta::from_record(record))
}

fn apply_message_deltas(
    state: &mut ThreadState,
    deltas: impl IntoIterator<Item = MessageDelta>,
) -> Vec<EventBody> {
    let at_ms = state
        .live
        .draft
        .as_ref()
        .and_then(|draft| draft.at_ms)
        .unwrap_or(state.shell.updated_at_ms);
    let mut changed = false;
    for delta in deltas {
        match delta {
            MessageDelta::Text(text) => {
                if text.is_empty() {
                    continue;
                }
                changed |= append_block(state, ContentBlock::Text { text }, at_ms);
            }
            MessageDelta::Thinking {
                content_index,
                thinking,
            } => {
                if thinking.is_empty() {
                    continue;
                }
                // A delta for a block other than the one currently open seals
                // it: the delta belongs to the block the host names, not to
                // whatever the draft ends with.
                if let Some(index) = content_index {
                    if state.live.thinking_block_index.is_some_and(|open| open != index) {
                        state.live.fresh_thinking_block = true;
                    }
                    state.live.thinking_block_index = Some(index);
                }
                changed |= append_block(state, ContentBlock::Thinking { thinking }, at_ms);
            }
            MessageDelta::ThinkingStart { content_index } => {
                state.live.fresh_thinking_block = true;
                state.live.thinking_block_index = content_index;
            }
            MessageDelta::ThinkingEnd {
                content_index: _,
                content,
            } => {
                if end_thinking(state, content, at_ms) {
                    changed = true;
                }
                state.live.thinking_block_index = None;
            }
        }
    }
    if changed {
        let message = state.live.draft.clone().expect("changed draft");
        vec![EventBody::MessageUpsert { message }]
    } else {
        Vec::new()
    }
}

/// Replaces the accumulated content of the thinking block just ended with the
/// harness's authoritative content.
fn end_thinking(state: &mut ThreadState, content: String, at_ms: i64) -> bool {
    let has_blocks = state.live.draft.as_ref().is_some_and(|draft| matches!(
        &draft.content,
        MessageContent::Blocks(blocks) if !blocks.is_empty()
    ));
    // An end with nothing to say and nothing to close is a no-op rather than a
    // fresh draft sitting open.
    if content.trim().is_empty() && !has_blocks {
        return false;
    }
    let draft = draft(state, at_ms);
    let MessageContent::Blocks(blocks) = &mut draft.content else {
        return false;
    };
    match blocks.last_mut() {
        Some(ContentBlock::Thinking { thinking }) => {
            if *thinking == content {
                return false;
            }
            *thinking = content;
            true
        }
        _ => {
            if content.trim().is_empty() {
                return false;
            }
            blocks.push(ContentBlock::Thinking {
                thinking: raw::clip(&content, THOUGHT_CHARS),
            });
            true
        }
    }
}

fn apply_message_end(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let message = record.get("message");
    let role = message.and_then(|m| m.get("role")).and_then(Value::as_str);
    match role.unwrap_or("") {
        "user" => {
            let echo_content = message.and_then(|m| m.get("content"));
            let text = raw::content_text(echo_content);
            if text.is_empty() {
                return Vec::new();
            }
            // Pi echoes every prompt it takes, including the ones this daemon sent
            // and the ones it only queued. What the echo means depends on which:
            // a prompt already on screen echoes as a duplicate to skip, and a
            // prompt Pi was holding appears now, carrying the intent it went out
            // with. Counting them rather than matching text keeps a prompt the user
            // genuinely sent twice as two rows.
            let remembered = take_pending(state, &text);
            let (content, intent) = match remembered {
                Some(pending) => {
                    if pending.intent.is_none() {
                        return Vec::new();
                    }
                    let content = if pending.files.is_empty() {
                        blocks_from_content(echo_content)
                    } else {
                        prompt_content(&pending.display_text, &pending.images, &pending.files)
                    };
                    (content, pending.intent)
                }
                None => (blocks_from_content(echo_content), None),
            };
            let row = push_message(
                state,
                MessageRole::User,
                content,
                at_ms,
                intent,
                None,
            );
            touch(state, at_ms);
            vec![
                EventBody::MessageUpsert { message: row },
                thread_upsert(state),
            ]
        }
        "assistant" => {
            let content = message.and_then(|m| m.get("content"));
            let text = raw::content_text(content);
            let calls = raw::content_calls(content);
            let content_thoughts = raw::content_thoughts(content);
            // Some hosts stream reasoning but leave it out of the final message.
            // The draft is what the client already drew, so its thinking blocks
            // survive here instead of disappearing at `message_end`.
            let streamed_thinking: Vec<ContentBlock> = state
                .live
                .draft
                .as_ref()
                .and_then(|draft| draft.content.blocks())
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter(|block| matches!(block, ContentBlock::Thinking { .. }))
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            let at = message
                .and_then(|m| m.get("timestamp"))
                .and_then(Value::as_i64);
            let stop_reason = message
                .and_then(|m| m.get("stopReason"))
                .and_then(Value::as_str)
                .map(str::to_owned);
            // Kept for `agent_settled`, which arrives without an outcome of its
            // own. Recorded before the empty check: the row Pi sends for a failed
            // request can carry nothing to show.
            state.live.stop_reason = stop_reason.clone();
            // Pi, omp and ei report one response's buckets on the assistant
            // message itself (not a cumulative `usage_update`), so these are the
            // agents whose message_end adds to the thread's running meter.
            let reported_usage = reported_message_usage(state, message);

            if text.is_empty()
                && calls.is_empty()
                && content_thoughts.is_empty()
                && streamed_thinking.is_empty()
            {
                // Nothing to show. A draft that said something is still dropped:
                // Pi's own final content is the authority on this message.
                let mut events = Vec::new();
                drop_draft(state, &mut events);
                if let Some(usage) = reported_usage {
                    events.push(merge_reported_usage(state, usage));
                }
                return events;
            }

            // The draft keeps its id, so the rows a client already has for the
            // streaming text are updated rather than duplicated.
            let id = match state.live.draft.take() {
                Some(draft) => draft.id,
                None => next_message_id(state, &state.shell.id.clone()),
            };
            let (output_tokens, duration_ms) = raw::response_timing(message);
            let mut content_blocks = blocks_from_content(content);
            if content_thoughts.is_empty() && !streamed_thinking.is_empty() {
                let mut blocks = match content_blocks {
                    MessageContent::Blocks(blocks) => blocks,
                    MessageContent::Text(text) if text.is_empty() => Vec::new(),
                    MessageContent::Text(text) => vec![ContentBlock::Text { text }],
                };
                for block in streamed_thinking.into_iter().rev() {
                    blocks.insert(0, block);
                }
                content_blocks = MessageContent::Blocks(blocks);
            }
            let thoughts: Vec<String> = content_blocks
                .blocks()
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter_map(|block| match block {
                            ContentBlock::Thinking { thinking } => Some(thinking.clone()),
                            _ => None,
                        })
                        .collect()
                })
                .unwrap_or_default();
            let row = Message {
                id: id.clone(),
                thread_id: state.shell.id.clone(),
                run_id: state.shell.run.as_ref().map(|run| run.id.clone()),
                role: MessageRole::Assistant,
                content: content_blocks,
                thinking: thoughts
                    .iter()
                    .map(|thought| raw::clip(thought, THOUGHT_CHARS))
                    .collect(),
                at_ms: Some(at.unwrap_or(at_ms)),
                intent: None,
                stop_reason,
                output_tokens,
                duration_ms,
                streaming: false,
                through_seq: Seq::ZERO,
            };
            Arc::make_mut(&mut state.messages).push(row.clone());
            state.messages_total += 1;
            if state.messages.len() > MESSAGES_PER_THREAD {
                let excess = state.messages.len() - MESSAGES_PER_THREAD;
                Arc::make_mut(&mut state.messages).drain(0..excess);
            }

            let mut events = Vec::new();
            // The message carries the calls it asked for. Ones already answered
            // keep the outcome the live rows learned; the rest are still running.
            for spec in &calls {
                let known = find_call(state, &spec.id);
                let call = Call {
                    id: spec.id.clone(),
                    thread_id: state.shell.id.clone(),
                    message_id: id.clone(),
                    name: spec.name.clone(),
                    arguments: spec.arguments.clone(),
                    state: known
                        .as_ref()
                        .map(|call| call.state)
                        .unwrap_or(CallState::Running),
                    output: known.as_ref().and_then(|call| call.output.clone()),
                    details: known.as_ref().and_then(|call| call.details.clone()),
                    started_at_ms: known
                        .as_ref()
                        .and_then(|call| call.started_at_ms)
                        .or(Some(at.unwrap_or(at_ms))),
                    ended_at_ms: known.as_ref().and_then(|call| call.ended_at_ms),
                    through_seq: Seq::ZERO,
                };
                upsert_call(state, &call);
                events.push(EventBody::CallUpsert { call });
                if let Some(items) = todo_items_from_tool(&spec.name, spec.arguments.as_ref())
                    && let Some(todo) = replace_todos(state, items)
                {
                    events.push(todo);
                }
            }
            state
                .live
                .live_calls
                .retain(|call| !calls.iter().any(|spec| spec.id == call.id));
            touch(state, at_ms);
            events.push(EventBody::MessageUpsert { message: row });
            if let Some(usage) = reported_usage {
                events.push(merge_reported_usage(state, usage));
            }
            events.push(thread_upsert(state));
            events
        }
        // A tool result is not a transcript row: it says how a call ended.
        "toolResult" => {
            let Some(call_id) = message
                .and_then(|m| m.get("toolCallId"))
                .and_then(Value::as_str)
            else {
                return Vec::new();
            };
            let failed = message
                .and_then(|m| m.get("isError"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let output = raw::clip(
                &raw::result_text(message.and_then(|m| m.get("content"))),
                OUTPUT_CHARS,
            );
            update_call(state, call_id, failed, &output, None, at_ms)
        }
        _ => Vec::new(),
    }
}

/// One context compaction, as an agent's translator reports it.
///
/// The marker is a system row: the agent replaced the earlier transcript for its
/// own context, but the rows stay on screen, so all this row adds is the event and
/// whatever the agent said about it. The row is appended where the compaction
/// happened; the store's own order keeps it there across a reload.
fn apply_compaction(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let summary = record
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let items = record.get("items").and_then(Value::as_u64);
    let tokens_before = record.get("tokensBefore").and_then(Value::as_u64);
    push_compaction(state, summary, items, tokens_before, at_ms)
}

fn push_compaction(
    state: &mut ThreadState,
    summary: String,
    items: Option<u64>,
    tokens_before: Option<u64>,
    at_ms: i64,
) -> Vec<EventBody> {
    let row = push_message(
        state,
        MessageRole::System,
        MessageContent::Blocks(vec![ContentBlock::Compaction {
            summary,
            items,
            tokens_before,
        }]),
        at_ms,
        None,
        None,
    );
    touch(state, at_ms);
    vec![
        EventBody::MessageUpsert { message: row },
        thread_upsert(state),
    ]
}

/// The end of a compaction as Pi or omp announces it.
///
/// Pi writes `compaction_end`; omp writes `auto_compaction_end` and
/// `manual_compaction_end`. All three carry the outcome as `result`, and all three
/// can end without one: aborted, skipped because there was nothing to compact, or
/// failed with `errorMessage`. Those leave no row — a compaction that did not
/// happen is not news.
fn apply_compaction_end(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    if record.get("aborted").and_then(Value::as_bool).unwrap_or(false)
        || record.get("skipped").and_then(Value::as_bool).unwrap_or(false)
    {
        return Vec::new();
    }
    let Some(result) = record.get("result").filter(|result| result.is_object()) else {
        return Vec::new();
    };
    let summary = result
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let tokens_before = result.get("tokensBefore").and_then(Value::as_u64);
    push_compaction(state, summary, None, tokens_before, at_ms)
}

fn add_counts(previous: Option<u64>, next: Option<u64>) -> Option<u64> {
    match (previous, next) {
        (Some(previous), Some(next)) => Some(previous.saturating_add(next)),
        (previous, None) => previous,
        (None, next) => next,
    }
}

fn usage_from_message(message: Option<&Value>) -> Option<Usage> {
    let usage = message?.get("usage")?;
    let count = |key: &str| usage.get(key).and_then(Value::as_u64);
    let usage = Usage {
        thread_id: String::new(),
        context_used: None,
        context_size: None,
        input_tokens: count("input"),
        output_tokens: count("output"),
        cache_read_tokens: count("cacheRead"),
        cache_write_tokens: count("cacheWrite"),
        through_seq: Seq::ZERO,
    };
    (!usage.is_empty()).then_some(usage)
}

/// The per-response usage a Pi-family assistant message carries, when this
/// thread's agent is one that reports it there. Claude, Codex, DeepSeek Harness
/// and agy send cumulative `usage_update` records instead; reading their message
/// bodies as well would count the same tokens twice.
fn reported_message_usage(state: &ThreadState, message: Option<&Value>) -> Option<Usage> {
    matches!(state.shell.agent, AgentKind::Pi | AgentKind::Omp | AgentKind::Ei)
        .then(|| message.and_then(|message| usage_from_message(Some(message))))
        .flatten()
}

/// Adds one assistant response's buckets to the cumulative meter and returns the
/// whole-row event the store projects. This is the same running total the agents
/// that emit `usage_update` maintain for themselves.
fn merge_reported_usage(state: &mut ThreadState, mut usage: Usage) -> EventBody {
    usage.thread_id = state.shell.id.clone();
    if let Some(previous) = &state.usage {
        usage.input_tokens = add_counts(previous.input_tokens, usage.input_tokens);
        usage.output_tokens = add_counts(previous.output_tokens, usage.output_tokens);
        usage.cache_read_tokens = add_counts(previous.cache_read_tokens, usage.cache_read_tokens);
        usage.cache_write_tokens = add_counts(previous.cache_write_tokens, usage.cache_write_tokens);
        usage.context_used = previous.context_used;
        usage.context_size = previous.context_size;
    }
    state.usage = Some(usage.clone());
    EventBody::UsageReplace { usage }
}

fn apply_tool_start(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    state.next_call += 1;
    let id = record
        .get("toolCallId")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| format!("{}-call{}", state.shell.id, state.next_call));
    let name = record
        .get("toolName")
        .and_then(Value::as_str)
        .unwrap_or("a tool")
        .to_owned();
    let arguments = record.get("args").filter(|args| args.is_object()).cloned();
    // A plan tool replaces the thread's todo list as it is called. Hooked here
    // as well as in message_end because a host can announce a call either way
    // first; replace_todos drops the second copy as unchanged.
    let todo_event = todo_items_from_tool(&name, arguments.as_ref())
        .and_then(|items| replace_todos(state, items));

    // Pi announces the call twice: in the assistant row that asked for it, and as
    // the tool starts. Whichever came first owns the call, and the row it names
    // owns it too. A call already on a row therefore adds nothing here — and must
    // not open a draft of its own, because a draft that ends up holding nothing
    // else is dropped when the turn ends, and dropping a row takes its calls with
    // it. That is how a finished call disappeared from the transcript.
    if find_call(state, &id).is_some() {
        return todo_event.into_iter().collect();
    }

    let message_id = draft(state, at_ms).id.clone();
    let call = Call {
        id: id.clone(),
        thread_id: state.shell.id.clone(),
        message_id,
        name,
        arguments: arguments.clone(),
        state: CallState::Running,
        output: None,
        details: None,
        started_at_ms: Some(at_ms),
        ended_at_ms: None,
        through_seq: Seq::ZERO,
    };
    upsert_call(state, &call);
    state.live.live_calls.push(call.clone());
    append_block(
        state,
        ContentBlock::ToolCall {
            id,
            name: call.name.clone(),
            arguments: arguments.unwrap_or(Value::Null),
        },
        at_ms,
    );
    let mut events = vec![
        EventBody::CallUpsert { call },
        EventBody::MessageUpsert {
            message: state.live.draft.clone().expect("draft opened above"),
        },
    ];
    events.extend(todo_event);
    events
}

fn apply_tool_end(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let call_id = record
        .get("toolCallId")
        .and_then(Value::as_str)
        .unwrap_or("");
    let failed = record
        .get("isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let output = raw::clip(&raw::result_text(record.get("result")), OUTPUT_CHARS);
    // ei reports a structured result beside the text for tools whose answer is
    // more than words (fetch, codemode, subagents, peers, diffs). Keep it whole:
    // a client draws a tool-specific card from it, and only ei knows the shape.
    let details = record
        .get("result")
        .and_then(|result| result.get("details"))
        .filter(|details| !details.is_null())
        .cloned();
    update_call(state, call_id, failed, &output, details, at_ms)
}

/// Replaces a running call's presentation details without settling it.
///
/// A `run_code` program reports each sub-call it dispatches this way: the program
/// is still running, but the row that draws it has more to show. The update is
/// dropped for a call this fold never saw, because there is no row to change and
/// inventing one would put a call in a message that never asked for it.
fn apply_tool_update(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let call_id = record
        .get("toolCallId")
        .and_then(Value::as_str)
        .unwrap_or("");
    if call_id.is_empty() {
        return Vec::new();
    }
    let Some(mut call) = find_call(state, call_id) else {
        return Vec::new();
    };
    if let Some(details) = record.get("details").filter(|details| !details.is_null()) {
        call.details = Some(details.clone());
    }
    call.through_seq = Seq::ZERO;
    upsert_call(state, &call);
    for live in state.live.live_calls.iter_mut() {
        if live.id == call_id {
            *live = call.clone();
        }
    }
    vec![EventBody::CallUpsert { call }]
}

/// Records how a call ended. The answer belongs to the live row while the run is
/// inside the call and to the message that asked for it once that message is
/// recorded — which of the two came first is Pi's business, so both are told.
fn update_call(
    state: &mut ThreadState,
    call_id: &str,
    failed: bool,
    output: &str,
    details: Option<Value>,
    at_ms: i64,
) -> Vec<EventBody> {
    if call_id.is_empty() {
        return Vec::new();
    }
    let existing = find_call(state, call_id);
    // The row that asked for the call keeps it. A draft opened afterwards is not
    // that row, and moving the call onto it would leave the published row without
    // the work it did — and the draft, if it holds nothing else, is dropped.
    let message_id = existing
        .as_ref()
        .map(|call| call.message_id.clone())
        .filter(|id| !id.is_empty())
        .or_else(|| state.live.draft.as_ref().map(|draft| draft.id.clone()))
        .unwrap_or_default();
    let call = Call {
        id: call_id.to_owned(),
        thread_id: state.shell.id.clone(),
        message_id,
        name: existing
            .as_ref()
            .map(|call| call.name.clone())
            .unwrap_or_else(|| "a tool".to_owned()),
        arguments: existing.as_ref().and_then(|call| call.arguments.clone()),
        state: if failed {
            CallState::Failed
        } else {
            CallState::Done
        },
        output: if output.is_empty() {
            existing.as_ref().and_then(|call| call.output.clone())
        } else {
            Some(output.to_owned())
        },
        details: details.or_else(|| existing.as_ref().and_then(|call| call.details.clone())),
        started_at_ms: existing
            .as_ref()
            .and_then(|call| call.started_at_ms)
            .or(Some(at_ms)),
        ended_at_ms: Some(at_ms),
        through_seq: Seq::ZERO,
    };
    upsert_call(state, &call);
    for live in state.live.live_calls.iter_mut() {
        if live.id == call_id {
            *live = call.clone();
        }
    }
    vec![EventBody::CallUpsert { call }]
}

fn apply_agent_start(state: &mut ThreadState, at_ms: i64) -> Vec<EventBody> {
    // Each run has its own outcome: a failure from the turn before says nothing
    // about this one.
    state.live.stop_reason = None;
    {
        let run = run_for(state, at_ms);
        run.status = RunStatus::Running;
        run.outcome_unknown = false;
        run.started_at_ms.get_or_insert(at_ms);
        run.completed_at_ms = None;
    }
    state.shell.status = ThreadStatus::Running;
    state.runtime.state = RuntimeState::Running;
    state.runtime.started_at_ms.get_or_insert(at_ms);
    state.live.started_at_ms.get_or_insert(at_ms);
    touch(state, at_ms);
    let mut events = Vec::new();
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events.push(runtime_upsert(state));
    events
}

/// Drops a failed model attempt's streamed draft before its retry starts.
///
/// The next attempt streams from scratch; letting the failed attempt's text stay
/// would splice two replies into one row. Only the draft is discarded, never a
/// committed message.
fn apply_live_reset(state: &mut ThreadState, at_ms: i64) -> Vec<EventBody> {
    let mut events = Vec::new();
    let draft_id = state.live.draft.as_ref().map(|draft| draft.id.clone());
    drop_draft(state, &mut events);
    if let Some(id) = draft_id {
        Arc::make_mut(&mut state.calls).retain(|call| call.message_id != id);
    }
    state.live.live_calls.clear();
    state.live.fresh_thinking_block = false;
    state.live.thinking_block_index = None;
    state.live.stop_reason = None;
    if !events.is_empty() {
        touch(state, at_ms);
    }
    events
}

/// Adds a daemon-owned notice row (retry, plan mode, todo list or goal) to the
/// transcript. The row carries text only and never enters model context.
fn apply_notice(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let Some(text) = record
        .get("text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    else {
        return Vec::new();
    };
    let row = push_message(
        state,
        MessageRole::System,
        MessageContent::Text(text.to_owned()),
        at_ms,
        None,
        None,
    );
    touch(state, at_ms);
    vec![
        EventBody::MessageUpsert { message: row },
        thread_upsert(state),
    ]
}

/// A cancelled turn is a stop the person asked for, not a provider failure: the
/// row keeps what was already streamed and the run ends interrupted.
fn apply_agent_aborted(state: &mut ThreadState, at_ms: i64) -> Vec<EventBody> {
    let mut events = Vec::new();
    finalize_draft(state, at_ms, &mut events);
    state.live = LiveTurn::default();
    if let Some(run) = state
        .shell
        .run
        .as_mut()
        .filter(|run| run.is_open() || run.outcome_unknown)
    {
        run.status = RunStatus::Interrupted;
        run.completed_at_ms = Some(at_ms);
        run.outcome_unknown = false;
    }
    state.shell.status = ThreadStatus::Interrupted;
    touch(state, at_ms);
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events
}

fn apply_agent_settled(state: &mut ThreadState, at_ms: i64) -> Vec<EventBody> {
    // Pi settles a turn whatever ended it, including a provider error, and a
    // retried error is replaced by the last message it sent. The run says which
    // of the two outcomes this was, so a client does not report a failure as a
    // finished turn.
    let failed = state.live.stop_reason.as_deref() == Some("error");
    let mut events = Vec::new();
    finalize_draft(state, at_ms, &mut events);
    state.live = LiveTurn::default();
    if let Some(run) = state.shell.run.as_mut() {
        run.status = if failed {
            RunStatus::Failed
        } else {
            RunStatus::Completed
        };
        run.completed_at_ms = Some(at_ms);
        run.outcome_unknown = false;
    }
    state.shell.status = if failed {
        ThreadStatus::Failed
    } else {
        ThreadStatus::Completed
    };
    state.runtime.state = RuntimeState::Running;
    touch(state, at_ms);
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events
}

fn apply_process_exit(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    // Whatever this process was going to echo dies with it: Pi's queue is not part
    // of the session file, and a prompt it had accepted but not written is not
    // coming back. They are dropped rather than kept, because a runtime with a
    // remembered prompt is one the daemon will not reclaim — it reads as a turn
    // about to start — and an echo that never arrives would leave it that way for
    // good.
    state.pending_prompts.clear();
    // Two different things reach here. The daemon may have retired an idle
    // runtime to make room for another thread, which is a decision: nothing was
    // interrupted, nothing went wrong, and the next command resumes the same
    // session. Or the process died, which is a failure the user has to see. The
    // bridge knows which, because only the daemon calls `close`, and it says so on
    // this record.
    if record.get("stopped").and_then(Value::as_bool) == Some(true)
        && !state.shell.run.as_ref().is_some_and(|run| run.is_open())
    {
        let mut events = Vec::new();
        drop_draft(state, &mut events);
        state.live = LiveTurn::default();
        // A retired process cannot settle an unknown turn either. The run stays
        // interrupted; only the reason another submission waits is gone.
        let resolved_unknown = state
            .shell
            .run
            .as_mut()
            .is_some_and(|run| std::mem::take(&mut run.outcome_unknown));
        state.runtime.state = RuntimeState::Absent;
        state.runtime.epoch = None;
        state.runtime.started_at_ms = None;
        // A question belongs to the process that asked it, and that process is
        // gone; the runtime row has no error, because nothing failed.
        state.runtime.dialog = None;
        state.runtime.last_error = None;
        touch(state, at_ms);
        if resolved_unknown {
            events.extend(run_upsert(state));
            events.push(thread_upsert(state));
        }
        events.push(runtime_upsert(state));
        return events;
    }

    let mut events = Vec::new();
    finalize_draft(state, at_ms, &mut events);
    state.live = LiveTurn::default();
    state.runtime.dialog = None;
    let mut interrupted_run = None;
    if let Some(run) = state
        .shell
        .run
        .as_mut()
        .filter(|run| run.is_open() || run.outcome_unknown)
    {
        if run.is_open() {
            // No prompt has been dispatched during preparation. A process dying
            // there is a known failed submission, even if its exit races the
            // worker.
            let preparing = run.status == RunStatus::Preparing;
            run.status = if preparing { RunStatus::Failed } else { RunStatus::Interrupted };
            run.completed_at_ms = Some(at_ms);
            if !preparing {
                interrupted_run = Some(run.id.clone());
            }
        }
        // Whether this exit closed the turn or arrived after a dispatch timeout,
        // the process that could still report the turn is gone. An interrupted
        // run is history from here on, not a reason to refuse the next prompt.
        run.outcome_unknown = false;
        state.shell.status = run.status.into();
    }
    state.runtime.state = RuntimeState::Gone;
    state.runtime.epoch = record
        .get("epoch")
        .and_then(Value::as_str)
        .map(str::to_owned);
    state.runtime.last_error = Some(
        if record.get("stopped").and_then(Value::as_bool) == Some(true) {
            // Retired while a turn was still open: the daemon stopped the process, so
            // the run cannot finish, and no answer is coming for it.
            "the daemon stopped this thread's Pi process while a run was still going".to_owned()
        } else {
            "Pi closed the RPC connection. Restart the app to reconnect.".to_owned()
        },
    );
    touch(state, at_ms);
    if let Some(run_id) = interrupted_run {
        events.push(EventBody::Interrupted {
            runtime_id: state.runtime.id.clone(),
            run_id: Some(run_id),
            reason: "Pi closed the RPC connection.".to_owned(),
        });
    } else {
        events.push(EventBody::BridgeError {
            message: state.runtime.last_error.clone().unwrap_or_default(),
        });
    }
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events.push(runtime_upsert(state));
    events
}

/// The agent ended a turn in failure.
///
/// Pi reports this by exiting, and the exit closes the run. A transport that
/// outlives its failed turn — DeepSeek Harness, whose host serves many sessions —
/// has no exit to report, so it says so on the stream instead. Without this the run would stay open and
/// the thread would read as working forever, with nothing to see and no way to
/// send the next prompt.
fn apply_agent_failed(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let message = record
        .get("error")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .unwrap_or("the agent failed this turn")
        .to_owned();
    let mut events = Vec::new();
    finalize_draft(state, at_ms, &mut events);
    state.live = LiveTurn::default();
    if let Some(run) = state.shell.run.as_mut().filter(|run| run.is_open() || run.outcome_unknown) {
        run.status = RunStatus::Failed;
        run.completed_at_ms = Some(at_ms);
        run.outcome_unknown = false;
    }
    state.shell.status = ThreadStatus::Failed;
    touch(state, at_ms);
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events.push(EventBody::BridgeError { message });
    events
}

fn apply_bridge_error(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let mut events = Vec::new();
    drop_draft(state, &mut events);
    state.live = LiveTurn::default();
    events.push(EventBody::BridgeError {
        message: record
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Pi's RPC stream returned an error.")
            .to_owned(),
    });
    events
}

/// One background job appeared or changed. The job is kept newest-first, which is
/// the order a status list reads in.
fn apply_job(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let (Some(id), Some(label)) = (
        record.get("id").and_then(Value::as_str),
        record.get("label").and_then(Value::as_str),
    ) else {
        return Vec::new();
    };
    let status = record
        .get("status")
        .and_then(Value::as_str)
        .and_then(JobStatus::from_stored)
        .unwrap_or(JobStatus::Running);
    let job = Job {
        id: id.to_owned(),
        thread_id: state.shell.id.clone(),
        label: label.to_owned(),
        kind: record
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        status,
        detail: record
            .get("detail")
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(str::to_owned),
        output: record
            .get("output")
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(str::to_owned),
        started_at_ms: record
            .get("startedAt")
            .and_then(Value::as_i64)
            .unwrap_or(state.shell.updated_at_ms),
        completed_at_ms: record.get("completedAt").and_then(Value::as_i64),
        through_seq: Seq::ZERO,
    };
    let existing = state.jobs.iter().position(|row| row.id == job.id);
    match existing {
        Some(index) if state.jobs[index] == job => return Vec::new(),
        Some(index) => {
            // Keep the list in its own order: a job that changes status does not
            // become newer than the one started after it.
            state.jobs[index] = job.clone();
        }
        None => {
            let at = state
                .jobs
                .iter()
                .position(|row| row.started_at_ms < job.started_at_ms)
                .unwrap_or(state.jobs.len());
            state.jobs.insert(at, job.clone());
        }
    }
    vec![EventBody::JobUpsert { job }]
}

/// The host no longer lists a job. A row nobody lists is gone, not finished: its
/// last status was already sent.
fn apply_job_remove(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let Some(id) = record.get("id").and_then(Value::as_str) else {
        return Vec::new();
    };
    let Some(index) = state.jobs.iter().position(|row| row.id == id) else {
        return Vec::new();
    };
    state.jobs.remove(index);
    vec![EventBody::JobRemove {
        job_id: id.to_owned(),
    }]
}

/// The agent changed the work mode itself — a `/permission` line, or a switch its
/// own UI made. The row follows the agent, because the agent is what enforces it.
fn apply_work_mode(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let Some(mode) = record.get("mode").and_then(Value::as_str) else {
        return Vec::new();
    };
    if mode.is_empty() || state.shell.work_mode == mode {
        return Vec::new();
    }
    state.shell.work_mode = mode.to_owned();
    vec![thread_upsert(state)]
}

/// The agent chose a new thinking level on its own — an effort line run from its
/// own UI, for example, or a switch the host made. The row follows the agent: the
/// composer and the mobile shell show the level the agent is actually running.
fn apply_thinking_level(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let Some(level) = record.get("level").and_then(Value::as_str).filter(|level| !level.is_empty()) else {
        return Vec::new();
    };
    if state.shell.thinking_level.as_deref() == Some(level) {
        return Vec::new();
    }
    state.shell.thinking_level = Some(level.to_owned());
    vec![thread_upsert(state)]
}

/// What the agent has spent. The record carries the whole picture it knows — an
/// absent field is "this agent does not report that", not "unchanged" — and the
/// row is replaced as one entity, so a client that missed three updates still
/// reads the same numbers.
fn apply_usage(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let count = |key: &str| record.get(key).and_then(Value::as_u64);
    let usage = Usage {
        thread_id: state.shell.id.clone(),
        context_used: count("contextUsed"),
        context_size: count("contextSize"),
        input_tokens: count("inputTokens"),
        output_tokens: count("outputTokens"),
        cache_read_tokens: count("cacheReadTokens"),
        cache_write_tokens: count("cacheWriteTokens"),
        through_seq: Seq::ZERO,
    };
    if usage.is_empty() || state.usage.as_ref() == Some(&usage) {
        return Vec::new();
    }
    state.usage = Some(usage.clone());
    vec![EventBody::UsageReplace { usage }]
}

/// Replaces the thread's todo list when a canonical snapshot differs. An
/// unchanged write is a no-op, so a host that reports the same list twice (an
/// event and a projection, or a message and a tool start) cannot bounce a
/// second event back.
fn replace_todos(state: &mut ThreadState, items: Vec<TodoItem>) -> Option<EventBody> {
    if state.todos.items == items {
        return None;
    }
    let todos = TodoList {
        thread_id: state.shell.id.clone(),
        items,
        through_seq: Seq::ZERO,
    };
    state.todos = todos.clone();
    Some(EventBody::TodoReplace { todos })
}

fn parse_todo_status(raw: &str) -> TodoStatus {
    match raw {
        "completed" | "done" => TodoStatus::Completed,
        "in_progress" | "inProgress" | "in-progress" | "active" => TodoStatus::InProgress,
        _ => TodoStatus::Pending,
    }
}

fn parse_todo_items(items: &[Value], content_key: &str) -> Vec<TodoItem> {
    items
        .iter()
        .filter_map(|item| {
            let content = item
                .get(content_key)
                .or_else(|| item.get("content"))
                .and_then(Value::as_str)?
                .trim();
            if content.is_empty() {
                return None;
            }
            Some(TodoItem {
                content: content.to_owned(),
                status: parse_todo_status(
                    item.get("status").and_then(Value::as_str).unwrap_or("pending"),
                ),
            })
        })
        .collect()
}

/// The canonical todo snapshot a plan tool carries in its arguments.
///
/// Claude Code, omp and compatible Pi extensions call their list tool
/// `TodoWrite` with a `todos` array; Codex and omp's planning tool is
/// `update_plan` with a `plan` array of steps. Both carry content and status;
/// only the field names and Codex's camelCase `inProgress` differ. Any other
/// tool, or a malformed argument object, leaves the list alone.
fn todo_items_from_tool(name: &str, args: Option<&Value>) -> Option<Vec<TodoItem>> {
    let args = args?;
    let (field, content_key) = match name.to_ascii_lowercase().as_str() {
        "todowrite" | "todo_write" | "write_todos" => ("todos", "content"),
        "update_plan" | "updateplan" => ("plan", "step"),
        "todo" if args.get("todos").is_some() => ("todos", "content"),
        _ => return None,
    };
    let items = args.get(field)?.as_array()?;
    Some(parse_todo_items(items, content_key))
}

/// Replaces a thread's todo list with the complete snapshot a translator
/// recorded. The latest snapshot wins; the fold keeps it as thread state.
fn apply_todos(state: &mut ThreadState, record: &Value) -> Vec<EventBody> {
    let items = record
        .get("todos")
        .and_then(Value::as_array)
        .map(|items| parse_todo_items(items, "content"))
        .unwrap_or_default();
    replace_todos(state, items).into_iter().collect()
}

fn apply_ui_request(state: &mut ThreadState, record: &Value, at_ms: i64) -> Vec<EventBody> {
    let method = record.get("method").and_then(Value::as_str).unwrap_or("");
    let Some(kind) = dialog_kind(method) else {
        return Vec::new();
    };
    // Pi's own words, kept whole: a client has to draw the question without
    // asking again, and an answer is only valid for the id Pi is waiting on.
    state.runtime.dialog = Some(Dialog {
        id: record
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("dialog")
            .to_owned(),
        kind,
        title: record
            .get("title")
            .and_then(Value::as_str)
            .map(str::to_owned),
        message: record
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_owned),
        placeholder: record
            .get("placeholder")
            .and_then(Value::as_str)
            .map(str::to_owned),
        prefill: record
            .get("prefill")
            .and_then(Value::as_str)
            .map(str::to_owned),
        options: record
            .get("options")
            .and_then(Value::as_array)
            .map(|options| {
                options
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default(),
        questions: ask_questions(record),
        timeout_ms: record.get("timeout").and_then(Value::as_i64),
        asked_at_ms: at_ms,
    });
    {
        let run = run_for(state, at_ms);
        run.status = RunStatus::Waiting;
    }
    state.shell.status = ThreadStatus::Waiting;
    state.runtime.state = RuntimeState::Waiting;
    touch(state, at_ms);
    let mut events = Vec::new();
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events.push(runtime_upsert(state));
    events
}

/// Clears the question a runtime is blocked on and un-pauses what it was holding.
///
/// Two routes reach this: Pi's own `extension_ui_response` on the record stream
/// (its `timeout` resolving the dialog on Pi's side counts too), and this daemon
/// sending an answer that Pi accepted. Both mean nobody is blocked any more, and
/// there is one rule for what that does to the run, so it lives here once.
fn end_dialog_wait(state: &mut ThreadState, at_ms: i64) -> Vec<EventBody> {
    state.runtime.dialog = None;
    let was_waiting = state
        .shell
        .run
        .as_ref()
        .is_some_and(|run| run.status == RunStatus::Waiting);
    if was_waiting {
        if let Some(run) = state.shell.run.as_mut() {
            run.status = RunStatus::Running;
        }
        state.shell.status = ThreadStatus::Running;
        state.runtime.state = RuntimeState::Running;
    }
    touch(state, at_ms);
    let mut events = Vec::new();
    events.extend(run_upsert(state));
    events.push(thread_upsert(state));
    events.push(runtime_upsert(state));
    events
}

/// Pi's own answer arrived — from this daemon, or from Pi resolving the dialog on
/// its side when its `timeout` passed.
fn apply_ui_response(state: &mut ThreadState, at_ms: i64) -> Vec<EventBody> {
    if state.runtime.dialog.is_none() {
        return Vec::new();
    }
    end_dialog_wait(state, at_ms)
}

/// Discards the row being written instead of publishing it.
///
/// A client has already been shown the row — the first streamed token emitted it —
/// so dropping it silently would leave a reply on screen that never was. The
/// removal takes its calls with it, which is what `MessageRemove` means.
fn drop_draft(state: &mut ThreadState, events: &mut Vec<EventBody>) {
    let Some(draft) = state.live.draft.take() else {
        return;
    };
    let was_shown = !message_text(&draft).is_empty()
        || draft
            .content
            .blocks()
            .is_some_and(|blocks| !blocks.is_empty());
    if was_shown {
        events.push(EventBody::MessageRemove {
            message_id: draft.id,
        });
    }
}

/// Ends the assistant row that was being written, if anything was said. Pi's
/// `message_end` normally does this; when a turn is cut short instead, the text a
/// user already read stays in the transcript rather than vanishing with the run.
fn finalize_draft(state: &mut ThreadState, at_ms: i64, events: &mut Vec<EventBody>) {
    let Some(mut draft) = state.live.draft.take() else {
        return;
    };
    let has_content = !message_text(&draft).is_empty()
        || draft
            .content
            .blocks()
            .is_some_and(|blocks| !blocks.is_empty());
    if !has_content {
        return;
    }
    // What a client drew as "still being written" is a finished row now: it gets
    // its timestamp, its actions, and no more shimmer.
    draft.streaming = false;
    Arc::make_mut(&mut state.messages).push(draft.clone());
    state.messages_total += 1;
    if state.messages.len() > MESSAGES_PER_THREAD {
        let excess = state.messages.len() - MESSAGES_PER_THREAD;
        Arc::make_mut(&mut state.messages).drain(0..excess);
    }
    refresh_shell(state);
    events.push(EventBody::MessageUpsert { message: draft });
    let _ = at_ms;
}
