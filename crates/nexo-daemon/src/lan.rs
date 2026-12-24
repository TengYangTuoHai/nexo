//! Opt-in LAN access for the daemon: a separate `0.0.0.0` listener, mDNS
//! advertisement (`_nexo._tcp.local.`), one-time pairing codes, and revocable
//! per-client bearer tokens.
//!
//! Security boundaries:
//!
//! * Off by default (`enabled: false` in `lan.json`). The loopback listener stays
//!   on `127.0.0.1` and never changes when LAN is toggled.
//! * The master token (`token`) is NEVER accepted on the LAN listener, and paired
//!   client tokens are NEVER accepted on loopback admin routes (`/api/lan/*`).
//! * Pairing codes are 6 digits, single-use, expire in 5 minutes, and invalidate
//!   after 5 wrong guesses.
//! * The LAN listener serves only connections whose two ends are private
//!   (loopback, RFC 1918, or 100.64/10), so a connection that arrives from a
//!   public address is refused before the request reaches the API. The status
//!   lists only the private, non-virtual interface addresses a phone can reach.

use crate::httpd::{self, Outcome};
use crate::instance;
use crate::session::{self, Context};
use crate::tickets::Tickets;
use mdns_sd::{ServiceDaemon, ServiceInfo};
use nexo_core::platform;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
#[cfg(unix)]
use std::ffi::CStr;
use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub const LAN_CONFIG_FILE: &str = "lan.json";
pub const SERVICE_TYPE: &str = "_nexo._tcp.local.";
pub const PAIR_CODE_TTL_MS: i64 = 5 * 60 * 1000;
pub const MAX_PAIR_ATTEMPTS: u32 = 5;
pub const MAX_PAIRED_CLIENTS: usize = 64;
const AUTH_RATE_WINDOW: Duration = Duration::from_secs(60);
const AUTH_RATE_LIMIT: usize = 20;
const MAX_RATE_LIMIT_IPS: usize = 1024;
const ACCEPT_POLL: Duration = Duration::from_millis(25);
/// A public scanner can open connections in a loop; one log line is enough to
/// explain the refusal without letting it grow the log without bound.
static PRIVATE_PEER_LOGGED: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedClient {
    pub id: String,
    pub name: String,
    pub token: String,
    pub paired_at_ms: i64,
    #[serde(default)]
    pub last_seen_at_ms: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LanConfig {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    port: u16,
    #[serde(default)]
    clients: Vec<PairedClient>,
}

#[derive(Clone, Debug)]
struct PairingCode {
    code: String,
    expires_at_ms: i64,
    attempts: u32,
}

struct RunningLan {
    bound_port: u16,
    stopping: Arc<AtomicBool>,
    accept: JoinHandle<()>,
    mdns: Option<ServiceDaemon>,
}

impl RunningLan {
    fn stop(self) {
        self.stopping.store(true, Ordering::SeqCst);
        if let Some(mdns) = self.mdns {
            let _ = mdns.shutdown();
        }
        let _ = self.accept.join();
    }
}

struct LanInner {
    config: LanConfig,
    pairing: Option<PairingCode>,
    running: Option<RunningLan>,
    last_error: Option<String>,
    shutting_down: bool,
}

const MAX_PENDING_HTTP_CONNECTIONS: usize = 64;

struct PendingConnectionGuard(Arc<std::sync::atomic::AtomicUsize>);

impl Drop for PendingConnectionGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn try_acquire_pending(counter: &Arc<std::sync::atomic::AtomicUsize>) -> Option<PendingConnectionGuard> {
    let mut current = counter.load(Ordering::Relaxed);
    loop {
        if current >= MAX_PENDING_HTTP_CONNECTIONS {
            return None;
        }
        match counter.compare_exchange_weak(
            current,
            current + 1,
            Ordering::SeqCst,
            Ordering::Relaxed,
        ) {
            Ok(_) => return Some(PendingConnectionGuard(Arc::clone(counter))),
            Err(actual) => current = actual,
        }
    }
}

#[derive(Debug)]
pub enum PairError {
    BadCode(String),
    Capacity(String),
    Io(String),
}

struct AuthRateLimiter {
    window: Duration,
    limit: usize,
    max_ips: usize,
    hits: Mutex<HashMap<IpAddr, VecDeque<Instant>>>,
}

impl AuthRateLimiter {
    fn new(window: Duration, limit: usize, max_ips: usize) -> Self {
        Self {
            window,
            limit,
            max_ips,
            hits: Mutex::new(HashMap::new()),
        }
    }

    fn allow(&self, ip: IpAddr) -> bool {
        self.allow_at(ip, Instant::now())
    }

    fn allow_at(&self, ip: IpAddr, now: Instant) -> bool {
        let mut hits = self.hits.lock().expect("auth rate limiter lock");
        let cutoff = now.checked_sub(self.window);
        if !hits.contains_key(&ip) && hits.len() >= self.max_ips {
            hits.retain(|_, times| {
                if let Some(cutoff) = cutoff {
                    while times.front().is_some_and(|&t| t <= cutoff) {
                        times.pop_front();
                    }
                }
                !times.is_empty()
            });
            if hits.len() >= self.max_ips {
                return false;
            }
        }
        let times = hits.entry(ip).or_default();
        if let Some(cutoff) = cutoff {
            while times.front().is_some_and(|&t| t <= cutoff) {
                times.pop_front();
            }
        }
        if times.len() >= self.limit {
            return false;
        }
        times.push_back(now);
        true
    }
}

/// Manages the optional LAN listener, mDNS advertisement, pairing codes and
/// paired client tokens for one daemon instance.
pub struct Lan {
    state_dir: PathBuf,
    environment_id: String,
    display_name: String,
    daemon_version: String,
    protocol_version: u32,
    readiness: Arc<Value>,
    context: Arc<Context>,
    tickets: Arc<Tickets>,
    auth_limiter: AuthRateLimiter,
    inner: Mutex<LanInner>,
}

impl Lan {
    pub fn load(
        state_dir: PathBuf,
        environment_id: String,
        display_name: String,
        readiness: Arc<Value>,
        context: Arc<Context>,
        tickets: Arc<Tickets>,
        force_enable: bool,
    ) -> Arc<Self> {
        let mut config = read_config(&state_dir);
        if force_enable {
            config.enabled = true;
        }
        let daemon_version = readiness
            .get("daemonVersion")
            .and_then(Value::as_str)
            .unwrap_or(env!("CARGO_PKG_VERSION"))
            .to_owned();
        let protocol_version = readiness
            .get("protocolVersion")
            .and_then(Value::as_u64)
            .unwrap_or(u64::from(nexo_proto::PROTOCOL_VERSION)) as u32;

        let lan = Arc::new(Self {
            state_dir,
            environment_id,
            display_name,
            daemon_version,
            protocol_version,
            readiness,
            context,
            tickets,
            auth_limiter: AuthRateLimiter::new(
                AUTH_RATE_WINDOW,
                AUTH_RATE_LIMIT,
                MAX_RATE_LIMIT_IPS,
            ),
            inner: Mutex::new(LanInner {
                config,
                pairing: None,
                running: None,
                last_error: None,
                shutting_down: false,
            }),
        });

        let should_start = lan.inner.lock().expect("lan lock").config.enabled;
        if should_start
            && let Err(error) = lan.start_listener()
        {
            crate::serve::log(&format!("lan listener: {error}"));
        }
        lan
    }

    /// Minimal unauthenticated discovery metadata for `GET /.well-known/nexo/info`.
    pub fn info(&self) -> Value {
        json!({
            "ok": true,
            "kind": "nexo-environment",
            "environmentId": self.environment_id,
            "name": self.display_name,
            "daemonVersion": self.daemon_version,
            "protocolVersion": self.protocol_version,
            "pairingRequired": true,
        })
    }

    /// Safe status for the loopback control API (never exposes client tokens).
    pub fn status(&self) -> Value {
        let mut inner = self.inner.lock().expect("lan lock");
        let now = instance::now_ms();
        if inner
            .pairing
            .as_ref()
            .is_some_and(|code| code.expires_at_ms <= now)
        {
            inner.pairing = None;
        }
        let listening = inner.running.is_some();
        let port = inner
            .running
            .as_ref()
            .map(|r| r.bound_port)
            .unwrap_or(inner.config.port);
        let addresses: Vec<String> = if listening {
            reachable_ipv4_addresses()
                .into_iter()
                .map(|ip| format!("{ip}:{port}"))
                .collect()
        } else {
            Vec::new()
        };
        let active_pairing = inner.pairing.as_ref().map(|code| {
            json!({
                "code": code.code,
                "expiresAtMs": code.expires_at_ms,
            })
        });
        let clients: Vec<Value> = inner
            .config
            .clients
            .iter()
            .map(|client| {
                json!({
                    "id": client.id,
                    "name": client.name,
                    "pairedAtMs": client.paired_at_ms,
                    "lastSeenAtMs": client.last_seen_at_ms,
                })
            })
            .collect();
        json!({
            "ok": true,
            "enabled": inner.config.enabled,
            "listening": listening,
            "port": port,
            "name": self.display_name,
            "addresses": addresses,
            "activePairingCode": active_pairing,
            "clients": clients,
            "error": inner.last_error,
        })
    }

    pub fn set_enabled(self: &Arc<Self>, enabled: bool) -> Result<Value, String> {
        let written = {
            let mut inner = self.inner.lock().expect("lan lock");
            inner.config.enabled = enabled;
            inner.last_error = None;
            if !enabled {
                inner.pairing = None;
            }
            write_config(&self.state_dir, &inner.config)
        };
        if enabled {
            written?;
            self.start_listener()?;
        } else {
            // Turning LAN off ends every live LAN session and drops tickets issued
            // to paired clients; loopback connections and tickets stay untouched.
            let running = self.inner.lock().expect("lan lock").running.take();
            if let Some(running) = running {
                running.stop();
            }
            self.tickets.revoke_lan();
            self.context.close_lan_sessions();
            written?;
        }
        Ok(self.status())
    }

    pub fn create_pairing_code(&self) -> Result<Value, String> {
        let mut inner = self.inner.lock().expect("lan lock");
        if !inner.config.enabled || inner.running.is_none() {
            return Err("enable LAN access before creating a pairing code".to_owned());
        }
        let code = random_six_digits();
        inner.pairing = Some(PairingCode {
            code,
            expires_at_ms: instance::now_ms() + PAIR_CODE_TTL_MS,
            attempts: 0,
        });
        drop(inner);
        Ok(self.status())
    }

    pub fn revoke_client(&self, client_id: &str) -> Result<Value, String> {
        let written = {
            let mut inner = self.inner.lock().expect("lan lock");
            let before = inner.config.clients.len();
            inner.config.clients.retain(|client| client.id != client_id);
            if inner.config.clients.len() != before {
                write_config(&self.state_dir, &inner.config)
            } else {
                Ok(())
            }
        };
        // Revocation is not only a token check on new requests: outstanding
        // tickets and already-open WebSocket sessions of the client end too.
        self.tickets.revoke_client(client_id);
        self.context.revoke_client_sessions(client_id);
        written?;
        Ok(self.status())
    }

    /// Exchanges a valid one-time pairing code for a dedicated client bearer token.
    pub fn pair(&self, provided_code: &str, device_name: &str) -> Result<Value, PairError> {
        let normalized = provided_code.trim();
        let clean_name = sanitize_device_name(device_name);
        let mut inner = self.inner.lock().expect("lan lock");
        let now = instance::now_ms();
        let Some(active) = inner.pairing.as_mut() else {
            return Err(PairError::BadCode(
                "no active pairing code; generate one on the host computer".to_owned(),
            ));
        };
        if active.expires_at_ms <= now {
            inner.pairing = None;
            return Err(PairError::BadCode(
                "pairing code expired; generate a new one on the host computer".to_owned(),
            ));
        }
        if !httpd::token_matches(normalized, &active.code) {
            active.attempts += 1;
            let remaining = MAX_PAIR_ATTEMPTS.saturating_sub(active.attempts);
            if remaining == 0 {
                inner.pairing = None;
                return Err(PairError::BadCode(
                    "too many wrong attempts; generate a new pairing code".to_owned(),
                ));
            }
            return Err(PairError::BadCode(format!(
                "invalid pairing code ({remaining} attempt(s) left)"
            )));
        }

        if inner.config.clients.len() >= MAX_PAIRED_CLIENTS {
            return Err(PairError::Capacity(format!(
                "maximum of {MAX_PAIRED_CLIENTS} paired clients reached; revoke one first"
            )));
        }

        // Single-use: consume the code immediately before issuing a token.
        inner.pairing = None;
        let client = PairedClient {
            id: instance::hex_random(8),
            name: clean_name,
            token: instance::hex_random(24),
            paired_at_ms: now,
            last_seen_at_ms: now,
        };
        let response = json!({
            "ok": true,
            "clientId": client.id,
            "token": client.token,
            "environmentId": self.environment_id,
            "name": self.display_name,
            "daemonVersion": self.daemon_version,
            "protocolVersion": self.protocol_version,
        });
        inner.config.clients.push(client);
        write_config(&self.state_dir, &inner.config).map_err(PairError::Io)?;
        Ok(response)
    }

    /// Checks a bearer token against paired clients ONLY (never the master token)
    /// and returns the client's id when LAN access is enabled and the token matches.
    pub fn authenticate_client(&self, provided_token: &str) -> Option<String> {
        let mut inner = self.inner.lock().expect("lan lock");
        if !inner.config.enabled || inner.shutting_down {
            return None;
        }
        let now = instance::now_ms();
        for client in &mut inner.config.clients {
            if httpd::token_matches(provided_token, &client.token) {
                client.last_seen_at_ms = now;
                return Some(client.id.clone());
            }
        }
        None
    }

    /// Atomically verifies that LAN access is enabled and `provided_token` belongs
    /// to a live paired client, then mints a single-use WebSocket ticket while still
    /// holding `Lan::inner` so a concurrent `revoke_client` or `set_enabled(false)`
    /// cannot race ticket issuance.
    pub fn issue_ticket(&self, provided_token: &str) -> Option<String> {
        let mut inner = self.inner.lock().expect("lan lock");
        if !inner.config.enabled || inner.shutting_down {
            return None;
        }
        let now = instance::now_ms();
        for client in &mut inner.config.clients {
            if httpd::token_matches(provided_token, &client.token) {
                client.last_seen_at_ms = now;
                return Some(self.tickets.issue_for(&client.id));
            }
        }
        None
    }

    /// Whether LAN access is still enabled and `client_id` is still paired.
    /// Re-checked after a WebSocket session registers with `Context` to close the
    /// TOCTOU window between ticket redemption and session registration.
    pub fn is_client_active(&self, client_id: &str) -> bool {
        let inner = self.inner.lock().expect("lan lock");
        inner.config.enabled
            && !inner.shutting_down
            && inner.config.clients.iter().any(|client| client.id == client_id)
    }

    pub fn allow_auth_request(&self, ip: IpAddr) -> bool {
        self.auth_limiter.allow(ip)
    }

    pub fn readiness(&self) -> &Value {
        &self.readiness
    }

    pub fn bound_port(&self) -> Option<u16> {
        self.inner
            .lock()
            .expect("lan lock")
            .running
            .as_ref()
            .map(|r| r.bound_port)
    }

    pub fn shutdown(&self) {
        let running = {
            let mut inner = self.inner.lock().expect("lan lock");
            inner.shutting_down = true;
            inner.running.take()
        };
        if let Some(running) = running {
            running.stop();
        }
        self.tickets.revoke_lan();
        self.context.close_lan_sessions();
    }

    fn start_listener(self: &Arc<Self>) -> Result<(), String> {
        {
            let inner = self.inner.lock().expect("lan lock");
            if inner.running.is_some() || !inner.config.enabled || inner.shutting_down {
                return Ok(());
            }
        }

        let desired_port = self.inner.lock().expect("lan lock").config.port;
        let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, desired_port)))
            .or_else(|_| TcpListener::bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0))))
            .map_err(|error| {
                let msg = format!("could not bind LAN socket: {error}");
                self.inner.lock().expect("lan lock").last_error = Some(msg.clone());
                msg
            })?;
        let bound_port = listener
            .local_addr()
            .map_err(|error| format!("could not read LAN port: {error}"))?
            .port();
        if listener.set_nonblocking(true).is_err() {
            return Err("could not set LAN listener non-blocking".to_owned());
        }

        // Persist the chosen port so clients remember the same port across restarts
        // whenever it is free.
        {
            let mut inner = self.inner.lock().expect("lan lock");
            if !inner.config.enabled || inner.shutting_down {
                return Ok(());
            }
            if inner.config.port != bound_port {
                inner.config.port = bound_port;
                if let Err(error) = write_config(&self.state_dir, &inner.config) {
                    crate::serve::log(&format!("saving lan port: {error}"));
                }
            }
            inner.last_error = None;
        }

        let mdns = match start_mdns(
            &self.environment_id,
            &self.display_name,
            &self.daemon_version,
            self.protocol_version,
            bound_port,
        ) {
            Ok(daemon) => Some(daemon),
            Err(error) => {
                crate::serve::log(&format!("mDNS advertisement unavailable: {error}"));
                None
            }
        };

        let stopping = Arc::new(AtomicBool::new(false));
        let accept = spawn_lan_accept_loop(
            listener,
            Arc::clone(self),
            Arc::clone(&self.context),
            Arc::clone(&self.tickets),
            Arc::clone(&stopping),
        );

        let started = RunningLan {
            bound_port,
            stopping,
            accept,
            mdns,
        };
        let to_stop = {
            let mut inner = self.inner.lock().expect("lan lock");
            if !inner.config.enabled || inner.shutting_down {
                Some(started)
            } else {
                inner.running.replace(started)
            }
        };
        if let Some(running) = to_stop {
            running.stop();
            return Ok(());
        }
        crate::serve::log(&format!("LAN listener started on 0.0.0.0:{bound_port}"));
        Ok(())
    }
}

fn spawn_lan_accept_loop(
    listener: TcpListener,
    lan: Arc<Lan>,
    context: Arc<Context>,
    tickets: Arc<Tickets>,
    stopping: Arc<AtomicBool>,
) -> JoinHandle<()> {
    let pending = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    thread::spawn(move || {
        loop {
            if stopping.load(Ordering::SeqCst) {
                break;
            }
            match listener.accept() {
                Ok((stream, peer)) => {
                    let _ = stream.set_nonblocking(false);
                    if stopping.load(Ordering::SeqCst) {
                        let _ = stream.shutdown(std::net::Shutdown::Both);
                        break;
                    }
                    let local = stream.local_addr().ok().map(|address| address.ip());
                    if !private_connection(local, Some(peer.ip())) {
                        if !PRIVATE_PEER_LOGGED.swap(true, Ordering::Relaxed) {
                            crate::serve::log(&format!(
                                "LAN connection from {peer} refused: both ends must be on a private network"
                            ));
                        }
                        let _ = stream.shutdown(std::net::Shutdown::Both);
                        continue;
                    }
                    let Some(permit) = try_acquire_pending(&pending) else {
                        let _ = stream.shutdown(std::net::Shutdown::Both);
                        continue;
                    };
                    let lan = Arc::clone(&lan);
                    let context = Arc::clone(&context);
                    let tickets = Arc::clone(&tickets);
                    if let Err(error) = thread::Builder::new().spawn(move || {
                        let _permit = permit;
                        let mut stream = stream;
                        let (head, body) = match httpd::read_request(&mut stream) {
                            Ok(Some(req)) => req,
                            Ok(None) => return,
                            Err(error) => {
                                crate::serve::log(&format!("LAN request from {peer}: {error}"));
                                return;
                            }
                        };
                        match httpd::handle_lan(stream, &head, &body, &lan, &tickets) {
                            Ok(Outcome::Answered) => {}
                            Ok(Outcome::Upgraded { stream: socket, owner }) => {
                                drop(_permit);
                                let check_lan = Arc::clone(&lan);
                                session::run_checked(socket, context, owner, move |client_id| {
                                    check_lan.is_client_active(client_id)
                                });
                            }
                            Err(error) => crate::serve::log(&format!("LAN connection: {error}")),
                        }
                    }) {
                        crate::serve::log(&format!("LAN worker spawn failed: {error}"));
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(ACCEPT_POLL);
                }
                Err(error) => {
                    crate::serve::log(&format!("LAN accept failed: {error}"));
                    break;
                }
            }
        }
    })
}

fn start_mdns(
    env_id: &str,
    display_name: &str,
    version: &str,
    proto: u32,
    port: u16,
) -> Result<ServiceDaemon, String> {
    let mdns = ServiceDaemon::new().map_err(|error| error.to_string())?;
    let short_id = &env_id[..6.min(env_id.len())];
    let safe_name = sanitize_instance_label(display_name);
    let instance_name = format!("{safe_name}-{short_id}");
    let host_label = sanitize_host_label(display_name);
    let host_name = format!("{host_label}.local.");
    let proto_str = proto.to_string();
    let properties = [
        ("v", "1"),
        ("envId", env_id),
        ("name", display_name),
        ("version", version),
        ("proto", proto_str.as_str()),
        ("pair", "1"),
    ];
    let service = ServiceInfo::new(
        SERVICE_TYPE,
        &instance_name,
        &host_name,
        "",
        port,
        &properties[..],
    )
    .map_err(|error| error.to_string())?
    .enable_addr_auto();
    mdns.register(service).map_err(|error| error.to_string())?;
    Ok(mdns)
}

pub fn default_display_name() -> String {
    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        let ok = unsafe { libc::gethostname(buf.as_mut_ptr() as *mut libc::c_char, buf.len()) };
        if ok == 0 {
            let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
            if let Ok(raw) = std::str::from_utf8(&buf[..end]) {
                let trimmed = raw.trim().trim_end_matches(".local");
                if !trimmed.is_empty() {
                    return trimmed.to_owned();
                }
            }
        }
    }
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|s| s.trim().trim_end_matches(".local").to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Nexo Host".to_owned())
}

fn sanitize_device_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "iOS Device".to_owned();
    }
    trimmed.chars().take(64).collect()
}

fn sanitize_instance_label(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == ' ')
        .collect::<String>()
        .trim()
        .to_owned();
    if cleaned.is_empty() {
        "Nexo".to_owned()
    } else {
        cleaned.chars().take(48).collect()
    }
}

fn sanitize_host_label(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c.to_ascii_lowercase() } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_owned();
    if cleaned.is_empty() {
        "nexo-host".to_owned()
    } else {
        cleaned.chars().take(48).collect()
    }
}

fn random_six_digits() -> String {
    const RANGE: u32 = 1_000_000;
    const LIMIT: u32 = u32::MAX - (u32::MAX % RANGE);
    let mut bytes = [0u8; 4];
    loop {
        platform::random_bytes(&mut bytes).expect("system randomness is unavailable");
        let value = u32::from_be_bytes(bytes);
        if value < LIMIT {
            return format!("{:06}", value % RANGE);
        }
    }
}

fn read_config(state_dir: &Path) -> LanConfig {
    let path = state_dir.join(LAN_CONFIG_FILE);
    let Ok(text) = fs::read_to_string(path) else {
        return LanConfig::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn write_config(state_dir: &Path, config: &LanConfig) -> Result<(), String> {
    let json = serde_json::to_string_pretty(config)
        .map_err(|error| format!("serialize lan config: {error}"))?;
    instance::write_private(state_dir, LAN_CONFIG_FILE, &json)
        .map_err(|error| format!("write lan config: {error}"))
}

/// A LAN listener only serves peers whose two ends are private. A router
/// port-forward presents a public client address, and a cloud VM's public
/// interface presents a public local address; both are refused before the
/// request reaches the HTTP parser, so the pairing code is not the only lock.
fn private_connection(local: Option<IpAddr>, remote: Option<IpAddr>) -> bool {
    match (local, remote) {
        (Some(local), Some(remote)) => private_address(local) && private_address(remote),
        _ => false,
    }
}

fn private_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => private_network(ip),
        IpAddr::V6(ip) => match ip.to_ipv4_mapped() {
            Some(ip) => private_network(ip),
            None => false,
        },
    }
}

/// RFC 1918, loopback, and the 100.64/10 space Tailscale and some carriers use.
/// A link-local or public address is not something a phone can reach as a LAN
/// address, so it is neither listed nor accepted.
fn private_network(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.is_loopback() || shared_address(ip)
}

fn shared_address(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    octets[0] == 100 && (64..=127).contains(&octets[1])
}

fn reachable_lan_address(ip: Ipv4Addr) -> bool {
    !ip.is_loopback() && !ip.is_unspecified() && !ip.is_link_local() && private_network(ip)
}

/// Interfaces whose addresses only this machine, or a container or VM it hosts,
/// can reach. A private address alone does not say whether it leaves the
/// machine, and a phone cannot route to `docker0`.
fn virtual_interface(name: &str) -> bool {
    const PREFIXES: &[&str] = &[
        "docker", "veth", "virbr", "vmnet", "vboxnet", "vEthernet", "podman", "cni",
        "flannel", "cali", "lxcbr", "lxdbr",
    ];
    if PREFIXES.iter().any(|prefix| name.starts_with(prefix)) {
        return true;
    }
    // Docker names its bridges `br-` plus the first 12 hex digits of the network
    // id. A host bridge such as `br-lan` carries the LAN address and stays.
    if let Some(suffix) = name.strip_prefix("br-") {
        return suffix.len() == 12 && suffix.bytes().all(|byte| byte.is_ascii_hexdigit());
    }
    // macOS gives its VM and container frameworks bridge100 and up; bridge0 and
    // a host bridge such as br0 or vmbr0 carry the LAN address and stay.
    match name.strip_prefix("bridge") {
        Some(suffix) => {
            suffix.len() == 3
                && suffix.as_bytes()[0] != b'0'
                && suffix.bytes().all(|byte| byte.is_ascii_digit())
        }
        None => false,
    }
}

fn reachable_ipv4_addresses() -> Vec<Ipv4Addr> {
    #[cfg(unix)]
    {
        let mut addrs = Vec::new();
        let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
        if unsafe { libc::getifaddrs(&mut ifap) } != 0 || ifap.is_null() {
            return addrs;
        }
        let mut cur = ifap;
        while !cur.is_null() {
            let entry = unsafe { &*cur };
            if !entry.ifa_addr.is_null()
                && unsafe { (*entry.ifa_addr).sa_family } == libc::AF_INET as libc::sa_family_t
                && (entry.ifa_flags & libc::IFF_LOOPBACK as u32) == 0
                && (entry.ifa_flags & libc::IFF_UP as u32) != 0
                && !entry.ifa_name.is_null()
            {
                let name = unsafe { CStr::from_ptr(entry.ifa_name) }.to_string_lossy();
                if !virtual_interface(name.as_ref()) {
                    let sin = unsafe { &*(entry.ifa_addr as *const libc::sockaddr_in) };
                    let ip = Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr));
                    if reachable_lan_address(ip) && !addrs.contains(&ip) {
                        addrs.push(ip);
                    }
                }
            }
            cur = entry.ifa_next;
        }
        unsafe { libc::freeifaddrs(ifap) };
        // A tailnet or carrier CGNAT address reaches fewer devices than the LAN
        // one; `sort_by_key` keeps interface order among equal addresses.
        addrs.sort_by_key(|ip| shared_address(*ip));
        addrs
    }
    #[cfg(not(unix))]
    {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn six_digit_code_is_zero_padded() {
        for _ in 0..20 {
            let code = random_six_digits();
            assert_eq!(code.len(), 6);
            assert!(code.chars().all(|c| c.is_ascii_digit()));
        }
    }

    #[test]
    fn host_label_is_dns_safe() {
        assert_eq!(sanitize_host_label("My MacBook Pro!"), "my-macbook-pro");
        assert_eq!(sanitize_host_label("   "), "nexo-host");
    }

    #[test]
    fn virtual_interfaces_are_not_listed_as_lan_addresses() {
        for name in [
            "docker0",
            "br-1a2b3c4d5e6f",
            "veth8f21",
            "virbr0",
            "vmnet8",
            "vboxnet0",
            "vEthernet (WSL)",
            "podman0",
            "cni0",
            "flannel.1",
            "cali123",
            "lxcbr0",
            "lxdbr0",
            "bridge100",
        ] {
            assert!(virtual_interface(name), "{name}");
        }
        for name in [
            "en0",
            "eth0",
            "wlan0",
            "tailscale0",
            "utun3",
            "br-lan",
            "br-1a2b3",
            "br0",
            "vmbr0",
            "bridge0",
            "bridge10",
            "bridge1000",
        ] {
            assert!(!virtual_interface(name), "{name}");
        }
    }

    #[test]
    fn only_private_addresses_can_reach_or_be_listed_by_the_lan_listener() {
        for text in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.2",
            "100.64.0.1",
            "100.127.255.254",
            "::ffff:192.168.1.2",
        ] {
            let ip: IpAddr = text.parse().expect(text);
            assert!(private_address(ip), "{text}");
        }
        for text in [
            "8.8.8.8",
            "172.32.0.1",
            "192.169.1.1",
            "169.254.1.1",
            "100.63.255.255",
            "100.128.0.1",
            "2001:db8::1",
        ] {
            let ip: IpAddr = text.parse().expect(text);
            assert!(!private_address(ip), "{text}");
        }

        let lan = Some("192.168.1.2".parse().unwrap());
        let public = Some("8.8.8.8".parse().unwrap());
        assert!(private_connection(lan, lan));
        assert!(!private_connection(lan, public));
        assert!(!private_connection(public, lan));
        assert!(!private_connection(None, lan));
        assert!(!private_connection(lan, None));
    }

    #[test]
    fn only_private_non_loopback_addresses_are_listed() {
        for text in ["10.0.0.1", "192.168.1.2", "100.64.0.1"] {
            let ip: Ipv4Addr = text.parse().expect(text);
            assert!(reachable_lan_address(ip), "{text}");
        }
        for text in ["127.0.0.1", "0.0.0.0", "8.8.8.8", "169.254.1.1"] {
            let ip: Ipv4Addr = text.parse().expect(text);
            assert!(!reachable_lan_address(ip), "{text}");
        }
    }

    #[test]
    fn auth_rate_limiter_enforces_window_and_ip_cap() {
        let limiter = AuthRateLimiter::new(Duration::from_secs(60), 2, 2);
        let ip1: IpAddr = "192.168.1.10".parse().expect("ip");
        let ip2: IpAddr = "192.168.1.11".parse().expect("ip");
        let ip3: IpAddr = "192.168.1.12".parse().expect("ip");
        let t0 = Instant::now();

        assert!(limiter.allow_at(ip1, t0));
        assert!(limiter.allow_at(ip1, t0 + Duration::from_secs(1)));
        assert!(!limiter.allow_at(ip1, t0 + Duration::from_secs(2)));

        // Map cap rejects a third distinct active IP until existing entries expire.
        assert!(limiter.allow_at(ip2, t0 + Duration::from_secs(2)));
        assert!(!limiter.allow_at(ip3, t0 + Duration::from_secs(3)));

        // After the window passes, old entries prune cleanly.
        let t_later = t0 + Duration::from_secs(61);
        assert!(limiter.allow_at(ip3, t_later));
    }
}
