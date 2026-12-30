//! The store's behaviour, against real files in temporary directories.
//!
//! These are the acceptance tests for T3b: a source record seen twice is not
//! counted twice; an append that fails leaves nothing behind; nothing a subscriber
//! could read appears before the commit that made it; a reopened store continues
//! the sequence it had and still recognises itself; a failed migration does not
//! reset the file; and paging walks the indexes rather than sorting the table.

use nexo_proto::entities::{
    AgentKind, Call, CallState, Dialog, DialogKind, IdCounters, LatestMessage, Message,
    MessageContent, MessageRole, Model, PI_FULL_ACCESS, PromptIntent, Queue, QueuedPrompt, Run,
    RunStatus, Runtime, RuntimeState, SetupPhase, SetupStage, SetupStageStatus, ThreadShell,
    ThreadStatus, TodoItem, TodoList, TodoStatus, WorktreeSetup,
};
use nexo_proto::events::EventBody;
use nexo_proto::pages::PageRequest;
use nexo_proto::receipt::{ReceiptState, Replay};
use nexo_proto::seq::Seq;
use nexo_proto::subscribe::{Scope, Subscribe};
use base64::Engine;
use nexo_store::{Append, Claim, InitialView, Store, StoreOptions};
use serde_json::json;
use std::path::{Path, PathBuf};

const THREAD: &str = "t-1";
const PROJECT: &str = "nexo-nsh";
const START: i64 = 1_700_000_000_000;

/// A state directory of its own, so no test can reach a real `~/.nexo`.
struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let name = format!(
            "nexo-store-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        );
        let path = std::env::temp_dir().join(name);
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("temporary directory");
        TempDir(path)
    }

    fn open(&self) -> Store {
        Store::open(&StoreOptions {
            state_dir: &self.0,
            daemon_version: "test",
        })
        .expect("open the store")
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/* ---------------------------------------------------------------- builders ---- */

fn shell(at_ms: i64) -> ThreadShell {
    ThreadShell {
        id: THREAD.to_owned(),
        project_id: PROJECT.to_owned(),
        agent: AgentKind::Pi,
        work_mode: PI_FULL_ACCESS.to_owned(),
        title: "List the files".to_owned(),
        branch: None,
        worktree_path: None,
        session_file: None,
        session_id: None,
        model: None,
        thinking_level: None,
        status: ThreadStatus::Idle,
        run: None,
        latest_message: None,
        message_count: 0,
        created_at_ms: at_ms,
        updated_at_ms: at_ms,
        settled_at_ms: None,
        unsettled_at_ms: None,
        pinned_at_ms: None,
        archived_at_ms: None,
        deleted_at_ms: None,
        through_seq: Seq::ZERO,
    }
}

fn open_thread(store: &Store, at_ms: i64) {
    let appended = store
        .append(Append::new(
            THREAD,
            at_ms,
            vec![EventBody::ThreadUpsert {
                thread: Box::new(shell(at_ms)),
            }],
        ))
        .expect("open the thread");
    assert_eq!(appended.events.len(), 1);
}

fn message(id: &str, text: &str, at_ms: i64) -> Message {
    Message {
        id: id.to_owned(),
        thread_id: THREAD.to_owned(),
        run_id: None,
        role: MessageRole::Assistant,
        content: MessageContent::Text(text.to_owned()),
        thinking: Vec::new(),
        at_ms: Some(at_ms),
        intent: None,
        stop_reason: None,
        output_tokens: None,
        duration_ms: None,
        streaming: false,
        through_seq: Seq::ZERO,
    }
}

#[test]
fn message_search_indexes_settled_text_and_removes_stale_messages() {
    let directory = TempDir::new("message-search");
    let store = directory.open();
    open_thread(&store, START);
    let mut row = message("old-search-message", "构建失败：missing \"runtime\" dependency for smoke test", START);
    row.streaming = true;
    let write = |store: &Store, message| {
        store.append(Append::new(THREAD, START, vec![EventBody::MessageUpsert {
            message,
        }])).unwrap();
    };
    write(&store, row.clone());
    assert!(store.search_messages("构建失败").unwrap().is_empty());
    row.streaming = false;
    write(&store, row.clone());

    for query in ["构建失败", "issing \"runtime\"", "SMOKE TEST"] {
        let hits = store.search_messages(query).unwrap();
        assert_eq!(hits.len(), 1, "{query}");
        assert_eq!(hits[0].message_id, row.id);
        assert_eq!(hits[0].thread_id, THREAD);
        assert!(hits[0].snippet.contains("runtime"));
    }
    let opened = store.search_message(THREAD, &row.id).unwrap().unwrap();
    assert!(opened.body.contains("dependency"));
    assert!(store.search_message("different-thread", &row.id).unwrap().is_none());

    row.content = MessageContent::Text("resolved all dependencies".into());
    write(&store, row.clone());
    assert!(store.search_messages("runtime").unwrap().is_empty());
    assert_eq!(store.search_messages("resolved dependencies").unwrap().len(), 0);
    assert_eq!(store.search_messages("resolved all").unwrap().len(), 1);
    store.append(Append::new(THREAD, START, vec![EventBody::MessageRemove { message_id: row.id }])).unwrap();
    assert!(store.search_messages("resolved all").unwrap().is_empty());
    let long = format!("{} needle near the end", "Repeated log context. ".repeat(200));
    store.append(Append::new(THREAD, START, (0..40).map(|index| EventBody::MessageUpsert {
        message: message(&format!("long-search-{index}"), &long, START + index),
    }).collect())).unwrap();
    let hits = store.search_messages("needle near the end").unwrap();
    assert_eq!(hits.len(), 32);
    assert!(hits.iter().all(|hit| hit.snippet.contains("needle near the end")));
    assert_eq!(hits[0].message_id, "long-search-39");

    // Deleting the project row must not hide its thread from message search.
    store.delete_project(PROJECT).unwrap();
    let orphan_hits = store.search_messages("needle near the end").unwrap();
    assert_eq!(orphan_hits.len(), 32);
    assert!(orphan_hits.iter().all(|hit| hit.project == PROJECT));
}

fn call(id: &str, message_id: &str) -> Call {
    Call {
        id: id.to_owned(),
        thread_id: THREAD.to_owned(),
        message_id: message_id.to_owned(),
        name: "bash".to_owned(),
        arguments: Some(json!({"command": "ls"})),
        state: CallState::Running,
        output: None,
        details: None,
        started_at_ms: Some(START),
        ended_at_ms: None,
        through_seq: Seq::ZERO,
    }
}

fn page(limit: u32) -> PageRequest {
    PageRequest {
        cursor: None,
        limit: Some(limit),
        max_bytes: None,
    }
}

/// A PNG header carrying nothing but the size a client draws a placeholder from.
fn png_bytes(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    bytes.extend_from_slice(&13u32.to_be_bytes());
    bytes.extend_from_slice(b"IHDR");
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes
}

#[test]
fn an_invisible_source_record_is_still_consumed_exactly_once() {
    let dir = TempDir::new("invisible-source");
    let store = dir.open();
    open_thread(&store, START);
    let first = store
        .append(Append::new(THREAD, START, vec![]).from_pi("epoch", 1))
        .unwrap();
    assert!(!first.duplicate);
    assert_eq!(store.newest_seq().unwrap().get(), 1);
    let duplicate = store
        .append(
            Append::new(
                THREAD,
                START,
                vec![EventBody::MessageUpsert {
                    message: message("wrong", "must not appear", START),
                }],
            )
            .from_pi("epoch", 1),
        )
        .unwrap();
    assert!(duplicate.duplicate);
    assert_eq!(
        store
            .transcript_page(THREAD, page(10))
            .unwrap()
            .total_messages,
        0
    );
}

#[test]
fn pruning_all_events_preserves_positions_transcript_and_source_claims() {
    let dir = TempDir::new("pruned-replay");
    let store = dir.open();
    open_thread(&store, START);
    store.append(Append::new(THREAD, START, vec![EventBody::MessageUpsert {
        message: message("saved", "saved transcript", START),
    }]).from_stream("epoch".into(), vec![1, 2, 4])).unwrap();
    let newest = store.newest_seq().unwrap();
    assert!(store.prune_replay_page(START + 86_400_000).unwrap());
    assert!(!store.prune_replay_page(START + 86_400_000).unwrap());
    assert_eq!(store.oldest_seq(None).unwrap(), Seq::ZERO);
    assert_eq!(store.newest_seq().unwrap(), newest);
    let subscribe = |cursor| Subscribe {
        subscription_id: "sub".into(),
        scope: Scope::Thread { thread_id: THREAD.into() },
        cursor: Some(cursor),
        store_id: Some(store.store_id()),
    };
    let InitialView::Snapshot(snapshot) = store.initialize(subscribe(Seq::ZERO)).unwrap() else {
        panic!("a stale cursor must take a snapshot");
    };
    assert_eq!(snapshot.through_seq, newest);
    assert_eq!(snapshot.transcript.unwrap().messages[0].id, "saved");
    let InitialView::Replay(replay) = store.initialize(subscribe(newest)).unwrap() else {
        panic!("a cursor at the prune position needs no snapshot");
    };
    assert!(replay.events.is_empty());
    for sequence in [1, 2, 4] {
        assert!(store.append(Append::new(THREAD, START, vec![]).from_pi("epoch", sequence)).unwrap().duplicate);
    }
    let later = store.append(Append::new(THREAD, START, vec![EventBody::MessageUpsert {
        message: message("gap", "previously unseen", START),
    }]).from_pi("epoch", 3)).unwrap();
    assert_eq!(later.events[0].seq, newest.next().unwrap());
}

#[test]
fn compaction_keeps_active_drafts_and_searchable_final_rows() {
    let dir = TempDir::new("draft-compaction");
    let store = dir.open();
    open_thread(&store, START);
    let mut abandoned = message("deleted-draft", "removed draft", START);
    abandoned.streaming = true;
    let mut old_draft = message("finished", "partial answer", START);
    old_draft.streaming = true;
    let mut active = message("active", "current draft", START);
    active.streaming = true;
    for body in [
        EventBody::MessageUpsert { message: abandoned },
        EventBody::MessageRemove { message_id: "deleted-draft".into() },
        EventBody::MessageUpsert { message: old_draft },
        EventBody::MessageUpsert { message: message("finished", "searchable compacted answer", START) },
        EventBody::MessageUpsert { message: active },
    ] {
        store.append(Append::new(THREAD, START, vec![body])).unwrap();
    }
    let before = store.transcript_page(THREAD, page(10)).unwrap();
    assert_eq!(store.compact_replay().unwrap(), 1);
    let after = store.transcript_page(THREAD, page(10)).unwrap();
    assert_eq!(before.messages, after.messages);
    assert_eq!(before.through_seq, after.through_seq);
    assert_eq!(store.oldest_seq(None).unwrap().get(), 1);
    let before_compacted_draft = Seq::new(3).unwrap();
    assert!(matches!(
        store.initialize(Subscribe {
            subscription_id: "resume".into(),
            scope: Scope::Thread { thread_id: THREAD.into() },
            cursor: Some(before_compacted_draft),
            store_id: Some(store.store_id()),
        }).unwrap(),
        InitialView::Snapshot(_)
    ));
    let hits = store.search_messages("searchable compacted").unwrap();
    assert_eq!(hits[0].message_id, "finished");
    assert_eq!(store.compact_replay().unwrap(), 0);
}

#[test]
fn equal_timestamp_pages_visit_every_thread_and_targeted_snapshot_ignores_the_first_page() {
    let dir = TempDir::new("equal-time-pages");
    let store = dir.open();
    for index in 0..205 {
        let mut row = shell(START);
        row.id = format!("t-{index:03}");
        store
            .append(Append::new(
                row.id.clone(),
                START,
                vec![EventBody::ThreadUpsert {
                    thread: Box::new(row),
                }],
            ))
            .unwrap();
    }
    let first = store.thread_page(page(200)).unwrap();
    let second = store
        .thread_page(PageRequest {
            cursor: first.next_cursor,
            ..page(200)
        })
        .unwrap();
    let mut ids: Vec<_> = first
        .items
        .iter()
        .chain(second.items.iter())
        .map(|row| &row.id)
        .collect();
    assert_eq!(ids.len(), 205);
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 205);
    let view = store
        .initialize(nexo_proto::subscribe::Subscribe {
            subscription_id: "target".into(),
            store_id: None,
            cursor: None,
            scope: Scope::Thread {
                thread_id: "t-000".into(),
            },
        })
        .unwrap();
    let nexo_store::InitialView::Snapshot(snapshot) = view else {
        panic!("first subscription needs a snapshot")
    };
    assert_eq!(snapshot.threads.items.len(), 1);
    assert_eq!(snapshot.threads.items[0].id, "t-000");
}

#[test]
fn resume_returns_final_deletion_and_ignores_other_threads_sequence_gaps() {
    let dir = TempDir::new("scoped-resume");
    let store = dir.open();
    open_thread(&store, START);
    let cursor = store.newest_seq().unwrap();
    let mut other = shell(START);
    other.id = "other".into();
    let mut bodies = Vec::new();
    for _ in 0..1_010 {
        bodies.push(EventBody::ThreadUpsert {
            thread: Box::new(other.clone()),
        });
    }
    store.append(Append::new("other", START, bodies)).unwrap();
    store
        .append(Append::new(
            THREAD,
            START,
            vec![
                EventBody::MessageUpsert {
                    message: message("removed", "draft", START),
                },
                EventBody::MessageRemove {
                    message_id: "removed".into(),
                },
            ],
        ))
        .unwrap();
    let subscription = nexo_proto::subscribe::Subscribe {
        subscription_id: "generation-1".into(),
        store_id: Some(store.store_id()),
        cursor: Some(cursor),
        scope: Scope::Thread {
            thread_id: THREAD.into(),
        },
    };
    let nexo_store::InitialView::Replay(replay) = store.initialize(subscription.clone()).unwrap()
    else {
        panic!("unrelated traffic must not exhaust this subscription's budget")
    };
    assert_eq!(replay.events.len(), 1);
    assert!(matches!(
        replay.events[0].body,
        EventBody::MessageRemove { .. }
    ));
    assert_eq!(replay.from_seq, cursor);
    assert_eq!(replay.through_seq, store.newest_seq().unwrap());
    let nexo_store::InitialView::Replay(empty) = store
        .initialize(nexo_proto::subscribe::Subscribe {
            cursor: Some(replay.through_seq),
            ..subscription
        })
        .unwrap()
    else {
        panic!("an unchanged baseline needs an empty replay")
    };
    assert!(empty.events.is_empty());
}

/* ------------------------------------------------------------ the log and the
projections move together ---- */

#[test]
fn an_append_writes_the_log_and_the_projection_in_one_step() {
    let dir = TempDir::new("append");
    let store = dir.open();
    open_thread(&store, START);

    let appended = store
        .append(Append::new(
            THREAD,
            START + 10,
            vec![
                EventBody::MessageUpsert {
                    message: message("m-1", "Listing them now.", START + 10),
                },
                EventBody::ThreadUpsert {
                    thread: Box::new(ThreadShell {
                        latest_message: Some(LatestMessage {
                            id: "m-1".to_owned(),
                            role: MessageRole::Assistant,
                            text: "Listing them now.".to_owned(),
                            at_ms: Some(START + 10),
                        }),
                        message_count: 1,
                        ..shell(START)
                    }),
                },
            ],
        ))
        .expect("append");

    assert_eq!(
        appended
            .events
            .iter()
            .map(|event| event.seq.get())
            .collect::<Vec<u64>>(),
        vec![2, 3],
        "the log numbers what it wrote"
    );
    assert_eq!(store.newest_seq().expect("newest").get(), 4 - 1);

    let rows = store.thread_page(page(10)).expect("thread page");
    assert_eq!(rows.items.len(), 1);
    let row = &rows.items[0];
    assert_eq!(row.latest_message.as_ref().expect("preview").id, "m-1");
    assert_eq!(row.message_count, 1);
    assert_eq!(
        row.through_seq.get(),
        3,
        "the row names the position it was written at"
    );

    let transcript = store.transcript_page(THREAD, page(10)).expect("transcript");
    assert_eq!(transcript.messages.len(), 1);
    assert_eq!(transcript.messages[0].through_seq.get(), 2);
    assert_eq!(transcript.total_messages, 1);
}

#[test]
fn a_deleted_thread_leaves_every_listing_and_keeps_its_own_log() {
    let dir = TempDir::new("tombstone");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START + 10,
            vec![EventBody::MessageUpsert {
                message: message("m-1", "keep me", START + 10),
            }],
        ))
        .expect("a transcript row");

    // Retiring a thread is an update to its row, not a removal of it. The log
    // names the row — `events.thread_id` is a foreign key to `threads` — so the
    // row has to stay for the log to mean anything at all.
    let retired = ThreadShell {
        deleted_at_ms: Some(START + 20),
        ..shell(START)
    };
    store
        .append(Append::new(
            THREAD,
            START + 20,
            vec![EventBody::ThreadUpsert {
                thread: Box::new(retired),
            }],
        ))
        .expect("retire the thread");

    // Gone from every read that offers an action on it.
    assert!(
        store.thread(THREAD).expect("store").is_none(),
        "a deleted thread still answered the read behind every command"
    );
    assert!(
        store.threads().expect("store").is_empty(),
        "a deleted thread still reached a restarted daemon's projection"
    );
    let listed = store.thread_page(page(5)).expect("a page");
    assert!(
        listed.items.is_empty() && listed.total == 0,
        "a deleted thread still reached the sidebar's first page"
    );

    // Still readable from the log, which is how a client behind on its cursor
    // learns the row is gone: it replays an update that says so, instead of
    // finding a hole where its transcript used to be.
    let (events, _) = store
        .events_after(
            &Scope::Thread {
                thread_id: THREAD.to_owned(),
            },
            Seq::ZERO,
            100,
            usize::MAX,
        )
        .expect("the log of a deleted thread");
    assert_eq!(
        events.len(),
        3,
        "the log was cut short along with the thread: {events:?}"
    );
    assert!(
        events.iter().any(|event| matches!(
            &event.body,
            EventBody::ThreadUpsert { thread } if thread.deleted_at_ms.is_some()
        )),
        "nothing in the log says the thread was deleted"
    );
    assert_eq!(
        store
            .transcript_page(THREAD, page(5))
            .expect("a transcript")
            .messages
            .len(),
        1,
        "the transcript went away with the row that named it"
    );

    // A window that was behind catches up by replay rather than by snapshot, and
    // the tombstone is in that replay. Reads leave a deleted thread out; the log
    // does not, or the catching-up window would keep showing a row that every
    // command against it now answers "not found" for.
    let nexo_store::InitialView::Replay(replay) = store
        .initialize(nexo_proto::subscribe::Subscribe {
            subscription_id: "behind".into(),
            store_id: Some(store.store_id()),
            cursor: Some(Seq::ZERO),
            scope: Scope::Shell {
                project_id: Some(PROJECT.to_owned()),
            },
        })
        .expect("a project subscriber catching up")
    else {
        panic!("a gap this small replays")
    };
    assert!(
        replay.events.iter().any(|event| matches!(
            &event.body,
            EventBody::ThreadUpsert { thread } if thread.deleted_at_ms.is_some()
        )),
        "a window catching up was never told the row is gone: {:?}",
        replay.events.iter().map(|event| &event.body).collect::<Vec<_>>()
    );
}

#[test]
fn a_thread_remembers_which_agent_it_runs() {
    // The agent decides which program a restart starts and which session it
    // resumes, so it has to survive the store rather than a process.
    let dir = TempDir::new("agent-kind");
    let store = dir.open();
    open_thread(&store, START);

    let mut dsh = shell(START);
    dsh.agent = AgentKind::Dsh;
    dsh.work_mode = nexo_proto::entities::DSH_WORKSPACE_WRITE.to_owned();
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::ThreadUpsert {
                thread: Box::new(dsh),
            }],
        ))
        .expect("append");
    assert_eq!(
        store.thread(THREAD).expect("read").expect("a thread").agent,
        AgentKind::Dsh
    );
}

#[test]
fn a_threads_spend_survives_a_reopen() {
    let dir = TempDir::new("usage");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::UsageReplace {
                usage: nexo_proto::entities::Usage {
                    thread_id: THREAD.to_owned(),
                    context_used: Some(12_400),
                    context_size: Some(200_000),
                    input_tokens: Some(9_100),
                    output_tokens: Some(1_250),
                    cache_read_tokens: Some(31_000),
                    cache_write_tokens: Some(0),
                    through_seq: Seq::ZERO,
                },
            }],
        ))
        .expect("append");
    let usage = store.usage(THREAD).expect("read").expect("a row");
    assert_eq!(usage.context_used, Some(12_400));
    assert_eq!(usage.output_tokens, Some(1_250));

    // The snapshot a client resyncs with carries it.
    let snapshot = store
        .snapshot("s-1", &Scope::Thread { thread_id: THREAD.to_owned() })
        .expect("snapshot");
    assert_eq!(snapshot.usage.expect("usage in the snapshot").context_size, Some(200_000));
}

fn usage_event(input: u64, output: u64, cache_read: u64, cache_write: u64) -> EventBody {
    EventBody::UsageReplace {
        usage: nexo_proto::entities::Usage {
            thread_id: THREAD.to_owned(),
            context_used: Some(1_000),
            context_size: Some(200_000),
            input_tokens: Some(input),
            output_tokens: Some(output),
            cache_read_tokens: Some(cache_read),
            cache_write_tokens: Some(cache_write),
            through_seq: Seq::ZERO,
        },
    }
}

#[test]
fn usage_history_records_each_positive_delta_once_with_its_model() {
    let dir = TempDir::new("usage-history");
    let store = dir.open();
    open_thread(&store, START);
    let mut with_model = shell(START);
    with_model.model = Some(Model {
        provider: "anthropic".to_owned(),
        id: "claude-test".to_owned(),
        name: "Claude Test".to_owned(),
    });
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::ThreadUpsert {
                thread: Box::new(with_model),
            }],
        ))
        .expect("set the model");

    store
        .append(Append::new(THREAD, START + 10, vec![usage_event(100, 40, 10, 0)]))
        .expect("first report");
    // A repeated snapshot and a context-only change are not new spend.
    store
        .append(Append::new(THREAD, START + 20, vec![usage_event(100, 40, 10, 0)]))
        .expect("repeat report");
    store
        .append(Append::new(THREAD, START + 25, vec![usage_event(100, 40, 10, 0)]))
        .expect("context-only report");
    // Each channel contributes its own increase.
    store
        .append(Append::new(THREAD, START + 30, vec![usage_event(150, 55, 25, 5)]))
        .expect("grown report");
    // A host that leaves a bucket out of one snapshot did not un-spend it: the
    // next report counts only what grew past the bucket's own baseline.
    store
        .append(Append::new(
            THREAD,
            START + 35,
            vec![EventBody::UsageReplace {
                usage: nexo_proto::entities::Usage {
                    thread_id: THREAD.to_owned(),
                    context_used: Some(1_000),
                    context_size: Some(200_000),
                    input_tokens: Some(150),
                    output_tokens: Some(55),
                    cache_read_tokens: None,
                    cache_write_tokens: Some(5),
                    through_seq: Seq::ZERO,
                },
            }],
        ))
        .expect("intermittent bucket");
    store
        .append(Append::new(THREAD, START + 36, vec![usage_event(150, 55, 35, 5)]))
        .expect("cache read returns");
    // A session reset is lower, not negative spend; the next report counts from it.
    store
        .append(Append::new(THREAD, START + 40, vec![usage_event(20, 10, 0, 0)]))
        .expect("reset report");
    store
        .append(Append::new(THREAD, START + 50, vec![usage_event(30, 12, 3, 4)]))
        .expect("grown report after reset");

    let records = store.usage_records(None, None).expect("history");
    assert_eq!(records.len(), 4, "{records:?}");
    let first = &records[0];
    assert_eq!(first.at_ms, START + 10);
    assert_eq!(first.thread_id, THREAD);
    assert_eq!(first.project_id, PROJECT);
    assert_eq!(first.project_label, PROJECT);
    assert_eq!(first.agent, AgentKind::Pi);
    assert_eq!(first.model_provider.as_deref(), Some("anthropic"));
    assert_eq!(first.model_id.as_deref(), Some("claude-test"));
    assert_eq!(
        (first.input_tokens, first.output_tokens, first.cache_read_tokens, first.cache_write_tokens),
        (100, 40, 10, 0)
    );
    let second = &records[1];
    assert_eq!(second.at_ms, START + 30);
    assert_eq!(
        (second.input_tokens, second.output_tokens, second.cache_read_tokens, second.cache_write_tokens),
        (50, 15, 15, 5)
    );
    let third = &records[2];
    assert_eq!(third.at_ms, START + 36);
    assert_eq!(
        (third.input_tokens, third.output_tokens, third.cache_read_tokens, third.cache_write_tokens),
        (0, 0, 10, 0)
    );
    let fourth = &records[3];
    assert_eq!(fourth.at_ms, START + 50);
    assert_eq!(
        (fourth.input_tokens, fourth.output_tokens, fourth.cache_read_tokens, fourth.cache_write_tokens),
        (10, 2, 3, 4)
    );

    let late = store.usage_records(Some(START + 25), None).expect("from bound");
    assert_eq!(late.len(), 3);
    let bounded = store
        .usage_records(Some(START + 25), Some(START + 30))
        .expect("bounded");
    assert_eq!(bounded.len(), 1);
    assert_eq!(bounded[0].at_ms, START + 30);
    assert!(store.usage_records(Some(START + 51), None).expect("empty").is_empty());
}

#[test]
fn a_threads_todo_list_replaces_whole_and_survives_a_reopen() {
    let dir = TempDir::new("todos");
    let store = dir.open();
    open_thread(&store, START);
    let first = TodoList {
        thread_id: THREAD.to_owned(),
        items: vec![
            TodoItem {
                content: "Read the parser".to_owned(),
                status: TodoStatus::Completed,
            },
            TodoItem {
                content: "Patch the fold".to_owned(),
                status: TodoStatus::InProgress,
            },
        ],
        through_seq: Seq::ZERO,
    };
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::TodoReplace { todos: first }],
        ))
        .expect("append");
    let snapshot = store
        .snapshot("s-1", &Scope::Thread { thread_id: THREAD.to_owned() })
        .expect("snapshot");
    let saved = snapshot.todos.expect("todos in the snapshot");
    assert_eq!(saved.items.len(), 2);
    assert_eq!(saved.items[1].content, "Patch the fold");
    assert_eq!(saved.items[1].status, TodoStatus::InProgress);
    assert!(saved.through_seq.get() > 0);

    drop(store);
    let reopened = dir.open();
    let second = TodoList {
        thread_id: THREAD.to_owned(),
        items: vec![TodoItem {
            content: "Run the tests".to_owned(),
            status: TodoStatus::Pending,
        }],
        through_seq: Seq::ZERO,
    };
    reopened
        .append(Append::new(
            THREAD,
            START + 2,
            vec![EventBody::TodoReplace { todos: second }],
        ))
        .expect("append");
    let snapshot = reopened
        .snapshot("s-2", &Scope::Thread { thread_id: THREAD.to_owned() })
        .expect("snapshot");
    let saved = snapshot.todos.expect("todos after reopen");
    assert_eq!(saved.items.len(), 1);
    assert_eq!(saved.items[0].content, "Run the tests");
    assert_eq!(saved.items[0].status, TodoStatus::Pending);

    reopened
        .append(Append::new(
            THREAD,
            START + 3,
            vec![EventBody::TodoReplace {
                todos: TodoList {
                    thread_id: THREAD.to_owned(),
                    items: Vec::new(),
                    through_seq: Seq::ZERO,
                },
            }],
        ))
        .expect("append");
    let snapshot = reopened
        .snapshot("s-3", &Scope::Thread { thread_id: THREAD.to_owned() })
        .expect("snapshot");
    assert!(snapshot.todos.expect("empty todos").items.is_empty());
}

#[test]
fn a_background_job_is_stored_until_the_host_forgets_it() {
    let dir = TempDir::new("jobs");
    let store = dir.open();
    open_thread(&store, START);
    let job = nexo_proto::entities::Job {
        id: "bash-1".to_owned(),
        thread_id: THREAD.to_owned(),
        label: "npm run dev".to_owned(),
        kind: "bash".to_owned(),
        status: nexo_proto::entities::JobStatus::Running,
        detail: Some("compiling".to_owned()),
        output: Some("vite ready in 412 ms\n".to_owned()),
        started_at_ms: START + 1,
        completed_at_ms: None,
        through_seq: Seq::ZERO,
    };
    store
        .append(Append::new(
            THREAD,
            START + 2,
            vec![EventBody::JobUpsert { job }],
        ))
        .expect("append");
    let snapshot = store
        .snapshot("s-1", &Scope::Thread { thread_id: THREAD.to_owned() })
        .expect("snapshot");
    assert_eq!(snapshot.jobs.len(), 1);
    assert_eq!(snapshot.jobs[0].id, "bash-1");
    assert_eq!(snapshot.jobs[0].status, nexo_proto::entities::JobStatus::Running);
    assert_eq!(
        snapshot.jobs[0].output.as_deref(),
        Some("vite ready in 412 ms\n")
    );

    store
        .append(Append::new(
            THREAD,
            START + 3,
            vec![EventBody::JobRemove {
                job_id: "bash-1".to_owned(),
            }],
        ))
        .expect("append");
    let snapshot = store
        .snapshot("s-1", &Scope::Thread { thread_id: THREAD.to_owned() })
        .expect("snapshot");
    assert!(snapshot.jobs.is_empty());
}

#[test]
fn the_same_pi_record_seen_twice_is_not_counted_twice() {
    let dir = TempDir::new("dedupe");
    let store = dir.open();
    open_thread(&store, START);

    let bodies = vec![EventBody::MessageUpsert {
        message: message("m-1", "Listing them now.", START),
    }];
    let first = store
        .append(Append::new(THREAD, START, bodies.clone()).from_pi("epoch-1", 7))
        .expect("first read");
    let second = store
        .append(Append::new(THREAD, START, bodies).from_pi("epoch-1", 7))
        .expect("second read");

    assert_eq!(first.events.len(), 1);
    assert!(second.duplicate, "the same record, seen again");
    assert!(second.events.is_empty());
    assert_eq!(store.newest_seq().expect("newest").get(), 2);
    assert_eq!(
        store
            .transcript_page(THREAD, page(10))
            .expect("transcript")
            .total_messages,
        1,
        "the transcript did not grow"
    );
}

#[test]
fn a_new_process_generation_restarts_pi_counter_without_colliding() {
    // The deduplication key is the process generation plus Pi's counter inside it.
    // Keying on the runtime alone would be wrong: a thread's next Pi process
    // starts its counter at one again, and its first record would be thrown away.
    let dir = TempDir::new("epoch");
    let store = dir.open();
    open_thread(&store, START);

    for epoch in ["epoch-1", "epoch-2"] {
        let appended = store
            .append(
                Append::new(
                    THREAD,
                    START,
                    vec![EventBody::MessageUpsert {
                        message: message(&format!("m-{epoch}"), "a reply", START),
                    }],
                )
                .from_pi(epoch, 1),
            )
            .expect("append");
        assert!(!appended.duplicate, "{epoch} seq 1 is its own record");
    }
    assert_eq!(
        store
            .transcript_page(THREAD, page(10))
            .expect("transcript")
            .total_messages,
        2
    );
}

/* ------------------------------------------------------------ failure and
publication ---- */

#[test]
fn an_append_that_fails_leaves_nothing_behind() {
    // A transcript row for a thread the store has never seen is refused. What
    // matters is that the event rows written before it in the same append are
    // rolled back with it: a half-written append is a store whose log and
    // projections disagree.
    let dir = TempDir::new("rollback");
    let store = dir.open();

    let error = store
        .append(Append::new(
            "t-unknown",
            START,
            vec![EventBody::MessageUpsert {
                message: Message {
                    id: "m-1".to_owned(),
                    thread_id: "t-unknown".to_owned(),
                    ..message("m-1", "orphan", START)
                },
            }],
        ))
        .expect_err("a row for a thread that was never opened");
    assert!(matches!(error, nexo_store::StoreError::Sql(_)), "{error}");

    assert_eq!(
        store.newest_seq().expect("newest").get(),
        0,
        "the log did not move"
    );
    assert!(store.message("m-1").expect("read").is_none());
    let (events, truncated) = store
        .events_after(&Scope::Shell { project_id: None }, Seq::ZERO, 10, 1_000_000)
        .expect("events");
    assert!(events.is_empty() && !truncated, "nothing was published");
}

#[test]
fn a_batch_is_all_visible_or_none_of_it() {
    let dir = TempDir::new("batch");
    let store = dir.open();
    open_thread(&store, START);

    let error = store
        .append_all(vec![
            Append::new(
                THREAD,
                START + 1,
                vec![EventBody::MessageUpsert {
                    message: message("m-1", "kept", START + 1),
                }],
            ),
            Append::new(
                "t-unknown",
                START + 2,
                vec![EventBody::MessageUpsert {
                    message: Message {
                        id: "m-2".to_owned(),
                        thread_id: "t-unknown".to_owned(),
                        ..message("m-2", "refused", START + 2)
                    },
                }],
            ),
        ])
        .expect_err("the second batch cannot be written");
    assert!(matches!(error, nexo_store::StoreError::Sql(_)));

    assert_eq!(store.newest_seq().expect("newest").get(), 1);
    assert!(
        store.message("m-1").expect("read").is_none(),
        "the first batch went back with the second"
    );
}

/* ------------------------------------------------------------ reopening the
store ---- */

#[test]
fn a_finished_reply_keeps_the_rate_pi_measured() {
    let dir = TempDir::new("message-rate");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::MessageUpsert {
                message: Message {
                    output_tokens: Some(154),
                    duration_ms: Some(5_588),
                    ..message("m-1", "Listing them now.", START + 1)
                },
            }],
        ))
        .expect("append a measured reply");

    drop(store);
    let row = dir
        .open()
        .message("m-1")
        .expect("read")
        .expect("the row");
    assert_eq!(row.output_tokens, Some(154));
    assert_eq!(row.duration_ms, Some(5_588));
}

#[test]
fn a_row_still_being_written_survives_a_reopen_that_way() {
    // A daemon that restarts mid-reply has to be able to tell its clients "this
    // row is the one being written" from the store alone; a page of history cannot
    // afford to fold the event log to find out.
    let dir = TempDir::new("streaming-row");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::MessageUpsert {
                message: Message {
                    streaming: true,
                    ..message("m-1", "Listing", START + 1)
                },
            }],
        ))
        .expect("append a streaming row");

    let stored = store.message("m-1").expect("read").expect("the row");
    assert!(stored.streaming, "the store kept the mark");

    drop(store);
    let reopened = dir.open();
    assert!(
        reopened
            .message("m-1")
            .expect("read")
            .expect("the row")
            .streaming,
        "a reopen still knows the row was mid-reply"
    );

    // And publishing it as finished replaces the mark rather than adding a row.
    reopened
        .append(Append::new(
            THREAD,
            START + 2,
            vec![EventBody::MessageUpsert {
                message: Message {
                    streaming: false,
                    ..message("m-1", "Listing them now.", START + 2)
                },
            }],
        ))
        .expect("publish the same row as finished");
    let row = reopened.message("m-1").expect("read").expect("the row");
    assert!(!row.streaming);
    assert_eq!(
        reopened
            .transcript_page(THREAD, page(10))
            .expect("transcript")
            .total_messages,
        1,
        "the finished row replaced the streaming one"
    );
}

#[test]
fn a_reopened_store_continues_where_it_left_off() {
    let dir = TempDir::new("reopen");
    let first = dir.open();
    open_thread(&first, START);
    first
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::MessageUpsert {
                message: message("m-1", "Listing them now.", START + 1),
            }],
        ))
        .expect("append");
    let store_id = first.store_id();
    let row = first.thread(THREAD).expect("read").expect("the thread row");
    drop(first);

    let second = dir.open();
    assert_eq!(
        second.store_id(),
        store_id,
        "the store still recognises itself"
    );
    assert_eq!(second.newest_seq().expect("newest").get(), 2);
    let reopened = second
        .thread(THREAD)
        .expect("read")
        .expect("the thread row");
    assert_eq!(reopened, row, "the projection came back as it was left");
    assert_eq!(
        second
            .transcript_page(THREAD, page(10))
            .expect("transcript")
            .messages[0]
            .content,
        MessageContent::Text("Listing them now.".to_owned())
    );

    // And the sequence carries on from there rather than starting over.
    let appended = second
        .append(Append::new(
            THREAD,
            START + 2,
            vec![EventBody::MessageUpsert {
                message: message("m-2", "And counted them.", START + 2),
            }],
        ))
        .expect("append");
    assert_eq!(appended.events[0].seq.get(), 3);
}

#[test]
fn history_is_stored_whole_even_though_a_page_is_a_window() {
    let dir = TempDir::new("window");
    let store = dir.open();
    open_thread(&store, START);
    for index in 0..300 {
        store
            .append(Append::new(
                THREAD,
                START + index,
                vec![EventBody::MessageUpsert {
                    message: message(
                        &format!("m-{index}"),
                        &format!("row {index}"),
                        START + index,
                    ),
                }],
            ))
            .expect("append");
    }

    let transcript = store
        .transcript_page(THREAD, page(nexo_proto::MAX_PAGE_ITEMS as u32))
        .expect("transcript");
    assert_eq!(
        transcript.total_messages, 300,
        "nothing was truncated on the way in"
    );
    assert_eq!(
        transcript.messages.len(),
        nexo_proto::MAX_PAGE_ITEMS,
        "a page is still a window"
    );
    assert!(transcript.next_cursor.is_some());
}

/* ------------------------------------------------------------------ paging ---- */

#[test]
fn a_page_of_rows_walks_the_index_it_was_given() {
    let dir = TempDir::new("plan-threads");
    let store = dir.open();
    open_thread(&store, START);
    let plan = plan(
        dir.path(),
        "SELECT id FROM threads WHERE deleted_at_ms IS NULL \
         ORDER BY COALESCE(pinned_at_ms, 0) DESC, updated_at_ms DESC, id LIMIT 5",
    );
    assert!(
        plan.contains("threads_live"),
        "the sidebar page must not sort every row: {plan}"
    );
    assert_eq!(store.thread_page(page(5)).expect("page").items.len(), 1);
}

#[test]
fn a_page_of_transcript_walks_the_index_it_was_given() {
    let dir = TempDir::new("plan-messages");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START,
            vec![EventBody::MessageUpsert {
                message: message("m-1", "a row", START),
            }],
        ))
        .expect("append");
    let plan = plan(
        dir.path(),
        "SELECT id FROM messages WHERE thread_id = 't-1' AND rowid > 0 ORDER BY rowid LIMIT 5",
    );
    assert!(
        plan.contains("messages_thread"),
        "the transcript page must not scan the table: {plan}"
    );
}

#[test]
fn pages_continue_from_where_the_last_one_stopped() {
    let dir = TempDir::new("paging");
    let store = dir.open();
    open_thread(&store, START);
    for index in 0..10 {
        store
            .append(Append::new(
                THREAD,
                START + index,
                vec![EventBody::MessageUpsert {
                    message: message(
                        &format!("m-{index}"),
                        &format!("row {index}"),
                        START + index,
                    ),
                }],
            ))
            .expect("append");
    }

    let first = store.transcript_page(THREAD, page(4)).expect("first page");
    assert_eq!(first.messages.len(), 4);
    assert!(first.truncated);
    let second = store
        .transcript_page(
            THREAD,
            PageRequest {
                cursor: first.next_cursor.clone(),
                limit: Some(4),
                max_bytes: None,
            },
        )
        .expect("second page");
    assert_eq!(second.messages.len(), 4);
    let ids: Vec<&str> = first
        .messages
        .iter()
        .chain(second.messages.iter())
        .map(|message| message.id.as_str())
        .collect();
    assert_eq!(
        ids,
        vec!["m-6", "m-7", "m-8", "m-9", "m-2", "m-3", "m-4", "m-5"],
        "no row is missed or repeated at a page boundary"
    );
}

#[test]
fn transcript_pages_carry_their_historical_run_outcomes() {
    let dir = TempDir::new("transcript-runs");
    let store = dir.open();
    open_thread(&store, START);
    for (index, (id, status)) in [
        ("older-run", RunStatus::Interrupted),
        ("newer-run", RunStatus::Completed),
    ]
    .into_iter()
    .enumerate()
    {
        let at = START + index as i64 * 10;
        let run = Run {
            id: id.to_owned(),
            thread_id: THREAD.to_owned(),
            status,
            requested_at_ms: Some(at),
            started_at_ms: Some(at),
            completed_at_ms: Some(at + 1),
            outcome_unknown: false,
        };
        let mut message = message(&format!("message-{index}"), "Answer", at);
        message.run_id = Some(run.id.clone());
        store
            .append(Append::new(
                THREAD,
                at,
                vec![EventBody::RunUpsert { run }, EventBody::MessageUpsert { message }],
            ))
            .unwrap();
    }
    let recent = store.transcript_page(THREAD, page(1)).unwrap();
    let older = store
        .transcript_page(THREAD, PageRequest { cursor: recent.next_cursor, ..page(1) })
        .unwrap();
    let recent_runs = recent.runs.unwrap();
    let older_runs = older.runs.unwrap();
    assert_eq!(recent_runs.len(), 1);
    assert_eq!(recent_runs[0].id, "newer-run");
    assert_eq!(recent_runs[0].status, RunStatus::Completed);
    assert_eq!(older_runs.len(), 1);
    assert_eq!(older_runs[0].id, "older-run");
    assert_eq!(older_runs[0].status, RunStatus::Interrupted);
}

#[test]
fn a_byte_bound_stops_a_page_and_says_so() {
    let dir = TempDir::new("bytes");
    let store = dir.open();
    open_thread(&store, START);
    let filler = "x".repeat(2_000);
    for index in 0..10 {
        store
            .append(Append::new(
                THREAD,
                START + index,
                vec![EventBody::MessageUpsert {
                    message: message(
                        &format!("m-{index}"),
                        &format!("{index} {filler}"),
                        START + index,
                    ),
                }],
            ))
            .expect("append");
    }

    let page = store
        .transcript_page(
            THREAD,
            PageRequest {
                cursor: None,
                limit: Some(200),
                max_bytes: Some(6_000),
            },
        )
        .expect("page");
    assert!(page.truncated, "the byte bound stopped it");
    assert!(page.messages.len() < 10);
    assert!(page.messages.len() >= 2, "at least one row always fits");
    assert!(page.next_cursor.is_some());
}

#[test]
fn a_page_counts_the_calls_it_carries_against_its_byte_bound() {
    let dir = TempDir::new("call-bytes");
    let store = dir.open();
    open_thread(&store, START);
    /* A tool that reads an image keeps the pixels in the call's details, so one
     * call weighs megabytes while its message is a sentence. A budget that counted
     * only messages let such a page past `MAX_FRAME_BYTES` — four of them would be
     * ten megabytes — and the daemon then refused the frame instead of answering. */
    let pixels = "x".repeat(2_500_000);
    for index in 0..4 {
        let id = format!("m-{index}");
        store
            .append(Append::new(
                THREAD,
                START + index,
                vec![
                    EventBody::MessageUpsert {
                        message: message(&id, &format!("Read screenshot {index}"), START + index),
                    },
                    EventBody::CallUpsert {
                        call: Call {
                            name: "read_image".to_owned(),
                            state: CallState::Done,
                            ended_at_ms: Some(START + index),
                            details: Some(json!({ "images": [{ "data": pixels }] })),
                            ..call(&format!("c-{index}"), &id)
                        },
                    },
                ],
            ))
            .expect("append");
    }

    let page = store.transcript_page(THREAD, page(10)).expect("page");
    assert!(page.truncated, "the byte bound stopped the page");
    assert_eq!(page.messages.len(), 2, "two calls fit inside the budget");
    assert_eq!(page.calls.len(), 2, "calls travel with the messages they belong to");
    assert!(page.next_cursor.is_some());

    let bytes = serde_json::to_string(&page).expect("serialize").len();
    assert!(
        bytes <= nexo_proto::MAX_FRAME_BYTES,
        "a page must fit one frame, and this one is {bytes} bytes"
    );
    assert!(
        bytes > nexo_proto::MAX_PAGE_BYTES / 2,
        "the calls were counted, so the page is near its budget: {bytes} bytes"
    );
}

#[test]
fn a_page_takes_its_newest_row_even_when_that_row_alone_is_over_budget() {
    let dir = TempDir::new("one-heavy-row");
    let store = dir.open();
    open_thread(&store, START);
    let pixels = "x".repeat(6_500_000);
    store
        .append(Append::new(
            THREAD,
            START,
            vec![
                EventBody::MessageUpsert {
                    message: message("m-1", "Read one screenshot", START),
                },
                EventBody::CallUpsert {
                    call: Call {
                        name: "read_image".to_owned(),
                        state: CallState::Done,
                        ended_at_ms: Some(START + 1),
                        details: Some(json!({ "images": [{ "data": pixels }] })),
                        ..call("c-1", "m-1")
                    },
                },
            ],
        ))
        .expect("append");

    /* An empty page would say the thread has no transcript, and the client would
     * have no cursor to page back from. One row past the page budget is still one
     * frame; the envelope's headroom is what that leans on. */
    let page = store.transcript_page(THREAD, page(10)).expect("page");
    assert!(!page.truncated, "there was nothing older to leave out");
    assert_eq!(page.messages.len(), 1);
    assert_eq!(page.calls.len(), 1);
    assert!(page.next_cursor.is_none());
    let bytes = serde_json::to_string(&page).expect("serialize").len();
    assert!(
        bytes <= nexo_proto::MAX_FRAME_BYTES,
        "one row still has to fit a frame: {bytes} bytes"
    );
}

#[test]
fn a_cursor_from_another_thread_is_refused_rather_than_misread() {
    let dir = TempDir::new("cursor");
    let store = dir.open();
    open_thread(&store, START);
    let error = store
        .transcript_page(
            THREAD,
            PageRequest {
                cursor: Some("t-other;3".to_owned()),
                limit: None,
                max_bytes: None,
            },
        )
        .expect_err("a cursor belongs to the query that made it");
    assert!(matches!(error, nexo_store::StoreError::Corrupt(_)));
}

#[test]
fn a_transcript_page_carries_the_calls_its_messages_asked_for() {
    let dir = TempDir::new("calls");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START,
            vec![
                EventBody::MessageUpsert {
                    message: message("m-1", "Listing", START),
                },
                EventBody::CallUpsert {
                    call: Call {
                        output: Some("App.tsx\n".to_owned()),
                        state: CallState::Done,
                        ended_at_ms: Some(START + 1),
                        ..call("c-1", "m-1")
                    },
                },
            ],
        ))
        .expect("append");

    let page = store.transcript_page(THREAD, page(10)).expect("page");
    assert_eq!(page.calls.len(), 1);
    assert_eq!(page.calls[0].id, "c-1");
    assert_eq!(page.calls[0].state, CallState::Done);
    assert_eq!(page.calls[0].arguments, Some(json!({"command": "ls"})));
}

#[test]
fn a_call_keeps_its_structured_details_across_a_store_roundtrip() {
    let dir = TempDir::new("call-details");
    let store = dir.open();
    open_thread(&store, START);
    let details = json!({"url": "https://example.test", "status": 200, "contentType": "text/plain"});
    store
        .append(Append::new(
            THREAD,
            START,
            vec![
                EventBody::MessageUpsert {
                    message: message("m-1", "Fetching", START),
                },
                EventBody::CallUpsert {
                    call: Call {
                        name: "fetch".to_owned(),
                        output: Some("body".to_owned()),
                        state: CallState::Done,
                        details: Some(details.clone()),
                        ended_at_ms: Some(START + 1),
                        ..call("c-1", "m-1")
                    },
                },
            ],
        ))
        .expect("append");

    let page = store.transcript_page(THREAD, page(10)).expect("page");
    assert_eq!(page.calls.len(), 1);
    assert_eq!(page.calls[0].details, Some(details));
}

#[test]
fn a_call_image_is_written_beside_the_thread_and_named_in_every_frame() {
    let dir = TempDir::new("call-image");
    let store = dir.open();
    open_thread(&store, START);
    let image = png_bytes(1_200, 800);
    let appended = store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![
                EventBody::MessageUpsert {
                    message: message("m-1", "Reading the screenshot", START + 1),
                },
                EventBody::CallUpsert {
                    call: Call {
                        name: "read_image".to_owned(),
                        state: CallState::Done,
                        ended_at_ms: Some(START + 1),
                        details: Some(json!({
                            "images": [{
                                "data": base64::engine::general_purpose::STANDARD.encode(&image),
                                "mimeType": "image/png",
                            }],
                        })),
                        ..call("c-1", "m-1")
                    },
                },
            ],
        ))
        .expect("append");

    /* The live update is what a subscribed window applies, so it must name the
     * file too — otherwise every screenshot read during a session is a megabyte
     * pushed through one frame. */
    let EventBody::CallUpsert { call: live } = &appended.events[1].body else {
        panic!("the call is the second event");
    };
    let named = &live.details.as_ref().expect("details")["images"][0];
    let name = named["ref"].as_str().expect("a reference");
    assert!(named.get("data").is_none(), "the pixels left the event");
    assert_eq!(named["width"], json!(1_200));
    assert_eq!(named["height"], json!(800));
    assert_eq!(named["bytes"], json!(image.len()));

    // The row a page reads is the same form.
    let page = store.transcript_page(THREAD, page(10)).expect("page");
    assert_eq!(
        page.calls[0].details.as_ref().expect("details")["images"][0]["ref"],
        json!(name)
    );
    // And the bytes are beside the thread, under the reference.
    let path = dir
        .path()
        .join("attachments")
        .join(THREAD)
        .join("images")
        .join(name);
    assert_eq!(std::fs::read(&path).expect("the image file"), image);
}

#[test]
fn a_store_from_before_images_were_files_moves_them_out_when_it_opens() {
    let dir = TempDir::new("backfill-images");
    let image = png_bytes(640, 480);
    let inline = json!({
        "images": [{
            "data": base64::engine::general_purpose::STANDARD.encode(&image),
            "mimeType": "image/png",
        }],
    });
    {
        let store = dir.open();
        open_thread(&store, START);
        store
            .append(Append::new(
                THREAD,
                START + 1,
                vec![
                    EventBody::MessageUpsert {
                        message: message("m-1", "Reading the screenshot", START + 1),
                    },
                    EventBody::CallUpsert {
                        call: Call {
                            name: "read_image".to_owned(),
                            state: CallState::Done,
                            details: Some(inline.clone()),
                            ..call("c-1", "m-1")
                        },
                    },
                ],
            ))
            .expect("append");
    }

    /* Put the store back the way an older build left it: the row and the log both
     * carry the pixels inline, and nothing has recorded the move yet. */
    let database = dir.path().join("store.db");
    {
        let connection = rusqlite::Connection::open(&database).expect("open the file");
        connection
            .execute("UPDATE calls SET details_json = ?1", [inline.to_string()])
            .expect("inline row");
        let payload: String = connection
            .query_row(
                "SELECT payload_json FROM events WHERE kind = 'callUpsert'",
                [],
                |row| row.get(0),
            )
            .expect("the call event");
        let mut event: nexo_proto::events::ThreadEvent =
            serde_json::from_str(&payload).expect("event");
        let nexo_proto::events::EventBody::CallUpsert { call } = &mut event.body else {
            panic!("the event names a call");
        };
        call.details = Some(inline.clone());
        connection
            .execute(
                "UPDATE events SET payload_json = ?1 WHERE kind = 'callUpsert'",
                [serde_json::to_string(&event).expect("event json")],
            )
            .expect("inline log");
        connection
            .execute("DELETE FROM metadata WHERE key = 'inline_images_extracted'", [])
            .expect("forget the pass");
    }

    let store = dir.open();
    let page = store.transcript_page(THREAD, page(10)).expect("page");
    let named = &page.calls[0].details.as_ref().expect("details")["images"][0];
    let name = named["ref"].as_str().expect("a reference");
    assert!(named.get("data").is_none(), "the row moved its pixels out");
    assert_eq!(
        std::fs::read(
            dir.path()
                .join("attachments")
                .join(THREAD)
                .join("images")
                .join(name)
        )
        .expect("the image file"),
        image
    );
    let replay = store.events_after(
        &Scope::Thread {
            thread_id: THREAD.to_owned(),
        },
        Seq::ZERO,
        100,
        1 << 20,
    );
    let replayed = replay.expect("replay").0;
    let replayed_call = replayed
        .iter()
        .find_map(|event| match &event.body {
            EventBody::CallUpsert { call } => Some(call),
            _ => None,
        })
        .expect("the replay names the call");
    assert!(
        replayed_call.details.as_ref().expect("details")["images"][0]
            .get("data")
            .is_none(),
        "the log moved its pixels out too"
    );
}

/* ------------------------------------------------------------- snapshot and
replay ---- */

#[test]
fn a_snapshot_names_one_position_for_everything_in_it() {
    let dir = TempDir::new("snapshot");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![
                EventBody::MessageUpsert {
                    message: message("m-1", "Listing", START + 1),
                },
                EventBody::QueueReplace {
                    queue: Queue {
                        thread_id: THREAD.to_owned(),
                        steering: vec![QueuedPrompt {
                            id: "q-1".to_owned(),
                            text: "Also count them".to_owned(),
                            prompt_text: "Also count them".to_owned(),
                            files: Vec::new(),
                        }],
                        follow_up: Vec::new(),
                        through_seq: Seq::ZERO,
                    },
                },
                EventBody::RuntimeUpsert {
                    runtime: Box::new(Runtime {
                        id: "t-1-rt".to_owned(),
                        thread_id: THREAD.to_owned(),
                        state: RuntimeState::Running,
                        epoch: Some("epoch-1".to_owned()),
                        started_at_ms: Some(START + 1),
                        last_error: None,
                        dialog: None,
                        through_seq: Seq::ZERO,
                    }),
                },
            ],
        ))
        .expect("append");

    let snapshot = store
        .snapshot(
            "sub-1",
            &Scope::Thread {
                thread_id: THREAD.to_owned(),
            },
        )
        .expect("snapshot");
    let newest = store.newest_seq().expect("newest");
    assert_eq!(snapshot.through_seq, newest);
    assert_eq!(snapshot.threads.through_seq, newest);
    assert_eq!(
        snapshot.transcript.expect("transcript").through_seq,
        newest,
        "one read view, one position"
    );
    assert_eq!(snapshot.queue.expect("queue").steering.len(), 1);
    assert_eq!(
        snapshot.runtime.expect("runtime").state,
        RuntimeState::Running
    );
    assert_eq!(snapshot.store_id, store.store_id());
}

/// A window shows one screen. Opening a thread must cost that screen, not the
/// page a client is allowed to ask for: the snapshot is what gates the first paint,
/// and it arrives in one frame.
#[test]
fn a_thread_snapshot_carries_an_opening_screen_and_a_cursor_for_the_rest() {
    let dir = TempDir::new("opening-page");
    let store = dir.open();
    open_thread(&store, START);
    for index in 1..=90 {
        store
            .append(Append::new(
                THREAD,
                START + index,
                vec![EventBody::MessageUpsert {
                    message: message(
                        &format!("m-{index}"),
                        &format!("row {index}"),
                        START + index,
                    ),
                }],
            ))
            .expect("append a row");
    }

    let snapshot = store
        .snapshot(
            "sub-open",
            &Scope::Thread {
                thread_id: THREAD.to_owned(),
            },
        )
        .expect("snapshot");
    let transcript = snapshot.transcript.expect("transcript");
    assert_eq!(
        transcript.messages.len(),
        nexo_proto::OPENING_TRANSCRIPT_ITEMS,
        "the opening page is one screen's worth, not the page ceiling"
    );
    assert!(transcript.truncated, "there are older rows to page back to");
    assert!(
        transcript.messages.last().is_some_and(|message| message.id == "m-90"),
        "the opening page ends at the newest row"
    );

    /* The cursor walks backwards from there, so the same thread reads whole. */
    let mut seen = transcript.messages.len();
    let mut cursor = transcript.next_cursor;
    while let Some(after) = cursor {
        let page = store
            .transcript_page(
                THREAD,
                PageRequest {
                    cursor: Some(after),
                    limit: None,
                    max_bytes: None,
                },
            )
            .expect("older page");
        seen += page.messages.len();
        cursor = page.next_cursor;
    }
    assert_eq!(seen, 90, "every row is reachable from the opening page");
}

#[test]
fn a_shell_snapshot_and_replay_carry_the_question_a_listed_thread_is_blocked_on() {
    let dir = TempDir::new("shell-runtimes");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::RuntimeUpsert {
                runtime: Box::new(Runtime {
                    id: "t-1-rt".to_owned(),
                    thread_id: THREAD.to_owned(),
                    state: RuntimeState::Waiting,
                    epoch: Some("epoch-1".to_owned()),
                    started_at_ms: Some(START),
                    last_error: None,
                    dialog: Some(Dialog {
                        id: "dlg-1".to_owned(),
                        kind: DialogKind::Confirm,
                        title: Some("Run it?".to_owned()),
                        message: None,
                        placeholder: None,
                        prefill: None,
                        options: Vec::new(),
                        questions: Vec::new(),
                        timeout_ms: None,
                        asked_at_ms: START + 1,
                    }),
                    through_seq: Seq::ZERO,
                }),
            }],
        ))
        .expect("append the question");

    let snapshot = store
        .snapshot("sub-shell", &Scope::Shell { project_id: None })
        .expect("snapshot");
    assert!(snapshot.runtime.is_none(), "a shell snapshot keeps `runtime` for a thread scope");
    assert_eq!(snapshot.runtimes.len(), 1);
    assert_eq!(snapshot.runtimes[0].thread_id, THREAD);
    assert_eq!(
        snapshot.runtimes[0].dialog.as_ref().expect("question").id,
        "dlg-1"
    );

    // A shell subscriber resuming before the question receives its runtime row in
    // the replay, as the latest state of that entity.
    let InitialView::Replay(replay) = store
        .initialize(Subscribe {
            subscription_id: "sub-shell".to_owned(),
            scope: Scope::Shell { project_id: None },
            cursor: Some(Seq::new(1).expect("cursor")),
            store_id: Some(store.store_id()),
        })
        .expect("replay")
    else {
        panic!("a recent cursor must replay rather than snapshot");
    };
    assert!(replay.events.iter().any(|event| matches!(
        &event.body,
        EventBody::RuntimeUpsert { runtime } if runtime.thread_id == THREAD
    )));
}

#[test]
fn replay_hands_back_exactly_what_came_after_the_cursor() {
    let dir = TempDir::new("replay");
    let store = dir.open();
    open_thread(&store, START);
    for index in 1..=5 {
        store
            .append(Append::new(
                THREAD,
                START + index,
                vec![EventBody::MessageUpsert {
                    message: message(
                        &format!("m-{index}"),
                        &format!("row {index}"),
                        START + index,
                    ),
                }],
            ))
            .expect("append");
    }

    let (events, truncated) = store
        .events_after(
            &Scope::Thread {
                thread_id: THREAD.to_owned(),
            },
            Seq::new(3).expect("cursor"),
            10,
            1_000_000,
        )
        .expect("replay");
    assert!(!truncated);
    assert_eq!(
        events
            .iter()
            .map(|event| event.seq.get())
            .collect::<Vec<u64>>(),
        vec![4, 5, 6],
        "the cursor names the last event the client holds, not the first to send"
    );
    assert_eq!(events[0].thread_id, THREAD);
}

#[test]
fn a_replay_cut_by_a_bound_says_so() {
    let dir = TempDir::new("replay-bound");
    let store = dir.open();
    open_thread(&store, START);
    for index in 1..=5 {
        store
            .append(Append::new(
                THREAD,
                START + index,
                vec![EventBody::MessageUpsert {
                    message: message(
                        &format!("m-{index}"),
                        &format!("row {index}"),
                        START + index,
                    ),
                }],
            ))
            .expect("append");
    }
    let (events, truncated) = store
        .events_after(&Scope::Shell { project_id: None }, Seq::ZERO, 2, 1_000_000)
        .expect("replay");
    assert_eq!(events.len(), 2);
    assert!(truncated, "a short batch must not look like a finished one");
}

#[test]
fn a_delta_describes_the_entities_as_they_stood_at_the_named_position() {
    // The point of the differential package: a client that saw seq 2 and needs to
    // catch up to 3 must get the value the entity had at 3, not whatever it is now.
    let dir = TempDir::new("delta");
    let store = dir.open();
    open_thread(&store, START);
    for version in ["first", "second", "third"] {
        store
            .append(Append::new(
                THREAD,
                START,
                vec![EventBody::MessageUpsert {
                    message: message("m-1", version, START),
                }],
            ))
            .expect("append");
    }

    let delta = store
        .delta(
            THREAD,
            Seq::new(1).expect("from"),
            Seq::new(3).expect("through"),
            64,
            1_000_000,
        )
        .expect("delta");
    assert!(!delta.truncated);
    assert_eq!(delta.upserts.len(), 1);
    match &delta.upserts[0] {
        EventBody::MessageUpsert { message } => {
            assert_eq!(message.content, MessageContent::Text("second".to_owned()));
            assert_eq!(message.through_seq.get(), 3);
        }
        other => panic!("expected a message, got {other:?}"),
    }
    // And the store itself still holds the newest value.
    assert_eq!(
        store.message("m-1").expect("read").expect("row").content,
        MessageContent::Text("third".to_owned())
    );
}

#[test]
fn a_row_that_went_away_comes_back_as_a_removal() {
    let dir = TempDir::new("remove");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START,
            vec![
                EventBody::MessageUpsert {
                    message: message("m-1", "here", START),
                },
                EventBody::CallUpsert {
                    call: call("c-1", "m-1"),
                },
            ],
        ))
        .expect("append");
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::MessageRemove {
                message_id: "m-1".to_owned(),
            }],
        ))
        .expect("append");

    let delta = store
        .delta(
            THREAD,
            Seq::new(1).expect("from"),
            store.newest_seq().expect("new"),
            64,
            1_000_000,
        )
        .expect("delta");
    assert_eq!(delta.removes, vec!["m-1"]);
    assert!(store.message("m-1").expect("read").is_none());
    assert!(
        store
            .transcript_page(THREAD, page(10))
            .expect("page")
            .calls
            .is_empty(),
        "a call whose message is gone has nothing to attach to"
    );
}

#[test]
fn a_delta_cut_by_a_bound_is_not_applied() {
    let dir = TempDir::new("delta-bound");
    let store = dir.open();
    open_thread(&store, START);
    for index in 0..10 {
        store
            .append(Append::new(
                THREAD,
                START + index,
                vec![EventBody::MessageUpsert {
                    message: message(
                        &format!("m-{index}"),
                        &format!("row {index}"),
                        START + index,
                    ),
                }],
            ))
            .expect("append");
    }
    let delta = store
        .delta(
            THREAD,
            Seq::ZERO,
            store.newest_seq().expect("new"),
            3,
            1_000_000,
        )
        .expect("delta");
    assert!(delta.truncated);
    assert_eq!(delta.upserts.len(), 3);
}

/* ------------------------------------------------------------- command
receipts ---- */

#[test]
fn an_action_is_recorded_before_it_runs_so_a_retry_does_not_run_it_twice() {
    let dir = TempDir::new("receipt");
    let store = dir.open();
    open_thread(&store, START);
    let payload = json!({"threadId": THREAD, "text": "List the files"});

    let claimed = store
        .claim_command("cmd-1", "pi.send", Some(THREAD), &payload, START)
        .expect("claim");
    assert!(matches!(claimed, Claim::Claimed(_)));

    assert!(store.dispatch_command("cmd-1", START).unwrap());

    // In flight: the client waits rather than sending it again.
    let again = store
        .claim_command("cmd-1", "pi.send", Some(THREAD), &payload, START + 1)
        .expect("claim");
    assert_eq!(again, Claim::Seen(Replay::InFlight));

    let receipt = store
        .finish_command(
            "cmd-1",
            &nexo_proto::envelope::Response::ok("cmd-1", json!({"disposition": "queued"})),
            START + 2,
        )
        .expect("finish");
    assert_eq!(receipt.state, ReceiptState::Completed);

    // Now the same id returns the stored answer instead of running the action.
    let replayed = store
        .claim_command("cmd-1", "pi.send", Some(THREAD), &payload, START + 3)
        .expect("claim");
    match replayed {
        Claim::Seen(Replay::Replay(response)) => {
            assert!(response.ok);
            assert_eq!(response.command_id, "cmd-1");
        }
        other => panic!("expected the stored answer, got {other:?}"),
    }
}

#[test]
fn the_same_id_with_different_content_is_a_conflict() {
    let dir = TempDir::new("conflict");
    let store = dir.open();
    open_thread(&store, START);
    store
        .claim_command(
            "cmd-1",
            "pi.send",
            Some(THREAD),
            &json!({"text": "one"}),
            START,
        )
        .expect("claim");
    let again = store
        .claim_command(
            "cmd-1",
            "pi.send",
            Some(THREAD),
            &json!({"text": "two"}),
            START + 1,
        )
        .expect("claim");
    assert_eq!(again, Claim::Seen(Replay::Conflict));
}

#[test]
fn the_same_id_and_payload_with_a_different_method_is_a_conflict() {
    let dir = TempDir::new("method-conflict");
    let store = dir.open();
    let payload = json!({"threadId": THREAD});
    store
        .claim_command(
            "cmd-method",
            "threads.settle",
            Some(THREAD),
            &payload,
            START,
        )
        .expect("claim");

    let in_flight = store
        .claim_command(
            "cmd-method",
            "threads.unsettle",
            Some(THREAD),
            &payload,
            START + 1,
        )
        .expect("claim another method");
    store
        .finish_command(
            "cmd-method",
            &nexo_proto::envelope::Response::ok("cmd-method", json!({"threadId": THREAD})),
            START + 2,
        )
        .expect("finish the original method");
    let completed = store
        .claim_command(
            "cmd-method",
            "threads.unsettle",
            Some(THREAD),
            &payload,
            START + 3,
        )
        .expect("claim another method after completion");

    assert_eq!(in_flight, Claim::Seen(Replay::Conflict));
    assert_eq!(completed, Claim::Seen(Replay::Conflict));
}

#[test]
fn an_action_left_in_flight_by_a_restart_comes_back_unknown() {
    let dir = TempDir::new("receipt-restart");
    let store = dir.open();
    open_thread(&store, START);
    store
        .claim_command(
            "cmd-1",
            "pi.send",
            Some(THREAD),
            &json!({"text": "one"}),
            START,
        )
        .expect("claim");
    assert!(store.dispatch_command("cmd-1", START).unwrap());
    drop(store);

    let store = dir.open();
    store.recover(START + 10).expect("recover");
    let receipt = store
        .receipt("cmd-1")
        .expect("receipt")
        .expect("the receipt");
    assert_eq!(receipt.state, ReceiptState::Unknown);

    // The client must not automatically resend or replace this command identity.
    let again = store
        .claim_command(
            "cmd-1",
            "pi.send",
            Some(THREAD),
            &json!({"text": "one"}),
            START + 11,
        )
        .expect("claim");
    assert_eq!(again, Claim::Seen(Replay::OutcomeUnknown));
}

#[test]
fn a_received_action_survives_restart_and_only_one_dispatcher_can_claim_it() {
    let dir = TempDir::new("received-restart");
    let store = dir.open();
    store
        .claim_command("before-dispatch", "threads.create", None, &json!({}), START)
        .unwrap();
    drop(store);
    let store = dir.open();
    store.recover(START + 1).unwrap();
    assert_eq!(
        store.receipt("before-dispatch").unwrap().unwrap().state,
        ReceiptState::Received
    );
    assert!(
        store
            .dispatch_command("before-dispatch", START + 2)
            .unwrap()
    );
    assert!(
        !store
            .dispatch_command("before-dispatch", START + 3)
            .unwrap()
    );
}

#[test]
fn restarting_finalizes_partial_text_and_marks_idle_runtimes_gone() {
    let dir = TempDir::new("recovery-projections");
    let store = dir.open();
    open_thread(&store, START);
    running_thread(&store, RunStatus::Running);
    let mut draft = message("partial", "Unfinished reply", START);
    draft.streaming = true;
    store
        .append(Append::new(
            THREAD,
            START,
            vec![EventBody::MessageUpsert { message: draft }],
        ))
        .unwrap();
    store.recover(START + 1).unwrap();
    let page = store.transcript_page(THREAD, page(10)).unwrap();
    assert!(!page.messages[0].streaming);
    assert_eq!(
        page.messages[0].content,
        MessageContent::Text("Unfinished reply".into())
    );
    // An idle process also belongs to the old daemon even though it has no run.
    let mut idle = store.thread(THREAD).unwrap().unwrap();
    idle.status = ThreadStatus::Idle;
    idle.run = None;
    let mut runtime = store.runtime(THREAD).unwrap().unwrap();
    runtime.state = RuntimeState::Running;
    store
        .append(Append::new(
            THREAD,
            START + 2,
            vec![
                EventBody::ThreadUpsert {
                    thread: Box::new(idle),
                },
                EventBody::RuntimeUpsert {
                    runtime: Box::new(runtime),
                },
            ],
        ))
        .unwrap();
    store.recover(START + 3).unwrap();
    assert_eq!(
        store.runtime(THREAD).unwrap().unwrap().state,
        RuntimeState::Gone
    );
    assert!(store.recover(START + 4).unwrap().is_empty());
}

/* ------------------------------------------------------------- startup
recovery ---- */

fn running_thread(store: &Store, status: RunStatus) {
    let run = Run {
        id: "t-1-r1".to_owned(),
        thread_id: THREAD.to_owned(),
        status,
        requested_at_ms: Some(START),
        started_at_ms: Some(START),
        completed_at_ms: None,
        outcome_unknown: false,
    };
    store
        .append(Append::new(
            THREAD,
            START,
            vec![
                EventBody::ThreadUpsert {
                    thread: Box::new(ThreadShell {
                        status: ThreadStatus::Running,
                        run: Some(run.clone()),
                        ..shell(START)
                    }),
                },
                EventBody::RuntimeUpsert {
                    runtime: Box::new(Runtime {
                        id: "t-1-rt".to_owned(),
                        thread_id: THREAD.to_owned(),
                        state: RuntimeState::Running,
                        epoch: Some("epoch-1".to_owned()),
                        started_at_ms: Some(START),
                        last_error: None,
                        dialog: None,
                        through_seq: Seq::ZERO,
                    }),
                },
            ],
        ))
        .expect("append");
}

#[test]
fn a_question_does_not_outlive_the_process_that_asked_it() {
    let dir = TempDir::new("recover-dialog");
    let store = dir.open();
    open_thread(&store, START);
    running_thread(&store, RunStatus::Running);
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::RuntimeUpsert {
                runtime: Box::new(Runtime {
                    id: "t-1-rt".to_owned(),
                    thread_id: THREAD.to_owned(),
                    state: RuntimeState::Waiting,
                    epoch: Some("epoch-1".to_owned()),
                    started_at_ms: Some(START),
                    last_error: None,
                    dialog: Some(Dialog {
                        id: "dlg-1".to_owned(),
                        kind: DialogKind::Confirm,
                        title: Some("Allow dangerous command?".to_owned()),
                        message: None,
                        placeholder: None,
                        prefill: None,
                        options: Vec::new(),
                        questions: Vec::new(),
                        timeout_ms: None,
                        asked_at_ms: START,
                    }),
                    through_seq: Seq::ZERO,
                }),
            }],
        ))
        .expect("append the question");
    drop(store);

    // The process that asked died with the daemon, so the question has to go with
    // it: a client that reads this row must not be offered an answer box that
    // nothing will ever read.
    let store = dir.open();
    store.recover(START + 100).expect("recover");
    let runtime = store.runtime(THREAD).expect("read").expect("runtime");
    assert_eq!(runtime.state, RuntimeState::Gone);
    assert!(runtime.dialog.is_none(), "a dead process cannot be waiting");
}

#[test]
fn a_run_that_outlived_its_daemon_comes_back_interrupted() {
    let dir = TempDir::new("recover");
    let store = dir.open();
    open_thread(&store, START);
    drop(store);

    let store = dir.open();
    running_thread(&store, RunStatus::Running);
    drop(store);

    let store = dir.open();
    let published = store.recover(START + 100).expect("recover");
    assert_eq!(
        published
            .iter()
            .map(|event| match event.body {
                EventBody::Interrupted { .. } => "interrupted",
                EventBody::RunUpsert { .. } => "run",
                EventBody::ThreadUpsert { .. } => "thread",
                EventBody::RuntimeUpsert { .. } => "runtime",
                _ => "other",
            })
            .collect::<Vec<&str>>(),
        vec!["interrupted", "run", "thread", "runtime"],
        "the recovery says what happened, in the order a client can apply it"
    );

    let row = store.thread(THREAD).expect("read").expect("row");
    assert_eq!(row.status, ThreadStatus::Interrupted);
    let run = row.run.expect("a run");
    assert_eq!(run.status, RunStatus::Interrupted);
    assert!(
        !run.outcome_unknown,
        "the process died with the daemon, so the interruption is known"
    );
    assert_eq!(run.completed_at_ms, Some(START + 100));
    let runtime = store.runtime(THREAD).expect("read").expect("runtime");
    assert_eq!(runtime.state, RuntimeState::Gone);
    assert!(runtime.last_error.is_some());

    // And the recovery is itself in the log, so a subscriber that was away sees it.
    let (events, _) = store
        .events_after(
            &Scope::Shell { project_id: None },
            Seq::new(3).expect("cursor"),
            10,
            1_000_000,
        )
        .expect("events");
    assert!(
        events
            .iter()
            .any(|event| matches!(event.body, EventBody::Interrupted { .. }))
    );
}

#[test]
fn a_run_left_unknown_by_an_older_build_is_cleared_at_recovery() {
    let dir = TempDir::new("recover-stale-unknown");
    let store = dir.open();
    open_thread(&store, START);
    let run = Run {
        id: "t-1-r1".to_owned(),
        thread_id: THREAD.to_owned(),
        status: RunStatus::Interrupted,
        requested_at_ms: Some(START),
        started_at_ms: Some(START),
        completed_at_ms: Some(START + 1),
        outcome_unknown: true,
    };
    store
        .append(Append::new(
            THREAD,
            START + 2,
            vec![
                EventBody::RunUpsert { run: run.clone() },
                EventBody::ThreadUpsert {
                    thread: Box::new(ThreadShell {
                        status: ThreadStatus::Interrupted,
                        run: Some(run),
                        ..shell(START)
                    }),
                },
            ],
        ))
        .expect("seed the unknown run");
    drop(store);

    // The process that could settle it belonged to a daemon that is gone. A new
    // daemon must not inherit a thread that no prompt can ever enter.
    let store = dir.open();
    store.recover(START + 100).expect("recover");
    let row = store.thread(THREAD).expect("read").expect("row");
    assert_eq!(row.status, ThreadStatus::Interrupted);
    let run = row.run.expect("a run");
    assert_eq!(run.status, RunStatus::Interrupted);
    assert!(
        !run.outcome_unknown,
        "a daemon that owns no process cannot keep the thread closed"
    );
}

#[test]
fn a_run_that_finished_is_left_as_it_was() {
    let dir = TempDir::new("recover-done");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START,
            vec![EventBody::ThreadUpsert {
                thread: Box::new(ThreadShell {
                    status: ThreadStatus::Completed,
                    run: Some(Run {
                        id: "t-1-r1".to_owned(),
                        thread_id: THREAD.to_owned(),
                        status: RunStatus::Completed,
                        requested_at_ms: Some(START),
                        started_at_ms: Some(START),
                        completed_at_ms: Some(START + 1),
                        outcome_unknown: false,
                    }),
                    ..shell(START)
                }),
            }],
        ))
        .expect("append");
    drop(store);

    let store = dir.open();
    let published = store.recover(START + 100).expect("recover");
    assert!(published.is_empty(), "nothing was left mid-flight");
    let row = store.thread(THREAD).expect("read").expect("row");
    assert_eq!(row.status, ThreadStatus::Completed);
    assert_eq!(store.newest_seq().expect("newest").get(), 2);
}

#[test]
fn recovery_is_idempotent() {
    let dir = TempDir::new("recover-twice");
    let store = dir.open();
    open_thread(&store, START);
    running_thread(&store, RunStatus::Waiting);
    store.recover(START + 100).expect("first recovery");
    let after_first = store.newest_seq().expect("newest");
    let second = store.recover(START + 200).expect("second recovery");
    assert!(
        second.is_empty(),
        "the run is already marked, so nothing to do"
    );
    assert_eq!(store.newest_seq().expect("newest"), after_first);
}

/* ------------------------------------------------------------------ queues ---- */

#[test]
fn a_queue_round_trips_and_an_empty_one_is_still_an_answer() {
    let dir = TempDir::new("queue");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START,
            vec![EventBody::QueueReplace {
                queue: Queue {
                    thread_id: THREAD.to_owned(),
                    steering: vec![
                        QueuedPrompt {
                            id: "q-1".to_owned(),
                            text: "one".to_owned(),
                            prompt_text: "one".to_owned(),
                            files: Vec::new(),
                        },
                        QueuedPrompt {
                            id: "q-2".to_owned(),
                            text: "two".to_owned(),
                            prompt_text: "two".to_owned(),
                            files: Vec::new(),
                        },
                    ],
                    follow_up: vec![QueuedPrompt {
                        id: "q-3".to_owned(),
                        text: "three".to_owned(),
                        prompt_text: "three".to_owned(),
                        files: Vec::new(),
                    }],
                    through_seq: Seq::ZERO,
                },
            }],
        ))
        .expect("append");

    let queue = store.queue(THREAD).expect("queue").expect("a queue");
    assert_eq!(queue.steering.len(), 2);
    assert_eq!(queue.follow_up[0].text, "three");

    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::QueueReplace {
                queue: Queue {
                    thread_id: THREAD.to_owned(),
                    steering: Vec::new(),
                    follow_up: Vec::new(),
                    through_seq: Seq::ZERO,
                },
            }],
        ))
        .expect("append");
    let queue = store.queue(THREAD).expect("queue").expect("still a queue");
    assert!(queue.steering.is_empty() && queue.follow_up.is_empty());
    assert_eq!(queue.through_seq.get(), 3);
}

/* ----------------------------------------------------------------- dialogs ---- */

/// A question lives inside the runtime row, so the store's job is only to carry
/// it: a client that reconnects mid-question reads the same words Pi asked, and
/// answering replaces the row rather than touching a table of its own.
fn asked_from(store: &Store) -> Dialog {
    let runtime = store.runtime(THREAD).expect("store").expect("a runtime");
    assert_eq!(runtime.state, RuntimeState::Waiting);
    runtime.dialog.expect("the question survived the row")
}

#[test]
fn a_dialog_round_trips_with_the_runtime_that_asked_it() {
    let dir = TempDir::new("dialog");
    let store = dir.open();
    open_thread(&store, START);

    store
        .append(Append::new(
            THREAD,
            START,
            vec![EventBody::RuntimeUpsert {
                runtime: Box::new(Runtime {
                    id: "t-1-rt".to_owned(),
                    thread_id: THREAD.to_owned(),
                    state: RuntimeState::Waiting,
                    epoch: Some("epoch-1".to_owned()),
                    started_at_ms: Some(START),
                    last_error: None,
                    dialog: Some(Dialog {
                        id: "dlg-1".to_owned(),
                        kind: DialogKind::Select,
                        title: Some("Allow dangerous command?".to_owned()),
                        message: None,
                        placeholder: None,
                        prefill: None,
                        options: vec!["Allow".to_owned(), "Block".to_owned()],
                        questions: Vec::new(),
                        timeout_ms: Some(10_000),
                        asked_at_ms: START,
                    }),
                    through_seq: Seq::ZERO,
                }),
            }],
        ))
        .expect("append the question");

    let dialog = asked_from(&store);
    assert_eq!(dialog.id, "dlg-1");
    assert_eq!(dialog.kind, DialogKind::Select);
    assert_eq!(dialog.title.as_deref(), Some("Allow dangerous command?"));
    assert_eq!(dialog.options, vec!["Allow".to_owned(), "Block".to_owned()]);
    assert_eq!(dialog.timeout_ms, Some(10_000));
    assert_eq!(dialog.asked_at_ms, START);

    // A reopened store reads the same question, which is what a snapshot for a
    // client that reconnects mid-question is built from.
    drop(store);
    let store = dir.open();
    let dialog = asked_from(&store);
    assert_eq!(dialog.id, "dlg-1");
    assert_eq!(dialog.message, None);
    assert_eq!(dialog.prefill, None);

    // Answering is the same row with the question gone.
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::RuntimeUpsert {
                runtime: Box::new(Runtime {
                    id: "t-1-rt".to_owned(),
                    thread_id: THREAD.to_owned(),
                    state: RuntimeState::Running,
                    epoch: Some("epoch-1".to_owned()),
                    started_at_ms: Some(START),
                    last_error: None,
                    dialog: None,
                    through_seq: Seq::ZERO,
                }),
            }],
        ))
        .expect("append the answer");
    let runtime = store.runtime(THREAD).expect("store").expect("a runtime");
    assert_eq!(runtime.state, RuntimeState::Running);
    assert!(runtime.dialog.is_none(), "the question outlived the answer");
    assert_eq!(runtime.through_seq.get(), 3);
}

/// A setup is one row per thread, replaced at every stage change, so a client
/// that subscribes in the middle of a checkout can be handed the stage it missed.
#[test]
fn a_worktree_setup_is_replaced_and_reaches_the_snapshot() {
    let dir = TempDir::new("setup");
    let store = dir.open();
    open_thread(&store, START);
    assert!(store.setup(THREAD).expect("no setup yet").is_none());

    let mut running = WorktreeSetup {
        thread_id: THREAD.to_owned(),
        sequence: 1,
        phase: SetupPhase::Running,
        started_at_ms: START,
        ended_at_ms: None,
        branch: "feature/login".to_owned(),
        base_ref: "main".to_owned(),
        worktree_path: None,
        stages: vec![
            SetupStage {
                id: "fetch".to_owned(),
                status: SetupStageStatus::Skipped,
                detail: None,
            },
            SetupStage {
                id: "checkout".to_owned(),
                status: SetupStageStatus::Running,
                detail: None,
            },
            SetupStage {
                id: "agent".to_owned(),
                status: SetupStageStatus::Pending,
                detail: None,
            },
        ],
        error: None,
        through_seq: Seq::ZERO,
    };
    store
        .append(Append::new(
            THREAD,
            START,
            vec![EventBody::WorktreeSetup {
                setup: running.clone(),
            }],
        ))
        .expect("append");

    let setup = store
        .setup(THREAD)
        .expect("setup")
        .expect("a running setup");
    running.through_seq = Seq::new(2).expect("the position the store stamped");
    assert_eq!(
        setup, running,
        "the whole snapshot survives, stages and all"
    );
    assert_eq!(
        setup.through_seq.get(),
        2,
        "the store stamps its own position"
    );

    // The next stage change replaces the row rather than adding one.
    store
        .append(Append::new(
            THREAD,
            START + 1,
            vec![EventBody::WorktreeSetup {
                setup: WorktreeSetup {
                    phase: SetupPhase::Done,
                    ended_at_ms: Some(START + 1),
                    worktree_path: Some("/tmp/worktrees/login".to_owned()),
                    stages: vec![
                        SetupStage {
                            id: "fetch".to_owned(),
                            status: SetupStageStatus::Skipped,
                            detail: None,
                        },
                        SetupStage {
                            id: "checkout".to_owned(),
                            status: SetupStageStatus::Done,
                            detail: None,
                        },
                        SetupStage {
                            id: "agent".to_owned(),
                            status: SetupStageStatus::Done,
                            detail: None,
                        },
                    ],
                    ..running
                },
            }],
        ))
        .expect("append");

    let setup = store
        .setup(THREAD)
        .expect("setup")
        .expect("a finished setup");
    assert_eq!(setup.phase, SetupPhase::Done);
    assert_eq!(setup.ended_at_ms, Some(START + 1));
    assert_eq!(
        setup.worktree_path.as_deref(),
        Some("/tmp/worktrees/login"),
        "the checkout a client would open"
    );
    assert_eq!(setup.through_seq.get(), 3);

    let snapshot = store
        .snapshot(
            "sub-1",
            &Scope::Thread {
                thread_id: THREAD.to_owned(),
            },
        )
        .expect("snapshot");
    assert_eq!(
        snapshot.setup.expect("a thread snapshot carries the setup"),
        setup,
        "joining late still answers how far the checkout got"
    );
    // A shell scope has no setup of its own; it belongs to one thread.
    let shell = store
        .snapshot("sub-2", &Scope::Shell { project_id: None })
        .expect("shell snapshot");
    assert!(shell.setup.is_none());
}

/* ------------------------------------------------------------------ misc ---- */

#[test]
fn a_row_keeps_what_a_page_needs_without_reading_the_transcript() {
    let dir = TempDir::new("denormalised");
    let store = dir.open();
    open_thread(&store, START);
    store
        .append(Append::new(
            THREAD,
            START,
            vec![
                EventBody::MessageUpsert {
                    message: Message {
                        intent: Some(PromptIntent::TurnStart),
                        role: MessageRole::User,
                        ..message(
                            "m-1",
                            "List the files and count them, all of them, in the end",
                            START,
                        )
                    },
                },
                EventBody::ThreadUpsert {
                    thread: Box::new(ThreadShell {
                        model: Some(Model {
                            provider: "codex".to_owned(),
                            id: "gpt".to_owned(),
                            name: "GPT".to_owned(),
                        }),
                        thinking_level: Some("high".to_owned()),
                        latest_message: Some(LatestMessage {
                            id: "m-1".to_owned(),
                            role: MessageRole::User,
                            text: "List the files and count them…".to_owned(),
                            at_ms: Some(START),
                        }),
                        message_count: 1,
                        ..shell(START)
                    }),
                },
            ],
        ))
        .expect("append");

    let row = store.thread_page(page(10)).expect("page").items.remove(0);
    assert_eq!(row.model.expect("model").id, "gpt");
    assert_eq!(row.thinking_level.as_deref(), Some("high"));
    assert_eq!(
        row.latest_message.expect("preview").text,
        "List the files and count them…"
    );
    assert_eq!(row.message_count, 1);
    assert_eq!(
        store.message("m-1").expect("read").expect("row").intent,
        Some(PromptIntent::TurnStart)
    );
}

#[test]
fn a_pinned_thread_pages_ahead_of_a_recently_touched_one() {
    let dir = TempDir::new("pinned");
    let store = dir.open();
    for (id, pinned) in [("t-old", true), ("t-new", false)] {
        store
            .append(Append::new(
                id,
                START,
                vec![EventBody::ThreadUpsert {
                    thread: Box::new(ThreadShell {
                        id: id.to_owned(),
                        pinned_at_ms: if pinned { Some(START) } else { None },
                        updated_at_ms: if pinned { START } else { START + 100 },
                        ..shell(START)
                    }),
                }],
            ))
            .expect("append");
    }
    let page = store.thread_page(page(10)).expect("page");
    assert_eq!(
        page.items
            .iter()
            .map(|row| row.id.as_str())
            .collect::<Vec<&str>>(),
        vec!["t-old", "t-new"],
        "pinned first, then most recently touched"
    );
}

/// Reads a query's plan straight from the file, which also proves a second
/// connection can read while the store's writer thread is open.
fn plan(state_dir: &Path, sql: &str) -> String {
    let connection =
        rusqlite::Connection::open(state_dir.join("store.db")).expect("open for the plan");
    let mut statement = connection
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("plan");
    let rows = statement
        .query_map([], |row| row.get::<_, String>(3))
        .expect("rows");
    rows.collect::<Result<Vec<String>, _>>()
        .expect("plan detail")
        .join("\n")
}

/* ------------------------------------------------------------- id counters ---- */

#[test]
fn id_counters_survive_a_reopen_and_never_go_backwards() {
    let dir = TempDir::new("counters");
    let store = dir.open();
    open_thread(&store, START);
    assert_eq!(
        store.thread_counters(THREAD).expect("counters"),
        IdCounters {
            next_message: 0,
            next_run: 0
        }
    );

    store
        .append(
            Append::new(
                THREAD,
                START + 1,
                vec![EventBody::MessageUpsert {
                    message: message("t-1-m1", "first", START + 1),
                }],
            )
            .with_counters(IdCounters {
                next_message: 1,
                next_run: 1,
            }),
        )
        .expect("append with counters");
    assert_eq!(
        store.thread_counters(THREAD).expect("counters"),
        IdCounters {
            next_message: 1,
            next_run: 1
        }
    );

    // A caller reporting a lower value must not send the counters backwards, which
    // is how an id would be minted twice.
    store
        .append(
            Append::new(THREAD, START + 2, Vec::new()).with_counters(IdCounters {
                next_message: 0,
                next_run: 0,
            }),
        )
        .expect("append");
    assert_eq!(
        store.thread_counters(THREAD).expect("counters"),
        IdCounters {
            next_message: 1,
            next_run: 1
        }
    );

    let reopened = dir.open();
    assert_eq!(
        reopened.thread_counters(THREAD).expect("counters"),
        IdCounters {
            next_message: 1,
            next_run: 1
        }
    );
}

#[test]
fn an_action_whose_outcome_is_unknown_cannot_be_resent_under_the_same_id() {
    let dir = TempDir::new("unknown");
    let store = dir.open();

    let payload = json!({ "threadId": THREAD, "text": "ship it" });
    let claimed = store
        .claim_command("cmd-unknown", "pi.send", Some(THREAD), &payload, START)
        .expect("claim");
    assert!(matches!(claimed, Claim::Claimed(_)));

    // Pi never answered. Recording that as a failure would be a lie: the prompt
    // may well have reached Pi.
    let receipt = store
        .mark_command_unknown("cmd-unknown", "Pi did not answer", START + 1)
        .expect("mark unknown");
    assert_eq!(receipt.state, ReceiptState::Unknown);

    let again = store
        .claim_command("cmd-unknown", "pi.send", Some(THREAD), &payload, START + 2)
        .expect("second claim");
    match again {
        Claim::Seen(Replay::OutcomeUnknown) => {}
        other => panic!("an unknown outcome must not be replayed or re-run: {other:?}"),
    }

    // And an action that already has a real outcome is not rewritten to unknown.
    store
        .claim_command("cmd-done", "pi.abort", Some(THREAD), &payload, START)
        .expect("claim");
    store
        .finish_command(
            "cmd-done",
            &nexo_proto::envelope::Response::ok("cmd-done", json!({})),
            START + 1,
        )
        .expect("finish");
    assert!(
        store
            .mark_command_unknown("cmd-done", "too late", START + 2)
            .is_err(),
        "an established outcome is not overwritten"
    );
}

#[test]
fn one_source_record_may_speak_about_several_entities() {
    let dir = TempDir::new("multi");
    let store = dir.open();
    open_thread(&store, START);

    // `agent_start` produces a run, a thread and a runtime row from one Pi record.
    // They share a source pair, and all three must be kept.
    let runtime = Runtime {
        id: "t-1-rt".to_owned(),
        thread_id: THREAD.to_owned(),
        state: RuntimeState::Running,
        epoch: Some("9001-1".to_owned()),
        started_at_ms: Some(START),
        last_error: None,
        dialog: None,
        through_seq: Seq::ZERO,
    };
    let run = Run {
        id: "t-1-r1".to_owned(),
        thread_id: THREAD.to_owned(),
        status: RunStatus::Running,
        requested_at_ms: Some(START),
        started_at_ms: Some(START),
        completed_at_ms: None,
        outcome_unknown: false,
    };
    let appended = store
        .append(
            Append::new(
                THREAD,
                START + 1,
                vec![
                    EventBody::RunUpsert { run: run.clone() },
                    EventBody::ThreadUpsert {
                        thread: Box::new(shell(START + 1)),
                    },
                    EventBody::RuntimeUpsert {
                        runtime: Box::new(runtime.clone()),
                    },
                ],
            )
            .from_pi("9001-1", 3),
        )
        .expect("one record, three events");
    assert_eq!(appended.events.len(), 3);
    assert_eq!(
        appended.events[0].epoch_seq,
        Some(Seq::new(3).expect("seq"))
    );

    // The same record read again is still recognised as a duplicate, even though
    // the first reading left three rows behind.
    let again = store
        .append(
            Append::new(
                THREAD,
                START + 2,
                vec![EventBody::RuntimeUpsert {
                    runtime: Box::new(runtime),
                }],
            )
            .from_pi("9001-1", 3),
        )
        .expect("the repeat is refused quietly");
    assert!(again.duplicate);
    assert!(again.events.is_empty());
    assert_eq!(
        store.newest_seq().expect("newest"),
        appended.events[2].seq,
        "the repeat moved nothing"
    );
}

#[test]
fn terminal_receipts_strip_payload_and_match_by_canonical_sha256_fingerprint() {
    let dir = TempDir::new("receipt-strip-payload");
    let store = dir.open();
    open_thread(&store, START);

    let payload = json!({"threadId": THREAD, "text": "hello", "meta": {"b": 2, "a": 1}});
    let reordered = json!({"meta": {"a": 1, "b": 2}, "text": "hello", "threadId": THREAD});
    let different = json!({"threadId": THREAD, "text": "changed", "meta": {"a": 1, "b": 2}});

    store
        .claim_command("cmd-strip-ok", "pi.send", Some(THREAD), &payload, START)
        .expect("claim");
    store
        .finish_command(
            "cmd-strip-ok",
            &nexo_proto::envelope::Response::ok("cmd-strip-ok", json!({"ok": true})),
            START + 1,
        )
        .expect("finish");

    let conn = rusqlite::Connection::open(store.path()).expect("open db");
    let (stored_payload, fingerprint): (Option<String>, String) = conn
        .query_row(
            "SELECT payload_json, fingerprint FROM command_receipts WHERE command_id = 'cmd-strip-ok'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("read receipt row");
    assert!(stored_payload.is_none(), "terminal payload_json should be NULL");
    assert_eq!(fingerprint.len(), 64, "fingerprint should be SHA-256 hex");

    assert!(matches!(
        store
            .claim_command("cmd-strip-ok", "pi.send", Some(THREAD), &reordered, START + 2)
            .expect("replay"),
        Claim::Seen(Replay::Replay(_))
    ));
    assert_eq!(
        store
            .claim_command("cmd-strip-ok", "pi.send", Some(THREAD), &different, START + 3)
            .expect("conflict"),
        Claim::Seen(Replay::Conflict)
    );

    store
        .claim_command("cmd-strip-unknown", "pi.send", Some(THREAD), &payload, START + 4)
        .expect("claim unknown");
    store
        .mark_command_unknown("cmd-strip-unknown", "lost", START + 5)
        .expect("mark unknown");
    let unknown_payload: Option<String> = conn
        .query_row(
            "SELECT payload_json FROM command_receipts WHERE command_id = 'cmd-strip-unknown'",
            [],
            |row| row.get(0),
        )
        .expect("read unknown payload");
    assert!(unknown_payload.is_none(), "unknown payload_json should be NULL");
    assert_eq!(
        store
            .claim_command("cmd-strip-unknown", "pi.send", Some(THREAD), &reordered, START + 6)
            .expect("replay unknown"),
        Claim::Seen(Replay::OutcomeUnknown)
    );
    assert_eq!(
        store
            .claim_command("cmd-strip-unknown", "pi.send", Some(THREAD), &different, START + 7)
            .expect("conflict unknown"),
        Claim::Seen(Replay::Conflict)
    );
}

#[test]
fn receipt_pruning_keeps_recent_500_and_in_flight_receipts() {
    let dir = TempDir::new("receipt-prune");
    let store = dir.open();
    let day_ms = 24 * 60 * 60 * 1_000;
    let old_base = START;

    // 520 old terminal receipts (all older than 7 days relative to prune_now)
    let conn = rusqlite::Connection::open(store.path()).expect("open db");
    for i in 0..520_i64 {
        conn.execute(
            "INSERT INTO command_receipts(command_id, thread_id, method, state, fingerprint, \
                 payload_json, response_json, created_at_ms, updated_at_ms) \
             VALUES(?1, NULL, 'pi.send', 'completed', ?2, NULL, '{}', ?3, ?3)",
            rusqlite::params![format!("old-{i:04}"), format!("{i:064x}"), old_base + i],
        )
        .expect("insert old receipt");
    }
    // 1 old in-flight receipt that must never be pruned
    conn.execute(
        "INSERT INTO command_receipts(command_id, thread_id, method, state, fingerprint, \
             payload_json, response_json, created_at_ms, updated_at_ms) \
         VALUES('inflight-old', NULL, 'pi.send', 'dispatching', 'abc', '{}', NULL, ?1, ?1)",
        rusqlite::params![old_base],
    )
    .expect("insert inflight receipt");
    drop(conn);

    let prune_now = old_base + 10 * day_ms;
    assert!(store.prune_replay_page(prune_now).expect("prune"));
    assert!(!store.prune_replay_page(prune_now).expect("second prune is noop"));

    let conn = rusqlite::Connection::open(store.path()).expect("open db");
    let terminal_left: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM command_receipts WHERE state IN ('completed', 'failed', 'unknown')",
            [],
            |row| row.get(0),
        )
        .expect("count terminal");
    assert_eq!(terminal_left, 500);
    let inflight_left: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM command_receipts WHERE command_id = 'inflight-old'",
            [],
            |row| row.get(0),
        )
        .expect("count inflight");
    assert_eq!(inflight_left, 1);
}

#[test]
fn hydrate_threads_and_other_thread_on_worktree_return_expected_rows() {
    let dir = TempDir::new("hydrate-and-worktree");
    let store = dir.open();
    open_thread(&store, START);

    let mut second = shell(START + 10);
    second.id = "t-2".to_owned();
    second.worktree_path = Some("/wt/shared".to_owned());
    let run = Run {
        id: "t-2-r1".to_owned(),
        thread_id: "t-2".to_owned(),
        status: RunStatus::Running,
        requested_at_ms: Some(START + 10),
        started_at_ms: Some(START + 10),
        completed_at_ms: None,
        outcome_unknown: false,
    };
    second.run = Some(run.clone());
    let usage = nexo_proto::entities::Usage {
        thread_id: "t-2".to_owned(),
        context_used: Some(120),
        context_size: Some(2000),
        input_tokens: Some(100),
        output_tokens: Some(20),
        cache_read_tokens: Some(0),
        cache_write_tokens: Some(0),
        through_seq: Seq::ZERO,
    };
    store
        .append(
            Append::new(
                "t-2",
                START + 10,
                vec![
                    EventBody::RunUpsert { run },
                    EventBody::ThreadUpsert {
                        thread: Box::new(second),
                    },
                    EventBody::UsageReplace { usage },
                ],
            )
            .with_counters(IdCounters {
                next_message: 7,
                next_run: 3,
            }),
        )
        .expect("append second");

    let mut deleted = shell(START + 20);
    deleted.id = "t-deleted".to_owned();
    deleted.worktree_path = Some("/wt/shared".to_owned());
    deleted.deleted_at_ms = Some(START + 21);
    store
        .append(Append::new(
            "t-deleted",
            START + 20,
            vec![EventBody::ThreadUpsert {
                thread: Box::new(deleted),
            }],
        ))
        .expect("append deleted");

    let hydrated = store.hydrate_threads().expect("hydrate");
    assert_eq!(hydrated.len(), 2);
    let (t2, counters, t2_usage) = hydrated
        .iter()
        .find(|(t, _, _)| t.id == "t-2")
        .expect("t-2 hydrated");
    assert_eq!(t2.run.as_ref().map(|r| r.id.as_str()), Some("t-2-r1"));
    assert_eq!(counters.next_message, 7);
    assert_eq!(counters.next_run, 3);
    assert_eq!(t2_usage.as_ref().and_then(|u| u.context_used), Some(120));

    let (_, _, t1_usage) = hydrated
        .iter()
        .find(|(t, _, _)| t.id == THREAD)
        .expect("t-1 hydrated");
    assert!(t1_usage.is_none());

    assert_eq!(
        store
            .other_thread_on_worktree("t-2", "/wt/shared")
            .expect("check self only"),
        None,
        "deleted threads must not block worktree removal"
    );
    assert_eq!(
        store
            .other_thread_on_worktree(THREAD, "/wt/shared")
            .expect("check other"),
        Some("t-2".to_owned())
    );
}

#[test]
fn recover_clears_received_command_receipts_so_open_commands_does_not_stick() {
    let dir = TempDir::new("recover-received");
    let store = dir.open();
    store
        .append(Append::new(
            THREAD,
            START,
            vec![EventBody::ThreadUpsert {
                thread: Box::new(shell(START)),
            }],
        ))
        .expect("append thread");

    // Simulate a daemon crash between `claim_command` (state='received') and
    // `dispatch_command` (state='dispatching').
    store
        .claim_command(
            "cmd-crashed-before-dispatch",
            "threads.submit",
            Some(THREAD),
            &json!({ "threadId": THREAD }),
            START + 1,
        )
        .expect("claim");
    assert_eq!(store.open_commands(THREAD).expect("open before recover"), 1);

    store.recover(START + 100).expect("recover");
    assert_eq!(
        store.open_commands(THREAD).expect("open after recover"),
        0,
        "an orphaned received receipt must not permanently lock the thread"
    );
}

#[cfg(unix)]
#[test]
fn other_thread_on_worktree_matches_symlink_aliases() {
    use std::os::unix::fs::symlink;

    let dir = TempDir::new("wt-symlink");
    let real_wt = dir.path().join("real-wt");
    let alias_wt = dir.path().join("alias-wt");
    std::fs::create_dir_all(&real_wt).expect("mkdir");
    symlink(&real_wt, &alias_wt).expect("symlink");

    let store = dir.open();
    let mut t1 = shell(START);
    t1.worktree_path = Some(real_wt.to_string_lossy().into_owned());
    let mut t2 = shell(START + 1);
    t2.id = "t-2".to_owned();
    t2.worktree_path = Some(alias_wt.to_string_lossy().into_owned());
    store
        .append(Append::new(
            THREAD,
            START,
            vec![EventBody::ThreadUpsert {
                thread: Box::new(t1),
            }],
        ))
        .expect("append t1");
    store
        .append(Append::new(
            "t-2",
            START + 1,
            vec![EventBody::ThreadUpsert {
                thread: Box::new(t2),
            }],
        ))
        .expect("append t2");

    assert_eq!(
        store
            .other_thread_on_worktree(THREAD, &real_wt.to_string_lossy())
            .expect("canonical match"),
        Some("t-2".to_owned())
    );
}
