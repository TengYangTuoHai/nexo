//! One connection: the handshake, the method table, and a bounded way out.
//!
//! Three kinds of thread per connection, and the split is the point:
//!
//! * the **reader** takes frames off the socket. It never waits on Pi — a request
//!   runs on its own worker, so a slow model cannot stall this client's keepalive
//!   or its next click;
//! * one **forwarder per subscription** moves events from the hub into the
//!   connection's outbound queue. This is where a subscription that has fallen
//!   behind is caught and told to resync;
//! * the **writer** owns the socket's write half, coalesces a burst into one write
//!   per entity, and is the only place that can time out on a stalled client.
//!
//! None of the three can block the store's writer thread or another connection. A
//! client that cannot keep up is resynced or disconnected — never waited for.

use crate::hub::{Hub, coalesce_key, coalesce_window, live_budget};
use crate::ws::{
    CLOSE_GOING_AWAY, CLOSE_NORMAL, CLOSE_POLICY, CLOSE_PROTOCOL_ERROR, Message, Ws, WsReader,
    WsWriter,
};
use nexo_proto::envelope::{ClientFrame, Response, ServerFrame, Welcome};
use nexo_proto::error::{Error, ErrorCode, Retry};
#[cfg(test)]
use nexo_proto::seq::Seq;
use nexo_proto::subscribe::{ResyncReason, Subscribe, Synchronized};
use nexo_proto::{MAX_FRAME_BYTES, MAX_PENDING_UPDATES, MIN_SUPPORTED_PROTOCOL, PROTOCOL_VERSION};
use nexo_service::Service;
use nexo_store::Store;
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::ErrorKind;
use std::net::{Shutdown, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::sync::mpsc::{
    Receiver, RecvTimeoutError, SyncSender, TryRecvError, TrySendError, sync_channel,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// A connection that has not introduced itself is not a client.
const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
/// The writer pings this often; a socket silent for twice that is gone.
const KEEPALIVE: Duration = Duration::from_secs(30);
/// A write that blocks this long means the peer stopped reading.
const WRITE_TIMEOUT: Duration = Duration::from_secs(15);
/// How long a forwarder waits for its hub queue before re-checking its flags.
const FORWARD_POLL: Duration = Duration::from_millis(100);
/// Subscriptions one connection may hold at once.
const MAX_SUBSCRIPTIONS_PER_CONNECTION: usize = 8;
/// Concurrent WebSocket request workers one connection may run at once.
const MAX_IN_FLIGHT_REQUESTS_PER_CONN: usize = 32;
/// Concurrent WebSocket request workers the daemon may run across all connections.
const MAX_IN_FLIGHT_REQUESTS: usize = 128;

/// One live connection, registered while it runs so a paired LAN client's
/// sessions can be closed when the client is revoked or LAN is turned off.
struct LiveSession {
    /// `None` for a loopback connection; `Some(client_id)` for a LAN one.
    owner: Option<String>,
    closing: Arc<AtomicBool>,
    /// A clone of the socket, kept only to shut it down from another thread.
    socket: TcpStream,
}

/// Removes a session from the registry when its connection ends, however it ended.
struct LiveSessionGuard {
    id: u64,
    context: Arc<Context>,
}

impl Drop for LiveSessionGuard {
    fn drop(&mut self) {
        let mut live = self
            .context
            .live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        live.remove(&self.id);
    }
}

/// Everything a session needs that outlives the connection.
pub struct Context {
    pub service: Arc<Service>,
    pub store: Arc<Store>,
    pub hub: Arc<Hub>,
    pub daemon_version: String,
    pub capabilities: Vec<String>,
    sessions: Arc<AtomicUsize>,
    in_flight_requests: Arc<AtomicUsize>,
    max_sessions: usize,
    live: Mutex<HashMap<u64, LiveSession>>,
    next_live: AtomicU64,
}

impl Context {
    #[must_use]
    pub fn new(
        service: Arc<Service>,
        store: Arc<Store>,
        hub: Arc<Hub>,
        daemon_version: String,
        capabilities: Vec<String>,
        max_sessions: usize,
    ) -> Self {
        Self {
            service,
            store,
            hub,
            daemon_version,
            capabilities,
            sessions: Arc::new(AtomicUsize::new(0)),
            in_flight_requests: Arc::new(AtomicUsize::new(0)),
            max_sessions,
            live: Mutex::new(HashMap::new()),
            next_live: AtomicU64::new(0),
        }
    }

    fn register_session(
        self: &Arc<Self>,
        owner: Option<String>,
        closing: Arc<AtomicBool>,
        socket: TcpStream,
    ) -> LiveSessionGuard {
        let id = self.next_live.fetch_add(1, Ordering::Relaxed);
        self.live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(
                id,
                LiveSession {
                    owner,
                    closing,
                    socket,
                },
            );
        LiveSessionGuard {
            id,
            context: Arc::clone(self),
        }
    }

    fn close_sessions_where(&self, matches: impl Fn(&str) -> bool) -> usize {
        let live = self
            .live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut closed = 0;
        for session in live.values() {
            let Some(owner) = session.owner.as_deref() else {
                continue;
            };
            if !matches(owner) {
                continue;
            }
            session.closing.store(true, Ordering::Relaxed);
            let _ = session.socket.shutdown(Shutdown::Both);
            closed += 1;
        }
        closed
    }

    /// Closes every live LAN connection belonging to `client_id`.
    pub fn revoke_client_sessions(&self, client_id: &str) -> usize {
        self.close_sessions_where(|owner| owner == client_id)
    }

    /// Closes every live LAN connection. Loopback and relay connections are not affected.
    pub fn close_lan_sessions(&self) -> usize {
        self.close_sessions_where(|owner| owner != crate::relay::RELAY_OWNER)
    }

    /// Closes every live connection opened through the outbound relay tunnel.
    pub fn close_relay_sessions(&self) -> usize {
        self.close_sessions_where(|owner| owner == crate::relay::RELAY_OWNER)
    }

    /// Closes every live WebSocket session (both loopback and LAN) during daemon shutdown.
    pub fn close_all_sessions(&self) -> usize {
        let live = self
            .live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut closed = 0;
        for session in live.values() {
            session.closing.store(true, Ordering::Relaxed);
            let _ = session.socket.shutdown(Shutdown::Both);
            closed += 1;
        }
        closed
    }

    /// Takes one of the daemon's session slots, releasing it when the returned
    /// guard drops. Each session is two threads plus one per subscription, so
    /// the ceiling is what keeps a runaway client from growing the process until
    /// the daemon is swapped out — the GUI that asked too loudly is the one told
    /// to go away, not the Pi stream.
    fn enter(&self) -> Option<Slot> {
        if self.sessions.fetch_add(1, Ordering::SeqCst) >= self.max_sessions {
            self.sessions.fetch_sub(1, Ordering::SeqCst);
            return None;
        }
        Some(Slot(Arc::clone(&self.sessions)))
    }
}

struct Slot(Arc<AtomicUsize>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn try_acquire_slot(counter: &Arc<AtomicUsize>, limit: usize) -> Option<Slot> {
    let mut current = counter.load(Ordering::Relaxed);
    loop {
        if current >= limit {
            return None;
        }
        match counter.compare_exchange_weak(
            current,
            current + 1,
            Ordering::SeqCst,
            Ordering::Relaxed,
        ) {
            Ok(_) => return Some(Slot(Arc::clone(counter))),
            Err(actual) => current = actual,
        }
    }
}

struct RequestPermit {
    _conn: Slot,
    _global: Slot,
}

fn acquire_request_permit(
    conn_counter: &Arc<AtomicUsize>,
    global_counter: &Arc<AtomicUsize>,
) -> Option<RequestPermit> {
    let conn = try_acquire_slot(conn_counter, MAX_IN_FLIGHT_REQUESTS_PER_CONN)?;
    let global = try_acquire_slot(global_counter, MAX_IN_FLIGHT_REQUESTS)?;
    Some(RequestPermit {
        _conn: conn,
        _global: global,
    })
}

/// The protocol versions this daemon will talk.
#[must_use]
pub fn served_versions() -> Vec<u32> {
    (MIN_SUPPORTED_PROTOCOL..=PROTOCOL_VERSION).collect()
}

/// One item on its way out to the writer thread.
///
/// The subscription tag is not decoration: coalescing keeps the newest state
/// per entity, and two subscriptions watching the same thread must not merge
/// into one frame.
enum OutboundPayload {
    Frame(ServerFrame),
    Pong(Vec<u8>),
    Close,
}

struct Outbound {
    subscription_id: Option<String>,
    payload: OutboundPayload,
}

/// An outbound item serialized at most once before it reaches the socket.
enum Prepared {
    Text(String),
    Pong(Vec<u8>),
    Close,
}

enum CarryItem {
    Raw(Outbound),
    Prepared(Prepared),
}

/// A live subscription: its hub handle, the flags its forwarder watches, and the
/// forwarder itself.
struct Subscription {
    stop: Arc<AtomicBool>,
    forwarder: JoinHandle<()>,
}

impl Subscription {
    fn close(self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.forwarder.join();
    }
}

/// Runs one connection to completion. `client` is the paired LAN client that
/// opened it, or `None` for a loopback connection.
pub fn run(socket: TcpStream, context: Arc<Context>, client: Option<String>) {
    run_checked(socket, context, client, |_| true);
}

/// Runs one connection to completion, verifying `is_client_active` *after* the
/// session is registered with `Context` so a concurrent LAN revocation cannot
/// slip between ticket redemption and registration.
pub fn run_checked(
    socket: TcpStream,
    context: Arc<Context>,
    client: Option<String>,
    is_client_active: impl FnOnce(&str) -> bool,
) {
    let control = match socket.try_clone() {
        Ok(control) => control,
        Err(_) => return,
    };
    let mut ws = match Ws::new(socket) {
        Ok(ws) => ws,
        Err(_) => return,
    };
    let Some(_slot) = context.enter() else {
        log(&format!(
            "at the connection ceiling of {}",
            context.max_sessions
        ));
        let _ = ws
            .writer
            .send_close(CLOSE_GOING_AWAY, "this daemon is at its connection ceiling");
        return;
    };
    let (outbound, queue) = sync_channel(MAX_PENDING_UPDATES * 2);
    let closing = Arc::new(AtomicBool::new(false));
    let reader_done = Arc::new(AtomicBool::new(false));
    let owner_check = client.clone();
    let _live = context.register_session(client, Arc::clone(&closing), control);
    if let Some(client_id) = owner_check.as_deref()
        && !is_client_active(client_id)
    {
        let _ = ws
            .writer
            .send_close(CLOSE_POLICY, "LAN client access revoked");
        let _ = ws.writer.shutdown_read();
        return;
    }
    // Why the connection is ending, so the socket gets a close frame carrying
    // that reason instead of a reset. A client that sees a reset cannot tell a
    // refused handshake from a network fault.
    let close_code = Arc::new(AtomicU16::new(CLOSE_NORMAL));

    let writer_closing = Arc::clone(&closing);
    let writer_done = Arc::clone(&reader_done);
    let writer_code = Arc::clone(&close_code);
    let mut ws_writer = ws.writer;
    let writer = thread::spawn(move || {
        let outcome = write_loop(
            &mut ws_writer,
            queue,
            &writer_closing,
            &writer_done,
            &writer_code,
            KEEPALIVE,
        );
        if outcome.is_err() {
            // A failed write means the socket is unusable. Shut down the shared
            // socket immediately so the reader parked in `read` wakes up instead
            // of hanging until the keepalive timeout expires.
            writer_closing.store(true, Ordering::Relaxed);
            let _ = ws_writer.shutdown_read();
        }
        outcome
    });

    let subscriptions = reader_loop(context, ws.reader, &outbound, &closing, &close_code);
    for subscription in subscriptions.into_values() {
        subscription.close();
    }
    // Enqueue an explicit close signal so the writer sends the close frame and
    // exits promptly even if detached request workers still hold cloned senders.
    // If the queue is already full, raise `reader_done` so the writer does not
    // wait for it to drain behind those workers.
    if outbound
        .try_send(Outbound {
            subscription_id: None,
            payload: OutboundPayload::Close,
        })
        .is_err()
    {
        reader_done.store(true, Ordering::Release);
    }
    drop(outbound);
    let _ = writer.join();
    closing.store(true, Ordering::Relaxed);
}

/* ------------------------------------------------------------------ reader ---- */

fn reader_loop(
    context: Arc<Context>,
    mut reader: WsReader,
    outbound: &SyncSender<Outbound>,
    closing: &AtomicBool,
    close_code: &AtomicU16,
) -> HashMap<String, Subscription> {
    let mut subscriptions: HashMap<String, Subscription> = HashMap::new();
    let in_flight = Arc::new(AtomicUsize::new(0));

    if !handshake(&context, &mut reader, outbound, close_code) {
        return subscriptions;
    }
    // Past the handshake a socket is expected to idle. The writer's ping is what
    // proves the peer is alive, and the pong resets this deadline.
    let _ = reader.set_read_timeout(Some(KEEPALIVE * 2));

    while !closing.load(Ordering::Relaxed) {
        let text = match reader.read() {
            Ok(Some(Message::Text(text))) => text,
            Ok(Some(Message::Ping(payload))) => {
                if send_pong(outbound, payload).is_err() {
                    break;
                }
                continue;
            }
            Ok(Some(Message::Close { code, reason })) => {
                log(&format!("client closed {code} {reason}"));
                break;
            }
            Ok(None) => break,
            Err(error) => {
                if matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) {
                    log(&format!("socket went silent: {error}"));
                }
                break;
            }
        };

        let frame = match serde_json::from_str::<ClientFrame>(&text) {
            Ok(frame) => frame,
            Err(error) => {
                // A frame the protocol does not describe is not something to
                // guess at: the connection's view of the stream is no longer
                // trustworthy.
                log(&format!("frame the protocol does not describe: {error}"));
                close_code.store(CLOSE_PROTOCOL_ERROR, Ordering::Relaxed);
                break;
            }
        };

        match frame {
            ClientFrame::Hello { hello } => {
                // A second hello means the client lost its own state mid-socket.
                // Re-handshaking would leave its subscriptions pointing at a
                // conversation that no longer exists.
                log(&format!("hello after hello from {}", hello.client_version));
                break;
            }
            ClientFrame::Request { request } => {
                let Some(permit) = acquire_request_permit(&in_flight, &context.in_flight_requests)
                else {
                    let response = Response::failed(
                        &request.command_id,
                        Error::new(
                            ErrorCode::Capacity,
                            "too many in-flight requests; retry shortly",
                            Retry::SameCommand,
                        ),
                    );
                    if send(outbound, None, ServerFrame::Response { response }).is_err() {
                        break;
                    }
                    continue;
                };
                let context = Arc::clone(&context);
                let outbound = outbound.clone();
                thread::spawn(move || {
                    let _permit = permit;
                    // Pi can take tens of seconds. Running here, off the reader,
                    // is what keeps this client's keepalive and next click moving.
                    let response = context.service.execute_with_progress(&request, |progress| {
                        match progress {
                            nexo_service::ServiceProgress::Accepted(accepted) => {
                                // A disconnected client cannot revoke durable admission.
                                let _ = send(&outbound, None, ServerFrame::Accepted { accepted });
                            }
                            nexo_service::ServiceProgress::RuntimeReady { thread_id } => {
                                start_fold(&context, &thread_id);
                            }
                        }
                    });
                    if request.method.is_terminal() {
                        let _ = send(&outbound, None, ServerFrame::Response { response });
                        return;
                    }
                    // A thread the request *created* names itself in the answer,
                    // not in the payload, and its runtime needs a fold thread the
                    // same moment a client could next ask it something.
                    let mut thread_ids = touched_threads(&request.payload);
                    if let Some(data) = &response.data {
                        thread_ids.extend(touched_threads(data));
                    }
                    let _ = send(&outbound, None, ServerFrame::Response { response });
                    for thread_id in thread_ids {
                        start_fold(&context, &thread_id);
                    }
                });
            }
            ClientFrame::Subscribe { subscribe } => {
                if let Some(previous) = subscriptions.remove(&subscribe.subscription_id) {
                    previous.close();
                }
                if subscriptions.len() >= MAX_SUBSCRIPTIONS_PER_CONNECTION {
                    // Every subscription is a thread and a queue of its own. A
                    // client asking for more than this is not watching the app.
                    log(&format!(
                        "refusing subscription {}: {} already open",
                        subscribe.subscription_id,
                        subscriptions.len()
                    ));
                    close_code.store(CLOSE_POLICY, Ordering::Relaxed);
                    break;
                }
                match open_subscription(&context, subscribe, outbound) {
                    Some((id, subscription)) => {
                        subscriptions.insert(id, subscription);
                    }
                    None => break,
                }
            }
            ClientFrame::Unsubscribe { subscription_id } => {
                if let Some(subscription) = subscriptions.remove(&subscription_id) {
                    subscription.close();
                }
            }
            ClientFrame::Ping { at_ms } => {
                if send(outbound, None, ServerFrame::Pong { at_ms }).is_err() {
                    break;
                }
            }
        }
    }
    subscriptions
}

/// `hello` → `welcome`, or a version refusal. `false` means hang up.
fn handshake(
    context: &Context,
    reader: &mut WsReader,
    outbound: &SyncSender<Outbound>,
    close_code: &AtomicU16,
) -> bool {
    let deadline = Instant::now() + HELLO_TIMEOUT;
    let first = loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            log("handshake timed out");
            return false;
        }
        let _ = reader.set_read_timeout(Some(remaining));
        match reader.read() {
            Ok(Some(Message::Text(text))) => break text,
            Ok(Some(Message::Ping(payload))) => {
                if send_pong(outbound, payload).is_err() {
                    return false;
                }
            }
            Ok(Some(Message::Close { .. })) | Ok(None) => return false,
            Err(error) => {
                log(&format!("handshake read: {error}"));
                return false;
            }
        }
    };
    let hello = match serde_json::from_str::<ClientFrame>(&first) {
        Ok(ClientFrame::Hello { hello }) => hello,
        Ok(_) => {
            log("the first frame was not hello");
            return false;
        }
        Err(error) => {
            log(&format!("unparseable hello: {error}"));
            return false;
        }
    };

    if !served_versions().contains(&hello.protocol_version) {
        close_code.store(CLOSE_PROTOCOL_ERROR, Ordering::Relaxed);
        let _ = send(
            outbound,
            None,
            ServerFrame::VersionUnsupported {
                error: Error::version_unsupported(
                    hello.protocol_version,
                    &served_versions(),
                    &context.daemon_version,
                ),
            },
        );
        return false;
    }

    let store = match context.store.info() {
        Ok(info) => info,
        Err(error) => {
            log(&format!("the store is not readable: {error}"));
            return false;
        }
    };
    send(
        outbound,
        None,
        ServerFrame::Welcome {
            welcome: Welcome {
                protocol_version: PROTOCOL_VERSION,
                store,
                capabilities: context.capabilities.clone(),
            },
        },
    )
    .is_ok()
}

/* ------------------------------------------------------------ subscribe ---- */

/// Opens a subscription: register, snapshot, replay, `synchronized`, live.
///
/// Registering *before* the read is what closes the race where an event commits
/// between the snapshot and the moment the client starts listening: those events
/// queue up behind the handshake, and the floor drops the ones the snapshot
/// already reflects.
///
/// `None` means the subscription did not open — either it was refused with
/// `resyncRequired`, or the socket is gone.
fn open_subscription(
    context: &Context,
    subscribe: Subscribe,
    outbound: &SyncSender<Outbound>,
) -> Option<(String, Subscription)> {
    let id = subscribe.subscription_id.clone();
    let scope = subscribe.scope.clone();
    let handle = context.hub.add(&id, scope);

    let initial = match context.store.initialize(subscribe) {
        Ok(initial) => initial,
        Err(error) => {
            log(&format!("initial view for {id}: {error}"));
            return None;
        }
    };
    let through = initial.through_seq();
    let frame = match initial {
        nexo_store::InitialView::Snapshot(snapshot) => {
            context.hub.remember_threads(&snapshot.threads.items);
            ServerFrame::Snapshot { snapshot }
        }
        nexo_store::InitialView::Replay(replay) => ServerFrame::Replay { replay },
    };
    if send(outbound, Some(id.clone()), frame).is_err() {
        return None;
    }

    if send(
        outbound,
        Some(id.clone()),
        ServerFrame::Synchronized {
            synchronized: Synchronized {
                subscription_id: id.clone(),
                through_seq: through,
                store_id: context.store.store_id(),
            },
        },
    )
    .is_err()
    {
        return None;
    }

    let stop = Arc::new(AtomicBool::new(false));
    let floor = Arc::new(AtomicU64::new(through.get()));
    let forwarder = spawn_forwarder(
        handle,
        id.clone(),
        Arc::clone(&stop),
        floor,
        outbound.clone(),
        context,
    );
    Some((id, Subscription { stop, forwarder }))
}

/* ------------------------------------------------------------- forwarder ---- */

fn spawn_forwarder(
    handle: crate::hub::Handle,
    id: String,
    stop: Arc<AtomicBool>,
    floor: Arc<AtomicU64>,
    outbound: SyncSender<Outbound>,
    context: &Context,
) -> JoinHandle<()> {
    let hub = Arc::clone(&context.hub);
    thread::spawn(move || {
        loop {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            if handle.overfull.load(Ordering::Relaxed) {
                // This client is behind. It is told once, and this subscription
                // is over: a half-updated view is worse than an explicit "start
                // again", and the other subscriptions never noticed.
                // Blocking on purpose: a full queue means the writer is behind,
                // and dropping the one frame that tells the client to start over
                // would leave it holding a quietly incomplete view forever. If
                // the socket is gone, the send fails and this thread ends.
                let _ = outbound.send(Outbound {
                    subscription_id: Some(id.clone()),
                    payload: OutboundPayload::Frame(ServerFrame::ResyncRequired {
                        resync_required: hub.resync_required(&id, ResyncReason::GapTooWide),
                    }),
                });
                break;
            }

            let frame = match handle.receiver.try_recv() {
                Ok(frame) => Some(frame),
                Err(TryRecvError::Empty) => match handle.receiver.recv_timeout(FORWARD_POLL) {
                    Ok(frame) => Some(frame),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => break,
                },
                Err(TryRecvError::Disconnected) => break,
            };
            let Some(frame) = frame else { continue };

            if let ServerFrame::Update { update } = &frame
                && update.through_seq.get() <= floor.load(Ordering::Relaxed)
            {
                // Already reflected in the snapshot or the replay.
                continue;
            }
            match outbound.try_send(Outbound {
                subscription_id: Some(id.clone()),
                payload: OutboundPayload::Frame(frame),
            }) {
                Ok(()) => {}
                Err(TrySendError::Full(_)) => {
                    // The writer is not draining. Marking this subscription
                    // overfull ends it; the store and the other clients do not
                    // wait for a slow socket.
                    handle.overfull.store(true, Ordering::Relaxed);
                }
                Err(TrySendError::Disconnected(_)) => break,
            }
        }
    })
}

/* ----------------------------------------------------------------- writer ---- */

fn write_loop(
    writer: &mut WsWriter,
    queue: Receiver<Outbound>,
    closing: &AtomicBool,
    reader_done: &AtomicBool,
    close_code: &AtomicU16,
    keepalive: Duration,
) -> std::io::Result<()> {
    let _ = writer.set_write_timeout(Some(WRITE_TIMEOUT));
    // Items taken past the live-stream budget, written next round. Keeping them
    // here rather than in the queue means a chatty subscription cannot make one
    // write pass hold an unbounded batch.
    let mut carry: VecDeque<CarryItem> = VecDeque::new();
    let mut next_ping = Instant::now() + keepalive;

    while !closing.load(Ordering::Relaxed) {
        if reader_done.load(Ordering::Acquire) {
            let _ = writer.send_close(close_code.load(Ordering::Relaxed), "connection closed");
            break;
        }
        let remaining = next_ping.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            writer.send_ping(b"nexo")?;
            next_ping = Instant::now() + keepalive;
            continue;
        }
        let batch = match carry.pop_front() {
            Some(item) => vec![match item {
                CarryItem::Raw(out) => prepare(out)?,
                CarryItem::Prepared(prepared) => prepared,
            }],
            None => match queue.recv_timeout(remaining) {
                Ok(first) => take_batch(first, &queue, &mut carry)?,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => {
                    // The conversation is over. Say so on the wire: a reset
                    // leaves a client guessing whether it was refused or cut off.
                    let _ =
                        writer.send_close(close_code.load(Ordering::Relaxed), "connection closed");
                    break;
                }
            },
        };
        for item in batch {
            match item {
                Prepared::Text(text) => {
                    if text.len() > MAX_FRAME_BYTES {
                        log(&format!("a {} byte frame is over the bound", text.len()));
                        return Err(std::io::Error::new(
                            ErrorKind::InvalidData,
                            "frame over the protocol bound",
                        ));
                    }
                    writer.send_text(&text)?;
                }
                Prepared::Pong(payload) => {
                    writer.send_pong(&payload)?;
                }
                Prepared::Close => {
                    let _ =
                        writer.send_close(close_code.load(Ordering::Relaxed), "connection closed");
                    return Ok(());
                }
            }
        }
    }
    Ok(())
}

/// One write pass: coalesce, then serialize each frame once and cut the batch
/// at the live-stream budget.
fn take_batch(
    first: Outbound,
    queue: &Receiver<Outbound>,
    carry: &mut VecDeque<CarryItem>,
) -> std::io::Result<Vec<Prepared>> {
    let (max_items, max_bytes) = live_budget();
    let mut batch = coalesce(first, queue);
    let overflow = if batch.len() > max_items {
        batch.split_off(max_items)
    } else {
        Vec::new()
    };
    let mut prepared = Vec::with_capacity(batch.len());
    let mut bytes = 0usize;
    let mut spilling = false;
    for (index, out) in batch.into_iter().enumerate() {
        let item = prepare(out)?;
        if let Prepared::Text(ref text) = item {
            bytes += text.len();
        }
        if !spilling && index > 0 && bytes > max_bytes {
            spilling = true;
        }
        if spilling {
            carry.push_back(CarryItem::Prepared(item));
        } else {
            prepared.push(item);
        }
    }
    for out in overflow {
        carry.push_back(CarryItem::Raw(out));
    }
    Ok(prepared)
}

fn prepare(out: Outbound) -> std::io::Result<Prepared> {
    match out.payload {
        OutboundPayload::Frame(frame) => {
            let text = serde_json::to_string(&frame)
                .map_err(|error| std::io::Error::new(ErrorKind::InvalidData, error.to_string()))?;
            Ok(Prepared::Text(text))
        }
        OutboundPayload::Pong(payload) => Ok(Prepared::Pong(payload)),
        OutboundPayload::Close => Ok(Prepared::Close),
    }
}

/// Takes what is waiting, keeping only the newest state of each entity.
///
/// The window is short on purpose: it turns a burst of text deltas into one write
/// per row without making a click feel slow.
///
/// It is entered only for a frame the window can merge. A response, a snapshot, or
/// the end of a replay carries no entity, so nothing that arrives later could
/// collapse it — sitting in the window for one would delay the answer to this
/// client's own request for no reason. That is a fixed 50 ms on every click, and it
/// is why a page the store reads in 4 ms took 75 ms to come back. A row a person's
/// own action wrote is the same case: only Pi's records come in bursts.
///
/// The window is never *waited out* empty. Frames already queued are gathered at
/// once; the wait happens only while another frame is still arriving, and the
/// first arrival ends it. A lone status change therefore leaves on the same pass
/// it arrived on, while a burst still coalesces to one write per row.
fn coalesce(first: Outbound, queue: &Receiver<Outbound>) -> Vec<Outbound> {
    let mut frames = vec![first];
    if !coalescible(&frames[0]) {
        return frames;
    }
    // Gather what is already queued, so a burst that arrived together is one batch
    // without any waiting at all.
    while frames.len() < MAX_PENDING_UPDATES {
        match queue.try_recv() {
            Ok(frame) => frames.push(frame),
            Err(TryRecvError::Empty) => break,
            Err(TryRecvError::Disconnected) => break,
        }
    }
    // Only a frame still arriving is worth holding for. The first one ends the
    // wait: the frames after it join the same batch, and the next pass gathers
    // them the same way.
    let deadline = Instant::now() + coalesce_window();
    if frames.len() < MAX_PENDING_UPDATES {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if !remaining.is_zero()
            && let Ok(frame) = queue.recv_timeout(remaining)
        {
            frames.push(frame);
        }
    }

    let mut seen: HashSet<(String, nexo_proto::events::EntityKey)> = HashSet::new();
    let mut kept = Vec::with_capacity(frames.len());
    for out in frames.into_iter().rev() {
        if !coalescible(&out) {
            seen.clear();
        }
        let key = match &out.payload {
            OutboundPayload::Frame(frame) => out
                .subscription_id
                .as_ref()
                .and_then(|subscription_id| coalesce_key(subscription_id, frame)),
            OutboundPayload::Pong(_) | OutboundPayload::Close => None,
        };
        if let Some(key) = key
            && !seen.insert(key)
        {
            continue;
        }
        kept.push(out);
    }
    kept.reverse();
    kept
}

/// Whether sitting in the window could merge this frame with a later one.
///
/// A frame carrying the result of a person's own action is not one of them. Only
/// Pi's records arrive in bursts — a turn's text, a call's output — and a click has
/// nothing behind it to merge with, so waiting out the window for one is a fixed
/// cost on every send, rename and settle. The event says where it came from, so the
/// rule needs no second signal to agree with: `command_id` is the action's.
fn coalescible(out: &Outbound) -> bool {
    let OutboundPayload::Frame(frame) = &out.payload else {
        return false;
    };
    let ServerFrame::Update { update } = frame else {
        return false;
    };
    if update.events.iter().any(|event| event.command_id.is_some()) {
        return false;
    }
    out.subscription_id
        .as_ref()
        .is_some_and(|subscription_id| coalesce_key(subscription_id, frame).is_some())
}

/* ---------------------------------------------------------------- plumbing ---- */

fn send(
    outbound: &SyncSender<Outbound>,
    subscription_id: Option<String>,
    frame: ServerFrame,
) -> Result<(), ()> {
    outbound
        .send(Outbound {
            subscription_id,
            payload: OutboundPayload::Frame(frame),
        })
        .map_err(|_| ())
}

fn send_pong(outbound: &SyncSender<Outbound>, payload: Vec<u8>) -> Result<(), ()> {
    outbound
        .send(Outbound {
            subscription_id: None,
            payload: OutboundPayload::Pong(payload),
        })
        .map_err(|_| ())
}

/// Which threads a request is about, so a fold thread can be started for them.
fn touched_threads(payload: &Value) -> Vec<String> {
    payload
        .get("threadId")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .into_iter()
        .collect()
}

/// Starts the thread that folds this runtime's records, if a runtime was started
/// for it. `take_records` hands the stream out exactly once, so asking for a
/// thread with no new runtime does nothing.
fn start_fold(context: &Arc<Context>, thread_id: &str) {
    if let Some(records) = context.service.take_records(thread_id) {
        let service = Arc::clone(&context.service);
        let thread_id = thread_id.to_owned();
        thread::spawn(move || service.fold(&thread_id, &records));
    }
}

fn log(message: &str) {
    eprintln!("[nexo-daemon session] {message}");
}

#[cfg(test)]
mod tests {
    use super::*;
    use nexo_proto::entities::{AgentKind, PI_FULL_ACCESS, ThreadShell};
    use nexo_proto::events::{EventBody, ThreadEvent};

    fn shell_event(thread_id: &str, title: &str, seq: u64) -> ServerFrame {
        ServerFrame::Update {
            update: nexo_proto::fixtures::live_update(ThreadEvent {
                seq: Seq::new(seq).expect("seq"),
                epoch: None,
                epoch_seq: None,
                thread_id: thread_id.to_owned(),
                at_ms: 1_700_000_000_000,
                command_id: None,
                body: EventBody::ThreadUpsert {
                    thread: Box::new(ThreadShell {
                        id: thread_id.to_owned(),
                        project_id: "local".to_owned(),
                        agent: AgentKind::Pi,
                        work_mode: PI_FULL_ACCESS.to_owned(),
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
                        created_at_ms: 1_700_000_000_000,
                        updated_at_ms: 1_700_000_000_000,
                        settled_at_ms: None,
                        unsettled_at_ms: None,
                        pinned_at_ms: None,
                        archived_at_ms: None,
                        deleted_at_ms: None,
                        through_seq: Seq::ZERO,
                    }),
                },
            }),
        }
    }

    fn outbound(subscription: &str, frame: ServerFrame) -> Outbound {
        Outbound {
            subscription_id: Some(subscription.to_owned()),
            payload: OutboundPayload::Frame(frame),
        }
    }

    #[test]
    fn a_busy_subscription_still_receives_transport_pings() {
        use std::net::TcpListener;
        use tungstenite::{Message, WebSocket, protocol::Role};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let peer = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut client = WebSocket::from_raw_socket(peer, Role::Client, None);
        let mut writer = Ws::new(listener.accept().unwrap().0).unwrap().writer;
        let (sender, queue) = sync_channel(8);
        let keepalive = Duration::from_millis(100);
        thread::scope(|scope| {
            scope.spawn(|| {
                write_loop(
                    &mut writer,
                    queue,
                    &AtomicBool::new(false),
                    &AtomicBool::new(false),
                    &AtomicU16::new(CLOSE_NORMAL),
                    keepalive,
                )
                .unwrap();
            });
            scope.spawn(move || {
                for seq in 1..=50 {
                    sender.send(outbound("s-1", shell_event("t-1", "writing", seq))).unwrap();
                    thread::sleep(Duration::from_millis(5));
                }
            });
            let mut updates = 0;
            let mut ping_during_stream = false;
            loop {
                match client.read().unwrap() {
                    Message::Text(_) => updates += 1,
                    Message::Ping(_) if updates > 0 => {
                        ping_during_stream = true;
                        break;
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            assert!(ping_during_stream, "continuous updates displaced the heartbeat");
        });
    }

    fn title_of(out: &Outbound) -> String {
        match &out.payload {
            OutboundPayload::Frame(ServerFrame::Update { update }) => match &update.events[0].body {
                EventBody::ThreadUpsert { thread } => thread.title.clone(),
                other => panic!("unexpected body {other:?}"),
            },
            _ => panic!("unexpected outbound payload"),
        }
    }

    #[test]
    fn a_burst_for_one_row_is_written_once_with_its_newest_state() {
        let (sender, receiver) = sync_channel(8);
        for title in ["one", "two", "three"] {
            sender
                .send(outbound("s-1", shell_event("t-1", title, 1)))
                .expect("queue");
        }
        drop(sender);

        let batch = coalesce(receiver.recv().expect("first"), &receiver);
        assert_eq!(batch.len(), 1, "three writes to one row, one frame out");
        assert_eq!(title_of(&batch[0]), "three");
    }

    #[test]
    fn two_subscriptions_never_share_a_coalesced_frame() {
        let (sender, receiver) = sync_channel(8);
        sender
            .send(outbound("s-1", shell_event("t-1", "one", 1)))
            .expect("queue");
        sender
            .send(outbound("s-2", shell_event("t-1", "one", 1)))
            .expect("queue");
        drop(sender);

        let batch = coalesce(receiver.recv().expect("first"), &receiver);
        assert_eq!(batch.len(), 2, "each subscription gets its own copy");
    }

    #[test]
    fn different_rows_are_not_merged() {
        let (sender, receiver) = sync_channel(8);
        sender
            .send(outbound("s-1", shell_event("t-1", "one", 1)))
            .expect("queue");
        sender
            .send(outbound("s-1", shell_event("t-2", "two", 2)))
            .expect("queue");
        drop(sender);

        let batch = coalesce(receiver.recv().expect("first"), &receiver);
        assert_eq!(batch.len(), 2);
    }

    #[test]
    fn a_transaction_batch_is_a_barrier_for_entity_coalescing() {
        let (sender, receiver) = sync_channel(8);
        let mut transaction = shell_event("t-1", "inside", 2);
        if let ServerFrame::Update { update } = &mut transaction {
            let mut second = update.events[0].clone();
            second.seq = Seq::new(3).unwrap();
            update.events.push(second);
            update.through_seq = Seq::new(3).unwrap();
        }
        for frame in [
            shell_event("t-1", "before", 1),
            transaction,
            shell_event("t-1", "after", 4),
        ] {
            sender.send(outbound("s-1", frame)).expect("queue");
        }
        drop(sender);
        let batch = coalesce(receiver.recv().unwrap(), &receiver);
        assert_eq!(batch.len(), 3, "no entity may move across an atomic update");
        assert_eq!(title_of(&batch[0]), "before");
        assert_eq!(title_of(&batch[1]), "inside");
        assert_eq!(title_of(&batch[2]), "after");
    }

    #[test]
    fn a_frame_no_window_could_merge_is_written_without_waiting_for_one() {
        // The window exists to collapse repeated writes to one entity. A response
        // is not such an entity, and holding it in the window is a fixed delay on
        // every request the client made — which is what this pins down.
        let (sender, receiver) = sync_channel(8);
        sender
            .send(Outbound {
                subscription_id: None,
                payload: OutboundPayload::Frame(ServerFrame::Response {
                    response: nexo_proto::envelope::Response::ok("c-1", serde_json::json!({})),
                }),
            })
            .expect("queue");
        // A second frame is waiting behind it, so a window that was entered would
        // be filled rather than merely timed.
        sender
            .send(outbound("s-1", shell_event("t-1", "one", 1)))
            .expect("queue");

        let started = Instant::now();
        let batch = coalesce(receiver.recv().expect("first"), &receiver);
        let waited = started.elapsed();
        drop(sender);

        assert_eq!(batch.len(), 1, "the response is written on its own");
        assert!(
            waited < coalesce_window(),
            "a response must not sit in the coalescing window: waited {waited:?}"
        );
    }

    #[test]
    fn a_persons_own_action_does_not_wait_out_the_window() {
        // The window is for a run's burst of records. A click has nothing behind it,
        // and its row is what the person is waiting for, so it goes out at once.
        let (sender, receiver) = sync_channel(8);
        let mut commanded = shell_event("t-1", "renamed", 1);
        if let ServerFrame::Update { update } = &mut commanded {
            update.events[0].command_id = Some("cmd-1".to_owned());
        }
        sender.send(outbound("s-1", commanded)).expect("queue");
        // A record of Pi's is waiting behind it: a window that was entered would be
        // filled rather than merely timed.
        sender
            .send(outbound("s-1", shell_event("t-1", "a record", 2)))
            .expect("queue");

        let started = Instant::now();
        let batch = coalesce(receiver.recv().expect("first"), &receiver);
        let waited = started.elapsed();
        drop(sender);

        assert_eq!(batch.len(), 1, "the action's own row is written on its own");
        assert!(
            waited < coalesce_window(),
            "a send must not sit in the coalescing window: waited {waited:?}"
        );
    }

    #[test]
    fn a_lone_status_change_is_written_without_waiting_out_the_window() {
        // A status change arrives alone: nothing is queued behind it, so the window
        // must not be waited out for one. A burst still coalesces, which the next
        // case pins down; this is the frame that used to sit for the whole window.
        let (sender, receiver) = sync_channel(8);
        sender
            .send(outbound("s-1", shell_event("t-1", "running", 1)))
            .expect("queue");
        // A frame of another entity is already queued, so a window that was entered
        // would be filled rather than merely timed — and still must not be waited out.
        sender
            .send(outbound("s-1", shell_event("t-2", "two", 2)))
            .expect("queue");
        drop(sender);

        let started = Instant::now();
        let batch = coalesce(receiver.recv().expect("first"), &receiver);
        let waited = started.elapsed();

        assert_eq!(
            batch.len(),
            2,
            "two distinct rows are both written, neither held for the window"
        );
        assert!(
            waited < coalesce_window(),
            "a lone status change must not sit in the coalescing window: waited {waited:?}"
        );
    }

    #[test]
    fn a_burst_that_arrives_apart_is_still_coalesced() {
        // The window is not gone: a frame that is still arriving is worth holding
        // for, and the frames after it join the same batch. Only the empty wait is
        // gone — a frame already in the queue is gathered without any waiting.
        let (sender, receiver) = sync_channel(8);
        sender
            .send(outbound("s-1", shell_event("t-1", "one", 1)))
            .expect("queue");
        // A frame of the same row arrives after the first is taken, so the window
        // is entered and the late frame joins the batch instead of waiting for the
        // next pass.
        let late = thread::spawn({
            let sender = sender.clone();
            move || {
                thread::sleep(Duration::from_millis(5));
                sender
                    .send(outbound("s-1", shell_event("t-1", "two", 2)))
                    .expect("queue");
            }
        });

        let batch = coalesce(receiver.recv().expect("first"), &receiver);
        late.join().expect("late frame");
        drop(sender);

        assert_eq!(
            batch.len(),
            1,
            "the late frame for the same row joined the batch"
        );
        assert_eq!(title_of(&batch[0]), "two", "the newest state is kept");
    }

    #[test]
    fn a_batch_past_the_live_budget_is_carried_rather_than_dropped() {
        let (max_items, _) = live_budget();
        let (sender, receiver) = sync_channel(max_items * 3);
        for index in 0..(max_items * 2) {
            // Distinct rows, so nothing coalesces away.
            sender
                .send(outbound(
                    "s-1",
                    shell_event(&format!("t-{index}"), "one", index as u64 + 1),
                ))
                .expect("queue");
        }
        drop(sender);

        let mut carry = VecDeque::new();
        let first = receiver.recv().expect("first");
        let batch = take_batch(first, &receiver, &mut carry).expect("batch");
        assert!(
            !batch.is_empty() && batch.len() <= max_items,
            "one write pass stays inside the budget"
        );
        assert_eq!(
            carry.len() + receiver.try_iter().count(),
            max_items * 2 - batch.len(),
            "the rest is still owed, not dropped"
        );
    }

    #[test]
    fn write_loop_exits_on_close_even_while_a_sender_remains_alive() {
        use std::net::TcpListener;
        use tungstenite::{Message, WebSocket, protocol::Role};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let peer = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut client = WebSocket::from_raw_socket(peer, Role::Client, None);
        let writer = Ws::new(listener.accept().unwrap().0).unwrap().writer;
        let (sender, queue) = sync_channel(8);
        let _leaked_worker_sender = sender.clone();
        sender
            .send(Outbound {
                subscription_id: None,
                payload: OutboundPayload::Pong(b"ok".to_vec()),
            })
            .unwrap();
        sender
            .send(Outbound {
                subscription_id: None,
                payload: OutboundPayload::Close,
            })
            .unwrap();
        drop(sender);

        let handle = thread::spawn(move || {
            let mut writer = writer;
            write_loop(
                &mut writer,
                queue,
                &AtomicBool::new(false),
                &AtomicBool::new(false),
                &AtomicU16::new(CLOSE_GOING_AWAY),
                Duration::from_secs(30),
            )
            .unwrap();
        });

        match client.read().unwrap() {
            Message::Pong(payload) => assert_eq!(payload.as_slice(), b"ok"),
            other => panic!("expected pong before close, got {other:?}"),
        }
        match client.read().unwrap() {
            Message::Close(Some(frame)) => {
                assert_eq!(u16::from(frame.code), CLOSE_GOING_AWAY);
            }
            other => panic!("expected close frame, got {other:?}"),
        }
        handle.join().expect("writer must exit promptly");
    }

    #[test]
    fn request_permits_enforce_per_connection_and_global_caps() {
        let conn = Arc::new(AtomicUsize::new(0));
        let global = Arc::new(AtomicUsize::new(0));
        let mut permits = Vec::new();
        for _ in 0..MAX_IN_FLIGHT_REQUESTS_PER_CONN {
            permits.push(acquire_request_permit(&conn, &global).expect("permit"));
        }
        assert!(acquire_request_permit(&conn, &global).is_none());
        permits.pop();
        assert!(acquire_request_permit(&conn, &global).is_some());

        // When the global cap is full, a failed acquire must not leak a conn slot.
        let other_conn = Arc::new(AtomicUsize::new(0));
        global.store(MAX_IN_FLIGHT_REQUESTS, Ordering::SeqCst);
        assert!(acquire_request_permit(&other_conn, &global).is_none());
        assert_eq!(other_conn.load(Ordering::SeqCst), 0);
    }
}
