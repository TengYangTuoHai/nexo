//! The first prompt needs its session and permissions, not every provider's model
//! catalog. This host speaks the local protocol and makes only that catalog slow.

#![cfg(unix)]

use nexo_core::dshweb::DshSession;
use nexo_core::dshweb::host::HostConfig;
use nexo_core::runtime::{InitialSessionOptions, Transport};
use nexo_core::testkit::Scratch;
use nexo_proto::entities::DSH_WORKSPACE_WRITE;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

fn config(scratch: &Scratch, delay_ms: u64, fail_once: bool) -> HostConfig {
    let fixture =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/dshweb-host.py");
    let program = scratch.write(
        "dsh",
        &format!(
            "#!/bin/sh\nexec python3 '{}' --requests '{}' --catalog-delay-ms {delay_ms} {}\n",
            fixture.display(),
            scratch.path().join("requests.jsonl").display(),
            if fail_once { "--fail-catalog-once" } else { "" },
        ),
    );
    HostConfig {
        program,
        path: std::env::var("PATH").unwrap_or_default(),
    }
}

fn methods(scratch: &Scratch) -> Vec<String> {
    std::fs::read_to_string(scratch.path().join("requests.jsonl"))
        .unwrap_or_default()
        .lines()
        .map(|line| {
            serde_json::from_str::<Value>(line).unwrap()["method"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect()
}

fn ask(session: &DshSession, request: Value) -> Value {
    session
        .request(request, Duration::from_secs(5))
        .expect("local host answers")
}

#[test]
fn a_thinking_level_change_is_reported_to_the_fold() {
    let scratch = Scratch::new("dsh-thinking-level");
    let config = config(&scratch, 0, false);
    let (session, records) = DshSession::start(
        &config,
        1,
        scratch.path(),
        None,
        DSH_WORKSPACE_WRITE.to_owned(),
        None,
    )
    .expect("session opens");

    let answer = ask(&session, json!({ "type": "set_thinking_level", "level": "low" }));
    assert_eq!(answer["success"], true);

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut level = None;
    while Instant::now() < deadline {
        match records.recv_timeout(Duration::from_millis(200)) {
            Ok(record) => {
                if record.value["type"] == json!("thinking_level_changed") {
                    level = Some(record.value["level"].as_str().unwrap_or_default().to_owned());
                    break;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    assert_eq!(level.as_deref(), Some("low"));

    let state = ask(&session, json!({ "type": "get_state" }));
    assert_eq!(state["data"]["thinkingLevel"], "low");
    session.close();
}

#[test]
fn a_first_prompt_does_not_wait_for_the_model_picker_catalog() {
    let scratch = Scratch::new("dsh-first-prompt");
    let config = config(&scratch, 1_200, false);
    let start = Instant::now();
    let (session, _records) = DshSession::start(
        &config,
        1,
        scratch.path(),
        None,
        DSH_WORKSPACE_WRITE.to_owned(),
        None,
    )
    .expect("session opens");
    let state = ask(&session, json!({ "type": "get_state" }));
    assert_eq!(state["data"]["model"]["id"], "fixture-model");
    assert_eq!(state["data"]["thinkingLevel"], "high");
    assert_eq!(
        ask(
            &session,
            json!({ "type": "set_thinking_level", "level": "low" })
        )["success"],
        true
    );
    assert_eq!(
        ask(
            &session,
            json!({ "type": "prompt", "message": "First prompt" })
        )["success"],
        true
    );
    let first_prompt = start.elapsed();
    let before_picker = methods(&scratch);
    println!(
        "first prompt accepted: {first_prompt:?}; catalog delay: 1200ms; methods: {before_picker:?}"
    );
    assert!(
        !before_picker
            .iter()
            .any(|method| method == "session/modelCatalog"),
        "sending a prompt requested every provider's catalog"
    );

    let picker_start = Instant::now();
    let models = ask(&session, json!({ "type": "get_available_models" }));
    println!(
        "explicit model picker catalog: {:?}",
        picker_start.elapsed()
    );
    assert_eq!(models["data"]["models"][0]["name"], "Fixture Model");
    let state = ask(&session, json!({ "type": "get_state" }));
    assert_eq!(state["data"]["model"]["name"], "Fixture Model");
    assert_eq!(
        state["data"]["thinkingLevel"], "low",
        "catalog must not replace the selected effort"
    );
    let levels = ask(&session, json!({ "type": "get_available_thinking_levels" }));
    assert_eq!(levels["data"]["levels"], json!(["low", "high"]));
    assert_eq!(
        methods(&scratch)
            .iter()
            .filter(|method| *method == "session/modelCatalog")
            .count(),
        1,
        "reading efforts immediately after models must reuse that catalog"
    );
    session.close();
}

#[test]
fn initial_model_and_effort_share_one_selection_without_catalog_discovery() {
    let scratch = Scratch::new("dsh-initial-choices");
    let config = config(&scratch, 0, false);
    let (session, records) = DshSession::start(
        &config,
        1,
        scratch.path(),
        None,
        DSH_WORKSPACE_WRITE.to_owned(),
        None,
    )
    .expect("session opens");
    let options: InitialSessionOptions = serde_json::from_value(json!({
        "model": { "provider": "chosen-provider", "id": "chosen-model", "name": "Chosen" },
        "thinkingLevel": "low",
    }))
    .expect("choices");
    let configured = session
        .configure_initial(&options, Duration::from_secs(5))
        .expect("host answers");
    assert_eq!(configured["success"], true);
    let state = ask(&session, json!({ "type": "get_state" }));
    assert_eq!(state["data"]["model"]["provider"], "chosen-provider");
    assert_eq!(state["data"]["model"]["id"], "chosen-model");
    assert_eq!(state["data"]["thinkingLevel"], "low");
    assert!(records.try_iter().any(|record| {
        record.value["command"] == "get_state"
            && record.value["data"]["model"]["id"] == "chosen-model"
            && record.value["data"]["thinkingLevel"] == "low"
    }), "configuration publishes the confirmed state for the daemon's fold");
    assert_eq!(
        ask(&session, json!({ "type": "prompt", "message": "First" }))["success"],
        true,
    );
    let asked = methods(&scratch);
    assert_eq!(asked.iter().filter(|method| *method == "session/selectModel").count(), 1);
    assert!(!asked.iter().any(|method| method == "session/modelCatalog"));
    session.close();
}

#[test]
fn an_initial_effort_uses_the_resumed_route_without_catalog_discovery() {
    let scratch = Scratch::new("dsh-initial-effort");
    let config = config(&scratch, 0, false);
    let (session, _records) = DshSession::start(
        &config,
        1,
        scratch.path(),
        Some("stored-session"),
        DSH_WORKSPACE_WRITE.to_owned(),
        None,
    )
    .expect("stored session opens");
    assert_eq!(session.configure_initial(
        &InitialSessionOptions { model: None, thinking_level: Some("low".to_owned()) },
        Duration::from_secs(5),
    ).expect("effort applied")["success"], true);
    let state = ask(&session, json!({ "type": "get_state" }));
    assert_eq!(state["data"]["sessionId"], "stored-session");
    assert_eq!(state["data"]["model"]["provider"], "fixture");
    assert_eq!(state["data"]["model"]["id"], "fixture-model");
    assert_eq!(state["data"]["thinkingLevel"], "low");
    let asked = methods(&scratch);
    assert_eq!(asked.iter().filter(|method| *method == "session/selectModel").count(), 1);
    assert!(!asked.iter().any(|method| method == "session/modelCatalog" || method == "session/create"));
    session.close();
}

#[test]
fn a_harness_prompt_acknowledgement_keeps_its_admitted_run_identity() {
    let scratch = Scratch::new("dsh-prompt-run-identity");
    let config = config(&scratch, 0, false);
    let (session, records) = DshSession::start(&config, 1, scratch.path(), None,
        DSH_WORKSPACE_WRITE.to_owned(), None).expect("session opens");
    assert_eq!(ask(&session, json!({"type":"prompt", "id":"nexo-submit:t-r1", "message":"hello"}))["success"], true);
    loop {
        let record = records.recv_timeout(Duration::from_secs(5)).expect("prompt response");
        if record.value["command"] == "prompt" {
            assert_eq!(record.value["id"], "nexo-submit:t-r1");
            break;
        }
    }
    session.close();
}

#[test]
fn a_resumed_session_can_send_even_when_the_catalog_is_unavailable() {
    let scratch = Scratch::new("dsh-resume-catalog");
    let config = config(&scratch, 0, true);
    let (session, _records) = DshSession::start(
        &config,
        1,
        scratch.path(),
        Some("stored-session"),
        DSH_WORKSPACE_WRITE.to_owned(),
        None,
    )
    .expect("stored session opens without catalog access");
    assert_eq!(
        ask(&session, json!({ "type": "get_state" }))["data"]["sessionId"],
        "stored-session"
    );
    assert_eq!(
        ask(&session, json!({ "type": "prompt", "message": "Continue" }))["success"],
        true
    );
    assert!(
        !methods(&scratch)
            .iter()
            .any(|method| method == "session/create")
    );

    let failed = ask(&session, json!({ "type": "get_available_thinking_levels" }));
    assert_eq!(
        failed["success"], false,
        "a catalog failure is a read refusal, not a dead transport"
    );
    assert!(
        failed["error"]
            .as_str()
            .unwrap()
            .contains("catalog temporarily unavailable")
    );
    assert!(
        session.is_alive(),
        "a catalog refusal must not retire the session"
    );
    assert_eq!(
        ask(
            &session,
            json!({ "type": "prompt", "message": "Still works" })
        )["success"],
        true
    );
    let retried = ask(&session, json!({ "type": "get_available_thinking_levels" }));
    assert_eq!(retried["data"]["levels"], json!(["low", "high"]));
    session.close();
}
