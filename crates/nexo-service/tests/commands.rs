//! The command service: receipts, runtimes and the fold, working together.
//!
//! These are T4's acceptance tests. They run against the fake Pi in
//! `nexo_core::testkit`, so every process behaviour — a late answer, a refused
//! steer, a queue that changes under a rewrite — is produced on cue, and no test
//! needs a model or the network.

use nexo_core::env::{Environment, EnvironmentConfig};
use nexo_core::runtime::RuntimeManager;
use nexo_core::testkit::{Scratch, answers_in, asked_in, fake_pi, prompts_in};
use nexo_proto::envelope::{Request, Response};
use nexo_proto::error::Retry;
use nexo_proto::events::EventBody;
use nexo_proto::methods::Method;
use nexo_proto::pages::PageRequest;
use nexo_proto::seq::Seq;
use nexo_service::Service;
use nexo_store::{Append, Store, StoreOptions};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};
use std::thread::JoinHandle;
use std::time::Duration;

const START: i64 = 1_700_000_000_000;

fn delta(epoch_seq: u64, text: &str) -> nexo_core::bridge::Record {
    nexo_core::bridge::Record {
        epoch: "commit-test".to_owned(),
        epoch_seq,
        value: json!({"type": "message_update",
            "assistantMessageEvent": {"type": "text_delta", "delta": text}}),
    }
}

fn dormant_thread(harness: &Harness) -> String {
    let response = harness.request(
        "create",
        Method::ThreadsCreate,
        json!({"title": "Commit boundary"}),
    );
    assert!(response.ok, "{response:?}");
    response.data.unwrap()["threadId"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn concurrent_duplicate_sources_never_change_the_next_committed_draft() {
    let harness = Harness::new("source-admission");
    let id = dormant_thread(&harness);
    std::thread::scope(|scope| {
        for _ in 0..16 {
            scope.spawn(|| harness.service.ingest(&id, &delta(1, "A")).unwrap());
        }
    });
    harness.service.ingest(&id, &delta(2, "B")).unwrap();
    let transcript = harness.transcript(&id);
    assert_eq!(transcript.len(), 1);
    assert_eq!(transcript[0]["content"][0]["text"], "AB");
}

#[test]
fn usage_list_answers_recorded_history_and_refuses_a_bad_bound() {
    let mut harness = Harness::new("usage-list");
    let thread_id = harness.open_thread("Token spend");
    let usage = |input: u64, output: u64| EventBody::UsageReplace {
        usage: nexo_proto::entities::Usage {
            thread_id: thread_id.clone(),
            context_used: Some(500),
            context_size: Some(200_000),
            input_tokens: Some(input),
            output_tokens: Some(output),
            cache_read_tokens: Some(0),
            cache_write_tokens: Some(0),
            through_seq: Seq::ZERO,
        },
    };
    harness.store.append(Append::new(&thread_id, START + 100, vec![usage(40, 10)])).unwrap();
    harness.store.append(Append::new(&thread_id, START + 200, vec![usage(50, 15)])).unwrap();

    let all = harness.request("cmd-usage-all", Method::UsageList, json!({}));
    assert!(all.ok, "{all:?}");
    let records = all.data.expect("data")["records"].as_array().cloned().expect("records");
    assert_eq!(records.len(), 2);
    assert_eq!(records[0]["inputTokens"], json!(40));
    assert_eq!(records[1]["inputTokens"], json!(10));
    assert_eq!(records[1]["outputTokens"], json!(5));
    assert_eq!(records[0]["threadId"], json!(thread_id));

    let late = harness.request(
        "cmd-usage-late",
        Method::UsageList,
        json!({ "sinceMs": START + 150, "untilMs": START + 250 }),
    );
    assert!(late.ok, "{late:?}");
    let late_records = late.data.expect("data")["records"].as_array().cloned().expect("records");
    assert_eq!(late_records.len(), 1);
    assert_eq!(late_records[0]["inputTokens"], json!(10));

    let bad = harness.request("cmd-usage-bad", Method::UsageList, json!({ "sinceMs": "yesterday" }));
    assert!(!bad.ok);
}

#[test]
fn usage_list_scans_agent_transcripts_for_history_the_live_meter_missed() {
    let harness = Harness::new("usage-scan");
    // A pi transcript the live meter never saw: a fresh daemon has no
    // `usage_records` for it, but the agent's own session file holds the turn.
    let session_dir = harness
        .scratch
        .path()
        .join("usage-home")
        .join(".pi")
        .join("agent")
        .join("sessions")
        .join("--ws--");
    std::fs::create_dir_all(&session_dir).expect("session dir");
    std::fs::write(
        session_dir.join("2026-12-22T14-46-02-946Z_01a2a088-b0c5-7091-af96-57cc34d677b5.jsonl"),
        concat!(
            "{\"type\":\"session\",\"id\":\"01a2a088-b0c5-7091-af96-57cc34d677b5\"}\n",
            "{\"type\":\"message\",\"id\":\"m1\",\"timestamp\":\"2026-12-22T14:46:02.946Z\",\"message\":{\"role\":\"assistant\",\"provider\":\"magpie\",\"model\":\"muse-glimmer\",\"api\":\"openai-completions\",\"usage\":{\"input\":12128,\"output\":128,\"cacheRead\":41,\"cacheWrite\":0}}}\n",
        ),
    )
    .expect("write transcript");
    let answer = harness.request("cmd-usage-scan", Method::UsageList, json!({}));
    assert!(answer.ok, "{answer:?}");
    let records = answer.data.expect("data")["records"].as_array().cloned().expect("records");
    assert_eq!(records.len(), 1, "{records:?}");
    assert_eq!(records[0]["agent"], json!("pi"));
    assert_eq!(records[0]["inputTokens"], json!(12128));
    assert_eq!(records[0]["outputTokens"], json!(128));
    assert_eq!(records[0]["cacheReadTokens"], json!(41));
    assert_eq!(records[0]["modelId"], json!("muse-glimmer"));
    assert_eq!(records[0]["modelProvider"], json!("magpie"));
}

#[test]
fn usage_list_does_not_double_count_deleted_threads_or_collapse_identical_turns() {
    use nexo_proto::entities::Usage;
    use nexo_proto::events::EventBody;
    use nexo_store::Append;

    let harness = Harness::new("usage-dedup-deleted");
    let session_uuid = "11b2b099-c0d5-7091-af96-57cc34d677b9";
    let session_dir = harness
        .scratch
        .path()
        .join("usage-home")
        .join(".pi")
        .join("agent")
        .join("sessions")
        .join("--ws--");
    std::fs::create_dir_all(&session_dir).expect("session dir");
    let session_file = session_dir.join(format!("2026-12-22T14-46-02-946Z_{session_uuid}.jsonl"));
    // Two distinct turns with identical token buckets within 2 minutes.
    std::fs::write(
        &session_file,
        format!(
            "{{\"type\":\"session\",\"id\":\"{session_uuid}\"}}\n\
             {{\"type\":\"message\",\"id\":\"m1\",\"timestamp\":\"2026-12-22T14:46:02.000Z\",\"message\":{{\"role\":\"assistant\",\"provider\":\"magpie\",\"model\":\"muse-glimmer\",\"api\":\"openai-completions\",\"usage\":{{\"input\":500,\"output\":50,\"cacheRead\":10,\"cacheWrite\":0}}}}}}\n\
             {{\"type\":\"message\",\"id\":\"m2\",\"timestamp\":\"2026-12-22T14:46:30.000Z\",\"message\":{{\"role\":\"assistant\",\"provider\":\"magpie\",\"model\":\"muse-glimmer\",\"api\":\"openai-completions\",\"usage\":{{\"input\":500,\"output\":50,\"cacheRead\":10,\"cacheWrite\":0}}}}}}\n"
        ),
    )
    .expect("write transcript");

    // Create a thread tied to that session file, record live usage for the first
    // turn only (2026-12-22T14:46:02Z = 1_797_950_762_000 ms), then delete it.
    let created = harness.request(
        "cmd-create-usage-thread",
        Method::ThreadsCreate,
        json!({ "title": "Will delete", "agent": "pi" }),
    );
    assert!(created.ok, "{created:?}");
    let thread_id = created.data.expect("data")["thread"]["id"]
        .as_str()
        .expect("thread id")
        .to_owned();
    harness
        .service
        .ingest(
            &thread_id,
            &nexo_core::bridge::Record {
                epoch: "usage-test".into(),
                epoch_seq: 1,
                value: json!({
                    "type": "response",
                    "command": "get_state",
                    "success": true,
                    "data": {
                        "sessionFile": session_file.to_string_lossy(),
                        "sessionId": session_uuid,
                    }
                }),
            },
        )
        .expect("ingest session state");
    let turn_ms = 1_797_950_762_000_i64;
    harness
        .store
        .append(Append::new(
            &thread_id,
            turn_ms,
            vec![EventBody::UsageReplace {
                usage: Usage {
                    thread_id: thread_id.clone(),
                    input_tokens: Some(500),
                    output_tokens: Some(50),
                    cache_read_tokens: Some(10),
                    cache_write_tokens: Some(0),
                    context_used: None,
                    context_size: None,
                    through_seq: nexo_proto::Seq::ZERO,
                },
            }],
        ))
        .expect("record live usage");

    let deleted = harness.request(
        "cmd-delete-usage-thread",
        Method::ThreadsDelete,
        json!({ "threadId": thread_id }),
    );
    assert!(deleted.ok, "{deleted:?}");

    let answer = harness.request("cmd-usage-after-delete", Method::UsageList, json!({}));
    assert!(answer.ok, "{answer:?}");
    let records = answer.data.expect("data")["records"]
        .as_array()
        .cloned()
        .expect("records");
    // Expect exactly 2 records: 1 live row (deduped against scanned m1) + 1
    // scanned row for m2 (not double-counted as 3, and m2 not swallowed as 1).
    assert_eq!(records.len(), 2, "expected 2 records (1 live + 1 unrecorded), got {records:?}");
    assert!(records.iter().all(|r| r["threadId"] == json!(thread_id)));
}

#[test]
fn the_fold_commits_one_draft_for_a_burst_and_flushes_before_final() {
    let harness = Harness::new("stream-batch");
    let id = dormant_thread(&harness);
    let scope = nexo_proto::subscribe::Scope::Thread { thread_id: id.clone() };
    let before = harness.store.newest_seq().unwrap();
    harness.service.ingest(&id, &delta(1, "A")).unwrap();
    let (sender, records) = std::sync::mpsc::channel();
    for (sequence, text) in [(1, "duplicate"), (2, "B"), (4, "C")] {
        sender.send(delta(sequence, text)).unwrap();
    }
    sender.send(nexo_core::bridge::Record {
        epoch: "commit-test".into(),
        epoch_seq: 5,
        value: json!({"type": "message_end", "message": {"role": "assistant", "content": "ABC"}}),
    }).unwrap();
    drop(sender);
    harness.service.fold(&id, &records);
    let (events, _) = harness.store.events_after(&scope, before, 20, 100_000).unwrap();
    let messages: Vec<_> = events.into_iter().filter_map(|event| match event.body {
        nexo_proto::events::EventBody::MessageUpsert { message } => Some(message),
        _ => None,
    }).collect();
    assert_eq!(messages.len(), 3);
    assert!(messages[1].streaming);
    let draft = serde_json::to_value(&messages[1]).unwrap();
    assert_eq!(draft["content"][0]["text"], "ABC");
    assert!(!messages[2].streaming);
    assert_eq!(messages[1].id, messages[2].id);
    harness.service.ingest(&id, &delta(2, "duplicate")).unwrap();
    assert_eq!(harness.transcript(&id).len(), 1);
}

#[test]
fn an_open_stream_flushes_a_draft_that_a_new_subscriber_can_read() {
    let harness = Harness::new("stream-checkpoint");
    let id = dormant_thread(&harness);
    let (published, commits) = std::sync::mpsc::channel();
    harness.store.set_listener(Arc::new(move |events| {
        let _ = published.send(events.len());
    }));
    let (sender, records) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        let service = &harness.service;
        let thread_id = &id;
        scope.spawn(move || service.fold(thread_id, &records));
        sender.send(delta(1, "current")).unwrap();
        let commit = commits.recv_timeout(Duration::from_secs(2));
        drop(sender);
        assert_eq!(commit.unwrap(), 1);
        let snapshot = harness.store.snapshot(
            "new-window",
            &nexo_proto::subscribe::Scope::Thread { thread_id: id.clone() },
        ).unwrap();
        let transcript = snapshot.transcript.unwrap();
        let draft = &transcript.messages[0];
        assert!(draft.streaming);
        assert_eq!(serde_json::to_value(draft).unwrap()["content"][0]["text"], "current");
    });
}

#[test]
fn a_failed_fold_leaves_no_state_or_counter_for_the_next_commit() {
    let harness = Harness::new("fold-rollback");
    let id = dormant_thread(&harness);
    let fault = rusqlite::Connection::open(harness.store.path()).unwrap();
    fault
        .execute_batch(
            "CREATE TRIGGER reject_write BEFORE INSERT ON events
        BEGIN SELECT RAISE(FAIL, 'injected failure'); END;",
        )
        .unwrap();
    assert!(harness.service.ingest(&id, &delta(1, "REJECTED")).is_err());
    assert!(harness.transcript(&id).is_empty());
    fault.execute_batch("DROP TRIGGER reject_write;").unwrap();
    harness.service.ingest(&id, &delta(2, "OK")).unwrap();
    let transcript = harness.transcript(&id);
    assert_eq!(transcript[0]["id"], format!("{id}-m1"));
    assert_eq!(transcript[0]["content"][0]["text"], "OK");
}

#[test]
fn a_failed_local_command_cannot_leak_into_a_later_command() {
    let harness = Harness::new("command-rollback");
    let id = dormant_thread(&harness);
    let fault = rusqlite::Connection::open(harness.store.path()).unwrap();
    fault
        .execute_batch(
            "CREATE TRIGGER reject_write BEFORE INSERT ON events
        BEGIN SELECT RAISE(FAIL, 'injected failure'); END;",
        )
        .unwrap();
    assert!(
        !harness
            .request("pin", Method::ThreadsPin, json!({"threadId": id}))
            .ok
    );
    fault.execute_batch("DROP TRIGGER reject_write;").unwrap();
    assert!(
        harness
            .request(
                "rename",
                Method::ThreadsRename,
                json!({"threadId": id, "title": "Still unpinned"})
            )
            .ok
    );
    let row = harness.store.thread(&id).unwrap().unwrap();
    assert_eq!(row.title, "Still unpinned");
    assert_eq!(row.pinned_at_ms, None);
}

#[test]
fn project_browser_lists_directories_and_reports_missing_paths() {
    let harness = Harness::new("browse-projects");
    let root = &harness.workspace;
    std::fs::create_dir(root.join("Alpha")).unwrap();
    std::fs::create_dir(root.join(".hidden")).unwrap();
    std::fs::write(root.join("file.txt"), "x").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(root.join("Alpha"), root.join("linked")).unwrap();
    let answer = harness.request("browse", Method::ProjectsBrowse, json!({"path": root}));
    assert!(answer.ok, "{answer:?}");
    let data = answer.data.unwrap();
    assert_eq!(data["path"], root.canonicalize().unwrap().to_str().unwrap());
    let entries = data["entries"].as_array().unwrap();
    assert!(entries.contains(&json!("Alpha")));
    assert!(entries.contains(&json!(".hidden")));
    assert!(!entries.contains(&json!("file.txt")));
    #[cfg(unix)]
    assert!(entries.contains(&json!("linked")));
    let missing = harness.request("missing", Method::ProjectsBrowse, json!({"path": root.join("missing")}));
    assert!(!missing.ok);
    let relative = harness.request("relative", Method::ProjectsBrowse, json!({"path": "relative"}));
    assert!(!relative.ok);
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn terminals_belong_to_their_thread_and_close_after_it_is_deleted() {
    let harness = Harness::new("thread-terminals");
    let registered = harness.request(
        "project",
        Method::ProjectsRegister,
        json!({ "path": harness.workspace }),
    );
    assert!(registered.ok, "{registered:?}");
    let project_id = registered.data.unwrap()["id"].clone();
    let create = |command_id: &str| {
        let response = harness.request(
            command_id,
            Method::ThreadsCreate,
            json!({
                "title": command_id, "projectId": project_id,
            }),
        );
        assert!(response.ok, "{response:?}");
        response.data.unwrap()["threadId"].clone()
    };
    let thread = create("owner");
    let other = create("other");
    let id = uuid::Uuid::new_v4().to_string();
    let target = json!({ "threadId": thread, "terminalId": id });
    let opened = harness.request("open", Method::TerminalOpen, target.clone());
    assert!(opened.ok, "{opened:?}");
    assert_eq!(
        opened.data.as_ref().unwrap()["cwd"],
        json!(harness.workspace.canonicalize().unwrap())
    );
    assert_eq!(
        harness
            .request("open-retry", Method::TerminalOpen, target.clone())
            .data,
        opened.data
    );
    assert!(
        !harness
            .request(
                "cross-thread",
                Method::TerminalWrite,
                json!({
                    "threadId": other, "terminalId": id, "data": "pwd\r",
                })
            )
            .ok
    );
    let deleted = harness.request(
        "delete",
        Method::ThreadsDelete,
        json!({ "threadId": thread }),
    );
    assert!(deleted.ok, "{deleted:?}");
    let listed = harness.request("list", Method::TerminalList, json!({ "threadId": thread }));
    assert_eq!(listed.data.unwrap()["sessions"], json!([]));
    assert!(
        !harness
            .request("read", Method::TerminalRead, target.clone())
            .ok
    );
    assert!(
        !harness
            .request("reopen-deleted", Method::TerminalOpen, target)
            .ok
    );
}

#[test]
#[ignore = "focused directory browsing workload"]
fn project_browser_large_directory_workload() {
    let harness = Harness::new("browse-workload");
    for index in 0..2_000 {
        std::fs::create_dir(harness.workspace.join(format!("folder-{index:04}"))).unwrap();
    }
    let start = std::time::Instant::now();
    let answer = harness.request("browse", Method::ProjectsBrowse, json!({"path": harness.workspace}));
    let elapsed = start.elapsed();
    assert!(answer.ok, "{answer:?}");
    assert_eq!(answer.data.unwrap()["entries"].as_array().unwrap().len(), 2_000);
    println!("2,000 directories: {elapsed:?}");
}

struct Harness {
    scratch: Scratch,
    store: Arc<Store>,
    service: Arc<Service>,
    folder: Option<JoinHandle<()>>,
    workspace: PathBuf,
    thread_id: Option<String>,
    /// The clock the service reads, so a test can be four days old on purpose.
    /// `None` for a reattached harness, which reads the machine's clock the way a
    /// real daemon does.
    clock: Option<Arc<AtomicI64>>,
}

impl Harness {
    fn new(tag: &str) -> Harness {
        Harness::build(tag, None)
    }

    fn build(tag: &str, request_timeout: Option<std::time::Duration>) -> Harness {
        Harness::with(tag, request_timeout, 8)
    }

    /// The same harness with a different ceiling on live Pi processes.
    fn with_limit(tag: &str, limit: usize) -> Harness {
        Harness::with(tag, None, limit)
    }

    fn with(tag: &str, request_timeout: Option<std::time::Duration>, limit: usize) -> Harness {
        let scratch = Scratch::new(tag);
        let workspace = scratch.path().join("checkout");
        std::fs::create_dir_all(&workspace).expect("checkout directory");
        let store = Arc::new(
            Store::open(&StoreOptions {
                state_dir: scratch.path(),
                daemon_version: "test",
            })
            .expect("open the store"),
        );
        let environment = Environment::detect(EnvironmentConfig {
            pi_binary: Some(fake_pi(&scratch).to_string_lossy().into_owned()),
            extra_path: Vec::new(),
            ..Default::default()
        });
        let manager = RuntimeManager::new(environment, limit);
        let clock = Arc::new(AtomicI64::new(START));
        let ticking = Arc::clone(&clock);
        let mut service = Service::new(Arc::clone(&store), manager)
            .with_clock(Arc::new(move || ticking.fetch_add(1, Ordering::SeqCst)))
            .with_usage_home(scratch.path().join("usage-home"));
        if let Some(timeout) = request_timeout {
            service = service.with_request_timeout(timeout);
        }
        Harness {
            scratch,
            store,
            service: Arc::new(service),
            folder: None,
            workspace,
            thread_id: None,
            clock: Some(clock),
        }
    }

    /// Moves the service's clock forward, for rules about how long something has
    /// been idle.
    fn advance(&self, millis: i64) {
        let Some(clock) = self.clock.as_ref() else {
            panic!("this harness reads the machine's clock");
        };
        clock.fetch_add(millis, Ordering::SeqCst);
    }

    fn request(&self, command_id: &str, method: Method, payload: Value) -> Response {
        self.service.execute(&Request {
            request_id: command_id.to_owned(),
            command_id: command_id.to_owned(),
            method,
            payload,
        })
    }

    /// Creates a thread and gives it a runtime, with a fold thread reading it —
    /// the shape the daemon will run per live thread.
    fn open_thread(&mut self, title: &str) -> String {
        let created = self.request(
            "cmd-create",
            Method::ThreadsCreate,
            json!({ "title": title, "workspace": self.workspace }),
        );
        assert!(created.ok, "{created:?}");
        let thread_id = created.data.as_ref().expect("data")["threadId"]
            .as_str()
            .expect("a thread id")
            .to_owned();
        self.thread_id = Some(thread_id.clone());
        self.start_folder(&thread_id);
        thread_id
    }

    fn start_folder(&mut self, thread_id: &str) {
        let Some(records) = self.service.take_records(thread_id) else {
            return;
        };
        let service = Arc::clone(&self.service);
        let thread_id = thread_id.to_owned();
        self.folder = Some(
            std::thread::Builder::new()
                .name(format!("test-fold-{thread_id}"))
                .spawn(move || service.fold(&thread_id, &records))
                .expect("a fold thread"),
        );
    }

    fn transcript(&self, thread_id: &str) -> Vec<Value> {
        let page = self
            .store
            .transcript_page(
                thread_id,
                PageRequest {
                    cursor: None,
                    limit: None,
                    max_bytes: None,
                },
            )
            .expect("a page");
        serde_json::to_value(&page.messages)
            .expect("messages are JSON")
            .as_array()
            .cloned()
            .unwrap_or_default()
    }

    /// The transcript's user rows, as text and the intent their row carries.
    fn prompts(&self, thread_id: &str) -> Vec<(String, Option<String>)> {
        self.transcript(thread_id)
            .iter()
            .filter(|message| message["role"].as_str() == Some("user"))
            .map(|message| {
                let content = &message["content"];
                let text = match content.as_str() {
                    Some(text) => text.to_owned(),
                    None => content
                        .as_array()
                        .map(|blocks| {
                            blocks
                                .iter()
                                .filter_map(|block| block["text"].as_str())
                                .collect::<Vec<_>>()
                                .join("")
                        })
                        .unwrap_or_default(),
                };
                (text, message["intent"].as_str().map(str::to_owned))
            })
            .collect()
    }

    fn texts(&self, thread_id: &str) -> Vec<String> {
        self.transcript(thread_id)
            .iter()
            .map(|message| {
                let content = &message["content"];
                // `MessageContent` is untagged: one plain string, or a list of
                // blocks.
                if let Some(text) = content.as_str() {
                    return text.to_owned();
                }
                content
                    .as_array()
                    .map(|blocks| {
                        blocks
                            .iter()
                            .filter_map(|block| block["text"].as_str())
                            .collect::<Vec<_>>()
                            .join("")
                    })
                    .unwrap_or_default()
            })
            .collect()
    }

    fn asked(&self) -> Vec<String> {
        asked_in(&self.workspace)
    }

    /// Waits for the fold thread to catch up, rather than sleeping a fixed time.
    fn wait_for(&self, mut check: impl FnMut() -> bool) -> bool {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while std::time::Instant::now() < deadline {
            if check() {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        false
    }

    fn touch(&self, name: &str) {
        std::fs::write(self.workspace.join(name), "").expect("marker");
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        // The fold loop ends when its runtime's stream ends, so the runtime goes
        // first; joining before that would wait for a thread that is still
        // following a live process.
        if let Some(thread_id) = self.thread_id.take() {
            self.service.close_runtime(&thread_id);
        }
        if let Some(folder) = self.folder.take() {
            let _ = folder.join();
        }
    }
}

/* ------------------------------------------------------------------ prompts ---- */

#[test]
fn a_prompt_records_the_users_own_words_and_pis_reply_arrives() {
    let mut harness = Harness::new("send");
    let thread_id = harness.open_thread("List the files");

    let answer = harness.request(
        "cmd-send",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "what is in here?" }),
    );
    assert!(answer.ok, "{answer:?}");

    // The user's own message is there without waiting for Pi.
    assert_eq!(
        harness.texts(&thread_id),
        vec!["what is in here?".to_owned()]
    );

    // Pi's reply arrives through the fold, not through the command's answer.
    let settled = harness.wait_for(|| harness.texts(&thread_id).len() >= 2);
    assert!(settled, "Pi's reply never reached the transcript");
    assert_eq!(harness.texts(&thread_id)[1], "hello");
}

#[test]
fn a_queued_prompt_reaches_the_transcript_once_with_its_intent() {
    // A queued prompt has no row of its own — the queue card is what shows it — so
    // Pi's echo is its row, and that row has to say which queue it came from. A turn
    // the daemon started is the other case: its row is written immediately, so Pi's
    // echo of it must not add a second one.
    let mut harness = Harness::new("echo");
    let thread_id = harness.open_thread("Queue and send");

    let queued = harness.request(
        "cmd-follow-up",
        Method::PiFollowUp,
        json!({ "threadId": thread_id, "text": "also check the tests" }),
    );
    assert!(queued.ok, "{queued:?}");
    assert!(
        harness.wait_for(|| harness
            .store
            .queue(&thread_id)
            .expect("store")
            .is_some_and(|queue| !queue.follow_up.is_empty())),
        "the queued prompt never reached the projection"
    );
    // Nothing has been delivered yet, so the queue's words are not in the transcript.
    assert_eq!(harness.texts(&thread_id), Vec::<String>::new());

    let sent = harness.request(
        "cmd-send",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "what is in here?" }),
    );
    assert!(sent.ok, "{sent:?}");

    // The run delivers the queued prompt and echoes the one that started it.
    let settled = harness.wait_for(|| harness.prompts(&thread_id).len() >= 2);
    assert!(
        settled,
        "the two prompts never both reached the transcript: {:?}",
        harness.prompts(&thread_id)
    );
    assert_eq!(
        harness.prompts(&thread_id),
        vec![
            ("what is in here?".to_owned(), Some("turnStart".to_owned())),
            (
                "also check the tests".to_owned(),
                Some("queuedTurn".to_owned())
            ),
        ]
    );
}

#[test]
fn a_thread_row_names_the_agent_it_will_run() {
    let harness = Harness::new("agentkind");
    let created = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": "Run the harness", "agent": "dsh" }),
    );
    assert!(created.ok, "{created:?}");
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    assert_eq!(
        harness.store.thread(&thread_id).expect("read").expect("a thread").agent,
        nexo_proto::entities::AgentKind::Dsh
    );

    // A client that leaves the field out was creating Pi threads before the
    // choice existed, so it keeps getting one.
    let plain = harness.request(
        "cmd-create-plain",
        Method::ThreadsCreate,
        json!({ "title": "Run Pi" }),
    );
    let plain_id = plain.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    assert_eq!(
        harness.store.thread(&plain_id).expect("read").expect("a thread").agent,
        nexo_proto::entities::AgentKind::Pi
    );
}

#[test]
fn a_harness_thread_starts_on_the_hosts_default_preset_and_keeps_what_it_is_given() {
    let harness = Harness::new("workmode");
    let created = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": "Supervised by default", "agent": "dsh" }),
    );
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    assert_eq!(
        harness
            .store
            .thread(&thread_id)
            .expect("read")
            .expect("a thread")
            .work_mode,
        nexo_proto::entities::DSH_WORKSPACE_WRITE.to_owned(),
        "a harness thread asks before a tool until someone says otherwise"
    );

    // The id is the host's own preset, not one of T3 Code's words: the catalog is
    // the host's, so the daemon stores what it was given.
    let changed = harness.request(
        "cmd-workmode",
        Method::ThreadsSetWorkMode,
        json!({ "threadId": thread_id, "workMode": "danger-full-access" }),
    );
    assert!(changed.ok, "{changed:?}");
    assert_eq!(
        harness
            .store
            .thread(&thread_id)
            .expect("read")
            .expect("a thread")
            .work_mode,
        "danger-full-access"
    );
}

#[test]
fn a_draft_can_read_its_agents_work_modes_without_a_thread() {
    let harness = Harness::new("draft-workmodes");
    let answer = harness.request(
        "cmd-draft-workmodes",
        Method::PiAvailableWorkModes,
        json!({ "agent": "codex" }),
    );
    assert!(answer.ok, "{answer:?}");
    let ids: Vec<&str> = answer
        .data
        .as_ref()
        .expect("data")["data"]["modes"]
        .as_array()
        .expect("modes")
        .iter()
        .filter_map(|row| row["id"].as_str())
        .collect();
    assert_eq!(ids, ["read-only", "workspace-write", "danger-full-access"]);
}

#[test]
fn agy_catalog_offers_bypass_and_accepts_switching_to_it() {
    let harness = Harness::new("agy-workmode-bypass");
    let answer = harness.request(
        "cmd-agy-workmodes",
        Method::PiAvailableWorkModes,
        json!({ "agent": "agy" }),
    );
    assert!(answer.ok, "{answer:?}");
    let modes = answer.data.as_ref().expect("data")["data"]["modes"]
        .as_array()
        .expect("modes");
    assert!(
        modes
            .iter()
            .any(|row| row["id"] == json!("bypass") && row["name"] == json!("Bypass")),
        "expected Bypass mode in agy catalog: {modes:?}"
    );

    let created = harness.request(
        "cmd-create-agy",
        Method::ThreadsCreate,
        json!({ "title": "Agy", "agent": "agy" }),
    );
    assert!(created.ok, "{created:?}");
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("threadId")
        .to_owned();

    let to_bypass = harness.request(
        "cmd-agy-bypass",
        Method::ThreadsSetWorkMode,
        json!({ "threadId": thread_id, "workMode": "bypass" }),
    );
    assert!(to_bypass.ok, "{to_bypass:?}");
    assert_eq!(
        harness.store.thread(&thread_id).unwrap().unwrap().work_mode,
        "bypass"
    );

    let to_default = harness.request(
        "cmd-agy-default",
        Method::ThreadsSetWorkMode,
        json!({ "threadId": thread_id, "workMode": "default" }),
    );
    assert!(to_default.ok, "{to_default:?}");
    assert_eq!(
        harness.store.thread(&thread_id).unwrap().unwrap().work_mode,
        "default"
    );
}

#[test]
fn accepting_edits_alone_is_refused_for_a_harness_thread_and_allowed_for_pi() {
    let harness = Harness::new("workmode-edits");
    let harness_thread = harness.request(
        "cmd-create-dsh",
        Method::ThreadsCreate,
        json!({ "title": "Harness", "agent": "dsh" }),
    );
    let harness_id = harness_thread.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    let refused = harness.request(
        "cmd-workmode-dsh",
        Method::ThreadsSetWorkMode,
        json!({ "threadId": harness_id, "workMode": "autoAcceptEdits" }),
    );
    assert!(!refused.ok, "{refused:?}");
    assert_eq!(
        refused.error.expect("an error").code,
        nexo_proto::error::ErrorCode::BadRequest
    );

    // With no live host, the thread's catalog is the stock fallback: the two
    // presets a stock harness configures. `read-only` is a profile-configured
    // preset, so it is only known once the host's own catalog has loaded.
    let readonly = harness.request(
        "cmd-workmode-dsh-readonly",
        Method::ThreadsSetWorkMode,
        json!({ "threadId": harness_id, "workMode": "read-only" }),
    );
    assert!(!readonly.ok, "{readonly:?}");
    let error = readonly.error.expect("an error");
    assert_eq!(error.code, nexo_proto::error::ErrorCode::BadRequest);
    assert!(
        error.message.contains("workspace-write, danger-full-access"),
        "the refusal names the stock fallback: {}",
        error.message
    );

    // Pi enforces nothing, so the same word is not a promise there either — it is
    // only a value a window shows. Storing it keeps one row per thread rather than
    // a second source for the same idea.
    let pi_thread = harness.request(
        "cmd-create-pi",
        Method::ThreadsCreate,
        json!({ "title": "Pi" }),
    );
    let pi_id = pi_thread.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    let accepted = harness.request(
        "cmd-workmode-pi",
        Method::ThreadsSetWorkMode,
        json!({ "threadId": pi_id, "workMode": "autoAcceptEdits" }),
    );
    assert!(accepted.ok, "{accepted:?}");
}

#[test]
fn a_credential_reference_is_a_name_a_host_would_use() {
    let harness = Harness::new("credentials");
    let missing = harness.request(
        "cmd-credential-bad",
        Method::PiSetHarnessCredential,
        json!({ "reference": "deepseek key", "value": "x" }),
    );
    assert!(!missing.ok, "{missing:?}");
    assert_eq!(
        missing.error.expect("an error").code,
        nexo_proto::error::ErrorCode::BadRequest
    );

    // The host is asked only after the request is well-formed, and this machine's
    // harness is not the test's business: what is pinned here is the refusal.
    let empty = harness.request(
        "cmd-credential-empty",
        Method::PiSetHarnessCredential,
        json!({ "reference": "DEEPSEEK_API_KEY", "value": "   " }),
    );
    assert!(!empty.ok, "{empty:?}");
}

#[test]
fn a_command_list_does_not_start_a_process() {
    let harness = Harness::new("commands-idle");
    let created = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": "No process yet" }),
    );
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    let answer = harness.request(
        "cmd-commands",
        Method::PiAvailableCommands,
        json!({ "threadId": thread_id }),
    );
    assert!(answer.ok, "{answer:?}");
    // Nothing is running, so the agent has said nothing — and a query is not a
    // reason to start a process.
    assert_eq!(
        answer.data.expect("data")["data"]["commands"],
        json!([]),
        "an idle thread offers no commands"
    );

    let missing = harness.request(
        "cmd-commands-missing",
        Method::PiAvailableCommands,
        json!({ "threadId": "t-nope" }),
    );
    assert!(!missing.ok, "{missing:?}");
}

#[test]
fn a_work_mode_this_daemon_does_not_have_is_refused() {
    let harness = Harness::new("workmode-unknown");
    let created = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": "Unknown mode" }),
    );
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    let answer = harness.request(
        "cmd-workmode",
        Method::ThreadsSetWorkMode,
        json!({ "threadId": thread_id, "workMode": "yolo" }),
    );
    assert!(!answer.ok, "{answer:?}");
    assert_eq!(
        answer.error.expect("an error").code,
        nexo_proto::error::ErrorCode::BadRequest
    );
}

#[test]
fn an_agent_this_daemon_does_not_have_is_refused() {
    let harness = Harness::new("agentunknown");
    let answer = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": "Run something else", "agent": "someone-else" }),
    );
    assert!(!answer.ok, "{answer:?}");
    assert_eq!(
        answer.error.expect("an error").code,
        nexo_proto::error::ErrorCode::BadRequest
    );
}

#[test]
fn a_thread_without_a_checkout_preserves_its_admitted_prompt_as_a_known_failure() {
    let harness = Harness::new("noruntime");
    // No workspace in the payload, so the thread is created without a runtime.
    let created = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": "No process" }),
    );
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();

    let answer = harness.request(
        "cmd-send",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "hello" }),
    );
    assert!(!answer.ok, "{answer:?}");
    let error = answer.error.expect("an error");
    assert_eq!(error.code, nexo_proto::error::ErrorCode::RuntimeGone);
    assert_eq!(error.details.unwrap()["promptDispatched"], false);
    let messages = harness.transcript(&thread_id);
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0]["content"], "hello");
    let shell = harness.store.thread(&thread_id).unwrap().unwrap();
    let run = shell.run.unwrap();
    assert_eq!(run.status, nexo_proto::entities::RunStatus::Failed);
    assert!(!run.outcome_unknown);
    assert!(harness.asked().is_empty(), "no agent could receive the prompt");
}

#[test]
fn a_thread_created_with_a_prompt_confirms_the_session_first() {
    let harness = Harness::new("createprompt");
    let answer = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({
            "title": "Start working",
            "workspace": harness.workspace,
            "prompt": "fix the flaky test",
        }),
    );
    assert!(answer.ok, "{answer:?}");

    // The order is the point: state confirmed, then the prompt. A prompt sent
    // before the session is known goes to whatever session Pi had open.
    assert_eq!(
        harness.asked(),
        vec!["get_state".to_owned(), "prompt".to_owned()]
    );
}

#[test]
fn a_prompt_carries_its_images_to_pi_and_to_its_row() {
    let mut harness = Harness::new("images");
    let thread_id = harness.open_thread("Look at this");
    let answer = harness.request(
        "cmd-images",
        Method::PiSend,
        json!({
            "threadId": thread_id,
            "text": "what is in this picture?",
            "images": [{"data": "AAEC", "mimeType": "image/png"}],
        }),
    );
    assert!(answer.ok, "{answer:?}");

    // Pi is handed the bytes in its own shape: a prompt that reached the model as
    // text alone would be a picture nobody looked at.
    let sent = nexo_core::testkit::prompts_in(&harness.workspace);
    let prompt = sent.last().expect("a prompt record");
    assert_eq!(prompt["type"], "prompt");
    assert_eq!(prompt["images"][0]["type"], "image");
    assert_eq!(prompt["images"][0]["data"], "AAEC");
    assert_eq!(prompt["images"][0]["mimeType"], "image/png");

    // And the row the daemon wrote keeps them, which is what a reload shows.
    let transcript = harness.transcript(&thread_id);
    assert_eq!(transcript[0]["role"], "user");
    assert_eq!(transcript[0]["content"][0]["text"], "what is in this picture?");
    assert_eq!(transcript[0]["content"][1]["type"], "image");
    assert_eq!(transcript[0]["content"][1]["mime_type"], "image/png");
}

#[test]
fn a_prompt_over_the_image_budget_never_reaches_pi() {
    let mut harness = Harness::new("images-budget");
    let thread_id = harness.open_thread("Too many pictures");

    let too_many = nexo_proto::MAX_PROMPT_IMAGES + 1;
    let images: Vec<Value> = (0..too_many)
        .map(|_| json!({"data": "AAEC", "mimeType": "image/png"}))
        .collect();
    let answer = harness.request(
        "cmd-too-many",
        Method::PiSend,
        json!({"threadId": thread_id, "text": "all of these", "images": images}),
    );
    assert!(!answer.ok, "{answer:?}");
    assert!(
        answer.error.expect("an error").message.contains("at most"),
        "a refusal has to say which budget it broke"
    );

    // Refused before anything was recorded or sent: a refused prompt leaves no row
    // and no turn behind it.
    assert_eq!(harness.asked(), vec!["get_state".to_owned()]);
    assert!(harness.transcript(&thread_id).is_empty());
}

#[test]
fn a_prompt_with_an_image_pi_cannot_decode_is_refused() {
    let mut harness = Harness::new("images-format");
    let thread_id = harness.open_thread("Whatever this is");
    let answer = harness.request(
        "cmd-svg",
        Method::PiSend,
        json!({
            "threadId": thread_id,
            "text": "what is this?",
            "images": [{"data": "AAEC", "mimeType": "image/svg+xml"}],
        }),
    );
    assert!(!answer.ok, "{answer:?}");
    assert!(
        answer.error.expect("an error").message.contains("image/svg+xml"),
        "a refusal names the type it would not take"
    );
    assert!(harness.transcript(&thread_id).is_empty());
}

#[test]
fn an_image_a_reply_names_by_path_is_read_from_its_workspace() {
    let mut harness = Harness::new("image-file");
    let thread_id = harness.open_thread("Show me the screenshot");
    let shot = harness.workspace.join("shot.png");
    std::fs::write(&shot, png_header(120, 60)).expect("a test screenshot");

    // An absolute destination names the file as the reply wrote it.
    let answer = harness.request(
        "cmd-image-absolute",
        Method::ThreadsImageFile,
        json!({"threadId": thread_id, "path": shot}),
    );
    assert!(answer.ok, "{answer:?}");
    let absolute = answer.data.expect("an image");
    assert_eq!(absolute["mimeType"], json!("image/png"));
    assert_eq!(absolute["width"], json!(120));
    assert_eq!(absolute["height"], json!(60));
    assert_eq!(absolute["path"], json!(shot.canonicalize().unwrap()));
    assert!(!absolute["data"].as_str().expect("base64").is_empty());

    // A relative one is the thread's workspace's, which is where the agent ran.
    let answer = harness.request(
        "cmd-image-relative",
        Method::ThreadsImageFile,
        json!({"threadId": thread_id, "path": "shot.png"}),
    );
    assert!(answer.ok, "{answer:?}");
    let relative = answer.data.expect("an image");
    assert_eq!(relative["path"], absolute["path"]);
    assert_eq!(relative["data"], absolute["data"]);

    // A file whose own bytes are not a picture is refused rather than boxed.
    let notes = harness.workspace.join("notes.txt");
    std::fs::write(&notes, b"not a picture").expect("a test file");
    let answer = harness.request(
        "cmd-image-text",
        Method::ThreadsImageFile,
        json!({"threadId": thread_id, "path": notes}),
    );
    assert!(!answer.ok, "{answer:?}");
    assert!(
        answer.error.expect("an error").message.contains("not an image"),
        "a refusal says what it would not read"
    );

    // And a path that names nothing is missing, not an empty picture.
    let answer = harness.request(
        "cmd-image-missing",
        Method::ThreadsImageFile,
        json!({"threadId": thread_id, "path": harness.workspace.join("gone.png")}),
    );
    assert!(!answer.ok, "{answer:?}");
}

#[test]
fn a_file_a_reply_names_by_link_is_read_for_preview() {
    let mut harness = Harness::new("read-file");
    let thread_id = harness.open_thread("Show me linked files");

    // Workspace-relative UTF-8 source file (with displayPath inside workspace).
    let src_dir = harness.workspace.join("src");
    std::fs::create_dir_all(&src_dir).expect("src dir");
    let code = src_dir.join("hello.ts");
    std::fs::write(&code, "const a = 1;\nconst b = 2;\n").expect("source file");

    let answer = harness.request(
        "cmd-read-relative",
        Method::ThreadsReadFile,
        json!({"threadId": thread_id, "path": "src/hello.ts"}),
    );
    assert!(answer.ok, "{answer:?}");
    let relative = answer.data.expect("a file preview");
    assert_eq!(relative["kind"], json!("text"));
    assert_eq!(relative["displayPath"], json!("src/hello.ts"));
    assert_eq!(relative["path"], json!(code.canonicalize().unwrap()));
    assert_eq!(relative["text"], json!("const a = 1;\nconst b = 2;\n"));
    assert_eq!(relative["truncated"], json!(false));

    // Absolute path to the same file resolves to the same canonical path and displayPath.
    let answer = harness.request(
        "cmd-read-absolute",
        Method::ThreadsReadFile,
        json!({"threadId": thread_id, "path": code}),
    );
    assert!(answer.ok, "{answer:?}");
    let absolute = answer.data.expect("absolute file preview");
    assert_eq!(absolute["path"], relative["path"]);
    assert_eq!(absolute["displayPath"], json!("src/hello.ts"));

    // Large UTF-8 file with a multi-byte character crossing the 512 KiB boundary
    // is truncated cleanly without invalid UTF-8 errors.
    let large = harness.workspace.join("large.md");
    let mut payload = vec![b'a'; 512 * 1024 - 1];
    payload.extend_from_slice("中end".as_bytes());
    std::fs::write(&large, &payload).expect("large utf8 file");
    let answer = harness.request(
        "cmd-read-large",
        Method::ThreadsReadFile,
        json!({"threadId": thread_id, "path": "large.md"}),
    );
    assert!(answer.ok, "{answer:?}");
    let truncated = answer.data.expect("truncated file");
    assert_eq!(truncated["kind"], json!("text"));
    assert_eq!(truncated["truncated"], json!(true));
    assert_eq!(truncated["mimeType"], json!("text/markdown"));
    assert_eq!(truncated["bytes"], json!(payload.len()));
    assert_eq!(truncated["text"].as_str().unwrap().len(), 512 * 1024 - 1);

    // Image file returns image kind with dimensions and base64 bytes.
    let shot = harness.workspace.join("shot.png");
    std::fs::write(&shot, png_header(320, 180)).expect("png file");
    let answer = harness.request(
        "cmd-read-image",
        Method::ThreadsReadFile,
        json!({"threadId": thread_id, "path": "shot.png"}),
    );
    assert!(answer.ok, "{answer:?}");
    let image = answer.data.expect("image preview");
    assert_eq!(image["kind"], json!("image"));
    assert_eq!(image["mimeType"], json!("image/png"));
    assert_eq!(image["width"], json!(320));
    assert_eq!(image["height"], json!(180));
    assert!(!image["data"].as_str().expect("base64").is_empty());

    // Binary file returns binary kind instead of failing.
    let bin = harness.workspace.join("data.bin");
    std::fs::write(&bin, b"\x00\x01\x02\xffbinary").expect("binary file");
    let answer = harness.request(
        "cmd-read-binary",
        Method::ThreadsReadFile,
        json!({"threadId": thread_id, "path": "data.bin"}),
    );
    assert!(answer.ok, "{answer:?}");
    let binary = answer.data.expect("binary preview");
    assert_eq!(binary["kind"], json!("binary"));
    assert!(binary["text"].is_null());
    assert!(binary["data"].is_null());
    assert_eq!(binary["bytes"], json!(10));

    // Directory returns directory kind.
    let answer = harness.request(
        "cmd-read-dir",
        Method::ThreadsReadFile,
        json!({"threadId": thread_id, "path": "src"}),
    );
    assert!(answer.ok, "{answer:?}");
    let dir = answer.data.expect("directory preview");
    assert_eq!(dir["kind"], json!("directory"));
    assert_eq!(dir["displayPath"], json!("src"));

    // Missing path fails with NotFound.
    let answer = harness.request(
        "cmd-read-missing",
        Method::ThreadsReadFile,
        json!({"threadId": thread_id, "path": "does-not-exist.ts"}),
    );
    assert!(!answer.ok, "{answer:?}");
}

/// A PNG header carrying a size, for a test file that reads as an image without
/// carrying a whole picture.
fn png_header(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    bytes.extend_from_slice(&13u32.to_be_bytes());
    bytes.extend_from_slice(b"IHDR");
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes
}

/* ----------------------------------------------------------------- receipts ---- */

#[test]
fn a_command_id_is_only_run_once() {
    let mut harness = Harness::new("once");
    let thread_id = harness.open_thread("Send once");
    let payload = json!({ "threadId": thread_id, "text": "ship it" });

    let first = harness.request("cmd-a", Method::PiSend, payload.clone());
    assert!(first.ok, "{first:?}");
    let second = harness.request("cmd-a", Method::PiSend, payload);
    assert_eq!(second, first, "a retry gets the stored answer");

    // Pi was asked once. This is the whole point of the receipt.
    let prompts = harness
        .asked()
        .iter()
        .filter(|asked| *asked == "prompt")
        .count();
    assert_eq!(prompts, 1, "{:?}", harness.asked());
}

#[test]
fn the_same_command_id_with_different_words_is_refused() {
    let mut harness = Harness::new("conflict");
    let thread_id = harness.open_thread("Reuse");

    harness.request(
        "cmd-a",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "first" }),
    );
    let second = harness.request(
        "cmd-a",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "second" }),
    );
    assert!(!second.ok, "{second:?}");
    let error = second.error.expect("an error");
    assert_eq!(error.code, nexo_proto::error::ErrorCode::Conflict);
    assert!(
        error.message.contains("different content"),
        "{}",
        error.message
    );
    assert_eq!(
        harness
            .asked()
            .iter()
            .filter(|asked| *asked == "prompt")
            .count(),
        1
    );
}

#[test]
fn a_command_still_running_is_not_run_again() {
    let mut harness = Harness::new("inflight");
    let thread_id = harness.open_thread("Slow");
    harness.touch(".slow_prompt");
    let payload = json!({ "threadId": thread_id, "text": "take your time" });

    let running = std::thread::scope(|scope| {
        let borrowed = &harness;
        let payload_for_thread = payload.clone();
        let first =
            scope.spawn(move || borrowed.request("cmd-slow", Method::PiSend, payload_for_thread));
        std::thread::sleep(std::time::Duration::from_millis(300));
        let again = harness.request("cmd-slow", Method::PiSend, payload);
        assert!(!again.ok, "{again:?}");
        let error = again.error.expect("an error");
        assert_eq!(error.code, nexo_proto::error::ErrorCode::Conflict);
        assert!(error.message.contains("still running"), "{}", error.message);
        first.join().expect("the first finished")
    });
    assert!(running.ok, "{running:?}");
}

#[test]
fn a_prompt_pi_never_answers_leaves_an_unknown_receipt() {
    // A short timeout makes the unknown outcome observable in a test; the rule is
    // the same at the production timeout.
    let mut harness = Harness::build("timeout", Some(std::time::Duration::from_millis(300)));
    let thread_id = harness.open_thread("No answer");
    harness.touch(".slow_prompt");
    let payload = json!({ "threadId": thread_id, "text": "did this reach pi?" });

    let answer = harness.request("cmd-maybe", Method::PiSend, payload.clone());
    assert!(!answer.ok, "{answer:?}");
    let error = answer.error.expect("an error");
    assert_eq!(error.code, nexo_proto::error::ErrorCode::Timeout);
    assert!(
        error.message.contains("cannot say whether"),
        "{}",
        error.message
    );

    // The receipt says unknown, not failed: the prompt may well have landed.
    let receipt = harness
        .store
        .receipt("cmd-maybe")
        .expect("a receipt")
        .expect("the receipt is kept");
    assert_eq!(receipt.state, nexo_proto::receipt::ReceiptState::Unknown);

    // An unknown outcome cannot be automatically retried.
    let again = harness.request("cmd-maybe", Method::PiSend, payload);
    let error = again.error.expect("an error");
    assert_eq!(error.code, nexo_proto::error::ErrorCode::OutcomeUnknown);
    assert_eq!(error.retry, Retry::Never);
}

#[test]
fn agent_preset_and_job_input_are_actions_the_service_carries_out() {
    // Both are classified as actions (they change an agent session and a job's
    // stdin), so the dispatch has to carry them out and leave a receipt rather
    // than fall through to "not carried out by this build".
    let mut harness = Harness::new("action-dispatch");
    let thread_id = harness.open_thread("Actions");
    let sent = harness.request(
        "cmd-send",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "warm up" }),
    );
    assert!(sent.ok, "{sent:?}");

    let preset = harness.request(
        "cmd-preset",
        Method::PiSetAgentPreset,
        json!({ "threadId": thread_id, "preset": "standard" }),
    );
    assert!(preset.ok, "{preset:?}");
    let input = harness.request(
        "cmd-job-input",
        Method::PiJobInput,
        json!({ "threadId": thread_id, "jobId": "job-1", "input": "yes\n", "close": false }),
    );
    assert!(input.ok, "{input:?}");
    assert!(harness.store.receipt("cmd-preset").unwrap().is_some(), "an action leaves a receipt");
    assert!(harness.store.receipt("cmd-job-input").unwrap().is_some());
}

#[test]
fn a_query_leaves_no_receipt() {
    let harness = Harness::new("query");
    let answer = harness.request("cmd-ping", Method::EnvironmentPing, json!({}));
    assert!(answer.ok, "{answer:?}");
    assert!(
        harness.store.receipt("cmd-ping").expect("store").is_none(),
        "a read has no side effect to remember"
    );
}

/* ------------------------------------------------------------------- queues ---- */

#[test]
fn a_queue_rewrite_re_sends_everything_in_order() {
    let mut harness = Harness::new("queue");
    let thread_id = harness.open_thread("Queue");

    // Two follow-ups, queued in order.
    harness.request(
        "cmd-f1",
        Method::PiFollowUp,
        json!({ "threadId": thread_id, "text": "first queued" }),
    );
    harness.request(
        "cmd-f2",
        Method::PiFollowUp,
        json!({ "threadId": thread_id, "text": "second queued" }),
    );
    let queued = harness.wait_for(|| {
        harness.queue_of(&thread_id)["followUp"]
            .as_array()
            .is_some_and(|items| items.len() == 2)
    });
    assert!(queued, "the queue never appeared in the projection");

    // Promote the second one to steering.
    let item_id = format!("{thread_id}-qf1");
    let answer = harness.request(
        "cmd-promote",
        Method::PiQueueSteer,
        json!({ "threadId": thread_id, "itemId": item_id }),
    );
    assert!(answer.ok, "{answer:?}");

    // Clear, then the promoted prompt as steering, then the rest in order.
    let asked = harness.asked();
    let from_clear = asked
        .iter()
        .rposition(|asked| asked == "clear_queue")
        .expect("a clear");
    assert_eq!(
        &asked[from_clear..],
        &[
            "clear_queue".to_owned(),
            "steer".to_owned(),
            "follow_up".to_owned()
        ]
    );
    assert_eq!(answer.data.expect("data")["resent"], json!(2));

    // The queue the fold ends up with is Pi's, not the one the client asked for.
    let settled = harness.wait_for(|| {
        let queue = harness.queue_of(&thread_id);
        queue["steering"]
            .as_array()
            .is_some_and(|items| items.len() == 1)
            && queue["followUp"]
                .as_array()
                .is_some_and(|items| items.len() == 1)
    });
    assert!(settled, "the rewritten queue never reached the projection");
    let queue = harness.queue_of(&thread_id);
    assert_eq!(queue["steering"][0]["text"], json!("second queued"));
    assert_eq!(queue["followUp"][0]["text"], json!("first queued"));
}

#[test]
fn a_queue_rewrite_keeps_a_prompts_file_cards_and_paths() {
    let mut harness = Harness::new("queue-files");
    let thread_id = harness.open_thread("Queue files");
    harness.request(
        "cmd-f1",
        Method::PiFollowUp,
        json!({
            "threadId": thread_id,
            "text": "read it",
            "files": [{ "name": "notes.txt", "mimeType": "text/plain", "data": "aGVsbG8=" }],
        }),
    );
    assert!(
        harness.wait_for(|| {
            harness.queue_of(&thread_id)["followUp"][0]["files"]
                .as_array()
                .is_some_and(|files| files.len() == 1)
        }),
        "the queued row never kept its file: {:?}",
        harness.queue_of(&thread_id)
    );

    let first = harness.queue_of(&thread_id)["followUp"][0].clone();
    let path = first["files"][0]["path"].as_str().expect("a path").to_owned();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "hello");
    assert_eq!(first["text"], json!("read it"));
    assert!(first["promptText"].as_str().unwrap().contains(&path));
    // A text-only replacement names the same row, so the daemon keeps its files.
    let replaced = harness.request(
        "cmd-replace",
        Method::ThreadsReplaceQueue,
        json!({ "threadId": thread_id, "steering": [], "followUp": [{ "text": "read it" }] }),
    );
    assert!(replaced.ok, "{replaced:?}");
    assert!(
        harness.wait_for(|| {
            harness.queue_of(&thread_id)["followUp"][0]["files"]
                .as_array()
                .is_some_and(|files| files.len() == 1)
        }),
        "the rewritten queue lost its file"
    );
    let item_id = harness.queue_of(&thread_id)["followUp"][0]["id"]
        .as_str()
        .expect("an item id")
        .to_owned();

    let promoted = harness.request(
        "cmd-promote",
        Method::PiQueueSteer,
        json!({ "threadId": thread_id, "itemId": item_id }),
    );
    assert!(promoted.ok, "{promoted:?}");
    assert!(
        harness.wait_for(|| {
            harness.queue_of(&thread_id)["steering"][0]["files"]
                .as_array()
                .is_some_and(|files| files.len() == 1)
        }),
        "the promoted row lost its file"
    );
    let resent = prompts_in(&harness.workspace);
    assert!(
        resent.iter().any(|prompt| prompt["message"]
            .as_str()
            .is_some_and(|message| message.contains(&path))),
        "the promoted prompt did not name its file: {resent:?}"
    );
}

#[test]
fn a_prompt_promoted_out_of_the_queue_is_marked_as_a_steer() {
    // The row for a promoted prompt has to say it steered, not that it came from the
    // queue it left — that is what T3 Code's transcript marks once per run.
    let mut harness = Harness::new("promote");
    let thread_id = harness.open_thread("Promote");
    harness.request(
        "cmd-f1",
        Method::PiFollowUp,
        json!({ "threadId": thread_id, "text": "first queued" }),
    );
    harness.request(
        "cmd-f2",
        Method::PiFollowUp,
        json!({ "threadId": thread_id, "text": "second queued" }),
    );
    assert!(
        harness.wait_for(|| harness.queue_of(&thread_id)["followUp"]
            .as_array()
            .is_some_and(|items| items.len() == 2)),
        "the queue never appeared in the projection"
    );

    let promoted = harness.request(
        "cmd-promote",
        Method::PiQueueSteer,
        json!({ "threadId": thread_id, "itemId": format!("{thread_id}-qf1") }),
    );
    assert!(promoted.ok, "{promoted:?}");

    // The next turn delivers what the queue held.
    let sent = harness.request(
        "cmd-send",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "go on" }),
    );
    assert!(sent.ok, "{sent:?}");
    let settled = harness.wait_for(|| harness.prompts(&thread_id).len() >= 3);
    assert!(
        settled,
        "the queue was never delivered: {:?}",
        harness.prompts(&thread_id)
    );
    let intents = harness.prompts(&thread_id);
    assert_eq!(
        intents.iter().find(|(text, _)| text == "second queued"),
        Some(&(
            "second queued".to_owned(),
            Some("promotedQueuedToSteer".to_owned())
        )),
        "the promoted row lost the intent it went out with"
    );
    assert_eq!(
        intents.iter().find(|(text, _)| text == "first queued"),
        Some(&("first queued".to_owned(), Some("queuedTurn".to_owned()))),
        "the prompt left in the queue keeps its own intent"
    );
}

#[test]
fn a_steer_with_no_turn_running_starts_the_turn() {
    // The window decides "steer" from a row that may already have moved on: a run
    // can end between the keystroke and the command. Pi holds a steer until the run
    // it was aimed at reaches its next step, so with no run there is nothing that
    // would ever deliver it — the daemon turns it into the turn it was meant for.
    let mut harness = Harness::new("steer-idle");
    let thread_id = harness.open_thread("Steer with no run");

    let answer = harness.request(
        "cmd-steer",
        Method::PiSteer,
        json!({ "threadId": thread_id, "text": "keep going" }),
    );
    assert!(answer.ok, "{answer:?}");

    let asked = harness.asked();
    assert!(asked.contains(&"prompt".to_owned()), "{asked:?}");
    assert!(
        !asked.contains(&"steer".to_owned()),
        "a steer with nothing to steer into was still offered as one: {asked:?}"
    );

    // One row, not two: the daemon records the prompt and Pi's echo of the same
    // words is the duplicate the projector already answers.
    assert!(harness.wait_for(|| !harness.prompts(&thread_id).is_empty()));
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert_eq!(
        harness.prompts(&thread_id),
        vec![("keep going".to_owned(), Some("turnStart".to_owned()))]
    );
}

#[test]
fn a_steer_into_a_running_turn_waits_for_the_turn_to_take_it() {
    // While a turn is in flight the prompt really is a steer: Pi holds it until the
    // run reaches its next step, and its echo is the row. Recording one here would
    // put the same words in the transcript twice.
    let mut harness = Harness::new("steer-running");
    let thread_id = harness.open_thread("Steer with a run");
    /* A turn that stays open: Pi is blocked on a question, so the run it belongs to
     * is the one the steer has to reach. */
    harness.touch(".dialog");
    let sent = harness.request(
        "cmd-send",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "start" }),
    );
    assert!(sent.ok, "{sent:?}");
    assert!(
        harness.wait_for(|| {
            harness
                .store
                .thread(&thread_id)
                .ok()
                .flatten()
                .and_then(|shell| shell.run)
                .is_some_and(|run| run.is_open())
        }),
        "the turn never opened"
    );

    let answer = harness.request(
        "cmd-steer",
        Method::PiSteer,
        json!({ "threadId": thread_id, "text": "this way instead" }),
    );
    assert!(answer.ok, "{answer:?}");
    assert!(harness.asked().contains(&"steer".to_owned()));
    assert_eq!(answer.data.expect("data")["disposition"], json!("queued"));
    assert!(
        !harness
            .prompts(&thread_id)
            .iter()
            .any(|(text, _)| text == "this way instead"),
        "the steer got a row before the turn took it"
    );
}

#[test]
fn a_queue_rewrite_that_fails_part_way_reports_what_pi_actually_holds() {
    let mut harness = Harness::new("queuefail");
    let thread_id = harness.open_thread("Queue failure");

    harness.request(
        "cmd-f1",
        Method::PiFollowUp,
        json!({ "threadId": thread_id, "text": "queued one" }),
    );
    harness.request(
        "cmd-f2",
        Method::PiFollowUp,
        json!({ "threadId": thread_id, "text": "queued two" }),
    );
    harness.wait_for(|| {
        harness.queue_of(&thread_id)["followUp"]
            .as_array()
            .is_some_and(|items| items.len() == 2)
    });
    harness.touch(".fail_steer");

    let answer = harness.request(
        "cmd-promote",
        Method::PiQueueSteer,
        json!({ "threadId": thread_id, "itemId": format!("{thread_id}-qf0") }),
    );
    assert!(!answer.ok, "{answer:?}");
    let error = answer.error.expect("an error");
    let details = error.details.expect("details");
    // The clear succeeded and the promoted prompt failed, so nothing was re-sent.
    assert_eq!(details["resent"], json!(0));
    assert_eq!(details["failed"], json!("queued one"));
    assert!(
        details["resend"]
            .as_str()
            .unwrap_or_default()
            .contains("do not resend"),
        "{details}"
    );
    // The queue reported is the one Pi has, which after a clear is empty — not the
    // queue the client asked for.
    assert_eq!(details["queue"]["followUp"], json!([]));
}

impl Harness {
    fn queue_of(&self, thread_id: &str) -> Value {
        self.store
            .queue(thread_id)
            .expect("a queue")
            .map(|queue| json!({ "steering": queue.steering, "followUp": queue.follow_up }))
            .unwrap_or_else(|| json!({ "steering": [], "followUp": [] }))
    }
}

/* ----------------------------------------------------------------- threads ---- */

#[test]
fn a_rename_reaches_the_session_when_there_is_one() {
    let mut harness = Harness::new("rename");
    let thread_id = harness.open_thread("Before");

    let answer = harness.request(
        "cmd-rename",
        Method::ThreadsRename,
        json!({ "threadId": thread_id, "title": "After" }),
    );
    assert!(answer.ok, "{answer:?}");
    assert_eq!(answer.data.expect("data")["piNotified"], json!(true));
    assert!(harness.asked().contains(&"set_session_name".to_owned()));

    let shell = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    assert_eq!(shell.title, "After");
}

#[test]
fn a_rename_without_a_runtime_still_stands() {
    let harness = Harness::new("rename2");
    let created = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": "Before" }),
    );
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();

    let answer = harness.request(
        "cmd-rename",
        Method::ThreadsRename,
        json!({ "threadId": thread_id, "title": "After" }),
    );
    assert!(answer.ok, "{answer:?}");
    assert_eq!(answer.data.expect("data")["piNotified"], json!(false));
    let shell = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    assert_eq!(shell.title, "After");
}

#[test]
fn pinning_a_thread_moves_it_and_pinning_again_releases_it() {
    let mut harness = Harness::new("pin");
    let thread_id = harness.open_thread("Pinned");

    let answer = harness.request(
        "cmd-pin",
        Method::ThreadsPin,
        json!({ "threadId": thread_id }),
    );
    assert!(answer.ok, "{answer:?}");
    let shell = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    assert!(
        shell.pinned_at_ms.is_some(),
        "pinning stamped a time, which is what the sidebar orders by"
    );

    // The same method again is the way out: the sidebar has one control, and a
    // client that had to track pinned state itself would be a second source of
    // truth for it.
    let answer = harness.request(
        "cmd-unpin",
        Method::ThreadsPin,
        json!({ "threadId": thread_id }),
    );
    assert!(answer.ok, "{answer:?}");
    let shell = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    assert_eq!(
        shell.pinned_at_ms, None,
        "pinning twice is a toggle, not a restamp"
    );
}

#[test]
fn settling_unpins_and_pinning_a_settled_thread_brings_it_back() {
    let harness = Harness::new("pin-settlement");
    let created = harness.request(
        "create",
        Method::ThreadsCreate,
        json!({ "title": "Target" }),
    );
    let id = created.data.unwrap()["threadId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(
        harness
            .request(
                "pin",
                Method::ThreadsPin,
                json!({ "threadId": id, "pinned": true })
            )
            .ok
    );
    assert!(
        harness
            .request("settle", Method::ThreadsSettle, json!({ "threadId": id }))
            .ok
    );
    let settled = harness.store.thread(&id).unwrap().unwrap();
    assert!(settled.settled_at_ms.is_some());
    assert!(settled.pinned_at_ms.is_none());
    assert!(
        harness
            .request(
                "pin-again",
                Method::ThreadsPin,
                json!({ "threadId": id, "pinned": true })
            )
            .ok
    );
    let pinned = harness.store.thread(&id).unwrap().unwrap();
    assert!(pinned.settled_at_ms.is_none());
    assert!(pinned.unsettled_at_ms.is_some());
    assert!(pinned.pinned_at_ms.is_some());
}

#[test]
fn explicit_pin_actions_from_stale_windows_do_not_toggle_each_other() {
    let harness = Harness::new("explicit-pin");
    let created = harness.request(
        "create",
        Method::ThreadsCreate,
        json!({ "title": "Pin target" }),
    );
    let id = created.data.unwrap()["threadId"]
        .as_str()
        .unwrap()
        .to_owned();
    for pinned in [true, false] {
        let payload = json!({ "threadId": id, "pinned": pinned });
        let first = harness.request(
            &format!("first-{pinned}"),
            Method::ThreadsPin,
            payload.clone(),
        );
        assert!(first.ok, "{first:?}");
        let once = harness.store.thread(&id).unwrap().unwrap();
        let second = harness.request(&format!("stale-{pinned}"), Method::ThreadsPin, payload);
        assert!(second.ok, "{second:?}");
        let twice = harness.store.thread(&id).unwrap().unwrap();
        assert_eq!(twice.pinned_at_ms.is_some(), pinned);
        assert_eq!(twice.pinned_at_ms, once.pinned_at_ms);
        assert_eq!(
            twice.through_seq, once.through_seq,
            "the same intent emits no extra event"
        );
    }
    let invalid = harness.request(
        "invalid-pin",
        Method::ThreadsPin,
        json!({ "threadId": id, "pinned": "yes" }),
    );
    assert!(!invalid.ok);
    assert!(
        harness
            .store
            .thread(&id)
            .unwrap()
            .unwrap()
            .pinned_at_ms
            .is_none()
    );
}

#[test]
fn pinning_a_thread_that_does_not_exist_says_so() {
    let harness = Harness::new("pin-missing");
    let answer = harness.request(
        "cmd-pin",
        Method::ThreadsPin,
        json!({ "threadId": "t-nope" }),
    );
    assert!(!answer.ok, "{answer:?}");
    assert_eq!(
        answer.error.expect("error").code,
        nexo_proto::error::ErrorCode::NotFound,
        "a pin that landed nowhere must not answer as if it had"
    );
}

#[test]
fn a_restarted_daemon_keeps_minting_ids_that_do_not_collide() {
    let mut harness = Harness::new("restart");
    let thread_id = harness.open_thread("Continue");
    harness.request(
        "cmd-send",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "first" }),
    );
    harness.wait_for(|| harness.texts(&thread_id).len() >= 2);
    let before = harness.transcript(&thread_id);
    let ids_before: Vec<String> = before
        .iter()
        .map(|message| message["id"].as_str().unwrap_or_default().to_owned())
        .collect();

    // Close the process, drop the service, and bring it back over the same store.
    harness.service.close_runtime(&thread_id);
    if let Some(folder) = harness.folder.take() {
        let _ = folder.join();
    }
    let store = Arc::clone(&harness.store);
    let mut reopened = Harness::reattach(harness.scratch.path(), store);
    reopened.service.hydrate().expect("hydrate");
    reopened.service.recover().expect("recover");
    // The thread is reopened the way a client would: the stored row carries the
    // session to resume.
    let shell = reopened
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    reopened
        .service
        .open_runtime(
            &thread_id,
            &reopened.workspace,
            shell.agent,
            shell.work_mode,
            shell.session_file.as_deref(),
            None,
        )
        .expect("restart the runtime");
    reopened.thread_id = Some(thread_id.clone());
    reopened.start_folder(&thread_id);

    let answer = reopened.request(
        "cmd-send-2",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "second" }),
    );
    assert!(answer.ok, "{answer:?}");
    let settled = reopened.wait_for(|| reopened.transcript(&thread_id).len() > before.len());
    assert!(settled, "the restarted daemon lost the new message");

    let ids_after: Vec<String> = reopened
        .transcript(&thread_id)
        .iter()
        .map(|message| message["id"].as_str().unwrap_or_default().to_owned())
        .collect();
    // Every id from before is still there, and the new ones are different.
    for id in &ids_before {
        assert!(ids_after.contains(id), "{id} disappeared");
    }
    let new_ids: Vec<&String> = ids_after
        .iter()
        .filter(|id| !ids_before.contains(id))
        .collect();
    assert!(!new_ids.is_empty(), "nothing new was written");
    let mut unique = new_ids.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), new_ids.len(), "an id was minted twice");
}

impl Harness {
    /// A second service over the same store, as a restarted daemon would be.
    fn reattach(scratch: &Path, store: Arc<Store>) -> Harness {
        let environment = Environment::detect(EnvironmentConfig {
            pi_binary: Some(scratch.join("pi").to_string_lossy().into_owned()),
            extra_path: Vec::new(),
            ..Default::default()
        });
        Harness {
            scratch: Scratch::reattach(scratch),
            store: Arc::clone(&store),
            service: Arc::new(Service::new(store, RuntimeManager::new(environment, 8))),
            folder: None,
            workspace: scratch.join("checkout"),
            thread_id: None,
            clock: None,
        }
    }
}

/* --------------------------------------------------------------- worktrees ---- */

/// A real Git checkout with one commit, for the tests that make and remove a
/// managed worktree. These run Git rather than fake it: the point of the method is
/// that the checkout is really gone, and a fake would test the wrong thing.
fn git_repo(scratch: &Path) -> PathBuf {
    let repo = scratch.join("repo");
    std::fs::create_dir_all(&repo).expect("repo");
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .args(args)
            .current_dir(&repo)
            .output()
            .expect("git");
    };
    git(&["init", "-q", "-b", "main"]);
    std::fs::write(repo.join("README.md"), "hello").expect("file");
    git(&["add", "."]);
    git(&[
        "-c",
        "user.email=nexo@example.com",
        "-c",
        "user.name=nexo",
        "commit",
        "-qm",
        "start",
    ]);
    repo
}

#[test]
fn workspace_delivery_commits_selected_paths_and_pushes_only_the_reviewed_branch() {
    let harness = Harness::new("workspace-delivery");
    let repo = git_repo(harness.scratch.path());
    let remote = harness.scratch.path().join("remote.git");
    let git = |root: &Path, args: &[&str]| {
        let output = std::process::Command::new("git").args(args).current_dir(root).output().unwrap();
        assert!(output.status.success(), "{args:?}: {}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap().trim_end().to_owned()
    };
    git(harness.scratch.path(), &["init", "--bare", "-q", remote.to_str().unwrap()]);
    git(&repo, &["config", "user.email", "test@example.test"]);
    git(&repo, &["config", "user.name", "Nexo Test"]);
    git(&repo, &["config", "commit.gpgsign", "false"]);
    git(&repo, &["remote", "add", "origin", remote.to_str().unwrap()]);
    git(&repo, &["branch", "local-only"]);
    git(&repo, &["tag", "local-only"]);
    git(&repo, &["config", "remote.origin.mirror", "true"]);
    let project = harness.request("register", Method::ProjectsRegister, json!({ "path": repo })).data.unwrap();
    let created = harness.request("create", Method::ThreadsCreate, json!({
        "projectId": project["id"], "workspace": repo, "title": "Deliver this checkout"
    }));
    assert!(created.ok, "{created:?}");
    let created = created.data.unwrap();
    let thread = &created["threadId"];
    let status = || harness.request("status", Method::WorkspaceDeliveryStatus, json!({ "threadId": thread })).data.unwrap();
    let before = status();
    assert_eq!(before["branch"], "main");
    assert_eq!(before["remote"], "origin");
    assert_eq!(before["upstream"], Value::Null);

    let path = " [literal]\tname.md ";
    std::fs::write(repo.join(path), "selected\n").unwrap();
    std::fs::write(repo.join("other-staged.md"), "staged on purpose\n").unwrap();
    git(&repo, &["add", "--", "other-staged.md"]);
    std::fs::write(repo.join("other-staged.md"), "unstaged too\n").unwrap();
    std::fs::write(repo.join("other.md"), "untouched\n").unwrap();
    std::fs::remove_file(repo.join("README.md")).unwrap();

    let commit = |command, files: &[&str], branch: &Value| harness.request(command, Method::WorkspaceCommit, json!({
        "threadId": thread, "files": files, "message": "Selected changes", "head": before["head"], "branch": branch,
    }));
    assert!(!commit("mixed", &["other-staged.md"], &before["branch"]).ok);
    assert!(!commit("changed-branch", &[path], &json!("local-only")).ok);
    let response = commit("commit", &[path, "README.md"], &before["branch"]);
    assert!(response.ok, "{response:?}");
    let committed = response.data.unwrap();
    assert_ne!(committed["head"], before["head"]);
    let names = git(&repo, &["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "HEAD"]);
    assert!(names.contains(&format!("{path}\0")) && names.contains("README.md\0"), "{names:?}");
    assert_eq!(names.matches('\0').count(), 2);
    assert_eq!(git(&repo, &["show", ":other-staged.md"]), "staged on purpose");
    assert_eq!(std::fs::read_to_string(repo.join("other-staged.md")).unwrap(), "unstaged too\n");
    assert!(!commit("outdated", &["other.md"], &before["branch"]).ok);

    let push = |command, head: &Value| harness.request(command, Method::WorkspacePush, json!({
        "threadId": thread, "head": head, "branch": before["branch"], "remote": before["remote"],
    }));
    assert!(!push("stale-push", &before["head"]).ok);
    let response = push("push", &committed["head"]);
    assert!(response.ok, "{response:?}");
    assert_eq!(git(&remote, &["for-each-ref", "--format=%(refname)"]), "refs/heads/main");
    assert_eq!(git(&remote, &["rev-parse", "refs/heads/main"]), committed["head"].as_str().unwrap());
    assert_eq!(status()["upstream"], "origin/main");

    git(&repo, &["remote", "set-url", "--push", "origin", "git@github.com:example/fixture.git"]);
    let gh = harness.scratch.path().join("gh");
    std::fs::write(&gh, r#"#!/bin/sh
test "$1:$2:$3:$4" = "api:graphql:--hostname:github.com" || exit 2
test "$8:${10}:${12}" = "owner=example:name=fixture:head=main" || exit 2
printf '%s\n' '{"data":{"repository":{"pullRequests":{"nodes":[
  {"number":9,"state":"OPEN","headRepository":{"nameWithOwner":"different/fixture"}},
  {"number":8,"state":"CLOSED","headRepository":{"nameWithOwner":"example/fixture"}},
  {"number":7,"state":"OPEN","headRepository":{"nameWithOwner":"example/fixture"}}
]}}}}'
"#).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
        let answer = nexo_core::workspace_delivery::GitDelivery::default()
            .pull_request(&repo, "main", harness.scratch.path().to_str().unwrap()).unwrap();
        assert_eq!(answer["number"], 7);
    }
}

#[test]
fn workspace_changes_follow_the_thread_checkout_and_read_each_git_layer() {
    let harness = Harness::new("workspace-changes");
    let repo = git_repo(harness.scratch.path());
    let worktree = harness.scratch.path().join("other checkout");
    let git = |root: &Path, args: &[&str]| {
        let output = std::process::Command::new("git")
            .args(args)
            .current_dir(root)
            .output()
            .unwrap();
        assert!(output.status.success(), "{args:?}: {}", String::from_utf8_lossy(&output.stderr));
        output.stdout
    };
    git(&repo, &["worktree", "add", "--detach", worktree.to_str().unwrap()]);
    std::fs::write(repo.join("project-only"), "outside this checkout\n").unwrap();
    std::fs::write(worktree.join("README.md"), "staged version\n").unwrap();
    git(&worktree, &["add", "--", "README.md"]);
    std::fs::write(worktree.join("README.md"), "working version\n").unwrap();
    let new_file = "new [literal]\tname.md";
    std::fs::write(worktree.join(new_file), "new contents\n").unwrap();
    std::fs::write(worktree.join(".gitignore"), "local-secret\n").unwrap();
    std::fs::write(worktree.join("local-secret"), "ignored\n").unwrap();
    let project = harness.request("register", Method::ProjectsRegister, json!({ "path": repo }));
    let project = project.data.unwrap();
    let created = harness.request("create", Method::ThreadsCreate, json!({
        "projectId": project["id"], "workspace": repo, "title": "Inspect this checkout"
    }));
    let created = created.data.unwrap();
    let thread = &created["threadId"];
    let changes = || harness.request("changes", Method::WorkspaceChanges, json!({
        "threadId": thread,
    })).data.unwrap();
    assert!(changes()["files"].as_array().unwrap().iter().any(|file| file["path"] == "project-only"));
    assert!(!worktree.join(".requests.log").exists());
    let attached = harness.request("attach", Method::WorkspaceAttachWorktree, json!({
        "threadId": thread, "workspace": repo, "path": worktree
    }));
    assert!(attached.ok, "{attached:?}");
    let before = git(&worktree, &["ls-files", "--stage", "-z"]);
    let answer = changes();
    assert_eq!(answer["isGitRepo"], true);
    let files = answer["files"].as_array().unwrap();
    assert_eq!(files[0], json!({"kind": "staged", "path": "README.md", "added": 1, "removed": 1}));
    assert_eq!(files[1], json!({"kind": "unstaged", "path": "README.md", "added": 1, "removed": 1}));
    assert!(files.contains(&json!({"kind": "untracked", "path": new_file, "added": null, "removed": null})));
    assert!(!files.iter().any(|file| file["path"] == "project-only" || file["path"] == "local-secret"));

    let patch = |kind, path| harness.request("patch", Method::WorkspaceChangePatch, json!({
        "threadId": thread, "kind": kind, "path": path,
    }));
    for (kind, path, expected) in [
        ("staged", "README.md", "+staged version"),
        ("unstaged", "README.md", "+working version"),
        ("untracked", new_file, "+new contents"),
    ] {
        let response = patch(kind, path);
        assert!(response.ok, "{response:?}");
        assert!(response.data.unwrap()["text"].as_str().unwrap().contains(expected));
    }
    assert!(!patch("untracked", "../project-only").ok);
    assert!(!patch("untracked", "local-secret").ok);
    assert_eq!(git(&worktree, &["ls-files", "--stage", "-z"]), before);

    let ordinary = harness.request("plain-project", Method::ProjectsRegister, json!({ "path": harness.workspace }));
    let ordinary = harness.request("plain-thread", Method::ThreadsCreate, json!({
        "projectId": ordinary.data.unwrap()["id"], "workspace": harness.workspace, "title": "Plain directory",
    }));
    let answer = harness.request("plain-changes", Method::WorkspaceChanges, json!({
        "threadId": ordinary.data.unwrap()["threadId"],
    }));
    assert_eq!(answer.data.unwrap(), json!({ "isGitRepo": false, "files": [], "truncated": false }));
}

#[test]
fn project_scripts_run_in_the_thread_checkout_and_keep_a_failed_setup_attached() {
    let harness = Harness::new("project-scripts");
    let repo = git_repo(harness.scratch.path());
    let registered = harness.request("register", Method::ProjectsRegister, json!({ "path": repo }));
    let thread = harness.request("create", Method::ThreadsCreate, json!({
        "projectId": registered.data.unwrap()["id"], "title": "Script worktree"
    })).data.unwrap()["threadId"].clone();
    let config = |revision, command, setup| json!({
        "threadId": thread,
        "config": { "revision": revision, "scripts": [{ "name": "Prepare", "command": command }], "setup": setup }
    });
    let failed_setup = "printf 'init marker\\n' > initialized.txt; printf 'dependency error\\n' >&2; exit 7";
    let saved = harness.request("save", Method::ProjectsSaveScripts, config(0, failed_setup, Some("Prepare")));
    assert_eq!(saved.data.unwrap()["revision"], 1);
    let stale = harness.request("stale", Method::ProjectsSaveScripts, config(0, "exit 0", None));
    assert!(!stale.ok);
    let setup = harness.request("worktree", Method::WorkspaceCreateWorktree, json!({
        "threadId": thread, "workspace": repo, "branch": "test/project-scripts", "baseRef": "main",
        "startFromOrigin": false
    }));
    assert!(!setup.ok, "{setup:?}");
    assert!(setup.error.unwrap().message.contains("dependency error"));
    let shell = harness.store.thread(thread.as_str().unwrap()).unwrap().unwrap();
    let checkout = PathBuf::from(shell.worktree_path.unwrap());
    assert_eq!(std::fs::read_to_string(checkout.join("initialized.txt")).unwrap(), "init marker\n");
    assert!(!repo.join("initialized.txt").exists());
    assert!(!checkout.join(".requests.log").exists());

    let saved = harness.request("save-retry", Method::ProjectsSaveScripts, config(1, "cat initialized.txt; pwd -P; exit 3", None));
    assert_eq!(saved.data.unwrap()["revision"], 2);
    let run = harness.request("run", Method::WorkspaceRunScript, json!({
        "threadId": thread, "name": "Prepare", "revision": 2,
    }));
    let result = run.data.unwrap();
    assert_eq!(result["exitCode"], 3);
    let output = result["output"].as_str().unwrap();
    assert!(output.contains("init marker"));
    assert!(output.contains(checkout.canonicalize().unwrap().to_str().unwrap()));
    let removed = harness.request("remove", Method::WorkspaceRemoveWorktree, json!({
        "threadId": thread, "workspace": repo, "path": checkout,
    }));
    assert!(removed.ok, "{removed:?}");
}

/// Creates a thread and gives it a managed worktree, returning both.
fn thread_with_worktree(harness: &mut Harness, tag: &str, repo: &Path) -> (String, String) {
    let created = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": format!("In a worktree {tag}") }),
    );
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    let answer = harness.request(
        "cmd-worktree",
        Method::WorkspaceCreateWorktree,
        json!({
            "threadId": thread_id,
            "workspace": repo,
            "branch": format!("feature/{tag}"),
            "baseRef": "main",
        }),
    );
    assert!(answer.ok, "{answer:?}");
    let worktree = answer.data.expect("data")["worktreePath"]
        .as_str()
        .expect("a path")
        .to_owned();
    (thread_id, worktree)
}

#[test]
fn a_worktree_is_prepared_recorded_and_only_then_sent_to() {
    let harness = Harness::new("worktree");
    let repo = git_repo(harness.scratch.path());

    let created = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": "In a worktree" }),
    );
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();

    let scripts = harness.request(
        "save-setup",
        Method::ProjectsSaveScripts,
        json!({
            "threadId": thread_id,
            "config": {
                "revision": 0,
                "scripts": [{ "name": "Init", "command": "test ! -e .requests.log && printf ready > initialized.txt" }],
                "setup": "Init"
            }
        }),
    );
    assert!(scripts.ok, "{scripts:?}");
    let answer = harness.request(
        "cmd-worktree",
        Method::WorkspaceCreateWorktree,
        json!({
            "threadId": thread_id,
            "workspace": repo,
            "branch": "feature/separate",
            "baseRef": "main",
            "prompt": "work somewhere else",
        }),
    );
    assert!(answer.ok, "{answer:?}");
    let worktree = answer.data.expect("data")["worktreePath"]
        .as_str()
        .expect("a path")
        .to_owned();
    assert!(Path::new(&worktree).is_dir(), "the checkout was not made");
    assert_eq!(std::fs::read_to_string(Path::new(&worktree).join("initialized.txt")).unwrap(), "ready");

    // The prompt ran in the new checkout, not the original one.
    let asked = asked_in(Path::new(&worktree));
    assert_eq!(asked, vec!["get_state".to_owned(), "prompt".to_owned()]);
    assert!(
        !repo.join(".requests.log").exists(),
        "the original checkout was asked anyway"
    );

    // And the thread row points at the new checkout.
    let shell = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    assert_eq!(shell.worktree_path.as_deref(), Some(worktree.as_str()));
    assert_eq!(shell.branch.as_deref(), Some("feature/separate"));
}

#[test]
fn a_worktree_can_start_from_the_local_branch_instead_of_the_remote_tip() {
    // Whether to fetch is the user's decision, not the daemon's guess: fetching is
    // what keeps a new checkout off stale code, and skipping it is what makes the
    // checkout work offline. Either way the setup's own stage list says which
    // happened, so a client never has to infer it — and the default is the one that
    // was already the product's.
    let harness = Harness::new("worktreeorigin");
    let repo = git_repo_with_origin(harness.scratch.path());

    for (tag, start_from_origin, expected) in [
        (
            "default",
            None,
            nexo_proto::entities::SetupStageStatus::Done,
        ),
        (
            "local",
            Some(false),
            nexo_proto::entities::SetupStageStatus::Skipped,
        ),
    ] {
        let created = harness.request(
            &format!("cmd-create-{tag}"),
            Method::ThreadsCreate,
            json!({ "title": format!("Worktree {tag}") }),
        );
        let thread_id = created.data.as_ref().expect("data")["threadId"]
            .as_str()
            .expect("a thread id")
            .to_owned();

        let mut payload = json!({
            "threadId": thread_id,
            "workspace": repo,
            "branch": format!("feature/{tag}"),
            "baseRef": "main",
        });
        if let Some(start_from_origin) = start_from_origin {
            payload["startFromOrigin"] = json!(start_from_origin);
        }

        let answer = harness.request(
            &format!("cmd-worktree-{tag}"),
            Method::WorkspaceCreateWorktree,
            payload,
        );
        assert!(answer.ok, "{answer:?}");

        let setup = harness
            .store
            .setup(&thread_id)
            .expect("store")
            .expect("a setup was recorded");
        let fetch = setup
            .stages
            .iter()
            .find(|stage| stage.id == "fetch")
            .expect("the fetch stage");
        assert_eq!(fetch.status, expected, "{tag} chose the wrong start point");
    }
}

/// A checkout with a real remote, so the fetch has something to fetch from and a
/// skipped fetch is distinguishable from one that failed.
fn git_repo_with_origin(scratch: &Path) -> PathBuf {
    let origin = scratch.join("origin.git");
    std::fs::create_dir_all(&origin).expect("origin directory");
    std::process::Command::new("git")
        .args(["init", "-q", "--bare", "-b", "main"])
        .current_dir(&origin)
        .output()
        .expect("bare repository");
    let repo = git_repo(scratch);
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .args(args)
            .current_dir(&repo)
            .output()
            .expect("git");
    };
    git(&["remote", "add", "origin", &origin.to_string_lossy()]);
    git(&["push", "-q", "origin", "main"]);
    repo
}

#[test]
fn removing_a_worktree_takes_the_thread_off_it() {
    // The row is part of the answer: a thread still pointing at a deleted checkout
    // would start Pi in a directory that is gone, and the sidebar would keep
    // offering a checkout the user already removed.
    let mut harness = Harness::new("worktree-remove");
    let repo = git_repo(harness.scratch.path());
    let (thread_id, worktree) = thread_with_worktree(&mut harness, "remove", &repo);
    assert!(Path::new(&worktree).is_dir());

    let answer = harness.request(
        "cmd-remove",
        Method::WorkspaceRemoveWorktree,
        json!({ "threadId": thread_id, "workspace": repo, "path": worktree }),
    );
    assert!(answer.ok, "{answer:?}");
    assert!(
        !Path::new(&worktree).exists(),
        "the checkout is still on disk"
    );

    let row = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    assert_eq!(row.worktree_path, None, "the row still names the checkout");
    assert_eq!(row.branch, None, "and still names its branch");

    // The clear is a committed event, so a subscriber sees it rather than having to
    // re-read the row.
    let events = harness
        .store
        .events_after(
            &nexo_proto::subscribe::Scope::Thread {
                thread_id: thread_id.clone(),
            },
            nexo_proto::seq::Seq::ZERO,
            50,
            nexo_proto::REPLAY_PAYLOAD_BUDGET,
        )
        .expect("events")
        .0;
    assert!(
        events.iter().any(|event| matches!(
            &event.body,
            nexo_proto::events::EventBody::ThreadUpsert { thread }
                if thread.worktree_path.is_none()
        )),
        "the cleared row was never published"
    );
}

#[test]
fn removing_a_worktree_another_thread_is_using_is_refused_and_deletes_nothing() {
    // The rule is the daemon's, because it is the one that has the rows: a client
    // that counted wrong would delete a checkout out from under a running thread.
    let mut harness = Harness::new("worktree-shared");
    let repo = git_repo(harness.scratch.path());
    let (first, worktree) = thread_with_worktree(&mut harness, "shared", &repo);

    // A second thread on the same checkout. The daemon records it the way a client
    // would after a probe: the row is what the rule reads.
    let second = harness.request(
        "cmd-create-2",
        Method::ThreadsCreate,
        json!({ "title": "Also here" }),
    );
    let second_id = second.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    harness
        .store
        .append(nexo_store::Append::new(
            second_id.clone(),
            1_700_000_000_900,
            vec![nexo_proto::events::EventBody::ThreadUpsert {
                thread: {
                    let mut row = harness
                        .store
                        .thread(&second_id)
                        .expect("store")
                        .expect("the second thread");
                    row.worktree_path = Some(worktree.clone());
                    Box::new(row)
                },
            }],
        ))
        .expect("record the shared checkout");

    let answer = harness.request(
        "cmd-remove",
        Method::WorkspaceRemoveWorktree,
        json!({ "threadId": first, "workspace": repo, "path": worktree }),
    );
    assert!(!answer.ok, "{answer:?}");
    let error = answer.error.expect("an error");
    assert_eq!(error.code, nexo_proto::error::ErrorCode::Conflict);
    assert_eq!(error.retry, Retry::NewCommand);
    assert_eq!(
        error.details.expect("who else is on it")["threadId"].as_str(),
        Some(second_id.as_str())
    );
    assert!(
        Path::new(&worktree).is_dir(),
        "a refused removal still deleted the checkout"
    );
}

#[test]
fn removing_a_worktree_the_thread_does_not_own_is_refused() {
    // Without this, a client could name any checkout in the repo and have the
    // daemon delete it while asking about an unrelated thread.
    let mut harness = Harness::new("worktree-notmine");
    let repo = git_repo(harness.scratch.path());
    let (thread_id, _) = thread_with_worktree(&mut harness, "mine", &repo);

    let answer = harness.request(
        "cmd-remove",
        Method::WorkspaceRemoveWorktree,
        json!({ "threadId": thread_id, "workspace": repo, "path": "/somewhere/else" }),
    );
    assert!(!answer.ok, "{answer:?}");
    assert_eq!(
        answer.error.expect("an error").code,
        nexo_proto::error::ErrorCode::BadRequest
    );
    let row = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    assert!(
        row.worktree_path.is_some(),
        "the thread lost its own checkout anyway"
    );
}

#[test]
fn a_thread_can_be_pointed_at_a_checkout_the_daemon_did_not_make() {
    // T3 Code's reuse choice — work in the checkout another thread already made —
    // and a checkout the user made by hand both need a way to say "use that one"
    // without creating a new one. The branch comes from Git's own row, so the
    // client cannot name a branch the checkout is not on.
    let mut harness = Harness::new("worktree-attach");
    let repo = git_repo(harness.scratch.path());
    let (first, worktree) = thread_with_worktree(&mut harness, "attach", &repo);

    let created = harness.request(
        "cmd-create-second",
        Method::ThreadsCreate,
        json!({ "title": "Reuse it" }),
    );
    let second = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    assert_eq!(
        harness
            .store
            .thread(&second)
            .expect("store")
            .expect("a thread")
            .worktree_path,
        None,
        "the second thread already had a checkout"
    );

    let answer = harness.request(
        "cmd-attach",
        Method::WorkspaceAttachWorktree,
        json!({ "threadId": second, "workspace": repo, "path": worktree }),
    );
    assert!(answer.ok, "{answer:?}");
    let data = answer.data.expect("data");
    assert_eq!(data["worktreePath"].as_str(), Some(worktree.as_str()));
    assert_eq!(data["branch"].as_str(), Some("feature/attach"));

    let row = harness
        .store
        .thread(&second)
        .expect("store")
        .expect("a thread");
    assert_eq!(row.worktree_path.as_deref(), Some(worktree.as_str()));
    assert_eq!(row.branch.as_deref(), Some("feature/attach"));

    // The row moves as a committed event, so every subscriber sees the thread
    // change checkout without re-reading it.
    let events = harness
        .store
        .events_after(
            &nexo_proto::subscribe::Scope::Thread {
                thread_id: second.clone(),
            },
            nexo_proto::seq::Seq::ZERO,
            50,
            nexo_proto::REPLAY_PAYLOAD_BUDGET,
        )
        .expect("events")
        .0;
    assert!(
        events.iter().any(|event| matches!(
            &event.body,
            nexo_proto::events::EventBody::ThreadUpsert { thread }
                if thread.worktree_path.as_deref() == Some(worktree.as_str())
        )),
        "the attached row was never published"
    );

    // And the process belongs to the checkout the row now names. The first thread
    // already started one there, so the second `get_state` is the attached thread's.
    assert_eq!(
        asked_in(Path::new(&worktree)),
        vec!["get_state".to_owned(); 2],
        "the attached thread has no process in the checkout"
    );
    let _ = first;
}

#[test]
fn attaching_to_the_main_checkout_is_the_same_call() {
    // "Work where I started" is the other half of the reuse choice. Git lists the
    // main checkout first, so there is no second rule for it and no second method.
    let mut harness = Harness::new("worktree-main");
    let repo = git_repo(harness.scratch.path());
    let (thread_id, worktree) = thread_with_worktree(&mut harness, "main", &repo);

    let answer = harness.request(
        "cmd-attach",
        Method::WorkspaceAttachWorktree,
        json!({ "threadId": thread_id, "workspace": repo, "path": repo }),
    );
    assert!(answer.ok, "{answer:?}");
    assert_eq!(
        answer.data.expect("data")["worktreePath"].as_str(),
        Some(repo.to_string_lossy().as_ref())
    );

    let row = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    assert_eq!(
        row.worktree_path.as_deref(),
        Some(repo.to_string_lossy().as_ref())
    );
    assert_eq!(row.branch.as_deref(), Some("main"));
    assert_eq!(
        asked_in(&repo),
        vec!["get_state".to_owned()],
        "the process did not move to the main checkout"
    );
    assert!(
        Path::new(&worktree).is_dir(),
        "switching away deleted the checkout it left"
    );
}

#[test]
fn attaching_to_a_path_that_is_not_a_checkout_of_the_repo_is_refused() {
    // The path decides where a process starts, so it is the daemon's question to
    // answer. Trusting the client would let any caller get Pi opened in a directory
    // the thread has no claim on.
    let mut harness = Harness::new("worktree-attach-bad");
    let repo = git_repo(harness.scratch.path());
    let (thread_id, _) = thread_with_worktree(&mut harness, "keep", &repo);
    let before = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread")
        .worktree_path
        .clone();

    let answer = harness.request(
        "cmd-attach",
        Method::WorkspaceAttachWorktree,
        json!({ "threadId": thread_id, "workspace": repo, "path": "/somewhere/else" }),
    );
    assert!(!answer.ok, "{answer:?}");
    assert_eq!(
        answer.error.expect("an error").code,
        nexo_proto::error::ErrorCode::BadRequest
    );
    let row = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    assert_eq!(
        row.worktree_path, before,
        "a refused attach still moved the thread's checkout"
    );
}

#[test]
fn archiving_a_thread_moves_it_and_unarchiving_puts_it_back() {
    let harness = Harness::new("archive");
    let thread_id = dormant_thread(&harness);

    let answer = harness.request(
        "cmd-archive",
        Method::ThreadsArchive,
        json!({ "threadId": thread_id }),
    );
    assert!(answer.ok, "{answer:?}");
    let shell = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("an archived thread is still a thread");
    assert!(
        shell.archived_at_ms.is_some(),
        "archiving stamped a time, which is what the sidebar shelves by"
    );

    // The row stays in the daemon's list on purpose. Leaving it out of the page
    // would make the archived shelf a second query with its own cursor, and a
    // client that pages one list cannot page two; the sidebar partitions the rows
    // it already has.
    assert!(
        harness
            .store
            .threads()
            .expect("store")
            .iter()
            .any(|thread| thread.id == thread_id),
        "archiving hid the row from the list rather than from the sidebar"
    );

    let answer = harness.request(
        "cmd-unarchive",
        Method::ThreadsUnarchive,
        json!({ "threadId": thread_id }),
    );
    assert!(answer.ok, "{answer:?}");
    assert_eq!(
        harness
            .store
            .thread(&thread_id)
            .expect("store")
            .expect("a thread")
            .archived_at_ms,
        None,
        "unarchiving cleared the stamp rather than adding a second one"
    );

    // Archiving is a decision about a row, not a prompt: Pi never hears about it.
    assert_eq!(harness.asked().len(), 0);
}

#[test]
fn deleting_a_thread_retires_the_row_and_keeps_the_log_that_names_it() {
    let harness = Harness::new("delete");
    let thread_id = dormant_thread(&harness);
    assert!(
        harness
            .request(
                "cmd-rename",
                Method::ThreadsRename,
                json!({ "threadId": &thread_id, "title": "Worth keeping" })
            )
            .ok
    );

    let answer = harness.request(
        "cmd-delete",
        Method::ThreadsDelete,
        json!({ "threadId": &thread_id }),
    );
    assert!(answer.ok, "{answer:?}");

    // Gone from every read that offers an action on it.
    assert!(
        harness.store.thread(&thread_id).expect("store").is_none(),
        "a deleted thread still answered the read behind every command"
    );
    assert!(
        !harness
            .store
            .threads()
            .expect("store")
            .iter()
            .any(|thread| thread.id == thread_id),
        "a deleted thread still reached a restarted daemon's projection"
    );
    let page = harness
        .store
        .thread_page(PageRequest {
            cursor: None,
            limit: None,
            max_bytes: None,
        })
        .expect("a page");
    assert!(
        page.items.iter().all(|thread| thread.id != thread_id),
        "a deleted thread still reached the sidebar's first page"
    );

    // Still answerable from the log, which is how a client behind on its cursor
    // learns the row is gone: the tombstone arrives in its replay, and the
    // transcript it wrote along the way is not thrown away to hide a row.
    let (events, _) = harness
        .store
        .events_after(
            &nexo_proto::subscribe::Scope::Thread {
                thread_id: thread_id.clone(),
            },
            nexo_proto::seq::Seq::ZERO,
            100,
            usize::MAX,
        )
        .expect("the log of a deleted thread");
    assert!(
        events.iter().any(|event| matches!(
            &event.body,
            nexo_proto::events::EventBody::ThreadUpsert { thread } if thread.deleted_at_ms.is_some()
        )),
        "nothing in the log says the thread was deleted"
    );

    // A second delete, and every other command, answers the way a thread the
    // daemon never had does. There is no undelete to reach for.
    for method in [
        Method::ThreadsDelete,
        Method::ThreadsSettle,
        Method::ThreadsPin,
        Method::ThreadsArchive,
        Method::PiSend,
    ] {
        let answer = harness.request(
            &format!("after-{}", method.as_str()),
            method,
            json!({ "threadId": &thread_id, "text": "still there?" }),
        );
        assert!(!answer.ok, "{method:?} still reached a deleted thread");
        assert_eq!(
            answer.error.expect("an error").code,
            nexo_proto::error::ErrorCode::NotFound,
            "{method:?} should answer that the thread is not there"
        );
    }
}

/* ---------------------------------------------------------------- dialogs ---- */

/// The question Pi is blocked on, as the store holds it — which is what a client
/// that reconnects mid-question reads.
fn dialog_of(store: &Store, thread_id: &str) -> Option<nexo_proto::entities::Dialog> {
    store
        .runtime(thread_id)
        .expect("store")
        .and_then(|runtime| runtime.dialog)
}

#[test]
fn answering_a_dialog_reaches_pi_and_releases_the_turn() {
    let mut harness = Harness::new("dialog-answer");
    harness.touch(".dialog");
    let thread_id = harness.open_thread("Run the dangerous command");

    let sent = harness.request(
        "cmd-send",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "rm -rf the cache" }),
    );
    assert!(sent.ok, "{sent:?}");

    // Pi asked, and the daemon holds the question with Pi's own words.
    let asked = harness.wait_for(|| dialog_of(&harness.store, &thread_id).is_some());
    assert!(asked, "the question never reached the store");
    let dialog = dialog_of(&harness.store, &thread_id).expect("a question");
    assert_eq!(dialog.id, "dlg-1");
    assert_eq!(dialog.kind, nexo_proto::entities::DialogKind::Select);
    assert_eq!(dialog.options, vec!["Allow".to_owned(), "Block".to_owned()]);
    let runtime = harness
        .store
        .runtime(&thread_id)
        .expect("store")
        .expect("a runtime");
    assert_eq!(runtime.state, nexo_proto::entities::RuntimeState::Waiting);
    assert_eq!(
        harness
            .store
            .thread(&thread_id)
            .expect("store")
            .expect("a thread")
            .status,
        nexo_proto::entities::ThreadStatus::Waiting,
        "the thread reads as waiting on a person, not as working"
    );

    let answered = harness.request(
        "cmd-answer",
        Method::PiAnswerDialog,
        json!({ "threadId": thread_id, "dialogId": "dlg-1", "value": "Allow" }),
    );
    assert!(answered.ok, "{answered:?}");

    // The answer reached the process that asked, in the shape that question wants.
    let written = harness.wait_for(|| !answers_in(&harness.workspace).is_empty());
    assert!(written, "Pi was never given the answer");
    let written = answers_in(&harness.workspace);
    assert_eq!(written.len(), 1);
    assert!(written[0].contains("\"id\":\"dlg-1\""), "{written:?}");
    assert!(written[0].contains("\"value\":\"Allow\""), "{written:?}");

    // And the thread moves on: the question is gone, the turn resumes.
    let resumed = harness.wait_for(|| dialog_of(&harness.store, &thread_id).is_none());
    assert!(resumed, "the question was still held after it was answered");
    let resumed = harness.wait_for(|| {
        harness.texts(&thread_id).len() >= 2
            && harness
                .store
                .thread(&thread_id)
                .unwrap()
                .is_some_and(|row| row.status == nexo_proto::entities::ThreadStatus::Completed)
    });
    assert!(resumed, "the turn Pi was holding never finished");
    assert_eq!(
        harness
            .store
            .thread(&thread_id)
            .expect("store")
            .expect("a thread")
            .status,
        nexo_proto::entities::ThreadStatus::Completed
    );
}

#[test]
fn an_answer_for_a_question_that_is_not_being_asked_writes_nothing() {
    let mut harness = Harness::new("dialog-stale");
    harness.touch(".dialog");
    let thread_id = harness.open_thread("Run the dangerous command");
    let sent = harness.request(
        "cmd-send",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "rm -rf the cache" }),
    );
    assert!(sent.ok, "{sent:?}");
    assert!(harness.wait_for(|| dialog_of(&harness.store, &thread_id).is_some()));

    // A stale id: the client is holding an older copy of the question. Pi matches
    // an answer by id, so forwarding this would be a write whose effect nobody can
    // name — and the daemon would then claim the question was answered.
    let stale = harness.request(
        "cmd-stale",
        Method::PiAnswerDialog,
        json!({ "threadId": thread_id, "dialogId": "dlg-old", "value": "Allow" }),
    );
    assert!(!stale.ok, "{stale:?}");
    assert_eq!(
        stale.error.expect("an error").code,
        nexo_proto::error::ErrorCode::Conflict
    );
    assert!(
        answers_in(&harness.workspace).is_empty(),
        "a stale answer was written"
    );
    assert!(
        dialog_of(&harness.store, &thread_id).is_some(),
        "the question was dropped"
    );
}

#[test]
fn a_thread_with_no_project_lands_in_the_one_the_protocol_names() {
    // The default is a protocol constant, not a local one: a GUI that creates a
    // thread without naming a project and a daemon that fills one in have to agree
    // which project the sidebar groups it under, or the same app ends up showing
    // two projects whose names differ only by which side wrote the row.
    let harness = Harness::new("defaultproject");
    let created = harness.request(
        "cmd-default",
        Method::ThreadsCreate,
        json!({ "title": "No project named" }),
    );
    assert!(created.ok, "{created:?}");
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();

    let shell = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    assert_eq!(shell.project_id, nexo_proto::DEFAULT_PROJECT_ID);

    // Naming one still wins, and blank is the same as not naming one.
    let named = harness.request(
        "cmd-named",
        Method::ThreadsCreate,
        json!({ "title": "Named", "projectId": "  " }),
    );
    let named_id = named.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    assert_eq!(
        harness
            .store
            .thread(&named_id)
            .expect("store")
            .expect("a thread")
            .project_id,
        nexo_proto::DEFAULT_PROJECT_ID
    );
}

/* --------------------------------------------------------------- projects ---- */

#[test]
fn registering_a_project_tells_the_daemon_where_its_threads_live() {
    // A thread row says which project it belongs to; only the project says where
    // the checkout is. Without this the daemon could not start a process for a
    // thread it did not create itself.
    let harness = Harness::new("projects");
    let answer = harness.request(
        "cmd-register",
        Method::ProjectsRegister,
        json!({ "path": harness.workspace, "projectId": "nexo", "label": "nexo-nsh" }),
    );
    assert!(answer.ok, "{answer:?}");
    assert_eq!(
        answer.data.as_ref().expect("data")["path"],
        harness
            .workspace
            .canonicalize()
            .unwrap()
            .to_str()
            .expect("a utf-8 path")
    );

    let listed = harness.request("cmd-list", Method::ProjectsList, json!({}));
    assert!(listed.ok, "{listed:?}");
    let projects = listed.data.as_ref().expect("data")["projects"]
        .as_array()
        .expect("a list")
        .clone();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0]["id"], json!("nexo"));
    assert_eq!(projects[0]["label"], json!("nexo-nsh"));
}

#[test]
fn repository_identity_belongs_to_the_registered_project() {
    let harness = Harness::new("project-repository");
    assert!(std::process::Command::new("git")
        .arg("-C")
        .arg(&harness.workspace)
        .args(["init", "-q"])
        .status()
        .unwrap()
        .success());
    assert!(std::process::Command::new("git")
        .arg("-C")
        .arg(&harness.workspace)
        .args([
            "remote",
            "add",
            "origin",
            "https://github.com/example/demo.git"
        ])
        .status()
        .unwrap()
        .success());
    let registered = harness.request(
        "register-repo",
        Method::ProjectsRegister,
        json!({ "path": harness.workspace, "projectId": "repo" }),
    );
    assert!(registered.ok, "{registered:?}");
    let result = harness.request(
        "read-repo",
        Method::ProjectsRepository,
        json!({ "projectId": "repo" }),
    );
    assert_eq!(
        result.data.unwrap()["repositoryKey"],
        "github.com/example/demo"
    );
    let missing = harness.request(
        "missing-repo",
        Method::ProjectsRepository,
        json!({ "projectId": "missing" }),
    );
    assert!(!missing.ok);
}

#[test]
fn registering_a_project_labels_it_from_the_folder_when_nothing_is_given() {
    let harness = Harness::new("projectlabel");
    let answer = harness.request(
        "cmd-register",
        Method::ProjectsRegister,
        json!({ "path": harness.workspace }),
    );
    assert!(answer.ok, "{answer:?}");
    let data = answer.data.as_ref().expect("data");
    let expected = harness
        .workspace
        .file_name()
        .expect("a folder name")
        .to_string_lossy()
        .into_owned();
    assert_eq!(data["label"], expected.as_str());
    assert!(data["id"].as_str().unwrap().starts_with('p'));
    let again = harness.request(
        "cmd-register-again",
        Method::ProjectsRegister,
        json!({ "path": harness.workspace.join(".") }),
    );
    assert_eq!(again.data.as_ref().unwrap()["id"], data["id"]);
}

#[test]
fn same_named_folders_have_distinct_projects_and_symlinks_keep_identity() {
    let harness = Harness::new("project-identity");
    let first = harness.scratch.path().join("one/repo");
    let second = harness.scratch.path().join("two/repo");
    std::fs::create_dir_all(&first).unwrap();
    std::fs::create_dir_all(&second).unwrap();
    let alias = harness.scratch.path().join("alias");
    std::os::unix::fs::symlink(&first, &alias).unwrap();
    let register =
        |command, path| harness.request(command, Method::ProjectsRegister, json!({ "path": path }));
    let a = register("one", &first);
    let b = register("two", &second);
    let c = register("alias", &alias);
    assert!(a.ok && b.ok && c.ok);
    assert_ne!(
        a.data.as_ref().unwrap()["id"],
        b.data.as_ref().unwrap()["id"]
    );
    assert_eq!(
        a.data.as_ref().unwrap()["id"],
        c.data.as_ref().unwrap()["id"]
    );
    assert_eq!(
        a.data.as_ref().unwrap()["label"],
        b.data.as_ref().unwrap()["label"]
    );
}

#[test]
fn a_project_delete_takes_the_threads_that_run_in_it_with_it() {
    // The checkout is the user's, not the daemon's: deleting a project must not
    // touch it. Threads in another project are none of this command's business.
    let harness = Harness::new("project-delete");
    let workspace = harness.workspace.canonicalize().unwrap();
    let registered = harness.request(
        "cmd-register",
        Method::ProjectsRegister,
        json!({ "path": workspace, "projectId": "nexo", "label": "nexo-nsh" }),
    );
    assert!(registered.ok, "{registered:?}");
    // Another project, whose thread the delete of `nexo` must not touch.
    let other = harness.workspace.join("other");
    std::fs::create_dir_all(&other).unwrap();
    let registered_other = harness.request(
        "cmd-register-other",
        Method::ProjectsRegister,
        json!({ "path": other, "projectId": "other" }),
    );
    assert!(registered_other.ok, "{registered_other:?}");

    let create = |command_id, project_id: &str| {
        let response = harness.request(
            command_id,
            Method::ThreadsCreate,
            json!({ "title": command_id, "projectId": project_id }),
        );
        assert!(response.ok, "{response:?}");
        response.data.unwrap()["threadId"].clone()
    };
    let inside = create("cmd-inside", "nexo");
    let outside = create("cmd-outside", "other");

    let saved = harness.request(
        "cmd-save-scripts",
        Method::ProjectsSaveScripts,
        json!({
            "threadId": inside,
            "config": {
                "revision": 0,
                "scripts": [{ "name": "test", "command": "cargo test" }],
                "setup": null
            }
        }),
    );
    assert!(saved.ok, "{saved:?}");

    let answer = harness.request(
        "cmd-delete",
        Method::ProjectsDelete,
        json!({ "projectId": "nexo" }),
    );
    assert!(answer.ok, "{answer:?}");
    let data = answer.data.as_ref().expect("data");
    assert_eq!(data["projectId"], json!("nexo"));

    // The project is gone from the list, the thread that ran in it is gone with
    // it, and the one that did not is untouched.
    let listed = harness.request("cmd-list", Method::ProjectsList, json!({}));
    let projects = listed.data.as_ref().expect("data")["projects"].as_array().unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0]["id"], json!("other"));
    assert!(harness.store.project("nexo").unwrap().is_none());
    assert!(harness.store.thread(inside.as_str().unwrap()).unwrap().is_none());
    assert!(harness.store.thread(outside.as_str().unwrap()).unwrap().is_some());

    // The scripts a project kept belong to it; they do not outlive it.
    let scripts = harness.store.project_scripts("nexo").unwrap();
    assert!(scripts.scripts.is_empty());

    // The checkout itself is the user's and is not this command's to touch.
    assert!(workspace.is_dir());

    // Deleting a project the daemon never had says so, and a deleted project
    // does not answer a second delete with a success.
    let missing = harness.request(
        "cmd-delete-missing",
        Method::ProjectsDelete,
        json!({ "projectId": "never-existed" }),
    );
    assert!(!missing.ok);
    let again = harness.request(
        "cmd-delete-again",
        Method::ProjectsDelete,
        json!({ "projectId": "nexo" }),
    );
    assert!(!again.ok);
}

#[test]
fn a_gui_created_thread_restores_its_workspace_after_runtime_retirement() {
    let mut harness = Harness::new("gui-runtime-reopen");
    let id = harness.open_thread("Restore me");
    let project = harness.store.thread(&id).unwrap().unwrap().project_id;
    assert_ne!(project, nexo_proto::DEFAULT_PROJECT_ID);
    harness.service.close_runtime(&id);
    if let Some(folder) = harness.folder.take() {
        folder.join().unwrap();
    }
    let answer = harness.request(
        "after-retirement",
        Method::PiSend,
        json!({ "threadId": id, "text": "after retirement" }),
    );
    assert!(answer.ok, "{answer:?}");
    harness.start_folder(&id);
    assert!(harness.workspace.join(".requests.log").exists());
}

#[test]
fn a_completed_command_replays_its_receipt_under_the_new_request_id() {
    let harness = Harness::new("request-attempt");
    let mut request = Request {
        request_id: "attempt-one".into(),
        command_id: "create-once".into(),
        method: Method::ThreadsCreate,
        payload: json!({ "title": "Once" }),
    };
    let first = harness.service.execute(&request);
    request.request_id = "attempt-two".into();
    let second = harness.service.execute(&request);
    assert!(first.ok && second.ok);
    assert_eq!(first.data, second.data);
    assert_eq!(second.request_id, "attempt-two");
    assert_eq!(harness.store.threads().unwrap().len(), 1);
}

#[test]
fn registering_a_project_that_is_not_a_folder_is_refused() {
    // Saying "ok" here would let a thread be created that can never start, and
    // the failure would surface later as a Pi error with no connection to what
    // the user typed.
    let harness = Harness::new("projectmissing");
    let missing = harness.scratch.path().join("nowhere");
    let answer = harness.request(
        "cmd-register",
        Method::ProjectsRegister,
        json!({ "path": missing }),
    );
    assert!(!answer.ok, "{answer:?}");
    assert_eq!(
        answer.error.expect("an error").code,
        nexo_proto::error::ErrorCode::NotFound
    );
    let listed = harness.request("cmd-list", Method::ProjectsList, json!({}));
    assert_eq!(
        listed.data.as_ref().expect("data")["projects"]
            .as_array()
            .expect("a list")
            .len(),
        0
    );
}

#[test]
fn a_thread_starts_its_process_in_the_project_it_belongs_to() {
    // The point of `projects.register`: a client no longer points a process at a
    // directory. A thread made without one still gets a process, in the checkout
    // its project names, and the session it had is resumed.
    let mut harness = Harness::new("lazystart");
    harness.request(
        "cmd-register",
        Method::ProjectsRegister,
        json!({ "path": harness.workspace, "projectId": "nexo" }),
    );
    let created = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": "No workspace named" }),
    );
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    assert!(!harness.asked().contains(&"get_state".to_owned()));

    let answer = harness.request(
        "cmd-send",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "what is in here?" }),
    );
    assert!(answer.ok, "{answer:?}");
    assert!(harness.asked().contains(&"get_state".to_owned()));
    harness.start_folder(&thread_id);
    harness.thread_id = Some(thread_id.clone());
    assert!(
        harness.wait_for(|| harness.texts(&thread_id).len() >= 2),
        "the process started on demand never reached the transcript"
    );
}

#[test]
fn a_query_about_an_idle_thread_does_not_start_a_process() {
    // A sidebar of idle threads is read constantly. Answering "what is in that
    // thread's queue?" or "stop what it is doing" by forking a Pi process each
    // time would be a process per thread — and the answer would be a lie either
    // way, because an idle thread has no queue to clear and nothing to abort.
    let harness = Harness::new("idlequery");
    harness.request(
        "cmd-register",
        Method::ProjectsRegister,
        json!({ "path": harness.workspace, "projectId": "nexo" }),
    );
    let created = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": "Idle" }),
    );
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();

    for (command_id, method) in [
        ("cmd-abort", Method::PiAbort),
        ("cmd-clear", Method::PiClearQueue),
        ("cmd-refresh", Method::PiRefreshState),
    ] {
        let answer = harness.request(command_id, method, json!({ "threadId": thread_id }));
        assert!(!answer.ok, "{answer:?}");
        assert_eq!(
            answer.error.expect("an error").code,
            nexo_proto::error::ErrorCode::RuntimeGone
        );
    }
    assert!(harness.asked().is_empty(), "{:?}", harness.asked());
}

#[test]
fn the_model_catalog_answers_without_starting_an_idle_threads_runtime() {
    // The two catalog questions are the exception to the rule above, and the
    // reason is that they have no other source: Pi's configured models live in Pi,
    // and the thinking levels belong to the model *this* session runs with, so a
    // row the daemon keeps — or another thread's process — cannot answer them.
    // They are asked when the user opens the picker for the thread on screen, the
    // same explicit action that already brings a session up to change its model.
    let harness = Harness::new("idlecatalog");
    harness.request(
        "cmd-register",
        Method::ProjectsRegister,
        json!({ "path": harness.workspace, "projectId": "nexo" }),
    );
    let created = harness.request(
        "cmd-create",
        Method::ThreadsCreate,
        json!({ "title": "Idle" }),
    );
    let thread_id = created.data.as_ref().expect("data")["threadId"]
        .as_str()
        .expect("a thread id")
        .to_owned();
    assert!(harness.asked().is_empty(), "{:?}", harness.asked());

    let models = harness.request(
        "cmd-models",
        Method::PiAvailableModels,
        json!({ "threadId": thread_id }),
    );
    assert!(models.ok, "{models:?}");
    assert_eq!(
        models.data.as_ref().expect("data")["data"]["models"]
            .as_array()
            .expect("a list")
            .len(),
        1,
        "Pi's own catalog did not arrive"
    );

    let levels = harness.request(
        "cmd-levels",
        Method::PiAvailableThinkingLevels,
        json!({ "threadId": thread_id }),
    );
    assert!(levels.ok, "{levels:?}");
    assert!(
        levels.data.as_ref().expect("data")["data"]
            .get("levels")
            .is_some(),
        "the answer was reshaped on the way through"
    );

    // The independent probe reads metadata. A thread with no selected model has
    // no route whose thinking levels could be inferred from that probe's default.
    assert_eq!(harness.asked(), vec!["get_available_models".to_owned()]);
    assert!(harness.service.take_records(&thread_id).is_none());
    assert_eq!(levels.data.unwrap()["data"]["levels"], json!([]));
}

/// A cache-only catalog starts nothing.
///
/// A picker opens with what the daemon kept from the last live read, so a machine
/// whose agent is slow to come up still lists routes at once. The flag is the whole
/// contract: no process, no session, and an empty list when nothing was kept — which
/// a picker reads as "still loading" rather than as "this agent has no models".
#[test]
fn a_cache_only_catalog_starts_nothing() {
    let harness = Harness::new("cacheonlycatalog");
    let answer = harness.request(
        "cmd-cache",
        Method::PiAvailableModels,
        json!({ "agent": "pi", "cacheOnly": true }),
    );
    assert!(answer.ok, "{answer:?}");
    let data = answer.data.as_ref().expect("data")["data"].clone();
    assert_eq!(data["models"], json!([]), "{data}");
    assert!(
        data.get("problem").is_none(),
        "an empty cache is not a failed read: {data}"
    );
    assert!(
        harness.asked().is_empty(),
        "a cache-only read started the agent: {:?}",
        harness.asked()
    );
}

/// What one agent answered is what its next picker opens with.
///
/// Every agent's catalog costs a process — a Pi takes half a second to open — so the
/// daemon keeps the live answer and serves it without asking again. The cache is not a
/// fallback for a failed read: it is what a draft shows until the live answer lands.
#[test]
fn a_live_catalog_is_what_the_next_picker_opens_with() {
    let harness = Harness::new("keptcatalog");
    let live = harness.request(
        "cmd-live",
        Method::PiAvailableModels,
        json!({ "agent": "pi", "workspace": harness.workspace }),
    );
    assert!(live.ok, "{live:?}");
    let rows = live.data.as_ref().expect("data")["data"]["models"].clone();
    assert_eq!(rows.as_array().map(Vec::len), Some(1), "{rows}");
    let asked = harness.asked();
    assert_eq!(asked, vec!["get_available_models".to_owned()], "{asked:?}");

    let kept = harness.request(
        "cmd-kept",
        Method::PiAvailableModels,
        json!({ "agent": "pi", "cacheOnly": true }),
    );
    assert!(kept.ok, "{kept:?}");
    assert_eq!(
        kept.data.as_ref().expect("data")["data"]["models"],
        rows,
        "the kept rows are not the ones the agent answered"
    );
    assert_eq!(
        harness.asked(),
        asked,
        "a cache-only read asked the agent again"
    );
}

#[test]
fn an_idle_thread_gives_its_process_to_a_thread_that_needs_one() {
    // The ceiling is about processes, not about which thread the user happened to
    // open first. Retiring an idle one is the difference between "this thread
    // cannot start" and "that thread is doing nothing".
    let mut harness = Harness::with_limit("capacity", 1);
    let first = harness.open_thread("First");
    let sent = harness.request(
        "cmd-send-1",
        Method::PiSend,
        json!({ "threadId": first, "text": "what is in here?" }),
    );
    assert!(sent.ok, "{sent:?}");
    assert!(
        harness.wait_for(|| harness
            .store
            .runtime(&first)
            .expect("store")
            .is_some_and(|runtime| runtime.state == nexo_proto::entities::RuntimeState::Running)),
        "the first thread never reported a running process"
    );

    let second = harness.request(
        "cmd-create-2",
        Method::ThreadsCreate,
        json!({ "title": "Second", "workspace": harness.workspace }),
    );
    assert!(second.ok, "{second:?}");

    // The retired thread says so through its own record stream: absent, not gone,
    // and with no error, because nothing failed.
    let retired = harness.wait_for(|| {
        harness
            .store
            .runtime(&first)
            .expect("store")
            .is_some_and(|runtime| runtime.state == nexo_proto::entities::RuntimeState::Absent)
    });
    assert!(retired, "the retired runtime was never reported absent");
    let runtime = harness
        .store
        .runtime(&first)
        .expect("store")
        .expect("a runtime");
    assert_eq!(runtime.last_error, None);
    let shell = harness
        .store
        .thread(&first)
        .expect("store")
        .expect("a thread");
    assert_ne!(
        shell.status,
        nexo_proto::entities::ThreadStatus::Interrupted
    );
    // The session survives, which is what lets the next prompt resume it.
    assert!(shell.session_file.is_some(), "{shell:?}");
}

#[test]
fn a_thread_with_work_queued_is_not_reclaimed() {
    // Taking a process from a thread that has a prompt waiting would interrupt work
    // the user can see. With nothing to give up, the honest answer is a refusal.
    let mut harness = Harness::with_limit("capacity2", 1);
    let first = harness.open_thread("First");
    let queued = harness.request(
        "cmd-queue",
        Method::PiFollowUp,
        json!({ "threadId": first, "text": "and then do this" }),
    );
    assert!(queued.ok, "{queued:?}");
    // Pi owns the queue, so the daemon learns of it from Pi's own record. Wait for
    // that rather than assume the projection already mirrors it.
    assert!(
        harness.wait_for(|| harness
            .store
            .queue(&first)
            .expect("store")
            .is_some_and(|queue| !queue.follow_up.is_empty())),
        "the queued prompt never reached the projection"
    );

    let second = harness.request(
        "cmd-create-2",
        Method::ThreadsCreate,
        json!({ "title": "Second", "workspace": harness.workspace }),
    );
    assert!(!second.ok, "{second:?}");
    assert_eq!(
        second.error.expect("an error").code,
        nexo_proto::error::ErrorCode::Capacity
    );

    // The first thread is untouched: its process is still there to take the next
    // prompt.
    let again = harness.request(
        "cmd-send-again",
        Method::PiSend,
        json!({ "threadId": first, "text": "still here?" }),
    );
    assert!(again.ok, "{again:?}");
}

#[test]
fn an_idle_runtime_is_retired_after_its_grace_period() {
    let mut harness = Harness::new("idle-retire");
    let thread_id = harness.open_thread("Idle");
    let sent = harness.request(
        "cmd-send-1",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "hello" }),
    );
    assert!(sent.ok, "{sent:?}");
    assert!(
        harness.wait_for(|| harness
            .store
            .thread(&thread_id)
            .expect("store")
            .is_some_and(|shell| shell
                .run
                .as_ref()
                .is_some_and(|run| !run.is_open()))),
        "the turn never settled"
    );

    let grace = 60_000;
    assert_eq!(
        harness.service.retire_idle_runtimes(grace),
        0,
        "a fresh process was retired before its grace period"
    );

    harness.advance(grace + 1_000);
    assert_eq!(harness.service.retire_idle_runtimes(grace), 1);
    assert!(
        harness.wait_for(|| harness
            .store
            .runtime(&thread_id)
            .expect("store")
            .is_some_and(|runtime| runtime.state == nexo_proto::entities::RuntimeState::Absent)),
        "the retired runtime was never reported absent"
    );
    // The session stays on the row for the next prompt to resume, and a second
    // sweep has nothing left to retire.
    let shell = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("a thread");
    assert!(shell.session_file.is_some(), "{shell:?}");
    assert_eq!(harness.service.retire_idle_runtimes(grace), 0);
}

#[test]
fn a_runtime_with_work_queued_is_not_retired_for_idleness() {
    let mut harness = Harness::new("idle-keep");
    let thread_id = harness.open_thread("Queued");
    let sent = harness.request(
        "cmd-send-1",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "hello" }),
    );
    assert!(sent.ok, "{sent:?}");
    assert!(
        harness.wait_for(|| harness
            .store
            .runtime(&thread_id)
            .expect("store")
            .is_some_and(|runtime| runtime.state == nexo_proto::entities::RuntimeState::Running)),
        "the thread never reported a running process"
    );
    let queued = harness.request(
        "cmd-queue",
        Method::PiFollowUp,
        json!({ "threadId": thread_id, "text": "and then this" }),
    );
    assert!(queued.ok, "{queued:?}");
    assert!(
        harness.wait_for(|| harness
            .store
            .queue(&thread_id)
            .expect("store")
            .is_some_and(|queue| !queue.follow_up.is_empty())),
        "the queued prompt never reached the projection"
    );

    harness.advance(86_400_000);
    assert_eq!(
        harness.service.retire_idle_runtimes(60_000),
        0,
        "a runtime with a prompt queued was retired"
    );
    assert!(
        harness
            .store
            .runtime(&thread_id)
            .expect("store")
            .is_some_and(|runtime| runtime.state == nexo_proto::entities::RuntimeState::Running),
        "the runtime with work queued was retired"
    );
}

#[test]
fn clearing_a_queue_hands_back_the_prompts_it_removed() {
    // Esc means "put those words back where I was typing", and only Pi was holding
    // them. An answer of "cleared" with no text loses them.
    let mut harness = Harness::new("clearqueue");
    let thread_id = harness.open_thread("Queued");
    for (command_id, text) in [("cmd-q1", "first queued"), ("cmd-q2", "second queued")] {
        let queued = harness.request(
            command_id,
            Method::PiFollowUp,
            json!({ "threadId": thread_id, "text": text }),
        );
        assert!(queued.ok, "{queued:?}");
    }
    assert!(
        harness.wait_for(|| harness
            .store
            .queue(&thread_id)
            .expect("store")
            .is_some_and(|queue| queue.follow_up.len() == 2)),
        "the queue never reached the projection"
    );

    let cleared = harness.request(
        "cmd-clear",
        Method::PiClearQueue,
        json!({ "threadId": thread_id }),
    );
    assert!(cleared.ok, "{cleared:?}");
    assert_eq!(
        cleared.data.as_ref().expect("data")["cleared"],
        json!(["first queued", "second queued"])
    );

    // And Pi really has nothing left, so the answer is not a guess.
    assert!(
        harness.wait_for(|| harness
            .store
            .queue(&thread_id)
            .expect("store")
            .is_some_and(|queue| queue.steering.is_empty() && queue.follow_up.is_empty())),
        "the queue was never emptied"
    );
}

/* ------------------------------------------------------------ auto-settle ---- */

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

#[test]
fn settling_idle_threads_writes_the_row_and_says_so() {
    // The rule itself is the projection's; what this checks is that running it
    // commits like any other change: the row in the store carries the timestamp,
    // and the log carries the event a subscriber needs.
    let mut harness = Harness::new("autosettle");
    let thread_id = harness.open_thread("Idle");
    harness.advance((nexo_proto::AUTO_SETTLE_AFTER_DAYS + 1) * DAY_MS);

    let settled = harness.service.auto_settle().expect("sweep");
    assert_eq!(settled, 1);
    let row = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("the thread");
    assert!(row.settled_at_ms.is_some(), "the row says it is settled");

    // A second sweep has nothing to do, and says nothing: re-publishing rows would
    // make every client redraw a sidebar that had not changed.
    assert_eq!(harness.service.auto_settle().expect("second sweep"), 0);
}

#[test]
fn a_thread_touched_recently_is_not_settled() {
    let mut harness = Harness::new("autosettle2");
    let thread_id = harness.open_thread("Busy");
    harness.request(
        "cmd-prompt",
        Method::PiSend,
        json!({ "threadId": thread_id, "text": "still mine", "intent": "turnStart" }),
    );
    harness.advance(nexo_proto::AUTO_SETTLE_AFTER_DAYS * DAY_MS);

    assert_eq!(harness.service.auto_settle().expect("sweep"), 0);
    let row = harness
        .store
        .thread(&thread_id)
        .expect("store")
        .expect("the thread");
    assert_eq!(row.settled_at_ms, None);
}

/* --------------------------------------------------------- replace queue ---- */

#[test]
fn replacing_a_queue_sends_the_whole_list_in_order() {
    let mut harness = Harness::new("replacequeue");
    let thread_id = harness.open_thread("Rewritten");

    let answer = harness.request(
        "cmd-replace",
        Method::ThreadsReplaceQueue,
        json!({
            "threadId": thread_id,
            "steering": ["steer me"],
            "followUp": ["then this", "then that"],
            "expectedQueueRevision": 0,
        }),
    );
    assert!(answer.ok, "{answer:?}");
    assert_eq!(answer.data.as_ref().expect("data")["resent"], json!(3));

    let asked = harness.asked();
    let clear = asked
        .iter()
        .position(|type_name| type_name == "clear_queue")
        .expect("a clear");
    let steered = asked
        .iter()
        .position(|type_name| type_name == "steer")
        .expect("a steer");
    assert!(
        clear < steered,
        "the clear must precede the re-sends: {asked:?}"
    );
    assert_eq!(
        asked
            .iter()
            .filter(|type_name| **type_name == "follow_up")
            .count(),
        2
    );

    assert!(
        harness.wait_for(|| harness
            .store
            .queue(&thread_id)
            .expect("store")
            .is_some_and(|queue| queue.steering.len() == 1 && queue.follow_up.len() == 2)),
        "the replaced queue never reached the projection"
    );
}

#[test]
fn replacing_a_queue_built_on_a_stale_revision_is_refused_with_the_real_queue() {
    // Two windows, one queue. The second one's edit is based on a queue that no
    // longer exists; applying it would silently drop what the first one queued.
    let mut harness = Harness::new("replacequeue2");
    let thread_id = harness.open_thread("Two windows");
    let first = harness.request(
        "cmd-replace-1",
        Method::ThreadsReplaceQueue,
        json!({ "threadId": thread_id, "steering": [], "followUp": ["queued by window one"] }),
    );
    assert!(first.ok, "{first:?}");
    assert!(
        harness.wait_for(|| harness
            .store
            .queue(&thread_id)
            .expect("store")
            .is_some_and(|queue| !queue.follow_up.is_empty())),
        "the first rewrite never landed"
    );

    let second = harness.request(
        "cmd-replace-2",
        Method::ThreadsReplaceQueue,
        json!({
            "threadId": thread_id,
            "steering": [],
            "followUp": ["queued by window two"],
            "expectedQueueRevision": 0,
        }),
    );
    assert!(!second.ok, "{second:?}");
    let error = second.error.expect("an error");
    assert_eq!(error.code, nexo_proto::error::ErrorCode::Conflict);
    assert_eq!(error.retry, Retry::NewCommand);
    let details = error.details.expect("the real queue");
    assert_eq!(
        details["queue"]["followUp"].as_array().expect("rows").len(),
        1
    );

    // The refused request sent nothing of its own: the only clear is the one the
    // accepted rewrite did.
    assert_eq!(
        harness
            .asked()
            .iter()
            .filter(|type_name| **type_name == "clear_queue")
            .count(),
        1,
        "{:?}",
        harness.asked()
    );
}

#[test]
fn replacing_a_queue_with_nothing_leaves_pi_holding_nothing() {
    let mut harness = Harness::new("replacequeue3");
    let thread_id = harness.open_thread("Emptied");
    harness.request(
        "cmd-replace",
        Method::ThreadsReplaceQueue,
        json!({ "threadId": thread_id, "steering": ["a"], "followUp": ["b"] }),
    );
    let answer = harness.request(
        "cmd-empty",
        Method::ThreadsReplaceQueue,
        json!({ "threadId": thread_id, "steering": [], "followUp": [] }),
    );
    assert!(answer.ok, "{answer:?}");
    assert_eq!(answer.data.as_ref().expect("data")["resent"], json!(0));
    assert!(
        harness.wait_for(|| harness
            .store
            .queue(&thread_id)
            .expect("store")
            .is_some_and(|queue| queue.steering.is_empty() && queue.follow_up.is_empty())),
        "the emptied queue never reached the projection"
    );
}

/* ------------------------------------------------------- the Pi program ---- */

#[test]
fn the_pi_program_setting_names_the_program_the_daemon_will_start() {
    // The settings panel has to answer one question with one answer: "which Pi runs
    // here?" A read before anything is set reports what the PATH search found and
    // no setting; naming a path makes that path both the setting and the answer.
    let harness = Harness::new("piprogram");
    let fake = fake_pi(&harness.scratch).to_string_lossy().into_owned();

    let before = harness.request("cmd-read-1", Method::EnvironmentPiProgram, json!({}));
    assert!(before.ok, "{before:?}");
    assert_eq!(
        before.data.as_ref().expect("data")["configured"],
        json!(null)
    );

    let set = harness.request(
        "cmd-set",
        Method::EnvironmentSetPiProgram,
        json!({ "program": fake }),
    );
    assert!(set.ok, "{set:?}");
    let answer = set.data.as_ref().expect("data");
    assert_eq!(answer["configured"], json!(fake));
    assert_eq!(answer["resolved"], json!(fake));
    assert_eq!(answer["problem"], json!(null));

    // And the read agrees, which is what a second window sees.
    let after = harness.request("cmd-read-2", Method::EnvironmentPiProgram, json!({}));
    assert_eq!(
        after.data.as_ref().expect("data"),
        answer,
        "the write and the read answer the same question"
    );
}

#[test]
fn a_pi_program_that_is_not_an_executable_file_is_refused_and_changes_nothing() {
    // A setting that cannot work only shows up later, as a Pi that will not start,
    // far from the field that caused it. So the daemon checks the file it was given
    // and refuses, leaving the working setting in place.
    let harness = Harness::new("piprogrambad");
    let fake = fake_pi(&harness.scratch).to_string_lossy().into_owned();
    harness.request(
        "cmd-set",
        Method::EnvironmentSetPiProgram,
        json!({ "program": fake }),
    );

    let missing = harness.scratch.path().join("not-here");
    // A file that exists but nobody could exec: `Scratch::write` chmods 755, so this
    // one is made by hand.
    let not_executable = harness.scratch.path().join("notes.txt");
    std::fs::write(&not_executable, "a plain file").expect("a plain file");
    std::fs::set_permissions(
        &not_executable,
        std::os::unix::fs::PermissionsExt::from_mode(0o644),
    )
    .expect("not executable");
    for program in [
        missing.to_string_lossy().into_owned(),
        not_executable.to_string_lossy().into_owned(),
        "pi-nightly".to_owned(),
    ] {
        let answer = harness.request(
            &format!("cmd-bad-{program}"),
            Method::EnvironmentSetPiProgram,
            json!({ "program": program }),
        );
        assert!(!answer.ok, "{answer:?}");
        assert_eq!(
            answer.error.expect("an error").code,
            nexo_proto::error::ErrorCode::BadRequest,
            "{program} was accepted"
        );
    }

    let read = harness.request("cmd-read", Method::EnvironmentPiProgram, json!({}));
    assert_eq!(
        read.data.as_ref().expect("data")["configured"],
        json!(fake),
        "a refused write left the setting alone"
    );
}

#[test]
fn clearing_the_pi_program_setting_stops_naming_a_program() {
    // Clearing means "find `pi` on the PATH", the same as never having set it, so
    // the row has to go rather than hold an empty string — and the runtime manager
    // has to stop using the path it was handed.
    let harness = Harness::new("piprogramclear");
    let fake = fake_pi(&harness.scratch).to_string_lossy().into_owned();
    harness.request(
        "cmd-set",
        Method::EnvironmentSetPiProgram,
        json!({ "program": fake }),
    );

    let cleared = harness.request(
        "cmd-clear",
        Method::EnvironmentSetPiProgram,
        json!({ "program": null }),
    );
    assert!(cleared.ok, "{cleared:?}");
    assert_eq!(
        cleared.data.as_ref().expect("data")["configured"],
        json!(null)
    );
    assert_eq!(harness.store.pi_program().expect("store"), None);
    assert_eq!(harness.service.environment().configured_pi(), None);

    // A blank string reads as the same thing as null, because a text field that is
    // emptied arrives as spaces.
    harness.request(
        "cmd-set-again",
        Method::EnvironmentSetPiProgram,
        json!({ "program": fake }),
    );
    let blank = harness.request(
        "cmd-blank",
        Method::EnvironmentSetPiProgram,
        json!({ "program": "   " }),
    );
    assert!(blank.ok, "{blank:?}");
    assert_eq!(harness.store.pi_program().expect("store"), None);

    // And the answer no longer names the program that had been set.
    let read = harness.request("cmd-read", Method::EnvironmentPiProgram, json!({}));
    let answer = read.data.as_ref().expect("data");
    assert_eq!(answer["configured"], json!(null));
    assert_ne!(
        answer["resolved"],
        json!(fake),
        "a cleared setting still decides what runs"
    );
}

#[test]
fn agent_settings_manage_enable_disable_and_binary_path_for_all_agents() {
    let harness = Harness::new("agent-settings");
    let before = harness.request("cmd-agents-1", Method::EnvironmentAgents, json!({}));
    assert!(before.ok, "{before:?}");
    let agents = before.data.as_ref().expect("data")["agents"]
        .as_array()
        .expect("agents array");
    assert_eq!(agents.len(), nexo_proto::entities::AgentKind::ALL.len());
    assert!(agents.iter().all(|entry| entry["enabled"] == json!(true)));

    // Set a custom executable binary for codex and disable claude.
    let custom_codex = harness.scratch.path().join("custom-codex");
    std::fs::write(&custom_codex, "#!/bin/sh\nexit 0\n").expect("write");
    nexo_core::platform::make_executable(&custom_codex).expect("chmod");
    let codex_path = custom_codex.to_string_lossy().into_owned();

    let set_codex = harness.request(
        "cmd-set-codex",
        Method::EnvironmentSetAgent,
        json!({ "agent": "codex", "binaryPath": codex_path }),
    );
    assert!(set_codex.ok, "{set_codex:?}");
    let codex_entry = set_codex.data.as_ref().expect("data")["agents"]
        .as_array()
        .expect("agents")
        .iter()
        .find(|entry| entry["agent"] == json!("codex"))
        .expect("codex entry");
    assert_eq!(codex_entry["binaryPath"], json!(codex_path));
    assert_eq!(codex_entry["resolved"], json!(codex_path));
    assert_eq!(codex_entry["enabled"], json!(true));

    // A non-executable path is refused and leaves existing state untouched.
    let bad = harness.request(
        "cmd-set-codex-bad",
        Method::EnvironmentSetAgent,
        json!({ "agent": "codex", "enabled": false, "binaryPath": "/no/such/codex" }),
    );
    assert!(!bad.ok);
    assert_eq!(bad.error.as_ref().expect("err").code, nexo_proto::error::ErrorCode::BadRequest);
    assert!(harness.store.agent_enabled(nexo_proto::entities::AgentKind::Codex).expect("store"));
    assert_eq!(
        harness.store.agent_binary(nexo_proto::entities::AgentKind::Codex).expect("store").as_deref(),
        Some(codex_path.as_str())
    );

    // Disable claude: creating a new thread and querying draft catalog must reflect it.
    let disable_claude = harness.request(
        "cmd-disable-claude",
        Method::EnvironmentSetAgent,
        json!({ "agent": "claude", "enabled": false }),
    );
    assert!(disable_claude.ok, "{disable_claude:?}");
    assert!(!harness.store.agent_enabled(nexo_proto::entities::AgentKind::Claude).expect("store"));

    let create_disabled = harness.request(
        "cmd-create-disabled",
        Method::ThreadsCreate,
        json!({ "title": "Should fail", "agent": "claude" }),
    );
    assert!(!create_disabled.ok);
    assert_eq!(
        create_disabled.error.as_ref().expect("err").code,
        nexo_proto::error::ErrorCode::BadRequest
    );

    let catalog = harness.request(
        "cmd-catalog-disabled",
        Method::PiAvailableModels,
        json!({ "agent": "claude" }),
    );
    assert!(catalog.ok, "{catalog:?}");
    assert_eq!(catalog.data.as_ref().expect("data")["data"]["models"], json!([]));
    assert!(
        catalog.data.as_ref().expect("data")["data"]["problem"]
            .as_str()
            .unwrap_or_default()
            .contains("disabled")
    );

    // Clear codex binaryPath and re-enable claude.
    let clear_codex = harness.request(
        "cmd-clear-codex",
        Method::EnvironmentSetAgent,
        json!({ "agent": "codex", "binaryPath": null }),
    );
    assert!(clear_codex.ok, "{clear_codex:?}");
    assert_eq!(
        harness.store.agent_binary(nexo_proto::entities::AgentKind::Codex).expect("store"),
        None
    );

    let reenable_claude = harness.request(
        "cmd-enable-claude",
        Method::EnvironmentSetAgent,
        json!({ "agent": "claude", "enabled": true }),
    );
    assert!(reenable_claude.ok, "{reenable_claude:?}");
    assert!(harness.store.agent_enabled(nexo_proto::entities::AgentKind::Claude).expect("store"));
}
