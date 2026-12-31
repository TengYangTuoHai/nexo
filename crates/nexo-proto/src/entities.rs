//! The entities the daemon owns, and the identity each one carries.
//!
//! Every row the GUI shows comes from here, and every one of them is addressed by
//! an id that outlives the process that made it. That is the difference from the
//! current app, where a Pi process's own `seq`/`epoch` pair and a message's index
//! in an array are what the UI ends up keying on: a restart changes both, so a
//! reconnect cannot tell "the same message, updated" from "a different message".
//!
//! Who mints what, and how long it stays valid:
//!
//! | Identity | Minted by | Stable across |
//! |---|---|---|
//! | `ProjectId` | daemon, from the checkout path | daemon restarts, GUI restarts |
//! | `ThreadId` | daemon, when a thread is created | everything; it is the row's primary key |
//! | `RuntimeId` | daemon, per Pi process generation | **not** a Pi restart — a new process is a new runtime |
//! | `EpochId` | daemon, naming one Pi process generation | not a restart; it is how a raw Pi event is traced |
//! | `MessageId` | daemon, when a message first appears | restarts, as long as the transcript is the same |
//! | `CallId` | Pi's own tool-call id, kept verbatim | restarts: Pi stores it in the session |
//! | `QueueItemId` | daemon, per queued prompt | a queue rewrite that keeps the same text |
//! | `CommandId` | the GUI, one per user action | reconnects: it is the idempotency key |
//! | `SubscriptionId` | the GUI, one per open subscription | the subscription it opened |
//! | `StoreId` | daemon, once per state directory | daemon restarts: it names the store, not the process |
//!
//! Timestamps are Unix milliseconds (`i64`) everywhere, named `…AtMs`. The current
//! GUI mixes ISO strings and milliseconds; the protocol has one unit so a page of
//! history and a live event can be compared without parsing.

use crate::seq::Seq;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

pub type ProjectId = String;
pub type ThreadId = String;
pub type RuntimeId = String;
/// Names one Pi process generation. Raw Pi events keep it so a transcript row can
/// be traced back to the process that produced it, but no client keys on it.
pub type EpochId = String;
pub type MessageId = String;
/// Pi's own tool-call id, used verbatim so a call read back from a session file is
/// recognisably the same call.
pub type CallId = String;
pub type QueueItemId = String;
pub type CommandId = String;
pub type SubscriptionId = String;
pub type RunId = String;
pub type StoreId = String;

/// Which agent program runs one thread.
///
/// A thread owns its agent for life: the agents speak different transports, keep
/// different session identities, and resuming a conversation across them is not a
/// thing any of them can do. The row therefore names the agent, the daemon starts
/// that one, and a thread created before this field existed reads as
/// [`AgentKind::Pi`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum AgentKind {
    /// Pi, over its RPC mode.
    #[default]
    Pi,
    /// DeepSeek Harness, over its resident web host.
    Dsh,
    /// OpenAI Codex, over its resident app server.
    Codex,
    /// Claude Code, over its stream-json control channel.
    Claude,
    /// omp, over the RPC mode it shares with Pi.
    Omp,
    /// ei, over its Pi-shaped JSONL RPC protocol.
    Ei,
    /// Google Antigravity, over its official ACP stdio server (`agy acp --stdio`).
    Agy,
}

impl AgentKind {
    /// Every adapted agent, in canonical order.
    pub const ALL: [AgentKind; 7] = [
        AgentKind::Pi,
        AgentKind::Dsh,
        AgentKind::Codex,
        AgentKind::Claude,
        AgentKind::Omp,
        AgentKind::Ei,
        AgentKind::Agy,
    ];

    /// The word the wire and the store use.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            AgentKind::Pi => "pi",
            AgentKind::Dsh => "dsh",
            AgentKind::Codex => "codex",
            AgentKind::Claude => "claude",
            AgentKind::Omp => "omp",
            AgentKind::Ei => "ei",
            AgentKind::Agy => "agy",
        }
    }

    /// The agent a stored row names, `None` for a word this build does not know.
    #[must_use]
    pub fn from_stored(value: &str) -> Option<AgentKind> {
        match value {
            "pi" => Some(AgentKind::Pi),
            "dsh" => Some(AgentKind::Dsh),
            "codex" => Some(AgentKind::Codex),
            "claude" => Some(AgentKind::Claude),
            "omp" => Some(AgentKind::Omp),
            "ei" => Some(AgentKind::Ei),
            "agy" => Some(AgentKind::Agy),
            _ => None,
        }
    }
}

/// How much an agent may do without asking a person: an id the agent owns.
///
/// The choice is the thread's rather than the window's: what a conversation may run
/// unattended is a decision about that conversation, and the agent that enforces it
/// has to be told, not guessed at.
///
/// The ids belong to the agent. Pi asks nothing before a tool call and so enforces
/// nothing; its three ids are T3 Code's words for a preference. DeepSeek Harness
/// defines permission presets that bundle a sandbox mode with an approval policy,
/// and it owns the list — the stock table names `workspace-write` and
/// `danger-full-access`, a profile may add its own (including `read-only`), and
/// `auto` joins a live catalog only while its experimental integration is
/// registered — which is why this is an open id rather than a closed enum: a host
/// may name presets this build has never seen. Claude Code likewise owns its permission
/// modes (`default`, `acceptEdits`, `plan`, `dontAsk`, `auto`,
/// `bypassPermissions`). [`WorkModeOption`] is the catalog that says which ids
/// exist right now.
pub type WorkMode = String;

/// T3 Code's "allow anything without asking", which is what a Pi thread ran with
/// before the field existed.
pub const PI_FULL_ACCESS: &str = "fullAccess";
/// The host preset a harness thread starts on: the workspace is writable, and
/// anything outside it asks.
pub const DSH_WORKSPACE_WRITE: &str = "workspace-write";
/// What a Codex thread starts on: Codex's own default, a writable workspace with
/// approvals for anything the sandbox does not cover.
pub const CODEX_WORKSPACE_WRITE: &str = "workspace-write";
/// The permission mode a Claude Code thread starts on: tools that would change
/// something ask before they run.
pub const CLAUDE_ASK: &str = "default";
/// What an omp thread starts on: reads and writes run, commands ask. omp owns the
/// id (`tools.approvalMode`) and enforces it when its process starts.
pub const OMP_APPROVAL_WRITE: &str = "write";
/// What a Google Antigravity ACP thread starts on: ask before edits and commands,
/// following the user's own Antigravity permission settings.
pub const AGY_DEFAULT: &str = "default";
/// Google Antigravity's auto-approve mode, backed by `agy acp --dangerously-skip-permissions`.
pub const AGY_BYPASS: &str = "bypass";

/// What a freshly created thread of this agent runs with: T3 Code's default for an
/// agent that cannot ask, the host's own default preset for one that can, and
/// Claude Code's ask-first mode.
#[must_use]
pub fn work_mode_for_agent(agent: AgentKind) -> WorkMode {
    match agent {
        AgentKind::Pi => PI_FULL_ACCESS.to_owned(),
        AgentKind::Dsh => DSH_WORKSPACE_WRITE.to_owned(),
        AgentKind::Codex => CODEX_WORKSPACE_WRITE.to_owned(),
        AgentKind::Claude => CLAUDE_ASK.to_owned(),
        AgentKind::Omp => OMP_APPROVAL_WRITE.to_owned(),
        AgentKind::Ei => PI_FULL_ACCESS.to_owned(),
        AgentKind::Agy => AGY_DEFAULT.to_owned(),
    }
}

/// One selectable work mode, as the agent that defines it describes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkModeOption {
    /// The id `threads.setWorkMode` takes.
    pub id: String,
    /// The label a person reads.
    pub name: String,
    /// One sentence on what it means, when the agent says.
    pub description: Option<String>,
}

impl WorkModeOption {
    /// The presets a stock harness configures, for a thread whose host is not
    /// running.
    ///
    /// A live host answers with its own catalog and that answer wins — this list is
    /// only what a thread can be given *before* its process exists, and refusing
    /// every id in that window would make a reclaimed thread's mode impossible to
    /// set. The names are the harness's shipped defaults; a profile that configures
    /// its own presets is described by its own host, not here.
    ///
    /// The stock table names two presets only: `workspace-write` and
    /// `danger-full-access`. A `read-only` preset is one a profile may configure,
    /// and `auto` appears in a live catalog only while the experimental auto-review
    /// integration is registered, so neither belongs in the list a host that is
    /// not running would answer with. The descriptions are the host's own words
    /// for the two shipped defaults.
    #[must_use]
    pub fn dsh_catalog() -> Vec<WorkModeOption> {
        vec![
            // The names are the ids, because that is what the host itself
            // reports: a profile may give a preset a display name, and until one
            // does, the chip must not read differently before and after the host
            // comes up.
            WorkModeOption {
                id: DSH_WORKSPACE_WRITE.to_owned(),
                name: DSH_WORKSPACE_WRITE.to_owned(),
                description: Some(
                    "Write inside the workspace and permitted temporary directories; wider retries require approval."
                        .to_owned(),
                ),
            },
            WorkModeOption {
                id: "danger-full-access".to_owned(),
                name: "danger-full-access".to_owned(),
                description: Some("Full file access without approval prompts.".to_owned()),
            },
        ]
    }

    /// The modes a Pi thread offers: T3 Code's three, none of which Pi enforces.
    ///
    /// They live here rather than in the UI because the daemon is what validates a
    /// choice: a window that offered a mode this daemon refuses would be offering a
    /// button that cannot work.
    #[must_use]
    pub fn pi_catalog() -> Vec<WorkModeOption> {
        vec![
            WorkModeOption {
                id: "supervised".to_owned(),
                name: "Supervised".to_owned(),
                description: Some("Ask before commands and file changes.".to_owned()),
            },
            WorkModeOption {
                id: "autoAcceptEdits".to_owned(),
                name: "Auto-accept edits".to_owned(),
                description: Some("Auto-approve edits, ask before other actions.".to_owned()),
            },
            WorkModeOption {
                id: PI_FULL_ACCESS.to_owned(),
                name: "Full access".to_owned(),
                description: Some("Allow commands and edits without prompts.".to_owned()),
            },
        ]
    }

    /// The modes a Codex thread offers. Codex owns the ids, and each bundles a
    /// sandbox mode with an approval policy:
    ///
    /// * `read-only` runs nothing that writes and never asks — an approval under a
    ///   read-only sandbox could be approved into writing, which is not read-only.
    /// * `workspace-write` writes inside the checkout and asks before escaping it.
    /// * `danger-full-access` writes anywhere without asking.
    #[must_use]
    pub fn codex_catalog() -> Vec<WorkModeOption> {
        vec![
            WorkModeOption {
                id: "read-only".to_owned(),
                name: "read-only".to_owned(),
                description: Some("Read, and run nothing that writes.".to_owned()),
            },
            WorkModeOption {
                id: CODEX_WORKSPACE_WRITE.to_owned(),
                name: CODEX_WORKSPACE_WRITE.to_owned(),
                description: Some("Write inside the workspace; anything else asks.".to_owned()),
            },
            WorkModeOption {
                id: "danger-full-access".to_owned(),
                name: "danger-full-access".to_owned(),
                description: Some("Write anywhere without asking.".to_owned()),
            },
        ]
    }

    /// The permission modes a Claude Code thread offers.
    ///
    /// The ids are Claude Code's own (`PermissionMode`), which is what its
    /// `set_permission_mode` control request takes; `default` is the CLI's canonical
    /// word for its ask-first mode. `bypassPermissions` is offered because the
    /// transport starts the process with the option enabled, and its own catalog
    /// lists it — it still has to be chosen deliberately.
    #[must_use]
    pub fn claude_catalog() -> Vec<WorkModeOption> {
        vec![
            WorkModeOption {
                id: CLAUDE_ASK.to_owned(),
                name: "Ask".to_owned(),
                description: Some("Ask before commands and file changes.".to_owned()),
            },
            WorkModeOption {
                id: "acceptEdits".to_owned(),
                name: "Auto-accept edits".to_owned(),
                description: Some("Auto-approve edits, ask before other actions.".to_owned()),
            },
            WorkModeOption {
                id: "plan".to_owned(),
                name: "Plan".to_owned(),
                description: Some("Read and plan; run nothing that changes anything.".to_owned()),
            },
            WorkModeOption {
                id: "dontAsk".to_owned(),
                name: "Never ask".to_owned(),
                description: Some("Deny anything that is not already allowed.".to_owned()),
            },
            WorkModeOption {
                id: "auto".to_owned(),
                name: "Auto".to_owned(),
                description: Some("Let a classifier approve or deny each action.".to_owned()),
            },
            WorkModeOption {
                id: "bypassPermissions".to_owned(),
                name: "Bypass".to_owned(),
                description: Some("Run commands and edits without asking.".to_owned()),
            },
        ]
    }

    /// The approval modes an omp thread offers.
    ///
    /// The ids are omp's own `tools.approvalMode` values and the names are the
    /// names its settings page shows. omp enforces each by tool tier — read, write,
    /// exec — and reads the mode when its process starts, which is why the daemon
    /// restarts an idle process to apply a change rather than sending a record.
    #[must_use]
    pub fn omp_catalog() -> Vec<WorkModeOption> {
        vec![
            WorkModeOption {
                id: "always-ask".to_owned(),
                name: "Always ask".to_owned(),
                description: Some("Auto-approve read-only tools; ask before writes and commands.".to_owned()),
            },
            WorkModeOption {
                id: "always-ask-cached".to_owned(),
                name: "Ask and remember".to_owned(),
                description: Some("Ask before reading or writing a file; remember the answer per file or folder.".to_owned()),
            },
            WorkModeOption {
                id: OMP_APPROVAL_WRITE.to_owned(),
                name: "Write".to_owned(),
                description: Some("Auto-approve reads and writes; ask before commands.".to_owned()),
            },
            WorkModeOption {
                id: "yolo".to_owned(),
                name: "Yolo".to_owned(),
                description: Some("Auto-approve reads, writes and commands.".to_owned()),
            },
        ]
    }

    /// The bypass option appended to every Antigravity mode catalog, matching
    /// `agy acp --dangerously-skip-permissions`.
    #[must_use]
    pub fn agy_bypass() -> WorkModeOption {
        WorkModeOption {
            id: AGY_BYPASS.to_owned(),
            name: "Bypass".to_owned(),
            description: Some(
                "Auto-approve edits and commands without asking.".to_owned(),
            ),
        }
    }

    /// The modes a Google Antigravity ACP session offers before a live process
    /// answers with its own `modes.availableModes`, plus `bypass` which starts
    /// `agy acp` with `--dangerously-skip-permissions`.
    #[must_use]
    pub fn agy_catalog() -> Vec<WorkModeOption> {
        vec![
            WorkModeOption {
                id: AGY_DEFAULT.to_owned(),
                name: "Default".to_owned(),
                description: Some(
                    "Ask before edits and commands, per your permission settings.".to_owned(),
                ),
            },
            WorkModeOption {
                id: "accept-edits".to_owned(),
                name: "Accept edits".to_owned(),
                description: Some("Approve file edits in the workspace without asking.".to_owned()),
            },
            WorkModeOption {
                id: "auto".to_owned(),
                name: "Auto".to_owned(),
                description: Some(
                    "Approve edits and safe commands; ask before irreversible actions.".to_owned(),
                ),
            },
            WorkModeOption {
                id: "plan".to_owned(),
                name: "Plan".to_owned(),
                description: Some("Plan carefully before executing a task.".to_owned()),
            },
            Self::agy_bypass(),
        ]
    }
}

/// A checkout the user works in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: ProjectId,
    /// The checkout itself. A thread may run in a worktree of it instead.
    pub path: String,
    pub label: String,
}

/// How far a run has got. The words are the current app's, so a thread row reads
/// the same after the move as it does now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum RunStatus {
    Preparing,
    Queued,
    Starting,
    Running,
    Waiting,
    Completed,
    Interrupted,
    Failed,
    Cancelled,
    RolledBack,
}

/// A thread's status: what its last run ended as, or `idle` when it has never
/// had one. The sidebar badges read this; whether a thread is *working* is
/// derived from [`Run`], not from it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ThreadStatus {
    Idle,
    Preparing,
    Queued,
    Starting,
    Running,
    Waiting,
    Completed,
    Interrupted,
    Failed,
    Cancelled,
    RolledBack,
}

impl From<RunStatus> for ThreadStatus {
    fn from(status: RunStatus) -> Self {
        match status {
            RunStatus::Preparing => ThreadStatus::Preparing,
            RunStatus::Queued => ThreadStatus::Queued,
            RunStatus::Starting => ThreadStatus::Starting,
            RunStatus::Running => ThreadStatus::Running,
            RunStatus::Waiting => ThreadStatus::Waiting,
            RunStatus::Completed => ThreadStatus::Completed,
            RunStatus::Interrupted => ThreadStatus::Interrupted,
            RunStatus::Failed => ThreadStatus::Failed,
            RunStatus::Cancelled => ThreadStatus::Cancelled,
            RunStatus::RolledBack => ThreadStatus::RolledBack,
        }
    }
}

/// How a user prompt reached the agent, in T3 Code's words (`inputIntent`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PromptIntent {
    TurnStart,
    QueuedTurn,
    Steer,
    PromotedQueuedToSteer,
}

/// Where a thread's minted ids have got to.
///
/// The projector mints ids from these counters so that replaying the same records
/// mints the same ids. They are not sent to a client: they exist so a daemon that
/// restarts can go on minting ids that do not collide with rows it already has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdCounters {
    pub next_message: u64,
    pub next_run: u64,
}

/// One sidebar row: what the list needs, nothing the transcript needs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadShell {
    pub id: ThreadId,
    pub project_id: ProjectId,
    pub title: String,
    /// Which agent runs this thread. Defaulted on the wire so a client written
    /// before the field existed still parses a row, and so an older daemon's row
    /// reads as Pi — the only agent that build could have started.
    #[serde(default)]
    pub agent: AgentKind,
    /// What this thread may do without asking. The daemon is the one that answers
    /// the agent's questions, so the value lives here rather than in a window.
    #[serde(default)]
    pub work_mode: WorkMode,
    pub branch: Option<String>,
    /// The managed worktree this thread runs in; `null` for the project's own checkout.
    pub worktree_path: Option<String>,
    /// Pi's own session, so a runtime can resume this thread's transcript.
    pub session_file: Option<String>,
    pub session_id: Option<String>,
    pub model: Option<Model>,
    pub thinking_level: Option<String>,
    pub status: ThreadStatus,
    /// The run the row is currently about, `null` when the thread is idle.
    pub run: Option<Run>,
    /// The last message in the transcript, so a page of shells needs no transcript.
    pub latest_message: Option<LatestMessage>,
    #[ts(type = "number")]
    pub message_count: u64,
    #[ts(type = "number")]
    pub created_at_ms: i64,
    #[ts(type = "number")]
    pub updated_at_ms: i64,
    #[ts(type = "number | null")]
    pub settled_at_ms: Option<i64>,
    /// When someone brought a settled thread back. A thread that was settled and
    /// then opened by hand is not a candidate for settling itself again, and
    /// `settled_at_ms` returning to `null` does not remember that.
    #[ts(type = "number | null")]
    pub unsettled_at_ms: Option<i64>,
    #[ts(type = "number | null")]
    pub pinned_at_ms: Option<i64>,
    /// When the thread was archived, `null` while it is not.
    ///
    /// An archived thread is still a thread: its transcript stays readable and its
    /// row keeps its identity. What changes is where the sidebar shows it, which is
    /// why this is a field on the row rather than a `ThreadStatus` variant — the
    /// status answers "what did its last run end as", and archiving says nothing
    /// about that.
    ///
    /// `serde(default)` because the event log keeps whole payloads: an event
    /// written before this field existed still has to be replayable.
    #[serde(default)]
    #[ts(type = "number | null")]
    pub archived_at_ms: Option<i64>,
    /// When the thread was deleted. Terminal: nothing brings the row back, and
    /// every read that lists threads leaves these out.
    ///
    /// The row is kept rather than removed because the log outlives it —
    /// `events.thread_id` is a foreign key to `threads`, and a deleted thread's
    /// history is what a client behind on its cursor replays. So the way a client
    /// learns a row is gone is an update that says so, not a missing row: a client
    /// that is behind gets the tombstone in its replay, and a client that resyncs
    /// gets a snapshot that never mentions it.
    #[serde(default)]
    #[ts(type = "number | null")]
    pub deleted_at_ms: Option<i64>,
    /// The highest event sequence this row already reflects. A client that only
    /// has shells can ask for what it missed without opening the transcript.
    pub through_seq: Seq,
}

impl ThreadShell {
    /// Whether someone has archived this thread out of the sidebar's list.
    #[must_use]
    pub fn is_archived(&self) -> bool {
        self.archived_at_ms.is_some()
    }


    /// Whether someone has deleted this thread. A deleted row answers no question
    /// a person can act on, so every layer that offers an action asks this first.
    #[must_use]
    pub fn is_deleted(&self) -> bool {
        self.deleted_at_ms.is_some()
    }
}

/// One run of the agent: the unit a Stop button, a queue promotion and a
/// "working for 3s" label all refer to.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: RunId,
    pub thread_id: ThreadId,
    pub status: RunStatus,
    #[ts(type = "number | null")]
    pub requested_at_ms: Option<i64>,
    #[ts(type = "number | null")]
    pub started_at_ms: Option<i64>,
    #[ts(type = "number | null")]
    pub completed_at_ms: Option<i64>,
    /// Set while a dispatched prompt's outcome is unknown and the runtime may
    /// still report the turn. A run whose process is gone is interrupted, not
    /// unknown: there is nothing left that could settle it.
    pub outcome_unknown: bool,
}

/// One background job a thread's agent started, and what became of it.
///
/// A job is not a tool call: the call returns while the process keeps going, and
/// the agent reports the job separately, by id, for as long as the host remembers
/// it. That is why it is its own row — killing it, and reading its output, are
/// addressed to that id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub thread_id: ThreadId,
    /// The producer's one-line label: what the job is.
    pub label: String,
    /// The producer's kind (`bash`, …), as an open string: a host may register
    /// kinds this build has never seen.
    pub kind: String,
    pub status: JobStatus,
    /// The producer's live progress line while it runs, its terminal reason after.
    pub detail: Option<String>,
    /// The tail of what the job printed: the last few hundred characters, so a
    /// person can see what it is doing without the whole log crossing the wire.
    pub output: Option<String>,
    #[ts(type = "number")]
    pub started_at_ms: i64,
    #[ts(type = "number | null")]
    pub completed_at_ms: Option<i64>,
    pub through_seq: Seq,
}

/// How far a background job has got.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum JobStatus {
    Running,
    Stopping,
    Completed,
    Killed,
    Failed,
}

impl JobStatus {
    /// The word the wire uses.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            JobStatus::Running => "running",
            JobStatus::Stopping => "stopping",
            JobStatus::Completed => "completed",
            JobStatus::Killed => "killed",
            JobStatus::Failed => "failed",
        }
    }

    /// A word a host used, `None` for one this build does not know.
    #[must_use]
    pub fn from_stored(value: &str) -> Option<JobStatus> {
        match value {
            "running" => Some(JobStatus::Running),
            "stopping" => Some(JobStatus::Stopping),
            "completed" => Some(JobStatus::Completed),
            "killed" => Some(JobStatus::Killed),
            "failed" => Some(JobStatus::Failed),
            _ => None,
        }
    }

    /// Whether the job is still doing something.
    #[must_use]
    pub fn is_open(self) -> bool {
        matches!(self, JobStatus::Running | JobStatus::Stopping)
    }
}

/// One entry of a thread's plan, as DeepSeek Harness's `todo/write` states it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TodoItem {
    pub content: String,
    pub status: TodoStatus,
}

/// How far along one todo entry is. Kept in Harness's own wire spelling so a
/// session's durable todo list reads back unchanged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum TodoStatus {
    Pending,
    InProgress,
    Completed,
}

/// The whole todo list one thread currently shows. The latest snapshot wins,
/// never a diff: an entry can be added, renamed, reordered, or removed between
/// two writes, so a client only ever replaces the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TodoList {
    pub thread_id: ThreadId,
    pub items: Vec<TodoItem>,
    pub through_seq: Seq,
}

/// What a thread's agent has spent, and how full its context is.
///
/// Two different questions in one row, because they arrive together and are read
/// together: the cumulative buckets are what the provider billed, and the context
/// figures are how much of the window the next request would fill. Every field is
/// optional — an agent that reports one and not the other is still worth showing —
/// and a thread that has not run a turn yet has an empty row rather than a zeroed
/// one, because "nothing spent" and "not reported" are different claims.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub thread_id: ThreadId,
    /// What the next request's prompt would cost, when the agent reported it.
    #[ts(type = "number | null")]
    pub context_used: Option<u64>,
    /// The route's window, when the agent advertised one.
    #[ts(type = "number | null")]
    pub context_size: Option<u64>,
    /// Uncached input tokens, cumulative for the session.
    #[ts(type = "number | null")]
    pub input_tokens: Option<u64>,
    #[ts(type = "number | null")]
    pub output_tokens: Option<u64>,
    #[ts(type = "number | null")]
    pub cache_read_tokens: Option<u64>,
    #[ts(type = "number | null")]
    pub cache_write_tokens: Option<u64>,
    /// The highest event sequence this row reflects.
    pub through_seq: Seq,
}

impl Default for Usage {
    /// An empty row for a thread nothing has been reported for. The sequence is
    /// zero because nothing has been written under it.
    fn default() -> Self {
        Usage {
            thread_id: String::new(),
            context_used: None,
            context_size: None,
            input_tokens: None,
            output_tokens: None,
            cache_read_tokens: None,
            cache_write_tokens: None,
            through_seq: Seq::ZERO,
        }
    }
}

impl Usage {
    /// Whether the agent has said nothing at all about this thread yet.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.context_used.is_none()
            && self.context_size.is_none()
            && self.input_tokens.is_none()
            && self.output_tokens.is_none()
            && self.cache_read_tokens.is_none()
            && self.cache_write_tokens.is_none()
    }
}

/// One increase in a thread's reported token counts, with the model that was
/// running when the daemon recorded it.
///
/// `Usage` is the session's running meter; this row is the durable history that
/// meter cannot keep: the store writes one record for each positive change before
/// replacing the meter, so the records add up to the meter without counting a
/// cumulative snapshot twice. The thread's agent, project and live project label
/// are joined when history is read, because those are not the record's to own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct UsageRecord {
    /// When the daemon recorded the change.
    #[ts(type = "number")]
    pub at_ms: i64,
    pub thread_id: ThreadId,
    pub project_id: ProjectId,
    pub project_label: String,
    pub agent: AgentKind,
    /// The model's provider at the time of the change, when the thread had one.
    pub model_provider: Option<String>,
    /// The model's id at the time of the change, when the thread had one.
    pub model_id: Option<String>,
    #[ts(type = "number")]
    pub input_tokens: u64,
    #[ts(type = "number")]
    pub output_tokens: u64,
    #[ts(type = "number")]
    pub cache_read_tokens: u64,
    #[ts(type = "number")]
    pub cache_write_tokens: u64,
}

/// The transcript preview a shell carries.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LatestMessage {
    pub id: MessageId,
    pub role: MessageRole,
    pub text: String,
    #[ts(type = "number | null")]
    pub at_ms: Option<i64>,
}

/// One of Pi's models, as the session names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub provider: String,
    pub id: String,
    pub name: String,
}

/// A model the daemon can offer, with what it accepts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    pub model: Model,
    pub thinking_levels: Vec<String>,
}

impl Run {
    /// The run as it must be recorded when the process running it went away: not
    /// failed, because nothing can say how it ended, and not "still going",
    /// because it is not. The process is gone with it, so the run is a known
    /// interruption rather than one that may still settle.
    #[must_use]
    pub fn interrupted(mut self, at_ms: i64) -> Run {
        self.status = RunStatus::Interrupted;
        self.completed_at_ms = Some(at_ms);
        self.outcome_unknown = false;
        self
    }

    /// Whether the run is still in progress from the daemon's point of view.
    #[must_use]
    pub fn is_open(&self) -> bool {
        matches!(
            self.status,
            RunStatus::Preparing
                | RunStatus::Queued
                | RunStatus::Starting
                | RunStatus::Running
                | RunStatus::Waiting
        )
    }
}

/// The Pi process serving one thread, and whether it is there at all.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    pub id: RuntimeId,
    pub thread_id: ThreadId,
    pub state: RuntimeState,
    /// The Pi process generation this runtime is, `null` before one has started.
    pub epoch: Option<EpochId>,
    #[ts(type = "number | null")]
    pub started_at_ms: Option<i64>,
    /// What went wrong, when the runtime refused to start or died. A client shows
    /// this instead of a spinner that never ends.
    pub last_error: Option<String>,
    /// What Pi is blocked on right now, `null` when it is waiting on nothing. Part
    /// of the runtime rather than its own entity because it cannot outlive the
    /// process that asked: a restarted runtime has no question to answer, and a
    /// separate row would be a second thing to clear.
    pub dialog: Option<Dialog>,
    /// The highest event sequence this runtime reflects. A snapshot carries a
    /// runtime, and a client reconciling a snapshot has to know which position its
    /// runtime row was read at.
    pub through_seq: Seq,
}

/// A question Pi asked a person, and is blocked until someone answers. The
/// fields are Pi's own (`docs/rpc-extension-ui.md`), kept per method because a
/// client draws each kind differently: a `select` needs its options, an `editor`
/// its prefill. `pi.answerDialog` names this dialog by `id`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Dialog {
    /// Pi's request id. An answer has to carry it, and an answer naming an id the
    /// runtime no longer holds is refused rather than forwarded.
    pub id: String,
    pub kind: DialogKind,
    /// What the question is called. Every dialog kind has one except a bare
    /// `select`, which Pi allows to omit.
    pub title: Option<String>,
    /// The body of a `confirm`.
    pub message: Option<String>,
    /// A hint shown in the empty field of an `input`.
    pub placeholder: Option<String>,
    /// The starting text of an `editor`.
    pub prefill: Option<String>,
    /// The choices a `select` offers, empty for every other kind.
    pub options: Vec<String>,
    /// The questions of a multi-question `ask`, empty for the single-question
    /// methods. Each is answered by `id`, not by position.
    #[serde(default)]
    pub questions: Vec<AskQuestion>,
    /// Pi's own deadline in milliseconds. The agent resolves the dialog itself
    /// when it passes, so a client does not have to race it — it is here so the
    /// UI can say "Pi will decide on its own in a moment".
    #[ts(type = "number | null")]
    pub timeout_ms: Option<i64>,
    #[ts(type = "number")]
    pub asked_at_ms: i64,
}

impl Dialog {
    /// Whether Pi's own deadline for this question has passed.
    ///
    /// Pi starts its timer when it creates the request; this daemon only learns
    /// of it when the record arrives, so `asked_at_ms` is later than Pi's start
    /// and a deadline judged here is never reached before Pi's own. A question
    /// past that point has already resolved on Pi's side, so an answer for it is
    /// refused rather than written into a process that would ignore it.
    #[must_use]
    pub fn is_expired(&self, now_ms: i64) -> bool {
        match self.timeout_ms {
            Some(timeout) => now_ms >= self.asked_at_ms.saturating_add(timeout),
            None => false,
        }
    }
}

/// The dialog methods Pi blocks on. ei sends a multi-question `ask` as its own
/// method with a `questions` array; the other four are the single-question
/// forms. The fire-and-forget extension UI methods (`notify`, `setStatus`, …)
/// are not dialogs and are not carried here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum DialogKind {
    Select,
    Confirm,
    Input,
    Editor,
    Ask,
}

/// One question in a multi-question `ask`. The answer is matched back by `id`,
/// and a client draws a `select` or a text box by `kind`. The shape is the
/// daemon's own so every agent that asks lands in the same dialog: ei sends one
/// question per `select`/`input`, while Claude's `AskUserQuestion` carries
/// headers, described choices, multi-select and a free-text answer as fields
/// here.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AskQuestion {
    pub id: String,
    pub kind: AskQuestionKind,
    pub prompt: String,
    #[serde(default)]
    pub description: Option<String>,
    /// A short label above the question, when the agent gives one (Claude's
    /// `header`). Absent for ei's questions, which have only the prompt.
    #[serde(default)]
    pub header: Option<String>,
    /// The choices a `select` offers, empty for a text question.
    #[serde(default)]
    pub options: Vec<AskOption>,
    /// Whether the person may choose more than one option. An answer joins the
    /// chosen labels with `, `, which is the shape Claude's tool result reads.
    #[serde(default)]
    pub multi_select: bool,
    /// Whether the person may type an answer instead of choosing one. Claude's
    /// `AskUserQuestion` always offers the free-text escape; ei's ask does not.
    #[serde(default)]
    pub freeform: bool,
    #[serde(default)]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub prefill: Option<String>,
    #[serde(default)]
    pub optional: bool,
}

/// One choice a `select` question offers. ei names choices with bare strings;
/// Claude's `AskUserQuestion` gives each a label and a description. Both land
/// here so the UI draws one kind of option.
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AskOption {
    pub label: String,
    #[serde(default)]
    pub description: Option<String>,
}

impl<'de> Deserialize<'de> for AskOption {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Raw {
            Label(String),
            Detail {
                label: String,
                #[serde(default)]
                description: Option<String>,
            },
        }
        match Raw::deserialize(deserializer)? {
            Raw::Label(label) => Ok(AskOption {
                label,
                description: None,
            }),
            Raw::Detail { label, description } => Ok(AskOption { label, description }),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum AskQuestionKind {
    Select,
    Text,
}

/// Where that Pi process is. `gone` is a state, not an absence: after the daemon
/// restarts, a runtime that was running is reported as `gone` so the GUI can say
/// so rather than pretending the turn is still going.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum RuntimeState {
    Absent,
    Starting,
    Running,
    Waiting,
    Stopping,
    Gone,
}

/// One transcript row.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: MessageId,
    pub thread_id: ThreadId,
    pub run_id: Option<RunId>,
    pub role: MessageRole,
    /// Pi's own body: either one plain string or a list of blocks. Kept as it
    /// arrived, because the two forms mean different things to the transcript —
    /// a thinking block and a tool call are not prose.
    pub content: MessageContent,
    /// What the model thought before this row, in order. Pi keeps it inside the
    /// message, so it survives a reload.
    pub thinking: Vec<String>,
    #[ts(type = "number | null")]
    pub at_ms: Option<i64>,
    /// Only a user prompt has one; history read back from Pi carries none.
    pub intent: Option<PromptIntent>,
    pub stop_reason: Option<String>,
    /// What this response generated, as Pi counted it (`usage.output`). Absent
    /// when the agent did not report a count, so a client shows no rate rather
    /// than a fabricated one.
    ///
    /// `serde(default)` because the event log keeps whole payloads: an event
    /// written before this field existed still has to be replayable.
    #[serde(default)]
    #[ts(type = "number | null")]
    pub output_tokens: Option<u64>,
    /// How long Pi measured this response taking, from request start to its end.
    /// Absent for legacy rows and deferred results, where no clock was running.
    #[serde(default)]
    #[ts(type = "number | null")]
    pub duration_ms: Option<u64>,
    /// Pi has not ended this row: it is the reply being written, and more text,
    /// thoughts or calls can still land on it. A client draws it without a
    /// timestamp, without the actions under a finished turn, and with the shimmer
    /// that says work is in progress.
    ///
    /// This cannot be read off `stop_reason`: a row Pi ended after a tool call
    /// carries one, and a row the daemon finished because the run was settled or
    /// aborted carries none, so the two look identical to a client.
    ///
    /// `serde(default)` because the event log keeps whole payloads: an event
    /// written before this field existed still has to be replayable.
    #[serde(default)]
    pub streaming: bool,
    /// The highest event sequence that changed this row, so a client can tell an
    /// update from a duplicate without comparing text.
    pub through_seq: Seq,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MessageRole {
    User,
    Assistant,
    /// A notice the daemon adds to the transcript, not a message either side
    /// wrote. Today that is one thing: the marker a context compaction leaves.
    System,
}

/// Pi's message body, in whichever form it arrived.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum MessageContent {
    Text(String),
    Blocks(Vec<ContentBlock>),
}

/// One block of a message body. The field names are Pi's, kept as they are so a
/// transcript read back from a session file maps onto the same shape.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ContentBlock {
    Text {
        text: String,
    },
    /// An image a prompt carried, in Pi's own `ImageContent` shape: base64 bytes
    /// and the media type that decodes them. Pi keeps it in the session file, so
    /// a row read back from history carries the same picture the sender attached.
    Image {
        data: String,
        mime_type: String,
    },
    /// A file a prompt carried. The daemon has already written its bytes beside
    /// the thread, so the row keeps the metadata and the path an agent can read
    /// instead of repeating the bytes in every snapshot and transcript page.
    File {
        name: String,
        mime_type: String,
        #[ts(type = "number")]
        size: u64,
        path: String,
    },
    Thinking {
        thinking: String,
    },
    ToolCall {
        id: CallId,
        name: String,
        arguments: Value,
    },
    ToolResult {
        tool_call_id: CallId,
        tool_name: String,
        is_error: bool,
        result: Value,
    },
    /// A context compaction the agent reported. The row carrying it is the
    /// daemon's own marker, not a turn: `summary` is the agent's text when it
    /// shares one, and the counts are what it said the summary replaced.
    Compaction {
        summary: String,
        /// How many transcript rows the summary replaced, when the agent counts
        /// them. DSH reports this; the others do not.
        #[ts(type = "number | null")]
        items: Option<u64>,
        /// The prompt's token count before the summary was made, when the agent
        /// reports it.
        #[serde(rename = "tokensBefore")]
        #[ts(type = "number | null")]
        tokens_before: Option<u64>,
    },
}

impl MessageContent {
    /// The blocks, when the body is blocks rather than one plain string.
    pub fn blocks(&self) -> Option<&Vec<ContentBlock>> {
        match self {
            MessageContent::Text(_) => None,
            MessageContent::Blocks(blocks) => Some(blocks),
        }
    }
}

/// One image a prompt carries, as a request names it.
///
/// This is [`ContentBlock::Image`] without the block tag: a prompt's request
/// already says these are images, so repeating `"type": "image"` on every one
/// would be a field nothing reads. The daemon checks what arrives against
/// [`crate::MAX_PROMPT_IMAGES`] and [`crate::MAX_PROMPT_IMAGE_BYTES`] rather than
/// trusting a client to have done it, because a frame over the budget is refused
/// by the socket after the work has been done.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PromptImage {
    /// The image's bytes, base64-encoded.
    pub data: String,
    /// What they are: `image/png`, `image/jpeg`, `image/gif` or `image/webp`.
    pub mime_type: String,
}

/// One file a prompt carries, as a request names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PromptFile {
    /// The file's name, without its folders.
    pub name: String,
    /// Its media type, `application/octet-stream` when nothing better is known.
    pub mime_type: String,
    /// Its bytes, base64-encoded.
    pub data: String,
}

/// One file after the daemon has written it beside the thread.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct StoredFile {
    pub name: String,
    pub mime_type: String,
    #[ts(type = "number")]
    pub size: u64,
    pub path: String,
}

/// One tool call, as an entity in its own right: its result arrives later than
/// the call, and either can be the first thing a reconnecting client needs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Call {
    pub id: CallId,
    pub thread_id: ThreadId,
    pub message_id: MessageId,
    pub name: String,
    pub arguments: Option<Value>,
    pub state: CallState,
    /// What the tool printed. Kept for the live view; a transcript read back from
    /// Pi carries the same text in a `toolResult` block instead.
    pub output: Option<String>,
    /// The structured result an agent reports for tools that answer with more
    /// than text (ei's fetch, codemode, subagents and detail payloads; Claude's
    /// tool-result images and subagent steps). Kept whole so a client can draw a
    /// tool-specific card instead of flattening to text.
    #[serde(default)]
    pub details: Option<Value>,
    #[ts(type = "number | null")]
    pub started_at_ms: Option<i64>,
    #[ts(type = "number | null")]
    pub ended_at_ms: Option<i64>,
    pub through_seq: Seq,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum CallState {
    Running,
    Done,
    Failed,
}

/// The bytes behind one image a tool call reported.
///
/// A call's details name an image (`details.images[].ref`) instead of carrying
/// its pixels, so a transcript page, a live update and a replay stay small. This
/// is the answer to `threads.image`: the one frame that carries them, asked for
/// by a window when the row is on screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CallImage {
    pub thread_id: ThreadId,
    /// The reference the details used, unchanged.
    #[serde(rename = "ref")]
    pub reference: String,
    pub mime_type: String,
    /// The decoded length, so a client can tell an image too large to be sent
    /// from one that is missing.
    #[ts(type = "number")]
    pub bytes: u64,
    /// Base64 of the image's bytes.
    pub data: String,
}

/// The bytes of one image file a reply named by path.
///
/// A reply written by an agent that took a screenshot points at it on the machine
/// it ran on (`![shot](/…/shot.png)`), and the window cannot read a local file:
/// local media loads only under `capabilities.fs.read`, which this app does not
/// ask for. This is the answer to `threads.imageFile`: the daemon reads the file
/// and answers in the shape a tool call's image already has, so the window draws
/// both from a `data:` URI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ImageFile {
    pub thread_id: ThreadId,
    /// The file the daemon read, absolute on its machine: a relative destination
    /// was resolved against the thread's workspace, which is where the agent ran.
    pub path: String,
    pub mime_type: String,
    /// The decoded length, so a client can tell an image too large to be sent
    /// from one that is missing.
    #[ts(type = "number")]
    pub bytes: u64,
    /// The size the file's header states, when this build reads it. A client sizes
    /// the box with it so the row does not resize under the reader when the picture
    /// lands; an image whose header this build cannot read has none.
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// Base64 of the file's bytes.
    pub data: String,
}

/// What kind of filesystem entry a `threads.readFile` preview resolved to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ThreadFileKind {
    Text,
    Image,
    Binary,
    Directory,
}

/// One file (or directory) a Markdown link named, read by the daemon for in-app
/// preview across local, remote SSH and mobile clients.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadFile {
    pub thread_id: ThreadId,
    /// The resolved canonical absolute path on the daemon's machine.
    pub path: String,
    /// Workspace-relative display path when the entry sits inside the thread's
    /// workspace; `None` when outside it or when the thread has no workspace.
    pub display_path: Option<String>,
    pub kind: ThreadFileKind,
    pub mime_type: String,
    #[ts(type = "number")]
    pub bytes: u64,
    /// Whether `text` was capped at the preview byte budget.
    pub truncated: bool,
    /// UTF-8 text when `kind == ThreadFileKind::Text`.
    pub text: Option<String>,
    /// Base64 image bytes when `kind == ThreadFileKind::Image`.
    pub data: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

/// What the agent has queued for itself. Pi's queue is a list of plain strings,
/// so the daemon mints an id per row and keeps it while a rewrite leaves the same
/// text in the same queue — otherwise a row being edited would jump to another
/// identity mid-drag.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Queue {
    pub thread_id: ThreadId,
    /// Delivered between turns.
    pub steering: Vec<QueuedPrompt>,
    /// Delivered after the whole run.
    pub follow_up: Vec<QueuedPrompt>,
    pub through_seq: Seq,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct QueuedPrompt {
    pub id: QueueItemId,
    /// What the queue card shows: the user's words without a file-path note.
    pub text: String,
    /// What the agent was sent, including any file-path note. Empty on an old
    /// event; clients fall back to `text`.
    #[serde(default)]
    pub prompt_text: String,
    /// Files the prompt carried, already written beside the thread.
    #[serde(default)]
    pub files: Vec<StoredFile>,
}

/// The daemon's own identity, so a client can tell whether the store behind a
/// cursor is the one it was reading.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct StoreInfo {
    pub store_id: StoreId,
    pub protocol_version: u32,
    pub daemon_version: String,
    pub newest_seq: Seq,
}

/// Which Pi program the daemon starts, and what it would actually exec.
///
/// The setting belongs to the daemon, not to a window: two windows that disagreed
/// about the binary would start two different builds of Pi and neither would know.
/// So a client reads and writes this row rather than keeping its own copy, and the
/// answer carries the *resolved* program too — a named path and the `pi` found on
/// the PATH are different facts, and the settings UI has to be able to show which
/// one is in force.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PiProgram {
    /// The path the user named. Null means "find `pi` on the PATH", which is the
    /// same as having no setting at all.
    pub configured: Option<String>,
    /// The program the daemon would exec for a new thread right now, or null when
    /// there is none to exec. `problem` says which case it is.
    pub resolved: Option<String>,
    /// Why there is no Pi to start, in words a user can act on — "no pi program
    /// was found on the PATH", "the program you set is not an executable file".
    /// Null when `resolved` names something.
    pub problem: Option<String>,
    /// Where the PATH the daemon searches came from. A login-shell answer and the
    /// daemon's own environment are different claims about how much has been
    /// checked, and a person fixing a missing Pi needs to know which they have.
    pub path_source: PathSource,
}

/// How the daemon came to know the PATH it hands to Pi.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PathSource {
    /// The daemon's own environment, plus any configured additions. What a
    /// double-clicked app has before anything has been probed.
    Inherited,
    /// A login shell was asked and answered, so a Pi installed by a version
    /// manager is reachable.
    LoginShell,
}

/// Configuration and resolved executable status for one adapted agent on this
/// daemon.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfig {
    /// Which agent this entry describes.
    pub agent: AgentKind,
    /// Whether this agent is enabled for new threads and model discovery.
    pub enabled: bool,
    /// The executable path the user explicitly configured. Null means auto-detect
    /// from the agent's `*_BINARY` environment variable or `PATH`.
    pub binary_path: Option<String>,
    /// The executable the daemon would launch right now, or null when none could
    /// be resolved.
    pub resolved: Option<String>,
    /// Why there is no executable to start, when `resolved` is null.
    pub problem: Option<String>,
}

/// Every adapted agent's configuration and resolved executable status on this
/// daemon.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AgentSettings {
    /// One entry per adapted agent, in canonical order.
    pub agents: Vec<AgentConfig>,
    /// Where the PATH the daemon searches came from.
    pub path_source: PathSource,
}

/// How far a managed worktree has got. The setup runs on its own thread, so this
/// is the only way a client learns about it: the daemon republishes the **whole**
/// snapshot at every stage change, the way T3 Code's setup tracker does, so a
/// client that subscribed halfway through still sees every stage.
///
/// One row per thread, replaced wholesale — which is what lets a burst of stage
/// changes coalesce into the newest one instead of replaying each.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeSetup {
    pub thread_id: ThreadId,
    /// The daemon's counter for one setup, raised when the setup starts. Every
    /// snapshot of the same setup carries the same number; a newer setup on the
    /// same thread carries a higher one.
    #[ts(type = "number")]
    pub sequence: u64,
    pub phase: SetupPhase,
    #[ts(type = "number")]
    pub started_at_ms: i64,
    /// Set once the setup stops running, whether it finished or failed.
    #[ts(type = "number | null")]
    pub ended_at_ms: Option<i64>,
    pub branch: String,
    pub base_ref: String,
    /// The checkout, as soon as it exists. `null` until the checkout stage lands.
    pub worktree_path: Option<String>,
    /// Every stage, in order, every time. A stage list is never a delta.
    pub stages: Vec<SetupStage>,
    pub error: Option<String>,
    pub through_seq: Seq,
}

/// One stage of a worktree setup. Which stages mean something depends on the
/// repository, so the id is an open set: a client labels what it knows and shows
/// the rest by id, rather than the protocol growing a variant per stage.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SetupStage {
    pub id: String,
    pub status: SetupStageStatus,
    /// Git's own complaint, clamped to one line, when the stage has one to show.
    pub detail: Option<String>,
}

/// Whether a setup is still going, and how it stopped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SetupPhase {
    Running,
    Done,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SetupStageStatus {
    Pending,
    Running,
    Done,
    /// Not attempted, because this repository has nothing to do for it — a
    /// checkout with no remote skips the fetch rather than failing it.
    Skipped,
    /// The stage did not succeed, but the setup carried on. A fetch that could not
    /// reach the remote is worth showing without calling the checkout broken.
    Warning,
    Failed,
}

impl Message {
    /// The prose of a message body, whichever form it arrived in.
    pub fn plain_text(&self) -> String {
        match &self.content {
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
}
