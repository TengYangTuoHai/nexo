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
log="$(pwd)/.control.log"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"request_id":"\([^"]*\)".*/\1/p')
  case "$line" in
    *'"subtype":"initialize"'*)
      printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s","response":{"models":[{"value":"sonnet","displayName":"Sonnet","supportsEffort":true,"supportedEffortLevels":["low","high"]},{"value":"opus","displayName":"Opus","supportsEffort":true,"supportedEffortLevels":["low","medium","high"]}],"commands":[{"name":"compact","description":"Compact the conversation","argumentHint":""}]}}}\n' "$id"
      printf '{"type":"system","subtype":"init","session_id":"sess-1","model":"sonnet","permissionMode":"manual"}\n'
      ;;
    *'"subtype":"interrupt"'*)
      printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s","response":{"still_queued":[]}}}\n' "$id"
      ;;
    *'"subtype":"set_model"'*)
      printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s","response":{"model":"opus"}}}\n' "$id"
      ;;
    *'"subtype":"set_permission_mode"'*)
      printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s","response":{"mode":"acceptEdits"}}}\n' "$id"
      ;;
    *'"subtype":"apply_flag_settings"'*)
      printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s","response":{}}}\n' "$id"
      ;;
    *'"type":"user"'*)
      printf '{"type":"user","isReplay":true,"message":{"role":"user","content":[{"type":"text","text":"Hello"}]}}\n'
      printf '{"type":"stream_event","event":{"type":"message_start"}}\n'
      printf '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}}\n'
      printf '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hi"}],"stop_reason":"end_turn"}}\n'
      printf '{"type":"result","subtype":"success","is_error":false,"usage":{"input_tokens":4,"output_tokens":2}}\n'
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
        state.iter().any(|record| record["data"]["sessionId"] == json!("sess-1")),
        "{state:?}"
    );

    session.close();
    session.join();
}

#[test]
fn a_prompt_becomes_a_turn_and_its_echo_is_the_row() {
    let scratch = Scratch::new("claude-turn");
    let (session, records) = ClaudeSession::start(&fake(&scratch), 1).expect("start");

    let answer = session
        .request(json!({ "type": "prompt", "message": "Hello" }), Duration::from_secs(5))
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
            record["type"] == json!("message_end")
                && record["message"]["role"] == json!("user")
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
    for wanted in ["\"subtype\":\"initialize\"", "\"subtype\":\"set_model\"", "\"subtype\":\"apply_flag_settings\"", "\"subtype\":\"set_permission_mode\""] {
        assert!(log.contains(wanted), "the CLI never saw {wanted}:\n{log}");
    }

    session.close();
    session.join();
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
        .or_else(|| nexo_core::env::find_in_path("claude", &std::env::var("PATH").unwrap_or_default()))
        .expect("a claude program on the PATH or CLAUDE_BINARY");
    let config = ClaudeConfig {
        program,
        path: std::env::var("PATH").unwrap_or_default(),
        cwd: std::env::current_dir().expect("a working directory"),
        work_mode: "default".to_owned(),
        resume_session: None,
        persist_session: false,
    };
    let (session, _records) = ClaudeSession::start(&config, 1).expect("the real CLI handshake");
    let models = session.models();
    assert!(!models.is_empty(), "the CLI named no models");
    assert!(models.iter().all(|model| model["id"].as_str().is_some()));
    session.close();
    session.join();
}
