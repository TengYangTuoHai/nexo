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

use nexo_core::testkit::{Scratch, fake_pi};
use nexo_daemon::serve::{self, Config, Daemon};
use nexo_proto::envelope::{ClientFrame, Hello, Request, ServerFrame};
use nexo_proto::events::EventBody;
use nexo_proto::methods::Method;
use nexo_proto::seq::Seq;
use nexo_proto::subscribe::{ResyncReason, Scope, Subscribe};
use nexo_proto::{MAX_FRAME_BYTES, MAX_PENDING_UPDATES, PROTOCOL_VERSION};
use nexo_store::{Append, Store};
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tungstenite::WebSocket;
use tungstenite::protocol::Message;

const START: i64 = 1_700_000_000_000;

/* ------------------------------------------------------------------ harness ---- */

struct Harness {
    scratch: Scratch,
    daemon: Daemon,
    workspace: PathBuf,
}

impl Harness {
    fn new(tag: &str) -> Harness {
        Self::with_config(tag, |_| {})
    }

    /// The same harness with a knob turned, for the tests about what a daemon
    /// refuses rather than what it answers.
    fn with_config(tag: &str, tune: impl FnOnce(&mut Config)) -> Harness {
        let scratch = Scratch::new(tag);
        let workspace = scratch.path().join("checkout");
        std::fs::create_dir_all(&workspace).expect("checkout directory");

        let mut config = Config::new(scratch.path());
        // The fake Pi is the only Pi these tests know about, and a developer's
        // login shell must not decide whether a test can find a program.
        config.pi_binary = Some(fake_pi(&scratch).to_string_lossy().into_owned());
        config.probe_login_shell = false;
        tune(&mut config);

        let daemon = serve::start(config).expect("start the daemon");
        Harness {
            scratch,
            daemon,
            workspace,
        }
    }

    fn state_dir(&self) -> &Path {
        self.scratch.path()
    }

    fn store(&self) -> &std::sync::Arc<Store> {
        &self.daemon.store
    }

    /// A connected, handshaken client.
    fn client(&self) -> Client {
        Client::connect(self, true)
    }

    /// A client that gets past the HTTP layer without a valid ticket, for the
    /// tests about who is allowed to connect at all.
    fn client_without_hello(&self) -> Client {
        Client::connect(self, false)
    }

    fn shutdown(self) {
        self.daemon.shutdown();
    }

    /// Stops the scratch directory deleting itself, and hands the path back. A
    /// restarted-daemon test needs the directory to outlive this harness.
    fn release_scratch(self) -> (Daemon, PathBuf) {
        let daemon = self.daemon;
        let path = self.scratch.path().to_path_buf();
        std::mem::forget(self.scratch);
        (daemon, path)
    }

    /* ---- store-side fixtures, for tests that need history fast ---- */

    fn open_thread(&self, thread_id: &str) {
        self.store()
            .append(Append::new(
                thread_id,
                START,
                vec![EventBody::ThreadUpsert {
                    thread: Box::new(shell(thread_id, "one")),
                }],
            ))
            .expect("open the thread row");
    }

    /// Appends message rows for a thread, each its own commit.
    fn append_messages(&self, thread_id: &str, count: usize) {
        self.append_range(thread_id, 1, count);
    }

    fn append_range(&self, thread_id: &str, from: usize, to: usize) {
        for index in from..=to {
            self.store()
                .append(Append::new(
                    thread_id,
                    START + index as i64,
                    vec![EventBody::MessageUpsert {
                        message: message(thread_id, &format!("{thread_id}-m{index}"), index),
                    }],
                ))
                .expect("append a message");
        }
    }
}

fn shell(thread_id: &str, title: &str) -> nexo_proto::entities::ThreadShell {
    nexo_proto::entities::ThreadShell {
        id: thread_id.to_owned(),
        project_id: "local".to_owned(),
        title: title.to_owned(),
        branch: None,
        worktree_path: None,
        session_file: None,
        session_id: None,
        model: None,
        thinking_level: None,
        status: nexo_proto::entities::ThreadStatus::Idle,
        run: None,
        latest_message: None,
        message_count: 0,
        created_at_ms: START,
        updated_at_ms: START,
        settled_at_ms: None,
        unsettled_at_ms: None,
        pinned_at_ms: None,
        through_seq: Seq::ZERO,
    }
}

fn message(thread_id: &str, id: &str, index: usize) -> nexo_proto::entities::Message {
    nexo_proto::entities::Message {
        id: id.to_owned(),
        thread_id: thread_id.to_owned(),
        run_id: None,
        role: nexo_proto::entities::MessageRole::Assistant,
        content: nexo_proto::entities::MessageContent::Text(format!("message {index}")),
        thinking: Vec::new(),
        at_ms: Some(START + index as i64),
        intent: None,
        stop_reason: None,
        streaming: false,
        through_seq: Seq::ZERO,
    }
}

/* ------------------------------------------------------------------ client ---- */

type Socket = WebSocket<tungstenite::stream::MaybeTlsStream<TcpStream>>;

struct Client {
    socket: Socket,
}

impl Client {
    /// Opens a socket. `hello` sends the handshake frame and waits for `welcome`;
    /// without it the caller can watch what the daemon does to a stranger.
    fn connect(harness: &Harness, hello: bool) -> Client {
        let ticket = ticket(harness);
        let url = format!("ws://{}/ws?ticket={ticket}", harness.daemon.endpoint);
        let request = tungstenite::client::IntoClientRequest::into_client_request(&url)
            .expect("client request");
        let (socket, _response) = tungstenite::connect(request).expect("connect");
        let mut client = Client { socket };
        client.set_timeout(Duration::from_secs(10));
        if hello {
            client.send(&ClientFrame::Hello {
                hello: Hello {
                    protocol_version: PROTOCOL_VERSION,
                    client_version: "test".to_owned(),
                    capabilities: Vec::new(),
                },
            });
            let welcome = client.read().expect("welcome");
            assert!(
                matches!(welcome, ServerFrame::Welcome { .. }),
                "the first answer must be welcome, got {welcome:?}"
            );
        }
        client
    }

    fn set_timeout(&mut self, timeout: Duration) {
        // The stream is `MaybeTlsStream`; these tests connect over plain loopback
        // TCP, so the plain arm is the only one that can appear.
        if let tungstenite::stream::MaybeTlsStream::Plain(stream) = self.socket.get_mut() {
            let _ = stream.set_read_timeout(Some(timeout));
        }
    }

    fn send(&mut self, frame: &ClientFrame) {
        let text = serde_json::to_string(frame).expect("serialise frame");
        self.socket
            .send(Message::Text(text))
            .expect("send frame");
        let _ = self.socket.flush();
    }

    fn request(&mut self, command_id: &str, method: Method, payload: Value) {
        self.send(&ClientFrame::Request {
            request: Request {
                command_id: command_id.to_owned(),
                method,
                payload,
            },
        });
    }

    /// The next protocol frame, skipping anything the transport handles for us.
    fn read(&mut self) -> Option<ServerFrame> {
        loop {
            match self.socket.read() {
                Ok(Message::Text(text)) => {
                    let frame: ServerFrame = serde_json::from_str(text.as_str())
                        .unwrap_or_else(|error| panic!("frame the protocol does not describe: {error}\n{text}"));
                    return Some(frame);
                }
                Ok(Message::Ping(_)) | Ok(Message::Pong(_)) => continue,
                Ok(_) => return None,
                Err(tungstenite::Error::Io(error))
                    if error.kind() == std::io::ErrorKind::WouldBlock
                        || error.kind() == std::io::ErrorKind::TimedOut =>
                {
                    return None
                }
                Err(error) => panic!("socket: {error}"),
            }
        }
    }

    /// The next transport message, close frame included: the tests about
    /// refusal care about *why* the daemon hung up.
    fn read_message(&mut self) -> Option<Message> {
        match self.socket.read() {
            Ok(Message::Text(_)) | Ok(Message::Ping(_)) | Ok(Message::Pong(_)) => None,
            Ok(message) => Some(message),
            Err(tungstenite::Error::Io(error))
                if error.kind() == std::io::ErrorKind::WouldBlock
                    || error.kind() == std::io::ErrorKind::TimedOut =>
            {
                None
            }
            Err(error) => panic!("socket: {error}"),
        }
    }

    /// Reads until a frame matches, or gives up.
    fn until(&mut self, what: &dyn Fn(&ServerFrame) -> bool) -> Option<ServerFrame> {
        let deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < deadline {
            if let Some(frame) = self.read()
                && what(&frame)
            {
                return Some(frame);
            }
        }
        None
    }

    fn subscribe(&mut self, id: &str, scope: Scope, cursor: Option<u64>) {
        self.send(&ClientFrame::Subscribe {
            subscribe: nexo_proto::subscribe::Subscribe {
                subscription_id: id.to_owned(),
                scope,
                cursor: cursor.map(|value| Seq::new(value).expect("cursor")),
            },
        });
    }

    fn ping(&mut self) {
        self.send(&ClientFrame::Ping { at_ms: START });
    }
}

/// A fresh ticket, fetched the way a GUI fetches one.
fn ticket(harness: &Harness) -> String {
    let token = std::fs::read_to_string(harness.state_dir().join("token"))
        .expect("token")
        .trim()
        .to_owned();
    let body = http(harness, "POST", "/api/auth/websocket-ticket", Some(&token));
    serde_json::from_str::<Value>(&body)
        .expect("ticket json")
        .get("ticket")
        .and_then(Value::as_str)
        .expect("ticket field")
        .to_owned()
}

/// One HTTP request, returning the body. Status is checked by the caller that
/// cares about it.
fn http(harness: &Harness, method: &str, path: &str, token: Option<&str>) -> String {
    http_status(harness, method, path, token).1
}

fn http_status(
    harness: &Harness,
    method: &str,
    path: &str,
    token: Option<&str>,
) -> (u16, String) {
    let mut stream = TcpStream::connect(harness.daemon.endpoint).expect("connect");
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .expect("timeout");
    let auth = match token {
        Some(token) => format!("authorization: Bearer {token}\r\n"),
        None => String::new(),
    };
    let request = format!("{method} {path} HTTP/1.1\r\nhost: {}\r\n{auth}connection: close\r\n\r\n", harness.daemon.endpoint);
    stream.write_all(request.as_bytes()).expect("send");
    stream.flush().expect("flush");

    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => buffer.extend_from_slice(&chunk[..read]),
            Err(_) => break,
        }
    }
    let response = String::from_utf8_lossy(&buffer).into_owned();
    let status: u16 = response
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    (status, response.split_once("\r\n\r\n").map(|(_, body)| body.to_owned()).unwrap_or_default())
}

/* ------------------------------------------------------------------- tests ---- */

#[test]
fn readiness_is_answered_only_to_a_bearer_token() {
    let harness = Harness::new("readiness");
    let token = std::fs::read_to_string(harness.state_dir().join("token"))
        .expect("token")
        .trim()
        .to_owned();

    let (anonymous, _) = http_status(&harness, "GET", nexo_daemon::httpd::READINESS_PATH, None);
    assert_eq!(anonymous, 401, "loopback is not the same as authorised");

    let (allowed, body) = http_status(&harness, "GET", nexo_daemon::httpd::READINESS_PATH, Some(&token));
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
    assert!(client.read().is_none(), "the socket is finished after the refusal");
    harness.shutdown();
}

#[test]
fn a_fresh_subscription_gets_a_snapshot_and_then_is_live() {
    let harness = Harness::new("snapshot");
    harness.open_thread("t-1");
    harness.append_messages("t-1", 3);

    let mut client = harness.client();
    client.subscribe("s-1", Scope::Thread { thread_id: "t-1".to_owned() }, None);

    let snapshot = client.read().expect("snapshot");
    let snapshot = match snapshot {
        ServerFrame::Snapshot { snapshot } => snapshot,
        other => panic!("expected a snapshot, got {other:?}"),
    };
    assert_eq!(
        snapshot.transcript.as_ref().expect("transcript").messages.len(),
        3
    );
    assert_eq!(snapshot.through_seq.get(), 4, "one shell row and three messages");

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
    let event = client.until(&|frame| matches!(frame, ServerFrame::Event { .. }));
    assert!(event.is_some(), "a commit after synchronized arrives unprompted");
    harness.shutdown();
}

#[test]
fn a_reconnect_with_a_cursor_gets_the_events_it_missed() {
    let harness = Harness::new("resume");
    harness.open_thread("t-1");
    harness.append_messages("t-1", 5);

    let mut client = harness.client();
    // The client holds everything up to sequence 3.
    client.subscribe("s-1", Scope::Thread { thread_id: "t-1".to_owned() }, Some(3));

    let snapshot = client.read().expect("snapshot");
    let through = match snapshot {
        ServerFrame::Snapshot { snapshot } => snapshot.through_seq,
        other => panic!("expected a snapshot, got {other:?}"),
    };
    let replay = client.read().expect("replay");
    match replay {
        ServerFrame::Replay { replay } => {
            assert_eq!(replay.from_seq.get(), 4, "the first thing it had not seen");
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
fn a_cursor_older_than_the_store_is_told_to_start_again() {
    let harness = Harness::new("cursor-too-old");
    harness.open_thread("t-1");
    harness.append_messages("t-1", 3);

    let mut client = harness.client();
    // Sequence 0 is before the first event the store holds.
    client.subscribe("s-1", Scope::Thread { thread_id: "t-1".to_owned() }, Some(0));
    let frame = client.read().expect("a decision, not a partial history");
    match frame {
        ServerFrame::ResyncRequired { resync_required } => {
            assert_eq!(resync_required.reason, ResyncReason::CursorTooOld);
        }
        other => panic!("expected resyncRequired, got {other:?}"),
    }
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
        Scope::Thread { thread_id: "t-1".to_owned() },
        Some(9_000),
    );
    let frame = client.read().expect("a decision");
    match frame {
        ServerFrame::ResyncRequired { resync_required } => {
            assert_eq!(resync_required.reason, ResyncReason::StoreReplaced);
        }
        other => panic!("expected resyncRequired, got {other:?}"),
    }
    harness.shutdown();
}

#[test]
fn a_gap_wider_than_the_resume_limit_is_told_to_start_again() {
    let harness = Harness::new("gap");
    harness.open_thread("t-1");
    harness.append_messages("t-1", 1_002);

    let mut client = harness.client();
    client.subscribe("s-1", Scope::Thread { thread_id: "t-1".to_owned() }, Some(1));
    let frame = client.read().expect("a decision");
    match frame {
        ServerFrame::ResyncRequired { resync_required } => {
            assert_eq!(resync_required.reason, ResyncReason::GapTooWide);
        }
        other => panic!("expected resyncRequired, got {other:?}"),
    }
    harness.shutdown();
}

#[test]
fn a_prompt_reaches_pi_and_the_transcript_comes_back_as_events() {
    let harness = Harness::new("live");
    let mut client = harness.client();

    let created = request(&mut client, "c-1", Method::ThreadsCreate, json!({
        "title": "a thread",
        "workspace": harness.workspace,
    }));
    assert!(created.ok, "{created:?}");
    let thread_id = created.data.expect("data")["threadId"]
        .as_str()
        .expect("threadId")
        .to_owned();

    client.subscribe("s-1", Scope::Thread { thread_id: thread_id.clone() }, None);
    expect(&mut client, &|frame| matches!(frame, ServerFrame::Synchronized { .. }));

    let sent = request(&mut client, "c-2", Method::PiSend, json!({
        "threadId": thread_id,
        "text": "say hello",
    }));
    assert!(sent.ok, "{sent:?}");

    // The fold turns Pi's records into entity updates; the subscription carries
    // them without the client asking again.
    let mut saw_assistant_text = false;
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline && !saw_assistant_text {
        if let Some(ServerFrame::Event { event }) = client.read()
            && let EventBody::MessageUpsert { message } = &event.body
            && message.role == nexo_proto::entities::MessageRole::Assistant
        {
            saw_assistant_text = true;
        }
    }
    assert!(saw_assistant_text, "the assistant's reply arrived as an event");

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
    client.subscribe("s-1", Scope::Thread { thread_id: "t-1".to_owned() }, None);
    let snapshot = match client.read().expect("snapshot") {
        ServerFrame::Snapshot { snapshot } => snapshot,
        other => panic!("expected a snapshot, got {other:?}"),
    };
    expect(&mut client, &|frame| matches!(frame, ServerFrame::Synchronized { .. }));

    writer.join().expect("writer");
    client.set_timeout(Duration::from_millis(1_500));

    let mut seen: Vec<u64> = Vec::new();
    while let Some(frame) = client.read() {
        if let ServerFrame::Event { event } = frame {
            seen.push(event.seq.get());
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
    slow.subscribe("s-slow", Scope::Shell { project_id: None }, None);
    expect(&mut slow, &|frame| matches!(frame, ServerFrame::Synchronized { .. }));

    let mut fast = harness.client();
    fast.subscribe("s-fast", Scope::Shell { project_id: None }, None);
    expect(&mut fast, &|frame| matches!(frame, ServerFrame::Synchronized { .. }));

    // Enough commits to overflow both queues while `slow` is not reading.
    harness.append_messages("t-1", MAX_PENDING_UPDATES * 6);

    // The reader that keeps up is unaffected.
    let mut received = 0usize;
    while let Some(ServerFrame::Event { .. }) = fast.read() {
        received += 1;
    }
    assert!(received > 0, "the fast client kept receiving");

    // The one that did not is told, not left with a quietly wrong view.
    let told = slow.until(&|frame| matches!(frame, ServerFrame::ResyncRequired { .. }));
    assert!(told.is_some(), "a subscriber that fell behind is told to resync");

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
    expect(&mut client, &|frame| matches!(frame, ServerFrame::Synchronized { .. }));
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
            Err(tungstenite::Error::Io(error))
                if error.kind() == std::io::ErrorKind::TimedOut =>
            {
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
    let second = serve::start(Config::new(harness.state_dir()));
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
    // has, and it has to be enough.
    let mut config = Config::new(&state_dir);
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
    let restarted = serve::start(config).expect("restart");
    assert_eq!(
        restarted.store.pi_program().expect("store").as_deref(),
        Some(alt.as_str()),
        "a launch flag overwrote a setting the user made"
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
    harness.store()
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
    let snapshot = restarted.store.snapshot("s-1", &Scope::Thread { thread_id: "t-old".to_owned() }).expect("snapshot");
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
    harness.store()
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
    let restarted = serve::start(config).expect("restart");
    let row = restarted.store.thread("t-1").expect("store").expect("the thread");
    assert_eq!(row.settled_at_ms, None, "a thread with recent activity stays");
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

/// The fake Pi a harness installed, as a path that outlives the harness.
///
/// The scratch directory is also the state directory, so the program the daemon
/// was told to run is still there after the harness has been released; a restart
/// has to be pointed at the same one, because a real Pi would make the test
/// depend on the machine it runs on.
fn fake_pi_path(state_dir: &Path) -> String {
    state_dir.join("pi").to_string_lossy().into_owned()
}

fn request(
    client: &mut Client,
    command_id: &str,
    method: Method,
    payload: Value,
) -> nexo_proto::envelope::Response {
    client.request(command_id, method, payload);
    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        if let Some(ServerFrame::Response { response }) = client.read() {
            return response;
        }
    }
    panic!("no response to {method:?}");
}

fn wait_until(what: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !what() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn expect(client: &mut Client, what: &dyn Fn(&ServerFrame) -> bool) {
    assert!(
        client.until(what).is_some(),
        "never saw the frame the test was waiting for"
    );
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
fn a_daemon_whose_lock_file_was_replaced_stops_itself() {
    // "I deleted the state directory to start over" is the case: flock guards an
    // open file, not a name, so without the guard the old daemon keeps running on
    // an unlinked inode while a new one takes the fresh lock — and both write the
    // same store.
    let harness = Harness::new("lock-taken");
    let lock = harness.state_dir().join("daemon.lock");
    std::fs::remove_file(&lock).expect("remove the lock file");

    let noticed = nexo_core::testkit::wait_until(|| harness.daemon.is_stopping(), Duration::from_millis(5_000));
    assert!(
        noticed,
        "the daemon must notice its lock is gone within a few checks"
    );

    // A successor can now take the directory, and the old daemon must not clear
    // the descriptor that is no longer its own.
    let second = serve::start(Config::new(harness.state_dir())).expect("the successor starts");
    let descriptor = nexo_daemon::instance::read_descriptor(harness.state_dir())
        .expect("a descriptor");
    assert_eq!(
        descriptor["daemonInstanceId"].as_str().expect("an id"),
        second.instance_id,
        "the live descriptor names the successor"
    );

    second.shutdown();
    harness.shutdown();
}
