use nexo_core::projection::Projector;
use nexo_proto::entities::{AgentKind, RunStatus, ThreadStatus};
use serde_json::json;

fn preparing() -> Projector {
    let mut projector = Projector::new();
    projector.open("t", "p", "Task", AgentKind::Pi, 1).unwrap();
    assert!(!projector.prepare_prompt("t", "hello", &[], 2).is_empty());
    projector
}

#[test]
fn admission_attaches_the_user_message_to_the_new_preparing_run() {
    let projector = preparing();
    let state = projector.thread("t").unwrap();
    let run = state.shell.run.as_ref().unwrap();
    assert_eq!(run.status, RunStatus::Preparing);
    assert_eq!(run.requested_at_ms, Some(2));
    assert_eq!(run.started_at_ms, None);
    assert_eq!(state.messages[0].run_id.as_deref(), Some(run.id.as_str()));
}

#[test]
fn runtime_ownership_is_cleared_at_admission_and_bound_only_to_the_current_run() {
    let mut projector = preparing();
    assert!(!projector.bind_submission_runtime("t", "t-r1", "old").is_empty());
    projector.apply("t", &json!({"type":"agent_start"}), 3);
    projector.apply("t", &json!({"type":"agent_settled"}), 4);
    projector.prepare_prompt("t", "second", &[], 5);
    assert_eq!(projector.thread("t").unwrap().runtime.epoch, None);
    assert!(projector.bind_submission_runtime("t", "t-r1", "old").is_empty());
    assert_eq!(projector.thread("t").unwrap().runtime.epoch, None);
    assert!(!projector.bind_submission_runtime("t", "t-r2", "new").is_empty());
    let state = projector.thread("t").unwrap();
    assert_eq!(state.runtime.epoch.as_deref(), Some("new"));
    assert_eq!(state.shell.run.as_ref().unwrap().status, RunStatus::Preparing);
}

#[test]
fn a_late_prompt_acknowledgement_cannot_downgrade_a_running_turn() {
    let mut projector = preparing();
    projector.apply("t", &json!({"type":"agent_start"}), 3);
    projector.apply("t", &json!({"type":"response", "command":"prompt", "success":true, "data":{"disposition":"running"}}), 4);
    let shell = &projector.thread("t").unwrap().shell;
    assert_eq!(shell.status, ThreadStatus::Running);
    assert_eq!(shell.run.as_ref().unwrap().status, RunStatus::Running);
}

#[test]
fn an_old_acknowledgement_cannot_change_the_next_admitted_run() {
    let mut projector = preparing();
    projector.apply("t", &json!({"type":"agent_start"}), 3);
    projector.apply("t", &json!({"type":"agent_settled"}), 4);
    projector.prepare_prompt("t", "second", &[], 5);
    let events = projector.apply(
        "t",
        &json!({"id":"nexo-submit:t-r1", "type":"response", "command":"prompt", "success":true}),
        6,
    );
    let run = projector.thread("t").unwrap().shell.run.as_ref().unwrap();
    assert_eq!(run.id, "t-r2");
    assert_eq!(run.status, RunStatus::Preparing);
    assert!(events.is_empty());
}

#[test]
fn a_timed_out_prompt_can_finish_on_its_original_run_without_a_duplicate_echo() {
    let mut projector = preparing();
    projector.start_submission("t", "t-r1", 3);
    projector.fail_submission("t", "t-r1", "acknowledgement timed out", true, 4);
    assert!(projector
        .prepare_prompt("t", "do not resend", &[], 5)
        .is_empty());
    projector.apply(
        "t",
        &json!({"id":"nexo-submit:t-r1", "type":"response", "command":"prompt", "success":true}),
        6,
    );
    projector.apply("t", &json!({"type":"agent_start"}), 7);
    projector.apply(
        "t",
        &json!({"type":"message_end", "message":{"role":"user", "content":"hello"}}),
        8,
    );
    projector.apply("t", &json!({"type":"agent_settled"}), 9);
    let state = projector.thread("t").unwrap();
    assert_eq!(state.messages.len(), 1);
    assert_eq!(state.messages[0].id, "t-m1");
    let run = state.shell.run.as_ref().unwrap();
    assert_eq!(run.id, "t-r1");
    assert_eq!(run.status, RunStatus::Completed);
    assert!(!run.outcome_unknown);
}

#[test]
fn an_acknowledgement_after_a_fast_turn_cannot_open_a_second_run() {
    let mut projector = preparing();
    projector.apply("t", &json!({"type":"agent_start"}), 3);
    projector.apply("t", &json!({"type":"agent_settled"}), 4);
    let events = projector.apply(
        "t",
        &json!({"type":"response", "command":"prompt", "success":true}),
        5,
    );
    let run = projector.thread("t").unwrap().shell.run.as_ref().unwrap();
    assert_eq!(run.id, "t-r1");
    assert_eq!(run.status, RunStatus::Completed);
    assert!(events.is_empty());
}

#[test]
fn process_exit_and_preparation_failure_commute_without_an_unknown_outcome() {
    for exit_first in [true, false] {
        let mut projector = preparing();
        let exit = json!({"type":"process_exit", "epoch":"test"});
        if exit_first {
            projector.apply("t", &exit, 3);
        }
        projector.fail_submission("t", "t-r1", "configuration failed", false, 4);
        if !exit_first {
            projector.apply("t", &exit, 5);
        }
        let run = projector.thread("t").unwrap().shell.run.as_ref().unwrap();
        assert_eq!(run.id, "t-r1");
        assert_eq!(run.status, RunStatus::Failed);
        assert!(!run.outcome_unknown);
    }
}

#[test]
fn a_process_exit_cannot_rewrite_an_already_completed_run() {
    let mut projector = preparing();
    projector.apply("t", &json!({"type":"agent_start"}), 3);
    projector.apply("t", &json!({"type":"agent_settled"}), 4);
    projector.apply("t", &json!({"type":"process_exit"}), 5);
    let run = projector.thread("t").unwrap().shell.run.as_ref().unwrap();
    assert_eq!(run.status, RunStatus::Completed);
    assert!(!run.outcome_unknown);
}

#[test]
fn a_process_exit_resolves_a_dispatch_timeout_before_the_next_prompt() {
    let mut projector = preparing();
    projector.start_submission("t", "t-r1", 3);
    projector.fail_submission("t", "t-r1", "acknowledgement timed out", true, 4);
    assert!(projector
        .prepare_prompt("t", "must wait for the live process", &[], 5)
        .is_empty());

    // The process that could still have answered is gone. The run stays
    // interrupted, but it is no longer a reason to refuse the thread.
    projector.apply("t", &json!({"type":"process_exit", "epoch":"test"}), 6);
    let run = projector.thread("t").unwrap().shell.run.as_ref().unwrap().clone();
    assert_eq!(run.status, RunStatus::Interrupted);
    assert!(!run.outcome_unknown);
    assert!(!projector.prepare_prompt("t", "continue", &[], 7).is_empty());
    assert_eq!(
        projector.thread("t").unwrap().shell.run.as_ref().unwrap().status,
        RunStatus::Preparing
    );
}

#[test]
fn a_handled_prompt_finishes_its_admitted_run_without_a_provider_start() {
    let mut projector = preparing();
    projector.start_submission("t", "t-r1", 3);
    projector.apply("t", &json!({"type":"response", "command":"prompt", "success":true, "data":{"disposition":"handled"}}), 4);
    let state = projector.thread("t").unwrap();
    let run = state.shell.run.as_ref().unwrap();
    assert_eq!(run.status, RunStatus::Completed);
    assert_eq!(run.started_at_ms, None);
    assert_eq!(run.completed_at_ms, Some(4));
    assert_eq!(state.messages.len(), 1);
}

#[test]
fn an_agent_refusal_closes_the_unstarted_run() {
    let mut projector = preparing();
    projector.start_submission("t", "t-r1", 3);
    projector.apply(
        "t",
        &json!({"type":"response", "command":"prompt", "success":false, "error":"refused"}),
        4,
    );
    let state = projector.thread("t").unwrap();
    assert_eq!(state.shell.run.as_ref().unwrap().status, RunStatus::Failed);
    assert!(state.pending_prompts.is_empty());
}

#[test]
fn a_history_response_crossing_admission_cannot_replace_the_durable_prompt() {
    for outcome_unknown in [false, true] {
        let mut projector = preparing();
        if outcome_unknown {
            projector.start_submission("t", "t-r1", 3);
            projector.fail_submission("t", "t-r1", "acknowledgement timed out", true, 4);
        }
        let events = projector.apply("t", &json!({"type":"response", "command":"get_messages", "success":true, "data":{"messages":[{"role":"user", "content":"old history"}]}}), 5);
        assert!(events.is_empty(), "outcome_unknown={outcome_unknown}");
        let state = projector.thread("t").unwrap();
        assert_eq!(state.messages.len(), 1);
        assert_eq!(state.messages[0].plain_text(), "hello");
        assert_eq!(state.messages[0].id, "t-m1");
    }
}

#[test]
fn failure_releases_the_echo_and_cannot_settle_a_later_submission() {
    let mut projector = preparing();
    projector.fail_submission("t", "t-r1", "startup failed", false, 3);
    let state = projector.thread("t").unwrap();
    assert_eq!(state.shell.run.as_ref().unwrap().status, RunStatus::Failed);
    assert!(!state.shell.run.as_ref().unwrap().outcome_unknown);
    assert!(state.pending_prompts.is_empty());
    assert_eq!(state.runtime.last_error.as_deref(), Some("startup failed"));
    projector.prepare_prompt("t", "second", &[], 4);
    assert!(projector
        .fail_submission("t", "t-r1", "late failure", true, 5)
        .is_empty());
    assert_eq!(
        projector
            .thread("t")
            .unwrap()
            .shell
            .run
            .as_ref()
            .unwrap()
            .status,
        RunStatus::Preparing
    );
}
