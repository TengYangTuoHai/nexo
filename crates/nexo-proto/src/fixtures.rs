//! The fixture set both sides test against.
//!
//! These are not toy values: they are the shapes the current app really produces —
//! a prompt with an intent, an assistant row whose body is a list of blocks with a
//! thinking block and a tool call in it, a tool call whose result arrives later, a
//! queue with two rows, a runtime that went away when the daemon restarted. The
//! same values are written out as JSON files (for Rust to parse as if they came
//! off a wire) and as a TypeScript module (for the GUI's tests to parse with its
//! guards), so "the Rust side and the TS side consume the same batch" is a fact a
//! test enforces rather than a claim.
//!
//! Run `cargo run -p nexo-protocol-types` after changing anything here.

use crate::entities::*;
use crate::envelope::*;
use crate::error::{Error, ErrorCode, Retry};
use crate::events::{EventBody, ThreadEvent};
use crate::methods::Method;
use crate::pages::{ThreadPage, TranscriptPage};
use crate::receipt::{CommandReceipt, ReceiptState};
use crate::seq::Seq;
use crate::subscribe::*;
use serde_json::{Value, json};

pub const STORE_ID: &str = "store-7f3a2c";
pub const DAEMON_VERSION: &str = "0.1.0";
pub const AT: i64 = 1_700_000_000_000;

fn seq(value: u64) -> Seq {
    Seq::new(value).expect("a fixture sequence is inside the safe range")
}

/* ------------------------------------------------------------- identities ---- */

pub fn project() -> Project {
    Project {
        id: "p-1".to_owned(),
        path: "/Volumes/T7-1T/dev/code/nexo-nsh".to_owned(),
        label: "nexo-nsh".to_owned(),
    }
}

pub fn thread_shell() -> ThreadShell {
    ThreadShell {
        id: "t-1".to_owned(),
        project_id: "p-1".to_owned(),
        agent: AgentKind::Pi,
        work_mode: PI_FULL_ACCESS.to_owned(),
        title: "List the files in this folder".to_owned(),
        branch: Some("main".to_owned()),
        worktree_path: None,
        session_file: Some(
            "/Users/dev/.pi/agent/sessions/nexo-nsh/2026-11-10/session-1.jsonl".to_owned(),
        ),
        session_id: Some("session-1".to_owned()),
        model: Some(Model {
            provider: "codex".to_owned(),
            id: "gpt-6-luna".to_owned(),
            name: "GPT-6-Luna".to_owned(),
        }),
        thinking_level: Some("high".to_owned()),
        status: ThreadStatus::Running,
        run: Some(Run {
            id: "run-1".to_owned(),
            thread_id: "t-1".to_owned(),
            status: RunStatus::Running,
            requested_at_ms: Some(AT),
            started_at_ms: Some(AT + 400),
            completed_at_ms: None,
            outcome_unknown: false,
        }),
        latest_message: Some(LatestMessage {
            id: "m-2".to_owned(),
            role: MessageRole::Assistant,
            text: "Listing them now.".to_owned(),
            at_ms: Some(AT + 1_200),
        }),
        message_count: 2,
        created_at_ms: AT - 60_000,
        updated_at_ms: AT + 1_200,
        settled_at_ms: None,
        unsettled_at_ms: None,
        pinned_at_ms: None,
        archived_at_ms: None,
        deleted_at_ms: None,
        through_seq: seq(12),
    }
}

/// A second row, in a managed worktree, so a page is never a single shape.
pub fn thread_shell_worktree() -> ThreadShell {
    ThreadShell {
        id: "t-2".to_owned(),
        project_id: "p-1".to_owned(),
        agent: AgentKind::Pi,
        work_mode: PI_FULL_ACCESS.to_owned(),
        title: "Add the daemon transport".to_owned(),
        branch: Some("daemon/transport".to_owned()),
        worktree_path: Some(
            "/Users/dev/.nexo/worktrees/nexo-nsh/daemon-transport-0a1b2c3d4e5f6071".to_owned(),
        ),
        session_file: None,
        session_id: None,
        model: None,
        thinking_level: None,
        status: ThreadStatus::Interrupted,
        run: Some(Run {
            id: "run-2".to_owned(),
            thread_id: "t-2".to_owned(),
            status: RunStatus::Interrupted,
            requested_at_ms: Some(AT - 90_000),
            started_at_ms: Some(AT - 88_000),
            completed_at_ms: Some(AT - 30_000),
            outcome_unknown: true,
        }),
        latest_message: None,
        message_count: 0,
        created_at_ms: AT - 120_000,
        updated_at_ms: AT - 30_000,
        settled_at_ms: Some(AT - 30_000),
        unsettled_at_ms: None,
        pinned_at_ms: None,
        archived_at_ms: None,
        deleted_at_ms: None,
        through_seq: seq(4),
    }
}

pub fn runtime_running() -> Runtime {
    Runtime {
        id: "rt-1".to_owned(),
        thread_id: "t-1".to_owned(),
        state: RuntimeState::Running,
        epoch: Some("4211-1700000000000".to_owned()),
        started_at_ms: Some(AT),
        last_error: None,
        dialog: None,
        through_seq: seq(10),
    }
}

/// A runtime blocked on a question a person has to answer: Pi asked, and the
/// turn cannot continue until something carrying this id comes back.
pub fn runtime_waiting_dialog() -> Runtime {
    Runtime {
        id: "rt-3".to_owned(),
        thread_id: "t-1".to_owned(),
        state: RuntimeState::Waiting,
        epoch: Some("4211-1700000000000".to_owned()),
        started_at_ms: Some(AT),
        last_error: None,
        dialog: Some(Dialog {
            id: "8f14e45f-2f6c-4b1a-9d2e-6c1a0b7d3e55".to_owned(),
            kind: DialogKind::Select,
            title: Some("Allow dangerous command?".to_owned()),
            message: None,
            placeholder: None,
            prefill: None,
            options: vec!["Allow".to_owned(), "Block".to_owned()],
            questions: vec![],
            timeout_ms: Some(10_000),
            asked_at_ms: AT + 8_000,
        }),
        through_seq: seq(12),
    }
}

/// The runtime that is no longer there, with the reason a user can read.
pub fn runtime_gone() -> Runtime {
    Runtime {
        id: "rt-2".to_owned(),
        thread_id: "t-2".to_owned(),
        state: RuntimeState::Gone,
        epoch: Some("3120-1699999900000".to_owned()),
        started_at_ms: Some(AT - 90_000),
        last_error: Some("the daemon restarted; the Pi process did not survive it".to_owned()),
        dialog: None,
        through_seq: seq(20),
    }
}

/* -------------------------------------------------------------- transcript ---- */

/// A prompt: Pi's body is one plain string.
pub fn message_user_plain() -> Message {
    Message {
        id: "m-1".to_owned(),
        thread_id: "t-1".to_owned(),
        run_id: Some("run-1".to_owned()),
        role: MessageRole::User,
        content: MessageContent::Text("List the files in this folder, then stop.".to_owned()),
        thinking: vec![],
        at_ms: Some(AT),
        intent: Some(PromptIntent::TurnStart),
        stop_reason: None,
        output_tokens: None,
        duration_ms: None,
        streaming: false,
        through_seq: seq(10),
    }
}

/// An assistant row: Pi's body is a list of blocks, with a tool call inside it.
pub fn message_assistant_blocks() -> Message {
    Message {
        id: "m-2".to_owned(),
        thread_id: "t-1".to_owned(),
        run_id: Some("run-1".to_owned()),
        role: MessageRole::Assistant,
        content: MessageContent::Blocks(vec![
            ContentBlock::Thinking {
                thinking: "The user wants a listing; one shell call is enough.".to_owned(),
            },
            ContentBlock::Text {
                text: "Listing them now.".to_owned(),
            },
            ContentBlock::ToolCall {
                id: "toolu_01AbCdEf".to_owned(),
                name: "bash".to_owned(),
                arguments: json!({ "command": "ls" }),
            },
        ]),
        thinking: vec!["The user wants a listing; one shell call is enough.".to_owned()],
        at_ms: Some(AT + 1_200),
        intent: None,
        stop_reason: Some("toolUse".to_owned()),
        output_tokens: Some(154),
        duration_ms: Some(5_588),
        streaming: false,
        through_seq: seq(12),
    }
}

/// A streaming assistant row, mid-sentence: the same id, more text, a later seq.
///
/// `stop_reason` alone cannot say this: a row Pi ended after a tool call carries
/// none either. `streaming` is what tells a client not to draw the row as a
/// finished turn.
pub fn message_assistant_streaming() -> Message {
    let mut message = message_assistant_blocks();
    message.content = MessageContent::Blocks(vec![ContentBlock::Text {
        text: "Listing".to_owned(),
    }]);
    message.stop_reason = None;
    message.output_tokens = None;
    message.duration_ms = None;
    message.streaming = true;
    message.through_seq = seq(11);
    message
}

/// A tool result as Pi's transcript carries it: a block inside the message that
/// follows the call, not a separate row.
pub fn message_tool_result() -> Message {
    Message {
        id: "m-3".to_owned(),
        content: MessageContent::Blocks(vec![ContentBlock::ToolResult {
            tool_call_id: "toolu_01AbCdEf".to_owned(),
            tool_name: "bash".to_owned(),
            is_error: false,
            result: json!("AGENTS.md\nApp.tsx\nCargo.toml\nREADME.md\nsrc\n"),
        }]),
        thinking: vec![],
        at_ms: Some(AT + 2_600),
        stop_reason: Some("toolUse".to_owned()),
        output_tokens: None,
        duration_ms: None,
        streaming: false,
        through_seq: seq(13),
        ..message_assistant_blocks()
    }
}

/// A prompt that carried a picture: the text, then the image Pi was given.
pub fn message_with_image() -> Message {
    Message {
        id: "m-4".to_owned(),
        role: MessageRole::User,
        content: MessageContent::Blocks(vec![
            ContentBlock::Text {
                text: "what is in this picture?".to_owned(),
            },
            ContentBlock::Image {
                data: "AAEC".to_owned(),
                mime_type: "image/png".to_owned(),
            },
        ]),
        thinking: vec![],
        at_ms: Some(AT + 2_700),
        intent: Some(PromptIntent::TurnStart),
        stop_reason: None,
        streaming: false,
        through_seq: seq(14),
        ..message_user_plain()
    }
}

/// A compaction marker: the daemon's own row, with the agent's summary and the
/// counts it reported. A client that does not know the row must refuse it rather
/// than draw it as a user or assistant message, which is why the fixture exists.
pub fn message_compaction() -> Message {
    Message {
        id: "m-5".to_owned(),
        role: MessageRole::System,
        content: MessageContent::Blocks(vec![ContentBlock::Compaction {
            summary: "The thread listed the checkout and then started on the transport.".to_owned(),
            items: Some(12),
            tokens_before: Some(48_210),
        }]),
        thinking: vec![],
        at_ms: Some(AT + 3_000),
        intent: None,
        stop_reason: None,
        output_tokens: None,
        duration_ms: None,
        streaming: false,
        through_seq: seq(15),
        ..message_user_plain()
    }
}

pub fn call_running() -> Call {
    Call {
        id: "toolu_01AbCdEf".to_owned(),
        thread_id: "t-1".to_owned(),
        message_id: "m-2".to_owned(),
        name: "bash".to_owned(),
        arguments: Some(json!({ "command": "ls" })),
        state: CallState::Running,
        output: None,
        details: None,
        started_at_ms: Some(AT + 1_300),
        ended_at_ms: None,
        through_seq: seq(11),
    }
}

/// The same call once its result came back — a later `seq` on the same id.
pub fn call_with_result() -> Call {
    Call {
        state: CallState::Done,
        output: Some("AGENTS.md\nApp.tsx\nCargo.toml\nREADME.md\nsrc\n".to_owned()),
        ended_at_ms: Some(AT + 2_600),
        through_seq: seq(12),
        ..call_running()
    }
}

/// A failed call, which the transcript shows as a work row that went wrong.
pub fn call_failed() -> Call {
    Call {
        id: "toolu_02Failed".to_owned(),
        state: CallState::Failed,
        output: Some("ls: /nope: No such file or directory".to_owned()),
        ended_at_ms: Some(AT + 3_000),
        through_seq: seq(13),
        ..call_running()
    }
}

pub fn queue_two_rows() -> Queue {
    Queue {
        thread_id: "t-1".to_owned(),
        steering: vec![QueuedPrompt {
            id: "q-1".to_owned(),
            text: "Also count them.".to_owned(),
            prompt_text: "Also count them.".to_owned(),
            files: Vec::new(),
        }],
        follow_up: vec![QueuedPrompt {
            id: "q-2".to_owned(),
            text: "Then write a summary.".to_owned(),
            prompt_text: "Then write a summary.".to_owned(),
            files: Vec::new(),
        }],
        through_seq: seq(9),
    }
}

/// An empty queue is a whole answer, not an absent one.
pub fn queue_empty() -> Queue {
    Queue {
        thread_id: "t-1".to_owned(),
        steering: vec![],
        follow_up: vec![],
        through_seq: seq(14),
    }
}

/* ------------------------------------------------------------------ pages ---- */

pub fn transcript_page() -> TranscriptPage {
    TranscriptPage {
        thread_id: "t-1".to_owned(),
        messages: vec![message_user_plain(), message_assistant_blocks()],
        calls: vec![call_with_result()],
        runs: None,
        next_cursor: Some("t-1;12".to_owned()),
        through_seq: seq(12),
        truncated: false,
        total_messages: 2,
    }
}

pub fn transcript_page_empty() -> TranscriptPage {
    TranscriptPage {
        thread_id: "t-2".to_owned(),
        messages: vec![],
        calls: vec![],
        runs: None,
        next_cursor: None,
        through_seq: seq(4),
        truncated: false,
        total_messages: 0,
    }
}

pub fn transcript_page_truncated() -> TranscriptPage {
    TranscriptPage {
        next_cursor: Some("t-1;11".to_owned()),
        messages: vec![message_user_plain()],
        calls: vec![],
        through_seq: seq(11),
        truncated: true,
        ..transcript_page()
    }
}

pub fn thread_page() -> ThreadPage {
    ThreadPage {
        items: vec![thread_shell(), thread_shell_worktree()],
        next_cursor: None,
        through_seq: seq(12),
        truncated: false,
        total: 2,
    }
}

/* ----------------------------------------------------------------- events ---- */

fn event(seq_value: u64, body: EventBody) -> ThreadEvent {
    ThreadEvent {
        seq: seq(seq_value),
        epoch: Some("4211-1700000000000".to_owned()),
        epoch_seq: Some(seq(seq_value - 9)),
        thread_id: "t-1".to_owned(),
        at_ms: AT + i64::from(seq_value as u32 * 100),
        command_id: None,
        body,
    }
}

pub fn event_message_upsert() -> ThreadEvent {
    event(
        12,
        EventBody::MessageUpsert {
            message: message_assistant_blocks(),
        },
    )
}

pub fn event_message_streaming() -> ThreadEvent {
    event(
        11,
        EventBody::MessageUpsert {
            message: message_assistant_streaming(),
        },
    )
}

pub fn event_call_upsert() -> ThreadEvent {
    event(
        12,
        EventBody::CallUpsert {
            call: call_with_result(),
        },
    )
}

pub fn event_queue_replaced() -> ThreadEvent {
    event(
        14,
        EventBody::QueueReplace {
            queue: queue_empty(),
        },
    )
}

pub fn event_runtime_upsert() -> ThreadEvent {
    event(
        10,
        EventBody::RuntimeUpsert {
            runtime: Box::new(runtime_running()),
        },
    )
}

/// The event a daemon sends when it comes back to a run it cannot account for.
pub fn event_interrupted() -> ThreadEvent {
    ThreadEvent {
        seq: seq(20),
        epoch: None,
        epoch_seq: None,
        thread_id: "t-2".to_owned(),
        at_ms: AT + 5_000,
        command_id: None,
        body: EventBody::Interrupted {
            runtime_id: "rt-2".to_owned(),
            run_id: Some("run-2".to_owned()),
            reason: "the daemon restarted while this run was going".to_owned(),
        },
    }
}

pub fn event_bridge_error() -> ThreadEvent {
    event(
        21,
        EventBody::BridgeError {
            message: "Pi returned an invalid RPC record.".to_owned(),
        },
    )
}

/// The Pi program setting with a path the user named, and a PATH that came from a
/// login shell — the state a settings panel has to be able to show: what was set,
/// what would actually run, and how much the daemon has checked.
pub fn pi_program_named() -> PiProgram {
    PiProgram {
        configured: Some("/Users/dev/.local/bin/pi".to_owned()),
        resolved: Some("/Users/dev/.local/bin/pi".to_owned()),
        problem: None,
        path_source: PathSource::LoginShell,
    }
}

/// No setting at all: the daemon found `pi` on its own PATH and has not asked a
/// login shell. `configured` being null and `resolved` naming something is the
/// common case, and a client that conflated the two would show an empty field for
/// a working install.
pub fn pi_program_searched() -> PiProgram {
    PiProgram {
        configured: None,
        resolved: Some("/opt/homebrew/bin/pi".to_owned()),
        problem: None,
        path_source: PathSource::Inherited,
    }
}

/// Multi-agent settings snapshot: one enabled agent with a custom binary, one
/// disabled agent, and one enabled agent missing on PATH.
pub fn agent_settings() -> AgentSettings {
    AgentSettings {
        agents: vec![
            AgentConfig {
                agent: AgentKind::Pi,
                enabled: true,
                binary_path: Some("/Users/dev/.local/bin/pi".to_owned()),
                args: vec!["--verbose".to_owned()],
                resolved: Some("/Users/dev/.local/bin/pi".to_owned()),
                problem: None,
            },
            AgentConfig {
                agent: AgentKind::Codex,
                enabled: false,
                binary_path: None,
                args: Vec::new(),
                resolved: Some("/opt/homebrew/bin/codex".to_owned()),
                problem: None,
            },
            AgentConfig {
                agent: AgentKind::Claude,
                enabled: true,
                binary_path: None,
                args: Vec::new(),
                resolved: None,
                problem: Some("no claude program was found on the PATH the daemon has".to_owned()),
            },
        ],
        path_source: PathSource::LoginShell,
    }
}

/// A worktree setup halfway through: the checkout exists, the agent stage has not
/// started, and the fetch could not reach the remote — which is why a stage can be
/// a warning without the setup having failed.
pub fn worktree_setup_running() -> WorktreeSetup {
    WorktreeSetup {
        thread_id: "t-1".to_owned(),
        sequence: 3,
        phase: SetupPhase::Running,
        started_at_ms: AT,
        ended_at_ms: None,
        branch: "feature/login".to_owned(),
        base_ref: "main".to_owned(),
        worktree_path: Some("/Users/dev/.nexo/worktrees/nexo-nsh/feature-login-1a2b".to_owned()),
        stages: vec![
            SetupStage {
                id: "fetch".to_owned(),
                status: SetupStageStatus::Warning,
                detail: Some("fatal: couldn't find remote ref main".to_owned()),
            },
            SetupStage {
                id: "checkout".to_owned(),
                status: SetupStageStatus::Done,
                detail: None,
            },
            SetupStage {
                id: "agent".to_owned(),
                status: SetupStageStatus::Pending,
                detail: None,
            },
        ],
        error: None,
        through_seq: seq(30),
    }
}

/// The event that carries it. The payload is the whole setup, so a client that
/// subscribed after the fetch stage still sees that stage.
pub fn event_worktree_setup() -> ThreadEvent {
    ThreadEvent {
        seq: seq(31),
        // The daemon produced this itself; no Pi process is behind it.
        epoch: None,
        epoch_seq: None,
        thread_id: "t-1".to_owned(),
        at_ms: AT + 8_000,
        // The command that started the setup is not carried on the later
        // snapshots: they are the setup reporting itself, not a user action.
        command_id: None,
        body: EventBody::WorktreeSetup {
            setup: worktree_setup_running(),
        },
    }
}

/// The event that carries a question Pi is blocked on. A client that was not
/// connected when Pi asked can still draw it, because the row keeps Pi's own
/// words and its own deadline.
pub fn event_runtime_dialog() -> ThreadEvent {
    ThreadEvent {
        seq: seq(32),
        epoch: Some("4211-1700000000000".to_owned()),
        epoch_seq: Some(seq(7)),
        thread_id: "t-1".to_owned(),
        at_ms: AT + 8_000,
        // Pi asked this itself; no user command caused it.
        command_id: None,
        body: EventBody::RuntimeUpsert {
            runtime: Box::new(runtime_waiting_dialog()),
        },
    }
}

/* -------------------------------------------------------------- subscribe ---- */

/// How a thread's spend is reported: cumulative buckets plus the context it would
/// fill next.
pub fn usage_reported() -> Usage {
    Usage {
        thread_id: "t-1".to_owned(),
        context_used: Some(12_400),
        context_size: Some(200_000),
        input_tokens: Some(9_100),
        output_tokens: Some(1_250),
        cache_read_tokens: Some(31_000),
        cache_write_tokens: Some(0),
        through_seq: seq(11),
    }
}

/// A background job as a host reports it.
pub fn job_running() -> Job {
    Job {
        id: "bash-7a1c".to_owned(),
        thread_id: "t-1".to_owned(),
        label: "npm run dev".to_owned(),
        kind: "bash".to_owned(),
        status: JobStatus::Running,
        detail: Some("compiling 3/10".to_owned()),
        output: Some("vite v6.0.0  ready in 412 ms\n".to_owned()),
        started_at_ms: 1_700_000_000_000,
        completed_at_ms: None,
        through_seq: seq(10),
    }
}

pub fn snapshot_thread() -> Snapshot {
    Snapshot {
        subscription_id: "s-thread-1".to_owned(),
        scope: Scope::Thread {
            thread_id: "t-1".to_owned(),
        },
        store_id: STORE_ID.to_owned(),
        through_seq: seq(12),
        threads: ThreadPage {
            items: vec![thread_shell()],
            next_cursor: None,
            through_seq: seq(12),
            truncated: false,
            total: 1,
        },
        transcript: Some(transcript_page()),
        queue: Some(queue_two_rows()),
        usage: Some(usage_reported()),
        todos: Some(todo_list()),
        jobs: vec![job_running()],
        runtime: Some(runtime_running()),
        runtimes: Vec::new(),
        setup: Some(worktree_setup_running()),
    }
}

pub fn snapshot_shell() -> Snapshot {
    Snapshot {
        subscription_id: "s-shell-1".to_owned(),
        scope: Scope::Shell { project_id: None },
        store_id: STORE_ID.to_owned(),
        through_seq: seq(12),
        threads: thread_page(),
        transcript: None,
        queue: None,
        usage: None,
        todos: None,
        jobs: Vec::new(),
        runtime: None,
        runtimes: vec![runtime_running()],
        setup: None,
    }
}

pub fn todo_list() -> TodoList {
    TodoList {
        thread_id: "t-1".to_owned(),
        items: vec![
            TodoItem {
                content: "Read the parser".to_owned(),
                status: TodoStatus::Completed,
            },
            TodoItem {
                content: "Patch the fold".to_owned(),
                status: TodoStatus::InProgress,
            },
            TodoItem {
                content: "Run the tests".to_owned(),
                status: TodoStatus::Pending,
            },
        ],
        through_seq: seq(11),
    }
}

pub fn event_todo_replace() -> ThreadEvent {
    ThreadEvent {
        seq: seq(11),
        epoch: None,
        epoch_seq: None,
        thread_id: "t-1".to_owned(),
        at_ms: AT,
        command_id: None,
        body: EventBody::TodoReplace { todos: todo_list() },
    }
}

pub fn replay_after_cursor() -> Replay {
    Replay {
        store_id: STORE_ID.to_owned(),
        subscription_id: "s-thread-1".to_owned(),
        from_seq: seq(10),
        through_seq: seq(12),
        events: vec![
            event_runtime_upsert(),
            event_message_streaming(),
            event_message_upsert(),
        ],
        truncated: false,
    }
}

pub fn replay_truncated() -> Replay {
    Replay {
        store_id: STORE_ID.to_owned(),
        subscription_id: "s-thread-1".to_owned(),
        from_seq: seq(5),
        through_seq: seq(12),
        events: vec![event_runtime_upsert()],
        truncated: true,
    }
}

pub fn synchronized() -> Synchronized {
    Synchronized {
        subscription_id: "s-thread-1".to_owned(),
        through_seq: seq(12),
        store_id: STORE_ID.to_owned(),
    }
}

pub fn resync_required() -> ResyncRequired {
    ResyncRequired {
        subscription_id: "s-thread-1".to_owned(),
        reason: ResyncReason::ReplayTooLarge,
        oldest_seq: seq(1),
        newest_seq: seq(12),
        store_id: STORE_ID.to_owned(),
    }
}

/* ------------------------------------------------------------- envelopes ---- */

pub fn hello() -> Hello {
    Hello {
        protocol_version: crate::PROTOCOL_VERSION,
        client_version: "0.1.0".to_owned(),
        capabilities: vec!["threadPages".to_owned(), "atomicUpdates".to_owned()],
    }
}

pub fn welcome() -> Welcome {
    Welcome {
        protocol_version: crate::PROTOCOL_VERSION,
        store: StoreInfo {
            store_id: STORE_ID.to_owned(),
            protocol_version: crate::PROTOCOL_VERSION,
            daemon_version: DAEMON_VERSION.to_owned(),
            newest_seq: seq(12),
        },
        capabilities: vec![
            "threadPages".to_owned(),
            "atomicUpdates".to_owned(),
            "worktrees".to_owned(),
        ],
    }
}

pub fn request_send() -> Request {
    Request {
        request_id: "c-1".to_owned(),
        command_id: "c-1".to_owned(),
        method: Method::PiSend,
        payload: json!({ "threadId": "t-1", "message": "List the files in this folder, then stop." }),
    }
}

pub fn response_ok() -> Response {
    Response::ok(
        "c-1",
        json!({ "accepted": true, "commandId": "c-1", "runId": "run-1" }),
    )
}

/// A failure a client can act on: the runtime is gone, so the retry needs a new id.
pub fn response_failure_runtime_gone() -> Response {
    Response::failed(
        "c-1",
        Error::new(
            ErrorCode::RuntimeGone,
            "this thread has no running Pi process; start it again before sending",
            Retry::NewCommand,
        )
        .with_details(json!({ "threadId": "t-1", "runtimeState": "gone" })),
    )
}

pub fn response_unknown_method() -> Response {
    Response::failed(
        "c-9",
        Error::new(
            ErrorCode::UnknownMethod,
            "no method named `pi.sends` in protocol 1",
            Retry::Never,
        )
        .with_details(json!({ "name": "pi.sends", "servedProtocols": [1] })),
    )
}

/* -------------------------------------------------------------- receipts ---- */

pub fn receipt_completed() -> CommandReceipt {
    CommandReceipt {
        command_id: "c-1".to_owned(),
        thread_id: Some("t-1".to_owned()),
        method: Method::PiSend,
        state: ReceiptState::Completed,
        response: Some(response_ok()),
        created_at_ms: AT,
        updated_at_ms: AT + 200,
        payload: Some(request_send().payload),
    }
}

/// The receipt a daemon writes when it restarts over an action it never saw an
/// answer to.
pub fn receipt_unknown() -> CommandReceipt {
    CommandReceipt {
        state: ReceiptState::Unknown,
        response: None,
        updated_at_ms: AT + 60_000,
        ..receipt_completed()
    }
}

/* ------------------------------------------------------------ the fixture set ---- */

/// Every valid fixture, named the way the JSON files and the TypeScript module
/// name them.
pub fn valid() -> Vec<(&'static str, Value)> {
    fn named<T: serde::Serialize>(value: &T) -> Value {
        serde_json::to_value(value).expect("a fixture always serializes")
    }
    vec![
        ("hello", named(&hello())),
        ("welcome", named(&welcome())),
        ("request-send", named(&request_send())),
        ("response-ok", named(&response_ok())),
        (
            "response-error-runtime-gone",
            named(&response_failure_runtime_gone()),
        ),
        (
            "response-error-unknown-method",
            named(&response_unknown_method()),
        ),
        ("frame-hello", named(&ClientFrame::Hello { hello: hello() })),
        (
            "frame-subscribe-thread",
            named(&ClientFrame::Subscribe {
                subscribe: Subscribe {
                    store_id: None,
                    subscription_id: "s-thread-1".to_owned(),
                    scope: Scope::Thread {
                        thread_id: "t-1".to_owned(),
                    },
                    cursor: Some(seq(9)),
                },
            }),
        ),
        (
            "frame-subscribe-shell",
            named(&ClientFrame::Subscribe {
                subscribe: Subscribe {
                    store_id: None,
                    subscription_id: "s-shell-1".to_owned(),
                    scope: Scope::Shell { project_id: None },
                    cursor: None,
                },
            }),
        ),
        (
            "frame-request",
            named(&ClientFrame::Request {
                request: request_send(),
            }),
        ),
        (
            "frame-welcome",
            named(&ServerFrame::Welcome { welcome: welcome() }),
        ),
        (
            "frame-accepted",
            named(&ServerFrame::Accepted {
                accepted: SubmissionAccepted {
                    request_id: "request-submit-1".into(), command_id: "submit-1".into(),
                    thread_id: "t-1".into(), run_id: "t-1-r1".into(), message_id: "t-1-m1".into(),
                },
            }),
        ),
        (
            "frame-response-ok",
            named(&ServerFrame::Response {
                response: response_ok(),
            }),
        ),
        (
            "frame-response-error",
            named(&ServerFrame::Response {
                response: response_failure_runtime_gone(),
            }),
        ),
        (
            "frame-snapshot-thread",
            named(&ServerFrame::Snapshot {
                snapshot: Box::new(snapshot_thread()),
            }),
        ),
        (
            "frame-snapshot-shell",
            named(&ServerFrame::Snapshot {
                snapshot: Box::new(snapshot_shell()),
            }),
        ),
        (
            "frame-replay",
            named(&ServerFrame::Replay {
                replay: replay_after_cursor(),
            }),
        ),
        (
            "frame-synchronized",
            named(&ServerFrame::Synchronized {
                synchronized: synchronized(),
            }),
        ),
        (
            "frame-resync-required",
            named(&ServerFrame::ResyncRequired {
                resync_required: resync_required(),
            }),
        ),
        (
            "frame-version-unsupported",
            named(&ServerFrame::VersionUnsupported {
                error: Error::version_unsupported(1, &[2], DAEMON_VERSION),
            }),
        ),
        (
            "frame-event-message-upsert",
            named(&ServerFrame::Update {
                update: live_update(event_message_upsert()),
            }),
        ),
        (
            "frame-event-interrupted",
            named(&ServerFrame::Update {
                update: live_update(event_interrupted()),
            }),
        ),
        (
            "frame-event-bridge-error",
            named(&ServerFrame::Update {
                update: live_update(event_bridge_error()),
            }),
        ),
        (
            "frame-event-queue-empty",
            named(&ServerFrame::Update {
                update: live_update(event_queue_replaced()),
            }),
        ),
        (
            "frame-event-worktree-setup",
            named(&ServerFrame::Update {
                update: live_update(event_worktree_setup()),
            }),
        ),
        (
            "frame-event-runtime-dialog",
            named(&ServerFrame::Update {
                update: live_update(event_runtime_dialog()),
            }),
        ),
        ("message-string-content", named(&message_user_plain())),
        ("message-array-content", named(&message_assistant_blocks())),
        ("message-tool-result", named(&message_tool_result())),
        ("message-with-image", named(&message_with_image())),
        ("message-compaction", named(&message_compaction())),
        ("call-running", named(&call_running())),
        ("call-result", named(&call_with_result())),
        ("call-failed", named(&call_failed())),
        ("queue-two-rows", named(&queue_two_rows())),
        ("queue-empty", named(&queue_empty())),
        ("runtime-running", named(&runtime_running())),
        ("runtime-waiting-dialog", named(&runtime_waiting_dialog())),
        ("runtime-gone", named(&runtime_gone())),
        ("todo-list", named(&todo_list())),
        ("thread-shell", named(&thread_shell())),
        ("thread-shell-worktree", named(&thread_shell_worktree())),
        ("project", named(&project())),
        ("transcript-page", named(&transcript_page())),
        ("transcript-page-empty", named(&transcript_page_empty())),
        (
            "transcript-page-truncated",
            named(&transcript_page_truncated()),
        ),
        ("thread-page", named(&thread_page())),
        ("receipt-completed", named(&receipt_completed())),
        ("receipt-unknown", named(&receipt_unknown())),
        ("pi-program-named", named(&pi_program_named())),
        ("pi-program-searched", named(&pi_program_searched())),
        ("agent-settings", named(&agent_settings())),
        ("event-interrupted", named(&event_interrupted())),
        ("worktree-setup-running", named(&worktree_setup_running())),
        ("event-worktree-setup", named(&event_worktree_setup())),
        ("event-todo-replace", named(&event_todo_replace())),
    ]
}

/// Values a decoder must refuse, each with the reason it is wrong.
pub fn invalid() -> Vec<(&'static str, &'static str, Value)> {
    vec![
        (
            "seq-past-safe",
            "a sequence number past 2^53-1",
            json!({"seq": 9_007_199_254_740_992_u64}),
        ),
        (
            "seq-negative",
            "a negative sequence number",
            json!({"seq": -1}),
        ),
        (
            "seq-fractional",
            "a fractional sequence number",
            json!({"seq": 1.5}),
        ),
        (
            "unknown-frame-kind",
            "a frame kind this protocol does not define",
            json!({"kind": "telepathy"}),
        ),
        (
            "unknown-event-kind",
            "an event kind this protocol does not define",
            json!({
                "seq": 1, "epoch": null, "epochSeq": null, "threadId": "t-1",
                "atMs": 0, "commandId": null, "body": {"kind": "mindRead"},
            }),
        ),
        (
            "unknown-method-name",
            "a method name this protocol does not define",
            json!({"commandId": "c-1", "method": "pi.sends", "payload": {}}),
        ),
        (
            "missing-required-field",
            "a response with no commandId",
            json!({"ok": true, "data": null, "error": null}),
        ),
        (
            "unknown-error-code",
            "an error code a client cannot act on",
            json!({"code": "MAYBE_LATER", "message": "?", "retry": "never", "details": null}),
        ),
        (
            "message-without-content",
            "a message row whose body is missing",
            json!({
                "id": "m-1", "threadId": "t-1", "runId": null, "role": "user",
                "thinking": [], "atMs": null, "intent": null, "stopReason": null,
                "throughSeq": 1,
            }),
        ),
        (
            "runtime-dialog-unknown-kind",
            "a question kind this client has no way to draw",
            json!({
                "id": "rt-1", "threadId": "t-1", "state": "waiting", "epoch": null,
                "startedAtMs": null, "lastError": null,
                "dialog": {
                    "id": "dlg-1", "kind": "telepathy", "title": null, "message": null,
                    "placeholder": null, "prefill": null, "options": [], "timeoutMs": null,
                    "askedAtMs": 0,
                },
                "throughSeq": 1,
            }),
        ),
        (
            "pi-program-unknown-path-source",
            "a Pi program answer that claims a PATH the protocol does not name",
            json!({
                "configured": null, "resolved": "/opt/homebrew/bin/pi", "problem": null,
                "pathSource": "telepathy",
            }),
        ),
        (
            "agent-settings-unknown-agent",
            "an agent settings entry that names an agent this protocol does not know",
            json!({
                "agents": [{
                    "agent": "telepathy", "enabled": true, "binaryPath": null,
                    "resolved": null, "problem": null,
                }],
                "pathSource": "inherited",
            }),
        ),
    ]
}

/// One atomic live frame, shared with the transport tests.
pub fn live_update(event: ThreadEvent) -> crate::subscribe::Update {
    crate::subscribe::Update {
        subscription_id: "s-thread".to_owned(),
        store_id: STORE_ID.to_owned(),
        through_seq: event.seq,
        events: vec![event],
    }
}
