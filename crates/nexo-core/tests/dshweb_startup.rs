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
            .any(|method| method == "models/catalog"),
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
            .filter(|method| *method == "models/catalog")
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
    assert!(!asked.iter().any(|method| method == "models/catalog"));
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
    assert!(!asked.iter().any(|method| method == "models/catalog" || method == "session/create"));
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

#[test]
fn a_user_question_is_shown_and_answered_in_the_hosts_shape() {
    let scratch = Scratch::new("dsh-user-question");
    let fixture =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/dshweb-host.py");
    let answers = scratch.path().join("answers.jsonl");
    let program = scratch.write(
        "dsh-ask",
        &format!(
            "#!/bin/sh\nexec python3 '{}' --requests '{}' --ask-question --answer-file '{}'\n",
            fixture.display(),
            scratch.path().join("requests.jsonl").display(),
            answers.display(),
        ),
    );
    let config = HostConfig {
        program,
        path: std::env::var("PATH").unwrap_or_default(),
    };
    let (session, records) = DshSession::start(
        &config,
        1,
        scratch.path(),
        None,
        DSH_WORKSPACE_WRITE.to_owned(),
        None,
    )
    .expect("session opens");

    let deadline = Instant::now() + Duration::from_secs(5);
    let dialog = loop {
        match records.recv_timeout(Duration::from_millis(200)) {
            Ok(record) if record.value["type"] == json!("extension_ui_request") => {
                break record.value;
            }
            Ok(_) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(error) => panic!("no question dialog: {error}"),
        }
        assert!(Instant::now() < deadline, "the question dialog never reached the fold");
    };
    assert_eq!(dialog["method"], json!("ask"));
    assert_eq!(dialog["title"], json!("DeepSeek Harness is asking"));
    let questions = dialog["questions"].as_array().expect("questions");
    assert_eq!(questions.len(), 3);
    assert_eq!(
        questions[0]["options"][0],
        json!({ "label": "Fast", "description": "Smaller change." })
    );
    assert_eq!(questions[1]["multiSelect"], json!(true));
    assert_eq!(questions[2]["kind"], json!("text"));

    let value = json!({
        "answers": [
            { "id": "choice", "answer": "Thorough" },
            { "id": "extras", "answer": "Tests, Docs" },
            { "id": "note", "answer": "Use the fast path" }
        ]
    })
    .to_string();
    session
        .write(json!({
            "type": "extension_ui_response",
            "id": dialog["id"],
            "value": value,
        }))
        .expect("the answer reaches the host");

    let deadline = Instant::now() + Duration::from_secs(5);
    let answer = loop {
        if let Ok(text) = std::fs::read_to_string(&answers)
            && let Some(line) = text.lines().next()
        {
            break serde_json::from_str::<Value>(line).expect("the recorded answer");
        }
        assert!(Instant::now() < deadline, "the host never received the answer");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(answer["clientId"], json!("fixture-client"));
    assert_eq!(answer["eventId"], json!("fixture-question-1"));
    assert_eq!(answer["outcome"]["kind"], json!("result"));
    assert_eq!(
        answer["outcome"]["value"]["answers"],
        json!([
            { "id": "choice", "selected": ["Thorough"] },
            { "id": "extras", "selected": ["Tests", "Docs"] },
            { "id": "note", "selected": [], "custom": "Use the fast path" }
        ])
    );
    session.close();
}

#[test]
fn a_withdrawn_user_question_clears_the_dialog_it_showed() {
    let scratch = Scratch::new("dsh-user-question-cancel");
    let fixture =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/dshweb-host.py");
    let program = scratch.write(
        "dsh-ask-cancel",
        &format!(
            "#!/bin/sh\nexec python3 '{}' --requests '{}' --ask-question --cancel-question\n",
            fixture.display(),
            scratch.path().join("requests.jsonl").display(),
        ),
    );
    let config = HostConfig {
        program,
        path: std::env::var("PATH").unwrap_or_default(),
    };
    let (session, records) = DshSession::start(
        &config,
        1,
        scratch.path(),
        None,
        DSH_WORKSPACE_WRITE.to_owned(),
        None,
    )
    .expect("session opens");

    let deadline = Instant::now() + Duration::from_secs(5);
    let dialog = loop {
        match records.recv_timeout(Duration::from_millis(200)) {
            Ok(record) if record.value["type"] == json!("extension_ui_request") => {
                break record.value;
            }
            Ok(_) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(error) => panic!("no question dialog: {error}"),
        }
        assert!(Instant::now() < deadline, "the question dialog never reached the fold");
    };
    let dialog_id = dialog["id"].as_str().expect("a dialog id").to_owned();

    let deadline = Instant::now() + Duration::from_secs(5);
    let cleared = loop {
        match records.recv_timeout(Duration::from_millis(200)) {
            Ok(record)
                if record.value["type"] == json!("extension_ui_response")
                    && record.value["cancelled"] == json!(true) =>
            {
                break record.value;
            }
            Ok(_) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(error) => panic!("no cancellation record: {error}"),
        }
        assert!(Instant::now() < deadline, "the withdrawn question stayed on screen");
    };
    assert_eq!(cleared["id"], json!(dialog_id));

    let refused = ask(
        &session,
        json!({
            "type": "extension_ui_response",
            "id": dialog_id,
            "cancelled": true,
        }),
    );
    assert_eq!(refused["success"], json!(false));
    session.close();
}

#[test]
fn offer_recovers_when_a_reused_idle_harness_host_rejects_auth() {
    let scratch = Scratch::new("dsh-offer-recovery");
    let counter = scratch.path().join("boots");
    // Boot #1 answers one offer cleanly, then rejects the next `models/catalog`
    // with HTTP 401 while the mux socket's 2 s read tick still keeps it alive
    // in the weak pool. `dshweb::offer` must retire the stale idle host, boot
    // #2, and return its catalog.
    let program = scratch.write(
        "dsh-stale-auth",
        &format!(
            r#"#!/usr/bin/env python3
import base64, hashlib, http.server, json, os, socketserver, sys, threading

counter_path = {counter:?}
boot = 1
if os.path.exists(counter_path):
    boot = int(open(counter_path).read().strip() or "0") + 1
open(counter_path, "w").write(str(boot))

state = {{"catalog_calls": 0}}
lock = threading.Lock()

class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, fmt, *args):
        pass
    def do_GET(self):
        if self.path.startswith("/?token="):
            self.send_response(303)
            self.send_header("Set-Cookie", f"dsh-auth-test=boot-{{boot}}; Path=/")
            self.send_header("Location", "/")
            self.send_header("Content-Length", "0")
            self.send_header("Connection", "close")
            self.end_headers()
            return
        if self.path == "/api/remote.mux":
            key = self.headers.get("Sec-WebSocket-Key", "")
            accept = base64.b64encode(
                hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
            ).decode()
            self.wfile.write((
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {{accept}}\r\n\r\n"
            ).encode())
            self.wfile.flush()
            try:
                while self.rfile.read(1):
                    pass
            except Exception:
                pass
            return
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()
    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        _ = self.rfile.read(length)
        method = self.path[len("/api/"):]
        if method == "models/catalog":
            with lock:
                state["catalog_calls"] += 1
                call_num = state["catalog_calls"]
            if boot == 1 and call_num >= 2:
                body = b"Unauthorized"
                self.send_response(401)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(body)
                return
            value = {{
                "groups": [{{
                    "id": "fixture",
                    "models": [{{
                        "id": f"dsh-boot-{{boot}}",
                        "name": f"DSH Boot {{boot}}",
                        "reasoning": {{"efforts": [{{"id": "low"}}, {{"id": "high"}}]}},
                    }}],
                }}]
            }}
        elif method == "agentPresets/list":
            value = {{"presets": [{{"id": "standard", "name": "Standard", "isDefault": True}}]}}
        else:
            value = {{}}
        body = json.dumps({{"result": {{"ok": True, "value": value}}}}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

srv = Server(("127.0.0.1", 0), Handler)
port = srv.server_address[1]
print(f"dsh web: http://127.0.0.1:{{port}}/?token=tok-{{boot}}", flush=True)
srv.serve_forever()
"#,
            counter = counter.to_string_lossy(),
        ),
    );
    let config = HostConfig {
        program,
        path: std::env::var("PATH").unwrap_or_default(),
    };
    let first = nexo_core::dshweb::offer(&config).expect("first offer");
    assert_eq!(first.models[0]["id"], json!("dsh-boot-1"));

    // Immediately call offer() again while boot #1 is still held alive by the
    // mux thread's 2 s tick: boot #1 returns 401, and offer() must recycle the
    // stale idle host and return boot #2's catalog.
    let second = nexo_core::dshweb::offer(&config).expect("recovered offer");
    assert_eq!(second.models[0]["id"], json!("dsh-boot-2"));
    assert_eq!(std::fs::read_to_string(&counter).unwrap().trim(), "2");
}
