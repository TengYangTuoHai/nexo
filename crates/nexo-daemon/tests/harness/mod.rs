//! The daemon test harness, shared by the protocol tests and the benchmarks.
//!
//! It lives in its own module because the interesting part of a benchmark is the
//! same as the interesting part of a test: a real daemon on a loopback port, a
//! real WebSocket client, real processes. Duplicating it would let the two drift,
//! and a benchmark measured through different plumbing than the tests exercise
//! measures the wrong thing.

#![allow(dead_code)]

use nexo_core::testkit::{Scratch, fake_pi};
use nexo_daemon::serve::{self, Config, Daemon};
use nexo_proto::PROTOCOL_VERSION;
use nexo_proto::envelope::{ClientFrame, Hello, Request, ServerFrame};
use nexo_proto::events::EventBody;
use nexo_proto::methods::Method;
use nexo_proto::seq::Seq;
use nexo_proto::subscribe::Scope;
use nexo_store::{Append, Store};
use serde_json::Value;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tungstenite::WebSocket;
use tungstenite::protocol::Message;
pub const START: i64 = 1_700_000_000_000;

/// The wall clock, in Unix ms.
#[must_use]
pub fn wall_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("a clock")
        .as_millis() as i64
}

/* ------------------------------------------------------------------ harness ---- */

pub struct Harness {
    pub scratch: Scratch,
    pub daemon: Daemon,
    pub workspace: PathBuf,
}

impl Harness {
    pub fn new(tag: &str) -> Harness {
        Self::with_config(tag, |_| {})
    }

    /// The same harness with a knob turned, for the tests about what a daemon
    /// refuses rather than what it answers.
    pub fn with_config(tag: &str, tune: impl FnOnce(&mut Config)) -> Harness {
        let scratch = Scratch::new(tag);
        let workspace = scratch.path().join("checkout");
        std::fs::create_dir_all(&workspace).expect("checkout directory");

        let mut config = Config::new(scratch.path());
        // Each test owns a state directory and a port of its own; the daemon's
        // fixed default would make parallel tests collide.
        config.port = 0;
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

    pub fn state_dir(&self) -> &Path {
        self.scratch.path()
    }

    pub fn store(&self) -> &std::sync::Arc<Store> {
        &self.daemon.store
    }

    /// A connected, handshaken client.
    pub fn client(&self) -> Client {
        Client::connect(self, true)
    }

    /// A client that gets past the HTTP layer without a valid ticket, for the
    /// tests about who is allowed to connect at all.
    pub fn client_without_hello(&self) -> Client {
        Client::connect(self, false)
    }

    pub fn shutdown(self) {
        self.daemon.shutdown();
    }

    /// Stops the scratch directory deleting itself, and hands the path back. A
    /// restarted-daemon test needs the directory to outlive this harness.
    pub fn release_scratch(self) -> (Daemon, PathBuf) {
        let daemon = self.daemon;
        let path = self.scratch.path().to_path_buf();
        std::mem::forget(self.scratch);
        (daemon, path)
    }

    /* ---- store-side fixtures, for tests that need history fast ---- */

    pub fn open_thread(&self, thread_id: &str) {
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
    pub fn append_messages(&self, thread_id: &str, count: usize) {
        self.append_range(thread_id, 1, count);
    }

    /// The same rows, stamped with the wall clock.
    ///
    /// The fixtures above stamp a fixed time because a protocol test cares about
    /// ordering, not age. A benchmark that wants "how long did a commit take to
    /// reach this client" has to stamp when the commit actually happened, or the
    /// number it prints is the fixture's age.
    pub fn append_messages_live(&self, thread_id: &str, count: usize) {
        for index in 1..=count {
            self.store()
                .append(Append::new(
                    thread_id,
                    wall_ms(),
                    vec![EventBody::MessageUpsert {
                        message: message(thread_id, &format!("{thread_id}-m{index}"), index),
                    }],
                ))
                .expect("append a message");
        }
    }

    pub fn append_range(&self, thread_id: &str, from: usize, to: usize) {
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

pub fn shell(thread_id: &str, title: &str) -> nexo_proto::entities::ThreadShell {
    nexo_proto::entities::ThreadShell {
        id: thread_id.to_owned(),
        project_id: "local".to_owned(),
        agent: nexo_proto::entities::AgentKind::Pi,
        work_mode: nexo_proto::entities::PI_FULL_ACCESS.to_owned(),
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
        archived_at_ms: None,
        deleted_at_ms: None,
        through_seq: Seq::ZERO,
    }
}

pub fn message(thread_id: &str, id: &str, index: usize) -> nexo_proto::entities::Message {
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
        output_tokens: None,
        duration_ms: None,
        streaming: false,
        through_seq: Seq::ZERO,
    }
}

/* ------------------------------------------------------------------ client ---- */

type Socket = WebSocket<tungstenite::stream::MaybeTlsStream<TcpStream>>;

pub struct Client {
    pub socket: Socket,
    pub store_id: String,
}

impl Client {
    /// Opens a socket. `hello` sends the handshake frame and waits for `welcome`;
    /// without it the caller can watch what the daemon does to a stranger.
    pub fn connect(harness: &Harness, hello: bool) -> Client {
        let ticket = ticket(harness);
        let url = format!("ws://{}/ws?ticket={ticket}", harness.daemon.endpoint);
        let request = tungstenite::client::IntoClientRequest::into_client_request(&url)
            .expect("client request");
        let (socket, _response) = tungstenite::connect(request).expect("connect");
        let mut client = Client {
            socket,
            store_id: harness.store().store_id(),
        };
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

    pub fn set_timeout(&mut self, timeout: Duration) {
        // The stream is `MaybeTlsStream`; these tests connect over plain loopback
        // TCP, so the plain arm is the only one that can appear.
        if let tungstenite::stream::MaybeTlsStream::Plain(stream) = self.socket.get_mut() {
            let _ = stream.set_read_timeout(Some(timeout));
        }
    }

    pub fn send(&mut self, frame: &ClientFrame) {
        let text = serde_json::to_string(frame).expect("serialise frame");
        self.socket.send(Message::Text(text)).expect("send frame");
        let _ = self.socket.flush();
    }

    pub fn request(&mut self, command_id: &str, method: Method, payload: Value) {
        self.send(&ClientFrame::Request {
            request: Request {
                request_id: command_id.to_owned(),
                command_id: command_id.to_owned(),
                method,
                payload,
            },
        });
    }

    /// The next protocol frame, skipping anything the transport handles for us.
    pub fn read(&mut self) -> Option<ServerFrame> {
        loop {
            match self.socket.read() {
                Ok(Message::Text(text)) => {
                    let frame: ServerFrame =
                        serde_json::from_str(text.as_str()).unwrap_or_else(|error| {
                            panic!("frame the protocol does not describe: {error}\n{text}")
                        });
                    return Some(frame);
                }
                Ok(Message::Ping(_)) | Ok(Message::Pong(_)) => continue,
                Ok(_) => return None,
                Err(tungstenite::Error::Io(error))
                    if error.kind() == std::io::ErrorKind::WouldBlock
                        || error.kind() == std::io::ErrorKind::TimedOut =>
                {
                    return None;
                }
                Err(error) => panic!("socket: {error}"),
            }
        }
    }

    /// The next transport message, close frame included: the tests about
    /// refusal care about *why* the daemon hung up.
    pub fn read_message(&mut self) -> Option<Message> {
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
    pub fn until(&mut self, what: &dyn Fn(&ServerFrame) -> bool) -> Option<ServerFrame> {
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

    pub fn subscribe(&mut self, id: &str, scope: Scope, cursor: Option<u64>) {
        self.send(&ClientFrame::Subscribe {
            subscribe: nexo_proto::subscribe::Subscribe {
                store_id: Some(self.store_id.clone()),
                subscription_id: id.to_owned(),
                scope,
                cursor: cursor.map(|value| Seq::new(value).expect("cursor")),
            },
        });
    }

    pub fn ping(&mut self) {
        self.send(&ClientFrame::Ping { at_ms: START });
    }
}

/// A fresh ticket, fetched the way a GUI fetches one.
pub fn ticket(harness: &Harness) -> String {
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
pub fn http(harness: &Harness, method: &str, path: &str, token: Option<&str>) -> String {
    http_status(harness, method, path, token).1
}

pub fn http_status(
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
    let request = format!(
        "{method} {path} HTTP/1.1\r\nhost: {}\r\n{auth}connection: close\r\n\r\n",
        harness.daemon.endpoint
    );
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
    (
        status,
        response
            .split_once("\r\n\r\n")
            .map(|(_, body)| body.to_owned())
            .unwrap_or_default(),
    )
}

pub fn fake_pi_path(state_dir: &Path) -> String {
    state_dir.join("pi").to_string_lossy().into_owned()
}

pub fn request(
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

pub fn wait_until(what: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !what() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
}

pub fn expect(client: &mut Client, what: &dyn Fn(&ServerFrame) -> bool) {
    assert!(
        client.until(what).is_some(),
        "never saw the frame the test was waiting for"
    );
}
