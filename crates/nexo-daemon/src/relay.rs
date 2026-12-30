//! Outbound relay tunnel: remote access without an open port or SSH.
//!
//! The daemon dials the relay server over WebSocket as the *agent* side of the
//! `alma-relay` wire protocol (protocol 2): it registers under
//! `sha256(connectCode)`, receives HTTP requests (`hreq`) and bridged WebSocket
//! opens (`wopen`) from the phone, and forwards them to its own loopback HTTP
//! server. The phone reaches this machine at `<relay>/c/<connectCode>/…`; the
//! relay never opens an inbound port on this machine.
//!
//! Boundaries:
//!
//! * Persisted config (`relay.json`, 0600) holds the relay URL, the connect code
//!   and an optional registration key. The connect code is the URL credential:
//!   rotating it invalidates every phone link at once.
//! * Requests forwarded through the relay are marked with `x-nexo-relay: 1` and
//!   carry the loopback master token only inside this process. The loopback HTTP
//!   handler restricts such requests to readiness and ticket issuance, so a
//!   paired phone never reaches LAN or relay admin routes.
//! * WebSocket tickets minted for relay requests are owned by [`RELAY_OWNER`],
//!   so disabling the relay or rotating its code closes those live sessions.
//!
//! The relay connection is best-effort and redials with backoff; a takeover by
//! another host on the same connect code (`4000`) stops redialling until the
//! config changes, mirroring the relay protocol's rule.

use crate::instance;
use crate::session::Context;
use crate::tickets::Tickets;
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use nexo_core::relay_url::parse_relay_url;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;

/// The session owner prefix recorded on WebSocket tickets issued through the relay.
pub const RELAY_OWNER: &str = "relay";
pub const RELAY_CONFIG_FILE: &str = "relay.json";
const REGISTER_TIMEOUT: Duration = Duration::from_secs(20);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const WRITE_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_RELAY_BODY: usize = 64 * 1024;
const MAX_CONCURRENT_HREQ: usize = 32;
const MAX_CONCURRENT_TUNNELS: usize = 32;
const CHUNK_SIZE: usize = 32 * 1024;
const MAX_HEAD_BYTES: usize = 64 * 1024;
const RECONNECT_MIN: Duration = Duration::from_secs(1);
const RECONNECT_MAX: Duration = Duration::from_secs(30);
const HEARTBEAT: Duration = Duration::from_secs(15);
const PONG_TIMEOUT: Duration = Duration::from_secs(45);

/// Returns whether a ticket/session owner belongs to the outbound relay boundary.
#[must_use]
pub fn is_relay_owner(owner: &str) -> bool {
    owner == RELAY_OWNER || owner.starts_with("relay:")
}

fn relay_owner_for(generation: u64) -> String {
    format!("{RELAY_OWNER}:{generation}")
}

fn is_http_tchar(byte: u8) -> bool {
    byte.is_ascii_alphanumeric()
        || matches!(
            byte,
            b'!' | b'#'
                | b'$'
                | b'%'
                | b'&'
                | b'\''
                | b'*'
                | b'+'
                | b'-'
                | b'.'
                | b'^'
                | b'_'
                | b'`'
                | b'|'
                | b'~'
        )
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RelayConfig {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    server_url: String,
    #[serde(default)]
    connect_code: String,
    #[serde(default)]
    registration_key: String,
}

#[derive(Clone, Debug)]
struct WorkerStatus {
    phase: &'static str,
    last_error: Option<String>,
    connected_at_ms: Option<i64>,
}

impl Default for WorkerStatus {
    fn default() -> Self {
        Self {
            phase: "stopped",
            last_error: None,
            connected_at_ms: None,
        }
    }
}

struct Worker {
    stop: Option<oneshot::Sender<()>>,
    join: JoinHandle<()>,
}

impl Worker {
    fn stop(mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        let _ = self.join.join();
    }
}

struct RelayInner {
    config: RelayConfig,
    worker: Option<Worker>,
    shutting_down: bool,
    generation: u64,
}

/// The daemon's outbound relay link and its persisted configuration.
pub struct Relay {
    state_dir: PathBuf,
    endpoint: SocketAddr,
    token: String,
    display_name: String,
    environment_id: String,
    context: Arc<Context>,
    tickets: Arc<Tickets>,
    status: Arc<Mutex<WorkerStatus>>,
    ops: Mutex<()>,
    inner: Mutex<RelayInner>,
}

impl Relay {
    pub fn load(
        state_dir: PathBuf,
        endpoint: SocketAddr,
        token: String,
        display_name: String,
        environment_id: String,
        context: Arc<Context>,
        tickets: Arc<Tickets>,
    ) -> Arc<Self> {
        let initial_config = read_config(&state_dir);
        let should_start =
            initial_config.enabled && !initial_config.server_url.is_empty();
        let relay = Arc::new(Self {
            state_dir,
            endpoint,
            token,
            display_name,
            environment_id,
            context,
            tickets,
            status: Arc::new(Mutex::new(WorkerStatus::default())),
            ops: Mutex::new(()),
            inner: Mutex::new(RelayInner {
                config: initial_config.clone(),
                worker: None,
                shutting_down: false,
                generation: 1,
            }),
        });
        if should_start {
            relay.start_worker(&initial_config);
        }
        relay
    }

    /// Mints a WebSocket ticket scoped to the current relay generation while
    /// holding the relay lock, so disabling or rotating the relay cannot race
    /// with ticket issuance.
    pub fn issue_ticket(&self) -> Option<String> {
        let inner = self.inner.lock().expect("relay lock");
        if inner.shutting_down || !inner.config.enabled {
            return None;
        }
        Some(self.tickets.issue_for(&relay_owner_for(inner.generation)))
    }

    /// Verifies that a relay session owner still matches the active relay
    /// generation after the session is registered with `Context`.
    pub fn is_session_owner_active(&self, owner: &str) -> bool {
        let inner = self.inner.lock().expect("relay lock");
        !inner.shutting_down
            && inner.config.enabled
            && owner == relay_owner_for(inner.generation)
    }

    /// Safe status for the loopback control API. Never exposes the registration key.
    pub fn status(&self) -> Value {
        let (enabled, server_url, connect_code, registration_key_set) = {
            let inner = self.inner.lock().expect("relay lock");
            (
                inner.config.enabled,
                inner.config.server_url.clone(),
                inner.config.connect_code.clone(),
                !inner.config.registration_key.is_empty(),
            )
        };
        let status = self.status.lock().expect("relay status").clone();
        let pairing_url = if enabled && !server_url.is_empty() && !connect_code.is_empty() {
            crate::pairing::relay_link(&server_url, &connect_code)
        } else {
            None
        };
        json!({
            "ok": true,
            "enabled": enabled,
            "serverUrl": server_url,
            "state": status.phase,
            "lastError": status.last_error,
            "connectedAtMs": status.connected_at_ms,
            "connectCode": connect_code,
            "pairingUrl": pairing_url,
            "name": self.display_name,
            "environmentId": self.environment_id,
            "registrationKeySet": registration_key_set,
        })
    }

    /// Updates relay configuration. `serverUrl`/`registrationKey` are only changed
    /// when present; `rotateCode` replaces the connect code and disconnects every
    /// phone still holding the old link.
    pub fn configure(&self, request: &Value) -> Result<Value, String> {
        let _ops = self.ops.lock().expect("relay ops");
        let enabled = request.get("enabled").and_then(Value::as_bool);
        let server_url = request.get("serverUrl").and_then(Value::as_str).map(str::trim);
        let registration_key = request
            .get("registrationKey")
            .and_then(Value::as_str)
            .map(str::trim);
        let rotate = request.get("rotateCode").and_then(Value::as_bool) == Some(true);

        let before = self.inner.lock().expect("relay lock").config.clone();
        let mut config = before.clone();

        if let Some(url) = server_url {
            if url.is_empty() {
                config.server_url.clear();
            } else {
                let endpoint = parse_relay_url(url)?;
                config.server_url = endpoint.base_url();
            }
        }
        if let Some(key) = registration_key {
            config.registration_key = key.to_owned();
        }
        if let Some(enabled) = enabled {
            config.enabled = enabled;
        }
        if config.enabled && config.server_url.is_empty() {
            return Err("set a relay server URL before enabling relay access".to_owned());
        }
        if config.connect_code.is_empty() && (config.enabled || !config.server_url.is_empty()) {
            config.connect_code = instance::hex_random(32);
        }
        if rotate {
            config.connect_code = instance::hex_random(32);
        }
        let changed = config.enabled != before.enabled
            || config.server_url != before.server_url
            || config.connect_code != before.connect_code
            || config.registration_key != before.registration_key;
        if changed {
            write_config(&self.state_dir, &config)?;
        }
        let invalidates_sessions = rotate
            || config.server_url != before.server_url
            || config.connect_code != before.connect_code
            || (before.enabled && !config.enabled);
        let old_worker = {
            let mut inner = self.inner.lock().expect("relay lock");
            inner.config = config.clone();
            if invalidates_sessions {
                inner.generation = inner.generation.saturating_add(1);
            }
            if changed {
                inner.worker.take()
            } else {
                None
            }
        };
        if invalidates_sessions {
            self.tickets.revoke_relay();
            self.context.close_relay_sessions();
        }
        if let Some(worker) = old_worker {
            worker.stop();
        }
        if invalidates_sessions {
            self.context.close_relay_sessions();
            self.tickets.revoke_relay();
        }
        if changed {
            if config.enabled {
                self.start_worker(&config);
            } else {
                *self.status.lock().expect("relay status") = WorkerStatus::default();
            }
        }
        Ok(self.status())
    }

    pub fn shutdown(&self) {
        let _ops = self.ops.lock().expect("relay ops");
        let worker = {
            let mut inner = self.inner.lock().expect("relay lock");
            inner.shutting_down = true;
            inner.generation = inner.generation.saturating_add(1);
            inner.worker.take()
        };
        self.tickets.revoke_relay();
        self.context.close_relay_sessions();
        if let Some(worker) = worker {
            worker.stop();
        }
        self.context.close_relay_sessions();
        self.tickets.revoke_relay();
        *self.status.lock().expect("relay status") = WorkerStatus::default();
    }

    fn start_worker(&self, config: &RelayConfig) {
        let shutting_down = self.inner.lock().expect("relay lock").shutting_down;
        if shutting_down || !config.enabled || config.server_url.is_empty() {
            *self.status.lock().expect("relay status") = WorkerStatus::default();
            return;
        }
        *self.status.lock().expect("relay status") = WorkerStatus {
            phase: "connecting",
            last_error: None,
            connected_at_ms: None,
        };
        let status = Arc::clone(&self.status);
        let config = config.clone();
        let endpoint = self.endpoint;
        let token = self.token.clone();
        let name = self.display_name.clone();
        let (stop_tx, stop_rx) = oneshot::channel::<()>();
        let join = thread::Builder::new()
            .name("nexo-relay".to_owned())
            .spawn(move || {
                let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                else {
                    set_status(&status, |s| {
                        s.phase = "error";
                        s.last_error = Some("could not start the relay runtime".to_owned());
                    });
                    return;
                };
                runtime.block_on(run_worker(config, endpoint, token, name, status, stop_rx));
                runtime.shutdown_timeout(Duration::from_millis(500));
            });
        match join {
            Ok(join) => {
                let mut inner = self.inner.lock().expect("relay lock");
                inner.worker = Some(Worker {
                    stop: Some(stop_tx),
                    join,
                });
            }
            Err(error) => {
                set_status(&self.status, |s| {
                    s.phase = "error";
                    s.last_error = Some(format!("could not spawn relay thread: {error}"));
                });
            }
        }
    }
}

fn set_status(status: &Mutex<WorkerStatus>, update: impl FnOnce(&mut WorkerStatus)) {
    let mut current = status.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    update(&mut current);
}

enum Failure {
    Lost(String),
    Fatal(String),
    Replaced(String),
}

async fn run_worker(
    config: RelayConfig,
    endpoint: SocketAddr,
    token: String,
    name: String,
    status: Arc<Mutex<WorkerStatus>>,
    mut stop: oneshot::Receiver<()>,
) {
    let mut delay = RECONNECT_MIN;
    loop {
        set_status(&status, |s| {
            s.phase = "connecting";
            s.connected_at_ms = None;
        });
        let registered = Arc::new(AtomicBool::new(false));
        let outcome = tokio::select! {
            _ = &mut stop => return,
            outcome = connect_and_serve(&config, endpoint, &token, &name, &status, &registered) => outcome,
        };
        if registered.load(Ordering::SeqCst) {
            delay = RECONNECT_MIN;
        }
        match outcome {
            Ok(()) => return,
            Err(Failure::Replaced(message)) => {
                set_status(&status, |s| {
                    s.phase = "replaced";
                    s.connected_at_ms = None;
                    s.last_error = Some(message);
                });
                return;
            }
            Err(Failure::Fatal(message)) => {
                set_status(&status, |s| {
                    s.phase = "error";
                    s.connected_at_ms = None;
                    s.last_error = Some(message);
                });
                return;
            }
            Err(Failure::Lost(message)) => {
                set_status(&status, |s| {
                    s.phase = "error";
                    s.connected_at_ms = None;
                    s.last_error = Some(message);
                });
            }
        }
        tokio::select! {
            _ = &mut stop => return,
            _ = tokio::time::sleep(delay) => {}
        }
        delay = (delay * 2).min(RECONNECT_MAX);
    }
}

struct Shared {
    out_tx: mpsc::UnboundedSender<Message>,
    proto: u32,
    endpoint: SocketAddr,
    token: String,
    requests: Mutex<HashMap<String, Arc<AtomicBool>>>,
    bodies: Mutex<HashMap<String, mpsc::UnboundedSender<BodyEvent>>>,
    tunnels: Mutex<HashMap<String, mpsc::UnboundedSender<TunnelEvent>>>,
    hreq_permits: Arc<Semaphore>,
    tunnel_permits: Arc<Semaphore>,
}

enum BodyEvent {
    Chunk(Vec<u8>),
    End,
    Cancel,
}

enum TunnelEvent {
    Text(String),
    Binary(Vec<u8>),
    Close,
}

async fn connect_and_serve(
    config: &RelayConfig,
    endpoint: SocketAddr,
    token: &str,
    name: &str,
    status: &Arc<Mutex<WorkerStatus>>,
    registered: &AtomicBool,
) -> Result<(), Failure> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let parsed = parse_relay_url(&config.server_url).map_err(Failure::Fatal)?;
    let token_hash = sha256_hex(&config.connect_code);
    let ws_url = format!("{}/agent?th={token_hash}", parsed.ws_base());
    let connect = tokio_tungstenite::connect_async(ws_url);
    let (ws, _response) = match tokio::time::timeout(REGISTER_TIMEOUT, connect).await {
        Ok(Ok(pair)) => pair,
        Ok(Err(error)) => return Err(Failure::Lost(format!("relay connection failed: {error}"))),
        Err(_) => return Err(Failure::Lost("relay connection timed out".to_owned())),
    };
    let (mut sink, mut stream) = ws.split();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Message>();
    let (fail_tx, mut fail_rx) = oneshot::channel::<String>();

    let mut tasks = tokio::task::JoinSet::<()>::new();
    tasks.spawn(async move {
        let mut ping = tokio::time::interval(HEARTBEAT);
        ping.tick().await;
        loop {
            tokio::select! {
                msg = out_rx.recv() => match msg {
                    Some(message) => {
                        match tokio::time::timeout(WRITE_TIMEOUT, sink.send(message)).await {
                            Ok(Ok(())) => {}
                            Ok(Err(error)) => {
                                let _ = fail_tx.send(error.to_string());
                                return;
                            }
                            Err(_) => {
                                let _ = fail_tx.send("relay write timed out".to_owned());
                                return;
                            }
                        }
                    }
                    None => return,
                },
                _ = ping.tick() => {
                    match tokio::time::timeout(WRITE_TIMEOUT, sink.send(Message::Ping(Vec::new().into()))).await {
                        Ok(Ok(())) => {}
                        Ok(Err(error)) => {
                            let _ = fail_tx.send(error.to_string());
                            return;
                        }
                        Err(_) => {
                            let _ = fail_tx.send("relay heartbeat write timed out".to_owned());
                            return;
                        }
                    }
                }
            }
        }
    });

    let mut register = json!({
        "t": "register",
        "tokenHash": token_hash,
        "name": name,
        "ver": env!("CARGO_PKG_VERSION"),
        "proto": 2,
    });
    if !config.registration_key.is_empty() {
        register["key"] = Value::String(config.registration_key.clone());
    }
    if out_tx.send(Message::text(register.to_string())).is_err() {
        return Err(Failure::Lost("relay writer stopped".to_owned()));
    }

    let proto = {
        let wait = async {
            loop {
                tokio::select! {
                    failed = &mut fail_rx => {
                        return Err(Failure::Lost(failed.unwrap_or_else(|_| "relay writer stopped".to_owned())));
                    }
                    next = stream.next() => {
                        let Some(next) = next else {
                            return Err(Failure::Lost("relay closed before registering".to_owned()));
                        };
                        match next {
                            Ok(Message::Text(text)) => {
                                let frame = parse_frame(&text).ok_or_else(|| {
                                    Failure::Lost("relay sent a malformed frame".to_owned())
                                })?;
                                match frame.get("t").and_then(Value::as_str) {
                                    Some("registered") => {
                                        let offered = frame.get("proto").and_then(Value::as_u64).unwrap_or(1);
                                        return Ok(if offered >= 2 { 2 } else { 1 });
                                    }
                                    Some("error") => {
                                        let message = frame
                                            .get("message")
                                            .and_then(Value::as_str)
                                            .unwrap_or("relay rejected the registration");
                                        return Err(Failure::Fatal(message.to_owned()));
                                    }
                                    _ => {}
                                }
                            }
                            Ok(Message::Ping(payload)) => {
                                let _ = out_tx.send(Message::Pong(payload));
                            }
                            Ok(Message::Binary(_)) | Ok(Message::Pong(_)) | Ok(Message::Frame(_)) => {}
                            Ok(Message::Close(frame)) => {
                                return Err(close_failure(frame, None));
                            }
                            Err(error) => return Err(Failure::Lost(error.to_string())),
                        }
                    }
                }
            }
        };
        match tokio::time::timeout(REGISTER_TIMEOUT, wait).await {
            Ok(Ok(proto)) => proto,
            Ok(Err(failure)) => return Err(failure),
            Err(_) => return Err(Failure::Lost("the relay did not register this host in time".to_owned())),
        }
    };

    registered.store(true, Ordering::SeqCst);
    set_status(status, |s| {
        s.phase = "connected";
        s.last_error = None;
        s.connected_at_ms = Some(instance::now_ms());
    });

    let shared = Arc::new(Shared {
        out_tx: out_tx.clone(),
        proto,
        endpoint,
        token: token.to_owned(),
        requests: Mutex::new(HashMap::new()),
        bodies: Mutex::new(HashMap::new()),
        tunnels: Mutex::new(HashMap::new()),
        hreq_permits: Arc::new(Semaphore::new(MAX_CONCURRENT_HREQ)),
        tunnel_permits: Arc::new(Semaphore::new(MAX_CONCURRENT_TUNNELS)),
    });
    let mut relay_error: Option<String> = None;
    let mut last_rx = tokio::time::Instant::now();
    let mut liveness = tokio::time::interval(HEARTBEAT);
    liveness.tick().await;

    loop {
        tokio::select! {
            failed = &mut fail_rx => {
                return Err(Failure::Lost(
                    failed.unwrap_or_else(|_| "relay writer stopped".to_owned()),
                ));
            }
            _ = liveness.tick() => {
                if last_rx.elapsed() >= PONG_TIMEOUT {
                    return Err(Failure::Lost("relay heartbeat timed out".to_owned()));
                }
            }
            next = stream.next() => {
                let Some(next) = next else {
                    return Err(Failure::Lost("relay connection closed".to_owned()));
                };
                match next {
                    Ok(Message::Text(text)) => {
                        last_rx = tokio::time::Instant::now();
                        match handle_text(&shared, &mut tasks, &text, &mut relay_error) {
                            Ok(()) => {}
                            Err(failure) => return Err(failure),
                        }
                    }
                    Ok(Message::Binary(bytes)) => {
                        last_rx = tokio::time::Instant::now();
                        handle_binary(&shared, &bytes);
                    }
                    Ok(Message::Ping(payload)) => {
                        last_rx = tokio::time::Instant::now();
                        let _ = out_tx.send(Message::Pong(payload));
                    }
                    Ok(Message::Pong(_)) | Ok(Message::Frame(_)) => {
                        last_rx = tokio::time::Instant::now();
                    }
                    Ok(Message::Close(frame)) => {
                        return Err(close_failure(frame, relay_error));
                    }
                    Err(error) => return Err(Failure::Lost(error.to_string())),
                }
            }
        }
        while tasks.try_join_next().is_some() {}
    }
}

fn close_failure(
    frame: Option<CloseFrame>,
    relay_error: Option<String>,
) -> Failure {
    let code = frame
        .as_ref()
        .map(|frame| u16::from(frame.code))
        .unwrap_or(1006);
    let reason = frame
        .as_ref()
        .map(|frame| frame.reason.to_string())
        .unwrap_or_default();
    match code {
        4000 => Failure::Replaced(
            relay_error.unwrap_or_else(|| "another host took over this relay pairing".to_owned()),
        ),
        4002 | 4003 | 4401 => Failure::Fatal(
            relay_error.unwrap_or_else(|| format!("relay rejected this host ({code})")),
        ),
        _ => {
            let detail = relay_error.unwrap_or_else(|| {
                if reason.is_empty() {
                    format!("relay connection closed ({code})")
                } else {
                    format!("relay connection closed ({code}: {reason})")
                }
            });
            if code == 1000 {
                Failure::Lost("relay connection closed".to_owned())
            } else {
                Failure::Lost(detail)
            }
        }
    }
}

fn parse_frame(text: &str) -> Option<Value> {
    serde_json::from_str::<Value>(text).ok()
}

fn handle_text(
    shared: &Arc<Shared>,
    tasks: &mut tokio::task::JoinSet<()>,
    text: &str,
    relay_error: &mut Option<String>,
) -> Result<(), Failure> {
    let Some(frame) = parse_frame(text) else {
        return Ok(());
    };
    let Some(kind) = frame.get("t").and_then(Value::as_str) else {
        return Ok(());
    };
    match kind {
        "error" => {
            let message = frame
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("relay error")
                .to_owned();
            *relay_error = Some(message);
            Ok(())
        }
        "hreq" => {
            let Some(id) = frame.get("id").and_then(Value::as_str).map(str::to_owned) else {
                return Ok(());
            };
            let Ok(permit) = Arc::clone(&shared.hreq_permits).try_acquire_owned() else {
                send_herr(shared, &id, "too many concurrent relay requests");
                return Ok(());
            };
            let method = frame
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or("GET")
                .to_ascii_uppercase();
            let path = frame
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("/")
                .to_owned();
            let headers = frame
                .get("headers")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            let streamed = frame.get("stream").and_then(Value::as_bool) == Some(true);
            let cancel = Arc::new(AtomicBool::new(false));
            {
                let mut requests = shared.requests.lock().expect("relay requests");
                if requests.contains_key(&id) {
                    send_herr(shared, &id, "duplicate relay request id");
                    return Ok(());
                }
                requests.insert(id.clone(), Arc::clone(&cancel));
            }
            let shared_ref = Arc::clone(shared);
            if streamed {
                let (body_tx, body_rx) = mpsc::unbounded_channel::<BodyEvent>();
                shared
                    .bodies
                    .lock()
                    .expect("relay bodies")
                    .insert(id.clone(), body_tx);
                tasks.spawn(async move {
                    handle_http(
                        shared_ref,
                        id,
                        method,
                        path,
                        headers,
                        BodySource::Stream(body_rx),
                        cancel,
                        permit,
                    )
                    .await;
                });
            } else {
                let encoded = frame.get("b").and_then(Value::as_str);
                if let Some(encoded) = encoded
                    && encoded.len() > (MAX_RELAY_BODY / 3 + 2) * 4
                {
                    shared.requests.lock().expect("relay requests").remove(&id);
                    send_herr(shared, &id, "request body too large");
                    return Ok(());
                }
                let body = encoded
                    .map(|encoded| {
                        base64::engine::general_purpose::STANDARD
                            .decode(encoded)
                            .unwrap_or_default()
                    })
                    .unwrap_or_default();
                tasks.spawn(async move {
                    handle_http(
                        shared_ref,
                        id,
                        method,
                        path,
                        headers,
                        BodySource::Whole(body),
                        cancel,
                        permit,
                    )
                    .await;
                });
            }
            Ok(())
        }
        "hreqend" => {
            if let Some(id) = frame.get("id").and_then(Value::as_str) {
                let sender = shared
                    .bodies
                    .lock()
                    .expect("relay bodies")
                    .remove(id);
                if let Some(sender) = sender {
                    let _ = sender.send(BodyEvent::End);
                }
            }
            Ok(())
        }
        "hcancel" => {
            if let Some(id) = frame.get("id").and_then(Value::as_str) {
                if let Some(cancel) = shared.requests.lock().expect("relay requests").get(id) {
                    cancel.store(true, Ordering::SeqCst);
                }
                let sender = shared.bodies.lock().expect("relay bodies").remove(id);
                if let Some(sender) = sender {
                    let _ = sender.send(BodyEvent::Cancel);
                }
            }
            Ok(())
        }
        "wopen" => {
            let Some(id) = frame.get("id").and_then(Value::as_str).map(str::to_owned) else {
                return Ok(());
            };
            let Ok(permit) = Arc::clone(&shared.tunnel_permits).try_acquire_owned() else {
                send_json(
                    shared,
                    &json!({ "t": "werr", "id": id, "message": "too many concurrent tunnels" }),
                );
                return Ok(());
            };
            let path = frame
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("/")
                .to_owned();
            let (in_tx, in_rx) = mpsc::unbounded_channel::<TunnelEvent>();
            {
                let mut tunnels = shared.tunnels.lock().expect("relay tunnels");
                if tunnels.contains_key(&id) {
                    send_json(
                        shared,
                        &json!({ "t": "werr", "id": id, "message": "duplicate tunnel id" }),
                    );
                    return Ok(());
                }
                tunnels.insert(id.clone(), in_tx.clone());
            }
            let shared_ref = Arc::clone(shared);
            tasks.spawn(async move {
                handle_tunnel(shared_ref, id, path, in_tx, in_rx, permit).await;
            });
            Ok(())
        }
        "wclose" => {
            if let Some(id) = frame.get("id").and_then(Value::as_str) {
                let sender = shared.tunnels.lock().expect("relay tunnels").remove(id);
                if let Some(sender) = sender {
                    let _ = sender.send(TunnelEvent::Close);
                }
            }
            Ok(())
        }
        "wmsg" => {
            let Some(id) = frame.get("id").and_then(Value::as_str) else {
                return Ok(());
            };
            let event = if let Some(text) = frame.get("s").and_then(Value::as_str) {
                Some(TunnelEvent::Text(text.to_owned()))
            } else if let Some(encoded) = frame.get("b").and_then(Value::as_str) {
                base64::engine::general_purpose::STANDARD
                    .decode(encoded)
                    .ok()
                    .map(TunnelEvent::Binary)
            } else {
                None
            };
            if let Some(event) = event {
                let sender = shared
                    .tunnels
                    .lock()
                    .expect("relay tunnels")
                    .get(id)
                    .cloned();
                if let Some(sender) = sender {
                    let _ = sender.send(event);
                }
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn handle_binary(shared: &Arc<Shared>, bytes: &[u8]) {
    if bytes.len() < 2 {
        return;
    }
    let kind = bytes[0];
    let id_len = bytes[1] as usize;
    if 2 + id_len > bytes.len() {
        return;
    }
    let Ok(id) = std::str::from_utf8(&bytes[2..2 + id_len]) else {
        return;
    };
    let payload = &bytes[2 + id_len..];
    match kind {
        2 => {
            let sender = shared.bodies.lock().expect("relay bodies").get(id).cloned();
            if let Some(sender) = sender {
                let _ = sender.send(BodyEvent::Chunk(payload.to_vec()));
            }
        }
        3 => {
            let sender = shared.tunnels.lock().expect("relay tunnels").get(id).cloned();
            if let Some(sender) = sender {
                let _ = sender.send(TunnelEvent::Binary(payload.to_vec()));
            }
        }
        4 => {
            if let Ok(text) = std::str::from_utf8(payload) {
                let sender = shared.tunnels.lock().expect("relay tunnels").get(id).cloned();
                if let Some(sender) = sender {
                    let _ = sender.send(TunnelEvent::Text(text.to_owned()));
                }
            }
        }
        _ => {}
    }
}

enum BodySource {
    Whole(Vec<u8>),
    Stream(mpsc::UnboundedReceiver<BodyEvent>),
}

struct RequestCleanup {
    shared: Arc<Shared>,
    id: String,
}

impl Drop for RequestCleanup {
    fn drop(&mut self) {
        self.shared
            .requests
            .lock()
            .expect("relay requests")
            .remove(&self.id);
        self.shared
            .bodies
            .lock()
            .expect("relay bodies")
            .remove(&self.id);
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_http(
    shared: Arc<Shared>,
    id: String,
    method: String,
    path: String,
    headers: Map<String, Value>,
    source: BodySource,
    cancel: Arc<AtomicBool>,
    _permit: OwnedSemaphorePermit,
) {
    let _cleanup = RequestCleanup {
        shared: Arc::clone(&shared),
        id: id.clone(),
    };
    let body = match source {
        BodySource::Whole(body) => {
            if body.len() > MAX_RELAY_BODY {
                send_herr(&shared, &id, "request body too large");
                return;
            }
            body
        }
        BodySource::Stream(mut rx) => {
            let mut buffer = Vec::new();
            let deadline = tokio::time::Instant::now() + HTTP_TIMEOUT;
            loop {
                match tokio::time::timeout_at(deadline, rx.recv()).await {
                    Ok(Some(BodyEvent::Chunk(chunk))) => {
                        if buffer.len().saturating_add(chunk.len()) > MAX_RELAY_BODY {
                            send_herr(&shared, &id, "request body too large");
                            return;
                        }
                        let n = chunk.len();
                        buffer.extend_from_slice(&chunk);
                        if n > 0 {
                            let _ = shared.out_tx.send(Message::text(
                                json!({ "t": "hack", "id": id, "n": n }).to_string(),
                            ));
                        }
                    }
                    Ok(Some(BodyEvent::End)) => break,
                    Ok(Some(BodyEvent::Cancel)) | Ok(None) => return,
                    Err(_) => {
                        send_herr(&shared, &id, "request body timed out");
                        return;
                    }
                }
            }
            buffer
        }
    };
    if cancel.load(Ordering::SeqCst) {
        return;
    }
    let shared_for_io = Arc::clone(&shared);
    let id_for_io = id.clone();
    let _ = tokio::task::spawn_blocking(move || {
        forward_http(
            &shared_for_io,
            &id_for_io,
            &cancel,
            &method,
            &path,
            &headers,
            &body,
        );
    })
    .await;
}

fn forward_http(
    shared: &Shared,
    id: &str,
    cancel: &AtomicBool,
    method: &str,
    path: &str,
    headers: &Map<String, Value>,
    body: &[u8],
) {
    if method.is_empty() || !method.bytes().all(is_http_tchar) {
        send_herr(shared, id, "invalid request method");
        return;
    }
    if !path.starts_with('/')
        || path
            .bytes()
            .any(|b| b <= 0x20 || b == 0x7f)
    {
        send_herr(shared, id, "invalid request path");
        return;
    }
    let mut stream = match TcpStream::connect_timeout(&shared.endpoint, CONNECT_TIMEOUT) {
        Ok(stream) => stream,
        Err(error) => {
            send_herr(shared, id, &format!("local daemon unreachable: {error}"));
            return;
        }
    };
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(HTTP_TIMEOUT));
    let _ = stream.set_write_timeout(Some(HTTP_TIMEOUT));
    let mut request = format!("{method} {path} HTTP/1.1\r\n");
    // Forward strictly validated, non-security headers before emitting the
    // daemon-owned headers, so a relay peer can never smuggle or override
    // `x-nexo-relay`, `authorization`, `host`, or `content-length`.
    for (raw_key, value) in headers {
        let Some(value) = value.as_str() else {
            continue;
        };
        if raw_key.is_empty() || !raw_key.bytes().all(is_http_tchar) {
            continue;
        }
        let key = raw_key.to_ascii_lowercase();
        if matches!(
            key.as_str(),
            "host"
                | "connection"
                | "authorization"
                | "proxy-authorization"
                | "content-length"
                | "transfer-encoding"
                | "upgrade"
                | "keep-alive"
                | "te"
                | "trailer"
                | "x-nexo-relay"
        ) {
            continue;
        }
        if value.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0) {
            continue;
        }
        request.push_str(&format!("{key}: {value}\r\n"));
    }
    request.push_str(&format!(
        "host: {}\r\nauthorization: Bearer {}\r\nx-nexo-relay: 1\r\nconnection: close\r\n",
        shared.endpoint, shared.token
    ));
    if !body.is_empty() || method != "GET" {
        request.push_str(&format!("content-length: {}\r\n", body.len()));
    }
    request.push_str("\r\n");
    if let Err(error) = stream.write_all(request.as_bytes()).and_then(|_| stream.write_all(body)) {
        send_herr(shared, id, &format!("local daemon write failed: {error}"));
        return;
    }
    let _ = stream.flush();

    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        if let Some(pos) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            break pos + 4;
        }
        if buffer.len() > MAX_HEAD_BYTES {
            send_herr(shared, id, "local daemon response head over the bound");
            return;
        }
        if cancel.load(Ordering::SeqCst) {
            return;
        }
        match stream.read(&mut chunk) {
            Ok(0) => {
                send_herr(shared, id, "local daemon closed before answering");
                return;
            }
            Ok(read) => buffer.extend_from_slice(&chunk[..read]),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => {
                send_herr(shared, id, &format!("local daemon read failed: {error}"));
                return;
            }
        }
    };
    let head_text = String::from_utf8_lossy(&buffer[..head_end - 4]).into_owned();
    let mut lines = head_text.lines();
    let status_line = lines.next().unwrap_or("");
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u64>().ok())
        .unwrap_or(502);
    let mut response_headers = Map::new();
    for line in lines {
        if let Some((key, value)) = line.split_once(':') {
            let key = key.trim().to_ascii_lowercase();
            if matches!(
                key.as_str(),
                "connection" | "keep-alive" | "transfer-encoding" | "upgrade"
            ) {
                continue;
            }
            response_headers.insert(key, Value::String(value.trim().to_owned()));
        }
    }
    send_json(
        shared,
        &json!({ "t": "hres", "id": id, "status": status, "headers": Value::Object(response_headers) }),
    );

    let rest = buffer.split_off(head_end);
    if !rest.is_empty() {
        for piece in rest.chunks(CHUNK_SIZE) {
            if cancel.load(Ordering::SeqCst) {
                return;
            }
            send_hchunk(shared, id, piece);
        }
    }
    loop {
        if cancel.load(Ordering::SeqCst) {
            return;
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                send_hchunk(shared, id, &chunk[..read]);
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => {
                send_herr(shared, id, &format!("local daemon stream failed: {error}"));
                return;
            }
        }
    }
    send_json(shared, &json!({ "t": "hend", "id": id }));
}

fn send_herr(shared: &Shared, id: &str, message: &str) {
    send_json(shared, &json!({ "t": "herr", "id": id, "message": message }));
}

fn send_json(shared: &Shared, payload: &Value) {
    let _ = shared.out_tx.send(Message::text(payload.to_string()));
}

fn send_hchunk(shared: &Shared, id: &str, bytes: &[u8]) {
    if shared.proto >= 2 {
        send_binary(shared, 1, id, bytes);
    } else {
        send_json(
            shared,
            &json!({
                "t": "hchunk",
                "id": id,
                "b": base64::engine::general_purpose::STANDARD.encode(bytes),
            }),
        );
    }
}

fn send_binary(shared: &Shared, kind: u8, id: &str, payload: &[u8]) {
    let id_bytes = id.as_bytes();
    if id_bytes.len() > 255 {
        return;
    }
    let mut frame = Vec::with_capacity(2 + id_bytes.len() + payload.len());
    frame.push(kind);
    frame.push(id_bytes.len() as u8);
    frame.extend_from_slice(id_bytes);
    frame.extend_from_slice(payload);
    let _ = shared.out_tx.send(Message::binary(frame));
}

struct TunnelCleanup {
    shared: Arc<Shared>,
    id: String,
    sender: mpsc::UnboundedSender<TunnelEvent>,
}

impl Drop for TunnelCleanup {
    fn drop(&mut self) {
        let mut tunnels = self.shared.tunnels.lock().expect("relay tunnels");
        if tunnels
            .get(&self.id)
            .is_some_and(|existing| existing.same_channel(&self.sender))
        {
            tunnels.remove(&self.id);
        }
    }
}

async fn handle_tunnel(
    shared: Arc<Shared>,
    id: String,
    path: String,
    in_tx: mpsc::UnboundedSender<TunnelEvent>,
    mut in_rx: mpsc::UnboundedReceiver<TunnelEvent>,
    _permit: OwnedSemaphorePermit,
) {
    let _cleanup = TunnelCleanup {
        shared: Arc::clone(&shared),
        id: id.clone(),
        sender: in_tx,
    };
    if !path.starts_with('/')
        || path
            .bytes()
            .any(|b| b <= 0x20 || b == 0x7f)
    {
        send_json(&shared, &json!({ "t": "werr", "id": id, "message": "invalid WebSocket path" }));
        return;
    }
    let url = format!("ws://{}{path}", shared.endpoint);
    let mut request = match url.into_client_request() {
        Ok(req) => req,
        Err(error) => {
            send_json(&shared, &json!({ "t": "werr", "id": id, "message": error.to_string() }));
            return;
        }
    };
    request
        .headers_mut()
        .insert("x-nexo-relay", HeaderValue::from_static("1"));

    let mut queued: Vec<TunnelEvent> = Vec::new();
    let connect_fut = tokio::time::timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(request));
    tokio::pin!(connect_fut);
    let local_ws = loop {
        tokio::select! {
            res = &mut connect_fut => {
                match res {
                    Ok(Ok((ws, _response))) => break ws,
                    Ok(Err(error)) => {
                        send_json(&shared, &json!({ "t": "werr", "id": id, "message": error.to_string() }));
                        return;
                    }
                    Err(_) => {
                        send_json(&shared, &json!({ "t": "werr", "id": id, "message": "local WebSocket timed out" }));
                        return;
                    }
                }
            }
            event = in_rx.recv() => {
                match event {
                    Some(TunnelEvent::Close) | None => return,
                    Some(other) => queued.push(other),
                }
            }
        }
    };

    let (mut sink, mut stream) = local_ws.split();
    send_json(&shared, &json!({ "t": "wopened", "id": id }));

    for event in queued {
        match event {
            TunnelEvent::Text(text) => {
                if sink.send(Message::text(text)).await.is_err() {
                    send_json(&shared, &json!({ "t": "wclose", "id": id, "code": 1011 }));
                    return;
                }
            }
            TunnelEvent::Binary(bytes) => {
                if sink.send(Message::binary(bytes)).await.is_err() {
                    send_json(&shared, &json!({ "t": "wclose", "id": id, "code": 1011 }));
                    return;
                }
            }
            TunnelEvent::Close => {
                let _ = sink.send(Message::Close(None)).await;
                return;
            }
        }
    }

    loop {
        tokio::select! {
            next = stream.next() => {
                match next {
                    Some(Ok(Message::Text(text))) => {
                        send_wmsg(&shared, &id, Some(text.as_str()), None);
                    }
                    Some(Ok(Message::Binary(bytes))) => {
                        send_wmsg(&shared, &id, None, Some(&bytes));
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        let _ = sink.send(Message::Pong(payload)).await;
                    }
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
                    Some(Ok(Message::Close(frame))) => {
                        let code = frame.as_ref().map(|f| u16::from(f.code)).unwrap_or(1000);
                        let reason = frame
                            .as_ref()
                            .map(|f| f.reason.to_string())
                            .unwrap_or_default();
                        send_json(&shared, &json!({ "t": "wclose", "id": id, "code": code, "reason": reason }));
                        break;
                    }
                    Some(Err(error)) => {
                        send_json(&shared, &json!({ "t": "wclose", "id": id, "code": 1011, "reason": error.to_string() }));
                        break;
                    }
                    None => {
                        send_json(&shared, &json!({ "t": "wclose", "id": id, "code": 1000 }));
                        break;
                    }
                }
            }
            event = in_rx.recv() => {
                match event {
                    Some(TunnelEvent::Text(text)) => {
                        if sink.send(Message::text(text)).await.is_err() {
                            send_json(&shared, &json!({ "t": "wclose", "id": id, "code": 1011 }));
                            break;
                        }
                    }
                    Some(TunnelEvent::Binary(bytes)) => {
                        if sink.send(Message::binary(bytes)).await.is_err() {
                            send_json(&shared, &json!({ "t": "wclose", "id": id, "code": 1011 }));
                            break;
                        }
                    }
                    Some(TunnelEvent::Close) | None => {
                        let _ = sink.send(Message::Close(None)).await;
                        break;
                    }
                }
            }
        }
    }
}

fn send_wmsg(shared: &Shared, id: &str, text: Option<&str>, binary: Option<&[u8]>) {
    if shared.proto >= 2 {
        if let Some(text) = text {
            send_binary(shared, 4, id, text.as_bytes());
        } else if let Some(binary) = binary {
            send_binary(shared, 3, id, binary);
        }
        return;
    }
    if let Some(text) = text {
        send_json(shared, &json!({ "t": "wmsg", "id": id, "s": text }));
    } else if let Some(binary) = binary {
        send_json(
            shared,
            &json!({
                "t": "wmsg",
                "id": id,
                "b": base64::engine::general_purpose::STANDARD.encode(binary),
            }),
        );
    }
}

fn sha256_hex(text: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(text.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn read_config(state_dir: &Path) -> RelayConfig {
    let text = match fs::read_to_string(state_dir.join(RELAY_CONFIG_FILE)) {
        Ok(text) => text,
        Err(_) => return RelayConfig::default(),
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn write_config(state_dir: &Path, config: &RelayConfig) -> Result<(), String> {
    let text = serde_json::to_string_pretty(config)
        .map_err(|error| format!("serialize relay config: {error}"))?;
    instance::write_private(state_dir, RELAY_CONFIG_FILE, &text)
        .map_err(|error| format!("write relay config: {error}"))
}
