//! Every agent inherits durable submission and threadless catalog reads.
//!
//! Each scenario runs in a child with all four agent binaries pinned to the
//! project's fakes. Neither process-wide environment changes nor real agents are
//! needed. The DSH fake acknowledges prompts but emits no turn journal; its case
//! checks submission completion, while the other fakes also finish the turn.

#![cfg(unix)]

use nexo_core::env::{Environment, EnvironmentConfig};
use nexo_core::runtime::RuntimeManager;
use nexo_core::testkit::{wait_until, Scratch};
use nexo_proto::entities::{
    AgentKind, Message, MessageContent, MessageRole, Model, RunStatus, RuntimeState, ThreadShell,
};
use nexo_proto::envelope::{Request, Response, SubmissionAccepted};
use nexo_proto::methods::Method;
use nexo_proto::pages::PageRequest;
use nexo_proto::receipt::ReceiptState;
use nexo_service::{Service, ServiceProgress};
use nexo_store::{Store, StoreOptions};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap()
}

fn isolated(agent: AgentKind) {
    let scratch = Scratch::new(&format!("agent-submission-{}", agent.as_str()));
    let root = repo();
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "agent_submission_fixture_child",
            "--ignored",
            "--nocapture",
        ])
        .env("NEXO_AGENT_SUBMISSION_FIXTURE", agent.as_str())
        .env("NEXO_STATE_DIR", scratch.path())
        .env("PI_BINARY", root.join("tests/support/fake-pi"))
        .env("DSH_BINARY", root.join("tests/support/fake-dsh"))
        .env("CODEX_BINARY", root.join("tests/support/fake-codex"))
        .env("CLAUDE_BINARY", root.join("tests/support/fake-claude"))
        .env("OMP_BINARY", root.join("tests/support/fake-omp"))
        .env("EI_BINARY", root.join("tests/support/fake-ei"))
        .env_remove("NEXO_TEST_PI_STARTUP_DELAY_SECONDS")
        .env_remove("NEXO_TEST_DSH_FAIL_SELECTION_ONCE")
        .env_remove("NEXO_TEST_DSH_SESSION_DELAY_MS")
        .env_remove("NEXO_TEST_DSH_SELECTION_DELAY_MS")
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{} submission fixture failed:\n{}\n{}",
        agent.as_str(),
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr),
    );
}

#[test]
fn pi_inherits_durable_submission_and_threadless_catalogs() {
    isolated(AgentKind::Pi);
}

#[test]
fn dsh_inherits_durable_submission_and_threadless_catalogs() {
    isolated(AgentKind::Dsh);
}

#[test]
fn codex_resumes_by_id_and_a_mid_turn_permission_change_is_recorded() {
    isolated(AgentKind::Codex);
}

#[test]
fn claude_resumes_by_id_and_inherits_durable_submission_and_threadless_catalogs() {
    isolated(AgentKind::Claude);
}

#[test]
fn omp_inherits_durable_submission_and_threadless_catalogs() {
    isolated(AgentKind::Omp);
}

#[test]
fn ei_inherits_durable_submission_and_threadless_catalogs() {
    isolated(AgentKind::Ei);
}

struct Harness {
    state_dir: PathBuf,
    workspace: PathBuf,
    store: Arc<Store>,
    service: Arc<Service>,
    folders: Vec<JoinHandle<()>>,
}

impl Harness {
    fn new() -> Self {
        let state_dir = PathBuf::from(std::env::var_os("NEXO_STATE_DIR").unwrap());
        let workspace = state_dir.join("checkout");
        std::fs::create_dir(&workspace).unwrap();
        let environment = Environment::detect(EnvironmentConfig {
            pi_binary: Some(std::env::var("PI_BINARY").unwrap()),
            extra_path: Vec::new(),
            ..Default::default()
        });
        let store = Arc::new(
            Store::open(&StoreOptions {
                state_dir: &state_dir,
                daemon_version: "agent-submission-test",
            })
            .unwrap(),
        );
        let service = Arc::new(
            Service::new(Arc::clone(&store), RuntimeManager::new(environment, 1))
                .with_request_timeout(Duration::from_secs(5)),
        );
        Self {
            state_dir,
            workspace,
            store,
            service,
            folders: Vec::new(),
        }
    }

    fn shell(&self, thread_id: &str) -> ThreadShell {
        self.store.thread(thread_id).unwrap().unwrap()
    }

    fn catalog(&self, command: &str, method: Method, payload: Value) -> Value {
        let response = self.service.execute(&request(command, method, payload));
        assert!(response.ok, "{response:?}");
        assert!(self.store.receipt(command).unwrap().is_none());
        let data = response.data.unwrap()["data"].clone();
        assert!(data.get("problem").is_none(), "{data}");
        data
    }

    fn submit(
        &mut self,
        submission: &Request,
        agent: AgentKind,
        resume: Option<&str>,
        text: &str,
    ) -> (Response, SubmissionAccepted) {
        let service = Arc::clone(&self.service);
        let mut admitted = None;
        let response = service.execute_with_progress(submission, |progress| match progress {
            ServiceProgress::Accepted(accepted) => {
                assert!(admitted.is_none(), "submission was admitted twice");
                // A separate connection proves the callback follows the commit,
                // rather than just observing the service's in-memory projector.
                let durable = Store::open(&StoreOptions {
                    state_dir: &self.state_dir,
                    daemon_version: "independent-submission-reader",
                })
                .unwrap();
                let shell = durable.thread(&accepted.thread_id).unwrap().unwrap();
                assert_eq!(shell.agent, agent);
                let run = shell.run.as_ref().unwrap();
                assert_eq!(run.id, accepted.run_id);
                assert_eq!(run.status, RunStatus::Preparing);
                assert!(run.started_at_ms.is_none());
                assert!(run.completed_at_ms.is_none());
                if let Some(resume) = resume {
                    assert_eq!(shell.session_id.as_deref(), Some(resume));
                    assert!(shell.session_file.is_none());
                }
                assert_eq!(shell.message_count, 1);
                assert_eq!(messages(&durable, &accepted.thread_id).len(), 1);
                assert_user(&durable, &accepted, text);
                let receipt = durable.receipt(&accepted.command_id).unwrap().unwrap();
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
                assert!(service.take_records(&accepted.thread_id).is_none());
                admitted = Some(accepted);
            }
            ServiceProgress::RuntimeReady { thread_id } => {
                let records = service
                    .take_records(&thread_id)
                    .expect("a new submission must expose one record stream");
                let service = Arc::clone(&service);
                self.folders.push(std::thread::spawn(move || {
                    service.fold(&thread_id, &records)
                }));
            }
        });
        (response, admitted.expect("threads.submit omitted Accepted"))
    }

    fn close_runtime(&mut self, thread_id: &str) {
        self.service.close_runtime(thread_id);
        self.join_folders();
    }

    fn join_folders(&mut self) {
        for folder in self.folders.drain(..) {
            folder.join().unwrap();
        }
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        self.service.shutdown();
        self.join_folders();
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

fn messages(store: &Store, thread_id: &str) -> Vec<Message> {
    store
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

fn assert_user(store: &Store, accepted: &SubmissionAccepted, text: &str) {
    let messages = messages(store, &accepted.thread_id);
    let users: Vec<_> = messages
        .iter()
        .filter(|message| message.role == MessageRole::User)
        .collect();
    assert_eq!(users.len(), 1, "duplicated admitted user row: {messages:?}");
    assert_eq!(users[0].id, accepted.message_id);
    assert_eq!(users[0].run_id.as_deref(), Some(accepted.run_id.as_str()));
    assert_eq!(users[0].content, MessageContent::Text(text.into()));
    assert!(messages
        .iter()
        .all(|message| message.run_id.as_deref() == Some(accepted.run_id.as_str())));
}

fn chosen_route(catalog: &Value) -> (Model, String) {
    let row = catalog["models"]
        .as_array()
        .unwrap()
        .iter()
        .rev()
        .find(|row| {
            row["levels"]
                .as_array()
                .is_some_and(|levels| !levels.is_empty())
        })
        .expect("the live fake catalog must offer a model with effort");
    let model = serde_json::from_value(row.clone()).unwrap();
    let effort = row["levels"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned();
    (model, effort)
}

fn record_codex_permission_change(harness: &Harness, thread_id: &str) {
    assert!(
        wait_until(
            || harness.shell(thread_id).run.as_ref().unwrap().status == RunStatus::Running,
            Duration::from_secs(3),
        ),
        "the fake Codex turn did not start: {:?}",
        harness.shell(thread_id),
    );
    let before = harness.shell(thread_id).work_mode;
    assert_ne!(before.as_str(), "danger-full-access");
    let response = harness.service.execute(&request(
        "permission-during-turn",
        Method::ThreadsSetWorkMode,
        json!({ "threadId": thread_id, "workMode": "danger-full-access" }),
    ));
    /* Codex records a mid-turn change for its next turn rather than refusing it:
     * the running turn keeps the pair it was started with, and the next
     * `turn/start` carries the new mode. */
    assert!(
        response.ok,
        "Codex refused a permission change that is the next turn's: {response:?}"
    );
    assert_eq!(
        harness.shell(thread_id).work_mode,
        "danger-full-access",
        "the row should carry the mode the next turn will run with"
    );
    assert_eq!(
        harness
            .store
            .receipt("permission-during-turn")
            .unwrap()
            .unwrap()
            .state,
        ReceiptState::Completed,
    );
}

#[test]
#[ignore = "run by the parent tests with all four binaries and state explicitly isolated"]
fn agent_submission_fixture_child() {
    let agent = match std::env::var("NEXO_AGENT_SUBMISSION_FIXTURE")
        .unwrap()
        .as_str()
    {
        "pi" => AgentKind::Pi,
        "dsh" => AgentKind::Dsh,
        "codex" => AgentKind::Codex,
        "claude" => AgentKind::Claude,
        "omp" => AgentKind::Omp,
        "ei" => AgentKind::Ei,
        other => panic!("unknown fixture agent {other}"),
    };
    for (variable, fake) in [
        ("PI_BINARY", "fake-pi"),
        ("DSH_BINARY", "fake-dsh"),
        ("CODEX_BINARY", "fake-codex"),
        ("CLAUDE_BINARY", "fake-claude"),
        ("OMP_BINARY", "fake-omp"),
        ("EI_BINARY", "fake-ei"),
    ] {
        assert_eq!(
            PathBuf::from(std::env::var_os(variable).unwrap()),
            repo().join("tests/support").join(fake),
            "the fixture must never resolve an installed agent",
        );
    }
    let mut harness = Harness::new();
    let draft_catalog = harness.catalog(
        "draft-models",
        Method::PiAvailableModels,
        json!({ "agent": agent, "workspace": harness.workspace }),
    );
    let (model, effort) = chosen_route(&draft_catalog);
    assert!(harness.store.threads().unwrap().is_empty());
    let resume = matches!(agent, AgentKind::Codex | AgentKind::Claude)
        .then(|| format!("restored-{}-session", agent.as_str()));
    let text = if agent == AgentKind::Codex {
        "Preserve this submitted prompt sleep"
    } else {
        "Preserve this submitted prompt"
    };
    let mut submission = request(
        "submit-once",
        Method::ThreadsSubmit,
        json!({
            "title": "Unified agent submission", "agent": agent,
            "workspace": harness.workspace, "text": text,
            "initialSession": { "model": model, "thinkingLevel": effort },
        }),
    );
    if let Some(resume) = &resume {
        submission.payload["sessionId"] = json!(resume);
        submission.payload["sessionFile"] = json!(harness.state_dir.join("wrong-session.jsonl"));
    }
    let (response, accepted) = harness.submit(&submission, agent, resume.as_deref(), text);
    assert!(response.ok, "{response:?}");
    let data = response.data.as_ref().unwrap();
    assert_eq!(data["threadId"], accepted.thread_id);
    assert_eq!(data["runId"], accepted.run_id);
    assert_eq!(data["messageId"], accepted.message_id);
    let mode_before = harness.shell(&accepted.thread_id).work_mode;
    if agent == AgentKind::Codex {
        record_codex_permission_change(&harness, &accepted.thread_id);
    }
    assert!(
        wait_until(
            || {
                let shell = harness.shell(&accepted.thread_id);
                let selected = shell.model.as_ref().is_some_and(|selected| {
                    selected.provider == model.provider && selected.id == model.id
                }) && shell.thinking_level.as_deref() == Some(effort.as_str());
                selected
                    && (agent == AgentKind::Dsh
                        || shell.run.as_ref().unwrap().status == RunStatus::Completed)
            },
            Duration::from_secs(8),
        ),
        "{} did not apply the live selection or finish its scripted turn: {:?}",
        agent.as_str(),
        harness.shell(&accepted.thread_id),
    );
    let shell = harness.shell(&accepted.thread_id);
    assert_eq!(shell.run.as_ref().unwrap().id, accepted.run_id);
    if agent == AgentKind::Codex {
        assert_eq!(shell.work_mode, "danger-full-access");
    } else {
        assert_eq!(shell.work_mode, mode_before);
    }
    if let Some(resume) = &resume {
        // Both new fakes echo the identity actually used to start their runtime.
        assert_eq!(shell.session_id.as_deref(), Some(resume.as_str()));
        assert!(shell.session_file.is_none());
    }
    assert_user(&harness.store, &accepted, text);
    // Drain the retired stream before comparing durable replay results. Replaying
    // the successful receipt must also work after its runtime has gone away.
    harness.close_runtime(&accepted.thread_id);
    let connection = rusqlite::Connection::open(harness.store.path()).unwrap();
    let runs: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM runs WHERE thread_id = ?1",
            [&accepted.thread_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(runs, 1, "the agent echo created an extra admitted run");
    let receipt = harness
        .store
        .receipt(&accepted.command_id)
        .unwrap()
        .unwrap();
    assert_eq!(receipt.state, ReceiptState::Completed);
    let stored_response = receipt.response.as_ref().unwrap();
    assert!(stored_response.ok);
    assert_eq!(stored_response.command_id, response.command_id);
    assert_eq!(stored_response.data, response.data);
    let counters = harness.store.thread_counters(&accepted.thread_id).unwrap();
    let before_replay = harness.store.newest_seq().unwrap();
    let mut retry = submission.clone();
    retry.request_id = "reconnected-submit-attempt".into();
    let replay = harness
        .service
        .execute_with_progress(&retry, |_| panic!("a replay was dispatched"));
    assert!(replay.ok, "{replay:?}");
    assert_eq!(replay.request_id, retry.request_id);
    assert_eq!(replay.data, response.data);
    assert_eq!(harness.store.newest_seq().unwrap(), before_replay);
    assert_eq!(
        harness.store.thread_counters(&accepted.thread_id).unwrap(),
        counters
    );
    assert_eq!(
        harness
            .store
            .receipt(&accepted.command_id)
            .unwrap()
            .unwrap(),
        receipt
    );
    assert_eq!(harness.store.threads().unwrap().len(), 1);
    assert_user(&harness.store, &accepted, text);

    // A selected thread whose process was reclaimed still reads a live catalog
    // without recreating its session, changing its model, or installing a stream.
    let before = harness.shell(&accepted.thread_id);
    let runtime_before = harness.store.runtime(&accepted.thread_id).unwrap();
    for (command, method) in [
        ("thread-models", Method::PiAvailableModels),
        ("thread-efforts", Method::PiAvailableThinkingLevels),
    ] {
        let data = harness.catalog(command, method, json!({ "threadId": accepted.thread_id }));
        if method == Method::PiAvailableModels {
            assert!(data["models"]
                .as_array()
                .unwrap()
                .iter()
                .any(|row| { row["provider"] == model.provider && row["id"] == model.id }));
        } else {
            assert!(data["levels"].as_array().unwrap().contains(&json!(effort)));
        }
        assert_eq!(harness.shell(&accepted.thread_id), before);
        assert_eq!(
            harness.store.runtime(&accepted.thread_id).unwrap(),
            runtime_before
        );
        assert!(harness.service.take_records(&accepted.thread_id).is_none());
    }
}
