//! A submission is durable before preparation and owns exactly one first prompt.
//!
//! These tests use only the shared fake Pi, scratch stores and local Git. The
//! worktree case runs in a subprocess with an isolated managed-worktree directory.

#![cfg(unix)]

use nexo_core::bridge::Record;
use nexo_core::env::{Environment, EnvironmentConfig};
use nexo_core::runtime::RuntimeManager;
use nexo_core::testkit::{asked_in, fake_pi, prompts_in, wait_until, Scratch};
use nexo_proto::entities::{
    ContentBlock, Message, MessageContent, MessageRole, RunStatus, RuntimeState, ThreadShell,
};
use nexo_proto::envelope::{Request, Response, SubmissionAccepted};
use nexo_proto::error::{ErrorCode, Retry};
use nexo_proto::methods::Method;
use nexo_proto::pages::PageRequest;
use nexo_proto::receipt::ReceiptState;
use nexo_service::{Service, ServiceProgress};
use nexo_store::{Store, StoreOptions};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

type Folders = Arc<Mutex<Vec<JoinHandle<()>>>>;

struct Harness {
    scratch: Scratch,
    workspace: PathBuf,
    store: Arc<Store>,
    service: Arc<Service>,
    folders: Folders,
}

impl Harness {
    fn new(tag: &str) -> Self {
        Self::with_timeout(tag, Duration::from_secs(5))
    }

    fn with_timeout(tag: &str, timeout: Duration) -> Self {
        let scratch = Scratch::new(tag);
        let workspace = scratch.path().join("checkout");
        std::fs::create_dir(&workspace).unwrap();
        let program = fake_pi(&scratch);
        let environment = Environment::detect(EnvironmentConfig {
            pi_binary: Some(program.to_string_lossy().into_owned()),
            extra_path: Vec::new(),
            ..Default::default()
        });
        let store = Arc::new(
            Store::open(&StoreOptions {
                state_dir: scratch.path(),
                daemon_version: "submission-test",
            })
            .unwrap(),
        );
        let service = Arc::new(
            Service::new(Arc::clone(&store), RuntimeManager::new(environment, 8))
                .with_request_timeout(timeout),
        );
        Self {
            scratch,
            workspace,
            store,
            service,
            folders: Arc::default(),
        }
    }

    fn new_request(&self, command: &str, text: &str) -> Request {
        request(
            command,
            Method::ThreadsSubmit,
            json!({
                "title": "A submitted thread", "workspace": self.workspace, "text": text,
            }),
        )
    }

    fn execute(&self, request: &Request, mut observe: impl FnMut(&ServiceProgress)) -> Response {
        self.service.execute_with_progress(request, |progress| {
            observe(&progress);
            start_folder(&self.service, &self.folders, &progress);
        })
    }

    fn pause(&self, request: Request) -> PausedSubmission {
        let service = Arc::clone(&self.service);
        let folders = Arc::clone(&self.folders);
        let (accepted_sender, accepted_receiver) = mpsc::sync_channel(0);
        let (release, released) = mpsc::sync_channel(0);
        let worker = std::thread::spawn(move || {
            let start = Instant::now();
            service.execute_with_progress(&request, |progress| {
                if let ServiceProgress::Accepted(accepted) = &progress {
                    accepted_sender
                        .send((accepted.clone(), start.elapsed()))
                        .unwrap();
                    released.recv().unwrap();
                }
                start_folder(&service, &folders, &progress);
            })
        });
        let (accepted, elapsed) = accepted_receiver
            .recv_timeout(Duration::from_secs(10))
            .expect("submission did not reach durable admission");
        println!("Accepted after {elapsed:?}: {}", accepted.command_id);
        PausedSubmission {
            accepted,
            release: Some(release),
            worker: Some(worker),
        }
    }

    fn shell(&self, thread_id: &str) -> ThreadShell {
        self.store.thread(thread_id).unwrap().unwrap()
    }

    fn messages(&self, thread_id: &str) -> Vec<Message> {
        self.store
            .transcript_page(
                thread_id,
                PageRequest {
                    cursor: None,
                    limit: None,
                    max_bytes: None,
                },
            )
            .unwrap()
            .messages
    }

    fn wait_for_closed_run(&self, thread_id: &str) -> ThreadShell {
        assert!(
            wait_until(
                || self
                    .shell(thread_id)
                    .run
                    .as_ref()
                    .is_some_and(|run| !run.is_open()),
                Duration::from_secs(5)
            ),
            "submission run did not close: {:?}",
            self.shell(thread_id)
        );
        self.shell(thread_id)
    }

    fn marker(&self, name: &str) {
        std::fs::write(self.workspace.join(name), "").unwrap();
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        self.service.shutdown();
        for folder in self.folders.lock().unwrap().drain(..) {
            folder.join().unwrap();
        }
    }
}

struct PausedSubmission {
    accepted: SubmissionAccepted,
    release: Option<mpsc::SyncSender<()>>,
    worker: Option<JoinHandle<Response>>,
}

impl PausedSubmission {
    fn finish(mut self) -> Response {
        self.release.take().unwrap().send(()).unwrap();
        self.worker.take().unwrap().join().unwrap()
    }
}

impl Drop for PausedSubmission {
    fn drop(&mut self) {
        // Assertions at admission must not leave a worker blocked in its callback.
        if let Some(release) = self.release.take() {
            let _ = release.send(());
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn start_folder(service: &Arc<Service>, folders: &Folders, progress: &ServiceProgress) {
    if let ServiceProgress::RuntimeReady { thread_id } = progress {
        if let Some(records) = service.take_records(thread_id) {
            let service = Arc::clone(service);
            let id = thread_id.clone();
            folders
                .lock()
                .unwrap()
                .push(std::thread::spawn(move || service.fold(&id, &records)));
        }
    }
}

fn request(command: &str, method: Method, payload: Value) -> Request {
    Request {
        request_id: format!("attempt-{command}"),
        command_id: command.into(),
        method,
        payload,
    }
}

fn ids_match(response: &Response, accepted: &SubmissionAccepted) {
    assert!(response.ok, "{response:?}");
    let data = response.data.as_ref().unwrap();
    assert_eq!(response.request_id, accepted.request_id);
    assert_eq!(data["threadId"], accepted.thread_id);
    assert_eq!(data["runId"], accepted.run_id);
    assert_eq!(data["messageId"], accepted.message_id);
}

fn failed_before_prompt(harness: &Harness, response: &Response, accepted: &SubmissionAccepted) {
    assert!(!response.ok, "{response:?}");
    let details = response.error.as_ref().unwrap().details.as_ref().unwrap();
    assert_eq!(details["threadId"], accepted.thread_id);
    assert_eq!(details["runId"], accepted.run_id);
    assert_eq!(details["messageId"], accepted.message_id);
    assert_eq!(details["promptDispatched"], false);
    assert_eq!(details["outcomeUnknown"], false);
    assert!(prompts_in(&harness.workspace).is_empty());
    let shell = harness.shell(&accepted.thread_id);
    let run = shell.run.unwrap();
    assert_eq!(run.id, accepted.run_id);
    assert_eq!(run.status, RunStatus::Failed);
    assert!(!run.outcome_unknown);
    assert!(run.completed_at_ms.is_some());
    assert_eq!(
        harness
            .store
            .receipt(&accepted.command_id)
            .unwrap()
            .unwrap()
            .state,
        ReceiptState::Failed
    );
    assert_eq!(
        harness
            .messages(&accepted.thread_id)
            .iter()
            .filter(|message| message.role == MessageRole::User)
            .count(),
        1
    );
}

#[test]
fn accepted_is_durable_with_a_bound_dispatching_receipt_before_any_process_or_prompt() {
    let harness = Harness::new("submit-admission");
    let text = "Keep these exact words";
    let pending = harness.pause(harness.new_request("submit", text));
    let accepted = pending.accepted.clone();
    let durable = Store::open(&StoreOptions {
        state_dir: harness.scratch.path(),
        daemon_version: "independent-reader",
    })
    .unwrap();
    let shell = durable.thread(&accepted.thread_id).unwrap().unwrap();
    let run = shell.run.as_ref().unwrap();
    assert_eq!(run.id, accepted.run_id);
    assert_eq!(run.status, RunStatus::Preparing);
    assert!(run.started_at_ms.is_none());
    assert!(run.completed_at_ms.is_none());
    let messages = durable
        .transcript_page(
            &accepted.thread_id,
            PageRequest {
                cursor: None,
                limit: None,
                max_bytes: None,
            },
        )
        .unwrap()
        .messages;
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].id, accepted.message_id);
    assert_eq!(
        messages[0].run_id.as_deref(),
        Some(accepted.run_id.as_str())
    );
    assert_eq!(messages[0].content, MessageContent::Text(text.into()));
    let receipt = durable.receipt("submit").unwrap().unwrap();
    assert_eq!(receipt.state, ReceiptState::Dispatching);
    assert_eq!(
        receipt.thread_id.as_deref(),
        Some(accepted.thread_id.as_str())
    );
    assert!(receipt.response.is_none());
    assert!(durable
        .runtime(&accepted.thread_id)
        .unwrap()
        .is_none_or(|runtime| runtime.state == RuntimeState::Absent));
    assert!(harness.service.take_records(&accepted.thread_id).is_none());
    assert!(asked_in(&harness.workspace).is_empty());
    let response = pending.finish();
    ids_match(&response, &accepted);
    let finished = harness.wait_for_closed_run(&accepted.thread_id);
    assert_eq!(finished.run.unwrap().id, accepted.run_id);
    let users: Vec<_> = harness
        .messages(&accepted.thread_id)
        .into_iter()
        .filter(|message| message.role == MessageRole::User)
        .collect();
    assert_eq!(
        users.len(),
        1,
        "Pi's echo must reuse the admitted user message"
    );
    assert_eq!(users[0].id, accepted.message_id);
    assert_eq!(prompts_in(&harness.workspace)[0]["message"], text);
}

#[test]
fn replay_while_preparing_is_inflight_and_replay_after_success_never_dispatches_twice() {
    let harness = Harness::new("submit-idempotency");
    let original = harness.new_request("submit", "Only once");
    let pending = harness.pause(original.clone());
    let accepted = pending.accepted.clone();
    let mut retry = original.clone();
    retry.request_id = "retry-during-admission".into();
    let inflight = harness.service.execute(&retry);
    assert!(!inflight.ok);
    assert_eq!(inflight.request_id, retry.request_id);
    assert_eq!(inflight.error.as_ref().unwrap().code, ErrorCode::Conflict);
    assert_eq!(inflight.error.as_ref().unwrap().retry, Retry::Never);
    assert_eq!(harness.store.threads().unwrap().len(), 1);
    assert_eq!(harness.messages(&accepted.thread_id).len(), 1);
    assert!(asked_in(&harness.workspace).is_empty());
    let response = pending.finish();
    ids_match(&response, &accepted);
    retry.request_id = "retry-after-completion".into();
    let replay = harness.service.execute(&retry);
    assert!(replay.ok, "{replay:?}");
    assert_eq!(replay.request_id, retry.request_id);
    assert_eq!(replay.data, response.data);
    assert_eq!(prompts_in(&harness.workspace).len(), 1);
}

#[test]
fn preparing_submission_refuses_competing_turn_stop_delete_session_and_workspace_changes() {
    let harness = Harness::new("submit-preparation-ownership");
    let pending = harness.pause(harness.new_request("submit", "Own preparation"));
    let id = &pending.accepted.thread_id;
    for (command, method, extra) in [
        (
            "second-submit",
            Method::ThreadsSubmit,
            json!({ "text": "A second turn" }),
        ),
        (
            "legacy-send",
            Method::PiSend,
            json!({ "text": "A second turn" }),
        ),
        ("stop", Method::PiAbort, json!({})),
        ("delete", Method::ThreadsDelete, json!({})),
        ("new-session", Method::PiNewSession, json!({})),
        (
            "switch-session",
            Method::PiSwitchSession,
            json!({ "sessionPath": "unrelated-session" }),
        ),
        (
            "change-model",
            Method::PiSetModel,
            json!({ "provider": "fake", "modelId": "other" }),
        ),
        (
            "attach-worktree",
            Method::WorkspaceAttachWorktree,
            json!({ "workspace": harness.workspace, "path": harness.workspace }),
        ),
        (
            "remove-worktree",
            Method::WorkspaceRemoveWorktree,
            json!({ "workspace": harness.workspace, "path": harness.workspace }),
        ),
    ] {
        let mut payload = extra;
        payload["threadId"] = json!(id);
        let response = harness.service.execute(&request(command, method, payload));
        assert!(!response.ok, "{command}: {response:?}");
        assert_eq!(
            response.error.unwrap().code,
            ErrorCode::Conflict,
            "{command}"
        );
    }
    assert_eq!(harness.messages(id).len(), 1);
    assert_eq!(harness.shell(id).run.unwrap().status, RunStatus::Preparing);
    assert!(!harness.shell(id).is_deleted());
    assert!(asked_in(&harness.workspace).is_empty());
    assert!(pending.finish().ok);
}

/// Holds the old generation's final state and exit outside the fold, so their
/// delivery can deterministically cross the next submission's admission.
fn completed_thread_with_delayed_records(harness: &Harness) -> (String, Vec<Record>) {
    let response = harness.service.execute(&harness.new_request("first", "First turn"));
    assert!(response.ok, "{response:?}");
    let id = response.data.unwrap()["threadId"].as_str().unwrap().to_owned();
    let records = harness.service.take_records(&id).unwrap();
    loop {
        let record = records.recv_timeout(Duration::from_secs(5)).unwrap();
        harness.service.ingest(&id, &record).unwrap();
        if harness.shell(&id).run.as_ref().unwrap().status == RunStatus::Completed {
            break;
        }
    }
    let refreshed = harness.service.execute(&request(
        "old-state", Method::PiRefreshState, json!({ "threadId": id }),
    ));
    assert!(refreshed.ok, "{refreshed:?}");
    harness.service.close_runtime(&id);
    let delayed: Vec<_> = records.try_iter().collect();
    assert!(delayed.iter().any(|record| record.value["command"] == "get_state"));
    assert!(delayed.iter().any(|record| record.value["type"] == "process_exit"));
    (id, delayed)
}

#[test]
fn late_agent_state_and_exit_cannot_republish_deleted_or_unknown_threads() {
    let harness = Harness::new("submit-deleted-late-records");
    let (id, delayed) = completed_thread_with_delayed_records(&harness);
    let deleted = harness.service.execute(&request(
        "delete", Method::ThreadsDelete, json!({ "threadId": id }),
    ));
    assert!(deleted.ok, "{deleted:?}");
    assert!(harness.store.thread(&id).unwrap().is_none());
    let before = harness.store.newest_seq().unwrap();
    for record in &delayed {
        harness.service.ingest(&id, record).unwrap();
    }
    assert_eq!(
        harness.store.newest_seq().unwrap(), before,
        "deleted threads must publish neither state nor runtime updates",
    );
    assert!(harness.store.thread(&id).unwrap().is_none());
    assert!(harness.store.threads().unwrap().is_empty());
    for (index, record) in delayed.iter().enumerate() {
        let unknown = Record {
            epoch: "unregistered-runtime".into(),
            epoch_seq: index as u64 + 1,
            value: record.value.clone(),
        };
        harness.service.ingest("unregistered-thread", &unknown).unwrap();
    }
    assert_eq!(harness.store.newest_seq().unwrap(), before);
    assert!(harness.store.thread("unregistered-thread").unwrap().is_none());
}

#[test]
fn an_old_runtime_exit_cannot_fail_a_new_submission_before_its_runtime_is_ready() {
    let harness = Harness::new("submit-old-exit");
    let (id, delayed) = completed_thread_with_delayed_records(&harness);
    let pending = harness.pause(request(
        "second", Method::ThreadsSubmit, json!({ "threadId": id, "text": "Second turn" }),
    ));
    let accepted = pending.accepted.clone();
    for record in delayed.iter().filter(|record| record.value["type"] == "process_exit") {
        harness.service.ingest(&id, record).unwrap();
    }
    let shell = harness.shell(&id);
    assert_eq!(shell.run.as_ref().unwrap().id, accepted.run_id);
    assert_eq!(shell.run.as_ref().unwrap().status, RunStatus::Preparing);
    assert_eq!(harness.messages(&id).last().unwrap().id, accepted.message_id);
    ids_match(&pending.finish(), &accepted);
    let shell = harness.wait_for_closed_run(&id);
    assert_eq!(shell.run.unwrap().status, RunStatus::Completed);
    assert_eq!(prompts_in(&harness.workspace).len(), 2);
}

#[test]
fn an_old_state_cannot_change_the_session_of_a_new_unbound_submission() {
    let harness = Harness::new("submit-old-state");
    let (id, delayed) = completed_thread_with_delayed_records(&harness);
    let mut stale = delayed.into_iter().find(|record| record.value["command"] == "get_state").unwrap();
    stale.value["data"]["sessionFile"] = json!("/stale-generation/session.jsonl");
    stale.value["data"]["model"] = json!({ "provider": "stale", "id": "old", "name": "Old" });
    let pending = harness.pause(request(
        "second", Method::ThreadsSubmit, json!({ "threadId": id, "text": "Second turn" }),
    ));
    let accepted = pending.accepted.clone();
    let before = harness.shell(&id);
    harness.service.ingest(&id, &stale).unwrap();
    let after = harness.shell(&id);
    assert_eq!(after.session_file, before.session_file);
    assert_eq!(after.model, before.model);
    assert_eq!(after.run.unwrap().status, RunStatus::Preparing);
    ids_match(&pending.finish(), &accepted);
    harness.wait_for_closed_run(&id);
}

#[test]
fn the_bound_preparation_runtime_can_report_its_own_exit_before_the_fold_starts() {
    let harness = Harness::new("submit-bound-exit");
    let mut accepted = None;
    let response = harness.execute(&harness.new_request("submit", "Known preparation failure"), |progress| {
        match progress {
            ServiceProgress::Accepted(value) => accepted = Some(value.clone()),
            ServiceProgress::RuntimeReady { thread_id } => {
                let records = harness.service.take_records(thread_id).unwrap();
                harness.service.close_runtime(thread_id);
                let records: Vec<_> = records.try_iter().collect();
                let exit = records.iter().find(|record| record.value["type"] == "process_exit").unwrap();
                assert_eq!(
                    harness.store.runtime(thread_id).unwrap().unwrap().epoch.as_deref(),
                    Some(exit.epoch.as_str()),
                    "the process is bound before RuntimeReady exposes its stream",
                );
                for record in &records {
                    harness.service.ingest(thread_id, record).unwrap();
                }
                assert_eq!(harness.shell(thread_id).run.unwrap().status, RunStatus::Failed);
            }
        }
    });
    failed_before_prompt(&harness, &response, &accepted.unwrap());
}

#[test]
fn a_legacy_runtime_restart_can_publish_state_after_a_submission() {
    let harness = Harness::new("submit-legacy-epoch");
    let (id, delayed) = completed_thread_with_delayed_records(&harness);
    let old_epoch = delayed.last().unwrap().epoch.clone();
    assert_eq!(
        harness.store.runtime(&id).unwrap().unwrap().epoch.as_deref(),
        Some(old_epoch.as_str()),
        "the row still belongs to the previous submission's process",
    );
    let changed = harness.service.execute(&request(
        "legacy-selection",
        Method::PiSetModel,
        json!({ "threadId": id, "provider": "fake", "modelId": "other" }),
    ));
    assert!(changed.ok, "{changed:?}");
    let records = harness.service.take_records(&id).unwrap();
    let before = harness.store.newest_seq().unwrap();
    let mut states = 0;
    while states < 2 {
        let record = records.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_ne!(record.epoch, old_epoch);
        if record.value["command"] == "get_state" {
            states += 1;
        }
        harness.service.ingest(&id, &record).unwrap();
    }
    assert!(harness.store.newest_seq().unwrap() > before);
    assert_eq!(harness.shell(&id).model.unwrap().provider, "fake");
    let reset = harness.service.execute(&request(
        "legacy-new-session", Method::PiNewSession, json!({ "threadId": id }),
    ));
    assert!(reset.ok, "{reset:?}");
}

#[test]
fn startup_refusal_keeps_the_admitted_prompt_and_fails_without_dispatching_it() {
    let harness = Harness::new("submit-startup-refused");
    harness.marker(".refuse");
    let original = harness.new_request("submit", "Survive startup failure");
    let pending = harness.pause(original.clone());
    let accepted = pending.accepted.clone();
    let response = pending.finish();
    failed_before_prompt(&harness, &response, &accepted);
    assert_eq!(asked_in(&harness.workspace), ["get_state"]);
    let replay = harness.service.execute(&original);
    assert_eq!(replay.error, response.error);
    assert_eq!(asked_in(&harness.workspace), ["get_state"]);
}

#[test]
fn a_new_thread_starts_on_the_work_mode_in_its_first_submission() {
    let harness = Harness::new("submit-work-mode");
    let mut submission = harness.new_request("submit", "Start in supervised mode");
    submission.payload["initialWorkMode"] = json!("supervised");
    let mut accepted = None;
    let response = harness.execute(&submission, |progress| {
        if let ServiceProgress::Accepted(value) = progress {
            accepted = Some(value.clone());
        }
    });
    assert!(response.ok, "{response:?}");
    let accepted = accepted.expect("an admitted submission");
    assert_eq!(harness.shell(&accepted.thread_id).work_mode, "supervised");
}

#[test]
fn a_work_mode_the_agent_does_not_offer_is_refused_before_the_thread_exists() {
    let harness = Harness::new("submit-work-mode-refused");
    let mut submission = harness.new_request("submit", "Do not start");
    submission.payload["initialWorkMode"] = json!("not-a-mode");
    let response = harness.execute(&submission, |_| {});
    assert!(!response.ok, "{response:?}");
    assert_eq!(response.error.expect("an error").code, ErrorCode::BadRequest);
    assert!(prompts_in(&harness.workspace).is_empty());
}

#[test]
fn initial_selection_refusal_stops_before_thinking_configuration_or_first_prompt() {
    let harness = Harness::new("submit-config-refused");
    let mut submission = harness.new_request("submit", "Survive configuration failure");
    submission.payload["initialSession"] = json!({
        "model": { "provider": "fake", "id": "other", "name": "Other" }, "thinkingLevel": "high",
    });
    let mut accepted = None;
    let response = harness.execute(&submission, |progress| match progress {
        ServiceProgress::Accepted(value) => accepted = Some(value.clone()),
        ServiceProgress::RuntimeReady { .. } => harness.marker(".refuse"),
    });
    failed_before_prompt(&harness, &response, &accepted.unwrap());
    assert_eq!(asked_in(&harness.workspace), ["get_state", "set_model"]);
}

#[test]
fn a_prompt_timeout_is_unknown_and_the_same_command_cannot_send_another_prompt() {
    let harness = Harness::with_timeout("submit-prompt-timeout", Duration::from_millis(100));
    harness.marker(".slow_prompt");
    let original = harness.new_request("submit", "One possibly delivered prompt");
    let mut accepted = None;
    let response = harness.execute(&original, |progress| {
        if let ServiceProgress::Accepted(value) = progress {
            accepted = Some(value.clone());
        }
    });
    let accepted = accepted.unwrap();
    assert!(!response.ok, "{response:?}");
    let error = response.error.as_ref().unwrap();
    assert_eq!(error.code, ErrorCode::Timeout);
    assert_eq!(error.retry, Retry::Never);
    let details = error.details.as_ref().unwrap();
    assert_eq!(details["promptDispatched"], true);
    assert_eq!(details["outcomeUnknown"], true);
    assert_eq!(details["runId"], accepted.run_id);
    assert_eq!(details["messageId"], accepted.message_id);
    let receipt = harness.store.receipt("submit").unwrap().unwrap();
    assert_eq!(receipt.state, ReceiptState::Unknown);
    let run = harness.shell(&accepted.thread_id).run.unwrap();
    assert_eq!(run.id, accepted.run_id);
    assert_eq!(run.status, RunStatus::Interrupted);
    assert!(run.outcome_unknown);
    let replay = harness.service.execute(&original);
    let error = replay.error.unwrap();
    assert_eq!(error.code, ErrorCode::OutcomeUnknown);
    assert_eq!(error.retry, Retry::Never);
    assert_eq!(prompts_in(&harness.workspace).len(), 1);

    let competing = harness.service.execute(&request(
        "submit-during-unknown",
        Method::ThreadsSubmit,
        json!({ "threadId": accepted.thread_id, "text": "Do not replace the unknown turn" }),
    ));
    assert!(!competing.ok, "{competing:?}");
    assert_eq!(competing.error.unwrap().code, ErrorCode::Conflict);
    assert_eq!(harness.messages(&accepted.thread_id).len(), 1);

    // The fake Pi sleeps before acknowledging, then emits the actual turn. Keep
    // its runtime and fold alive until that late stream, rather than stopping it
    // immediately after the request timeout.
    assert!(
        wait_until(
            || harness
                .shell(&accepted.thread_id)
                .run
                .as_ref()
                .is_some_and(|run| {
                    run.id == accepted.run_id && run.status == RunStatus::Completed
                }),
            Duration::from_secs(5),
        ),
        "late stream did not complete the admitted run: {:?}; runtime: {:?}; requests: {:?}",
        harness.shell(&accepted.thread_id),
        harness.store.runtime(&accepted.thread_id).unwrap(),
        asked_in(&harness.workspace),
    );
    let completed = harness.shell(&accepted.thread_id).run.unwrap();
    assert_eq!(completed.id, accepted.run_id);
    assert_eq!(completed.status, RunStatus::Completed);
    assert!(!completed.outcome_unknown);
    assert!(completed.started_at_ms.is_some());
    assert!(completed.completed_at_ms.is_some());
    let messages = harness.messages(&accepted.thread_id);
    let users: Vec<_> = messages
        .iter()
        .filter(|message| message.role == MessageRole::User)
        .collect();
    assert_eq!(
        users.len(),
        1,
        "late Pi echo duplicated the admitted user row: {messages:?}"
    );
    assert_eq!(users[0].id, accepted.message_id);
    assert!(messages
        .iter()
        .all(|message| message.run_id.as_deref() == Some(accepted.run_id.as_str())));
    assert!(messages
        .iter()
        .any(|message| message.role == MessageRole::Assistant));
    assert_eq!(
        harness.store.receipt("submit").unwrap().unwrap().state,
        ReceiptState::Unknown,
        "a late stream must not rewrite the original request's unknown acknowledgement"
    );
    let replay_after_stream = harness.service.execute(&original);
    let error = replay_after_stream.error.unwrap();
    assert_eq!(error.code, ErrorCode::OutcomeUnknown);
    assert_eq!(error.retry, Retry::Never);
    assert_eq!(prompts_in(&harness.workspace).len(), 1);
}

#[test]
fn a_thread_continues_once_the_unknown_run_process_is_gone() {
    let harness = Harness::with_timeout("submit-unknown-after-exit", Duration::from_millis(100));
    harness.marker(".slow_prompt");
    let first = harness.new_request("submit-first", "One possibly delivered prompt");
    let mut accepted = None;
    let response = harness.execute(&first, |progress| {
        if let ServiceProgress::Accepted(value) = progress {
            accepted = Some(value.clone());
        }
    });
    let accepted = accepted.unwrap();
    assert!(!response.ok, "{response:?}");
    assert!(harness.shell(&accepted.thread_id).run.unwrap().outcome_unknown);

    // The process that could still report the turn goes away. That resolves the
    // run as an interruption; it must not leave the thread closed for good.
    harness.service.close_runtime(&accepted.thread_id);
    assert!(
        wait_until(
            || harness
                .shell(&accepted.thread_id)
                .run
                .as_ref()
                .is_some_and(|run| run.status == RunStatus::Interrupted && !run.outcome_unknown),
            Duration::from_secs(5),
        ),
        "the exit did not resolve the unknown run: {:?}",
        harness.shell(&accepted.thread_id)
    );

    std::fs::remove_file(harness.workspace.join(".slow_prompt")).unwrap();
    let second = harness.execute(
        &request(
            "submit-second",
            Method::ThreadsSubmit,
            json!({ "threadId": accepted.thread_id, "text": "Continue after the process died" }),
        ),
        |_| {},
    );
    assert!(second.ok, "{second:?}");
    assert!(
        wait_until(
            || harness
                .shell(&accepted.thread_id)
                .run
                .as_ref()
                .is_some_and(|run| run.status == RunStatus::Completed),
            Duration::from_secs(5),
        ),
        "the replacement run did not finish: {:?}",
        harness.shell(&accepted.thread_id)
    );
    let run = harness.shell(&accepted.thread_id).run.unwrap();
    assert_ne!(run.id, accepted.run_id, "the new prompt did not start its own run");
    assert!(harness
        .messages(&accepted.thread_id)
        .iter()
        .any(|message| message.role == MessageRole::User
            && message.plain_text().contains("Continue after the process died")));
}

#[test]
fn failure_projection_write_error_preserves_the_unknown_prompt_outcome_and_receipt() {
    let harness = Harness::with_timeout(
        "submit-failure-projection-fault",
        Duration::from_millis(100),
    );
    harness.marker(".slow_prompt");
    let fault = rusqlite::Connection::open(harness.store.path()).unwrap();
    fault
        .execute_batch(
            "CREATE TRIGGER reject_interrupted_submission BEFORE INSERT ON events
         WHEN NEW.kind = 'runUpsert'
           AND json_extract(NEW.payload_json, '$.body.run.status') = 'interrupted'
           AND json_extract(NEW.payload_json, '$.body.run.outcomeUnknown') = 1
         BEGIN SELECT RAISE(FAIL, 'injected failure projection write'); END;",
        )
        .unwrap();
    let original = harness.new_request("submit", "Preserve the uncertain dispatch outcome");
    let mut accepted = None;
    let response = harness.execute(&original, |progress| {
        if let ServiceProgress::Accepted(value) = progress {
            accepted = Some(value.clone());
        }
    });
    let accepted = accepted.unwrap();
    assert!(!response.ok, "{response:?}");
    let error = response.error.as_ref().unwrap();
    assert_eq!(
        error.code,
        ErrorCode::Timeout,
        "the secondary store error replaced the prompt outcome: {error:?}"
    );
    assert_eq!(error.retry, Retry::Never);
    let details = error
        .details
        .as_ref()
        .expect("the prompt's dispatch details must survive projection failure");
    assert_eq!(details["threadId"], accepted.thread_id);
    assert_eq!(details["runId"], accepted.run_id);
    assert_eq!(details["messageId"], accepted.message_id);
    assert_eq!(details["promptDispatched"], true);
    assert_eq!(details["outcomeUnknown"], true);
    let receipt = harness.store.receipt("submit").unwrap().unwrap();
    assert_eq!(
        receipt.state,
        ReceiptState::Unknown,
        "a dispatched prompt cannot become a known Failed receipt"
    );
    assert_eq!(
        receipt.thread_id.as_deref(),
        Some(accepted.thread_id.as_str())
    );
    assert_eq!(harness.shell(&accepted.thread_id).run.unwrap().status, RunStatus::Starting,
        "the injected failure must reject the Interrupted projection without blocking admission or receipt writes");
    let interrupted_events: i64 = fault
        .query_row(
            "SELECT COUNT(*) FROM events WHERE kind = 'runUpsert'
         AND json_extract(payload_json, '$.body.run.status') = 'interrupted'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(interrupted_events, 0);
    let replay = harness.service.execute(&original);
    let error = replay.error.unwrap();
    assert_eq!(error.code, ErrorCode::OutcomeUnknown);
    assert_eq!(error.retry, Retry::Never);
    assert_eq!(prompts_in(&harness.workspace).len(), 1);
    assert_eq!(harness.messages(&accepted.thread_id).len(), 1);
    fault
        .execute_batch("DROP TRIGGER reject_interrupted_submission")
        .unwrap();
}

#[test]
fn a_handled_prompt_closes_the_admitted_run_without_waiting_for_agent_start() {
    let harness = Harness::new("submit-handled");
    harness.marker(".handled_prompt");
    let submission = harness.new_request("submit", "Handled by an extension");
    let mut accepted = None;
    let response = harness.execute(&submission, |progress| {
        if let ServiceProgress::Accepted(value) = progress {
            accepted = Some(value.clone());
        }
    });
    let accepted = accepted.unwrap();
    ids_match(&response, &accepted);
    assert_eq!(response.data.unwrap()["disposition"], "handled");
    let shell = harness.wait_for_closed_run(&accepted.thread_id);
    let run = shell.run.unwrap();
    assert_eq!(run.id, accepted.run_id);
    assert_eq!(run.status, RunStatus::Completed);
    assert!(run.completed_at_ms.is_some());
    assert_eq!(harness.messages(&accepted.thread_id).len(), 1);
    assert_eq!(asked_in(&harness.workspace), ["get_state", "prompt"]);
}

#[test]
fn resume_is_confirmed_before_initial_choices_and_the_complete_first_prompt_is_sent() {
    let harness = Harness::new("submit-resume-order");
    let mut submission = harness.new_request("submit", "First resumed prompt");
    let resume = harness.scratch.path().join("selected-session.jsonl");
    submission.payload["sessionFile"] = json!(resume);
    submission.payload["initialSession"] = json!({
        "model": { "provider": "fake", "id": "other", "name": "Other" }, "thinkingLevel": "high",
    });
    submission.payload["images"] = json!([{ "data": "aGVsbG8=", "mimeType": "image/png" }]);
    let mut accepted = None;
    let response = harness.execute(&submission, |progress| {
        if let ServiceProgress::Accepted(value) = progress {
            assert_eq!(
                harness.shell(&value.thread_id).session_file.as_deref(),
                resume.to_str()
            );
            accepted = Some(value.clone());
        }
    });
    let accepted = accepted.unwrap();
    ids_match(&response, &accepted);
    assert_eq!(
        asked_in(&harness.workspace),
        [
            "get_state",
            "switch_session",
            "get_state",
            "set_model",
            "set_thinking_level",
            "get_state",
            "prompt",
        ]
    );
    let prompts = prompts_in(&harness.workspace);
    assert_eq!(prompts.len(), 1);
    assert_eq!(prompts[0]["message"], "First resumed prompt");
    assert_eq!(
        prompts[0]["images"],
        json!([{ "type": "image", "data": "aGVsbG8=", "mimeType": "image/png" }])
    );
    harness.wait_for_closed_run(&accepted.thread_id);
    let users: Vec<_> = harness
        .messages(&accepted.thread_id)
        .into_iter()
        .filter(|message| message.role == MessageRole::User)
        .collect();
    assert_eq!(users.len(), 1);
    assert_eq!(users[0].id, accepted.message_id);
    assert_eq!(
        users[0].content,
        MessageContent::Blocks(vec![
            ContentBlock::Text {
                text: "First resumed prompt".into()
            },
            ContentBlock::Image {
                data: "aGVsbG8=".into(),
                mime_type: "image/png".into()
            },
        ])
    );
}

#[test]
fn a_prompt_carries_its_files_to_the_agent_and_the_row() {
    let harness = Harness::new("submit-files");
    let mut submission = harness.new_request("submit-files", "Read the attachment");
    submission.payload["files"] = json!([{
        "name": "notes.txt", "mimeType": "text/plain", "data": "aGVsbG8=",
    }]);
    let mut accepted = None;
    let response = harness.execute(&submission, |progress| {
        if let ServiceProgress::Accepted(value) = progress {
            accepted = Some(value.clone());
        }
    });
    let accepted = accepted.unwrap();
    ids_match(&response, &accepted);

    let prompts = prompts_in(&harness.workspace);
    assert_eq!(prompts.len(), 1);
    let message = prompts[0]["message"].as_str().expect("a prompt message");
    assert!(message.starts_with("Read the attachment\n\nAttached files:\n- "), "{message}");

    let users: Vec<_> = harness
        .messages(&accepted.thread_id)
        .into_iter()
        .filter(|message| message.role == MessageRole::User)
        .collect();
    assert_eq!(users.len(), 1);
    let blocks = users[0].content.blocks().expect("a block body");
    let file = blocks
        .iter()
        .find_map(|block| match block {
            ContentBlock::File { name, mime_type, size, path } => Some((name, mime_type, size, path)),
            _ => None,
        })
        .expect("a file block");
    assert_eq!(file.0, "notes.txt");
    assert_eq!(file.1, "text/plain");
    assert_eq!(*file.2, 5);
    assert_eq!(std::fs::read_to_string(file.3).unwrap(), "hello");
}

#[test]
fn stored_files_outside_the_attachments_directory_are_refused() {
    let harness = Harness::new("submit-stored-traversal");
    let attachments = harness.scratch.path().join("attachments");
    std::fs::create_dir_all(&attachments).unwrap();
    let victim = harness.scratch.path().join("victim.txt");
    std::fs::write(&victim, "keep me").unwrap();
    // Lexically under `attachments`, but resolves to the sibling of the root.
    let traversal = attachments.join("..").join("victim.txt");
    let submission = request(
        "traversal",
        Method::ThreadsSubmit,
        json!({
            "title": "A submitted thread",
            "workspace": harness.workspace,
            "text": "Read the attachment",
            "storedFiles": [{
                "name": "victim.txt",
                "mimeType": "text/plain",
                "size": 7,
                "path": traversal.to_string_lossy(),
            }],
        }),
    );
    let response = harness.execute(&submission, |_| {});
    assert!(!response.ok);
    assert_eq!(response.error.expect("an error").code, ErrorCode::BadRequest);
    assert_eq!(
        std::fs::read_to_string(&victim).unwrap(),
        "keep me",
        "a refused path must not delete a file outside the attachments directory"
    );
}

#[test]
fn a_promoted_file_uses_the_path_the_daemon_already_stored() {
    let harness = Harness::new("submit-stored-file");
    let directory = harness.scratch.path().join("attachments").join("stored");
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join("notes.txt");
    std::fs::write(&path, "hello").unwrap();
    let mut submission = harness.new_request("submit-stored-file", "Read the attachment");
    submission.payload["storedFiles"] = json!([{
        "name": "notes.txt",
        "mimeType": "text/plain",
        "size": 5,
        "path": path.to_string_lossy(),
    }]);
    let response = harness.execute(&submission, |_| {});
    assert!(response.ok, "{response:?}");

    let prompts = prompts_in(&harness.workspace);
    assert!(prompts[0]["message"]
        .as_str()
        .is_some_and(|message| message.contains(path.to_string_lossy().as_ref())));
}

#[test]
fn submitting_to_an_existing_thread_preserves_its_identity_and_creates_one_new_run() {
    let harness = Harness::new("submit-existing-thread");
    let registered = harness.service.execute(&request(
        "register",
        Method::ProjectsRegister,
        json!({
            "path": harness.workspace, "projectId": "existing-project",
        }),
    ));
    assert!(registered.ok, "{registered:?}");
    let created = harness.service.execute(&request(
        "create",
        Method::ThreadsCreate,
        json!({
            "title": "Keep this existing thread", "projectId": "existing-project",
        }),
    ));
    assert!(created.ok, "{created:?}");
    let id = created.data.unwrap()["threadId"]
        .as_str()
        .unwrap()
        .to_owned();
    let pending = harness.pause(request(
        "submit",
        Method::ThreadsSubmit,
        json!({
            "threadId": id, "text": "A turn in an existing thread",
        }),
    ));
    let accepted = pending.accepted.clone();
    assert_eq!(accepted.thread_id, id);
    assert_eq!(harness.store.threads().unwrap().len(), 1);
    assert_eq!(harness.shell(&id).title, "Keep this existing thread");
    ids_match(&pending.finish(), &accepted);
    assert_eq!(prompts_in(&harness.workspace).len(), 1);
}

#[test]
fn worktree_submission_persists_the_actual_checkout_before_booting_pi_there() {
    let scratch = Scratch::new("submit-worktree-isolation");
    let managed = scratch.path().join("managed-worktrees");
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "worktree_submission_fixture_child",
            "--ignored",
            "--nocapture",
        ])
        .env("NEXO_WORKTREES_DIR", &managed)
        .env("NEXO_SUBMISSION_WORKTREE_FIXTURE", &managed)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "worktree fixture failed:\n{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
#[ignore = "run by the parent test in a process with isolated NEXO_WORKTREES_DIR"]
fn worktree_submission_fixture_child() {
    let managed = PathBuf::from(
        std::env::var_os("NEXO_SUBMISSION_WORKTREE_FIXTURE")
            .expect("only the isolated fixture parent should run this test"),
    );
    assert_eq!(
        std::env::var_os("NEXO_WORKTREES_DIR").unwrap(),
        managed.as_os_str()
    );
    let harness = Harness::new("submit-worktree");
    git(&harness.workspace, &["init", "--quiet", "-b", "main"]);
    git(
        &harness.workspace,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "fixture",
        ],
    );
    // The executable observes SQLite before delegating to fake_pi. An after-boot
    // callback alone could not establish that the path was durable at spawn time.
    let observer = harness.scratch.write("observe-boot.py", r#"import json, os, sqlite3, sys
from pathlib import Path
connection = sqlite3.connect(sys.argv[1])
rows = connection.execute('SELECT id, worktree_path, status FROM threads WHERE worktree_path IS NOT NULL').fetchall()
row = next((row for row in rows if Path(row[1]).resolve() == Path.cwd().resolve()), None)
Path(sys.argv[2]).write_text(json.dumps({'cwd': os.getcwd(), 'thread': row}))
connection.close()
os.execv(sys.argv[3], [sys.argv[3], *sys.argv[4:]])
"#);
    let boot_log = harness.scratch.path().join("boot.json");
    let program = harness.scratch.write(
        "observed-pi",
        &format!(
            "#!/bin/sh\nexec python3 {} {} {} {} \"$@\"\n",
            shell_quote(&observer),
            shell_quote(harness.store.path()),
            shell_quote(&boot_log),
            shell_quote(&harness.scratch.path().join("pi")),
        ),
    );
    let mut environment = harness.service.environment();
    environment.set_configured_pi(program.to_str());
    harness.service.set_environment(environment);
    let mut submission = harness.new_request("submit", "First prompt in a managed checkout");
    submission.payload["worktree"] = json!({
        "workspace": harness.workspace, "branch": "feature/submission", "baseRef": "main", "startFromOrigin": false,
    });
    let mut accepted = None;
    let response = harness.execute(&submission, |progress| {
        if let ServiceProgress::Accepted(value) = progress {
            accepted = Some(value.clone());
        }
    });
    let accepted = accepted.unwrap();
    ids_match(&response, &accepted);
    let shell = harness.shell(&accepted.thread_id);
    let worktree = PathBuf::from(shell.worktree_path.as_ref().unwrap());
    assert!(
        worktree
            .canonicalize()
            .unwrap()
            .starts_with(managed.canonicalize().unwrap()),
        "{}",
        worktree.display()
    );
    assert_eq!(shell.branch.as_deref(), Some("feature/submission"));
    let boot: Value = serde_json::from_slice(&std::fs::read(&boot_log).unwrap()).unwrap();
    assert_eq!(
        PathBuf::from(boot["cwd"].as_str().unwrap())
            .canonicalize()
            .unwrap(),
        worktree.canonicalize().unwrap()
    );
    assert_eq!(boot["thread"][0], accepted.thread_id);
    assert_eq!(boot["thread"][1], json!(worktree));
    assert_eq!(boot["thread"][2], "preparing");
    assert_eq!(asked_in(&worktree), ["get_state", "prompt"]);
    assert!(asked_in(&harness.workspace).is_empty());
    assert_eq!(
        prompts_in(&worktree)[0]["message"],
        "First prompt in a managed checkout"
    );
}

#[test]
fn failed_submission_preserves_preexisting_stored_files_and_scopes_existing_threads() {
    let harness = Harness::new("submit-stored-preserve");
    // Create a thread and put a stored attachment in another thread's directory.
    let other_dir = harness.scratch.path().join("attachments").join("other-thread");
    std::fs::create_dir_all(&other_dir).unwrap();
    let other_file = other_dir.join("keep.txt");
    std::fs::write(&other_file, "do not delete").unwrap();

    // A submission naming a missing existing thread must reject another thread's
    // stored file AND leave it untouched on disk.
    let missing_existing = request(
        "cross-thread",
        Method::ThreadsSubmit,
        json!({
            "threadId": "missing-thread",
            "text": "Read it",
            "storedFiles": [{
                "name": "keep.txt",
                "mimeType": "text/plain",
                "size": 13,
                "path": other_file.to_string_lossy(),
            }],
        }),
    );
    let response = harness.execute(&missing_existing, |_| {});
    assert!(!response.ok);
    assert_eq!(response.error.expect("error").code, ErrorCode::BadRequest);
    assert_eq!(
        std::fs::read_to_string(&other_file).unwrap(),
        "do not delete",
        "cross-thread stored file must be rejected without deleting it"
    );

    // Even when a stored file belongs to the named thread, a failed admission
    // (missing thread row) must NOT delete pre-existing storedFiles.
    let own_dir = harness.scratch.path().join("attachments").join("ghost-thread");
    std::fs::create_dir_all(&own_dir).unwrap();
    let own_file = own_dir.join("mine.txt");
    std::fs::write(&own_file, "still mine").unwrap();
    let failed_admission = request(
        "failed-admission",
        Method::ThreadsSubmit,
        json!({
            "threadId": "ghost-thread",
            "text": "Read it",
            "storedFiles": [{
                "name": "mine.txt",
                "mimeType": "text/plain",
                "size": 10,
                "path": own_file.to_string_lossy(),
            }],
        }),
    );
    let response = harness.execute(&failed_admission, |_| {});
    assert!(!response.ok);
    assert_eq!(response.error.expect("error").code, ErrorCode::NotFound);
    assert_eq!(
        std::fs::read_to_string(&own_file).unwrap(),
        "still mine",
        "failed admission must not delete pre-existing storedFiles"
    );
}

fn shell_quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

fn git(workspace: &Path, args: &[&str]) {
    let output = std::process::Command::new("git")
        .current_dir(workspace)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}
