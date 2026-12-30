use nexo_core::agy::{self, AgyConfig, AgySession};
use nexo_core::bridge::Record;
use nexo_core::runtime::Transport;
use nexo_core::testkit::Scratch;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

fn repo() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("the checkout")
}

fn fake(scratch: &Scratch, resume_session: Option<String>) -> AgyConfig {
    AgyConfig {
        program: repo().join("tests/support/fake-agy"),
        path: std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".to_owned()),
        cwd: scratch.path().to_path_buf(),
        work_mode: "default".to_owned(),
        resume_session,
    }
}

fn until(records: &Receiver<Record>, done: impl Fn(&Value) -> bool) -> Vec<Value> {
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut seen = Vec::new();
    while Instant::now() < deadline {
        match records.recv_timeout(Duration::from_millis(500)) {
            Ok(record) => {
                let finished = done(&record.value);
                seen.push(record.value);
                if finished {
                    return seen;
                }
            }
            Err(_) => continue,
        }
    }
    panic!("the scripted ACP turn never reached target state: {seen:?}");
}

#[test]
fn ssh_client_and_connection_do_not_leak_into_agy() {
    // `agy` reads SSH_CLIENT/SSH_CONNECTION as "I am an SSH session" and
    // switches its credential store to the file-based one, never reading the
    // keychain where the interactive CLI's sign-in lives. A daemon started
    // from an SSH session inherits both, so the child must not. The fake
    // refuses `session/new` the way the real `agy` does when they leak.
    unsafe {
        std::env::set_var("SSH_CLIENT", "127.0.0.1 40000 22");
        std::env::set_var("SSH_CONNECTION", "127.0.0.1 40000 127.0.0.1 22");
    }
    let scratch = Scratch::new("agy-ssh-env");
    let models = agy::models(&fake(&scratch, None)).expect("catalog probe");
    assert_eq!(models.len(), 2);
    let (session, _records) = AgySession::start(&fake(&scratch, None), 1).expect("start");
    session.join();
    unsafe {
        std::env::remove_var("SSH_CLIENT");
        std::env::remove_var("SSH_CONNECTION");
    }
}

#[test]
fn probes_models_with_exact_effort_levels() {
    let scratch = Scratch::new("agy-models");
    let models = agy::models(&fake(&scratch, None)).expect("models");
    assert_eq!(models.len(), 2);
    assert_eq!(models[0]["id"], json!("gemini-4-neon"));
    assert_eq!(models[0]["levels"], json!(["low", "high"]));
    assert_eq!(models[1]["id"], json!("gemini-pro-orchestrator-neon"));
    assert_eq!(models[1]["levels"], json!([]));
}

#[test]
fn streams_turn_and_updates_settings_over_acp() {
    let scratch = Scratch::new("agy-turn");
    let (session, records) = AgySession::start(&fake(&scratch, None), 1).expect("start");

    let state = session
        .request(json!({ "type": "get_state" }), Duration::from_secs(5))
        .expect("get_state");
    assert_eq!(state["data"]["sessionId"], json!("fake-agy-session"));
    assert_eq!(state["data"]["model"]["id"], json!("gemini-4-neon"));

    let _ = until(&records, |r| r["type"] == json!("usage_update"));
    assert_eq!(session.commands().len(), 1);
    assert_eq!(session.commands()[0].name, "usage");

    let mode_ans = session
        .request(
            json!({ "type": "set_work_mode", "mode": "accept-edits" }),
            Duration::from_secs(5),
        )
        .expect("set_work_mode");
    assert_eq!(mode_ans["success"], json!(true));

    let effort_ans = session
        .request(
            json!({ "type": "set_thinking_level", "level": "low" }),
            Duration::from_secs(5),
        )
        .expect("set_thinking_level");
    assert_eq!(effort_ans["success"], json!(true));

    let model_ans = session
        .request(
            json!({ "type": "set_model", "provider": "agy", "modelId": "gemini-pro-orchestrator-neon" }),
            Duration::from_secs(5),
        )
        .expect("set_model");
    assert_eq!(model_ans["success"], json!(true));

    let prompt_ans = session
        .request(
            json!({ "type": "prompt", "message": "Hello" }),
            Duration::from_secs(5),
        )
        .expect("prompt");
    assert_eq!(prompt_ans["success"], json!(true));

    let seen = until(&records, |r| r["type"] == json!("agent_settled"));
    assert!(seen.iter().any(|r| r["type"] == json!("agent_start")));
    assert!(seen.iter().any(|r| r["type"] == json!("tool_execution_start")));
    assert!(seen.iter().any(|r| r["type"] == json!("tool_execution_end")));
    assert!(seen.iter().any(|r| {
        r["type"] == json!("message_update")
            && r["assistantMessageEvent"]["type"] == json!("thinking_delta")
    }));
    assert!(seen.iter().any(|r| {
        r["type"] == json!("message_update")
            && r["assistantMessageEvent"]["type"] == json!("text_delta")
            && r["assistantMessageEvent"]["delta"]
                .as_str()
                .is_some_and(|t| t.contains("gemini-pro-orchestrator-neon/low/accept-edits"))
    }));

    session.join();
}

#[test]
fn join_returns_while_a_grandchild_holds_the_pipes() {
    // A tool call's child inherits the stdio pipes and keeps them open after
    // `agy` is killed, so a reader waiting for EOF never ends on its own. The
    // session's own teardown takes the whole process group, and `join` is
    // bounded regardless: a retirement must not wait for the grandchild.
    let scratch = Scratch::new("agy-grandchild");
    let (session, records) = AgySession::start(&fake(&scratch, None), 3).expect("start");
    let _ = session
        .request(
            json!({ "type": "prompt", "message": "spawn grandchild" }),
            Duration::from_secs(5),
        )
        .expect("prompt");
    let _ = until(&records, |r| r["type"] == json!("agent_settled"));
    let started = Instant::now();
    session.join();
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "join waited on a grandchild holding the pipes: {:?}",
        started.elapsed()
    );
}

#[test]
fn answers_permission_requests_and_resumes_sessions() {
    let scratch = Scratch::new("agy-perm");
    let (session, records) =
        AgySession::start(&fake(&scratch, Some("resumed-session-42".to_owned())), 2)
            .expect("start resumed");

    let state = session
        .request(json!({ "type": "get_state" }), Duration::from_secs(5))
        .expect("get_state");
    assert_eq!(state["data"]["sessionId"], json!("resumed-session-42"));

    let prompt_ans = session
        .request(
            json!({ "type": "prompt", "message": "ask permission please" }),
            Duration::from_secs(5),
        )
        .expect("prompt");
    assert_eq!(prompt_ans["success"], json!(true));

    let asked = until(&records, |r| r["type"] == json!("extension_ui_request"));
    let req = asked
        .iter()
        .find(|r| r["type"] == json!("extension_ui_request"))
        .expect("dialog request");
    let dialog_id = req["id"].as_str().expect("dialog id").to_owned();

    let answer = session
        .request(
            json!({
                "type": "extension_ui_response",
                "id": dialog_id,
                "value": "Allow once",
                "cancelled": false,
            }),
            Duration::from_secs(5),
        )
        .expect("answer permission");
    assert_eq!(answer["success"], json!(true));

    let settled = until(&records, |r| r["type"] == json!("agent_settled"));
    assert!(settled.iter().any(|r| {
        r["type"] == json!("message_update")
            && r["assistantMessageEvent"]["delta"] == json!("permission:allow-once-id")
    }));

    session.join();
}

#[test]
fn attaches_local_image_bytes_for_read_file_image_calls() {
    let scratch = Scratch::new("agy-read-image");
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend_from_slice(&13u32.to_be_bytes());
    png.extend_from_slice(b"IHDR");
    png.extend_from_slice(&4u32.to_be_bytes());
    png.extend_from_slice(&3u32.to_be_bytes());
    std::fs::write(scratch.path().join("sample.png"), &png).expect("write sample png");

    let (session, records) = AgySession::start(&fake(&scratch, None), 4).expect("start");
    let prompt_ans = session
        .request(
            json!({ "type": "prompt", "message": "please read image" }),
            Duration::from_secs(5),
        )
        .expect("prompt");
    assert_eq!(prompt_ans["success"], json!(true));

    let seen = until(&records, |r| r["type"] == json!("agent_settled"));
    let tool_end = seen
        .iter()
        .find(|r| r["type"] == json!("tool_execution_end") && r["toolCallId"] == json!("tc-read-image-1"))
        .expect("read_file tool_execution_end");
    let images = tool_end["result"]["details"]["images"]
        .as_array()
        .expect("details.images attached");
    assert_eq!(images.len(), 1);
    assert_eq!(images[0]["mimeType"], json!("image/png"));
    assert_eq!(
        images[0]["data"],
        json!(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &png))
    );

    session.join();
}

#[test]
fn bypass_mode_launches_with_skip_permissions_and_keeps_bypass_state() {
    let scratch = Scratch::new("agy-bypass");
    let mut cfg = fake(&scratch, None);
    cfg.work_mode = "bypass".to_owned();
    let (session, records) = AgySession::start(&cfg, 5).expect("start bypass");

    let modes = session.work_modes();
    assert!(modes.iter().any(|m| m.id == "bypass" && m.name == "Bypass"));

    // Changing model/effort sends `configOptions` whose `mode` still says `default`;
    // the session must stay on `bypass` because `--dangerously-skip-permissions` is active.
    let effort_ans = session
        .request(
            json!({ "type": "set_thinking_level", "level": "low" }),
            Duration::from_secs(5),
        )
        .expect("set_thinking_level");
    assert_eq!(effort_ans["success"], json!(true));

    // Toggling off bypass on a live session is refused (the service retires the process instead).
    let live_toggle = session
        .request(
            json!({ "type": "set_work_mode", "mode": "default" }),
            Duration::from_secs(5),
        )
        .expect("set_work_mode");
    assert_eq!(live_toggle["success"], json!(false));

    // In bypass mode `fake-agy` received `--dangerously-skip-permissions`, so asking for
    // permission auto-approves without emitting `extension_ui_request`.
    let prompt_ans = session
        .request(
            json!({ "type": "prompt", "message": "ask permission please" }),
            Duration::from_secs(5),
        )
        .expect("prompt");
    assert_eq!(prompt_ans["success"], json!(true));

    let settled = until(&records, |r| r["type"] == json!("agent_settled"));
    assert!(!settled.iter().any(|r| r["type"] == json!("extension_ui_request")));
    assert!(settled.iter().any(|r| {
        r["type"] == json!("message_update")
            && r["assistantMessageEvent"]["delta"] == json!("permission:auto-approved")
    }));

    let modes_after = session
        .request(json!({ "type": "available_work_modes" }), Duration::from_secs(5))
        .expect("available_work_modes");
    assert!(
        modes_after["data"]["modes"]
            .as_array()
            .expect("modes")
            .iter()
            .any(|m| m["id"] == json!("bypass"))
    );

    session.join();
}

#[test]
fn queued_follow_up_and_steer_emit_queue_updates_while_turn_is_running() {
    let scratch = Scratch::new("agy-queue-live");
    let (session, records) = AgySession::start(&fake(&scratch, None), 6).expect("start");

    // Start a turn that blocks waiting on a permission answer so follow-up / steer
    // requests arrive while the turn is genuinely in flight.
    let prompt_ans = session
        .request(
            json!({ "type": "prompt", "message": "ask permission please" }),
            Duration::from_secs(5),
        )
        .expect("prompt");
    assert_eq!(prompt_ans["success"], json!(true));

    let asked = until(&records, |r| r["type"] == json!("extension_ui_request"));
    let dialog_id = asked
        .iter()
        .find(|r| r["type"] == json!("extension_ui_request"))
        .expect("dialog request")["id"]
        .as_str()
        .expect("dialog id")
        .to_owned();

    let follow_ans = session
        .request(
            json!({ "type": "follow_up", "message": "after this turn" }),
            Duration::from_secs(5),
        )
        .expect("follow_up");
    assert_eq!(follow_ans["success"], json!(true));
    assert_eq!(follow_ans["data"]["disposition"], json!("queued"));

    let steer_ans = session
        .request(
            json!({ "type": "steer", "message": "steer first" }),
            Duration::from_secs(5),
        )
        .expect("steer");
    assert_eq!(steer_ans["success"], json!(true));
    assert_eq!(steer_ans["data"]["disposition"], json!("queued"));

    // Both queued prompts must be visible via `queue_update` with `steering` and
    // `followUp` BEFORE the running turn finishes.
    let queued_seen = until(&records, |r| {
        r["type"] == json!("queue_update")
            && r["steering"]
                .as_array()
                .is_some_and(|items| items.len() == 1)
            && r["followUp"]
                .as_array()
                .is_some_and(|items| items.len() == 1)
    });
    let latest_queue = queued_seen
        .iter()
        .rev()
        .find(|r| r["type"] == json!("queue_update"))
        .expect("queue_update");
    assert_eq!(latest_queue["steering"][0]["text"], json!("steer first"));
    assert_eq!(latest_queue["followUp"][0]["text"], json!("after this turn"));

    // Now let the first turn settle; steering drains first, then follow-up.
    let answer = session
        .request(
            json!({
                "type": "extension_ui_response",
                "id": dialog_id,
                "value": "Allow once",
                "cancelled": false,
            }),
            Duration::from_secs(5),
        )
        .expect("answer permission");
    assert_eq!(answer["success"], json!(true));

    let mut settled_turns = 0usize;
    let mut user_texts = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut saw_empty_queue = false;
    while Instant::now() < deadline && settled_turns < 3 {
        if let Ok(record) = records.recv_timeout(Duration::from_millis(500)) {
            let v = record.value;
            if v["type"] == json!("queue_update")
                && v["steering"] == json!([])
                && v["followUp"] == json!([])
            {
                saw_empty_queue = true;
            }
            if v["type"] == json!("message_end") && v["message"]["role"] == json!("user")
                && let Some(text) = v["message"]["content"][0]["text"].as_str()
            {
                user_texts.push(text.to_owned());
            }
            if v["type"] == json!("agent_settled") {
                settled_turns += 1;
            }
        }
    }
    assert_eq!(settled_turns, 3, "all three turns should settle");
    assert_eq!(user_texts, vec!["steer first", "after this turn"]);
    assert!(saw_empty_queue, "queue_update should drain to empty");

    session.join();
}

#[test]
fn answers_elicitation_ask_questions_with_options_and_freeform() {
    let scratch = Scratch::new("agy-elicit-accept");
    let (session, records) = AgySession::start(&fake(&scratch, None), 7).expect("start");

    let prompt_ans = session
        .request(
            json!({ "type": "prompt", "message": "ask question please" }),
            Duration::from_secs(5),
        )
        .expect("prompt");
    assert_eq!(prompt_ans["success"], json!(true));

    let asked = until(&records, |r| r["type"] == json!("extension_ui_request"));
    let req = asked
        .iter()
        .find(|r| r["type"] == json!("extension_ui_request"))
        .expect("ask dialog request");
    assert_eq!(req["method"], json!("ask"));
    assert_eq!(req["title"], json!("The agent has 2 questions."));
    let questions = req["questions"].as_array().expect("questions");
    assert_eq!(questions.len(), 2);
    assert_eq!(questions[0]["id"], json!("q1"));
    assert_eq!(questions[0]["freeform"], json!(true));
    assert_eq!(questions[1]["id"], json!("q2"));
    assert_eq!(questions[1]["multiSelect"], json!(true));
    assert_eq!(questions[1]["freeform"], json!(true));

    let dialog_id = req["id"].as_str().expect("dialog id").to_owned();
    let answer = session
        .request(
            json!({
                "type": "extension_ui_response",
                "id": dialog_id,
                "value": json!({
                    "answers": [
                        { "id": "q1", "answer": "Purple" },
                        { "id": "q2", "answer": "Apple, Banana" },
                    ]
                }).to_string(),
                "cancelled": false,
            }),
            Duration::from_secs(5),
        )
        .expect("answer elicitation");
    assert_eq!(answer["success"], json!(true));

    let settled = until(&records, |r| r["type"] == json!("agent_settled"));
    let expected = format!(
        "elicitation:{}",
        json!({
            "action": "accept",
            "content": {
                "q1_other": "Purple",
                "q2": ["1", "2"],
            }
        })
    );
    assert!(
        settled.iter().any(|r| {
            r["type"] == json!("message_update")
                && r["assistantMessageEvent"]["delta"].as_str() == Some(expected.as_str())
        }),
        "expected `{expected}` in {settled:?}"
    );

    session.join();
}

#[test]
fn cancels_elicitation_ask_questions() {
    let scratch = Scratch::new("agy-elicit-cancel");
    let (session, records) = AgySession::start(&fake(&scratch, None), 8).expect("start");

    let prompt_ans = session
        .request(
            json!({ "type": "prompt", "message": "ask question please" }),
            Duration::from_secs(5),
        )
        .expect("prompt");
    assert_eq!(prompt_ans["success"], json!(true));

    let asked = until(&records, |r| r["type"] == json!("extension_ui_request"));
    let req = asked
        .iter()
        .find(|r| r["type"] == json!("extension_ui_request"))
        .expect("ask dialog request");
    assert_eq!(req["method"], json!("ask"));
    let dialog_id = req["id"].as_str().expect("dialog id").to_owned();

    let answer = session
        .request(
            json!({
                "type": "extension_ui_response",
                "id": dialog_id,
                "cancelled": true,
            }),
            Duration::from_secs(5),
        )
        .expect("cancel elicitation");
    assert_eq!(answer["success"], json!(true));

    let settled = until(&records, |r| r["type"] == json!("agent_settled"));
    assert!(
        settled.iter().any(|r| {
            r["type"] == json!("message_update")
                && r["assistantMessageEvent"]["delta"] == json!("elicitation:{\"action\":\"cancel\"}")
        }),
        "expected cancelled elicitation reply in {settled:?}"
    );

    session.join();
}

#[test]
fn abort_cancels_pending_elicitation_and_emits_agent_aborted() {
    let scratch = Scratch::new("agy-abort-elicit");
    let (session, records) = AgySession::start(&fake(&scratch, None), 9).expect("start");

    let prompt_ans = session
        .request(
            json!({ "type": "prompt", "message": "ask question please" }),
            Duration::from_secs(5),
        )
        .expect("prompt");
    assert_eq!(prompt_ans["success"], json!(true));

    let asked = until(&records, |r| r["type"] == json!("extension_ui_request"));
    let req = asked
        .iter()
        .find(|r| r["type"] == json!("extension_ui_request"))
        .expect("ask dialog request");
    let dialog_id = req["id"].as_str().expect("dialog id").to_owned();

    let abort_ans = session
        .request(json!({ "type": "abort" }), Duration::from_secs(5))
        .expect("abort");
    assert_eq!(abort_ans["success"], json!(true));
    assert_eq!(abort_ans["aborted"], json!(true));

    let seen = until(&records, |r| {
        r["type"] == json!("agent_aborted") || r["type"] == json!("agent_failed")
    });
    assert!(
        seen.iter().any(|r| {
            r["type"] == json!("extension_ui_response")
                && r["id"] == json!(dialog_id)
                && r["cancelled"] == json!(true)
        }),
        "expected extension_ui_response cancelling {dialog_id} in {seen:?}"
    );
    assert!(
        seen.iter().any(|r| r["type"] == json!("agent_aborted")),
        "expected agent_aborted in {seen:?}"
    );
    assert!(
        !seen.iter().any(|r| r["type"] == json!("agent_failed")),
        "abort must not emit agent_failed: {seen:?}"
    );

    session.join();
}

#[test]
fn reports_abnormal_stop_reasons() {
    let scratch = Scratch::new("agy-stop-reasons");
    let (session, records) = AgySession::start(&fake(&scratch, None), 10).expect("start");

    let _ = session
        .request(
            json!({ "type": "prompt", "message": "hit max tokens" }),
            Duration::from_secs(5),
        )
        .expect("max tokens prompt");
    let max_seen = until(&records, |r| r["type"] == json!("agent_settled"));
    assert!(max_seen.iter().any(|r| {
        r["type"] == json!("notice")
            && r["text"] == json!("Antigravity stopped because the output reached the token limit.")
    }));

    let _ = session
        .request(
            json!({ "type": "prompt", "message": "refuse turn" }),
            Duration::from_secs(5),
        )
        .expect("refuse prompt");
    let refuse_seen = until(&records, |r| r["type"] == json!("agent_failed"));
    assert!(refuse_seen.iter().any(|r| {
        r["type"] == json!("agent_failed")
            && r["error"] == json!("Antigravity refused to complete this turn")
    }));

    session.join();
}

#[test]
fn accumulates_per_turn_usage_into_cumulative_session_usage_updates() {
    let scratch = Scratch::new("agy-usage-turns");
    let (session, records) = AgySession::start(&fake(&scratch, None), 11).expect("start");
    let _ = until(&records, |r| r["type"] == json!("usage_update"));

    let _ = session
        .request(
            json!({ "type": "prompt", "message": "count tokens 1" }),
            Duration::from_secs(5),
        )
        .expect("turn 1");
    let t1_seen = until(&records, |r| r["type"] == json!("agent_settled"));
    let t1_usage = t1_seen
        .iter()
        .rev()
        .find(|r| r["type"] == json!("usage_update"))
        .expect("turn 1 usage");
    assert_eq!(
        t1_usage,
        &json!({
            "type": "usage_update",
            "contextUsed": 950,
            "contextSize": 1048576,
            "inputTokens": 250,
            "outputTokens": 45,
            "cacheReadTokens": 700,
            "cacheWriteTokens": 5,
        })
    );

    let _ = session
        .request(
            json!({ "type": "prompt", "message": "count tokens 2" }),
            Duration::from_secs(5),
        )
        .expect("turn 2");
    let t2_seen = until(&records, |r| r["type"] == json!("agent_settled"));
    let t2_usages: Vec<&Value> = t2_seen
        .iter()
        .filter(|r| r["type"] == json!("usage_update"))
        .collect();
    // Turn 2's PromptResponse.usage matches its notification, so only one update is emitted.
    assert_eq!(t2_usages.len(), 1, "expected deduplicated turn 2 usage: {t2_usages:?}");
    assert_eq!(
        t2_usages[0],
        &json!({
            "type": "usage_update",
            "contextUsed": 1100,
            "contextSize": 1048576,
            "inputTokens": 300,
            "outputTokens": 55,
            "cacheReadTokens": 850,
            "cacheWriteTokens": 7,
        })
    );

    session.join();
}

#[test]
fn emits_session_name_and_forks_session_over_acp() {
    let scratch = Scratch::new("agy-info-fork");
    let (session, records) = AgySession::start(&fake(&scratch, None), 12).expect("start");

    let _ = session
        .request(
            json!({ "type": "prompt", "message": "Hello world" }),
            Duration::from_secs(5),
        )
        .expect("prompt");
    let seen = until(&records, |r| r["type"] == json!("agent_settled"));
    assert!(
        seen.iter().any(|r| {
            r["type"] == json!("response")
                && r["command"] == json!("get_state")
                && r["data"]["sessionName"] == json!("Session for Hello world")
        }),
        "expected get_state response with sessionName in {seen:?}"
    );

    let refused = session
        .request(
            json!({ "type": "fork_session", "atSeq": 3 }),
            Duration::from_secs(5),
        )
        .expect("fork atSeq");
    assert_eq!(refused["success"], json!(false));

    let forked = session
        .request(json!({ "type": "fork_session" }), Duration::from_secs(5))
        .expect("fork_session");
    assert_eq!(forked["success"], json!(true));
    let forked_id = forked["data"]["sessionId"]
        .as_str()
        .expect("forked sessionId")
        .to_owned();
    assert_eq!(forked_id, "fake-agy-session-fork-1");

    session.join();

    let (resumed, _resumed_records) =
        AgySession::start(&fake(&scratch, Some(forked_id.clone())), 13).expect("resume fork");
    let state = resumed
        .request(json!({ "type": "get_state" }), Duration::from_secs(5))
        .expect("get_state resumed");
    assert_eq!(state["data"]["sessionId"], json!(forked_id));
    resumed.join();
}
