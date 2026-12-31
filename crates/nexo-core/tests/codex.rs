//! Codex over a scripted app server.
//!
//! The real binary is covered by the `#[ignore]`d checks in this file; these tests
//! use `tests/support/fake-codex`, which speaks the same JSON-RPC slice without an account
//! or a provider. They are the ones that run on every change: host sharing,
//! translation of a turn, the approval round trip, the local queue, and a failure.

use nexo_core::bridge::BridgeError;
use nexo_core::codex::CodexSession;
use nexo_core::codex::host::{HostConfig, acquire};
use nexo_core::runtime::Transport;
use nexo_core::testkit::Scratch;
use nexo_proto::entities::CODEX_WORKSPACE_WRITE;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

fn fake() -> HostConfig {
    let program = std::env::var("CODEX_BINARY").unwrap_or_else(|_| {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/support/fake-codex")
            .to_string_lossy()
            .into_owned()
    });
    HostConfig {
        program: PathBuf::from(program),
        path: std::env::var("PATH").unwrap_or_default(),
    }
}

fn open() -> (CodexSession, Receiver<nexo_core::bridge::Record>) {
    CodexSession::start(
        &fake(),
        1,
        &std::env::temp_dir(),
        None,
        CODEX_WORKSPACE_WRITE.to_owned(),
    )
    .expect("a Codex session")
}

fn ask(session: &CodexSession, record: Value) -> Value {
    session
        .request(record, Duration::from_secs(30))
        .expect("an answer")
}

/// Reads records until `done` says one is the one waited for.
fn wait_for(
    records: &Receiver<nexo_core::bridge::Record>,
    timeout: Duration,
    mut done: impl FnMut(&Value) -> bool,
) -> Vec<Value> {
    let deadline = Instant::now() + timeout;
    let mut seen = Vec::new();
    while Instant::now() < deadline {
        let Ok(record) = records.recv_timeout(Duration::from_millis(200)) else {
            continue;
        };
        seen.push(record.value.clone());
        if done(&record.value) {
            return seen;
        }
    }
    panic!("the record never arrived; saw {seen:?}");
}

#[test]
fn two_callers_share_one_host() {
    let one = acquire(&fake()).expect("a host");
    let other = acquire(&fake()).expect("a host");
    assert!(
        Arc::ptr_eq(&one, &other),
        "two callers were handed two app servers"
    );
}

#[test]
fn a_thinking_level_change_is_reported_to_the_fold() {
    let (session, records) = open();
    ask(
        &session,
        json!({ "type": "set_model", "provider": "fake", "modelId": "codex-one" }),
    );
    let answer = ask(
        &session,
        json!({ "type": "set_thinking_level", "level": "high" }),
    );
    assert_eq!(answer["success"], json!(true));

    let seen = wait_for(&records, Duration::from_secs(5), |value| {
        value["type"] == json!("thinking_level_changed")
    });
    let record = seen
        .iter()
        .find(|value| value["type"] == json!("thinking_level_changed"))
        .expect("a record carrying the level");
    assert_eq!(record["level"], json!("high"));

    let state = ask(&session, json!({ "type": "get_state" }));
    assert_eq!(state["data"]["thinkingLevel"], json!("high"));
    session.close();
}

#[test]
fn the_catalog_is_the_hosts_rows_without_hidden_ones() {
    let rows = nexo_core::codex::offer(&fake()).expect("a catalog");
    assert!(
        rows.iter().any(|row| row["id"] == json!("codex-one")),
        "{rows:?}"
    );
    assert!(
        !rows.iter().any(|row| row["id"] == json!("codex-hidden")),
        "a hidden model is not a choice: {rows:?}"
    );
    let row = rows
        .iter()
        .find(|row| row["id"] == json!("codex-one"))
        .expect("the default model");
    assert_eq!(row["provider"], json!("fake"));
    assert_eq!(row["levels"], json!(["none", "low", "high"]));
}

#[cfg(unix)]
#[test]
fn offer_recovers_when_a_reused_resident_host_exits_mid_read() {
    let scratch = Scratch::new("codex-offer-recovery");
    let counter = scratch.path().join("boots");
    // Boot #1 answers initialize + first catalog read, then exits as soon as it
    // receives the next `modelProvider/list` (simulating a long-running server
    // dying right when a later picker open reuses it). Boot #2 serves normally.
    let script = scratch.write(
        "codex-flaky",
        &format!(
            r#"#!/usr/bin/env python3
import json, os, sys
counter_path = {counter:?}
boot = 1
if os.path.exists(counter_path):
    boot = int(open(counter_path).read().strip() or "0") + 1
open(counter_path, "w").write(str(boot))
served_catalog = False
for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    mid = msg.get("id")
    method = msg.get("method")
    if method == "initialize":
        print(json.dumps({{"jsonrpc": "2.0", "id": mid, "result": {{"userAgent": "flaky"}}}}), flush=True)
    elif method == "modelProvider/list":
        if boot == 1 and served_catalog:
            sys.exit(1)
        print(json.dumps({{"jsonrpc": "2.0", "id": mid, "result": {{"defaultProviderId": "fake"}}}}), flush=True)
    elif method == "model/list":
        served_catalog = True
        print(json.dumps({{"jsonrpc": "2.0", "id": mid, "result": {{"data": [{{"id": f"m-boot-{{boot}}", "displayName": f"Model {{boot}}", "supportedReasoningEfforts": [{{"reasoningEffort": "high"}}]}}]}}}}), flush=True)
"#,
            counter = counter.to_string_lossy(),
        ),
    );
    let config = HostConfig {
        program: script,
        path: std::env::var("PATH").unwrap_or_default(),
    };
    let first = nexo_core::codex::offer(&config).expect("first catalog");
    assert_eq!(first[0]["id"], json!("m-boot-1"));

    // Second offer reuses boot #1, which exits immediately on modelProvider/list;
    // offer() must transparently evict the dead host, boot #2, and succeed.
    let recovered = nexo_core::codex::offer(&config).expect("recovered catalog");
    assert_eq!(recovered[0]["id"], json!("m-boot-2"));
    assert_eq!(std::fs::read_to_string(&counter).unwrap().trim(), "2");
}

#[test]
fn a_turn_streams_and_settles() {
    let (session, records) = open();
    let state = ask(&session, json!({ "type": "get_state" }));
    assert_eq!(state["success"], json!(true));
    assert!(
        state["data"]["sessionId"]
            .as_str()
            .is_some_and(|id| id.starts_with("thread-")),
        "{state}"
    );

    let answer = ask(&session, json!({ "type": "prompt", "message": "hello" }));
    assert_eq!(answer["success"], json!(true), "{answer}");

    let seen = wait_for(&records, Duration::from_secs(20), |record| {
        record["type"] == json!("agent_settled")
    });
    assert!(
        seen.iter()
            .any(|record| record["type"] == json!("agent_start"))
    );
    assert!(
        seen.iter()
            .any(|record| record["type"] == json!("message_update"))
    );
    assert!(
        seen.iter()
            .any(|record| record["type"] == json!("usage_update"))
    );
    let message = seen
        .iter()
        .find(|record| {
            record["type"] == json!("message_end")
                && record["message"]["role"] == json!("assistant")
        })
        .expect("the assistant's row");
    assert_eq!(
        message["message"]["content"][0]["text"],
        json!("Scripted reply")
    );
}

#[test]
fn reasoning_items_become_separate_assistant_rows() {
    let (session, records) = open();
    let answer = ask(
        &session,
        json!({ "type": "prompt", "message": "reasoning please" }),
    );
    assert_eq!(answer["success"], json!(true), "{answer}");

    let seen = wait_for(&records, Duration::from_secs(20), |record| {
        record["type"] == json!("agent_settled")
    });
    let rows: Vec<&Value> = seen
        .iter()
        .filter(|record| {
            record["type"] == json!("message_end")
                && record["message"]["role"] == json!("assistant")
        })
        .collect();
    assert_eq!(rows.len(), 3, "{rows:?}");

    let first = rows[0]["message"]["content"].as_array().expect("blocks");
    assert_eq!(
        first[0],
        json!({ "type": "thinking", "thinking": "First look." })
    );
    assert_eq!(first[1]["type"], json!("toolCall"));
    assert!(
        first[1]["id"]
            .as_str()
            .is_some_and(|id| id.starts_with("call-") && id.ends_with("-reason"))
    );
    assert_eq!(
        rows[1]["message"]["content"],
        json!([{ "type": "thinking", "thinking": "Then reply." }])
    );
    assert_eq!(
        rows[2]["message"]["content"],
        json!([{ "type": "text", "text": "Scripted reply" }])
    );
}

#[test]
fn an_approval_becomes_a_dialog_and_the_answer_reaches_the_host() {
    let (session, records) = open();
    ask(
        &session,
        json!({ "type": "prompt", "message": "approval please" }),
    );
    let seen = wait_for(&records, Duration::from_secs(20), |record| {
        record["type"] == json!("extension_ui_request")
    });
    let dialog = seen
        .iter()
        .find(|record| record["type"] == json!("extension_ui_request"))
        .expect("a dialog");
    let id = dialog["id"].as_str().expect("a dialog id").to_owned();
    assert_eq!(dialog["method"], json!("select"));

    let answer = ask(
        &session,
        json!({
            "type": "extension_ui_response",
            "id": id,
            "value": nexo_core::dialogs::ALLOW_LABEL,
        }),
    );
    assert_eq!(answer["success"], json!(true), "{answer}");

    wait_for(&records, Duration::from_secs(20), |record| {
        record["type"] == json!("agent_settled")
    });
}

#[test]
fn a_failed_turn_carries_the_hosts_reason() {
    let (session, records) = open();
    ask(&session, json!({ "type": "prompt", "message": "fail" }));
    let seen = wait_for(&records, Duration::from_secs(20), |record| {
        record["type"] == json!("agent_failed")
    });
    let failed = seen
        .iter()
        .find(|record| record["type"] == json!("agent_failed"))
        .expect("a failure");
    assert_eq!(failed["error"], json!("scripted failure"));
}

#[test]
fn a_prompt_sent_during_a_turn_runs_after_it() {
    let (session, records) = open();
    let first = ask(
        &session,
        json!({ "type": "prompt", "message": "sleep a little" }),
    );
    assert_eq!(first["data"]["disposition"], json!("started"), "{first}");
    let queued = ask(&session, json!({ "type": "prompt", "message": "second" }));
    assert_eq!(queued["data"]["disposition"], json!("queued"), "{queued}");

    let mut starts = 0;
    let mut settles = 0;
    let deadline = Instant::now() + Duration::from_secs(25);
    while Instant::now() < deadline && settles < 2 {
        let Ok(record) = records.recv_timeout(Duration::from_millis(200)) else {
            continue;
        };
        match record.value["type"].as_str().unwrap_or("") {
            "agent_start" => starts += 1,
            "agent_settled" => settles += 1,
            "agent_failed" => panic!("a queued turn failed: {}", record.value),
            _ => {}
        }
    }
    assert_eq!(starts, 2, "the queued prompt never started");
    assert_eq!(settles, 2, "the queued prompt never settled");
}

#[test]
fn a_queued_prompt_can_be_cleared() {
    let (session, _records) = open();
    ask(
        &session,
        json!({ "type": "prompt", "message": "sleep a little" }),
    );
    let queued = ask(&session, json!({ "type": "prompt", "message": "never" }));
    assert_eq!(queued["data"]["disposition"], json!("queued"));

    let cleared = ask(&session, json!({ "type": "clear_queue" }));
    assert_eq!(cleared["success"], json!(true));
    let state = ask(&session, json!({ "type": "get_state" }));
    assert_eq!(state["success"], json!(true));
}

#[test]
fn an_aborted_turn_does_not_settle_as_completed() {
    let (session, records) = open();
    ask(
        &session,
        json!({ "type": "prompt", "message": "sleep a long time" }),
    );
    let aborted = ask(&session, json!({ "type": "abort" }));
    assert_eq!(aborted["aborted"], json!(true), "{aborted}");

    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline {
        let Ok(record) = records.recv_timeout(Duration::from_millis(100)) else {
            continue;
        };
        assert_ne!(
            record.value["type"],
            json!("agent_settled"),
            "an aborted turn must not be recorded as completed"
        );
        assert_ne!(
            record.value["type"],
            json!("agent_failed"),
            "the abort answer already closed the run"
        );
    }
}

#[test]
fn a_stored_thread_is_resumed_by_its_id() {
    let (session, _records) = open();
    let state = ask(&session, json!({ "type": "get_state" }));
    let thread_id = state["data"]["sessionId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    session.close();

    let (resumed, _records) = CodexSession::start(
        &fake(),
        2,
        &std::env::temp_dir(),
        Some(&thread_id),
        CODEX_WORKSPACE_WRITE.to_owned(),
    )
    .expect("the stored thread");
    let state = ask(&resumed, json!({ "type": "get_state" }));
    assert_eq!(state["data"]["sessionId"], json!(thread_id));
}

#[test]
fn the_work_modes_are_codexs_three_sandbox_pairs() {
    let (session, _records) = open();
    let modes = ask(&session, json!({ "type": "available_work_modes" }));
    let ids: Vec<&str> = modes["data"]["modes"]
        .as_array()
        .expect("mode rows")
        .iter()
        .filter_map(|row| row["id"].as_str())
        .collect();
    assert_eq!(ids, ["read-only", "workspace-write", "danger-full-access"]);

    let switched = ask(
        &session,
        json!({ "type": "set_work_mode", "mode": "danger-full-access" }),
    );
    assert_eq!(switched["success"], json!(true), "{switched}");
    let refused = ask(
        &session,
        json!({ "type": "set_work_mode", "mode": "not-a-mode" }),
    );
    assert_eq!(refused["success"], json!(false), "{refused}");
}

#[test]
fn a_work_mode_change_during_a_turn_is_recorded_for_the_next_one() {
    let (session, records) = open();
    ask(
        &session,
        json!({ "type": "prompt", "message": "approval please" }),
    );
    let seen = wait_for(&records, Duration::from_secs(5), |record| {
        record["type"] == "extension_ui_request"
    });
    let dialog_id = seen.last().unwrap()["id"].clone();
    /* The running turn was sent its sandbox pair already and keeps it; the
     * change is recorded for the next turn rather than refused. */
    assert_eq!(
        ask(
            &session,
            json!({
                "type": "set_work_mode", "mode": "danger-full-access",
            })
        )["success"],
        true
    );
    /* Switching does not disturb the decision the running turn is waiting on. */
    ask(
        &session,
        json!({
            "type": "extension_ui_response", "id": dialog_id, "value": nexo_core::dialogs::DENY_LABEL,
        }),
    );
    wait_for(&records, Duration::from_secs(5), |record| {
        record["type"] == "agent_settled"
    });
    assert_eq!(
        ask(
            &session,
            json!({
                "type": "set_work_mode", "mode": "read-only",
            })
        )["success"],
        true
    );
    session.close();
}

#[test]
fn a_prompt_acknowledgement_keeps_its_admitted_run_identity() {
    let (session, records) = open();
    let answer = ask(
        &session,
        json!({
            "type": "prompt", "id": "nexo-submit:admitted-run", "message": "[complete-before-ack]",
        }),
    );
    assert_eq!(answer["success"], true);
    let seen = wait_for(&records, Duration::from_secs(5), |record| {
        record["command"] == "prompt"
    });
    assert_eq!(seen.last().unwrap()["id"], "nexo-submit:admitted-run");
    assert!(seen.iter().any(|record| record["type"] == "agent_settled"));
    session.close();
}

#[test]
fn a_turn_completed_before_its_acknowledgement_does_not_queue_the_next_prompt() {
    let (session, records) = open();
    assert_eq!(
        ask(
            &session,
            json!({
                "type": "prompt", "message": "[complete-before-ack]",
            })
        )["data"]["disposition"],
        "started"
    );
    assert_eq!(
        ask(
            &session,
            json!({
                "type": "prompt", "message": "[complete-before-ack] again",
            })
        )["data"]["disposition"],
        "started"
    );
    let mut settled = 0;
    wait_for(&records, Duration::from_secs(5), |record| {
        if record["type"] == "agent_settled" {
            settled += 1;
        }
        settled == 2
    });
    session.close();
}

#[test]
fn queued_turns_that_finish_before_their_acknowledgements_keep_draining() {
    let (session, records) = open();
    ask(&session, json!({ "type": "prompt", "message": "first" }));
    for text in [
        "[complete-before-ack] second",
        "[complete-before-ack] third",
    ] {
        assert_eq!(
            ask(&session, json!({ "type": "prompt", "message": text }))["data"]["disposition"],
            "queued"
        );
    }
    let mut settled = 0;
    wait_for(&records, Duration::from_secs(5), |record| {
        if record["type"] == "agent_settled" {
            settled += 1;
        }
        settled == 3
    });
    session.close();
}

#[test]
fn a_prompt_timeout_stays_typed_and_does_not_emit_a_known_refusal() {
    let (session, records) = open();
    let answer = session.request(
        json!({
            "type": "prompt", "id": "nexo-submit:unknown-run", "message": "[delay-start-ack]",
        }),
        Duration::from_millis(20),
    );
    assert!(matches!(answer, Err(BridgeError::Timeout(_))), "{answer:?}");
    let seen = wait_for(&records, Duration::from_secs(5), |record| {
        record["type"] == "agent_settled"
    });
    assert!(
        !seen.iter().any(|record| record["command"] == "prompt"),
        "{seen:?}"
    );
    assert!(session.is_alive());
    assert_eq!(
        ask(
            &session,
            json!({ "type": "prompt", "message": "[complete-before-ack]" })
        )["data"]["disposition"],
        "started"
    );
    session.close();
}

#[test]
fn an_explicit_rpc_refusal_is_a_known_prompt_failure() {
    let (session, records) = open();
    let answer = ask(
        &session,
        json!({
            "type": "prompt", "id": "nexo-submit:refused-run", "message": "[refuse-start]",
        }),
    );
    assert_eq!(answer["success"], false);
    assert_eq!(answer["error"], "scripted start refusal");
    let seen = wait_for(&records, Duration::from_secs(5), |record| {
        record["command"] == "prompt"
    });
    assert_eq!(seen.last().unwrap()["id"], "nexo-submit:refused-run");
    assert!(session.is_alive());
    assert_eq!(
        ask(
            &session,
            json!({ "type": "prompt", "message": "[complete-before-ack]" })
        )["data"]["disposition"],
        "started"
    );
    session.close();
}

#[test]
fn a_closed_host_propagates_a_gone_prompt_outcome() {
    // This test kills its host, so give it a program slot no parallel test uses.
    let scratch = Scratch::new("codex-gone");
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/support/fake-codex");
    let program = scratch.write(
        "codex",
        &format!(
            "#!/bin/sh\nexec '{}' \"$@\"\n",
            fixture.to_string_lossy().replace('\'', "'\\''")
        ),
    );
    let config = HostConfig {
        program,
        path: std::env::var("PATH").unwrap_or_default(),
    };
    let (session, records) = CodexSession::start(
        &config,
        1,
        scratch.path(),
        None,
        CODEX_WORKSPACE_WRITE.to_owned(),
    )
    .expect("an isolated session");
    let answer = session.request(
        json!({
            "type": "prompt", "message": "[close-host]",
        }),
        Duration::from_secs(5),
    );
    assert!(matches!(answer, Err(BridgeError::Gone(_))), "{answer:?}");
    let seen = wait_for(&records, Duration::from_secs(5), |record| {
        record["type"] == "process_exit"
    });
    assert!(!seen.iter().any(|record| record["command"] == "prompt"));
    assert!(!session.is_alive());
    session.close();
}

#[test]
fn an_unloaded_thread_is_dead_and_can_still_be_detached_then_resumed() {
    let (session, records) = open();
    let thread_id = ask(&session, json!({ "type": "get_state" }))["data"]["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();
    ask(
        &session,
        json!({ "type": "prompt", "message": "[unload-thread]" }),
    );
    wait_for(&records, Duration::from_secs(5), |record| {
        record["type"] == "process_exit"
    });
    assert!(!session.is_alive());
    assert!(matches!(
        session.request(
            json!({ "type": "prompt", "message": "must not queue" }),
            Duration::from_secs(1)
        ),
        Err(BridgeError::Gone(_))
    ));
    session.close();
    let (resumed, _records) = CodexSession::start(
        &fake(),
        2,
        &std::env::temp_dir(),
        Some(&thread_id),
        CODEX_WORKSPACE_WRITE.to_owned(),
    )
    .expect("the old sink was detached");
    assert!(resumed.is_alive());
    resumed.close();
}

/// The real binary, one short turn.
///
/// Needs an installed `codex` with a working login, so it is `#[ignore]`d. It opens
/// a persisted Codex thread (the app-server has no ephemeral choice a real user
/// would want) and deletes it again through the same host when the turn is over.
///
/// ```sh
/// cargo test -p nexo-core --test codex -- --ignored --nocapture
/// ```
#[test]
#[ignore = "needs an installed Codex with a working login"]
fn a_real_codex_turn_streams_and_settles() {
    let program = std::env::var("CODEX_BINARY").unwrap_or_else(|_| "codex".to_owned());
    let config = HostConfig {
        program: PathBuf::from(program),
        path: std::env::var("PATH").unwrap_or_default(),
    };
    let (session, records) = CodexSession::start(
        &config,
        1,
        &std::env::temp_dir(),
        None,
        CODEX_WORKSPACE_WRITE.to_owned(),
    )
    .expect("a real Codex session");
    let state = ask(&session, json!({ "type": "get_state" }));
    let thread_id = state["data"]["sessionId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    println!("codex thread: {thread_id}");
    let answer = ask(
        &session,
        json!({ "type": "prompt", "message": "Reply with exactly: OK" }),
    );
    assert_eq!(answer["success"], json!(true), "{answer}");
    let seen = wait_for(&records, Duration::from_secs(180), |record| {
        record["type"] == json!("agent_settled") || record["type"] == json!("agent_failed")
    });
    if let Some(failed) = seen
        .iter()
        .find(|record| record["type"] == json!("agent_failed"))
    {
        panic!("the real turn failed: {failed}");
    }
    let message = seen
        .iter()
        .find(|record| {
            record["type"] == json!("message_end")
                && record["message"]["role"] == json!("assistant")
        })
        .expect("an assistant row");
    println!("reply: {}", message["message"]["content"]);

    // Take back the Codex thread this test made. It is the test's artifact, not
    // the person's conversation.
    if let Ok(host) = acquire(&config) {
        let _ = host.request(
            "thread/delete",
            json!({ "threadId": thread_id }),
            Duration::from_secs(20),
        );
    }
}
