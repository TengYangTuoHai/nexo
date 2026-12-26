use nexo_core::bridge::Record;
use nexo_core::ei::{EiConfig, EiSession};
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

fn fake(scratch: &Scratch) -> EiConfig {
    EiConfig {
        program: repo().join("tests/support/fake-ei"),
        path: std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".to_owned()),
        cwd: scratch.path().to_path_buf(),
        settings_file: scratch.path().join("settings.json"),
        no_session: false,
        args: Vec::new(),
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
    panic!("the scripted turn never ended: {seen:?}");
}

#[test]
fn a_turn_streams_and_settles_in_the_daemons_vocabulary() {
    let scratch = Scratch::new("ei-settle");
    let (session, records) = EiSession::start(&fake(&scratch), 1).expect("start");
    let answer = session
        .request(
            json!({"type":"prompt","message":"Hello"}),
            Duration::from_secs(10),
        )
        .expect("prompt");
    assert_eq!(answer["success"], json!(true));
    let seen = until(&records, |record| record["type"] == json!("agent_settled"));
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
            .any(|record| record["type"] == json!("message_end"))
    );
    assert_eq!(seen.last().unwrap()["type"], json!("agent_settled"));
    let state = session
        .request(json!({"type":"get_state"}), Duration::from_secs(5))
        .unwrap();
    assert!(
        state["data"]["sessionFile"]
            .as_str()
            .is_some_and(|file| !file.is_empty())
    );
    session.close();
    session.join();
}

#[test]
fn ei_commands_are_read_from_its_rpc_catalog() {
    let scratch = Scratch::new("ei-commands");
    let (session, _records) = EiSession::start(&fake(&scratch), 1).expect("start");
    session
        .request(json!({"type":"get_commands"}), Duration::from_secs(5))
        .unwrap();
    let names: Vec<String> = session
        .commands()
        .into_iter()
        .map(|command| command.name)
        .collect();
    assert_eq!(names, vec!["compact".to_owned(), "review".to_owned()]);
    session.close();
    session.join();
}

#[test]
fn a_failed_turn_keeps_the_error_that_settles_it() {
    let scratch = Scratch::new("ei-failure");
    let (session, records) = EiSession::start(&fake(&scratch), 1).expect("start");
    session
        .request(
            json!({"type":"prompt","message":"fail"}),
            Duration::from_secs(10),
        )
        .unwrap();
    let seen = until(&records, |record| record["type"] == json!("agent_settled"));
    let end = seen
        .iter()
        .rev()
        .find(|record| record["type"] == json!("message_end"))
        .unwrap();
    assert_eq!(end["message"]["stopReason"], json!("error"));
    session.close();
    session.join();
}

#[test]
fn abort_reports_whether_a_turn_was_running() {
    let scratch = Scratch::new("ei-abort");
    let (session, _records) = EiSession::start(&fake(&scratch), 1).expect("start");
    let answer = session
        .request(json!({"type":"abort"}), Duration::from_secs(5))
        .unwrap();
    assert_eq!(answer["aborted"], json!(false));
    session.close();
    session.join();
}

#[test]
fn no_session_catalog_mode_writes_no_settings_or_transcript() {
    let scratch = Scratch::new("ei-no-session");
    let mut config = fake(&scratch);
    config.no_session = true;
    let (session, _records) = EiSession::start(&config, 1).expect("start");
    let models = session
        .request(
            json!({"type":"get_available_models"}),
            Duration::from_secs(5),
        )
        .unwrap();
    assert_eq!(
        models["data"]["models"][0]["thinkingLevels"],
        json!(["off", "low", "high"])
    );
    session.close();
    session.join();
    assert!(!scratch.path().join("session-ei.jsonl").exists());
    drop(session);
    assert!(!scratch.path().join("settings.json").exists());
}

#[test]
fn job_status_is_a_job_record_and_stop_uses_eis_name() {
    let scratch = Scratch::new("ei-jobs");
    let (session, records) = EiSession::start(&fake(&scratch), 1).expect("start");
    session
        .request(
            json!({"type":"prompt","message":"job"}),
            Duration::from_secs(10),
        )
        .unwrap();
    let seen = until(&records, |record| record["type"] == json!("agent_settled"));
    let job = seen
        .iter()
        .find(|record| record["type"] == json!("job_update"))
        .unwrap();
    assert_eq!(job["id"], json!("job-1"));
    assert_eq!(job["status"], json!("completed"));
    let stopped = session
        .request(
            json!({"type":"kill_job","jobId":"job-1"}),
            Duration::from_secs(5),
        )
        .unwrap();
    assert_eq!(stopped["success"], json!(true));
    session.close();
    session.join();
}

#[test]
fn usage_comes_from_eis_session_stats() {
    let scratch = Scratch::new("ei-usage");
    let (session, records) = EiSession::start(&fake(&scratch), 1).expect("start");
    let answer = session
        .request(json!({"type":"get_session_stats"}), Duration::from_secs(5))
        .unwrap();
    assert_eq!(answer["data"]["contextUsage"]["tokens"], json!(18));
    let seen = until(&records, |record| record["type"] == json!("usage_update"));
    assert!(seen.iter().any(|record| record["contextUsed"] == json!(18)));
    session.close();
    session.join();
}

#[test]
#[ignore = "needs an installed ei with a working profile"]
fn a_real_ei_turn_settles_the_thread() {
    let program = std::env::var("EI_BINARY").unwrap_or_else(|_| "ei".to_owned());
    let scratch = Scratch::new("ei-real");
    let config = EiConfig {
        program: program.into(),
        path: std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".to_owned()),
        cwd: scratch.path().to_path_buf(),
        settings_file: scratch.path().join("settings.json"),
        no_session: false,
        args: Vec::new(),
    };
    let (session, records) = EiSession::start(&config, 1).expect("start");
    session
        .request(
            json!({"type":"prompt","message":"Reply with the single word OK."}),
            Duration::from_secs(30),
        )
        .unwrap();
    until(&records, |record| record["type"] == json!("agent_settled"));
    session.close();
    session.join();
}
