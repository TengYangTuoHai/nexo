//! T5's acceptance tests: a real daemon on a loopback port, a real WebSocket
//! client, real processes.
//!
//! The daemon runs in-process — same sockets, same HTTP, same framing, same
//! store — because the interesting assertions are about what a client *sees* and
//! what a slow client does to everyone else. A subprocess would make those
//! assertions second-hand.
//!
//! The WebSocket client is `tungstenite`, not our own framing code: a bug in the
//! server's framing has to be caught by an implementation that was not written
//! alongside it.

#[path = "harness/mod.rs"]
mod harness;

use harness::{
    Client, Harness, START, expect, fake_pi_path, http_status, message, request, shell, ticket,
    wait_until,
};
use base64::Engine;
use nexo_core::testkit::{Scratch, fake_pi};
use nexo_daemon::serve::{self, Config};
use nexo_proto::envelope::{ClientFrame, Hello, ServerFrame};
use nexo_proto::events::EventBody;
use nexo_proto::methods::Method;
use nexo_proto::subscribe::{Scope, Subscribe};
use nexo_proto::{MAX_FRAME_BYTES, MAX_PENDING_UPDATES, PROTOCOL_VERSION};
use nexo_store::Append;
use serde_json::{Value, json};
use std::io::Write;
use std::net::TcpListener;
use std::time::{Duration, Instant};
use tungstenite::protocol::Message;

/* ------------------------------------------------------------------- tests ---- */

#[test]
fn two_windows_may_use_the_same_subscription_id_without_stealing_updates() {
    let harness = Harness::new("window-subscriptions");
    let mut first = harness.client();
    let mut second = harness.client();
    for client in [&mut first, &mut second] {
        client.subscribe("s-shell", Scope::Shell { project_id: None }, None);
        expect(client, &|frame| {
            matches!(frame, ServerFrame::Synchronized { .. })
        });
        client.set_timeout(Duration::from_millis(500));
    }
    let count = harness.daemon.hub.subscription_count();
    harness.open_thread("t-both");
    let first_event = first.read();
    let second_event = second.read();

    // Unsubscribing one window must leave the other registration alive.
    first.send(&ClientFrame::Unsubscribe {
        subscription_id: "s-shell".to_owned(),
    });
    first.ping();
    expect(&mut first, &|frame| {
        matches!(frame, ServerFrame::Pong { .. })
    });
    harness.open_thread("t-second");
    let remaining_event = second.read();
    drop(first);
    drop(second);
    harness.shutdown();

    assert_eq!(count, 2, "subscription ids are local to each connection");
    for frame in [first_event, second_event] {
        assert!(
            matches!(frame, Some(ServerFrame::Update { update }) if update.events[0].thread_id == "t-both")
        );
    }
    assert!(
        matches!(remaining_event, Some(ServerFrame::Update { update }) if update.events[0].thread_id == "t-second")
    );
}

#[test]
fn replacing_and_closing_a_subscription_releases_its_hub_registration() {
    let harness = Harness::new("subscription-cleanup");
    let mut client = harness.client();
    for _ in 0..3 {
        client.subscribe(
            "s-thread",
            Scope::Thread {
                thread_id: "t-1".to_owned(),
            },
            None,
        );
        expect(&mut client, &|frame| {
            matches!(frame, ServerFrame::Synchronized { .. })
        });
        assert_eq!(harness.daemon.hub.subscription_count(), 1);
    }
    drop(client);
    let deadline = Instant::now() + Duration::from_secs(2);
    while harness.daemon.hub.subscription_count() != 0 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    let remaining = harness.daemon.hub.subscription_count();
    harness.shutdown();
    assert_eq!(
        remaining, 0,
        "disconnect must release the last subscription"
    );
}

#[test]
fn readiness_is_answered_only_to_a_bearer_token() {
    let harness = Harness::new("readiness");
    let token = std::fs::read_to_string(harness.state_dir().join("token"))
        .expect("token")
        .trim()
        .to_owned();

    let (anonymous, _) = http_status(&harness, "GET", nexo_daemon::httpd::READINESS_PATH, None);
    assert_eq!(anonymous, 401, "loopback is not the same as authorised");

    let (allowed, body) = http_status(
        &harness,
        "GET",
        nexo_daemon::httpd::READINESS_PATH,
        Some(&token),
    );
    assert_eq!(allowed, 200);
    let payload: Value = serde_json::from_str(&body).expect("readiness json");
    assert_eq!(payload["protocolVersion"], PROTOCOL_VERSION);
    assert_eq!(payload["daemonInstanceId"], harness.daemon.instance_id);
    assert_eq!(payload["storeId"], harness.store().store_id());
    harness.shutdown();
}

#[test]
fn a_socket_needs_a_ticket_and_a_ticket_works_once() {
    let harness = Harness::new("ticket");
    let used = ticket(&harness);

    // The first use connects.
    let url = format!("ws://{}/ws?ticket={used}", harness.daemon.endpoint);
    let request = tungstenite::client::IntoClientRequest::into_client_request(&url).expect("url");
    let (mut socket, _) = tungstenite::connect(request).expect("first use connects");
    let _ = socket.close(None);

    // The same ticket cannot open a second socket.
    let request = tungstenite::client::IntoClientRequest::into_client_request(&url).expect("url");
    let refused = tungstenite::connect(request);
    match refused {
        Err(tungstenite::Error::Http(response)) => {
            assert_eq!(response.status().as_u16(), 401, "a used ticket is refused");
        }
        other => panic!("a replayed ticket must not connect, got {other:?}"),
    }
    harness.shutdown();
}

#[test]
fn a_socket_without_a_ticket_is_refused() {
    let harness = Harness::new("no-ticket");
    let url = format!("ws://{}/ws", harness.daemon.endpoint);
    let request = tungstenite::client::IntoClientRequest::into_client_request(&url).expect("url");
    let outcome = tungstenite::connect(request);
    match outcome {
        Err(tungstenite::Error::Http(response)) => {
            assert_eq!(response.status().as_u16(), 401, "no ticket, no socket");
        }
        other => panic!("a socket without a ticket must be refused, got {other:?}"),
    }
    harness.shutdown();
}

#[test]
fn a_protocol_this_daemon_does_not_serve_is_refused_with_a_frame() {
    let harness = Harness::new("version");
    let mut client = harness.client_without_hello();
    client.send(&ClientFrame::Hello {
        hello: Hello {
            protocol_version: PROTOCOL_VERSION + 7,
            client_version: "from the future".to_owned(),
            capabilities: Vec::new(),
        },
    });
    let frame = client.read().expect("a refusal, not silence");
    match frame {
        ServerFrame::VersionUnsupported { error } => {
            assert_eq!(
                error.code,
                nexo_proto::error::ErrorCode::ProtocolVersionUnsupported
            );
            assert!(error.message.contains("protocol"), "{}", error.message);
        }
        other => panic!("expected versionUnsupported, got {other:?}"),
    }
    // Nothing else follows on the socket.
    assert!(
        client.read().is_none(),
        "the socket is finished after the refusal"
    );
    harness.shutdown();
}

#[test]
fn a_fresh_subscription_gets_a_snapshot_and_then_is_live() {
    let harness = Harness::new("snapshot");
    harness.open_thread("t-1");
    harness.append_messages("t-1", 3);

    let mut client = harness.client();
    client.subscribe(
        "s-1",
        Scope::Thread {
            thread_id: "t-1".to_owned(),
        },
        None,
    );

    let snapshot = client.read().expect("snapshot");
    let snapshot = match snapshot {
        ServerFrame::Snapshot { snapshot } => snapshot,
        other => panic!("expected a snapshot, got {other:?}"),
    };
    assert_eq!(
        snapshot
            .transcript
            .as_ref()
            .expect("transcript")
            .messages
            .len(),
        3
    );
    assert_eq!(
        snapshot.through_seq.get(),
        4,
        "one shell row and three messages"
    );

    let done = client.read().expect("synchronized");
    match done {
        ServerFrame::Synchronized { synchronized } => {
            assert_eq!(synchronized.through_seq, snapshot.through_seq);
            assert_eq!(synchronized.store_id, harness.store().store_id());
        }
        other => panic!("expected synchronized, got {other:?}"),
    }

    // Live from here.
    harness.append_range("t-1", 4, 5);
    let event = client.until(&|frame| matches!(frame, ServerFrame::Update { .. }));
    assert!(
        event.is_some(),
        "a commit after synchronized arrives unprompted"
    );
    harness.shutdown();
}

#[test]
fn a_shell_subscriber_learns_which_threads_are_waiting_on_a_person() {
    let harness = Harness::new("shell-runtimes");
    harness.open_thread("t-1");
    let runtime = |dialog: Option<nexo_proto::entities::Dialog>| nexo_proto::entities::Runtime {
        id: "t-1-rt".to_owned(),
        thread_id: "t-1".to_owned(),
        state: nexo_proto::entities::RuntimeState::Waiting,
        epoch: Some("epoch-1".to_owned()),
        started_at_ms: Some(START),
        last_error: None,
        dialog,
        through_seq: nexo_proto::seq::Seq::ZERO,
    };
    let question = nexo_proto::entities::Dialog {
        id: "dlg-1".to_owned(),
        kind: nexo_proto::entities::DialogKind::Confirm,
        title: Some("Run it?".to_owned()),
        message: None,
        placeholder: None,
        prefill: None,
        options: Vec::new(),
        questions: Vec::new(),
        timeout_ms: None,
        asked_at_ms: START + 1,
    };
    harness
        .store()
        .append(Append::new(
            "t-1",
            START + 1,
            vec![EventBody::RuntimeUpsert {
                runtime: Box::new(runtime(Some(question))),
            }],
        ))
        .expect("append the question");

    let mut client = harness.client();
    client.subscribe("s-shell", Scope::Shell { project_id: None }, None);
    let snapshot = match client.read().expect("snapshot") {
        ServerFrame::Snapshot { snapshot } => snapshot,
        other => panic!("expected a snapshot, got {other:?}"),
    };
    expect(&mut client, &|frame| {
        matches!(frame, ServerFrame::Synchronized { .. })
    });
    assert!(snapshot.runtime.is_none());
    assert_eq!(snapshot.runtimes.len(), 1);
    assert_eq!(
        snapshot.runtimes[0]
            .dialog
            .as_ref()
            .expect("question")
            .id,
        "dlg-1"
    );

    // The answer arrives live on the same shell subscription, without the window
    // ever opening the thread.
    harness
        .store()
        .append(Append::new(
            "t-1",
            START + 2,
            vec![EventBody::RuntimeUpsert {
                runtime: Box::new(runtime(None)),
            }],
        ))
        .expect("append the answer");
    let answered = client.until(&|frame| {
        matches!(
            frame,
            ServerFrame::Update { update } if update.events.iter().any(|event| matches!(
                &event.body,
                EventBody::RuntimeUpsert { runtime } if runtime.dialog.is_none()
            ))
        )
    });
    assert!(answered.is_some(), "a shell subscriber hears the answer");
    harness.shutdown();
}

#[test]
fn a_reconnect_with_a_cursor_gets_the_events_it_missed() {
    let harness = Harness::new("resume");
    harness.open_thread("t-1");
    harness.append_messages("t-1", 5);

    let mut client = harness.client();
    // The client holds everything up to sequence 3.
    client.subscribe(
        "s-1",
        Scope::Thread {
            thread_id: "t-1".to_owned(),
        },
        Some(3),
    );

    let through = harness.store().newest_seq().unwrap();
    let replay = client.read().expect("replay");
    match replay {
        ServerFrame::Replay { replay } => {
            assert_eq!(
                replay.from_seq.get(),
                3,
                "the exclusive cursor the client supplied"
            );
            assert_eq!(replay.through_seq, through);
            // The thread has six events: one shell row and five messages. A
            // cursor at 3 owes 4, 5 and 6.
            assert_eq!(replay.events.len(), 3, "sequences 4, 5 and 6");
            assert!(!replay.truncated);
        }
        other => panic!("expected a replay, got {other:?}"),
    }
    assert!(
        client
            .until(&|frame| matches!(frame, ServerFrame::Synchronized { .. }))
            .is_some()
    );
    harness.shutdown();
}

#[test]
fn cursor_zero_is_a_valid_empty_baseline_before_the_first_event() {
    let harness = Harness::new("cursor-zero");
    harness.open_thread("t-1");
    harness.append_messages("t-1", 3);
    let mut client = harness.client();
    client.subscribe(
        "s-1",
        Scope::Thread {
            thread_id: "t-1".to_owned(),
        },
        Some(0),
    );
    assert!(
        matches!(client.read(), Some(ServerFrame::Replay { replay }) if replay.events.len() == 4)
    );
    harness.shutdown();
}

#[test]
fn a_cursor_ahead_of_this_store_means_the_store_was_replaced() {
    let harness = Harness::new("store-replaced");
    harness.open_thread("t-1");
    harness.append_messages("t-1", 2);

    let mut client = harness.client();
    client.subscribe(
        "s-1",
        Scope::Thread {
            thread_id: "t-1".to_owned(),
        },
        Some(9_000),
    );
    let frame = client.read().expect("a decision");
    assert!(
        matches!(frame, ServerFrame::Snapshot { .. }),
        "invalid/bounded cursors get one fresh baseline"
    );
    harness.shutdown();
}

#[test]
fn a_gap_wider_than_the_resume_limit_is_told_to_start_again() {
    let harness = Harness::new("gap");
    harness.open_thread("t-1");
    harness.append_messages("t-1", 1_002);

    let mut client = harness.client();
    client.subscribe(
        "s-1",
        Scope::Thread {
            thread_id: "t-1".to_owned(),
        },
        Some(1),
    );
    let frame = client.read().expect("a decision");
    assert!(
        matches!(frame, ServerFrame::Snapshot { .. }),
        "invalid/bounded cursors get one fresh baseline"
    );
    harness.shutdown();
}

#[test]
fn admission_and_initial_state_arrive_before_prompt_ack_and_survive_disconnect() {
    let harness = Harness::new("submit-progress");
    let gate = harness.workspace.join(".hold_prompt");
    std::fs::write(&gate, "").unwrap();
    let payload = json!({"title":"Submitted task", "workspace":harness.workspace, "text":"hello"});
    let mut sender = harness.client();
    let started = Instant::now();
    sender.request("submit-progress", Method::ThreadsSubmit, payload.clone());
    let accepted = match sender.read().expect("admission") {
        ServerFrame::Accepted { accepted } => accepted,
        other => panic!("expected admission before prompt completion: {other:?}"),
    };
    let admitted_in = started.elapsed();
    let receipt = harness.store().receipt("submit-progress").unwrap().unwrap();
    assert_eq!(receipt.state, nexo_proto::receipt::ReceiptState::Dispatching);
    assert_eq!(receipt.thread_id.as_deref(), Some(accepted.thread_id.as_str()));
    assert!(receipt.response.is_none());

    // A follower can hydrate and receive startup state while the first prompt's
    // RPC is deliberately blocked. Starting the fold only after the final
    // response would leave this reader waiting forever.
    let mut follower = harness.client();
    follower.subscribe("submitted", Scope::Thread { thread_id: accepted.thread_id.clone() }, None);
    let mut saw_model = false;
    let mut saw_user = false;
    while !saw_model || !saw_user {
        match follower.read().expect("startup state before final response") {
            ServerFrame::Snapshot { snapshot } => {
                saw_model |= snapshot.threads.items.iter().any(|thread| thread.model.is_some());
                saw_user |= snapshot.transcript.as_ref().is_some_and(|page| page.messages.iter()
                    .any(|message| message.id == accepted.message_id));
            }
            ServerFrame::Update { update } => {
                for event in update.events {
                    match event.body {
                        EventBody::ThreadUpsert { thread } => saw_model |= thread.model.is_some(),
                        EventBody::MessageUpsert { message } => saw_user |= message.id == accepted.message_id,
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    assert_eq!(harness.store().receipt("submit-progress").unwrap().unwrap().state,
        nexo_proto::receipt::ReceiptState::Dispatching);
    drop(sender);
    std::fs::remove_file(&gate).unwrap();
    wait_until(|| harness.store().receipt("submit-progress").unwrap().unwrap().state
        == nexo_proto::receipt::ReceiptState::Completed);
    let completed_in = started.elapsed();
    let mut reconnected = harness.client();
    let replayed = request(&mut reconnected, "submit-progress", Method::ThreadsSubmit, payload);
    assert!(replayed.ok, "{replayed:?}");
    assert_eq!(replayed.data.unwrap()["threadId"], accepted.thread_id);
    let prompts = nexo_core::testkit::asked_in(&harness.workspace).iter()
        .filter(|command| command.as_str() == "prompt").count();
    assert_eq!(prompts, 1, "reconnect must not send an admitted prompt twice");
    println!("submission accepted in {admitted_in:?}; final acknowledgement in {completed_in:?}");
    drop(follower);
    drop(reconnected);
    harness.shutdown();
}

#[test]
fn a_prompt_reaches_pi_and_the_transcript_comes_back_as_events() {
    let harness = Harness::new("live");
    let mut client = harness.client();

    let created = request(
        &mut client,
        "c-1",
        Method::ThreadsCreate,
        json!({
            "title": "a thread",
            "workspace": harness.workspace,
        }),
    );
    assert!(created.ok, "{created:?}");
    let thread_id = created.data.expect("data")["threadId"]
        .as_str()
        .expect("threadId")
        .to_owned();

    client.subscribe(
        "s-1",
        Scope::Thread {
            thread_id: thread_id.clone(),
        },
        None,
    );
    expect(&mut client, &|frame| {
        matches!(frame, ServerFrame::Synchronized { .. })
    });

    let sent = request(
        &mut client,
        "c-2",
        Method::PiSend,
        json!({
            "threadId": thread_id,
            "text": "say hello",
        }),
    );
    assert!(sent.ok, "{sent:?}");

    // The fold turns Pi's records into entity updates; the subscription carries
    // them without the client asking again.
    let mut saw_assistant_text = false;
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline && !saw_assistant_text {
        if let Some(ServerFrame::Update { update }) = client.read()
            && let Some(message) = update.events.iter().find_map(|event| match &event.body {
                EventBody::MessageUpsert { message } => Some(message),
                _ => None,
            })
            && message.role == nexo_proto::entities::MessageRole::Assistant
        {
            saw_assistant_text = true;
        }
    }
    assert!(
        saw_assistant_text,
        "the assistant's reply arrived as an event"
    );

    // And the store holds the same transcript a client would read on reconnect.
    let page = harness
        .store()
        .transcript_page(
            &thread_id,
            nexo_proto::pages::PageRequest {
                cursor: None,
                limit: None,
                max_bytes: None,
            },
        )
        .expect("transcript");
    assert!(
        page.messages
            .iter()
            .any(|message| message.role == nexo_proto::entities::MessageRole::Assistant),
        "the store saw what the client saw"
    );
    harness.shutdown();
}

#[test]
fn a_snapshot_and_the_live_stream_leave_no_hole() {
    let harness = Harness::new("race");
    harness.open_thread("t-1");
    harness.append_range("t-1", 1, 20);

    // Commits keep landing while the subscription is being set up. The snapshot
    // path and the live path must join without losing or repeating a row.
    let store = std::sync::Arc::clone(harness.store());
    let writer = std::thread::spawn(move || {
        for index in 21..=80 {
            store
                .append(Append::new(
                    "t-1",
                    START + index as i64,
                    vec![EventBody::MessageUpsert {
                        message: message("t-1", &format!("t-1-m{index}"), index),
                    }],
                ))
                .expect("append while subscribing");
            std::thread::sleep(Duration::from_millis(2));
        }
    });

    let mut client = harness.client();
    client.subscribe(
        "s-1",
        Scope::Thread {
            thread_id: "t-1".to_owned(),
        },
        None,
    );
    let snapshot = match client.read().expect("snapshot") {
        ServerFrame::Snapshot { snapshot } => snapshot,
        other => panic!("expected a snapshot, got {other:?}"),
    };
    expect(&mut client, &|frame| {
        matches!(frame, ServerFrame::Synchronized { .. })
    });

    writer.join().expect("writer");
    client.set_timeout(Duration::from_millis(1_500));

    let mut seen: Vec<u64> = Vec::new();
    while let Some(frame) = client.read() {
        if let ServerFrame::Update { update } = frame {
            seen.extend(update.events.iter().map(|event| event.seq.get()));
        }
    }
    let newest = harness.store().newest_seq().expect("newest").get();
    let expected: Vec<u64> = (snapshot.through_seq.get() + 1..=newest).collect();
    assert_eq!(
        seen, expected,
        "everything after the snapshot, once each, in order"
    );
    harness.shutdown();
}

#[test]
fn a_slow_subscriber_is_told_to_resync_and_does_not_stop_another_one() {
    let harness = Harness::new("slow");
    harness.open_thread("t-1");

    let mut slow = harness.client();
    slow.subscribe(
        "s-slow",
        Scope::Thread {
            thread_id: "t-1".to_owned(),
        },
        None,
    );
    expect(&mut slow, &|frame| {
        matches!(frame, ServerFrame::Synchronized { .. })
    });

    let mut fast = harness.client();
    fast.subscribe(
        "s-fast",
        Scope::Thread {
            thread_id: "t-1".to_owned(),
        },
        None,
    );
    expect(&mut fast, &|frame| {
        matches!(frame, ServerFrame::Synchronized { .. })
    });

    // Enough commits to overflow both queues while `slow` is not reading.
    harness.append_messages("t-1", MAX_PENDING_UPDATES * 6);

    // The reader that keeps up is unaffected.
    let mut received = 0usize;
    while let Some(ServerFrame::Update { .. }) = fast.read() {
        received += 1;
    }
    assert!(received > 0, "the fast client kept receiving");

    // The one that did not is told, not left with a quietly wrong view.
    let told = slow.until(&|frame| matches!(frame, ServerFrame::ResyncRequired { .. }));
    assert!(
        told.is_some(),
        "a subscriber that fell behind is told to resync"
    );

    // And the daemon is still answering for everyone.
    let pong = request(&mut fast, "c-ping", Method::EnvironmentPing, json!({}));
    assert!(pong.ok, "the daemon is still serving: {pong:?}");
    harness.shutdown();
}

#[test]
fn unsubscribing_stops_the_flow() {
    let harness = Harness::new("unsubscribe");
    harness.open_thread("t-1");

    let mut client = harness.client();
    client.subscribe("s-1", Scope::Shell { project_id: None }, None);
    expect(&mut client, &|frame| {
        matches!(frame, ServerFrame::Synchronized { .. })
    });
    client.send(&ClientFrame::Unsubscribe {
        subscription_id: "s-1".to_owned(),
    });
    wait_until(|| harness.daemon.hub.subscription_count() == 0);

    harness.append_range("t-1", 1, 5);
    assert!(
        client.read().is_none(),
        "a cancelled subscription receives nothing"
    );
    harness.shutdown();
}

#[test]
fn an_app_level_ping_gets_a_pong() {
    let harness = Harness::new("ping");
    let mut client = harness.client();
    client.ping();
    let frame = client.read().expect("pong");
    match frame {
        ServerFrame::Pong { at_ms } => assert_eq!(at_ms, START),
        other => panic!("expected pong, got {other:?}"),
    }
    harness.shutdown();
}

#[test]
fn a_text_message_split_across_a_multibyte_character_decodes() {
    let harness = Harness::new("utf8");
    let mut client = harness.client();

    // One JSON frame, split in the middle of a three-byte character. The daemon
    // must validate the reassembled message, not each fragment.
    let payload = serde_json::to_vec(&ClientFrame::Ping { at_ms: START }).expect("frame");
    // Cut inside the last character's UTF-8 sequence, so no fragment is valid
    // text on its own.
    let split = payload.len() - 2;
    let (first, second) = payload.split_at(split);
    write_raw(&mut client, 0x1, first, false);
    write_raw(&mut client, 0x0, second, true);

    let frame = client.read().expect("pong");
    assert!(matches!(frame, ServerFrame::Pong { .. }), "{frame:?}");
    harness.shutdown();
}

#[test]
fn the_screenshots_a_tool_read_stay_out_of_the_frames_that_list_them() {
    let harness = Harness::new("screenshot-frames");
    let mut client = harness.client();
    harness.open_thread("t-shots");
    /* A tool that reads a screenshot reports its pixels, and they use to travel
     * inside the call's details: every frame that named the call carried a
     * megabyte of base64, so a thread of four of them could not be opened at all
     * (the snapshot was past `MAX_FRAME_BYTES`, the daemon refused it, the socket
     * ended, and the client asked again forever). The bytes belong beside the
     * thread; the frames name them and a window asks for one when it draws it. */
    let mut image = png_header(600, 400);
    image.extend(std::iter::repeat_n(b'x', 2_500_000));
    let encoded = base64::engine::general_purpose::STANDARD.encode(&image);
    for index in 1..=4usize {
        harness
            .store()
            .append(Append::new(
                "t-shots",
                START + index as i64,
                vec![
                    EventBody::MessageUpsert {
                        message: message("t-shots", &format!("t-shots-m{index}"), index),
                    },
                    EventBody::CallUpsert {
                        call: nexo_proto::entities::Call {
                            id: format!("t-shots-c{index}"),
                            thread_id: "t-shots".to_owned(),
                            message_id: format!("t-shots-m{index}"),
                            name: "read_image".to_owned(),
                            arguments: None,
                            state: nexo_proto::entities::CallState::Done,
                            output: None,
                            details: Some(json!({
                                "images": [{ "data": encoded, "mimeType": "image/png" }],
                            })),
                            started_at_ms: Some(START),
                            ended_at_ms: Some(START + index as i64),
                            through_seq: nexo_proto::seq::Seq::ZERO,
                        },
                    },
                ],
            ))
            .expect("append a screenshot the agent read");
    }

    client.subscribe(
        "s-thread",
        Scope::Thread {
            thread_id: "t-shots".to_owned(),
        },
        None,
    );
    let Some(ServerFrame::Snapshot { snapshot }) =
        client.until(&|frame| matches!(frame, ServerFrame::Snapshot { .. }))
    else {
        panic!("the daemon never answered the thread subscription");
    };
    let transcript = snapshot.transcript.expect("a thread snapshot carries its transcript");
    assert_eq!(transcript.messages.len(), 4, "every row fits the opening page");
    assert!(!transcript.truncated);
    let reference = transcript.calls[0].details.as_ref().expect("details")["images"][0]
        .get("ref")
        .and_then(Value::as_str)
        .expect("the details name the image")
        .to_owned();
    assert!(
        transcript.calls[0].details.as_ref().expect("details")["images"][0]
            .get("data")
            .is_none(),
        "the pixels left the row"
    );

    // The handshake finishes: the socket that answered is still the one here.
    let synchronized = client.until(&|frame| matches!(frame, ServerFrame::Synchronized { .. }));
    assert!(synchronized.is_some(), "the subscription reached its live position");

    // The window asks for the bytes when it draws the row, and gets them whole.
    let answer = request(
        &mut client,
        "shot-1",
        Method::ThreadsImage,
        json!({ "threadId": "t-shots", "ref": reference }),
    );
    assert!(answer.ok, "{:?}", answer.error);
    let answered = answer.data.expect("an image");
    assert_eq!(answered["ref"], json!(reference));
    assert_eq!(answered["mimeType"], json!("image/png"));
    assert_eq!(answered["bytes"], json!(image.len()));
    assert_eq!(answered["data"], json!(encoded));
    harness.shutdown();
}

/// A PNG header carrying a size, for a test image that reads as one.
fn png_header(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    bytes.extend_from_slice(&13u32.to_be_bytes());
    bytes.extend_from_slice(b"IHDR");
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes
}

#[test]
fn a_frame_past_the_protocol_bound_ends_the_connection() {
    let harness = Harness::new("oversize");
    let mut client = harness.client();

    // Announce a frame far past the bound without sending it: the daemon must
    // refuse at the header rather than allocate.
    write_raw_with_length(
        &mut client,
        0x1,
        b"not really sixteen bytes of anything",
        true,
        MAX_FRAME_BYTES + 1,
    );

    let mut closed = false;
    let started = Instant::now();
    while Instant::now() < started + Duration::from_secs(10) {
        match client.socket.read() {
            // A close frame is the good answer; an abrupt error is the bad one,
            // and both mean the daemon stopped reading from this socket.
            Ok(Message::Close(_)) => {
                closed = true;
                break;
            }
            Ok(_) => continue,
            Err(tungstenite::Error::Io(error)) if error.kind() == std::io::ErrorKind::TimedOut => {
                break;
            }
            Err(_) => break,
        }
    }
    // The socket is finished, and finished cleanly: the daemon ends it with a
    // close frame rather than a reset, so a client can tell the two apart.
    assert!(
        closed,
        "an over-long frame must end the connection, not stall it"
    );
    harness.shutdown();
}

#[test]
fn one_daemon_per_state_directory() {
    let harness = Harness::new("lock");
    let mut config = Config::new(harness.state_dir());
    config.port = 0;
    let second = serve::start(config);
    match second {
        Err(serve::StartError::AlreadyRunning) => {}
        Err(error) => panic!("a second daemon must refuse the same directory: {error}"),
        Ok(second) => panic!(
            "a second daemon started on {} while the first held the lock",
            second.endpoint
        ),
    }
    harness.shutdown();
}

#[test]
fn a_configured_port_is_the_one_the_daemon_listens_on_and_announces() {
    let probe = TcpListener::bind("127.0.0.1:0").expect("reserve a port");
    let port = probe.local_addr().expect("address").port();
    drop(probe);
    let harness = Harness::with_config("fixed-port", |config| config.port = port);
    assert_eq!(harness.daemon.endpoint.port(), port);
    let descriptor = nexo_daemon::instance::read_descriptor(harness.state_dir())
        .expect("the descriptor");
    assert_eq!(descriptor["endpoint"], json!(format!("127.0.0.1:{port}")));
    let live = serve::probe(harness.state_dir()).expect("readiness at the configured port");
    assert_eq!(live["daemonInstanceId"], harness.daemon.instance_id);
    harness.shutdown();
}

#[test]
fn an_occupied_port_is_reported_rather_than_silently_replaced() {
    let occupied = TcpListener::bind("127.0.0.1:0").expect("bind a port");
    let port = occupied.local_addr().expect("address").port();
    let scratch = Scratch::new("occupied-port");
    let mut config = Config::new(scratch.path());
    config.pi_binary = Some(fake_pi(&scratch).to_string_lossy().into_owned());
    config.probe_login_shell = false;
    config.port = port;
    match serve::start(config) {
        Err(serve::StartError::Bind(reported, _)) => assert_eq!(reported, port),
        Err(error) => panic!("expected a bind error, got {error}"),
        Ok(daemon) => {
            let endpoint = daemon.endpoint;
            daemon.shutdown();
            panic!("the daemon started on a different port: {endpoint}");
        }
    }
    drop(occupied);
}

#[test]
fn a_restarted_daemon_answers_readiness_and_keeps_the_store() {
    let harness = Harness::new("restart");
    harness.open_thread("t-1");
    harness.append_messages("t-1", 3);
    let store_id = harness.store().store_id();
    let pi = fake_pi(&harness.scratch).to_string_lossy().into_owned();
    let (daemon, state_dir) = harness.release_scratch();
    let first_endpoint = daemon.endpoint.to_string();
    daemon.shutdown();

    assert!(
        serve::probe(&state_dir).is_none(),
        "a stopped daemon stops answering"
    );
    assert!(
        nexo_daemon::instance::read_descriptor(&state_dir).is_none(),
        "and takes its descriptor with it"
    );

    let mut config = Config::new(&state_dir);
    config.pi_binary = Some(pi);
    config.probe_login_shell = false;
    config.port = 0;
    let restarted = serve::start(config).expect("restart");
    assert_ne!(restarted.endpoint.to_string(), first_endpoint, "a new port");
    assert_eq!(restarted.store.store_id(), store_id, "the same store");
    assert_eq!(
        restarted.store.newest_seq().expect("newest").get(),
        5,
        "the history survived the restart, plus the sweep that settled the stale thread"
    );
    let live = serve::probe(&state_dir).expect("readiness");
    assert_eq!(live["daemonInstanceId"], restarted.instance_id);
    restarted.shutdown();
    let _ = std::fs::remove_dir_all(&state_dir);
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
#[test]
fn terminal_panes_and_output_survive_daemon_restart_and_are_deleted_with_the_thread() {
    let harness = Harness::new("terminal-restart");
    let worktree = harness.workspace.clone();
    let mut client = harness.client();
    let project = request(
        &mut client,
        "terminal-project",
        Method::ProjectsRegister,
        json!({"path": worktree}),
    );
    assert!(project.ok, "{project:?}");
    let project = project.data.unwrap();
    let thread = request(
        &mut client,
        "create-terminal-thread",
        Method::ThreadsCreate,
        json!({"title": "Terminal replay", "projectId": project["id"]}),
    );
    assert!(thread.ok, "{thread:?}");
    let thread = thread.data.unwrap()["threadId"]
        .as_str()
        .unwrap()
        .to_owned();
    let first = "a22647b9-dff8-434d-8a15-9c4ce7bd5d1f";
    let second = "a22647b9-dff8-434d-8a15-9c4ce7bd5d2f";
    for (id, tab) in [(first, None), (second, Some(first))] {
        assert!(
            request(
                &mut client,
                id,
                Method::TerminalOpen,
                json!({
                    "threadId": thread, "terminalId": id, "tabId": tab, "axis": "vertical",
                })
            )
            .ok
        );
    }
    let command = if cfg!(windows) {
        // One command per line works in both PowerShell and cmd.exe, whichever
        // `SHELL`/`COMSPEC` the daemon picked for the terminal.
        "echo retained=42\rexit 7\r"
    } else {
        "printf 'retained=%s\\n' 42; exit 7\r"
    };
    let write = request(
        &mut client,
        "write-terminal",
        Method::TerminalWrite,
        json!({
            "threadId": thread, "terminalId": first, "data": command,
        }),
    );
    assert!(write.ok, "{write:?}");
    let mut cursor = Value::Null;
    let mut history = String::new();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let read = request(
            &mut client,
            "live-terminal",
            Method::TerminalRead,
            json!({
                "threadId": thread, "terminalId": first, "cursor": cursor,
            }),
        );
        assert!(read.ok, "{read:?}");
        let page = read.data.unwrap();
        // A real terminal emulator answers the cursor-position query PowerShell
        // sends before its first prompt; this test has no window, so it does.
        #[cfg(windows)]
        if page["data"]
            .as_str()
            .is_some_and(|data| data.contains("\u{1b}[6n"))
        {
            let reply = request(
                &mut client,
                "answer-cursor-query",
                Method::TerminalWrite,
                json!({
                    "threadId": thread, "terminalId": first, "data": "\u{1b}[1;1R",
                }),
            );
            assert!(reply.ok, "{reply:?}");
        }
        history.push_str(page["data"].as_str().unwrap());
        cursor = page["cursor"].clone();
        if page["exitCode"] == 7 {
            break;
        }
        assert!(
            page["exitCode"].is_null() && Instant::now() < deadline,
            "{page:?}"
        );
    }
    assert!(history.contains("retained=42"), "{history:?}");
    drop(client);
    let Harness {
        scratch,
        daemon,
        workspace,
    } = harness;
    daemon.shutdown();
    let mut config = Config::new(scratch.path());
    config.probe_login_shell = false;
    config.port = 0;
    let daemon = serve::start(config).expect("restart");
    let restarted = Harness {
        scratch,
        daemon,
        workspace,
    };
    let mut client = restarted.client();
    let list = request(
        &mut client,
        "list-after-restart",
        Method::TerminalList,
        json!({"threadId": thread}),
    );
    let list = list.data.unwrap();
    let panes = list["sessions"].as_array().unwrap();
    assert_eq!(panes.len(), 2);
    assert_eq!(panes[0]["id"], first);
    assert_eq!(panes[1]["id"], second);
    assert!(
        panes
            .iter()
            .all(|pane| pane["tabId"] == first && pane["axis"] == "vertical")
    );
    let replay = request(
        &mut client,
        "replay-after-restart",
        Method::TerminalRead,
        json!({
            "threadId": thread, "terminalId": first, "cursor": null,
        }),
    )
    .data
    .unwrap();
    assert_eq!(replay["data"], history);
    assert_eq!(replay["cursor"], cursor);
    assert_eq!(replay["exitCode"], 7);
    let write = request(
        &mut client,
        "write-after-restart",
        Method::TerminalWrite,
        json!({
            "threadId": thread, "terminalId": second, "data": "exit\r",
        }),
    );
    assert!(!write.ok);
    let deletion = request(
        &mut client,
        "delete-terminal-thread",
        Method::ThreadsDelete,
        json!({"threadId": thread}),
    );
    assert!(deletion.ok, "{deletion:?}");
    let directory = restarted.state_dir().join("terminals");
    for id in [first, second] {
        assert!(!directory.join(format!("{id}.log")).exists());
    }
    assert_eq!(
        std::fs::read_to_string(directory.join("sessions.json")).unwrap(),
        "[]"
    );
    drop(client);
    restarted.shutdown();
}

/* ------------------------------------------------------------ Pi program ---- */

#[test]
fn a_pi_program_set_in_the_settings_survives_a_restart_and_beats_the_flag() {
    // The setting is the user's, not the launcher's. A daemon started by a double
    // click, a script, or a test passes no flag at all, and one that does pass
    // `--pi-binary` must not silently undo what the settings panel says.
    let harness = Harness::new("piprogram-restart");
    let alt = harness
        .scratch
        .write("pi-alt", "#!/bin/sh\nexit 0\n")
        .to_string_lossy()
        .into_owned();
    let mut client = harness.client();
    let set = request(
        &mut client,
        "c-set",
        Method::EnvironmentSetPiProgram,
        json!({ "program": alt }),
    );
    assert!(set.ok, "{set:?}");
    assert_eq!(set.data.as_ref().expect("data")["resolved"], json!(alt));
    drop(client);

    let (daemon, state_dir) = harness.release_scratch();
    daemon.shutdown();

    // The successor is started with no flag at all: the row is the only source it
    // has, and it has to be enough. Its port is the OS's choice like every other
    // test daemon's, so it cannot collide with a real daemon on the fixed port.
    let mut config = Config::new(&state_dir);
    config.port = 0;
    config.probe_login_shell = false;
    let restarted = serve::start(config).expect("restart");
    assert_eq!(
        restarted.store.pi_program().expect("store").as_deref(),
        Some(alt.as_str()),
        "the setting outlived the daemon that wrote it"
    );
    assert_eq!(
        restarted.service.environment().configured_pi(),
        Some(alt.as_str()),
        "and the runtime manager started from it"
    );
    restarted.shutdown();
    let _ = std::fs::remove_dir_all(&state_dir);
}

#[test]
fn a_launch_flag_seeds_the_setting_only_when_nothing_is_set_yet() {
    // The flag is how a first run names a Pi, so it has to reach the row — and it
    // must not overwrite one. Both halves matter: a flag that never seeded would
    // be forgotten on the next start, and a flag that always won would let a
    // launcher undo the user's choice.
    let harness = Harness::new("piprogram-seed");
    let seeded = fake_pi_path(harness.state_dir());
    assert_eq!(
        harness.store().pi_program().expect("store").as_deref(),
        Some(seeded.as_str()),
        "the flag this daemon was started with became the setting"
    );

    let alt = harness
        .scratch
        .write("pi-alt", "#!/bin/sh\nexit 0\n")
        .to_string_lossy()
        .into_owned();
    let mut client = harness.client();
    let set = request(
        &mut client,
        "c-set",
        Method::EnvironmentSetPiProgram,
        json!({ "program": alt }),
    );
    assert!(set.ok, "{set:?}");
    drop(client);

    let (daemon, state_dir) = harness.release_scratch();
    daemon.shutdown();

    let mut config = Config::new(&state_dir);
    config.pi_binary = Some(seeded.clone());
    config.probe_login_shell = false;
    config.port = 0;
    let restarted = serve::start(config).expect("restart");
    assert_eq!(
        restarted.store.pi_program().expect("store").as_deref(),
        Some(alt.as_str()),
        "a launch flag overwrote a setting the user made"
    );
    restarted.shutdown();
    let _ = std::fs::remove_dir_all(&state_dir);
}

#[test]
fn multi_agent_settings_survive_a_daemon_restart() {
    let harness = Harness::new("agents-restart");
    let custom_codex = harness
        .scratch
        .write("codex-custom", "#!/bin/sh\nexit 0\n")
        .to_string_lossy()
        .into_owned();
    let mut client = harness.client();
    let set = request(
        &mut client,
        "c-set-agent",
        Method::EnvironmentSetAgent,
        json!({ "agent": "codex", "enabled": false, "binaryPath": custom_codex }),
    );
    assert!(set.ok, "{set:?}");
    drop(client);

    let (daemon, state_dir) = harness.release_scratch();
    daemon.shutdown();

    let mut config = Config::new(&state_dir);
    config.probe_login_shell = false;
    config.port = 0;
    let restarted = serve::start(config).expect("restart");
    assert!(
        !restarted
            .store
            .agent_enabled(nexo_proto::entities::AgentKind::Codex)
            .expect("store")
    );
    assert_eq!(
        restarted
            .store
            .agent_binary(nexo_proto::entities::AgentKind::Codex)
            .expect("store")
            .as_deref(),
        Some(custom_codex.as_str())
    );
    assert_eq!(
        restarted
            .service
            .environment()
            .configured_binary(nexo_proto::entities::AgentKind::Codex),
        Some(custom_codex.as_str())
    );
    restarted.shutdown();
    let _ = std::fs::remove_dir_all(&state_dir);
}

/* ------------------------------------------------------------- auto-settle ---- */

#[test]
fn a_thread_left_stale_settles_when_the_daemon_starts() {
    // The case a GUI cannot cover: the daemon was down for a week, so no window
    // ever ran a sweep. The thread has to be on the shelf before anyone looks,
    // which is why the sweep runs at startup rather than only on a timer.
    let harness = Harness::new("stale-sweep");
    let stale_at = instance_now() - (nexo_proto::AUTO_SETTLE_AFTER_DAYS + 2) * DAY_MS;
    harness
        .store()
        .append(Append::new(
            "t-old",
            stale_at,
            vec![EventBody::ThreadUpsert {
                thread: Box::new(shell_at("t-old", "From last week", stale_at)),
            }],
        ))
        .expect("open the stale thread");
    let (daemon, state_dir) = harness.release_scratch();
    let pi = fake_pi_path(&state_dir);
    daemon.shutdown();

    let mut config = Config::new(&state_dir);
    config.pi_binary = Some(pi);
    config.probe_login_shell = false;
    config.port = 0;
    let restarted = serve::start(config).expect("restart");

    let row = restarted
        .store
        .thread("t-old")
        .expect("store")
        .expect("the thread is still there");
    assert!(
        row.settled_at_ms.is_some(),
        "a thread idle for days settles without being asked"
    );

    // A subscriber sees the settled row, not the one from before the sweep: the
    // settle is an ordinary committed event, so the snapshot carries it.
    let snapshot = restarted
        .store
        .snapshot(
            "s-1",
            &Scope::Thread {
                thread_id: "t-old".to_owned(),
            },
        )
        .expect("snapshot");
    assert_eq!(snapshot.through_seq.get(), 2, "the row and the settle");
    restarted.shutdown();
    let _ = std::fs::remove_dir_all(&state_dir);
}

#[test]
fn a_thread_that_is_not_stale_is_left_alone_by_the_startup_sweep() {
    // The same daemon, a thread touched a moment ago: settling it would move work
    // off the sidebar that the person is still looking at.
    let harness = Harness::new("fresh-sweep");
    let touched = instance_now() - 60_000;
    harness
        .store()
        .append(Append::new(
            "t-1",
            touched,
            vec![EventBody::ThreadUpsert {
                thread: Box::new(shell_at("t-1", "Touched a minute ago", touched)),
            }],
        ))
        .expect("open the thread row");
    let (daemon, state_dir) = harness.release_scratch();
    let pi = fake_pi_path(&state_dir);
    daemon.shutdown();

    let mut config = Config::new(&state_dir);
    config.pi_binary = Some(pi);
    config.probe_login_shell = false;
    config.port = 0;
    let restarted = serve::start(config).expect("restart");
    let row = restarted
        .store
        .thread("t-1")
        .expect("store")
        .expect("the thread");
    assert_eq!(
        row.settled_at_ms, None,
        "a thread with recent activity stays"
    );
    assert_eq!(
        restarted.store.newest_seq().expect("newest").get(),
        1,
        "the sweep wrote nothing"
    );
    restarted.shutdown();
    let _ = std::fs::remove_dir_all(&state_dir);
}

/* ---------------------------------------------------------------- helpers ---- */

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

fn instance_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("a clock")
        .as_millis() as i64
}

/// A row whose whole history is `at_ms`, so the sweep's cutoff decides its fate.
fn shell_at(thread_id: &str, title: &str, at_ms: i64) -> nexo_proto::entities::ThreadShell {
    let mut row = shell(thread_id, title);
    row.created_at_ms = at_ms;
    row.updated_at_ms = at_ms;
    row
}

/// Writes one masked WebSocket frame straight to the socket.
///
/// Deliberately hand-encoded: these two tests are about what the daemon does with
/// a fragment boundary and with an announced length it cannot honour, and neither
/// is expressible through a client library that insists on whole messages.
fn write_raw(client: &mut Client, opcode: u8, payload: &[u8], fin: bool) {
    write_raw_with_length(client, opcode, payload, fin, payload.len())
}

fn write_raw_with_length(
    client: &mut Client,
    opcode: u8,
    payload: &[u8],
    fin: bool,
    claimed_length: usize,
) {
    let mask = [0x11u8, 0x22, 0x33, 0x44];
    let mut out = vec![if fin { 0x80 } else { 0 } | opcode, 0x80];
    if claimed_length <= 125 {
        out[1] |= claimed_length as u8;
    } else if claimed_length <= u16::MAX as usize {
        out[1] |= 126;
        out.extend_from_slice(&(claimed_length as u16).to_be_bytes());
    } else {
        out[1] |= 127;
        out.extend_from_slice(&(claimed_length as u64).to_be_bytes());
    }
    out.extend_from_slice(&mask);
    out.extend(
        payload
            .iter()
            .enumerate()
            .map(|(index, byte)| *byte ^ mask[index % 4]),
    );
    let _ = client.socket.get_mut().write_all(&out);
    let _ = client.socket.flush();
}

/* ------------------------------------------------------------- ceilings ---- */

#[test]
fn a_client_past_the_connection_ceiling_is_told_why_it_was_refused() {
    // One slot: the second socket must be hung up on, not queued behind the
    // first, and the hang-up has to be a close frame — a reset would look like
    // a network fault to the GUI's reconnect logic.
    let harness = Harness::with_config("ceiling", |config| config.max_connections = 1);
    let mut first = harness.client();
    let mut second = harness.client_without_hello();

    let message = second.read_message().expect("a refusal, not silence");
    match message {
        Message::Close(frame) => {
            let frame = frame.expect("a close frame carrying the reason");
            assert_eq!(u16::from(frame.code), 1001, "going away");
            assert!(
                frame.reason.contains("ceiling"),
                "the reason must say why: {}",
                frame.reason
            );
        }
        other => panic!("expected a close frame, got {other:?}"),
    }

    // The session that was allowed in is unaffected.
    first.request("c-1", Method::EnvironmentPing, json!({}));
    let frame = first.read().expect("pong answer");
    assert!(matches!(frame, ServerFrame::Response { .. }), "{frame:?}");
    harness.shutdown();
}

#[test]
fn one_connection_cannot_open_subscriptions_without_limit() {
    // Each subscription is a forwarder thread and a queue. A client that asks
    // for more than the connection's share is not watching the app.
    let harness = Harness::new("sub-ceiling");
    let mut client = harness.client();
    for index in 0..9 {
        client.send(&ClientFrame::Subscribe {
            subscribe: Subscribe {
                store_id: None,
                subscription_id: format!("s-{index}"),
                scope: Scope::Shell { project_id: None },
                cursor: None,
            },
        });
    }

    let mut saw_close = None;
    for _ in 0..40 {
        if let Some(Message::Close(frame)) = client.read_message() {
            saw_close = frame.map(|frame| u16::from(frame.code));
            break;
        }
    }
    assert_eq!(saw_close, Some(1008), "policy violation, said plainly");
    harness.shutdown();
}

/* ------------------------------------------------------- the lock guard ---- */

#[test]
fn deleting_only_the_descriptor_keeps_the_same_daemon_reachable() {
    let harness = Harness::new("descriptor-lost");
    let instance_id = harness.daemon.instance_id.clone();
    let mut client = harness.client();
    std::fs::remove_file(harness.state_dir().join("daemon.json")).expect("remove descriptor");
    assert!(nexo_core::testkit::wait_until(
        || nexo_daemon::instance::read_descriptor(harness.state_dir()).is_some(),
        Duration::from_secs(5),
    ));
    let descriptor = nexo_daemon::instance::read_descriptor(harness.state_dir()).unwrap();
    assert_eq!(descriptor["daemonInstanceId"], instance_id);
    assert!(!harness.daemon.is_stopping());
    client.request("still-live", Method::EnvironmentPing, json!({}));
    assert!(matches!(client.read(), Some(ServerFrame::Response { .. })));
    harness.shutdown();
}

#[test]
fn a_daemon_whose_lock_file_was_replaced_stops_itself() {
    // "I deleted the state directory to start over" is the case: flock guards an
    // open file, not a name, so without the guard the old daemon keeps running on
    // an unlinked inode while a new one takes the fresh lock — and both write the
    // same store.
    let harness = Harness::new("lock-taken");
    let lock = harness.state_dir().join("daemon.lock");
    std::fs::remove_file(&lock).expect("remove the lock file");

    let noticed = nexo_core::testkit::wait_until(
        || harness.daemon.is_stopping(),
        Duration::from_millis(5_000),
    );
    assert!(
        noticed,
        "the daemon must notice its lock is gone within a few checks"
    );

    // A successor can now take the directory, and the old daemon must not clear
    // the descriptor that is no longer its own.
    let mut config = Config::new(harness.state_dir());
    config.port = 0;
    let second = serve::start(config).expect("the successor starts");
    let descriptor =
        nexo_daemon::instance::read_descriptor(harness.state_dir()).expect("a descriptor");
    assert_eq!(
        descriptor["daemonInstanceId"].as_str().expect("an id"),
        second.instance_id,
        "the live descriptor names the successor"
    );

    second.shutdown();
    harness.shutdown();
}
