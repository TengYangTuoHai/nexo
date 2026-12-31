//! Catalog reads must not own a thread runtime or its command lock.
//!
//! The Pi fixture speaks local line RPC; the Harness fixture speaks local HTTP.
//! Every file and process belongs to a Scratch directory; these tests use no
//! daemon, provider or user session store.

#![cfg(unix)]

use nexo_core::env::{Environment, EnvironmentConfig};
use nexo_core::runtime::RuntimeManager;
use nexo_core::testkit::Scratch;
use nexo_proto::entities::{AgentKind, Model, PathSource, ThreadShell};
use nexo_proto::envelope::{Request, Response};
use nexo_proto::error::{ErrorCode, Retry};
use nexo_proto::events::EventBody;
use nexo_proto::methods::Method;
use nexo_service::Service;
use nexo_store::{Append, Store, StoreOptions};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

const PI: &str = r#"#!/bin/sh
field() { printf '%s' "$1" | sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p"; }
kind=runtime
for arg in "$@"; do
    [ "$arg" = --no-session ] && kind=catalog
done
printf '%s\n' "$*" >> ".$kind-args.log"
while IFS= read -r line; do
    id=$(field "$line" id)
    type=$(field "$line" type)
    printf '%s\n' "$type" >> ".$kind-requests.log"
    case "$type" in
        get_state)
            printf '{"id":"%s","type":"response","command":"%s","success":true,"data":{"model":{"provider":"default","id":"default","name":"Default"},"thinkingLevel":"low","sessionFile":"%s/session.jsonl"}}\n' "$id" "$type" "$PWD"
            ;;
        get_available_models)
            : > .catalog-waiting
            for i in 1 2 3 4 5 6 7 8; do
                [ ! -f .hold-catalog ] || [ -f .release-catalog ] && break
                sleep 1
            done
            if [ -f .refuse-catalog ]; then
                printf '{"id":"%s","type":"response","command":"%s","success":false,"error":"catalog temporarily unavailable"}\n' "$id" "$type"
            else
                models=$(cat .models.json)
                printf '{"id":"%s","type":"response","command":"%s","success":true,"data":{"models":%s}}\n' "$id" "$type" "$models"
            fi
            ;;
        prompt)
            : > .prompt-waiting
            for i in 1 2 3 4 5 6 7 8; do
                [ ! -f .hold-prompt ] || [ -f .release-prompt ] && break
                sleep 1
            done
            printf '{"id":"%s","type":"response","command":"%s","success":true,"data":{"disposition":"running"}}\n' "$id" "$type"
            ;;
        get_available_thinking_levels)
            # A default session's levels are deliberately different from the
            # selected route's catalog levels. Asking this is the old bug.
            printf '{"id":"%s","type":"response","command":"%s","success":true,"data":{"levels":["wrong-default"]}}\n' "$id" "$type"
            ;;
        *)
            printf '{"id":"%s","type":"response","command":"%s","success":true,"data":{}}\n' "$id" "$type"
            ;;
    esac
done
"#;

struct Harness {
    scratch: Scratch,
    workspace: PathBuf,
    store: Arc<Store>,
    service: Arc<Service>,
}

impl Harness {
    fn new(tag: &str) -> Self {
        let scratch = Scratch::new(tag);
        let workspace = scratch.path().join("project");
        std::fs::create_dir(&workspace).unwrap();
        let program = scratch.write("pi", PI);
        let mut environment = Environment::detect(EnvironmentConfig {
            pi_binary: Some(program.to_string_lossy().into_owned()),
            extra_path: Vec::new(),
            ..Default::default()
        });
        environment.use_cached_path("/bin:/usr/bin".to_owned(), PathSource::Inherited);
        let store = Arc::new(
            Store::open(&StoreOptions {
                state_dir: scratch.path(),
                daemon_version: "catalog-test",
            })
            .unwrap(),
        );
        let service = Arc::new(
            Service::new(Arc::clone(&store), RuntimeManager::new(environment, 1))
                .with_request_timeout(Duration::from_secs(12)),
        );
        let harness = Self {
            scratch,
            workspace,
            store,
            service,
        };
        harness.models(&harness.workspace, json!([
            { "provider": "other-provider", "id": "selected", "thinkingLevelMap": { "minimal": "tiny" } },
            { "provider": "chosen", "id": "selected", "thinkingLevelMap": { "low": "low", "high": "high" } },
            { "provider": "chosen", "id": "plain", "reasoning": false },
            { "provider": "chosen", "id": "legacy" },
        ]));
        let registered = harness.request(
            "register",
            Method::ProjectsRegister,
            json!({
                "path": harness.workspace,
                "projectId": "catalog-project",
            }),
        );
        assert!(registered.ok, "{registered:?}");
        harness
    }

    fn request(&self, command: &str, method: Method, payload: Value) -> Response {
        request(&self.service, command, method, payload)
    }

    fn thread(&self) -> String {
        let response = self.request(
            "create",
            Method::ThreadsCreate,
            json!({
                "title": "Catalog thread",
                "projectId": "catalog-project",
            }),
        );
        assert!(response.ok, "{response:?}");
        response.data.unwrap()["threadId"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    fn shell(&self, thread_id: &str) -> ThreadShell {
        self.store.thread(thread_id).unwrap().unwrap()
    }

    fn save(&self, shell: ThreadShell) {
        self.store
            .append(Append::new(
                shell.id.clone(),
                1_700_000_000_100,
                vec![EventBody::ThreadUpsert {
                    thread: Box::new(shell),
                }],
            ))
            .unwrap();
        self.service.hydrate().unwrap();
    }

    fn select(&self, thread_id: &str, provider: &str, id: &str, thinking: &str) {
        let mut shell = self.shell(thread_id);
        shell.model = Some(Model {
            provider: provider.into(),
            id: id.into(),
            name: id.into(),
        });
        shell.thinking_level = Some(thinking.into());
        self.save(shell);
    }

    fn models(&self, workspace: &Path, rows: Value) {
        std::fs::write(
            workspace.join(".models.json"),
            serde_json::to_vec(&rows).unwrap(),
        )
        .unwrap();
    }

    fn read(&self, command: &str, method: Method, payload: Value) -> Value {
        let response = self.request(command, method, payload);
        assert!(response.ok, "{response:?}");
        response.data.unwrap()["data"].clone()
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        self.service.shutdown();
    }
}

fn request(service: &Service, command: &str, method: Method, payload: Value) -> Response {
    service.execute(&Request {
        request_id: command.into(),
        command_id: command.into(),
        method,
        payload,
    })
}

fn lines(path: PathBuf) -> Vec<String> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .map(str::to_owned)
        .collect()
}

fn wait_for(path: PathBuf) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !path.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(path.exists(), "fixture did not reach {}", path.display());
}

#[test]
fn a_thread_catalog_uses_a_sessionless_probe_and_leaves_the_thread_unchanged() {
    let harness = Harness::new("thread-catalog-sessionless");
    let id = harness.thread();
    harness.select(&id, "chosen", "selected", "high");
    let before = harness.shell(&id);
    for (command, method) in [
        ("models", Method::PiAvailableModels),
        ("levels", Method::PiAvailableThinkingLevels),
    ] {
        let data = harness.read(command, method, json!({ "threadId": id }));
        assert!(data.get("problem").is_none(), "{data}");
        assert_eq!(harness.shell(&id), before);
        assert!(harness.store.runtime(&id).unwrap().is_none());
        assert!(harness.store.receipt(command).unwrap().is_none());
        assert!(harness.service.take_records(&id).is_none());
    }
    assert_eq!(
        lines(harness.workspace.join(".catalog-requests.log")),
        ["get_available_models", "get_available_models"]
    );
    assert_eq!(
        lines(harness.workspace.join(".catalog-args.log")),
        ["--mode rpc --no-session", "--mode rpc --no-session"]
    );
    assert!(!harness.workspace.join(".runtime-args.log").exists());
}

#[test]
fn a_thread_catalog_uses_its_worktree_and_ignores_request_agent_and_workspace() {
    let harness = Harness::new("thread-catalog-worktree");
    let id = harness.thread();
    let worktree = harness.scratch.path().join("actual-worktree");
    std::fs::create_dir(&worktree).unwrap();
    harness.models(
        &worktree,
        json!([{ "provider": "worktree", "id": "only-here" }]),
    );
    let mut shell = harness.shell(&id);
    shell.worktree_path = Some(worktree.to_string_lossy().into_owned());
    harness.save(shell);
    let data = harness.read(
        "models",
        Method::PiAvailableModels,
        json!({
            "threadId": id, "agent": "dsh", "workspace": harness.workspace,
        }),
    );
    assert_eq!(data["models"][0]["provider"], "worktree");
    assert_eq!(
        lines(worktree.join(".catalog-requests.log")),
        ["get_available_models"]
    );
    assert!(!harness.workspace.join(".catalog-requests.log").exists());
}

#[test]
fn thinking_levels_match_both_the_threads_provider_and_model() {
    let harness = Harness::new("thread-levels-selection");
    let id = harness.thread();
    harness.select(&id, "chosen", "selected", "high");
    let data = harness.read(
        "levels",
        Method::PiAvailableThinkingLevels,
        json!({ "threadId": id }),
    );
    assert_eq!(data["levels"], json!(["low", "high"]));
    harness.select(&id, "chosen", "plain", "high");
    let data = harness.read(
        "plain-levels",
        Method::PiAvailableThinkingLevels,
        json!({ "threadId": id }),
    );
    assert_eq!(
        data["levels"],
        json!([]),
        "an explicit no-reasoning row must override the previous effort"
    );
}

#[test]
fn an_older_pi_row_keeps_the_thinking_level_the_thread_already_supports() {
    let harness = Harness::new("thread-levels-legacy");
    let id = harness.thread();
    harness.select(&id, "chosen", "legacy", "xhigh");
    let data = harness.read(
        "levels",
        Method::PiAvailableThinkingLevels,
        json!({ "threadId": id }),
    );
    assert_eq!(data["levels"], json!(["xhigh"]));
}

#[test]
fn a_thread_with_no_known_model_does_not_substitute_the_agents_default() {
    let harness = Harness::new("thread-levels-unknown");
    let id = harness.thread();
    let data = harness.read(
        "levels",
        Method::PiAvailableThinkingLevels,
        json!({ "threadId": id }),
    );
    assert_eq!(data["levels"], json!([]));
    assert!(!harness.workspace.join(".runtime-args.log").exists());
}

#[test]
fn an_unavailable_catalog_reports_its_problem_and_the_same_query_can_retry() {
    let harness = Harness::new("thread-catalog-retry");
    let id = harness.thread();
    harness.select(&id, "chosen", "selected", "high");
    let marker = harness.workspace.join(".refuse-catalog");
    std::fs::write(&marker, "").unwrap();
    for (command, method) in [
        ("models", Method::PiAvailableModels),
        ("levels", Method::PiAvailableThinkingLevels),
    ] {
        let data = harness.read(command, method, json!({ "threadId": id }));
        assert!(
            data["problem"]
                .as_str()
                .unwrap()
                .contains("catalog temporarily unavailable"),
            "{data}"
        );
        assert!(harness.store.receipt(command).unwrap().is_none());
    }
    // This is our own marker in the scratch checkout, whose exact path was made
    // above; clearing it models an agent recovering before the identical retry.
    assert_eq!(marker.parent(), Some(harness.workspace.as_path()));
    std::fs::remove_file(&marker).unwrap();
    let retried = harness.read(
        "levels",
        Method::PiAvailableThinkingLevels,
        json!({ "threadId": id }),
    );
    assert_eq!(retried["levels"], json!(["low", "high"]));
    assert!(retried.get("problem").is_none());
    assert!(!harness.workspace.join(".runtime-args.log").exists());
}

#[test]
fn an_unoffered_current_route_reports_a_problem_without_using_another_routes_levels() {
    let harness = Harness::new("thread-catalog-missing-route");
    let id = harness.thread();
    harness.select(&id, "unconfigured", "selected", "high");
    let data = harness.read(
        "levels",
        Method::PiAvailableThinkingLevels,
        json!({ "threadId": id }),
    );
    assert_eq!(data["levels"], json!([]));
    assert!(
        data["problem"]
            .as_str()
            .unwrap()
            .contains("unconfigured/selected"),
        "{data}"
    );
}

#[test]
fn an_unresolved_thread_workspace_reports_the_actual_problem_instead_of_runtime_gone() {
    let harness = Harness::new("thread-catalog-missing-workspace");
    let id = harness.thread();
    let mut shell = harness.shell(&id);
    shell.project_id = "missing-project".to_owned();
    harness.save(shell);
    let response = harness.request(
        "models",
        Method::PiAvailableModels,
        json!({ "threadId": id }),
    );
    assert!(!response.ok, "{response:?}");
    let error = response.error.unwrap();
    assert_ne!(error.code, ErrorCode::RuntimeGone);
    assert_eq!(error.retry, Retry::SameCommand);
    assert!(error.message.contains("missing-project"), "{error:?}");
    assert!(!harness.workspace.join(".runtime-args.log").exists());
}

#[test]
fn a_thread_cache_only_read_reuses_the_existing_catalog_cache_without_starting_a_probe() {
    let harness = Harness::new("thread-catalog-cache");
    let id = harness.thread();
    let live = harness.read("live", Method::PiAvailableModels, json!({ "threadId": id }));
    let asked = lines(harness.workspace.join(".catalog-requests.log"));
    let cached = harness.read(
        "cached",
        Method::PiAvailableModels,
        json!({ "threadId": id, "cacheOnly": true }),
    );
    assert_eq!(cached, live);
    assert_eq!(
        lines(harness.workspace.join(".catalog-requests.log")),
        asked
    );
    assert!(!harness.workspace.join(".runtime-args.log").exists());
}

#[test]
fn catalog_queries_finish_while_the_same_threads_prompt_holds_its_dispatch_lock() {
    let harness = Harness::new("thread-catalog-busy-prompt");
    let id = harness.thread();
    harness.select(&id, "chosen", "selected", "high");
    std::fs::write(harness.workspace.join(".hold-prompt"), "").unwrap();
    let service = Arc::clone(&harness.service);
    let prompt_id = id.clone();
    let prompt = std::thread::spawn(move || {
        request(
            &service,
            "prompt",
            Method::PiSend,
            json!({
                "threadId": prompt_id, "text": "wait in the fixture",
            }),
        )
    });
    wait_for(harness.workspace.join(".prompt-waiting"));
    let (sent, received) = mpsc::channel();
    let service = Arc::clone(&harness.service);
    let catalog = std::thread::spawn(move || {
        let models = request(
            &service,
            "models",
            Method::PiAvailableModels,
            json!({ "threadId": id }),
        );
        let levels = request(
            &service,
            "levels",
            Method::PiAvailableThinkingLevels,
            json!({ "threadId": id }),
        );
        sent.send((models, levels)).unwrap();
    });
    let result = received.recv_timeout(Duration::from_secs(3));
    std::fs::write(harness.workspace.join(".release-prompt"), "").unwrap();
    assert!(prompt.join().unwrap().ok);
    catalog.join().unwrap();
    let (models, levels) =
        result.expect("catalog reads waited for the prompt's runtime dispatch lock");
    assert!(models.ok && levels.ok, "{models:?}; {levels:?}");
    assert_eq!(
        levels.data.unwrap()["data"]["levels"],
        json!(["low", "high"])
    );
    assert_eq!(
        lines(harness.workspace.join(".runtime-requests.log")),
        ["get_state", "prompt"]
    );
}

#[test]
fn a_slow_catalog_does_not_delay_the_same_threads_prompt() {
    let harness = Harness::new("thread-prompt-busy-catalog");
    let id = harness.thread();
    std::fs::write(harness.workspace.join(".hold-catalog"), "").unwrap();
    let service = Arc::clone(&harness.service);
    let catalog_id = id.clone();
    let catalog = std::thread::spawn(move || {
        request(
            &service,
            "models",
            Method::PiAvailableModels,
            json!({
                "threadId": catalog_id,
            }),
        )
    });
    wait_for(harness.workspace.join(".catalog-waiting"));
    let (sent, received) = mpsc::channel();
    let service = Arc::clone(&harness.service);
    let prompt = std::thread::spawn(move || {
        sent.send(request(
            &service,
            "prompt",
            Method::PiSend,
            json!({
                "threadId": id, "text": "independent prompt",
            }),
        ))
        .unwrap();
    });
    let result = received.recv_timeout(Duration::from_secs(3));
    std::fs::write(harness.workspace.join(".release-catalog"), "").unwrap();
    assert!(catalog.join().unwrap().ok);
    prompt.join().unwrap();
    assert!(result.expect("prompt waited for the catalog").ok);
    assert_eq!(
        lines(harness.workspace.join(".runtime-requests.log")),
        ["get_state", "prompt"]
    );
}

#[test]
fn thinking_levels_follow_a_route_changed_while_the_catalog_was_loading() {
    let harness = Harness::new("thread-levels-current-after-probe");
    let id = harness.thread();
    harness.select(&id, "other-provider", "selected", "minimal");
    std::fs::write(harness.workspace.join(".hold-catalog"), "").unwrap();
    let service = Arc::clone(&harness.service);
    let catalog_id = id.clone();
    let catalog = std::thread::spawn(move || {
        request(
            &service,
            "levels",
            Method::PiAvailableThinkingLevels,
            json!({
                "threadId": catalog_id,
            }),
        )
    });
    wait_for(harness.workspace.join(".catalog-waiting"));
    harness.select(&id, "chosen", "selected", "high");
    std::fs::write(harness.workspace.join(".release-catalog"), "").unwrap();
    let response = catalog.join().unwrap();
    assert!(response.ok, "{response:?}");
    assert_eq!(
        response.data.unwrap()["data"]["levels"],
        json!(["low", "high"])
    );
}

#[test]
fn a_missing_or_deleted_thread_is_not_a_threadless_catalog_request() {
    let harness = Harness::new("thread-catalog-unknown-thread");
    let id = harness.thread();
    let mut shell = harness.shell(&id);
    shell.deleted_at_ms = Some(1_700_000_000_200);
    harness.save(shell);
    for (command, thread) in [("missing", "missing-thread"), ("deleted", id.as_str())] {
        let response = harness.request(
            command,
            Method::PiAvailableModels,
            json!({ "threadId": thread }),
        );
        assert!(!response.ok);
        assert_eq!(response.error.unwrap().code, ErrorCode::NotFound);
    }
    assert!(!harness.workspace.join(".catalog-args.log").exists());
}

#[test]
fn dsh_thread_catalogs_use_the_host_offer_without_opening_a_session() {
    let scratch = Scratch::new("dsh-service-catalog-fixture");
    let fixture = scratch.write(
        "host.py",
        include_str!("../../nexo-core/tests/fixtures/dshweb-host.py"),
    );
    let requests = scratch.path().join("requests.jsonl");
    let program = scratch.write(
        "dsh",
        &format!(
            "#!/bin/sh\nexec python3 {} --requests {} --fail-catalog-once\n",
            shell_quote(&fixture),
            shell_quote(&requests),
        ),
    );
    // resolve_dsh reads DSH_BINARY. Only a fresh test subprocess gets that
    // variable, so parallel tests cannot accidentally use a real installed host.
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "dsh_catalog_fixture_child",
            "--ignored",
            "--nocapture",
        ])
        .env("DSH_BINARY", &program)
        .env("NEXO_CATALOG_FIXTURE_REQUESTS", &requests)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "DSH fixture test failed:\n{}\n{}",
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr),
    );
}

fn shell_quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

#[test]
#[ignore = "run by the parent test in a subprocess with an explicit fixture DSH_BINARY"]
fn dsh_catalog_fixture_child() {
    let requests = PathBuf::from(
        std::env::var_os("NEXO_CATALOG_FIXTURE_REQUESTS")
            .expect("only the fixture parent should run this child"),
    );
    let harness = Harness::new("dsh-service-catalog");
    let mut environment = harness.service.environment();
    environment.use_cached_path(
        std::env::var("PATH").unwrap_or_default(),
        PathSource::Inherited,
    );
    harness.service.set_environment(environment);
    let response = harness.request(
        "dsh-create",
        Method::ThreadsCreate,
        json!({
            "title": "Stored harness thread", "agent": AgentKind::Dsh,
            "projectId": "catalog-project",
        }),
    );
    assert!(response.ok, "{response:?}");
    let id = response.data.unwrap()["threadId"]
        .as_str()
        .unwrap()
        .to_owned();
    harness.select(&id, "fixture", "fixture-model", "high");
    let before = harness.shell(&id);
    let failed = harness.read(
        "models",
        Method::PiAvailableModels,
        json!({ "threadId": id }),
    );
    assert!(
        failed["problem"]
            .as_str()
            .unwrap()
            .contains("catalog temporarily unavailable"),
        "{failed}"
    );
    let models = harness.read(
        "models",
        Method::PiAvailableModels,
        json!({ "threadId": id }),
    );
    assert_eq!(models["models"][0]["provider"], "fixture");
    let levels = harness.read(
        "levels",
        Method::PiAvailableThinkingLevels,
        json!({ "threadId": id }),
    );
    assert_eq!(levels["levels"], json!(["low", "high"]));
    assert_eq!(harness.shell(&id), before);
    assert!(harness.store.runtime(&id).unwrap().is_none());
    assert!(harness.service.take_records(&id).is_none());
    assert!(harness.store.receipt("models").unwrap().is_none());

    harness.select(&id, "another-provider", "fixture-model", "high");
    let unmatched = harness.read(
        "unmatched-levels",
        Method::PiAvailableThinkingLevels,
        json!({ "threadId": id }),
    );
    assert_eq!(unmatched["levels"], json!([]));
    assert!(unmatched["problem"]
        .as_str()
        .unwrap()
        .contains("another-provider/fixture-model"));

    let methods: Vec<String> = lines(requests)
        .into_iter()
        .map(|line| {
            serde_json::from_str::<Value>(&line).unwrap()["method"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect();
    assert!(methods
        .iter()
        .any(|method| method == "models/catalog"));
    assert!(methods.iter().any(|method| method == "agentPresets/list"));
    assert!(
        methods.iter().all(|method| matches!(
            method.as_str(),
            "models/catalog" | "agentPresets/list"
        )),
        "a catalog opened or inspected a thread session: {methods:?}"
    );
}

#[test]
fn concurrent_catalog_queries_for_the_same_thread_coalesce_into_one_probe() {
    let harness = Harness::new("thread-catalog-coalesce");
    let id = harness.thread();
    harness.select(&id, "chosen", "selected", "high");
    std::fs::write(harness.workspace.join(".hold-catalog"), "").unwrap();

    let service_a = Arc::clone(&harness.service);
    let id_a = id.clone();
    let models_call = std::thread::spawn(move || {
        request(
            &service_a,
            "models",
            Method::PiAvailableModels,
            json!({ "threadId": id_a }),
        )
    });
    wait_for(harness.workspace.join(".catalog-waiting"));

    let service_b = Arc::clone(&harness.service);
    let id_b = id.clone();
    let levels_call = std::thread::spawn(move || {
        request(
            &service_b,
            "levels",
            Method::PiAvailableThinkingLevels,
            json!({ "threadId": id_b }),
        )
    });
    // Give the second request time to attach to the in-flight probe before release.
    std::thread::sleep(Duration::from_millis(80));
    std::fs::write(harness.workspace.join(".release-catalog"), "").unwrap();

    let models = models_call.join().unwrap();
    let levels = levels_call.join().unwrap();
    assert!(models.ok && levels.ok, "{models:?}; {levels:?}");
    assert_eq!(
        levels.data.unwrap()["data"]["levels"],
        json!(["low", "high"])
    );
    assert_eq!(
        lines(harness.workspace.join(".catalog-requests.log")),
        ["get_available_models"],
        "concurrent models + levels queries spawned duplicate probes"
    );
}
