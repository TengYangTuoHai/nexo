//! Claude Code's transport against a script that speaks its protocol, and the real
//! CLI's handshake when one is installed.

use nexo_core::claude::{ClaudeConfig, ClaudeSession};
use nexo_core::runtime::Transport;
use nexo_core::testkit::Scratch;
use serde_json::json;
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// A `claude` that answers the control handshake and one canned turn. It is a
/// shell script rather than a Rust binary because it has to be a *process*: the
/// transport's reader, its stdin writer and its process-group teardown are what
/// this exercises.
const FAKE_CLAUDE: &str = r#"#!/bin/sh
log="$PWD/.control.log"
late_result=0
control() {
  printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s","response":%s}}\n' "$id" "$1"
}
result() {
  printf '{"type":"result","subtype":"success","is_error":false,"usage":{"input_tokens":4,"output_tokens":2}}\n'
}
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"request_id":"\([^"]*\)".*/\1/p')
  case "$line" in
    *'"subtype":"initialize"'*)
      control '{"models":[{"value":"sonnet","displayName":"Sonnet","resolvedModel":"resolved-sonnet","supportsEffort":true,"supportedEffortLevels":["low","high"]},{"value":"opus","displayName":"Opus","supportsEffort":true,"supportedEffortLevels":["low","medium","high"]}],"commands":[{"name":"compact","description":"Compact the conversation","argumentHint":""}]}'
      if [ -f .closed_stdin ]; then
        exec 0<&-
        printf '{"type":"system","subtype":"init","session_id":"closed-input","model":"sonnet"}\n'
        exec sleep 30
      fi
      printf '{"type":"system","subtype":"init","session_id":"sess-1","model":"resolved-sonnet","permissionMode":"manual"}\n'
      continue
      ;;
    *'"type":"control_request"'*)
      behavior=
      [ ! -f .control_behavior ] || IFS= read -r behavior < .control_behavior
      case "$behavior" in
        timeout) continue ;;
        exit) exit 0 ;;
        refuse)
          if [ -f .result_before_refusal ]; then result; fi
          printf '{"type":"control_response","response":{"subtype":"error","request_id":"%s","error":"refused by fake"}}\n' "$id"
          continue
          ;;
      esac
      # A deferred prompt is released by the next control request once the test
      # has asked for it. The result line is what makes the daemon drain its
      # queue, so it is written while the CLI still holds its control answer.
      if [ -f .defer_turn ] && [ -f .release_turn ]; then
        rm -f .defer_turn .release_turn .deferred_prompt
        printf '{"type":"stream_event","event":{"type":"message_start"}}\n'
        printf '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}}\n'
        printf '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hi"}],"stop_reason":"end_turn"}}\n'
        result
      fi
      ;;
  esac
  case "$line" in
    *'"subtype":"interrupt"'*)
      order=
      [ ! -f .interrupt_order ] || IFS= read -r order < .interrupt_order
      case "$order" in
        before) result; control '{"still_queued":[]}' ;;
        after) control '{"still_queued":[]}'; late_result=1 ;;
        *) control '{"still_queued":[]}' ;;
      esac
      ;;
    *'"subtype":"set_model"'*)
      if [ "$late_result" = 1 ]; then
        printf '{"type":"stream_event","event":{"type":"message_start"}}\n'
        result
        late_result=0
      fi
      control '{"model":"opus"}'
      ;;
    *'"subtype":"set_permission_mode"'*) control '{"mode":"acceptEdits"}' ;;
    *'"subtype":"apply_flag_settings"'*|*'"subtype":"rename_session"'*) control '{}' ;;
    *'"subtype":"get_task_output"'*) control '{"output":"line one\nline two\n","total_bytes":20,"truncated":false,"task_id":"task-1"}' ;;
    *'"type":"control_request"'*) control '{}' ;;
    *'"type":"user"'*)
      if [ -f .defer_turn ]; then
        printf '%s\n' "$line" > "$PWD/.deferred_prompt"
        continue
      fi
      hold=
      [ ! -f .hold_prompt ] || IFS= read -r hold < .hold_prompt
      if [ "$hold" = yes ]; then continue; fi
      if [ -f .ask_question ]; then
        printf '{"type":"control_request","request_id":"ask-1","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"title":"Plan the change","questions":[{"question":"Which approach should we use?","header":"Approach","multiSelect":false,"options":[{"label":"Fast","description":"Smaller change."},{"label":"Thorough","description":"More complete."}]},{"question":"Which extras?","header":"Extras","multiSelect":true,"options":[{"label":"Tests","description":"Add coverage."},{"label":"Docs","description":"Update docs."}]}]}}}\n'
        continue
      fi
      if [ -f .permission_ask ]; then
        printf '{"type":"control_request","request_id":"perm-1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"ls -la"},"description":"List files","permission_suggestions":[{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"ls:*"}],"behavior":"allow","destination":"session"}]}}\n'
        continue
      fi
      if [ -f .background_task ]; then
        printf '{"type":"system","subtype":"task_started","task_id":"task-1","description":"npm run dev","task_type":"local_bash"}\n'
        printf '{"type":"system","subtype":"task_progress","task_id":"task-1","description":"npm run dev","summary":"compiling","last_tool_name":"Bash"}\n'
      fi
      printf '{"type":"user","isReplay":true,"message":{"role":"user","content":[{"type":"text","text":"Hello"}]}}\n'
      printf '{"type":"stream_event","event":{"type":"message_start"}}\n'
      printf '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}}\n'
      printf '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hi"}],"stop_reason":"end_turn"}}\n'
      result
      ;;
  esac
done
"#;

fn fake(scratch: &Scratch) -> ClaudeConfig {
    let program = scratch.write("claude", FAKE_CLAUDE);
    let cwd = scratch.path().join("work");
    std::fs::create_dir_all(&cwd).expect("workspace");
    ClaudeConfig {
        program,
        path: std::env::var("PATH").unwrap_or_default(),
        cwd,
        work_mode: "default".to_owned(),
        resume_session: None,
        persist_session: false,
        args: Vec::new(),
    }
}

struct RunningFake {
    session: ClaudeSession,
    records: std::sync::mpsc::Receiver<nexo_core::bridge::Record>,
    cwd: PathBuf,
}

impl RunningFake {
    fn start(scratch: &Scratch, markers: &[(&str, &str)]) -> Self {
        let config = fake(scratch);
        for (name, content) in markers {
            std::fs::write(config.cwd.join(name), content).expect("fake behavior");
        }
        let (session, records) = ClaudeSession::start(&config, 1).expect("start fake");
        Self {
            session,
            records,
            cwd: config.cwd,
        }
    }
}

impl Drop for RunningFake {
    fn drop(&mut self) {
        self.session.close();
        self.session.join();
    }
}

/// Reads records until `done` matches one, or the deadline passes.
fn until(
    records: &std::sync::mpsc::Receiver<nexo_core::bridge::Record>,
    done: impl Fn(&serde_json::Value) -> bool,
) -> Vec<serde_json::Value> {
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut seen = Vec::new();
    while Instant::now() < deadline {
        match records.recv_timeout(Duration::from_millis(200)) {
            Ok(record) => {
                let value = record.value;
                let finished = done(&value);
                seen.push(value);
                if finished {
                    return seen;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    seen
}

#[test]
fn the_handshake_is_the_catalog_and_the_thread_state() {
    let scratch = Scratch::new("claude-handshake");
    let (session, records) = ClaudeSession::start(&fake(&scratch), 1).expect("start");

    let models = session.models();
    assert_eq!(models.len(), 2);
    assert_eq!(models[0]["id"], json!("sonnet"));
    assert_eq!(models[0]["levels"], json!(["low", "high"]));
    assert_eq!(models[1]["name"], json!("Opus"));

    let commands = session.commands();
    assert_eq!(commands.len(), 1);
    assert_eq!(commands[0].name, "compact");

    let modes = session.work_modes();
    assert!(modes.iter().any(|mode| mode.id == "default"));
    assert!(modes.iter().any(|mode| mode.id == "bypassPermissions"));

    // The thread row learns the session from the state record the start (or the
    // CLI's own init message) emits.
    let state = until(&records, |record| {
        record["type"] == json!("response")
            && record["command"] == json!("get_state")
            && record["data"]["model"]["id"] == json!("sonnet")
    });
    assert!(
        state
            .iter()
            .any(|record| record["data"]["sessionId"] == json!("sess-1")),
        "{state:?}"
    );

    session.close();
    session.join();
}

#[test]
fn an_ask_user_question_becomes_the_ask_dialog_and_answers_by_question_text() {
    let scratch = Scratch::new("claude-ask");
    let fake = RunningFake::start(&scratch, &[(".ask_question", "yes")]);
    fake.session
        .request(
            json!({ "type": "prompt", "message": "Hello" }),
            Duration::from_secs(1),
        )
        .expect("prompt");
    let seen = until(&fake.records, |record| {
        record["type"] == json!("extension_ui_request")
    });
    let asked = seen
        .iter()
        .find(|record| record["type"] == json!("extension_ui_request"))
        .expect("a question");
    assert_eq!(asked["method"], json!("ask"));
    assert_eq!(asked["title"], json!("Plan the change"));
    let questions = asked["questions"].as_array().expect("questions");
    assert_eq!(questions.len(), 2);
    assert_eq!(questions[0]["id"], json!("q1"));
    assert_eq!(questions[0]["kind"], json!("select"));
    assert_eq!(questions[0]["header"], json!("Approach"));
    assert_eq!(questions[0]["freeform"], json!(true));
    assert_eq!(questions[0]["options"][1]["label"], json!("Thorough"));
    assert_eq!(
        questions[0]["options"][1]["description"],
        json!("More complete.")
    );
    assert_eq!(questions[1]["multiSelect"], json!(true));
    assert_eq!(questions[1]["options"][0]["label"], json!("Tests"));
    let dialog_id = asked["id"].as_str().expect("dialog id");
    fake.session
        .write(json!({
            "type": "extension_ui_response",
            "id": dialog_id,
            "value": json!({
                "answers": [
                    { "id": "q1", "answer": "Thorough" },
                    { "id": "q2", "answer": "Tests, Docs" }
                ]
            })
            .to_string(),
        }))
        .expect("answer");
    fake.session
        .request(
            json!({ "type": "set_model", "modelId": "opus" }),
            Duration::from_secs(1),
        )
        .expect("barrier");

    let log = std::fs::read_to_string(fake.cwd.join(".control.log")).expect("control log");
    let reply = log
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .find(|value| {
            value["type"] == json!("control_response")
                && value["response"]["request_id"] == json!("ask-1")
        })
        .expect("the ask response");
    let response = &reply["response"]["response"];
    assert_eq!(response["behavior"], json!("allow"));
    assert_eq!(
        response["updatedInput"]["questions"][0]["question"],
        json!("Which approach should we use?")
    );
    assert_eq!(
        response["updatedInput"]["answers"]["Which approach should we use?"],
        json!("Thorough")
    );
    assert_eq!(
        response["updatedInput"]["answers"]["Which extras?"],
        json!("Tests, Docs")
    );
}

#[test]
fn a_declined_ask_user_question_denies_the_tool() {
    let scratch = Scratch::new("claude-ask-cancel");
    let fake = RunningFake::start(&scratch, &[(".ask_question", "yes")]);
    fake.session
        .request(
            json!({ "type": "prompt", "message": "Hello" }),
            Duration::from_secs(1),
        )
        .expect("prompt");
    let seen = until(&fake.records, |record| {
        record["type"] == json!("extension_ui_request")
    });
    let dialog_id = seen
        .iter()
        .find(|record| record["type"] == json!("extension_ui_request"))
        .expect("a question")["id"]
        .as_str()
        .expect("dialog id")
        .to_owned();
    fake.session
        .write(json!({
            "type": "extension_ui_response",
            "id": dialog_id,
            "cancelled": true,
        }))
        .expect("decline");
    fake.session
        .request(
            json!({ "type": "set_model", "modelId": "opus" }),
            Duration::from_secs(1),
        )
        .expect("barrier");
    let log = std::fs::read_to_string(fake.cwd.join(".control.log")).expect("control log");
    let reply = log
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .find(|value| {
            value["type"] == json!("control_response")
                && value["response"]["request_id"] == json!("ask-1")
        })
        .expect("the ask response");
    assert_eq!(reply["response"]["response"]["behavior"], json!("deny"));
}

#[test]
fn a_permission_ask_shows_the_input_and_returns_always_allow_updates() {
    let scratch = Scratch::new("claude-permission");
    let fake = RunningFake::start(&scratch, &[(".permission_ask", "yes")]);
    fake.session
        .request(
            json!({ "type": "prompt", "message": "Hello" }),
            Duration::from_secs(1),
        )
        .expect("prompt");
    let seen = until(&fake.records, |record| {
        record["type"] == json!("extension_ui_request")
    });
    let asked = seen
        .iter()
        .find(|record| record["type"] == json!("extension_ui_request"))
        .expect("a permission dialog");
    assert_eq!(asked["method"], json!("select"));
    assert_eq!(asked["title"], json!("Allow Bash?"));
    let message = asked["message"].as_str().expect("the message");
    assert!(message.contains("List files"), "{message}");
    assert!(message.contains("ls -la"), "{message}");
    assert_eq!(
        asked["options"],
        json!(["Allow once", "Always allow", "Deny"])
    );
    fake.session
        .write(json!({
            "type": "extension_ui_response",
            "id": asked["id"],
            "value": "Always allow",
        }))
        .expect("answer");
    fake.session
        .request(
            json!({ "type": "set_model", "modelId": "opus" }),
            Duration::from_secs(1),
        )
        .expect("barrier");
    let log = std::fs::read_to_string(fake.cwd.join(".control.log")).expect("control log");
    let reply = log
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .find(|value| {
            value["type"] == json!("control_response")
                && value["response"]["request_id"] == json!("perm-1")
        })
        .expect("the permission response");
    let response = &reply["response"]["response"];
    assert_eq!(response["behavior"], json!("allow"));
    assert_eq!(response["updatedInput"]["command"], json!("ls -la"));
    assert_eq!(
        response["updatedPermissions"],
        json!([{
            "type": "addRules",
            "rules": [{ "toolName": "Bash", "ruleContent": "ls:*" }],
            "behavior": "allow",
            "destination": "session",
        }])
    );
}

#[test]
fn background_tasks_become_jobs_with_their_live_output_and_a_stop() {
    let scratch = Scratch::new("claude-background");
    let fake = RunningFake::start(&scratch, &[(".background_task", "yes")]);
    fake.session
        .request(
            json!({ "type": "prompt", "message": "Hello" }),
            Duration::from_secs(1),
        )
        .expect("prompt");
    let seen = until(&fake.records, |record| {
        record["type"] == json!("job_update") && record["detail"] == json!("compiling")
    });
    let job = seen
        .iter()
        .find(|record| record["type"] == json!("job_update") && record["detail"] == json!("compiling"))
        .expect("the progress update");
    assert_eq!(job["id"], json!("task-1"));
    assert_eq!(job["label"], json!("npm run dev"));
    assert_eq!(job["kind"], json!("local_bash"));
    assert_eq!(job["status"], json!("running"));
    let output = fake
        .session
        .job_output("task-1")
        .expect("the task's output file");
    assert_eq!(output, "line one\nline two\n");

    let killed = fake
        .session
        .request(
            json!({ "type": "kill_job", "jobId": "task-1" }),
            Duration::from_secs(1),
        )
        .expect("stop task");
    assert_eq!(killed["success"], json!(true));
    let log = std::fs::read_to_string(fake.cwd.join(".control.log")).expect("control log");
    assert!(log.contains("\"subtype\":\"stop_task\""), "{log}");
    assert!(log.contains("\"task_id\":\"task-1\""), "{log}");
}

#[test]
fn a_prompt_becomes_a_turn_and_its_echo_is_the_row() {
    let scratch = Scratch::new("claude-turn");
    let (session, records) = ClaudeSession::start(&fake(&scratch), 1).expect("start");

    let answer = session
        .request(
            json!({ "type": "prompt", "message": "Hello" }),
            Duration::from_secs(5),
        )
        .expect("prompt");
    assert_eq!(answer["success"], json!(true));

    let seen = until(&records, |record| record["type"] == json!("agent_settled"));
    let kinds: Vec<&str> = seen
        .iter()
        .filter_map(|record| record["type"].as_str())
        .collect();
    assert!(kinds.contains(&"agent_start"), "{kinds:?}");
    assert!(kinds.contains(&"message_update"), "{kinds:?}");
    assert!(kinds.contains(&"message_end"), "{kinds:?}");
    assert!(kinds.contains(&"usage_update"), "{kinds:?}");
    assert_eq!(kinds.last(), Some(&"agent_settled"), "{kinds:?}");

    let echo = seen
        .iter()
        .find(|record| {
            record["type"] == json!("message_end") && record["message"]["role"] == json!("user")
        })
        .expect("the replay became the prompt's row");
    assert_eq!(echo["message"]["content"][0]["text"], json!("Hello"));

    session.close();
    session.join();
}

#[test]
fn the_commands_reach_the_control_channel_and_the_state_follows() {
    let scratch = Scratch::new("claude-control");
    let (session, _records) = ClaudeSession::start(&fake(&scratch), 1).expect("start");

    let model = session
        .request(
            json!({ "type": "set_model", "provider": "claude", "modelId": "opus" }),
            Duration::from_secs(5),
        )
        .expect("set model");
    assert_eq!(model["success"], json!(true));
    assert_eq!(model["data"]["model"]["id"], json!("opus"));

    let effort = session
        .request(
            json!({ "type": "set_thinking_level", "level": "high" }),
            Duration::from_secs(5),
        )
        .expect("set effort");
    assert_eq!(effort["success"], json!(true));

    let mode = session
        .request(
            json!({ "type": "set_work_mode", "mode": "acceptEdits" }),
            Duration::from_secs(5),
        )
        .expect("set mode");
    assert_eq!(mode["success"], json!(true));

    let state = session
        .request(json!({ "type": "get_state" }), Duration::from_secs(5))
        .expect("state");
    assert_eq!(state["data"]["model"]["id"], json!("opus"));
    assert_eq!(state["data"]["thinkingLevel"], json!("high"));

    let log = std::fs::read_to_string(scratch.path().join("work").join(".control.log"))
        .expect("the control log");
    for wanted in [
        "\"subtype\":\"initialize\"",
        "\"subtype\":\"set_model\"",
        "\"subtype\":\"apply_flag_settings\"",
        "\"subtype\":\"set_permission_mode\"",
    ] {
        assert!(log.contains(wanted), "the CLI never saw {wanted}:\n{log}");
    }

    session.close();
    session.join();
}

#[test]
fn a_thinking_level_change_is_reported_to_the_fold() {
    let scratch = Scratch::new("claude-thinking-level");
    let (session, records) = ClaudeSession::start(&fake(&scratch), 1).expect("start");

    let answer = session
        .request(
            json!({ "type": "set_thinking_level", "level": "high" }),
            Duration::from_secs(5),
        )
        .expect("set effort");
    assert_eq!(answer["success"], json!(true));

    let seen = until(&records, |record| record["type"] == json!("thinking_level_changed"));
    let record = seen
        .iter()
        .find(|record| record["type"] == json!("thinking_level_changed"))
        .expect("a record carrying the level");
    assert_eq!(record["level"], json!("high"));

    session.close();
    session.join();
}

#[test]
fn prompt_responses_keep_the_submission_identity() {
    let scratch = Scratch::new("claude-prompt-id");
    let fake = RunningFake::start(&scratch, &[]);
    fake.session
        .request(
            json!({ "type": "prompt", "message": "Hello", "id": "nexo-submit:run-42" }),
            Duration::from_secs(1),
        )
        .expect("prompt");
    let seen = until(&fake.records, |record| {
        record["type"] == "response" && record["command"] == "prompt"
    });
    assert_eq!(
        seen.last().expect("prompt response")["id"],
        "nexo-submit:run-42"
    );
}

#[test]
fn control_timeouts_and_process_loss_stay_distinct_from_agent_refusals() {
    use nexo_core::bridge::BridgeError;
    let commands = [
        json!({ "type": "set_model", "modelId": "opus" }),
        json!({ "type": "set_thinking_level", "level": "high" }),
        json!({ "type": "set_work_mode", "mode": "plan" }),
        json!({ "type": "set_session_name", "name": "Renamed" }),
        json!({ "type": "abort" }),
    ];
    for command in commands {
        for behavior in ["timeout", "exit", "refuse"] {
            let scratch = Scratch::new("claude-control-failure");
            let fake = RunningFake::start(
                &scratch,
                &[(".control_behavior", behavior), (".hold_prompt", "yes")],
            );
            if command["type"] == "abort" {
                fake.session
                    .request(
                        json!({ "type": "prompt", "message": "Hello" }),
                        Duration::from_secs(1),
                    )
                    .expect("accepted prompt");
            }
            let began = Instant::now();
            let answer = fake
                .session
                .request(command.clone(), Duration::from_millis(40));
            match behavior {
                "timeout" => {
                    assert!(
                        matches!(answer, Err(BridgeError::Timeout(_))),
                        "{command}: {answer:?}"
                    );
                    assert!(
                        began.elapsed() < Duration::from_secs(2),
                        "caller deadline was ignored"
                    );
                }
                "exit" => assert!(
                    matches!(answer, Err(BridgeError::Gone(_))),
                    "{command}: {answer:?}"
                ),
                _ => {
                    let answer = answer.expect("an agent refusal is an answer");
                    assert_eq!(answer["success"], false, "{command}: {answer}");
                    assert_eq!(answer["error"], "refused by fake");
                }
            }
        }
    }
}

#[test]
fn a_prompt_write_failure_is_a_transport_error() {
    let scratch = Scratch::new("claude-broken-input");
    let fake = RunningFake::start(&scratch, &[(".closed_stdin", "yes")]);
    let seen = until(&fake.records, |record| {
        record["data"]["sessionId"] == "closed-input"
    });
    assert!(
        seen.iter()
            .any(|record| record["data"]["sessionId"] == "closed-input")
    );
    let answer = fake.session.request(
        json!({ "type": "prompt", "message": "Hello" }),
        Duration::from_secs(1),
    );
    assert!(
        matches!(answer, Err(nexo_core::bridge::BridgeError::Write(_))),
        "{answer:?}"
    );
}

#[test]
fn an_idle_abort_does_not_interrupt_the_following_turn() {
    let scratch = Scratch::new("claude-idle-abort");
    let fake = RunningFake::start(&scratch, &[]);
    let answer = fake
        .session
        .request(json!({ "type": "abort" }), Duration::from_secs(1))
        .expect("idle abort");
    assert_eq!(answer["aborted"], false);
    fake.session
        .request(
            json!({ "type": "prompt", "message": "Hello" }),
            Duration::from_secs(1),
        )
        .expect("next turn");
    let seen = until(&fake.records, |record| record["type"] == "agent_settled");
    assert!(
        seen.iter().any(|record| record["type"] == "agent_settled"),
        "{seen:?}"
    );
    let log = std::fs::read_to_string(fake.cwd.join(".control.log")).expect("control log");
    assert!(
        !log.contains("\"subtype\":\"interrupt\""),
        "idle abort sent an interrupt"
    );
}

#[test]
fn abort_before_first_output_handles_both_result_orders_and_then_runs_again() {
    for order in ["before", "after"] {
        let scratch = Scratch::new("claude-abort-result-order");
        let fake = RunningFake::start(
            &scratch,
            &[(".hold_prompt", "yes"), (".interrupt_order", order)],
        );
        fake.session
            .request(
                json!({ "type": "prompt", "message": "Hello" }),
                Duration::from_secs(1),
            )
            .expect("accepted before output");
        let answer = fake
            .session
            .request(json!({ "type": "abort" }), Duration::from_secs(1))
            .expect("abort");
        assert_eq!(answer["aborted"], true, "{order}: {answer}");
        let repeated = fake
            .session
            .request(json!({ "type": "abort" }), Duration::from_secs(1))
            .expect("repeated abort");
        assert_eq!(repeated["aborted"], false, "{order}: {repeated}");
        // The fake emits its late cancelled stream/result on this control call.
        // Its response is a barrier, so assertions do not depend on reader timing.
        fake.session
            .request(
                json!({ "type": "set_model", "modelId": "opus" }),
                Duration::from_secs(1),
            )
            .expect("flush cancelled result");
        let seen = until(&fake.records, |record| {
            record["type"] == "response" && record["command"] == "set_model"
        });
        assert!(
            !seen.iter().any(|record| matches!(
                record["type"].as_str(),
                Some("agent_start" | "agent_settled" | "agent_failed")
            )),
            "{order}: {seen:?}"
        );
        std::fs::write(fake.cwd.join(".hold_prompt"), "no").expect("release next prompt");
        fake.session
            .request(
                json!({ "type": "prompt", "message": "Hello" }),
                Duration::from_secs(1),
            )
            .expect("next prompt");
        let seen = until(&fake.records, |record| record["type"] == "agent_settled");
        assert!(
            seen.iter().any(|record| record["type"] == "agent_settled"),
            "{order}: {seen:?}"
        );
    }
}

#[test]
fn an_interrupt_refusal_releases_a_result_that_arrived_before_its_answer() {
    let scratch = Scratch::new("claude-abort-refusal");
    let fake = RunningFake::start(
        &scratch,
        &[
            (".hold_prompt", "yes"),
            (".control_behavior", "refuse"),
            (".result_before_refusal", "yes"),
        ],
    );
    fake.session
        .request(
            json!({ "type": "prompt", "message": "Hello" }),
            Duration::from_secs(1),
        )
        .expect("accepted prompt");
    let answer = fake
        .session
        .request(json!({ "type": "abort" }), Duration::from_secs(1))
        .expect("refusal is an answer");
    assert_eq!(answer["success"], false);
    let seen = until(&fake.records, |record| record["type"] == "agent_settled");
    assert!(
        seen.iter().any(|record| record["type"] == "agent_settled"),
        "{seen:?}"
    );
}

#[test]
fn a_prompt_while_a_turn_runs_is_queued_and_projected() {
    let scratch = Scratch::new("claude-queue");
    let fake = RunningFake::start(&scratch, &[(".defer_turn", "yes")]);

    let first = fake
        .session
        .request(
            json!({ "type": "prompt", "message": "first prompt" }),
            Duration::from_secs(1),
        )
        .expect("first prompt");
    assert_eq!(first["data"]["disposition"], json!("started"), "{first}");

    let follow = fake
        .session
        .request(
            json!({ "type": "follow_up", "message": "follow-up prompt" }),
            Duration::from_secs(1),
        )
        .expect("follow up");
    assert_eq!(follow["data"]["disposition"], json!("queued"), "{follow}");
    let steer = fake
        .session
        .request(
            json!({ "type": "steer", "message": "steer prompt" }),
            Duration::from_secs(1),
        )
        .expect("steer");
    assert_eq!(steer["data"]["disposition"], json!("queued"), "{steer}");

    let seen = until(&fake.records, |record| {
        record["type"] == json!("queue_update")
            && record["steering"].as_array().is_some_and(|items| !items.is_empty())
    });
    let update = seen
        .iter()
        .rev()
        .find(|record| record["type"] == json!("queue_update"))
        .expect("queue snapshot");
    assert_eq!(update["steering"][0]["text"], json!("steer prompt"));
    assert_eq!(update["followUp"][0]["text"], json!("follow-up prompt"));
    assert!(update["steering"][0]["id"].as_str().is_some_and(|id| !id.is_empty()));
    assert!(update["followUp"][0]["id"].as_str().is_some_and(|id| !id.is_empty()));

    // The daemon owns the queue: neither queued prompt reached the CLI while the
    // first turn is still open. A control round trip orders the CLI's log after
    // the first prompt it already read.
    fake.session
        .request(
            json!({ "type": "set_model", "provider": "claude", "modelId": "opus" }),
            Duration::from_secs(1),
        )
        .expect("barrier");
    let log = std::fs::read_to_string(fake.cwd.join(".control.log")).expect("control log");
    assert!(log.contains("first prompt"), "{log}");
    assert!(!log.contains("follow-up prompt"), "{log}");
    assert!(!log.contains("steer prompt"), "{log}");

    // Releasing the first turn drains steering before follow-up, one result at a
    // time, and every snapshot is emitted before the next prompt is written.
    std::fs::write(fake.cwd.join(".release_turn"), "yes").expect("release");
    fake.session
        .request(
            json!({ "type": "set_model", "provider": "claude", "modelId": "opus" }),
            Duration::from_secs(1),
        )
        .expect("flush deferred turn");
    let settled_once = until(&fake.records, |record| record["type"] == json!("agent_settled"));
    assert!(
        settled_once.iter().any(|record| record["type"] == json!("agent_settled")),
        "{settled_once:?}"
    );
    let settled_twice = until(&fake.records, |record| record["type"] == json!("agent_settled"));
    assert!(
        settled_twice.iter().any(|record| record["type"] == json!("agent_settled")),
        "{settled_twice:?}"
    );
    let settled_thrice = until(&fake.records, |record| record["type"] == json!("agent_settled"));
    assert!(
        settled_thrice.iter().any(|record| record["type"] == json!("agent_settled")),
        "{settled_thrice:?}"
    );
    assert!(
        settled_thrice.iter().any(|record| {
            record["type"] == json!("queue_update")
                && record["steering"] == json!([])
                && record["followUp"] == json!([])
        }),
        "the last queued prompt left the snapshot empty: {settled_thrice:?}"
    );

    let log = std::fs::read_to_string(fake.cwd.join(".control.log")).expect("control log");
    let steer_at = log.find("steer prompt").expect("steer reached the CLI");
    let follow_at = log.find("follow-up prompt").expect("follow-up reached the CLI");
    assert!(steer_at < follow_at, "steering runs before follow-up:\n{log}");
}

#[test]
fn a_queued_prompt_can_be_cleared() {
    let scratch = Scratch::new("claude-queue-clear");
    let fake = RunningFake::start(&scratch, &[(".defer_turn", "yes")]);
    fake.session
        .request(
            json!({ "type": "prompt", "message": "first prompt" }),
            Duration::from_secs(1),
        )
        .expect("first prompt");
    let queued = fake
        .session
        .request(
            json!({ "type": "follow_up", "message": "never sent" }),
            Duration::from_secs(1),
        )
        .expect("queue");
    assert_eq!(queued["data"]["disposition"], json!("queued"), "{queued}");
    let cleared = fake
        .session
        .request(json!({ "type": "clear_queue" }), Duration::from_secs(1))
        .expect("clear");
    assert_eq!(cleared["success"], json!(true), "{cleared}");
    let seen = until(&fake.records, |record| {
        record["type"] == json!("queue_update") && record["followUp"] == json!([])
    });
    assert!(
        seen.iter().any(|record| record["type"] == json!("queue_update")
            && record["followUp"] == json!([])),
        "{seen:?}"
    );

    std::fs::write(fake.cwd.join(".release_turn"), "yes").expect("release");
    fake.session
        .request(
            json!({ "type": "set_model", "provider": "claude", "modelId": "opus" }),
            Duration::from_secs(1),
        )
        .expect("release first turn");
    let settled = until(&fake.records, |record| record["type"] == json!("agent_settled"));
    assert!(
        settled.iter().any(|record| record["type"] == json!("agent_settled")),
        "{settled:?}"
    );
    // The next prompt starts directly, which proves the cleared one did not keep
    // a turn open.
    let next = fake
        .session
        .request(
            json!({ "type": "prompt", "message": "after clear" }),
            Duration::from_secs(1),
        )
        .expect("next prompt");
    assert_eq!(next["data"]["disposition"], json!("started"), "{next}");
    // A control round trip makes the CLI read the prompt before the log is read.
    fake.session
        .request(
            json!({ "type": "set_model", "provider": "claude", "modelId": "opus" }),
            Duration::from_secs(1),
        )
        .expect("barrier");
    let log = std::fs::read_to_string(fake.cwd.join(".control.log")).expect("control log");
    assert!(!log.contains("never sent"), "{log}");
    assert!(log.contains("after clear"), "{log}");
}

#[test]
fn an_aborted_turn_frees_the_queue_when_its_result_arrives() {
    let scratch = Scratch::new("claude-queue-abort");
    let fake = RunningFake::start(
        &scratch,
        &[(".hold_prompt", "yes"), (".interrupt_order", "after")],
    );
    fake.session
        .request(
            json!({ "type": "prompt", "message": "first prompt" }),
            Duration::from_secs(1),
        )
        .expect("first prompt");
    let queued = fake
        .session
        .request(
            json!({ "type": "follow_up", "message": "after abort" }),
            Duration::from_secs(1),
        )
        .expect("queue");
    assert_eq!(queued["data"]["disposition"], json!("queued"), "{queued}");
    let aborted = fake
        .session
        .request(json!({ "type": "abort" }), Duration::from_secs(1))
        .expect("abort");
    assert_eq!(aborted["aborted"], json!(true), "{aborted}");
    assert!(
        !std::fs::read_to_string(fake.cwd.join(".control.log"))
            .expect("control log")
            .contains("after abort"),
        "a queued prompt must wait for the interrupted turn's result"
    );
    // The fake emits the interrupted turn's late result on the next control
    // request; release the next prompt so it can finish normally.
    std::fs::write(fake.cwd.join(".hold_prompt"), "no").expect("release");
    fake.session
        .request(
            json!({ "type": "set_model", "provider": "claude", "modelId": "opus" }),
            Duration::from_secs(1),
        )
        .expect("flush late result");
    let seen = until(&fake.records, |record| record["type"] == json!("agent_settled"));
    assert!(
        seen.iter().any(|record| record["type"] == json!("agent_settled")),
        "{seen:?}"
    );
    let log = std::fs::read_to_string(fake.cwd.join(".control.log")).expect("control log");
    assert!(log.contains("after abort"), "{log}");
}

#[test]
fn a_missing_workspace_is_refused_before_a_process_starts() {
    let scratch = Scratch::new("claude-noworkspace");
    let mut config = fake(&scratch);
    config.cwd = scratch.path().join("not-here");
    let error = ClaudeSession::start(&config, 1).expect_err("no checkout");
    assert!(error.contains("not-here"), "{error}");
}

/// The real CLI's handshake: the models it offers and the commands it lists. No
/// model turn runs, so this costs nothing and needs no credentials, only the
/// program. Run with `cargo test -p nexo-core --test claude -- --ignored`.
#[test]
#[ignore = "needs an installed Claude Code CLI"]
fn the_real_cli_answers_the_handshake() {
    let program = std::env::var_os("CLAUDE_BINARY")
        .map(PathBuf::from)
        .or_else(|| {
            nexo_core::env::find_in_path("claude", &std::env::var("PATH").unwrap_or_default())
        })
        .expect("a claude program on the PATH or CLAUDE_BINARY");
    let config = ClaudeConfig {
        program,
        path: std::env::var("PATH").unwrap_or_default(),
        cwd: std::env::current_dir().expect("a working directory"),
        work_mode: "default".to_owned(),
        resume_session: None,
        persist_session: false,
        args: Vec::new(),
    };
    let (session, _records) = ClaudeSession::start(&config, 1).expect("the real CLI handshake");
    let models = session.models();
    assert!(!models.is_empty(), "the CLI named no models");
    assert!(models.iter().all(|model| model["id"].as_str().is_some()));
    session.close();
    session.join();
}
