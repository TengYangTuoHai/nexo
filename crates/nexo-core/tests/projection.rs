//! The projector's behaviour, from the records Pi actually sends.
//!
//! These are the acceptance tests for moving the projection out of the GUI: the
//! same records folded live and folded again on replay must agree; two threads
//! interleaved must not bleed into each other; a prompt the client sent must not
//! appear twice; a tool result must land on its call whether it arrives before or
//! after the message that asked for it; and a run that ends must leave no live
//! state behind.

use nexo_core::projection::{MESSAGES_PER_THREAD, Projector, raw};
use nexo_proto::entities::{
    AgentKind, AskOption, AskQuestionKind, CallState, ContentBlock, DialogKind, JobStatus,
    MessageContent, PromptImage, PromptIntent, RunStatus, RuntimeState, StoredFile, ThreadStatus,
    TodoStatus,
};
use nexo_proto::events::EventBody;
use serde_json::{Value, json};

const T1: &str = "t-1";
const T2: &str = "t-2";

/// A clock the tests drive by hand, so a fold's timestamps are part of the
/// assertion rather than a race with the machine.
struct Clock(i64);

impl Clock {
    fn at(&mut self, step: i64) -> i64 {
        self.0 += step;
        self.0
    }
}

/// Folds one record, routing it by the `threadId` the tests add (Pi's own records
/// name no thread; the daemon knows which session a record came from).
fn fold(projector: &mut Projector, clock: &mut Clock, record: Value) -> Vec<EventBody> {
    let thread = record
        .get("threadId")
        .and_then(Value::as_str)
        .unwrap_or(T1)
        .to_owned();
    projector.apply(&thread, &record, clock.at(100))
}

fn open_two(projector: &mut Projector) -> Clock {
    let clock = Clock(1_700_000_000_000i64);
    projector.open(T1, "nexo-nsh", "List the files", AgentKind::Pi, clock.0);
    projector.open(T2, "nexo-nsh", "Add the transport", AgentKind::Pi, clock.0);
    clock
}

/* ------------------------------------------------------------- determinism ---- */

#[test]
fn the_same_records_fold_to_the_same_state_twice() {
    let records = transcript_records();

    let mut live = Projector::new();
    let mut clock = open_two(&mut live);
    for record in &records {
        fold(&mut live, &mut clock, record.clone());
    }

    let mut replay = Projector::new();
    let mut clock = open_two(&mut replay);
    for record in &records {
        fold(&mut replay, &mut clock, record.clone());
    }

    assert_eq!(
        live.thread(T1).expect("thread"),
        replay.thread(T1).expect("thread"),
        "replay did not reproduce the live projection"
    );
    assert_eq!(
        live.thread(T2).expect("thread"),
        replay.thread(T2).expect("thread")
    );
}

#[test]
fn ids_are_minted_from_the_fold_not_from_the_clock() {
    // The same records applied at different times must produce the same ids, or a
    // snapshot and a replay would describe the same row under two names.
    let records = transcript_records();

    let mut first = Projector::new();
    let mut clock = open_two(&mut first);
    for record in &records {
        fold(&mut first, &mut clock, record.clone());
    }

    let mut second = Projector::new();
    let mut clock = Clock(1_800_000_000_000i64);
    second.open(T1, "nexo-nsh", "List the files", AgentKind::Pi, clock.0);
    second.open(T2, "nexo-nsh", "Add the transport", AgentKind::Pi, clock.0);
    for record in &records {
        fold(&mut second, &mut clock, record.clone());
    }

    let ids = |projector: &Projector| -> Vec<String> {
        projector
            .thread(T1)
            .expect("thread")
            .messages
            .iter()
            .map(|message| message.id.clone())
            .collect()
    };
    assert_eq!(ids(&first), ids(&second));
    assert!(!ids(&first).is_empty());
}

/* ------------------------------------------------------------- isolation ---- */

#[test]
fn interleaved_threads_do_not_bleed_into_each_other() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"threadId": T2, "type": "agent_start"}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "message_update",
            "assistantMessageEvent": {"type": "text_delta", "delta": "one"},
        }),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({
            "threadId": T2,
            "type": "message_update",
            "assistantMessageEvent": {"type": "text_delta", "delta": "two"},
        }),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"threadId": T2, "type": "queue_update", "steering": ["queued for two"], "followUp": []}),
    );

    let one = projector.thread(T1).expect("thread");
    let two = projector.thread(T2).expect("thread");
    assert_eq!(text_of(&one.live), "one");
    assert_eq!(text_of(&two.live), "two");
    assert_eq!(two.queue.steering.len(), 1);
    assert!(one.queue.steering.is_empty());
    assert_eq!(two.queue.steering[0].id, format!("{T2}-qs0"));
}

#[test]
fn a_record_for_a_thread_that_is_not_there_changes_nothing() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    let events = projector.apply(
        "t-nope",
        &json!({"type": "agent_start"}),
        clock.at(100),
    );
    assert!(events.is_empty());
    assert!(projector.thread("t-nope").is_none());
}

/* ------------------------------------------------------------- prompts ---- */

#[test]
fn a_prompt_already_on_screen_is_not_recorded_twice() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    projector.record_prompt(T1, "List the files", &[], Some(PromptIntent::TurnStart), clock.at(100));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "user", "content": "List the files"}}),
    );
    // A prompt the user genuinely sent twice stays two rows.
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "user", "content": "List the files"}}),
    );

    let state = projector.thread(T1).expect("thread");
    let prompts: Vec<&str> = state
        .messages
        .iter()
        .filter(|message| message.role == nexo_proto::entities::MessageRole::User)
        .map(|message| match &message.content {
            MessageContent::Text(text) => text.as_str(),
            MessageContent::Blocks(_) => "",
        })
        .collect();
    assert_eq!(prompts, vec!["List the files", "List the files"]);
    assert_eq!(state.messages[0].intent, Some(PromptIntent::TurnStart));
    // The second row is a prompt the user really sent again, so nothing this daemon
    // remembers is spent on it.
    assert_eq!(state.messages[1].intent, None);
    assert_eq!(state.shell.message_count, 2);
    assert!(state.pending_prompts.is_empty());
}

#[test]
fn a_prompt_with_images_keeps_them_in_its_row() {
    // The row the daemon writes is what a reload shows, so the images have to be
    // part of it: Pi's echo of the same prompt is suppressed and would not supply
    // them a second time.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    let image = PromptImage {
        data: "AAEC".to_owned(),
        mime_type: "image/png".to_owned(),
    };
    projector.record_prompt(
        T1,
        "What is in this picture?",
        std::slice::from_ref(&image),
        Some(PromptIntent::TurnStart),
        clock.at(100),
    );

    let state = projector.thread(T1).expect("thread");
    let row = &state.messages[0];
    assert_eq!(
        row.content,
        MessageContent::Blocks(vec![
            ContentBlock::Text {
                text: "What is in this picture?".to_owned(),
            },
            ContentBlock::Image {
                data: image.data.clone(),
                mime_type: image.mime_type.clone(),
            },
        ])
    );
    // The row still answers Pi's echo: the echo is matched on the prompt's text,
    // which the image blocks leave alone.
    assert_eq!(state.pending_prompts.len(), 1);
    assert_eq!(state.pending_prompts[0].text, "What is in this picture?");
}

#[test]
fn an_echo_that_carries_pis_note_answers_the_prompt_on_screen() {
    // Pi writes its own note after a blank line when it resizes an image or takes
    // one out. The echo is still the prompt the daemon recorded — the same message
    // with what Pi did said underneath — so it must not become a second row. The
    // row keeps the user's words and the image they sent.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    let image = PromptImage {
        data: "AAEC".to_owned(),
        mime_type: "image/png".to_owned(),
    };
    projector.record_prompt(
        T1,
        "What is in this picture?",
        std::slice::from_ref(&image),
        Some(PromptIntent::TurnStart),
        clock.at(100),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "message_end",
            "message": {"role": "user", "content": [{
                "type": "text",
                "text": "What is in this picture?\n\n[Image: original 4000x2000, displayed at 2000x1000. Multiply coordinates by 2.00 to map to original image.]",
            }]},
        }),
    );

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.messages.len(), 1, "Pi's note put the prompt on screen twice");
    assert_eq!(state.messages[0].intent, Some(PromptIntent::TurnStart));
    assert_eq!(
        state.messages[0].content,
        MessageContent::Blocks(vec![
            ContentBlock::Text {
                text: "What is in this picture?".to_owned(),
            },
            ContentBlock::Image {
                data: image.data.clone(),
                mime_type: image.mime_type.clone(),
            },
        ])
    );
    assert!(state.pending_prompts.is_empty());
}

#[test]
fn an_echo_that_only_begins_with_a_prompt_is_a_row_of_its_own() {
    // A prompt that merely starts with one the daemon remembers — and is not Pi's
    // note after a blank line — is a different message, so it keeps its own row.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    projector.record_prompt(T1, "List the files", &[], Some(PromptIntent::TurnStart), clock.at(100));
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "message_end",
            "message": {"role": "user", "content": [{"type": "text", "text": "List the files and folders"}]},
        }),
    );

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.messages.len(), 2);
    assert_eq!(state.messages[1].intent, None);
}

#[test]
fn a_prompt_read_back_from_pi_keeps_its_images() {
    // A thread whose session is resumed is rebuilt from Pi's own messages, and Pi
    // stores a prompt's images as `ImageContent` blocks. Dropping them here would
    // take the picture out of a prompt that is still on screen.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "response",
            "command": "get_messages",
            "success": true,
            "data": {"messages": [
                {"role": "user", "content": [
                    {"type": "text", "text": "What is in this picture?"},
                    {"type": "image", "data": "AAEC", "mimeType": "image/png"},
                ]},
            ]},
        }),
    );

    let state = projector.thread(T1).expect("thread");
    assert_eq!(
        state.messages[0].content,
        MessageContent::Blocks(vec![
            ContentBlock::Text {
                text: "What is in this picture?".to_owned(),
            },
            ContentBlock::Image {
                data: "AAEC".to_owned(),
                mime_type: "image/png".to_owned(),
            },
        ])
    );
}

#[test]
fn a_prompt_pi_was_holding_appears_with_the_intent_it_went_out_with() {
    // A queued prompt has no row of its own — the queue card is what shows it — so
    // Pi's echo is the row, and it has to say which queue it came from. Without the
    // intent the transcript cannot mark a promoted prompt "Steer".
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    projector.expect_prompt(T1, "note the largest one", PromptIntent::Steer);
    projector.expect_prompt(T1, "and then summarise", PromptIntent::QueuedTurn);
    projector.expect_prompt(T1, "actually do this instead", PromptIntent::PromotedQueuedToSteer);
    // Delivered in Pi's order, which is not the order they were sent in.
    for text in [
        "actually do this instead",
        "note the largest one",
        "and then summarise",
    ] {
        fold(
            &mut projector,
            &mut clock,
            json!({"type": "message_end", "message": {"role": "user", "content": text}}),
        );
    }

    let state = projector.thread(T1).expect("thread");
    let intents: Vec<Option<PromptIntent>> = state
        .messages
        .iter()
        .map(|message| message.intent)
        .collect();
    assert_eq!(
        intents,
        vec![
            Some(PromptIntent::PromotedQueuedToSteer),
            Some(PromptIntent::Steer),
            Some(PromptIntent::QueuedTurn),
        ]
    );
    assert!(state.pending_prompts.is_empty());
}

#[test]
fn a_prompt_whose_echo_never_comes_is_let_go() {
    // Pi consumed the prompt itself, or refused it, or the queue holding it was
    // cleared. Whatever the reason, a stranded memory answers the *next* prompt's
    // echo, so the next row is the one that goes wrong.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    projector.record_prompt(T1, "/a command of Pi's", &[], Some(PromptIntent::TurnStart), clock.at(100));
    projector.forget_prompt(T1, "/a command of Pi's");
    projector.expect_prompt(T1, "queued, then dropped", PromptIntent::QueuedTurn);
    projector.forget_queued_prompts(T1);

    // A prompt that goes out after all that keeps its own intent.
    projector.record_prompt(T1, "the next one", &[], Some(PromptIntent::TurnStart), clock.at(100));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "user", "content": "the next one"}}),
    );

    let state = projector.thread(T1).expect("thread");
    let prompts: Vec<&str> = state
        .messages
        .iter()
        .filter(|message| message.role == nexo_proto::entities::MessageRole::User)
        .map(|message| match &message.content {
            MessageContent::Text(text) => text.as_str(),
            MessageContent::Blocks(_) => "",
        })
        .collect();
    assert_eq!(prompts, vec!["/a command of Pi's", "the next one"]);
    assert_eq!(state.messages[1].intent, Some(PromptIntent::TurnStart));
    assert!(state.pending_prompts.is_empty());
}

#[test]
fn writing_into_a_settled_thread_opens_it_again() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    projector.settle(T1, clock.at(100));
    assert!(projector.thread(T1).expect("thread").shell.settled_at_ms.is_some());

    projector.record_prompt(T1, "One more thing", &[], None, clock.at(100));
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.shell.settled_at_ms, None);
    assert!(state.shell.unsettled_at_ms.is_some());
}

#[test]
fn a_turn_the_agent_failed_closes_its_run_and_keeps_what_was_said() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"threadId": T1, "type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({
            "threadId": T1,
            "type": "message_update",
            "assistantMessageEvent": {"type": "text_delta", "delta": "Looking into it."},
        }),
    );

    let events = fold(
        &mut projector,
        &mut clock,
        json!({
            "threadId": T1,
            "type": "agent_failed",
            "error": "the model route has no credentials",
        }),
    );

    let state = projector.thread(T1).expect("thread");
    // Not "working" any more: the run is closed and says how.
    assert_eq!(state.shell.status, ThreadStatus::Failed);
    let run = state.shell.run.as_ref().expect("a run");
    assert_eq!(run.status, RunStatus::Failed);
    assert!(run.completed_at_ms.is_some());
    // The text a client already showed stays, under its finished row.
    assert!(
        state.messages.iter().any(|message| message
            .content
            .blocks()
            .is_some_and(|blocks| blocks
                .iter()
                .any(|block| matches!(block, ContentBlock::Text { text } if text == "Looking into it.")))),
        "{:?}",
        state.messages
    );
    // And the reason reaches the client as its own event, not only as status.
    assert!(
        events.iter().any(|event| matches!(event, EventBody::BridgeError { message } if message.contains("credentials"))),
        "{events:?}"
    );
}

#[test]
fn a_mode_the_agent_changed_itself_reaches_the_row() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    let events = fold(
        &mut projector,
        &mut clock,
        json!({"threadId": T1, "type": "work_mode_update", "mode": "read-only"}),
    );
    assert_eq!(
        projector.thread(T1).expect("thread").shell.work_mode,
        "read-only"
    );
    assert!(matches!(events.as_slice(), [EventBody::ThreadUpsert { .. }]));

    // The same mode again is not a change: a projection repeats itself.
    let again = fold(
        &mut projector,
        &mut clock,
        json!({"threadId": T1, "type": "work_mode_update", "mode": "read-only"}),
    );
    assert!(again.is_empty(), "{again:?}");
}

#[test]
fn a_background_job_is_a_row_while_the_host_lists_it() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    let started = fold(
        &mut projector,
        &mut clock,
        json!({
            "threadId": T1,
            "type": "job_update",
            "id": "bash-1",
            "label": "npm run dev",
            "kind": "bash",
            "status": "running",
            "detail": "compiling",
            "startedAt": 1_700_000_000_000i64,
        }),
    );
    assert!(matches!(started.as_slice(), [EventBody::JobUpsert { .. }]), "{started:?}");
    assert_eq!(projector.thread(T1).expect("thread").jobs.len(), 1);

    // The same row again is not a change.
    let again = fold(
        &mut projector,
        &mut clock,
        json!({
            "threadId": T1,
            "type": "job_update",
            "id": "bash-1",
            "label": "npm run dev",
            "kind": "bash",
            "status": "running",
            "detail": "compiling",
            "startedAt": 1_700_000_000_000i64,
        }),
    );
    assert!(again.is_empty(), "{again:?}");

    // A settled job keeps its place: the list is by start time, not by update.
    fold(
        &mut projector,
        &mut clock,
        json!({
            "threadId": T1,
            "type": "job_update",
            "id": "bash-2",
            "label": "sleep 30",
            "kind": "bash",
            "status": "running",
            "startedAt": 1_700_000_001_000i64,
        }),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({
            "threadId": T1,
            "type": "job_update",
            "id": "bash-1",
            "label": "npm run dev",
            "kind": "bash",
            "status": "completed",
            "detail": "exit code: 0",
            "startedAt": 1_700_000_000_000i64,
            "completedAt": 1_700_000_002_000i64,
        }),
    );
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.jobs.len(), 2);
    assert_eq!(state.jobs[0].id, "bash-2", "newest first");
    assert_eq!(state.jobs[1].status, JobStatus::Completed);

    // A job the host stopped listing is removed, not kept as finished.
    let removed = fold(
        &mut projector,
        &mut clock,
        json!({"threadId": T1, "type": "job_remove", "id": "bash-1"}),
    );
    assert!(matches!(removed.as_slice(), [EventBody::JobRemove { .. }]), "{removed:?}");
    assert_eq!(projector.thread(T1).expect("thread").jobs.len(), 1);
    // Removing a job nobody has is not an event.
    assert!(
        fold(&mut projector, &mut clock, json!({"threadId": T1, "type": "job_remove", "id": "nope"})).is_empty()
    );
}

#[test]
fn what_the_agent_spent_is_one_row_that_only_moves_when_it_changes() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    let events = fold(
        &mut projector,
        &mut clock,
        json!({
            "threadId": T1,
            "type": "usage_update",
            "contextUsed": 12_400,
            "contextSize": 200_000,
            "inputTokens": 9_100,
            "outputTokens": 1_250,
        }),
    );
    assert_eq!(events.len(), 1, "{events:?}");
    let EventBody::UsageReplace { usage } = &events[0] else {
        panic!("expected a usage row, got {:?}", events[0]);
    };
    assert_eq!(usage.thread_id, T1);
    assert_eq!(usage.context_used, Some(12_400));
    assert_eq!(usage.cache_read_tokens, None, "an absent figure is absent");

    // The same figures again are not a change: a re-reported meter must not append
    // an event per step.
    let again = fold(
        &mut projector,
        &mut clock,
        json!({
            "threadId": T1,
            "type": "usage_update",
            "contextUsed": 12_400,
            "contextSize": 200_000,
            "inputTokens": 9_100,
            "outputTokens": 1_250,
        }),
    );
    assert!(again.is_empty(), "{again:?}");

    // A report with nothing in it is not a row either.
    let empty = fold(&mut projector, &mut clock, json!({"threadId": T2, "type": "usage_update"}));
    assert!(empty.is_empty(), "{empty:?}");
}

#[test]
fn a_pi_response_adds_its_usage_to_the_sessions_meter() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    let events = fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "message_end",
            "message": {
                "role": "assistant",
                "content": [{"type": "text", "text": "First."}],
                "usage": {"input": 100, "output": 20, "cacheRead": 30, "cacheWrite": 5},
            },
        }),
    );
    let usage = events
        .iter()
        .find_map(|event| match event {
            EventBody::UsageReplace { usage } => Some(usage),
            _ => None,
        })
        .expect("a usage row");
    assert_eq!(usage.input_tokens, Some(100));
    assert_eq!(usage.output_tokens, Some(20));
    assert_eq!(usage.cache_read_tokens, Some(30));
    assert_eq!(usage.cache_write_tokens, Some(5));

    // Pi reports each response, not a cumulative session total; the projector
    // maintains the meter the cumulative agents report themselves.
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "message_end",
            "message": {
                "role": "assistant",
                "content": [{"type": "text", "text": "Second."}],
                "usage": {"input": 40, "output": 10},
            },
        }),
    );
    let state = projector.thread(T1).expect("thread");
    let usage = state.usage.as_ref().expect("the meter");
    assert_eq!(usage.input_tokens, Some(140));
    assert_eq!(usage.output_tokens, Some(30));
    assert_eq!(usage.cache_read_tokens, Some(30));
    assert_eq!(usage.cache_write_tokens, Some(5));

    // A response that ended with no visible content still spent tokens.
    let events = fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "message_end",
            "message": {
                "role": "assistant",
                "content": [],
                "stopReason": "error",
                "usage": {"input": 5, "output": 2},
            },
        }),
    );
    assert!(matches!(events.as_slice(), [EventBody::UsageReplace { .. }]), "{events:?}");
    let state = projector.thread(T1).expect("thread");
    let usage = state.usage.as_ref().expect("the meter");
    assert_eq!(usage.input_tokens, Some(145));
    assert_eq!(usage.output_tokens, Some(32));

    // A daemon restart restores that running meter from the store, so the next
    // response adds to the session rather than starting the count again.
    let saved = projector.thread(T1).expect("thread");
    let mut reloaded = Projector::new();
    reloaded.hydrate(
        saved.shell.clone(),
        nexo_proto::entities::IdCounters {
            next_message: 1,
            next_run: 0,
        },
        saved.usage.clone(),
    );
    let mut later = Clock(1_700_000_100_000);
    fold(
        &mut reloaded,
        &mut later,
        json!({
            "type": "message_end",
            "message": {
                "role": "assistant",
                "content": [{"type": "text", "text": "After restart."}],
                "usage": {"input": 1, "output": 3},
            },
        }),
    );
    let usage = reloaded.thread(T1).expect("thread").usage.clone().expect("the meter");
    assert_eq!(usage.input_tokens, Some(146));
    assert_eq!(usage.output_tokens, Some(35));
}

/* ----------------------------------------------------------- lifecycle ---- */

#[test]
fn archiving_a_thread_moves_it_without_saying_anything_about_its_last_run() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"threadId": T1, "type": "agent_start"}));
    fold(&mut projector, &mut clock, json!({"threadId": T1, "type": "agent_settled"}));
    let ended_as = projector.thread(T1).expect("thread").shell.status;

    projector.set_archived(T1, true, clock.at(100));
    let state = projector.thread(T1).expect("thread");
    assert!(state.shell.is_archived());
    assert_eq!(
        state.shell.status, ended_as,
        "archiving decides where the row shows, not how the run ended"
    );

    // A second archive must not restamp the row: two windows can both offer it,
    // and a client that re-ordered its archived shelf on every click would be
    // reacting to a change that did not happen.
    let stamped = state.shell.archived_at_ms;
    assert!(
        projector.set_archived(T1, true, clock.at(100)).is_empty(),
        "archiving an archived thread records nothing"
    );
    assert_eq!(projector.thread(T1).expect("thread").shell.archived_at_ms, stamped);

    // And it is reversible, which is the whole difference from deleting.
    projector.set_archived(T1, false, clock.at(100));
    assert_eq!(
        projector.thread(T1).expect("thread").shell.archived_at_ms,
        None
    );
}

#[test]
fn deleting_a_thread_retires_the_row_and_closes_a_run_still_going() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"threadId": T1, "type": "agent_start"}));
    assert!(
        projector
            .thread(T1)
            .expect("thread")
            .shell
            .run
            .as_ref()
            .is_some_and(|run| run.is_open()),
        "the test needs a run that has not ended"
    );

    let events = projector.remove(T1, clock.at(100));
    // The run is closed in the same batch as the row is retired, so there is no
    // moment in the log where a deleted thread leaves work in progress behind:
    // the recovery sweep and the sidebar's Working shelf both read that state.
    assert!(
        matches!(
            events.as_slice(),
            [EventBody::RunUpsert { .. }, EventBody::ThreadUpsert { .. }]
        ),
        "{events:?}"
    );

    let state = projector.thread(T1).expect("thread");
    assert!(state.shell.is_deleted());
    assert_eq!(state.shell.status, ThreadStatus::Cancelled);
    assert!(
        state
            .shell
            .run
            .as_ref()
            .is_some_and(|run| !run.is_open()),
        "the run outlived the thread that started it"
    );

    // Deleting twice records nothing, and a deleted row has no other state to
    // change: the tombstone is the end of what can be done to it.
    assert!(projector.remove(T1, clock.at(100)).is_empty());
    assert!(projector.set_archived(T1, true, clock.at(100)).is_empty());
}

#[test]
fn auto_settle_leaves_a_deleted_thread_alone() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    for thread_id in [T1, T2] {
        fold(&mut projector, &mut clock, json!({"threadId": thread_id, "type": "agent_start"}));
        fold(&mut projector, &mut clock, json!({"threadId": thread_id, "type": "agent_settled"}));
    }
    projector.remove(T1, clock.at(100));

    let now = clock.0 + days(nexo_proto::AUTO_SETTLE_AFTER_DAYS) + 60_000;
    let settled = projector.auto_settle(now);
    assert_eq!(settled.iter().map(|(id, _)| id.as_str()).collect::<Vec<&str>>(), vec![T2]);
    assert!(
        projector.thread(T1).expect("thread").shell.settled_at_ms.is_none(),
        "a row nobody can read again should not be written to"
    );
}

/* ---------------------------------------------------------- auto-settle ---- */
/// A thread whose last activity is `ago` milliseconds before `now`.
fn days(ago: i64) -> i64 {
    ago * 24 * 60 * 60 * 1000
}

#[test]
fn an_idle_thread_settles_itself_and_a_recent_one_does_not() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(&mut projector, &mut clock, json!({"type": "agent_settled"}));

    // Four days on: the thread that has been touched since then stays, the one
    // nobody has opened goes to the shelf.
    let now = clock.0 + days(nexo_proto::AUTO_SETTLE_AFTER_DAYS) + 60_000;
    projector.record_prompt(T2, "Still mine", &[], None, now);
    let settled = projector.auto_settle(now);

    assert_eq!(settled.len(), 1);
    assert_eq!(settled[0].0, T1);
    assert!(projector.thread(T1).expect("thread").shell.settled_at_ms.is_some());
    assert!(projector.thread(T2).expect("thread").shell.settled_at_ms.is_none());
    // The event is the same row update a hand-settle produces, so a subscriber
    // cannot tell the two apart — which is the point.
    assert!(matches!(
        settled[0].1.as_slice(),
        [EventBody::ThreadUpsert { .. }]
    ));
}

#[test]
fn auto_settle_skips_pinned_blocked_and_deliberately_reopened_threads() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    projector.open("t-3", "nexo-nsh", "Waiting on a person", AgentKind::Pi, clock.0);
    projector.open("t-4", "nexo-nsh", "Brought back by hand", AgentKind::Pi, clock.0);
    for thread_id in [T1, T2, "t-3", "t-4"] {
        fold(&mut projector, &mut clock, json!({"threadId": thread_id, "type": "agent_start"}));
        fold(&mut projector, &mut clock, json!({"threadId": thread_id, "type": "agent_settled"}));
    }
    projector.toggle_pin(T1, clock.0);
    fold(
        &mut projector,
        &mut clock,
        json!({"threadId": "t-3", "type": "extension_ui_request", "method": "confirm", "id": "d-1"}),
    );
    projector.settle("t-4", clock.0);
    projector.unsettle("t-4", clock.0);

    let now = clock.0 + days(nexo_proto::AUTO_SETTLE_AFTER_DAYS) + 60_000;
    let settled = projector.auto_settle(now);

    // Only the thread with nothing protecting it goes to the shelf. T2 is the
    // control: the sweep does work, it just does not work on these three.
    assert_eq!(settled.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), [T2]);
    for thread_id in [T1, "t-3", "t-4"] {
        assert!(
            projector.thread(thread_id).expect("thread").shell.settled_at_ms.is_none(),
            "{thread_id} settled when it should not have"
        );
    }
}

#[test]
fn a_run_still_going_is_never_settled_however_old_its_timestamps_are() {
    // The case the activity cutoff alone gets wrong: a long run started days ago
    // has old timestamps, and settling its thread would pull the row out from
    // under the agent while it works.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));

    let now = clock.0 + days(nexo_proto::AUTO_SETTLE_AFTER_DAYS) + 60_000;
    let settled = projector.auto_settle(now);
    assert_eq!(
        settled.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(),
        [T2],
        "the running thread was offered for settling"
    );
    assert_eq!(
        projector.thread(T1).expect("thread").shell.status,
        ThreadStatus::Running
    );
}

#[test]
fn a_sweep_is_idempotent_and_only_reports_what_it_changed() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(&mut projector, &mut clock, json!({"type": "agent_settled"}));

    let now = clock.0 + days(nexo_proto::AUTO_SETTLE_AFTER_DAYS) + 60_000;
    assert_eq!(projector.auto_settle(now).len(), 2);
    // The next pass has nothing to say: a settled thread is not a candidate, and a
    // sweep that re-published rows would make every client redraw the sidebar.
    assert_eq!(projector.auto_settle(now + 60_000), Vec::new());
}

/* ------------------------------------------------------------- streaming ---- */

#[test]
fn streamed_text_accumulates_into_one_row() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    for delta in ["Listing", " them", " now."] {
        fold(
            &mut projector,
            &mut clock,
            json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": delta}}),
        );
    }

    let state = projector.thread(T1).expect("thread");
    let draft = state.live.draft.as_ref().expect("a draft while streaming");
    assert_eq!(text_of(&state.live), "Listing them now.");
    // One row, one id, however many deltas built it.
    let draft_id = draft.id.clone();

    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": [{"type": "text", "text": "Listing them now."}], "timestamp": 1_700_000_000_500i64}}),
    );
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.messages.len(), 1);
    assert_eq!(state.messages[0].id, draft_id, "the row kept the streaming id");
    assert!(state.live.draft.is_none());
}

#[test]
fn a_turn_that_ended_in_an_error_is_a_failed_run() {
    // Pi settles a turn after a provider error just as it does after an answer, so
    // the outcome has to come from the last message it sent. The row itself can be
    // empty, which is why the reason is recorded before the empty check.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": [], "stopReason": "error"}}),
    );
    fold(&mut projector, &mut clock, json!({"type": "agent_settled"}));

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.shell.status, ThreadStatus::Failed);
    assert_eq!(
        state.shell.run.as_ref().expect("run").status,
        nexo_proto::entities::RunStatus::Failed
    );

    // A retried error is replaced by the answer that followed it: the turn that
    // finally produced one is a completed turn, not a failed one.
    let mut retried = Projector::new();
    let mut clock = open_two(&mut retried);
    fold(&mut retried, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut retried,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": [], "stopReason": "error"}}),
    );
    fold(
        &mut retried,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": [{"type": "text", "text": "It worked."}], "stopReason": "stop"}}),
    );
    fold(&mut retried, &mut clock, json!({"type": "agent_settled"}));
    assert_eq!(
        retried.thread(T1).expect("thread").shell.status,
        ThreadStatus::Completed
    );
}

#[test]
fn a_finished_reply_carries_the_rate_pi_measured() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    let events = fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "message_end",
            "message": {
                "role": "assistant",
                "content": [{"type": "text", "text": "Done."}],
                "usage": {"input": 13686, "output": 154},
                "durationMs": 5588,
            },
        }),
    );

    let message = events
        .iter()
        .find_map(|event| match event {
            EventBody::MessageUpsert { message }
                if message.role == nexo_proto::entities::MessageRole::Assistant =>
            {
                Some(message)
            }
            _ => None,
        })
        .expect("the finished reply");
    assert_eq!(message.output_tokens, Some(154));
    assert_eq!(message.duration_ms, Some(5588));

    // A response that reported no count, or no clock, has no rate to state.
    let bare = fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": [{"type": "text", "text": "Bare."}]}}),
    );
    let bare = bare
        .iter()
        .find_map(|event| match event {
            EventBody::MessageUpsert { message }
                if message.role == nexo_proto::entities::MessageRole::Assistant =>
            {
                Some(message)
            }
            _ => None,
        })
        .expect("the second reply");
    assert_eq!((bare.output_tokens, bare.duration_ms), (None, None));
}

#[test]
fn a_history_read_brings_each_responses_rate_back() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "response", "command": "get_messages", "success": true, "data": {"messages": [
            {"role": "user", "content": "List the files", "timestamp": 1_700_000_000_000i64},
            {"role": "assistant", "content": [{"type": "text", "text": "Listing"}], "timestamp": 1_700_000_000_100i64, "usage": {"output": 42}, "durationMs": 1_200},
        ]}}),
    );

    let state = projector.thread(T1).expect("thread");
    let row = state.messages.last().expect("the reply");
    assert_eq!(row.output_tokens, Some(42));
    assert_eq!(row.duration_ms, Some(1_200));
}

#[test]
fn a_row_being_written_says_so_and_a_finished_row_does_not() {
    // A client cannot guess this from `stop_reason`: a row Pi ended after a tool
    // call carries one, and a row the daemon closed because the run was settled
    // carries none, yet both are finished. So the projection states it.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    let events = fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": "Listing"}}),
    );

    let upserts: Vec<&bool> = events
        .iter()
        .filter_map(|event| match event {
            EventBody::MessageUpsert { message }
                if message.role == nexo_proto::entities::MessageRole::Assistant =>
            {
                Some(&message.streaming)
            }
            _ => None,
        })
        .collect();
    assert_eq!(upserts, [&true], "the row a client is drawing is marked as still being written");

    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": [{"type": "text", "text": "Listing"}], "timestamp": 1_700_000_000_500i64, "stopReason": "toolUse"}}),
    );
    let state = projector.thread(T1).expect("thread");
    assert_eq!(
        state.messages.iter().map(|row| row.streaming).collect::<Vec<_>>(),
        [false],
        "Pi ended the message, so the row is finished"
    );
}

#[test]
fn a_row_closed_by_the_settle_loses_its_streaming_mark() {
    // The other way a row ends: Pi never sent `message_end`, the turn was settled
    // or aborted, and the text a user already read stays. It stops shimmering here.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": "Half an answer"}}),
    );
    let events = fold(&mut projector, &mut clock, json!({"type": "agent_settled"}));

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.messages.len(), 1, "the text a user read stays");
    assert!(!state.messages[0].streaming);

    let published = events.iter().find_map(|event| match event {
        EventBody::MessageUpsert { message }
            if message.role == nexo_proto::entities::MessageRole::Assistant =>
        {
            Some(message.streaming)
        }
        _ => None,
    });
    assert_eq!(
        published,
        Some(false),
        "the event that publishes the row also says it is no longer being written"
    );
}

#[test]
fn thinking_past_the_draft_limit_does_not_publish_an_identical_message() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    let initial = fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {
            "type": "thinking_delta", "delta": "思".repeat(4_001)
        }}),
    );
    assert_eq!(initial.len(), 1);
    let capped = fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {
            "type": "thinking_delta", "delta": "考"
        }}),
    );
    assert!(capped.is_empty());
    let new_text = fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {
            "type": "text_delta", "delta": "Answer"
        }}),
    );
    assert_eq!(new_text.len(), 1);
}

#[test]
fn a_final_message_without_thinking_keeps_the_streamed_thinking() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {
            "type": "thinking_delta", "delta": "First look."
        }}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {
            "type": "text_delta", "delta": "Answer"
        }}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "Answer"}
        ]}}),
    );

    let state = projector.thread(T1).expect("thread");
    let row = state.messages.last().expect("final message");
    assert_eq!(row.thinking, vec!["First look."]);
    assert_eq!(
        row.content.blocks().expect("blocks"),
        &vec![
            ContentBlock::Thinking { thinking: "First look.".to_owned() },
            ContentBlock::Text { text: "Answer".to_owned() },
        ]
    );
}

#[test]
fn a_final_message_with_no_content_still_keeps_its_streamed_thinking() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {
            "type": "thinking_delta", "delta": "Only a thought."
        }}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": ""}}),
    );

    let state = projector.thread(T1).expect("thread");
    let row = state.messages.last().expect("final message");
    assert_eq!(row.thinking, vec!["Only a thought."]);
    assert_eq!(
        row.content.blocks().expect("blocks"),
        &vec![ContentBlock::Thinking { thinking: "Only a thought.".to_owned() }]
    );
}

#[test]
fn thinking_and_a_tool_call_keep_their_own_blocks() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "thinking_delta", "delta": "one shell is enough"}}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": "Listing"}}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "c-1", "toolName": "bash", "args": {"command": "ls"}}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": " them"}}),
    );

    let state = projector.thread(T1).expect("thread");
    let draft = state.live.draft.as_ref().expect("a draft");
    let kinds: Vec<&str> = draft
        .content
        .blocks()
        .expect("blocks")
        .iter()
        .map(|block| match block {
            nexo_proto::entities::ContentBlock::Text { .. } => "text",
            nexo_proto::entities::ContentBlock::Image { .. } => "image",
            nexo_proto::entities::ContentBlock::File { .. } => "file",
            nexo_proto::entities::ContentBlock::Thinking { .. } => "thinking",
            nexo_proto::entities::ContentBlock::ToolCall { .. } => "toolCall",
            nexo_proto::entities::ContentBlock::ToolResult { .. } => "toolResult",
            nexo_proto::entities::ContentBlock::Compaction { .. } => "compaction",
        })
        .collect();
    assert_eq!(kinds, vec!["thinking", "text", "toolCall", "text"]);
    assert_eq!(state.calls.len(), 1);
    assert_eq!(state.calls[0].state, CallState::Running);
}

/* ------------------------------------------------------------- tool calls ---- */

#[test]
fn a_result_that_arrives_before_the_message_still_lands_on_the_call() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "c-1", "toolName": "bash", "args": {"command": "ls"}}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_end", "toolCallId": "c-1", "isError": false, "result": {"content": [{"type": "text", "text": "App.tsx\n"}]}}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "Here."},
            {"type": "toolCall", "id": "c-1", "name": "bash", "arguments": {"command": "ls"}},
        ]}}),
    );

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.calls.len(), 1);
    let call = &state.calls[0];
    assert_eq!(call.state, CallState::Done);
    assert_eq!(call.output.as_deref(), Some("App.tsx\n"));
    assert_eq!(call.message_id, state.messages[0].id);
}

#[test]
fn a_result_that_arrives_after_the_message_still_lands_on_the_call() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "c-1", "toolName": "bash"}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": [
            {"type": "toolCall", "id": "c-1", "name": "bash"},
        ]}}),
    );
    assert_eq!(projector.thread(T1).expect("thread").calls[0].state, CallState::Running);

    fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_end", "toolCallId": "c-1", "isError": true, "result": "ls: nope"}),
    );
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.calls[0].state, CallState::Failed);
    assert_eq!(state.calls[0].output.as_deref(), Some("ls: nope"));
    assert_eq!(state.calls[0].message_id, state.messages[0].id);
}

#[test]
fn a_tool_start_after_its_message_leaves_the_call_on_that_row() {
    // Pi 1.5.0's real order for a turn that only calls a tool: the assistant row
    // is published first, and `tool_execution_start` / `_end` follow it. The call
    // belongs to the row that asked for it, so the start must not re-home it onto
    // a draft opened afterwards — and must not open one, because a draft that
    // holds nothing else is dropped when the turn ends, and dropping a row takes
    // its calls with it. That is how a finished call vanished from the transcript.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": "Listing"}}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "stopReason": "toolUse", "content": [
            {"type": "text", "text": "Listing"},
            {"type": "toolCall", "id": "c-1", "name": "bash", "arguments": {"command": "ls"}},
        ]}}),
    );

    let events = fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "c-1", "toolName": "bash", "args": {"command": "ls"}}),
    );
    assert!(
        events.is_empty(),
        "a call already on a row opens no second draft for it"
    );

    fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_end", "toolCallId": "c-1", "isError": false, "result": {"content": [{"type": "text", "text": "App.tsx\n"}]}}),
    );
    let events = fold(&mut projector, &mut clock, json!({"type": "agent_settled"}));
    assert!(
        !events.iter().any(|event| matches!(event, EventBody::MessageRemove { .. })),
        "the turn published its row, so settling has no draft to drop"
    );

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.messages.len(), 1, "the turn is one assistant row");
    assert_eq!(state.calls.len(), 1);
    assert_eq!(state.calls[0].state, CallState::Done);
    assert_eq!(state.calls[0].output.as_deref(), Some("App.tsx\n"));
    assert_eq!(state.calls[0].message_id, state.messages[0].id);
}

#[test]
fn a_tool_result_message_updates_the_call_rather_than_the_transcript() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "c-1", "toolName": "bash"}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": [{"type": "text", "text": "done"}]}}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "toolResult", "toolCallId": "c-1", "toolName": "bash", "isError": false, "content": [{"type": "text", "text": "App.tsx\n"}]}}),
    );

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.messages.len(), 1, "a tool result is not a row");
    assert_eq!(state.calls[0].state, CallState::Done);
    assert_eq!(state.calls[0].output.as_deref(), Some("App.tsx\n"));
}

#[test]
fn a_running_program_updates_its_subcalls_without_settling() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "run-1", "toolName": "run_code", "args": {"code": "tools.bash({command: 'ls'})", "description": "List files"}}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "tool_execution_update",
            "toolCallId": "run-1",
            "details": { "subCalls": [{
                "id": "run-1:ptc:1", "parentId": "run-1", "name": "bash",
                "arguments": { "command": "ls" }, "state": "running",
                "output": null, "details": null, "startedAtMs": 5, "endedAtMs": null,
            }] },
        }),
    );
    {
        let state = projector.thread(T1).expect("thread");
        assert_eq!(state.calls[0].state, CallState::Running);
        assert_eq!(
            state.calls[0].details.as_ref().expect("subcalls")["subCalls"][0]["name"],
            json!("bash")
        );
        assert_eq!(state.live.live_calls[0].details.as_ref().expect("live subcalls")["subCalls"][0]["state"], json!("running"));
    }
    // The update must not invent a call for an id the fold never saw.
    let events = fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_update", "toolCallId": "absent", "details": {"subCalls": []}}),
    );
    assert!(events.is_empty());

    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "tool_execution_end", "toolCallId": "run-1", "isError": false,
            "result": { "content": [{ "type": "text", "text": "listed" }], "details": { "subCalls": [{
                "id": "run-1:ptc:1", "parentId": "run-1", "name": "bash",
                "arguments": { "command": "ls" }, "state": "done",
                "output": "a.txt", "details": null, "startedAtMs": 5, "endedAtMs": 8,
            }] } },
        }),
    );
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.calls[0].state, CallState::Done);
    assert_eq!(state.calls[0].details.as_ref().expect("subcalls")["subCalls"][0]["state"], json!("done"));
}

#[test]
fn a_retry_drops_the_failed_draft_and_keeps_its_notice() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": "failed attempt"}}),
    );
    let failed_id = projector
        .thread(T1)
        .and_then(|state| state.live.draft.as_ref())
        .expect("a live draft")
        .id
        .clone();
    let removed = fold(&mut projector, &mut clock, json!({"type": "live_reset"}));
    assert!(removed.iter().any(|event| matches!(
        event,
        EventBody::MessageRemove { message_id } if message_id == &failed_id
    )), "{removed:?}");
    assert!(projector.thread(T1).expect("thread").live.draft.is_none());

    fold(
        &mut projector,
        &mut clock,
        json!({"type": "notice", "text": "Retrying model request (attempt 1/2): rate limited"}),
    );
    let state = projector.thread(T1).expect("thread");
    assert!(state.messages.iter().any(|message| {
        message.role == nexo_proto::entities::MessageRole::System
            && message.content == MessageContent::Text("Retrying model request (attempt 1/2): rate limited".to_owned())
    }));
}

#[test]
fn an_aborted_turn_ends_interrupted_rather_than_failed() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": "partial"}}),
    );
    fold(&mut projector, &mut clock, json!({"type": "agent_aborted"}));
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.shell.status, ThreadStatus::Interrupted);
    assert_eq!(state.shell.run.as_ref().expect("run").status, RunStatus::Interrupted);
    assert!(state.live.draft.is_none());
    assert!(state.messages.iter().any(|message| message.role == nexo_proto::entities::MessageRole::Assistant));
}

#[test]
fn a_todo_write_replaces_the_threads_list_whole() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    let events = fold(
        &mut projector,
        &mut clock,
        json!({"type": "todos_update", "todos": [
            {"content": "Read the parser", "status": "completed"},
            {"content": "Patch the fold", "status": "in_progress"},
        ]}),
    );
    assert!(matches!(
        &events[0],
        EventBody::TodoReplace { todos }
            if todos.thread_id == T1
                && todos.items.len() == 2
                && todos.items[1].status == TodoStatus::InProgress
    ), "{events:?}");
    assert_eq!(projector.thread(T1).expect("thread").todos.items.len(), 2);
    assert!(projector.thread(T1).expect("thread").messages.is_empty());

    // The host repeats a list on both its todo event and its projection update;
    // the second copy is a no-op, not a second todo event.
    let repeated = fold(
        &mut projector,
        &mut clock,
        json!({"type": "todos_update", "todos": [
            {"content": "Read the parser", "status": "completed"},
            {"content": "Patch the fold", "status": "in_progress"},
        ]}),
    );
    assert!(repeated.is_empty(), "{repeated:?}");

    let cleared = fold(
        &mut projector,
        &mut clock,
        json!({"type": "todos_update", "todos": []}),
    );
    assert!(matches!(
        &cleared[0],
        EventBody::TodoReplace { todos } if todos.items.is_empty()
    ));
    assert!(projector.thread(T1).expect("thread").todos.items.is_empty());
}

#[test]
fn plan_tools_from_other_agents_replace_the_todo_list() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    // Claude Code's TodoWrite arrives as a tool_use block in the assistant message.
    let events = fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": [
            {"type": "toolCall", "id": "todo-1", "name": "TodoWrite", "arguments": {
                "todos": [
                    {"content": "Read the parser", "status": "completed"},
                    {"content": "Patch the fold", "status": "in_progress"},
                    {"content": "Run the tests", "status": "pending"},
                ],
            }},
        ]}}),
    );
    assert!(events.iter().any(|event| matches!(
        event,
        EventBody::TodoReplace { todos } if todos.items.len() == 3
    )), "{events:?}");
    assert_eq!(
        projector.thread(T1).expect("thread").todos.items[1].status,
        TodoStatus::InProgress
    );

    // omp's RPC announces the same TodoWrite as a tool start first; the same list
    // is not applied twice.
    let repeated = fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "todo-1", "toolName": "TodoWrite", "args": {
            "todos": [
                {"content": "Read the parser", "status": "completed"},
                {"content": "Patch the fold", "status": "in_progress"},
                {"content": "Run the tests", "status": "pending"},
            ],
        }}),
    );
    assert!(!repeated.iter().any(|event| matches!(event, EventBody::TodoReplace { .. })));

    // omp's update_plan uses step/status, with Codex's camelCase inProgress.
    let plan = fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "plan-1", "toolName": "update_plan", "args": {
            "plan": [
                {"step": "Draft the plan", "status": "completed"},
                {"step": "Implement the plan", "status": "inProgress"},
                {"step": "Verify the plan", "status": "pending"},
            ],
        }}),
    );
    assert!(plan.iter().any(|event| matches!(
        event,
        EventBody::TodoReplace { todos }
            if todos.items.len() == 3
                && todos.items[1].content == "Implement the plan"
                && todos.items[1].status == TodoStatus::InProgress
    )), "{plan:?}");

    let cleared = fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "todo-2", "toolName": "TodoWrite", "args": {"todos": []}}),
    );
    assert!(matches!(
        cleared.iter().find(|event| matches!(event, EventBody::TodoReplace { .. })),
        Some(EventBody::TodoReplace { todos }) if todos.items.is_empty()
    ));
    assert!(projector.thread(T1).expect("thread").todos.items.is_empty());
}

/* ------------------------------------------------------------- run state ---- */

#[test]
fn a_finished_run_leaves_nothing_live() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": "half a sentence"}}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "c-1", "toolName": "bash"}),
    );
    fold(&mut projector, &mut clock, json!({"type": "agent_settled"}));

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.live, nexo_core::projection::LiveTurn::default());
    assert_eq!(state.shell.status, ThreadStatus::Completed);
    assert_eq!(
        state.shell.run.as_ref().expect("a run").status,
        nexo_proto::entities::RunStatus::Completed
    );
    // What the user had already read stays in the transcript.
    assert_eq!(state.messages.len(), 1);
}

#[test]
fn a_process_that_went_away_interrupts_the_run_and_says_so() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    let events = fold(
        &mut projector,
        &mut clock,
        json!({"type": "process_exit", "epoch": "4211-1700000000000"}),
    );

    let ended_run = {
        let state = projector.thread(T1).expect("thread");
        assert!(state.live.draft.is_none());
        assert_eq!(state.shell.status, ThreadStatus::Interrupted);
        let run = state.shell.run.as_ref().expect("a run");
        assert_eq!(run.status, nexo_proto::entities::RunStatus::Interrupted);
        assert!(
            !run.outcome_unknown,
            "the process that could answer went away, so the interruption is known"
        );
        assert_eq!(state.runtime.state, RuntimeState::Gone);
        assert!(state.runtime.last_error.is_some());
        run.id.clone()
    };

    let interrupted = events
        .iter()
        .find_map(|event| match event {
            EventBody::Interrupted { reason, run_id, .. } => Some((reason.clone(), run_id.clone())),
            _ => None,
        })
        .expect("an interrupted event");
    assert_eq!(interrupted.1, Some(ended_run.clone()));

    // The thread is not closed to another submission: the run is history, not a
    // turn that can still settle.
    assert!(!projector.prepare_prompt(T1, "continue", &[], clock.at(100)).is_empty());
    let next = projector.thread(T1).expect("thread");
    assert_eq!(next.shell.status, ThreadStatus::Preparing);
    assert_ne!(
        next.shell.run.as_ref().expect("a run").id,
        ended_run,
        "the next prompt belongs to a new run"
    );
}

#[test]
fn a_process_that_went_away_takes_its_unanswered_echoes_with_it() {
    // Pi's queue is not part of the session file, and a prompt it accepted but has
    // not written is not coming back. A remembered prompt makes the runtime read as
    // "a turn about to start", which is one the daemon will not reclaim — so an echo
    // that will never arrive would strand the thread's process for good.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    projector.record_prompt(T1, "a turn that never started", &[], Some(PromptIntent::TurnStart), clock.at(100));
    projector.expect_prompt(T1, "queued with the process", PromptIntent::QueuedTurn);
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "process_exit", "epoch": "4211-1700000000000"}),
    );

    let state = projector.thread(T1).expect("thread");
    assert!(state.pending_prompts.is_empty(), "an echo that can never arrive was kept");
    // The row the user typed is not lost with the process.
    assert_eq!(state.messages.len(), 1);
}

#[test]
fn a_thread_loaded_from_the_store_is_walked_by_the_sweeps() {
    // Both sweeps walk `ids()`. A thread loaded from the store without one would be
    // invisible to them, and a restarted daemon would quietly stop recovering runs
    // and settling idle threads for everything it did not create itself.
    let mut saved = Projector::new();
    let mut clock = open_two(&mut saved);
    fold(&mut saved, &mut clock, json!({"type": "agent_start"}));
    let rows = saved
        .ids()
        .iter()
        .map(|id| saved.thread(id).expect("thread").shell.clone())
        .collect::<Vec<_>>();
    let counters = saved
        .ids()
        .iter()
        .map(|id| (id.clone(), saved.counters(id).expect("counters")))
        .collect::<Vec<_>>();

    let mut loaded = Projector::new();
    for (id, counters) in &counters {
        let row = rows.iter().find(|row| row.id == *id).expect("a row");
        loaded.hydrate(row.clone(), *counters, None);
    }
    assert_eq!(
        loaded.ids(),
        [T1.to_owned(), T2.to_owned()],
        "the loaded threads are in the order the daemon learned about them"
    );

    // And the sweep reaches them: T1's run was still open when the process died.
    let recovered = loaded.recover(clock.at(100));
    assert_eq!(
        recovered.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(),
        [T1],
        "recovering has to see a thread that came from the store"
    );
}

#[test]
fn a_hydrated_row_keeps_its_preview_and_true_count_until_new_messages_arrive() {
    // A restarted daemon loads only the row; its in-memory transcript is empty
    // and its id counter is ahead of the rows actually stored. A touch that adds
    // no message (a rename, a settle, a pin) must not wipe the preview the
    // sidebar shows or replace the true count with the id counter.
    let mut saved = Projector::new();
    let mut clock = open_two(&mut saved);
    fold(
        &mut saved,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "user", "content": "First prompt"}}),
    );
    fold(
        &mut saved,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": "First reply"}}),
    );
    let row = saved.thread(T1).expect("thread").shell.clone();
    assert_eq!(row.message_count, 2);
    assert_eq!(row.latest_message.as_ref().expect("preview").text, "First reply");

    let mut loaded = Projector::new();
    let id_counters = nexo_proto::entities::IdCounters {
        next_message: 11,
        next_run: 1,
    };
    loaded.hydrate(row.clone(), id_counters, None);

    loaded.rename(T1, "Renamed after restart", clock.at(100));
    let state = loaded.thread(T1).expect("thread");
    assert_eq!(state.shell.title, "Renamed after restart");
    assert_eq!(state.shell.message_count, 2, "the row count is not the id counter");
    assert_eq!(
        state.shell.latest_message.as_ref().expect("preview").text,
        "First reply",
        "a rename does not erase the stored preview",
    );

    // A new message continues the stored total and becomes the new preview. A
    // system marker alone leaves the preview where it was.
    fold(
        &mut loaded,
        &mut clock,
        json!({"type": "message_end", "message": {"role": "assistant", "content": "New reply"}}),
    );
    fold(
        &mut loaded,
        &mut clock,
        json!({"type": "compaction", "result": {"summary": "Compacted", "tokensBefore": 1000}}),
    );
    let state = loaded.thread(T1).expect("thread");
    assert_eq!(state.shell.message_count, 4);
    assert_eq!(state.shell.latest_message.as_ref().expect("preview").text, "New reply");
}

#[test]
fn recovering_marks_open_runs_and_leaves_finished_ones_alone() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"threadId": T1, "type": "agent_start"}));
    fold(&mut projector, &mut clock, json!({"threadId": T2, "type": "agent_start"}));
    fold(&mut projector, &mut clock, json!({"threadId": T2, "type": "agent_settled"}));

    let recovered = projector.recover(clock.at(100));
    let recovered_ids: Vec<&str> = recovered.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(recovered_ids, vec![T1]);

    let one = projector.thread(T1).expect("thread");
    assert_eq!(one.shell.status, ThreadStatus::Interrupted);
    assert_eq!(one.runtime.state, RuntimeState::Gone);
    let two = projector.thread(T2).expect("thread");
    assert_eq!(two.shell.status, ThreadStatus::Completed);
    assert_eq!(two.runtime.state, RuntimeState::Running);
}

#[test]
fn an_abort_cancels_the_run() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(&mut projector, &mut clock, json!({"type": "response", "command": "abort", "aborted": true}));

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.shell.status, ThreadStatus::Cancelled);
    assert_eq!(
        state.shell.run.as_ref().expect("a run").status,
        nexo_proto::entities::RunStatus::Cancelled
    );
}

#[test]
fn a_dialog_blocks_the_run_until_it_is_answered() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "extension_ui_request", "method": "confirm", "id": "d-1"}),
    );

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.shell.status, ThreadStatus::Waiting);
    assert_eq!(state.runtime.state, RuntimeState::Waiting);
    assert_eq!(state.runtime.dialog.as_ref().expect("a dialog").id, "d-1");

    // A notification on the extension channel is not a dialog and does not block.
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "extension_ui_request", "method": "notify", "id": "d-2"}),
    );
    assert_eq!(projector.thread(T1).expect("thread").shell.status, ThreadStatus::Waiting);

    fold(&mut projector, &mut clock, json!({"type": "extension_ui_response"}));
    let state = projector.thread(T1).expect("thread");
    assert!(state.runtime.dialog.is_none());
    assert_eq!(state.shell.status, ThreadStatus::Running);
}

/// The question travels whole. A client that reconnects mid-question has to be
/// able to draw it — the options of a `select`, the prefill of an `editor` —
/// without asking Pi again, and Pi cannot be asked again: it is blocked.
#[test]
fn a_dialog_keeps_the_words_pi_asked_it_in() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    let events = fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "extension_ui_request",
            "id": "d-9",
            "method": "select",
            "title": "Allow dangerous command?",
            "options": ["Allow", "Block"],
            "timeout": 10_000
        }),
    );

    // The dialog is published as part of the runtime row, so a subscriber learns
    // of the question from the entity it already reads.
    assert!(
        events
            .iter()
            .any(|body| matches!(body, EventBody::RuntimeUpsert { runtime }
                if runtime.dialog.as_ref().is_some_and(|dialog| dialog.id == "d-9"))),
        "the question was not published: {events:?}"
    );

    let dialog = projector.thread(T1).expect("thread").runtime.dialog.clone().expect("a dialog");
    assert_eq!(dialog.kind, DialogKind::Select);
    assert_eq!(dialog.title.as_deref(), Some("Allow dangerous command?"));
    assert_eq!(dialog.options, vec!["Allow".to_owned(), "Block".to_owned()]);
    assert_eq!(dialog.timeout_ms, Some(10_000));
    assert!(dialog.message.is_none() && dialog.prefill.is_none());
    // Pi's own deadline, judged from when the daemon heard about it: never
    // earlier than Pi's, so an answer is never refused too soon.
    assert!(!dialog.is_expired(dialog.asked_at_ms + 9_000));
    assert!(dialog.is_expired(dialog.asked_at_ms + 10_000));
}

#[test]
fn a_multi_question_ask_is_kept_as_questions_answered_by_id() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "extension_ui_request",
            "id": "d-ask",
            "method": "ask",
            "title": "Clarify",
            "questions": [
                {"id": "choice", "kind": "select", "prompt": "Which one?", "options": ["one", "two"]},
                {"id": "note", "kind": "text", "prompt": "Why?", "placeholder": "a reason"}
            ]
        }),
    );

    let dialog = projector.thread(T1).expect("thread").runtime.dialog.clone().expect("a dialog");
    assert_eq!(dialog.kind, DialogKind::Ask);
    assert_eq!(dialog.questions.len(), 2);
    assert_eq!(dialog.questions[0].id, "choice");
    assert_eq!(dialog.questions[0].kind, AskQuestionKind::Select);
    assert_eq!(
        dialog.questions[0].options,
        vec![
            AskOption {
                label: "one".to_owned(),
                description: None,
            },
            AskOption {
                label: "two".to_owned(),
                description: None,
            },
        ]
    );
    assert_eq!(dialog.questions[1].id, "note");
    assert_eq!(dialog.questions[1].kind, AskQuestionKind::Text);
    assert_eq!(dialog.questions[1].placeholder.as_deref(), Some("a reason"));
}

#[test]
fn an_ask_keeps_described_choices_headers_and_multi_select() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "extension_ui_request",
            "id": "d-rich",
            "method": "ask",
            "title": "Claude Code is asking",
            "questions": [{
                "id": "q1",
                "kind": "select",
                "prompt": "Which features?",
                "header": "Features",
                "description": "Pick everything you want.",
                "options": [
                    {"label": "Alpha", "description": "The first one."},
                    {"label": "Beta", "description": "The second one."}
                ],
                "multiSelect": true,
                "freeform": true
            }]
        }),
    );

    let dialog = projector.thread(T1).expect("thread").runtime.dialog.clone().expect("a dialog");
    let question = &dialog.questions[0];
    assert_eq!(question.header.as_deref(), Some("Features"));
    assert_eq!(question.description.as_deref(), Some("Pick everything you want."));
    assert!(question.multi_select);
    assert!(question.freeform);
    assert_eq!(question.options[0].label, "Alpha");
    assert_eq!(question.options[0].description.as_deref(), Some("The first one."));
}

#[test]
fn a_tool_result_keeps_the_structured_details_beside_its_text() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "c-1", "toolName": "fetch", "args": {"url": "https://x"}}),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "tool_execution_end",
            "toolCallId": "c-1",
            "isError": false,
            "result": {
                "content": [{"type": "text", "text": "body"}],
                "details": {"url": "https://x", "status": 200, "contentType": "text/plain"}
            }
        }),
    );
    let state = projector.thread(T1).expect("thread");
    let call = &state.calls[0];
    assert_eq!(call.output.as_deref(), Some("body"));
    assert_eq!(call.details.as_ref().and_then(|d| d.get("status")), Some(&json!(200)));
    assert_eq!(call.details.as_ref().and_then(|d| d.get("url")), Some(&json!("https://x")));
}

/// Answering is a two-sided transaction: the daemon only says a question is
/// answered once the process that asked it has the answer. So the projection
/// refuses an answer for a question it is not holding, and the caller writes
/// nothing to Pi in that case.
#[test]
fn an_answer_only_clears_the_question_the_runtime_is_holding() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "extension_ui_request", "method": "input", "id": "d-1", "title": "Enter a value"}),
    );

    // A stale id — the client's copy of an older question — is refused, not
    // forwarded: Pi matches by id and would ignore it.
    assert!(projector.answer_dialog(T1, "d-0", 1).is_none());
    assert!(projector.thread(T1).expect("thread").runtime.dialog.is_some());

    let events = projector.answer_dialog(T1, "d-1", 1).expect("the question it is holding");
    assert!(events.iter().any(|body| matches!(
        body,
        EventBody::RuntimeUpsert { runtime } if runtime.dialog.is_none()
    )));
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.shell.status, ThreadStatus::Running);
    assert_eq!(
        state.shell.run.as_ref().expect("a run").status,
        nexo_proto::entities::RunStatus::Running,
        "the turn it was holding resumes"
    );

    // A second answer for the same id has nothing to answer.
    assert!(projector.answer_dialog(T1, "d-1", 2).is_none());
    // And a thread nobody knows has nothing to answer either.
    assert!(projector.answer_dialog("t-404", "d-1", 2).is_none());
}

/* ------------------------------------------------------------- mirrors ---- */

#[test]
fn get_state_mirrors_the_session_and_the_model() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    let events = fold(
        &mut projector,
        &mut clock,
        json!({"type": "response", "command": "get_state", "success": true, "data": {
            "sessionFile": "/sessions/one.jsonl",
            "sessionId": "session-1",
            "sessionName": "Renamed by Pi",
            "model": {"id": "gpt", "provider": "codex", "name": "GPT"},
            "thinkingLevel": "high",
        }}),
    );

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.shell.session_file.as_deref(), Some("/sessions/one.jsonl"));
    assert_eq!(state.shell.model.as_ref().expect("model").id, "gpt");
    assert_eq!(state.shell.thinking_level.as_deref(), Some("high"));
    assert!(matches!(events[0], EventBody::ThreadUpsert { .. }));

    // A thread the user named keeps its name.
    projector.rename(T2, "My own title", clock.at(100));
    fold(
        &mut projector,
        &mut clock,
        json!({"threadId": T2, "type": "response", "command": "get_state", "success": true, "data": {"sessionName": "Renamed by Pi"}}),
    );
    assert_eq!(projector.thread(T2).expect("thread").shell.title, "My own title");

    // A thread nobody named takes Pi's session name.
    projector.open("t-new", "nexo-nsh", "New thread", AgentKind::Pi, clock.0);
    fold(
        &mut projector,
        &mut clock,
        json!({"threadId": "t-new", "type": "response", "command": "get_state", "success": true, "data": {"sessionName": "Renamed by Pi"}}),
    );
    assert_eq!(projector.thread("t-new").expect("thread").shell.title, "Renamed by Pi");
}

#[test]
fn a_rename_rejects_a_blank_and_leaves_an_unchanged_title_alone() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    let updated = projector.thread(T1).expect("thread").shell.updated_at_ms;

    assert!(projector.rename(T1, "   ", clock.at(100)).is_empty());
    assert!(projector.rename(T1, "List the files", clock.at(100)).is_empty());

    let events = projector.rename(T1, "  New title  ", clock.at(100));
    assert_eq!(events.len(), 1);
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.shell.title, "New title");
    assert!(state.shell.updated_at_ms > updated);
}

#[test]
fn a_queue_update_replaces_the_whole_queue() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "queue_update", "steering": ["a"], "followUp": ["b", "c"]}),
    );
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.queue.steering.len(), 1);
    assert_eq!(state.queue.follow_up.len(), 2);

    fold(&mut projector, &mut clock, json!({"type": "queue_update", "steering": [], "followUp": []}));
    let state = projector.thread(T1).expect("thread");
    assert!(state.queue.steering.is_empty());
    assert!(state.queue.follow_up.is_empty());
    // An empty queue is still an answer, not an absence.
    assert_eq!(state.queue.thread_id, T1);
}

#[test]
fn a_queued_prompt_keeps_its_file_cards() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    let file = StoredFile {
        name: "notes.txt".to_owned(),
        mime_type: "text/plain".to_owned(),
        size: 5,
        path: "/tmp/nexo/notes.txt".to_owned(),
    };
    let agent_text = "Read it\n\nAttached files:\n- /tmp/nexo/notes.txt";
    projector.expect_prompt_attached(
        T1,
        agent_text,
        "Read it",
        &[],
        std::slice::from_ref(&file),
        PromptIntent::QueuedTurn,
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"threadId": T1, "type": "queue_update", "steering": [agent_text], "followUp": []}),
    );

    let row = &projector.thread(T1).expect("thread").queue.steering[0];
    assert_eq!(row.text, "Read it");
    assert_eq!(row.prompt_text, agent_text);
    assert_eq!(row.files, vec![file]);
}

#[test]
fn history_read_back_carries_each_call_its_outcome() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "response", "command": "get_messages", "success": true, "data": {"messages": [
            {"role": "user", "content": "List the files", "timestamp": 1_700_000_000_000i64},
            {"role": "assistant", "content": [
                {"type": "thinking", "thinking": "one shell"},
                {"type": "text", "text": "Listing"},
                {"type": "toolCall", "id": "c-1", "name": "bash", "arguments": {"command": "ls"}},
            ], "timestamp": 1_700_000_000_100i64, "stopReason": "toolUse"},
            {"role": "toolResult", "toolCallId": "c-1", "toolName": "bash", "isError": false, "content": [{"type": "text", "text": "App.tsx\n"}], "timestamp": 1_700_000_000_200i64},
            {"role": "assistant", "content": [{"type": "toolCall", "id": "c-2", "name": "read"}], "timestamp": 1_700_000_000_300i64},
            {"role": "assistant", "content": [], "timestamp": 1_700_000_000_400i64},
        ]}}),
    );

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.messages.len(), 3, "an empty row with nothing in it is not a row");
    assert_eq!(state.messages[0].thread_id, T1);
    assert_eq!(state.messages[1].thinking, vec!["one shell"]);
    assert_eq!(state.messages[1].stop_reason.as_deref(), Some("toolUse"));
    assert_eq!(state.calls.len(), 2);
    assert_eq!(state.calls[0].state, CallState::Done);
    assert_eq!(state.calls[0].output.as_deref(), Some("App.tsx\n"));
    assert_eq!(state.calls[1].state, CallState::Running, "no result came back for it");
    assert_eq!(state.shell.message_count, 3);
    assert_eq!(state.shell.latest_message.as_ref().expect("preview").id, state.messages[2].id);
}

#[test]
fn a_prompt_response_queues_the_thread_until_a_run_starts() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "response", "command": "prompt", "success": true, "data": {"disposition": "queued"}}),
    );
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.shell.status, ThreadStatus::Queued);
    assert!(
        state.shell.run.as_ref().expect("a run").requested_at_ms.is_some(),
        "the row knows when the run was asked for"
    );
}

#[test]
fn a_bridge_error_is_reported_and_the_live_turn_is_dropped() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": "partial"}}),
    );
    let events = fold(
        &mut projector,
        &mut clock,
        json!({"type": "bridge_error", "error": "Pi returned an invalid RPC record."}),
    );

    // The half-written row was already shown to a client, so it is withdrawn
    // rather than left on screen with nothing behind it.
    assert!(matches!(
        events.as_slice(),
        [
            EventBody::MessageRemove { .. },
            EventBody::BridgeError { message }
        ] if message == "Pi returned an invalid RPC record."
    ));
    let state = projector.thread(T1).expect("thread");
    assert!(state.live.draft.is_none());
    assert!(
        state.messages.is_empty(),
        "a reply that never finished is not a transcript row"
    );
}

#[test]
fn an_unreadable_record_is_ignored_rather_than_fatal() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    for record in [
        json!({"type": "some_future_notification"}),
        json!({"type": "message_end"}),
        json!({"type": "message_update", "assistantMessageEvent": {"type": "other"}}),
        json!({"type": "response"}),
        json!(null),
    ] {
        assert!(fold(&mut projector, &mut clock, record).is_empty());
    }
    assert_eq!(projector.thread(T1).expect("thread").messages.len(), 0);
}

#[test]
fn the_transcript_keeps_only_the_recent_window() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    for index in 0..(MESSAGES_PER_THREAD + 50) {
        projector.record_prompt(T1, &format!("prompt {index}"), &[], None, clock.at(1));
    }
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.messages.len(), MESSAGES_PER_THREAD);
    assert_eq!(
        state.shell.message_count,
        (MESSAGES_PER_THREAD + 50) as u64,
        "the row counts every row, not just the ones still in the window"
    );
    let first = state.messages.first().expect("a row");
    assert!(
        matches!(&first.content, MessageContent::Text(text) if text == "prompt 50"),
        "the oldest rows are the ones dropped"
    );
}

#[test]
fn every_entity_an_event_names_is_the_one_it_changed() {
    // The coalescer trusts `entity_key`; a body that reports the wrong key would
    // overwrite a different row.
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    let mut events = projector.record_prompt(T1, "List the files", &[], None, clock.at(100));
    events.extend(fold(&mut projector, &mut clock, json!({"type": "agent_start"})));
    events.extend(fold(
        &mut projector,
        &mut clock,
        json!({"type": "tool_execution_start", "toolCallId": "c-1", "toolName": "bash"}),
    ));

    let state = projector.thread(T1).expect("thread");
    for event in &events {
        match event {
            EventBody::ThreadUpsert { thread } => assert_eq!(thread.id, state.shell.id),
            EventBody::MessageUpsert { message } => {
                assert_eq!(message.thread_id, state.shell.id);
                assert!(
                    state.messages.iter().any(|row| row.id == message.id)
                        || state.live.draft.as_ref().is_some_and(|draft| draft.id == message.id)
                );
            }
            EventBody::CallUpsert { call } => {
                assert_eq!(call.thread_id, state.shell.id);
                assert!(state.calls.iter().any(|row| row.id == call.id));
            }
            EventBody::RuntimeUpsert { runtime } => assert_eq!(runtime.thread_id, state.shell.id),
            EventBody::RunUpsert { run } => assert_eq!(run.thread_id, state.shell.id),
            _ => {}
        }
    }
    assert!(events.iter().any(|event| event.is_entity_update()));
}

/* ---------------------------------------------------- thinking boundaries ---- */

#[test]
fn a_thinking_start_opens_a_new_thinking_block() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_delta", "delta": "First look "
    }}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_start", "contentIndex": 1
    }}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_delta", "delta": "Second look"
    }}));

    let state = projector.thread(T1).expect("thread");
    let draft = state.live.draft.as_ref().expect("draft");
    let blocks = draft.content.blocks().expect("blocks");
    assert_eq!(
        blocks,
        &vec![
            ContentBlock::Thinking { thinking: "First look ".to_owned() },
            ContentBlock::Thinking { thinking: "Second look".to_owned() },
        ],
        "a block boundary seals the previous block"
    );
}

#[test]
fn a_thinking_start_publishes_no_event() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    let events = fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_start", "contentIndex": 0
    }}));
    assert!(events.is_empty());
}

#[test]
fn a_thinking_end_replaces_the_accumulated_content() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_delta", "delta": "Second look at "
    }}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_delta", "delta": "the same move."
    }}));
    let events = fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_end", "contentIndex": 0, "content": "Full authoritative chain."
    }}));
    assert_eq!(events.len(), 1);
    let state = projector.thread(T1).expect("thread");
    let draft = state.live.draft.as_ref().expect("draft");
    let blocks = draft.content.blocks().expect("blocks");
    assert_eq!(
        blocks,
        &vec![ContentBlock::Thinking { thinking: "Full authoritative chain.".to_owned() }]
    );
}

#[test]
fn a_thinking_end_without_a_block_still_publishes_the_content() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    let events = fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_end", "contentIndex": 0, "content": "Only a thought."
    }}));
    assert_eq!(events.len(), 1);
    let state = projector.thread(T1).expect("thread");
    let draft = state.live.draft.as_ref().expect("draft");
    let blocks = draft.content.blocks().expect("blocks");
    assert_eq!(
        blocks,
        &vec![ContentBlock::Thinking { thinking: "Only a thought.".to_owned() }]
    );
}

#[test]
fn a_thinking_end_equal_to_the_draft_publishes_nothing() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_delta", "delta": "same text"
    }}));
    let events = fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_end", "contentIndex": 0, "content": "same text"
    }}));
    assert!(events.is_empty());
}

/* -------------------------------------------- thinking index & level ---- */

#[test]
fn a_delta_for_a_different_block_opens_a_new_block() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_start", "contentIndex": 1
    }}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_delta", "contentIndex": 1, "delta": "a"
    }}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_delta", "contentIndex": 2, "delta": "b"
    }}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_delta", "contentIndex": 2, "delta": "c"
    }}));

    let state = projector.thread(T1).expect("thread");
    let blocks = state.live.draft.as_ref().expect("draft").content.blocks().expect("blocks").to_vec();
    assert_eq!(
        blocks,
        vec![
            ContentBlock::Thinking { thinking: "a".to_owned() },
            ContentBlock::Thinking { thinking: "bc".to_owned() },
        ],
        "a delta for a different block seals the current one and merges within its own"
    );
}

#[test]
fn a_thinking_end_clears_the_open_block_index() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_start", "contentIndex": 0
    }}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_delta", "contentIndex": 0, "delta": "a"
    }}));
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_end", "contentIndex": 0, "content": "ab"
    }}));

    assert!(projector.thread(T1).expect("thread").live.thinking_block_index.is_none());

    // A new delta after the end is not tracked to a block, so it does not seal
    // the authoritative content into a new block: it merges with what the end set.
    fold(&mut projector, &mut clock, json!({"type": "message_update", "assistantMessageEvent": {
        "type": "thinking_delta", "contentIndex": 0, "delta": "c"
    }}));
    let blocks = projector.thread(T1).expect("thread").live.draft.as_ref().expect("draft").content.blocks().expect("blocks").to_vec();
    assert_eq!(
        blocks,
        vec![ContentBlock::Thinking { thinking: "abc".to_owned() }]
    );
}

#[test]
fn a_thinking_level_changed_updates_the_shell_and_the_row_follows() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    let events = fold(&mut projector, &mut clock, json!({"type": "thinking_level_changed", "level": "high"}));
    assert_eq!(events.len(), 1);
    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.shell.thinking_level.as_deref(), Some("high"));

    // The same level reported twice changes nothing.
    let events = fold(&mut projector, &mut clock, json!({"type": "thinking_level_changed", "level": "high"}));
    assert!(events.is_empty());

    // An empty level says nothing.
    let events = fold(&mut projector, &mut clock, json!({"type": "thinking_level_changed", "level": ""}));
    assert!(events.is_empty());

    // Another level moves the shell.
    let events = fold(&mut projector, &mut clock, json!({"type": "thinking_level_changed", "level": "low"}));
    assert_eq!(events.len(), 1);
    assert_eq!(projector.thread(T1).expect("thread").shell.thinking_level.as_deref(), Some("low"));
}

/* ---------------------------------------------------------------- fixtures ---- */

fn text_of(live: &nexo_core::projection::LiveTurn) -> String {
    live.draft
        .as_ref()
        .and_then(|draft| draft.content.blocks())
        .map(|blocks| {
            blocks
                .iter()
                .filter_map(|block| match block {
                    nexo_proto::entities::ContentBlock::Text { text } => Some(text.as_str()),
                    _ => None,
                })
                .collect::<Vec<&str>>()
                .join("")
        })
        .unwrap_or_default()
}

/// A short but complete turn: a prompt, a run, a streamed reply with a tool call,
/// its result, and the settle.
fn transcript_records() -> Vec<Value> {
    vec![
        json!({"type": "response", "command": "get_state", "success": true, "data": {
            "sessionFile": "/sessions/one.jsonl", "sessionId": "session-1",
            "model": {"id": "gpt", "provider": "codex", "name": "GPT"}, "thinkingLevel": "high",
        }}),
        json!({"type": "response", "command": "prompt", "success": true, "data": {"disposition": "queued"}}),
        json!({"type": "agent_start"}),
        json!({"type": "message_update", "assistantMessageEvent": {"type": "thinking_delta", "delta": "one shell is enough"}}),
        json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": "Listing them now."}}),
        json!({"type": "tool_execution_start", "toolCallId": "c-1", "toolName": "bash", "args": {"command": "ls"}}),
        json!({"type": "tool_execution_end", "toolCallId": "c-1", "isError": false, "result": {"content": [{"type": "text", "text": "App.tsx\n"}]}}),
        json!({"type": "message_end", "message": {"role": "assistant", "content": [
            {"type": "thinking", "thinking": "one shell is enough"},
            {"type": "text", "text": "Listing them now."},
            {"type": "toolCall", "id": "c-1", "name": "bash", "arguments": {"command": "ls"}},
        ], "timestamp": 1_700_000_001_000i64, "stopReason": "endTurn"}}),
        json!({"type": "queue_update", "steering": ["Also count them"], "followUp": []}),
        json!({"type": "agent_settled"}),
        json!({"threadId": T2, "type": "agent_start"}),
        json!({"threadId": T2, "type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": "Working on it"}}),
        json!({"threadId": T2, "type": "process_exit", "epoch": "3120-1699999900000"}),
    ]
}

#[test]
fn the_raw_readers_survive_pi_looser_than_its_docs() {
    // Kept here so the fold's tests and the readers' agree on what a body is.
    assert_eq!(
        raw::content_text(Some(&json!("one plain string"))),
        "one plain string"
    );
    assert_eq!(raw::result_text(Some(&json!("plain"))), "plain");
}

/* ------------------------------------------------------------- compaction ---- */

fn compaction_of(message: &nexo_proto::entities::Message) -> &ContentBlock {
    message
        .content
        .blocks()
        .expect("system rows are blocks")
        .iter()
        .find(|block| matches!(block, ContentBlock::Compaction { .. }))
        .expect("a compaction block")
}

#[test]
fn a_compaction_end_leaves_a_system_marker_between_the_replies() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    fold(&mut projector, &mut clock, json!({"type": "agent_start"}));
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {
            "role": "assistant", "content": [{"type": "text", "text": "Before."}],
            "timestamp": 1_700_000_001_000i64,
        }}),
    );
    let events = fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "compaction_end",
            "reason": "threshold",
            "aborted": false,
            "willRetry": false,
            "result": {"summary": "The thread listed the checkout.", "tokensBefore": 48_210},
        }),
    );
    fold(
        &mut projector,
        &mut clock,
        json!({"type": "message_end", "message": {
            "role": "assistant", "content": [{"type": "text", "text": "After."}],
            "timestamp": 1_700_000_002_000i64,
        }}),
    );

    let upsert = events
        .iter()
        .find_map(|event| match event {
            EventBody::MessageUpsert { message } => Some(message),
            _ => None,
        })
        .expect("the marker is its own row");
    assert_eq!(upsert.role, nexo_proto::entities::MessageRole::System);
    match compaction_of(upsert) {
        ContentBlock::Compaction {
            summary,
            items,
            tokens_before,
        } => {
            assert_eq!(summary, "The thread listed the checkout.");
            assert_eq!(*items, None);
            assert_eq!(*tokens_before, Some(48_210));
        }
        other => panic!("expected a compaction block, got {other:?}"),
    }

    let state = projector.thread(T1).expect("thread");
    let roles: Vec<_> = state
        .messages
        .iter()
        .map(|message| message.role)
        .collect();
    assert_eq!(
        roles,
        vec![
            nexo_proto::entities::MessageRole::Assistant,
            nexo_proto::entities::MessageRole::System,
            nexo_proto::entities::MessageRole::Assistant,
        ]
    );
    // The sidebar preview is still what the agent said, not the daemon's marker.
    let latest = state.shell.latest_message.as_ref().expect("latest message");
    assert_eq!(latest.text, "After.");
}

#[test]
fn an_aborted_or_skipped_compaction_leaves_no_row() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    let aborted = fold(
        &mut projector,
        &mut clock,
        json!({"type": "auto_compaction_end", "aborted": true, "result": null}),
    );
    let skipped = fold(
        &mut projector,
        &mut clock,
        json!({"type": "manual_compaction_end", "skipped": true, "errorMessage": "nothing to compact"}),
    );

    assert!(aborted.is_empty());
    assert!(skipped.is_empty());
    assert!(projector.thread(T1).expect("thread").messages.is_empty());
}

#[test]
fn a_history_read_rebuilds_the_compaction_summary_pi_kept() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "response",
            "command": "get_messages",
            "success": true,
            "data": {"messages": [
                {"role": "compactionSummary", "summary": "Earlier: listed the files.",
                 "tokensBefore": 7_500, "timestamp": 1_700_000_000_500i64},
                {"role": "user", "content": "Then add the transport.",
                 "timestamp": 1_700_000_001_000i64},
                {"role": "assistant", "content": [{"type": "text", "text": "On it."}],
                 "timestamp": 1_700_000_002_000i64},
            ]},
        }),
    );

    let state = projector.thread(T1).expect("thread");
    let roles: Vec<_> = state
        .messages
        .iter()
        .map(|message| message.role)
        .collect();
    assert_eq!(
        roles,
        vec![
            nexo_proto::entities::MessageRole::System,
            nexo_proto::entities::MessageRole::User,
            nexo_proto::entities::MessageRole::Assistant,
        ]
    );
    match compaction_of(&state.messages[0]) {
        ContentBlock::Compaction {
            summary,
            items,
            tokens_before,
        } => {
            assert_eq!(summary, "Earlier: listed the files.");
            assert_eq!(*items, None);
            assert_eq!(*tokens_before, Some(7_500));
        }
        other => panic!("expected a compaction block, got {other:?}"),
    }
}

#[test]
fn stale_ui_response_for_another_dialog_id_does_not_clear_active_dialog() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);

    fold(&mut projector, &mut clock, json!({ "type": "agent_start" }));
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "extension_ui_request",
            "id": "dialog-active",
            "method": "confirm",
            "title": "Approve tool",
            "message": "Run command?"
        }),
    );
    assert_eq!(
        projector
            .thread(T1)
            .expect("thread")
            .runtime
            .dialog
            .as_ref()
            .map(|d| d.id.as_str()),
        Some("dialog-active")
    );

    // A late cancellation/timeout for an older dialog id must not clear the
    // currently active permission dialog.
    let ignored = fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "extension_ui_response",
            "id": "dialog-older",
            "cancelled": true
        }),
    );
    assert!(ignored.is_empty(), "mismatched dialog id must be ignored");
    assert_eq!(
        projector
            .thread(T1)
            .expect("thread")
            .runtime
            .dialog
            .as_ref()
            .map(|d| d.id.as_str()),
        Some("dialog-active")
    );

    // A response matching the active id still clears it.
    let cleared = fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "extension_ui_response",
            "id": "dialog-active",
            "cancelled": true
        }),
    );
    assert!(!cleared.is_empty());
    assert!(projector.thread(T1).expect("thread").runtime.dialog.is_none());
}

#[test]
fn tool_execution_update_refines_call_name_arguments_and_draft_block() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({ "type": "agent_start" }));
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "tool_execution_start",
            "toolCallId": "c-upd",
            "toolName": "tool",
            "args": {}
        }),
    );

    let events = fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "tool_execution_update",
            "toolCallId": "c-upd",
            "toolName": "edit",
            "args": { "path": "/repo/a.rs", "oldText": "a", "newText": "b" }
        }),
    );
    assert!(events.iter().any(|ev| matches!(ev, EventBody::CallUpsert { .. })));
    assert!(events.iter().any(|ev| matches!(ev, EventBody::MessageUpsert { .. })));

    let state = projector.thread(T1).expect("thread");
    let call = state.calls.iter().find(|c| c.id == "c-upd").expect("call");
    assert_eq!(call.name, "edit");
    assert_eq!(
        call.arguments,
        Some(json!({ "path": "/repo/a.rs", "oldText": "a", "newText": "b" }))
    );

    let draft_blocks = state
        .live
        .draft
        .as_ref()
        .expect("draft")
        .content
        .blocks()
        .expect("blocks");
    assert!(draft_blocks.iter().any(|block| matches!(
        block,
        ContentBlock::ToolCall { id, name, arguments }
            if id == "c-upd"
                && name == "edit"
                && arguments == &json!({ "path": "/repo/a.rs", "oldText": "a", "newText": "b" })
    )));

    // Identical update produces no redundant events.
    let noop = fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "tool_execution_update",
            "toolCallId": "c-upd",
            "toolName": "edit",
            "args": { "path": "/repo/a.rs", "oldText": "a", "newText": "b" }
        }),
    );
    assert!(noop.is_empty());
}

#[test]
fn image_only_assistant_message_end_is_preserved() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({ "type": "agent_start" }));
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "message_end",
            "message": {
                "role": "assistant",
                "content": [
                    { "type": "image", "data": "AAEC", "mimeType": "image/png" }
                ]
            }
        }),
    );

    let state = projector.thread(T1).expect("thread");
    assert_eq!(state.messages.len(), 1);
    let blocks = state.messages[0].content.blocks().expect("blocks");
    assert_eq!(
        blocks,
        &vec![ContentBlock::Image {
            data: "AAEC".to_owned(),
            mime_type: "image/png".to_owned(),
        }]
    );
}

#[test]
fn subagent_details_start_merge_and_partial_result_updates_preserve_all_keys() {
    let mut projector = Projector::new();
    let mut clock = open_two(&mut projector);
    fold(&mut projector, &mut clock, json!({ "type": "agent_start" }));

    // Initial details on tool_execution_start land directly on the Call.
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "tool_execution_start",
            "toolCallId": "sub-call-1",
            "toolName": "Task",
            "args": { "description": "Audit code" },
            "details": {
                "subagent": {
                    "role": "Audit code",
                    "kind": "research",
                    "status": "running",
                },
            },
        }),
    );

    // partialResult.details + partialResult.content update the running call without
    // losing existing keys when merged.
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "tool_execution_update",
            "toolCallId": "sub-call-1",
            "partialResult": {
                "content": [{ "type": "text", "text": "Scanning src/" }],
                "details": {
                    "subCalls": [
                        { "id": "child-1", "parentId": "sub-call-1", "name": "Grep", "state": "done" }
                    ],
                },
            },
        }),
    );

    let mid = projector.thread(T1).expect("thread");
    let call = mid.calls.iter().find(|c| c.id == "sub-call-1").expect("call");
    assert_eq!(call.output.as_deref(), Some("Scanning src/"));
    let details = call.details.as_ref().expect("details");
    assert_eq!(details["subagent"]["role"], json!("Audit code"));
    assert_eq!(details["subCalls"][0]["name"], json!("Grep"));

    // Trailing images on tool_execution_end merge cleanly beside subagent + subCalls.
    fold(
        &mut projector,
        &mut clock,
        json!({
            "type": "tool_execution_end",
            "toolCallId": "sub-call-1",
            "isError": false,
            "result": {
                "content": [
                    { "type": "text", "text": "Done auditing." },
                ],
                "details": {
                    "subagent": {
                        "role": "Audit code",
                        "kind": "research",
                        "status": "completed",
                    },
                    "images": [
                        { "data": "AAEC", "mimeType": "image/png" },
                    ],
                },
            },
        }),
    );

    let done = projector.thread(T1).expect("thread");
    let call = done.calls.iter().find(|c| c.id == "sub-call-1").expect("call");
    assert_eq!(call.state, CallState::Done);
    assert_eq!(call.output.as_deref(), Some("Done auditing."));
    let details = call.details.as_ref().expect("details");
    assert_eq!(details["subagent"]["status"], json!("completed"));
    assert_eq!(details["subCalls"][0]["name"], json!("Grep"));
    assert_eq!(details["images"][0]["mimeType"], json!("image/png"));
}
