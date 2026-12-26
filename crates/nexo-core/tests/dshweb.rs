//! The web host, against the real thing.
//!
//! These tests need an installed DeepSeek Harness with a working profile, so they
//! are `#[ignore]`d: they are the check a person runs after touching the host, the
//! handshake or the translation, and the unit tests beside the code cover the rest.
//!
//! ```sh
//! cargo test -p nexo-core --test dshweb -- --ignored --nocapture
//! ```
//!
//! The turn test costs a model call on whatever route the profile configures, and
//! deletes nothing: a session is a record in the harness's own store, and this
//! daemon never wrote it.

use nexo_core::dshweb::host::HostConfig;
use nexo_core::dshweb::DshSession;
use nexo_core::runtime::Transport;
use nexo_proto::entities::DSH_WORKSPACE_WRITE;
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

fn config() -> HostConfig {
    let program = std::env::var("DSH_BINARY").unwrap_or_else(|_| "dsh".to_owned());
    HostConfig {
        program: program.into(),
        path: std::env::var("PATH").unwrap_or_default(),
        args: Vec::new(),
    }
}

fn open() -> (DshSession, std::sync::mpsc::Receiver<nexo_core::bridge::Record>) {
    DshSession::start(
        &config(),
        1,
        Path::new("/tmp"),
        None,
        DSH_WORKSPACE_WRITE.to_owned(),
        None,
    )
    .expect("the harness host")
}

fn ask(session: &DshSession, record: Value) -> Value {
    session
        .request(record, Duration::from_secs(30))
        .expect("an answer")
}

#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn two_callers_share_one_host_instead_of_booting_two() {
    // Opening the picker for a draft asks for a composer's routes and for its
    // compositions at once, and both are reads of the same host. A boot is seconds
    // and a second host would write the harness's own session store beside the
    // first, so the pool answers both from one process.
    let config = config();
    let (first, second) = std::thread::scope(|scope| {
        let one = scope.spawn(|| nexo_core::dshweb::host::acquire(&config).expect("a host"));
        let other = scope.spawn(|| nexo_core::dshweb::host::acquire(&config).expect("a host"));
        (one.join().expect("first"), other.join().expect("second"))
    });
    assert!(
        std::sync::Arc::ptr_eq(&first, &second),
        "two callers were handed two hosts"
    );
}

#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn a_session_reports_its_identity_and_its_catalog() {
    let (session, _records) = open();
    let state = ask(&session, json!({ "type": "get_state" }));
    assert_eq!(state["success"], json!(true));
    assert!(
        state["data"]["sessionId"].as_str().is_some_and(|id| !id.is_empty()),
        "{state}"
    );

    let models = ask(&session, json!({ "type": "get_available_models" }));
    let rows = models["data"]["models"].as_array().expect("model rows");
    assert!(!rows.is_empty(), "the profile's catalog is empty: {models}");
    assert!(
        rows.iter().all(|row| row["provider"].as_str().is_some_and(|p| !p.is_empty())),
        "{models}"
    );
}

#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn a_turn_streams_and_settles() {
    let (session, records) = open();
    let answer = ask(&session, json!({ "type": "prompt", "message": "Reply with exactly: OK" }));
    assert_eq!(answer["success"], json!(true), "{answer}");

    let deadline = Instant::now() + Duration::from_secs(120);
    let mut saw_start = false;
    let mut saw_text = false;
    let mut saw_message = false;
    while Instant::now() < deadline {
        let Ok(record) = records.recv_timeout(Duration::from_millis(500)) else {
            continue;
        };
        match record.value["type"].as_str().unwrap_or("") {
            "agent_start" => saw_start = true,
            "message_update" => saw_text = true,
            "message_end" => saw_message = true,
            "agent_settled" => {
                assert!(saw_start && saw_text && saw_message, "a turn is not just its end");
                return;
            }
            "agent_failed" => panic!("the turn failed: {}", record.value),
            _ => {}
        }
    }
    panic!("the turn never settled");
}

/// A session created with a preset is composed from it, and says so.
///
/// The composition is the host's: `session/create` is told the preset, and the
/// `agentPreset` projection is where the session's own record of it lives. Asking
/// the transport is therefore a check of both — that the id travelled, and that the
/// picker would show what the session runs.
#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn a_fresh_session_is_composed_from_the_preset_it_names() {
    let (session, _records) = DshSession::start(
        &config(),
        1,
        Path::new("/tmp"),
        None,
        DSH_WORKSPACE_WRITE.to_owned(),
        Some("ptc"),
    )
    .expect("the session");
    let answer = ask(&session, json!({ "type": "available_agent_presets" }));
    assert_eq!(answer["success"], json!(true), "{answer}");
    assert_eq!(answer["data"]["selected"], json!("ptc"), "{answer}");
    let roster = answer["data"]["presets"].as_array().expect("preset rows");
    assert!(
        roster.iter().any(|row| row["id"] == json!("standard") && row["isDefault"] == json!(true)),
        "{answer}"
    );
}

/// A prompt's images reach the host as images.
///
/// The host reads a prompt's raster parts itself — the base64, the declared type —
/// and refuses what it cannot take, so an accepted prompt with an image is proof
/// the image arrived rather than being dropped on the way. What the turn then
/// does with it is the model's business.
#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn a_prompt_carries_its_images() {
    let (session, _records) = open();
    // One green pixel: the smallest thing the host will admit.
    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
    let answer = ask(
        &session,
        json!({
            "type": "prompt",
            "message": "What colour is this pixel? One word.",
            "images": [{ "type": "image", "data": PNG, "mimeType": "image/png" }],
        }),
    );
    assert_eq!(answer["success"], json!(true), "{answer}");

    // And the type is carried, not assumed: a part the host has no use for is
    // refused here rather than at the model.
    let refused = session.request(
        json!({
            "type": "prompt",
            "message": "And this one?",
            "images": [{ "type": "image", "data": PNG, "mimeType": "image/tiff" }],
        }),
        Duration::from_secs(30),
    );
    assert!(
        refused.is_err(),
        "a type the host does not take is refused: {refused:?}"
    );
}

#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn a_work_mode_switch_is_the_hosts_own_preset() {
    let (session, _records) = open();

    // The catalog is the host's, and it is what the picker offers.
    let modes = session.work_modes();
    let ids: Vec<&str> = modes.iter().map(|mode| mode.id.as_str()).collect();
    println!("work modes: {ids:?}");
    assert!(ids.contains(&"workspace-write"), "{ids:?}");

    let answer = ask(&session, json!({ "type": "set_work_mode", "mode": "danger-full-access" }));
    assert_eq!(answer["success"], json!(true), "{answer}");

    // An id the host does not offer is refused rather than stored as a promise
    // nothing keeps.
    let refused = ask(&session, json!({ "type": "set_work_mode", "mode": "autoAcceptEdits" }));
    assert_eq!(refused["success"], json!(false), "{refused}");
}

#[test]
#[ignore = "needs an installed DeepSeek Harness; provoking a permission ask is model-dependent"]
fn a_write_outside_the_workspace_asks_and_the_answer_lets_it_run() {
    let (session, records) = open();
    let answer = ask(
        &session,
        json!({
            "type": "prompt",
            "message": "Use the bash tool to write the word hi to /tmp/nexo-approval-probe.txt, then reply done.",
        }),
    );
    assert_eq!(answer["success"], json!(true), "{answer}");

    let deadline = Instant::now() + Duration::from_secs(120);
    let mut answered = false;
    while Instant::now() < deadline {
        let Ok(record) = records.recv_timeout(Duration::from_millis(500)) else {
            continue;
        };
        match record.value["type"].as_str().unwrap_or("") {
            "extension_ui_request" => {
                println!("asked: {}", record.value);
                let dialog_id = record.value["id"].as_str().unwrap_or_default().to_owned();
                session
                    .write(json!({
                        "type": "extension_ui_response",
                        "id": dialog_id,
                        "value": nexo_core::dshweb::ALLOW_LABEL,
                    }))
                    .expect("the answer reaches the host");
                answered = true;
            }
            "agent_settled" => {
                println!("settled after asking: {answered}");
                return;
            }
            "agent_failed" => panic!("the turn failed: {}", record.value),
            _ => {}
        }
    }
    panic!("the turn never settled");
}

#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn a_mode_switch_after_a_turn_answers() {
    let (session, records) = open();
    ask(&session, json!({ "type": "prompt", "message": "Reply with exactly: OK" }));
    let deadline = Instant::now() + Duration::from_secs(120);
    while Instant::now() < deadline {
        let Ok(record) = records.recv_timeout(Duration::from_millis(500)) else {
            continue;
        };
        if record.value["type"] == json!("agent_settled") {
            break;
        }
    }
    let started = Instant::now();
    let answer = session
        .request(
            json!({ "type": "set_work_mode", "mode": "danger-full-access" }),
            Duration::from_secs(30),
        )
        .expect("an answer");
    println!("switch took {:?}: {answer}", started.elapsed());
    assert_eq!(answer["success"], json!(true), "{answer}");
}

#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn a_slash_command_runs_through_the_host_and_says_what_it_did() {
    let (session, records) = open();
    // The host advertises its commands, and the catalog is what decides whether a
    // line is a command at all.
    let known = session.work_modes();
    assert!(!known.is_empty(), "the host has presets");
    // The composer's list is the transport's own catalog, which `Transport` exposes
    // for both agents.
    let commands = session.commands();
    let names: Vec<&str> = commands.iter().map(|command| command.name.as_str()).collect();
    println!("commands: {names:?}");
    assert!(names.contains(&"permission"), "{names:?}");

    let answer = ask(
        &session,
        json!({ "type": "prompt", "message": "/permission read-only" }),
    );
    assert_eq!(answer["data"]["disposition"], json!("handled"), "{answer}");

    let deadline = Instant::now() + Duration::from_secs(20);
    let mut said = String::new();
    while Instant::now() < deadline {
        let Ok(record) = records.recv_timeout(Duration::from_millis(300)) else {
            continue;
        };
        if record.value["type"] == json!("message_end")
            && record.value["message"]["role"] == json!("assistant")
        {
            said = record.value["message"]["content"]
                .as_array()
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter_map(|block| block.get("text").and_then(|text| text.as_str()))
                        .collect::<Vec<&str>>()
                        .join("")
                })
                .unwrap_or_default();
            break;
        }
    }
    println!("command said: {said}");
    assert!(said.contains("read-only"), "the command's output is a row: {said:?}");
}

#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn the_job_roster_stream_is_accepted() {
    let (session, records) = open();
    // Opening a stream is asynchronous: a refused endpoint answers with an error on
    // the stream rather than failing the call, so the check is that no error came.
    ask(&session, json!({ "type": "prompt", "message": "Reply with exactly: OK" }));

    let deadline = Instant::now() + Duration::from_secs(120);
    while Instant::now() < deadline {
        let Ok(record) = records.recv_timeout(Duration::from_millis(300)) else {
            continue;
        };
        match record.value["type"].as_str().unwrap_or("") {
            "bridge_error" => panic!("the host refused a stream: {}", record.value),
            "agent_settled" | "agent_failed" => return,
            _ => {}
        }
    }
    panic!("the turn never settled");
}

#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn a_background_job_is_listed_and_can_be_stopped() {
    let (session, records) = open();
    let answer = ask(
        &session,
        json!({
            "type": "prompt",
            "message": "Start `for i in 1 2 3 4 5; do echo tick-$i; sleep 1; done` as a background job with the bash tool, then tell me its job id. Do not wait for it.",
        }),
    );
    assert_eq!(answer["success"], json!(true), "{answer}");

    // Whether the model starts one is its business; what this checks is that a job
    // the host lists reaches the fold as a row, and that stopping it is accepted.
    let deadline = Instant::now() + Duration::from_secs(120);
    let mut job_id = None;
    while Instant::now() < deadline {
        let Ok(record) = records.recv_timeout(Duration::from_millis(300)) else {
            continue;
        };
        match record.value["type"].as_str().unwrap_or("") {
            "job_update" => {
                job_id = record.value["id"].as_str().map(str::to_owned);
                break;
            }
            "agent_settled" | "agent_failed" => break,
            "bridge_error" => panic!("the host refused a stream: {}", record.value),
            _ => {}
        }
    }
    match job_id {
        Some(job_id) => {
            // Its output stream fills the tail the roster does not carry.
            let deadline = Instant::now() + Duration::from_secs(30);
            let mut said = String::new();
            while Instant::now() < deadline {
                let Ok(record) = records.recv_timeout(Duration::from_millis(300)) else {
                    continue;
                };
                if record.value["type"] == json!("job_update")
                    && record.value["id"] == json!(job_id)
                    && record.value["output"].as_str().is_some_and(|text| !text.is_empty())
                {
                    said = record.value["output"].as_str().unwrap_or_default().to_owned();
                    break;
                }
            }
            println!("job output: {said:?}");
            // The panel's read: more of it than the row carries, by id.
            let log = session.job_output(&job_id).unwrap_or_default();
            println!("job log: {:?}", log.chars().take(80).collect::<String>());
            assert!(log.contains("tick-"), "the log keeps what the row tails: {log:?}");

            let killed = ask(&session, json!({ "type": "kill_job", "jobId": job_id }));
            println!("kill: {killed}");
            assert_eq!(killed["success"], json!(true), "{killed}");
        }
        None => println!("the model started no background job in this run"),
    }
}

#[test]
#[ignore = "needs an installed DeepSeek Harness with at least one stored session"]
fn a_stored_conversation_can_be_listed_and_resumed() {
    let sessions = nexo_core::dshweb::list_sessions(&config()).expect("the host's sessions");
    println!("stored sessions: {}", sessions.len());
    let Some(first) = sessions.first() else {
        println!("this harness holds no conversations yet");
        return;
    };
    let id = first["sessionId"].as_str().expect("a session id");
    assert!(!first["title"].as_str().unwrap_or_default().is_empty());

    // Starting a thread on a stored conversation adopts that exact one, which is
    // what resuming from the picker means.
    let (session, _records) = DshSession::start(
        &config(),
        2,
        Path::new(first["cwd"].as_str().expect("a cwd")),
        Some(id),
        DSH_WORKSPACE_WRITE.to_owned(),
        None,
    )
    .expect("the session");
    let state = ask(&session, json!({ "type": "get_state" }));
    assert_eq!(state["data"]["sessionId"], json!(id), "{state}");
}

#[test]
#[ignore = "needs an installed DeepSeek Harness; reads the host's credential state"]
fn the_hosts_credential_references_are_listed_without_their_values() {
    let credentials = nexo_core::dshweb::credentials(&config()).expect("credential rows");
    for row in &credentials {
        println!(
            "{} ({}) configured={} writable={}",
            row["reference"].as_str().unwrap_or_default(),
            row["provider"].as_str().unwrap_or_default(),
            row["configured"].as_bool().unwrap_or(false),
            row["writable"].as_bool().unwrap_or(false),
        );
        // A reference is a name; nothing here may carry a stored value.
        assert!(row.get("value").is_none());
        assert!(row.get("secret").is_none());
    }
}

#[test]
#[ignore = "writes one throwaway reference into the host's credential store, then removes it"]
fn a_credential_can_be_stored_and_removed() {
    const REFERENCE: &str = "NEXO_SMOKE_TEST_KEY";
    let config = config();
    let host = nexo_core::dshweb::host::acquire(&config).expect("host");
    let described = host
        .rpc("credentials/describe", json!({ "refs": [REFERENCE] }))
        .expect("describe");
    if described[REFERENCE]["writable"].as_bool() != Some(true) {
        println!("this provider does not write {REFERENCE}; nothing to check");
        return;
    }

    nexo_core::dshweb::set_credential(&config, REFERENCE, "nexo-smoke-value").expect("set");
    let after = host
        .rpc("credentials/describe", json!({ "refs": [REFERENCE] }))
        .expect("describe");
    assert_eq!(after[REFERENCE]["configured"], json!(true));
    // The value itself never comes back.
    assert!(after[REFERENCE].get("value").is_none());

    nexo_core::dshweb::clear_credential(&config, REFERENCE).expect("unset");
    let cleared = host
        .rpc("credentials/describe", json!({ "refs": [REFERENCE] }))
        .expect("describe");
    assert_eq!(cleared[REFERENCE]["configured"], json!(false));
}

#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn a_conversation_can_be_forked_into_another_session() {
    let (session, records) = open();
    ask(&session, json!({ "type": "prompt", "message": "Reply with exactly: OK" }));
    // A fork cuts at a completed turn, so the turn has to be over first.
    let deadline = Instant::now() + Duration::from_secs(120);
    while Instant::now() < deadline {
        let Ok(record) = records.recv_timeout(Duration::from_millis(500)) else {
            continue;
        };
        if matches!(
            record.value["type"].as_str(),
            Some("agent_settled") | Some("agent_failed")
        ) {
            break;
        }
    }
    let source = ask(&session, json!({ "type": "get_state" }))["data"]["sessionId"]
        .as_str()
        .expect("a session id")
        .to_owned();

    let forked = ask(&session, json!({ "type": "fork_session" }));
    assert_eq!(forked["success"], json!(true), "{forked}");
    let branch = forked["data"]["sessionId"]
        .as_str()
        .expect("the branch's id");
    assert_ne!(branch, source, "a fork is a session of its own");

    // The branch is a session the host can be asked about, which is what a thread
    // started on it does.
    let (branch_session, _records) = DshSession::start(
        &config(),
        3,
        Path::new("/tmp"),
        Some(branch),
        DSH_WORKSPACE_WRITE.to_owned(),
        None,
    )
    .expect("the branch");
    let state = ask(&branch_session, json!({ "type": "get_state" }));
    assert_eq!(state["data"]["sessionId"], json!(branch), "{state}");
}

/// The presets a session can be composed from, and the selection of one.
///
/// A preset is the session's whole composition (`standard`, `ptc`, `minimal`, …),
/// not its permission mode: `ptc` runs tools through `run_code` programs. The host
/// addresses an agent by the session id its replies carry, and a selection is only
/// accepted before the first turn.
#[test]
#[ignore = "needs an installed DeepSeek Harness with a working profile"]
fn a_session_lists_and_selects_an_agent_preset() {
    let (session, _records) = open();
    let host = nexo_core::dshweb::host::acquire(&config()).expect("the host");
    let roster = host.rpc("agentPresets/list", json!({})).expect("a roster");
    let presets = roster["presets"].as_array().expect("preset rows");
    assert!(!presets.is_empty(), "the profile names no preset: {roster}");
    assert!(
        presets.iter().any(|row| row["isDefault"] == json!(true)),
        "no preset composes a session that names none: {roster}"
    );
    let Some(ptc) = presets.iter().find(|row| row["id"] == json!("ptc")) else {
        return;
    };
    assert_eq!(ptc["isDefault"], json!(false));
    let state = ask(&session, json!({ "type": "get_state" }));
    let session_id = state["data"]["sessionId"].as_str().expect("an id").to_owned();
    let chosen = host
        .rpc(
            "agentPresets/select",
            json!({ "agentId": session_id, "agentPreset": "ptc" }),
        )
        .expect("a selection");
    assert_eq!(chosen, json!("ptc"));
}
