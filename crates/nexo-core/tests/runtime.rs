//! The runtime manager: one Pi process per thread, started in the right order and
//! retired without disturbing its replacement.

use nexo_core::testkit::{Scratch, asked_in, fake_pi, session_file_in, wait_until};
use nexo_core::bridge::BridgeError;
use nexo_core::env::{Environment, EnvironmentConfig};
use nexo_core::runtime::{
    InitialSessionOptions, RuntimeError, RuntimeManager, RuntimeSpec, StartOutcome, Transport,
};
use nexo_proto::entities::{AgentKind, PI_FULL_ACCESS};
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

fn manager(scratch: &Scratch, limit: usize) -> RuntimeManager {
    let environment = Environment::detect(EnvironmentConfig {
        pi_binary: Some(fake_pi(scratch).to_string_lossy().into_owned()),
        extra_path: Vec::new(),
        ..Default::default()
    });
    RuntimeManager::new(environment, limit)
}

fn spec(scratch: &Scratch, name: &str) -> RuntimeSpec {
    let workspace = scratch.path().join(name);
    std::fs::create_dir_all(&workspace).expect("workspace");
    RuntimeSpec {
        thread_id: name.to_owned(),
        agent: AgentKind::Pi,
        work_mode: PI_FULL_ACCESS.to_owned(),
        workspace,
        resume_session: None,
        agent_preset: None,
    }
}


/// A manager whose agent takes half a second to open, so a test can look at the
/// table while a start is in flight.
fn manager_with_a_slow_agent(scratch: &Scratch) -> Arc<RuntimeManager> {
    let program = scratch.write(
        "slow-pi",
        &format!("#!/bin/sh\nsleep 0.5\nexec '{}' \"$@\"\n", fake_pi(scratch).display()),
    );
    let environment = Environment::detect(EnvironmentConfig {
        pi_binary: Some(program.to_string_lossy().into_owned()),
        extra_path: Vec::new(),
        ..Default::default()
    });
    Arc::new(RuntimeManager::new(environment, 4))
}

#[test]
fn a_thread_gets_one_process_and_a_second_ask_reuses_it() {
    let scratch = Scratch::new("reuse");
    let runtimes = manager(&scratch, 4);
    let thread = spec(&scratch, "t1");

    let first = runtimes.ensure(&thread).expect("start");
    assert!(matches!(first, StartOutcome::Started { .. }));
    assert!(runtimes.take_records("t1").is_some(), "the stream is handed out once");
    assert!(runtimes.take_records("t1").is_none(), "and not twice");
    let second = runtimes.ensure(&thread).expect("reuse");
    assert!(matches!(second, StartOutcome::Reused { .. }));

    // One process, so one startup: the fake was asked for state exactly once.
    assert_eq!(
        asked_in(&thread.workspace),
        vec!["get_state".to_owned()]
    );
    assert_eq!(runtimes.running(), 1);
}

#[test]
fn initial_choices_are_applied_and_confirmed_before_the_prompt() {
    let scratch = Scratch::new("initial-choices");
    let runtimes = manager(&scratch, 4);
    let thread = spec(&scratch, "t1");
    let StartOutcome::Started { handle } = runtimes.ensure(&thread).expect("start") else {
        panic!("the first ask starts");
    };
    let _records = runtimes.take_records("t1").expect("the stream");
    let options: InitialSessionOptions = serde_json::from_value(json!({
        "model": { "provider": "fake", "id": "chosen", "name": "Chosen" },
        "thinkingLevel": "high",
    }))
    .expect("the service's initial choices");
    handle
        .configure_initial(&options, Duration::from_secs(5))
        .expect("configure the session");
    handle.ask(json!({ "type": "prompt", "message": "First" })).expect("prompt");
    assert_eq!(
        asked_in(&thread.workspace),
        vec!["get_state", "set_model", "set_thinking_level", "get_state", "prompt"],
        "confirm startup, apply both choices, confirm once, then send",
    );
}

#[test]
fn an_initial_model_refusal_leaves_the_effort_and_prompt_untouched() {
    let scratch = Scratch::new("initial-refusal");
    let runtimes = manager(&scratch, 4);
    let thread = spec(&scratch, "t1");
    let StartOutcome::Started { handle } = runtimes.ensure(&thread).expect("start") else {
        panic!("the first ask starts");
    };
    let _records = runtimes.take_records("t1").expect("the stream");
    std::fs::write(thread.workspace.join(".refuse"), "").expect("refuse configuration");
    let options = serde_json::from_value(json!({
        "model": { "provider": "fake", "id": "unavailable", "name": "Unavailable" },
        "thinkingLevel": "high",
    }))
    .expect("choices");
    let error = handle
        .configure_initial(&options, Duration::from_secs(5))
        .and_then(|()| handle.ask(json!({ "type": "prompt", "message": "First" })))
        .expect_err("a preparation refusal prevents dispatch");
    assert!(matches!(error, RuntimeError::Pi(ref text) if text.contains("the model refused")), "{error}");
    assert_eq!(asked_in(&thread.workspace), vec!["get_state", "set_model"]);
    assert!(handle.is_alive(), "a refused choice does not kill the session");
}

#[test]
fn absent_initial_choices_leave_the_confirmed_session_alone() {
    let scratch = Scratch::new("initial-empty");
    let runtimes = manager(&scratch, 4);
    let thread = spec(&scratch, "t1");
    let StartOutcome::Started { handle } = runtimes.ensure(&thread).expect("start") else {
        panic!("the first ask starts");
    };
    let _records = runtimes.take_records("t1").expect("the stream");
    handle
        .configure_initial(&InitialSessionOptions::default(), Duration::from_secs(5))
        .expect("no choices to apply");
    handle.ask(json!({ "type": "prompt", "message": "First" })).expect("prompt");
    assert_eq!(asked_in(&thread.workspace), vec!["get_state", "prompt"]);
}

#[test]
fn each_thread_gets_its_own_process_in_its_own_checkout() {
    let scratch = Scratch::new("two");
    let runtimes = manager(&scratch, 4);

    let left = runtimes.ensure(&spec(&scratch, "left")).expect("left");
    let right = runtimes.ensure(&spec(&scratch, "right")).expect("right");
    assert!(matches!(left, StartOutcome::Started { .. }));
    assert!(matches!(right, StartOutcome::Started { .. }));
    assert_eq!(runtimes.running(), 2);

    // Each process ran in its own directory, so each wrote its own request log.
    for name in ["left", "right"] {
        let log = scratch.path().join(name).join(".requests.log");
        let asked: Vec<String> = std::fs::read_to_string(log)
            .expect("a log per process")
            .lines()
            .map(str::to_owned)
            .collect();
        assert_eq!(asked, vec!["get_state".to_owned()]);
    }
}

#[test]
fn a_workspace_that_is_gone_is_reported_before_anything_starts() {
    let scratch = Scratch::new("noworkspace");
    let runtimes = manager(&scratch, 4);
    let thread = RuntimeSpec {
        thread_id: "gone".to_owned(),
        agent: AgentKind::Pi,
        work_mode: PI_FULL_ACCESS.to_owned(),
        workspace: scratch.path().join("not-here"),
        resume_session: None,
        agent_preset: None,
    };

    let error = runtimes.ensure(&thread).expect_err("no checkout");
    match error {
        RuntimeError::WorkspaceMissing(path) => assert!(path.contains("not-here"), "{path}"),
        other => panic!("expected a missing workspace, got {other}"),
    }
    assert_eq!(runtimes.running(), 0);
}

#[test]
fn a_missing_pi_is_reported_as_a_missing_program() {
    let scratch = Scratch::new("missingpi");
    let environment = Environment::detect(EnvironmentConfig {
        pi_binary: Some(scratch.path().join("no-pi-here").to_string_lossy().into_owned()),
        extra_path: Vec::new(),
        ..Default::default()
    });
    let runtimes = RuntimeManager::new(environment, 4);

    let error = runtimes
        .ensure(&spec(&scratch, "t1"))
        .expect_err("nothing to exec");
    match error {
        RuntimeError::PiMissing(reason) => assert!(reason.contains("not an executable"), "{reason}"),
        other => panic!("expected a missing program, got {other}"),
    }
}

#[test]
fn a_pi_that_refuses_startup_leaves_no_process_behind() {
    let scratch = Scratch::new("refuse");
    let thread = spec(&scratch, "t1");
    // The marker lives in the working directory the process is about to start in.
    std::fs::write(thread.workspace.join(".refuse"), "").expect("marker");

    let runtimes = manager(&scratch, 4);
    let error = runtimes.ensure(&thread).expect_err("Pi refused");
    assert!(matches!(error, RuntimeError::Pi(_)), "{error}");
    assert_eq!(runtimes.running(), 0, "a failed startup must not linger");
    assert!(runtimes.handle("t1").is_none());
}

#[test]
fn the_ceiling_is_a_refusal_the_client_can_show() {
    let scratch = Scratch::new("capacity");
    let runtimes = manager(&scratch, 2);

    runtimes.ensure(&spec(&scratch, "one")).expect("one");
    runtimes.ensure(&spec(&scratch, "two")).expect("two");
    let error = runtimes
        .ensure(&spec(&scratch, "three"))
        .expect_err("over the limit");
    match error {
        RuntimeError::AtCapacity { limit } => assert_eq!(limit, 2),
        other => panic!("expected a capacity refusal, got {other}"),
    }
    assert_eq!(runtimes.running(), 2, "the two that started are still there");
    let text = error.to_string();
    assert!(text.contains("close one"), "{text}");
}

#[test]
fn a_restarted_runtime_resumes_the_session_it_had() {
    let scratch = Scratch::new("resume");
    let runtimes = manager(&scratch, 4);
    let thread = spec(&scratch, "t1");

    let started = runtimes.ensure(&thread).expect("start");
    let _records = runtimes.take_records("t1").expect("the stream");
    let handle = match started {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let session = handle.session_file().expect("the session Pi reported");
    assert_eq!(session, session_file_in(&thread.workspace));

    handle.stop();
    assert!(!handle.is_alive());

    // The next ask comes from stored state, which carries the session file.
    let resumed = RuntimeSpec {
        thread_id: "t1".to_owned(),
        agent: AgentKind::Pi,
        work_mode: PI_FULL_ACCESS.to_owned(),
        workspace: thread.workspace.clone(),
        resume_session: Some(session.clone()),
        agent_preset: None,
    };
    let again = runtimes.ensure(&resumed).expect("restart");
    let second = match again {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("a dead runtime is replaced, not reused"),
    };
    assert_ne!(second.generation(), handle.generation());

    // The order matters: confirm state, switch to the stored session, then read
    // the state again, because the model and thinking level belong to the session.
    let asked = asked_in(&thread.workspace);
    // The log belongs to the checkout, so it spans both generations: the first
    // process confirmed its state, the second confirmed, switched, re-confirmed.
    assert_eq!(
        asked,
        vec![
            "get_state".to_owned(),
            "get_state".to_owned(),
            "switch_session".to_owned(),
            "get_state".to_owned()
        ]
    );
    assert_eq!(second.session_file().as_deref(), Some(session.as_str()));
}

#[test]
fn a_process_that_dies_is_replaced_on_the_next_ask() {
    let scratch = Scratch::new("died");
    let runtimes = manager(&scratch, 4);
    let thread = spec(&scratch, "t1");

    let handle = match runtimes.ensure(&thread).expect("start") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let _records = runtimes.take_records("t1").expect("the stream");
    // The fake exits without answering, which is what a crash looks like here.
    let error = handle
        .ask(json!({ "type": "get_state", "mode": "exit" }))
        .expect_err("the process dies");
    assert!(matches!(error, RuntimeError::Gone(_)), "{error}");
    assert!(!handle.is_alive());

    let resumed = RuntimeSpec {
        thread_id: "t1".to_owned(),
        agent: AgentKind::Pi,
        work_mode: PI_FULL_ACCESS.to_owned(),
        workspace: thread.workspace.clone(),
        resume_session: handle.session_file(),
        agent_preset: None,
    };
    let again = runtimes.ensure(&resumed).expect("a new process");
    assert!(matches!(again, StartOutcome::Started { .. }));
    assert_eq!(runtimes.running(), 1);
}

#[test]
fn a_late_exit_does_not_take_down_the_runtime_that_replaced_it() {
    let scratch = Scratch::new("late");
    let runtimes = manager(&scratch, 4);
    let thread = spec(&scratch, "t1");

    let old = match runtimes.ensure(&thread).expect("start") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let _old_records = runtimes.take_records("t1").expect("the stream");
    runtimes.retire("t1");
    let fresh = match runtimes.ensure(&thread).expect("restart") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("a retired runtime is replaced"),
    };
    let _fresh_records = runtimes.take_records("t1").expect("the stream");

    // The old process reporting its exit now must not retire the new one.
    assert!(!runtimes.retire_if_generation("t1", old.generation()));
    assert!(fresh.is_alive(), "the replacement is untouched");
    assert!(runtimes.retire_if_generation("t1", fresh.generation()));
    assert!(runtimes.handle("t1").is_none());
}

#[test]
fn a_thread_waits_for_its_own_previous_request() {
    let scratch = Scratch::new("serial");
    let runtimes = manager(&scratch, 4);
    let handle = match runtimes.ensure(&spec(&scratch, "t1")).expect("start") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let _records = runtimes.take_records("t1").expect("the stream");

    let started = Instant::now();
    std::thread::scope(|scope| {
        let slow = scope.spawn(|| {
            handle.request(json!({ "type": "get_state", "mode": "slow" }), Duration::from_secs(5))
        });
        // A second request on the same thread cannot overtake the first: Pi's RPC
        // does not order concurrent writes, so the answer to "what was the queue
        // when the prompt was sent?" would be unknowable.
        let quick = handle
            .request(json!({ "type": "get_state" }), Duration::from_secs(5))
            .expect("answered");
        assert_eq!(quick["success"], json!(true));
        slow.join().expect("the slow request finished")
    })
    .expect("both answered");
    assert!(
        started.elapsed() >= Duration::from_millis(900),
        "the second request went through before the first was answered"
    );
}

#[test]
fn another_thread_is_not_held_up_by_a_slow_request() {
    let scratch = Scratch::new("parallel");
    let runtimes = manager(&scratch, 4);

    let slow = match runtimes.ensure(&spec(&scratch, "slow")).expect("slow") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let _slow_records = runtimes.take_records("slow").expect("the stream");
    let quick = match runtimes.ensure(&spec(&scratch, "quick")).expect("quick") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let _quick_records = runtimes.take_records("quick").expect("the stream");

    let started = Instant::now();
    std::thread::scope(|scope| {
        let waiting = scope.spawn(|| {
            slow.request(json!({ "type": "get_state", "mode": "slow" }), Duration::from_secs(5))
        });
        quick
            .request(json!({ "type": "get_state" }), Duration::from_secs(5))
            .expect("answered at once");
        assert!(
            started.elapsed() < Duration::from_millis(900),
            "one thread's slow request blocked another thread"
        );
        waiting.join().expect("the slow request finished")
    })
    .expect("both answered");
}

#[test]
fn shutting_down_leaves_no_process_running() {
    let scratch = Scratch::new("shutdown");
    let runtimes = manager(&scratch, 4);

    let first = match runtimes.ensure(&spec(&scratch, "one")).expect("one") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let _one_records = runtimes.take_records("one").expect("the stream");
    let second = match runtimes.ensure(&spec(&scratch, "two")).expect("two") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let _two_records = runtimes.take_records("two").expect("the stream");
    assert!(first.is_alive() && second.is_alive());

    runtimes.shutdown();
    let gone = wait_until(|| !first.is_alive() && !second.is_alive(), Duration::from_secs(5));
    assert!(gone, "every process belongs to the daemon and must go with it");
    assert_eq!(runtimes.running(), 0);
}

#[test]
fn a_stream_nobody_reads_fails_the_runtime_instead_of_piling_up() {
    let scratch = Scratch::new("unread");
    let runtimes = manager(&scratch, 4);
    let thread = spec(&scratch, "t1");
    let handle = match runtimes.ensure(&thread).expect("start") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    // Deliberately not taken: the records queue up and the runtime is declared
    // failing, which is reported, rather than dropped or buffered for ever.
    let _ = handle.request(json!({ "type": "get_state", "mode": "saturate" }), Duration::from_secs(5));

    let stopped = wait_until(|| !handle.is_alive(), Duration::from_secs(10));
    assert!(stopped, "an unread stream must fail the runtime");
    assert_eq!(runtimes.running(), 0, "a failed runtime is not counted as live");
}

#[test]
fn a_fold_that_goes_away_takes_its_runtime_with_it() {
    let scratch = Scratch::new("foldgone");
    let runtimes = manager(&scratch, 4);
    let thread = spec(&scratch, "t1");
    let handle = match runtimes.ensure(&thread).expect("start") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let records = runtimes.take_records("t1").expect("the stream");
    drop(records);

    // The next record Pi sends has nowhere to go, which is the moment the runtime
    // is declared failing. A request already in flight still gets its answer.
    let _ = handle.ask(json!({ "type": "get_state" }));
    let stopped = wait_until(|| !handle.is_alive(), Duration::from_secs(5));
    assert!(stopped, "a stream with no reader must not keep running");

    let error = handle.ask(json!({ "type": "get_state" })).expect_err("no reader");
    assert!(matches!(error, RuntimeError::Gone(_)), "{error}");
}

#[test]
fn a_runtime_starts_in_the_checkout_it_was_given() {
    let scratch = Scratch::new("cwd");
    let workspace = scratch.path().join("a checkout with spaces");
    std::fs::create_dir_all(&workspace).expect("workspace");
    let runtimes = manager(&scratch, 4);

    let outcome = runtimes
        .ensure(&RuntimeSpec {
            thread_id: "spaced".to_owned(),
            agent: AgentKind::Pi,
            work_mode: PI_FULL_ACCESS.to_owned(),
            workspace: workspace.clone(),
            resume_session: None,
            agent_preset: None,
        })
        .expect("start");
    let handle = match outcome {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let _records = runtimes.take_records("spaced").expect("the stream");
    // The fake writes its log into its working directory, so the log's location is
    // the proof of where the process ran.
    let log: PathBuf = workspace.join(".requests.log");
    assert!(log.is_file(), "Pi did not run in the requested checkout");
    assert!(handle.is_alive());
}

#[test]
fn a_thread_that_moves_checkout_gets_a_process_in_the_new_one() {
    let scratch = Scratch::new("moved");
    let runtimes = manager(&scratch, 4);
    let original = spec(&scratch, "mover");
    let elsewhere = scratch.path().join("other checkout");
    std::fs::create_dir_all(&elsewhere).expect("checkout");

    let first = match runtimes.ensure(&original).expect("start") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let _first_records = runtimes.take_records("mover").expect("the stream");

    // Pi cannot move a running process, so asking for the same thread in another
    // checkout has to replace the process rather than reuse it.
    let moved = RuntimeSpec {
        thread_id: "mover".to_owned(),
        agent: AgentKind::Pi,
        work_mode: PI_FULL_ACCESS.to_owned(),
        workspace: elsewhere.clone(),
        resume_session: first.session_file(),
        agent_preset: None,
    };
    let second = match runtimes.ensure(&moved).expect("restart") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("a moved thread is not the same process"),
    };
    assert_ne!(second.generation(), first.generation());
    assert!(!first.is_alive(), "the old process is stopped, not orphaned");

    // The new process ran in the new checkout.
    assert!(elsewhere.join(".requests.log").is_file());
    assert_eq!(
        asked_in(&original.workspace),
        vec!["get_state".to_owned()],
        "the old checkout was asked again"
    );
}

/// A transport whose `join` never returns: the shape of a process whose child
/// still holds its pipes after the parent has been killed. `close` still ends
/// the process, so a bounded join must be able to return on its own.
struct PipeHoldingTransport {
    inner: Arc<dyn Transport>,
}

impl Transport for PipeHoldingTransport {
    fn epoch(&self) -> &str {
        self.inner.epoch()
    }
    fn is_alive(&self) -> bool {
        self.inner.is_alive()
    }
    fn stderr_tail(&self) -> String {
        self.inner.stderr_tail()
    }
    fn request(
        &self,
        record: serde_json::Value,
        timeout: Duration,
    ) -> Result<serde_json::Value, BridgeError> {
        self.inner.request(record, timeout)
    }
    fn close(&self) {
        self.inner.close();
    }
    fn write(&self, record: serde_json::Value) -> Result<(), BridgeError> {
        self.inner.write(record)
    }
    fn join(&self) {
        // Never returns: a pipe held open by a child outlives its parent.
        loop {
            std::thread::park();
        }
    }
    fn join_within(&self, timeout: Duration) {
        // The bounded wait is the whole point: give up once the budget runs out
        // rather than waiting for the child.
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if !self.inner.is_alive() {
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

#[test]
fn a_retirement_whose_process_holds_its_pipes_does_not_hold_the_table() {
    // Retiring a runtime used to stop it under the table lock, and a `join`
    // waiting on a pipe a child still holds made every other thread's read
    // queue behind it — the shape of a 30 s `pi.availableWorkModes` timeout.
    // The removal is now under the lock and the stop after it, and the stop
    // itself is bounded.
    let scratch = Scratch::new("pipe-hold");
    let runtimes = Arc::new(manager(&scratch, 4));
    runtimes.wrap_next_transport(Box::new(
        |inner| Arc::new(PipeHoldingTransport { inner }),
    ));
    let held = match runtimes.ensure(&spec(&scratch, "held")).expect("start") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let _held_records = runtimes.take_records("held").expect("the stream");
    let other = match runtimes.ensure(&spec(&scratch, "other")).expect("other") {
        StartOutcome::Started { handle, .. } => handle,
        StartOutcome::Reused { .. } => panic!("the first ask starts"),
    };
    let _other_records = runtimes.take_records("other").expect("the stream");

    let retiring = {
        let runtimes = Arc::clone(&runtimes);
        std::thread::spawn(move || runtimes.retire("held"))
    };
    // The stop is in flight and blocked on the held pipe; the table must still
    // answer for the other thread.
    std::thread::sleep(Duration::from_millis(150));
    let at = Instant::now();
    assert!(runtimes.handle("other").is_some());
    assert_eq!(runtimes.running(), 1);
    assert!(
        at.elapsed() < Duration::from_millis(250),
        "a read waited for a retirement: {:?}",
        at.elapsed()
    );
    // The retirement itself is bounded too: it ends when the wait runs out,
    // not when the pipe is released. `join` is never reached — `join_within`
    // gives up first — so the test ends without waiting for the child.
    let started = Instant::now();
    let released = retiring.join().expect("retirement finished");
    assert!(started.elapsed() < Duration::from_secs(10), "the retirement waited on the pipe");
    assert!(released.is_some());
    assert!(!held.is_alive());
    assert!(other.is_alive());
    runtimes.retire("other");
}

#[test]
fn a_start_in_flight_does_not_hold_the_table() {
    // A harness boot takes seconds, and the table used to be locked for all of it:
    // opening a picker for one thread made every other thread's reads wait. The
    // start now runs with the table unlocked, and it is still one start per thread.
    let scratch = Scratch::new("starting");
    let runtimes = manager_with_a_slow_agent(&scratch);
    let thread = spec(&scratch, "slow");

    let starting = {
        let runtimes = Arc::clone(&runtimes);
        let thread = thread.clone();
        std::thread::spawn(move || runtimes.ensure(&thread))
    };
    // The agent sleeps before it opens, so this lands inside the start rather than
    // before it.
    std::thread::sleep(Duration::from_millis(150));

    let at = Instant::now();
    assert!(runtimes.handle("slow").is_none(), "the start already answered");
    assert!(runtimes.live_threads().is_empty());
    assert_eq!(runtimes.running(), 0);
    let _ = runtimes.environment();
    assert!(
        at.elapsed() < Duration::from_millis(250),
        "a read waited for the start: {:?}",
        at.elapsed()
    );

    // A second caller for the same thread waits for that start instead of opening a
    // second process, and the table is what tells it so.
    let second = runtimes.ensure(&thread).expect("the same start");
    assert!(matches!(second, StartOutcome::Reused { .. }), "{second:?}");
    assert_eq!(runtimes.running(), 1);

    let first = starting.join().expect("the starting thread");
    assert!(matches!(first.expect("started"), StartOutcome::Started { .. }));
    assert_eq!(runtimes.running(), 1, "two processes for one thread");
}
