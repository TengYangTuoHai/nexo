//! The bridge: one Pi process, read and written by the daemon.
//!
//! Everything here runs against the fake Pi in `common`, so the behaviours under
//! test are produced on cue and no model or network is involved.

use nexo_core::testkit::{Scratch, child_pid_in, fake_pi, process_alive, wait_until};
use nexo_core::bridge::{Bridge, BridgeConfig, BridgeError, MAX_BUFFERED_RECORDS, STDERR_TAIL_BYTES};
use serde_json::json;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::time::Duration;

fn config(scratch: &Scratch, program: PathBuf) -> BridgeConfig {
    BridgeConfig {
        program,
        path: "/bin:/usr/bin".to_owned(),
        cwd: scratch.path().to_path_buf(),
        args: Vec::new(),
        extra_env: Vec::new(),
        translate: |record| Some(record),
    }
}

#[test]
fn a_request_is_answered_by_the_record_carrying_its_id() {
    let scratch = Scratch::new("answer");
    let (bridge, _records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    let answer = bridge
        .request(json!({ "type": "get_state" }), Duration::from_secs(5))
        .expect("answered");
    assert_eq!(answer["success"], json!(true));
    assert_eq!(answer["data"]["sessionId"], json!("session-1"));
}

#[test]
fn answers_that_arrive_out_of_order_reach_the_caller_that_asked() {
    let scratch = Scratch::new("oob");
    let (bridge, _records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    // Two requests are in flight at once. The fake answers the slow one a second
    // later, so the second request finishes first.
    let slow = std::thread::scope(|scope| {
        let waiting = scope.spawn({
            let bridge = &bridge;
            move || bridge.request(json!({ "type": "get_state", "id": "first", "mode": "slow" }), Duration::from_secs(5))
        });
        let quick = bridge
            .request(json!({ "type": "get_state", "id": "second" }), Duration::from_secs(5))
            .expect("the quick one is answered first");
        assert_eq!(quick["id"], json!("second"));
        waiting.join().expect("the waiter finished")
    })
    .expect("the slow one is still answered to its own caller");
    assert_eq!(slow["id"], json!("first"));
}

#[test]
fn a_request_that_is_not_answered_times_out_and_says_the_outcome_is_unknown() {
    let scratch = Scratch::new("timeout");
    let (bridge, _records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    let error = bridge
        .request(json!({ "type": "get_state", "mode": "slow" }), Duration::from_millis(200))
        .expect_err("the fake sleeps longer than the timeout");
    let text = error.to_string();
    match error {
        BridgeError::Timeout(id) => {
            // The message has to say this is not proof that nothing happened.
            assert!(text.contains("not known"), "{text}");
            assert!(text.contains(&id), "{text}");
        }
        other => panic!("expected a timeout, got {other}"),
    }
}

#[test]
fn a_late_answer_is_dropped_rather_than_given_to_the_next_caller() {
    let scratch = Scratch::new("late");
    let (bridge, _records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    // Give up on a slow request, then let the answer arrive.
    let _ = bridge
        .request(json!({ "type": "get_state", "id": "slow-1", "mode": "slow" }), Duration::from_millis(100))
        .expect_err("times out");
    std::thread::sleep(Duration::from_millis(1_200));

    // A different request now gets its own answer, not the stale one.
    let answer = bridge
        .request(json!({ "type": "get_state", "id": "state-2" }), Duration::from_secs(5))
        .expect("answered");
    assert_eq!(answer["id"], json!("state-2"));
    assert_eq!(answer["command"], json!("get_state"));
}

#[test]
fn a_record_that_is_not_json_is_reported_and_the_stream_survives() {
    let scratch = Scratch::new("badjson");
    let (bridge, records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    bridge
        .request(json!({ "type": "get_state", "mode": "badjson" }), Duration::from_secs(5))
        .expect("answered despite the bad line");

    let reported = collect(&records, 3, Duration::from_secs(5))
        .into_iter()
        .find(|record| record.value["type"] == json!("bridge_error"))
        .expect("the bad line is reported");
    assert!(
        reported.value["error"]
            .as_str()
            .unwrap_or_default()
            .contains("not JSON"),
        "{}",
        reported.value
    );
    assert!(bridge.is_alive(), "one bad line must not end the thread");
}

#[test]
fn an_over_long_record_is_skipped_and_reported() {
    let scratch = Scratch::new("huge");
    let (bridge, records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    bridge
        .request(json!({ "type": "get_state", "mode": "huge" }), Duration::from_secs(10))
        .expect("the oversized record is skipped, the answer still arrives");

    let reported = collect(&records, 3, Duration::from_secs(5))
        .into_iter()
        .find(|record| record.value["type"] == json!("bridge_error"))
        .expect("the oversized record is reported");
    assert!(
        reported.value["error"]
            .as_str()
            .unwrap_or_default()
            .contains("larger than"),
        "{}",
        reported.value
    );
    assert!(bridge.is_alive());
}

#[test]
fn oversized_records_discard_their_tails_and_each_produces_an_error() {
    let scratch = Scratch::new("huge-tails");
    let (bridge, records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    bridge
        .request(json!({ "type": "get_state", "mode": "huge_tails" }), Duration::from_secs(20))
        .expect("the next answer survives both oversized records");

    let seen = collect(&records, 3, Duration::from_secs(5));
    assert_eq!(
        seen.iter().filter(|record| record.value["type"] == "bridge_error").count(),
        2,
        "{seen:?}"
    );
    assert!(
        !seen.iter().any(|record| record.value["type"] == "forged_tail"),
        "{seen:?}"
    );
    assert!(seen.iter().any(|record| record.value["type"] == "response"), "{seen:?}");
}

#[test]
fn stderr_is_kept_but_only_its_tail() {
    let scratch = Scratch::new("stderr");
    let (bridge, _records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    bridge
        .request(json!({ "type": "get_state", "mode": "flood" }), Duration::from_secs(20))
        .expect("answered");
    std::thread::sleep(Duration::from_millis(300));

    let tail = bridge.stderr_tail();
    assert!(!tail.is_empty(), "Pi's stderr should be available for diagnosis");
    assert!(
        tail.len() <= STDERR_TAIL_BYTES,
        "kept {} bytes, the cap is {STDERR_TAIL_BYTES}",
        tail.len()
    );
    // The tail is the useful part: the last line must still be there.
    assert!(tail.contains("stderr line 1999"), "{tail}");
}

#[test]
fn a_process_that_exits_wakes_every_waiter_and_says_so() {
    let scratch = Scratch::new("exit");
    let (bridge, records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    let error = bridge
        .request(json!({ "type": "get_state", "mode": "exit" }), Duration::from_secs(5))
        .expect_err("the fake dies without answering");
    assert!(matches!(error, BridgeError::Gone(_)), "{error}");
    assert!(!bridge.is_alive());

    // The transcript still learns that the process went away.
    let exit = collect(&records, 4, Duration::from_secs(5))
        .into_iter()
        .find(|record| record.value["type"] == json!("process_exit"))
        .expect("an exit record");
    assert_eq!(exit.value["epoch"], json!(bridge.epoch()));

    // And a later request is refused rather than hanging.
    let later = bridge
        .write(json!({ "type": "get_state" }))
        .expect_err("no process to write to");
    assert!(matches!(later, BridgeError::Gone(_)), "{later}");
}

#[test]
fn closing_takes_the_whole_process_tree_with_it() {
    let scratch = Scratch::new("tree");
    let bridge_config = config(&scratch, fake_pi(&scratch));

    let (bridge, _records) = Bridge::start(&bridge_config, 1).expect("start");
    let answer = bridge
        .request(json!({ "type": "get_state", "mode": "spawn" }), Duration::from_secs(5))
        .expect("spawned a child");
    let _ = answer;
    let child_pid = child_pid_in(scratch.path()).expect("the fake recorded its child's pid");
    assert!(process_alive(child_pid), "the child should be running");

    bridge.close();
    bridge.join();

    let gone = wait_until(|| !process_alive(child_pid), Duration::from_secs(5));
    assert!(gone, "Pi's own child must not outlive the runtime");
}

#[test]
fn a_stream_nobody_reads_stops_the_runtime_instead_of_losing_records() {
    let scratch = Scratch::new("saturated");
    let (bridge, records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    // The fake writes far more records than the channel holds, and nobody reads.
    let _ = bridge.write(json!({ "type": "get_state", "mode": "saturate" }));

    let stopped = wait_until(|| !bridge.is_alive(), Duration::from_secs(10));
    assert!(stopped, "a saturated stream must fail the runtime, not queue without bound");
    let reason = bridge.closed_reason().expect("a reason");
    assert!(reason.contains("not consumed"), "{reason}");

    // Whatever was already queued is still readable.
    let first = records.recv_timeout(Duration::from_secs(2)).expect("a record");
    assert_eq!(first.value["type"], json!("message_update"));
}

#[test]
fn a_program_that_cannot_be_started_is_reported_rather_than_retried_silently() {
    let scratch = Scratch::new("missing");
    let error = Bridge::start(&config(&scratch, scratch.path().join("nope")), 1)
        .expect_err("nothing to exec");
    assert!(matches!(error, BridgeError::Spawn(_)), "{error}");
}

#[test]
fn a_workspace_that_is_not_there_is_reported_before_anything_starts() {
    let scratch = Scratch::new("noworkspace");
    let mut bridge_config = config(&scratch, fake_pi(&scratch));
    bridge_config.cwd = scratch.path().join("not-a-directory");
    let error = Bridge::start(&bridge_config, 1).expect_err("no workspace");
    match error {
        BridgeError::Spawn(reason) => assert!(reason.contains("does not exist"), "{reason}"),
        other => panic!("expected a spawn failure, got {other}"),
    }
}

#[test]
fn records_carry_the_process_generation_and_a_rising_sequence() {
    let scratch = Scratch::new("epoch");
    let (bridge, records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    bridge
        .request(json!({ "type": "get_state" }), Duration::from_secs(5))
        .expect("answered");
    bridge
        .request(json!({ "type": "get_state" }), Duration::from_secs(5))
        .expect("answered again");

    let seen = collect(&records, 2, Duration::from_secs(5));
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].epoch, bridge.epoch());
    assert_eq!(seen[1].epoch, bridge.epoch());
    assert!(seen[1].epoch_seq > seen[0].epoch_seq, "the sequence rises");
}

#[test]
fn a_path_with_spaces_is_one_program_not_two_arguments() {
    let scratch = Scratch::new("spaces");
    let room = scratch.path().join("my tools");
    std::fs::create_dir_all(&room).expect("directory");
    let program = room.join("pi");
    std::fs::write(&program, "#!/bin/sh\nwhile IFS= read -r line; do id=$(printf '%s' \"$line\" | sed -n 's/.*\"id\":\"\\([^\"]*\\)\".*/\\1/p'); printf '{\"id\":\"%s\",\"type\":\"response\",\"success\":true}\\n' \"$id\"; done\n").expect("write");
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).expect("chmod");

    let (bridge, _records) = Bridge::start(&config(&scratch, program), 1).expect("start");
    let answer = bridge
        .request(json!({ "type": "get_state" }), Duration::from_secs(5))
        .expect("answered");
    assert_eq!(answer["success"], json!(true));
}

/// Reads up to `want` records, stopping early if nothing more arrives.
fn collect(
    records: &std::sync::mpsc::Receiver<nexo_core::bridge::Record>,
    want: usize,
    timeout: Duration,
) -> Vec<nexo_core::bridge::Record> {
    let mut seen = Vec::new();
    let deadline = std::time::Instant::now() + timeout;
    while seen.len() < want {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        match records.recv_timeout(remaining) {
            Ok(record) => seen.push(record),
            Err(_) => break,
        }
    }
    seen
}


#[test]
fn the_slash_commands_pi_pushes_are_kept() {
    let scratch = Scratch::new("commands");
    let (bridge, _records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");
    assert!(bridge.commands().is_empty(), "nothing pushed yet");

    let _ = bridge.write(json!({ "type": "get_state", "mode": "commands" }));
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while bridge.commands().is_empty() && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    let commands = bridge.commands();
    assert_eq!(commands.len(), 2, "{commands:?}");
    assert_eq!(commands[0].name, "compact");
    assert_eq!(commands[0].description, "Compact history");
}

#[test]
fn a_flood_that_fills_the_queue_still_reports_the_exit() {
    let scratch = Scratch::new("floodexit");
    let (bridge, records) = Bridge::start(&config(&scratch, fake_pi(&scratch)), 1).expect("start");

    // Far more records than the queue holds, and nobody reads for a moment, which
    // is the case that used to swallow the end of the stream.
    let _ = bridge.write(json!({ "type": "get_state", "mode": "saturate" }));
    std::thread::sleep(Duration::from_millis(500));

    // Reading everything that comes: the exit record is what tells the fold the
    // stream is over, and it arrives after the queue's whole capacity.
    let mut exit = None;
    let mut read = 0usize;
    let deadline = std::time::Instant::now() + Duration::from_secs(20);
    while exit.is_none() && std::time::Instant::now() < deadline {
        match records.recv_timeout(Duration::from_millis(500)) {
            Ok(record) => {
                read += 1;
                if record.value["type"] == json!("process_exit") {
                    exit = Some(record.value);
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }

    let exit = exit.expect("the record that ends the stream reaches the fold");
    assert!(read >= MAX_BUFFERED_RECORDS, "the queue was filled first: read {read}");
    // The stream was cut short, and the exit says so rather than looking like a
    // clean close: a transcript that stops mid-turn has to be known to be partial.
    assert_eq!(
        bridge.closed_reason().as_deref(),
        Some("the agent's event stream was not consumed")
    );
    assert_eq!(exit["reason"], json!("the agent's event stream was not consumed"));
}
