//! omp's transport against a script that speaks its RPC mode, and one real omp
//! turn when one is installed.

use nexo_core::omp::{OmpConfig, OmpSession};
use nexo_core::runtime::Transport;
use nexo_core::testkit::Scratch;
use nexo_core::bridge::Record;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

/// A program that runs omp's scripted RPC mode. It is a process rather than a
/// struct because the transport's reader, its stdin writer and its process-group
/// teardown are what this exercises.
fn fake(scratch: &Scratch) -> OmpConfig {
    OmpConfig {
        program: repo().join("tests/support/fake-omp"),
        // The fake is a Python script, so the interpreter has to be one the child
        // PATH can reach, exactly as the daemon resolves it.
        path: std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".to_owned()),
        cwd: scratch.path().to_path_buf(),
        work_mode: "always-ask".to_owned(),
        args: Vec::new(),
    }
}

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("the checkout")
}

/// Reads records until one satisfies `done`, and reports what was read.
fn until(records: &Receiver<Record>, done: impl Fn(&Value) -> bool) -> Vec<Value> {
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut seen = Vec::new();
    while Instant::now() < deadline {
        match records.recv_timeout(Duration::from_millis(500)) {
            Ok(record) => {
                let done = done(&record.value);
                seen.push(record.value);
                if done {
                    return seen;
                }
            }
            Err(_) => continue,
        }
    }
    panic!("the scripted turn never ended: {seen:?}");
}

#[test]
fn a_settled_session_arrives_as_a_settled_turn() {
    let scratch = Scratch::new("omp-settle");
    let (session, records) = OmpSession::start(&fake(&scratch), 1).expect("start");

    let answer = session
        .request(
            json!({ "type": "prompt", "message": "Hello" }),
            Duration::from_secs(10),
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
    assert_eq!(kinds.last(), Some(&"agent_settled"), "{kinds:?}");
    // omp's own word never reaches the fold: a consumer that settled on
    // `agent_settled` is the only one there is.
    assert!(
        !kinds.contains(&"session_settled"),
        "the transport let omp's wording through: {kinds:?}"
    );

    let echo = seen
        .iter()
        .find(|record| {
            record["type"] == json!("message_end") && record["message"]["role"] == json!("user")
        })
        .expect("the prompt echo is the row");
    assert_eq!(echo["message"]["content"], json!("Hello"));

    session.close();
    session.join();
}

#[test]
fn the_commands_are_the_ones_omp_pushes() {
    let scratch = Scratch::new("omp-commands");
    let (session, _records) = OmpSession::start(&fake(&scratch), 1).expect("start");
    // omp pushes its catalog once it is up, so the list is read after the reader
    // has had the record rather than before it starts.
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut names: Vec<String> = Vec::new();
    while Instant::now() < deadline && names.is_empty() {
        names = session.commands().into_iter().map(|command| command.name).collect();
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(names, vec!["compact".to_owned(), "slow".to_owned()]);

    session.close();
    session.join();
}

#[test]
fn a_queue_is_cleared_with_the_records_omp_has() {
    let scratch = Scratch::new("omp-queue");
    let (session, _records) = OmpSession::start(&fake(&scratch), 1).expect("start");

    session
        .request(
            json!({ "type": "steer", "message": "into the turn" }),
            Duration::from_secs(5),
        )
        .expect("steer");
    session
        .request(
            json!({ "type": "follow_up", "message": "after it" }),
            Duration::from_secs(5),
        )
        .expect("follow up");

    // The daemon only knows `clear_queue`; omp answers it by removing the two
    // entries it reported.
    let answer = session
        .request(json!({ "type": "clear_queue" }), Duration::from_secs(5))
        .expect("clear");
    assert_eq!(answer["success"], json!(true), "{answer}");

    let state = session
        .request(json!({ "type": "get_state" }), Duration::from_secs(5))
        .expect("state");
    assert_eq!(state["data"]["queuedMessages"]["steering"], json!([]));
    assert_eq!(state["data"]["queuedMessages"]["followUp"], json!([]));

    session.close();
    session.join();
}

#[test]
#[ignore = "needs an installed omp with a working profile, and runs one model turn"]
fn a_real_omp_turn_settles_the_thread() {
    let Some(program) = which("omp") else {
        panic!("omp is not installed");
    };
    let scratch = Scratch::new("omp-real");
    let config = OmpConfig {
        program,
        path: std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".to_owned()),
        cwd: scratch.path().to_path_buf(),
        work_mode: "yolo".to_owned(),
        args: Vec::new(),
    };
    let (session, records) = OmpSession::start(&config, 1).expect("start");
    let state = session
        .request(json!({ "type": "get_state" }), Duration::from_secs(30))
        .expect("state");
    assert!(
        state["data"]["sessionFile"].as_str().is_some_and(|file| !file.is_empty()),
        "{state}"
    );
    session
        .request(
            json!({ "type": "prompt", "message": "Reply with the single word OK." }),
            Duration::from_secs(30),
        )
        .expect("prompt");
    let seen = until(&records, |record| record["type"] == json!("agent_settled"));
    assert!(seen.iter().any(|record| record["type"] == json!("message_end")));
    session.close();
    session.join();
}

fn which(program: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|directory| directory.join(program))
        .find(|candidate| candidate.is_file())
}
