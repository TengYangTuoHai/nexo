//! Direct LAN HTTP access for paired hosts (no SSH required).
//!
//! This module is the sibling of [`crate::remote_ssh`] for hosts that opt into
//! LAN access with a one-time pairing code:
//!
//! * **Discovery** browses `_nexo._tcp.local.` via mDNS (`mdns-sd`).
//! * **Pairing** exchanges a 6-digit code at `POST /api/auth/pair` for a
//!   dedicated revocable client token, saved in `http_environments.json` (0600).
//! * **Transport** keeps a tiny loopback TCP proxy (`127.0.0.1:0 -> <host>:<port>`)
//!   per active host, so `DaemonClient` and `nsh.json`'s `capabilities.network.hosts`
//!   stay restricted to `127.0.0.1` and the client token never crosses into TSX.
//!
//! Saved targets are prefixed with `http:` (`http:<environmentId>`) so they can
//! never collide with SSH account targets (`user@host[:port]`).

use crate::relay_url::{RelayEndpoint, parse_relay_url};
use crate::{bootstrap, now_ms, private_file};
use mdns_sd::{ServiceDaemon, ServiceEvent};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

pub const TARGET_PREFIX: &str = "http:";
/// Targets reached through an outbound relay tunnel rather than a LAN address.
pub const RELAY_TARGET_PREFIX: &str = "relay:";
pub const HTTP_ENVIRONMENTS_FILE: &str = "http_environments.json";
pub const SERVICE_TYPE: &str = "_nexo._tcp.local.";
const READINESS_PATH: &str = "/.well-known/nexo/environment";
const TICKET_PATH: &str = "/api/auth/websocket-ticket";
const PAIR_PATH: &str = "/api/auth/pair";
const PROBE_TIMEOUT: Duration = Duration::from_millis(2_000);
const RELAY_TIMEOUT: Duration = Duration::from_secs(15);
const ACCEPT_POLL: Duration = Duration::from_millis(50);
const MAX_LOCAL_HEAD_BYTES: usize = 64 * 1024;
const MAX_LOCAL_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_RELAY_RESPONSE_BYTES: usize = 32 * 1024 * 1024;

type HttpHeaders = Vec<(String, String)>;
type HttpHead = (String, HttpHeaders);
type HttpResponseParts = (u16, HttpHeaders, Vec<u8>);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiscoveredHost {
    pub environment_id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub version: String,
    pub protocol_version: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HttpAccount {
    pub target: String,
    pub environment_id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub token: String,
    pub added_at_ms: u64,
    /// Non-empty for a relay environment; the relay base URL.
    pub relay_url: String,
    /// The host's 256-bit connect code for relay environments.
    pub relay_code: String,
}

impl HttpAccount {
    #[must_use]
    pub fn is_relay(&self) -> bool {
        !self.relay_url.is_empty()
    }
}

type ActiveRelays = Arc<Mutex<BTreeMap<u64, (TcpStream, Option<TcpStream>)>>>;

struct ProxySession {
    local: SocketAddr,
    token: String,
    working_directory: String,
    stopping: Arc<AtomicBool>,
    relays: ActiveRelays,
}

impl ProxySession {
    fn close(self) {
        self.stopping.store(true, Ordering::SeqCst);
        let active = std::mem::take(&mut *lock(&self.relays));
        for (_, (client, upstream)) in active {
            let _ = client.shutdown(std::net::Shutdown::Both);
            if let Some(upstream) = upstream {
                let _ = upstream.shutdown(std::net::Shutdown::Both);
            }
        }
    }
}

fn sessions() -> &'static Mutex<BTreeMap<String, ProxySession>> {
    static SESSIONS: OnceLock<Mutex<BTreeMap<String, ProxySession>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn is_http_target(target: &str) -> bool {
    target.starts_with(TARGET_PREFIX)
}

/// Whether a target is served by this module (a paired LAN host or a relay host).
pub fn is_proxy_target(target: &str) -> bool {
    target.starts_with(TARGET_PREFIX) || target.starts_with(RELAY_TARGET_PREFIX)
}

pub fn accounts_path() -> Result<PathBuf, String> {
    Ok(bootstrap::state_dir()?.join(HTTP_ENVIRONMENTS_FILE))
}

pub fn read_accounts(path: &Path) -> Result<Vec<HttpAccount>, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("could not read {}: {error}", path.display())),
    };
    let parsed: Value = serde_json::from_str(&text)
        .map_err(|error| format!("{} is not HTTP environment JSON: {error}", path.display()))?;
    let mut rows = Vec::new();
    for entry in parsed
        .get("environments")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(env_id) = entry.get("environmentId").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let relay_url = entry
            .get("relayUrl")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let relay_code = entry
            .get("relayCode")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let name = entry
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if let (Some(relay_url), Some(relay_code)) = (relay_url.as_deref(), relay_code.as_deref()) {
            let Ok(endpoint) = parse_relay_url(relay_url) else {
                continue;
            };
            rows.push(HttpAccount {
                target: format!("{RELAY_TARGET_PREFIX}{env_id}"),
                environment_id: env_id.to_owned(),
                name: name.unwrap_or_else(|| endpoint.host.clone()),
                host: endpoint.host.clone(),
                port: endpoint.port,
                token: String::new(),
                added_at_ms: entry.get("addedAtMs").and_then(Value::as_u64).unwrap_or_default(),
                relay_url: endpoint.base_url(),
                relay_code: relay_code.to_owned(),
            });
            continue;
        }
        let Some(host) = entry.get("host").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Some(port) = entry.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok()).filter(|&p| p > 0) else {
            continue;
        };
        let Some(token) = entry.get("token").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        rows.push(HttpAccount {
            target: format!("{TARGET_PREFIX}{env_id}"),
            environment_id: env_id.to_owned(),
            name: name.unwrap_or_else(|| host.to_owned()),
            host: host.to_owned(),
            port,
            token: token.to_owned(),
            added_at_ms: entry.get("addedAtMs").and_then(Value::as_u64).unwrap_or_default(),
            relay_url: String::new(),
            relay_code: String::new(),
        });
    }
    Ok(rows)
}

pub fn write_accounts(path: &Path, accounts: &[HttpAccount]) -> Result<(), String> {
    let rows: Vec<Value> = accounts
        .iter()
        .map(|account| {
            let mut row = json!({
                "target": account.target,
                "environmentId": account.environment_id,
                "name": account.name,
                "host": account.host,
                "port": account.port,
                "token": account.token,
                "addedAtMs": account.added_at_ms,
            });
            if account.is_relay() {
                row["relayUrl"] = Value::String(account.relay_url.clone());
                row["relayCode"] = Value::String(account.relay_code.clone());
            }
            row
        })
        .collect();
    private_file::write_json(path, &json!({ "version": 1, "environments": rows }))
}

pub fn list_account_rows() -> Result<Vec<Value>, String> {
    let path = accounts_path()?;
    let accounts = read_accounts(&path)?;
    let open = lock(sessions());
    Ok(accounts
        .into_iter()
        .map(|account| {
            let (state, endpoint) = match open.get(&account.target) {
                Some(session) => ("connected", session.local.to_string()),
                None => ("idle", String::new()),
            };
            json!({
                "target": account.target,
                "transport": if account.is_relay() { "relay" } else { "http" },
                "state": state,
                "endpoint": endpoint,
                "name": account.name,
                "host": account.host,
                "port": account.port,
                "user": "",
                "keyId": "",
                "via": "",
                "hasPassword": false,
                "hasInlineKey": false,
                "hostKey": "",
            })
        })
        .collect())
}

pub fn list_environments() -> Value {
    match list_account_rows() {
        Ok(environments) => json!({ "ok": true, "environments": environments }),
        Err(message) => json!({ "ok": false, "code": "ENVIRONMENTS_UNREADABLE", "message": message }),
    }
}

/// Discovers Nexo hosts advertising `_nexo._tcp.local.` via mDNS.
pub fn discover(timeout: Duration) -> Result<Vec<DiscoveredHost>, String> {
    let mdns = ServiceDaemon::new().map_err(|error| format!("mDNS unavailable: {error}"))?;
    let receiver = mdns
        .browse(SERVICE_TYPE)
        .map_err(|error| format!("mDNS browse failed: {error}"))?;
    let deadline = Instant::now() + timeout;
    let mut found: BTreeMap<String, DiscoveredHost> = BTreeMap::new();

    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let wait = remaining.min(Duration::from_millis(200));
        match receiver.recv_timeout(wait) {
            Ok(ServiceEvent::ServiceResolved(info)) => {
                let port = info.get_port();
                if port == 0 {
                    continue;
                }
                let env_id = info
                    .get_property_val_str("envId")
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| info.get_fullname().to_owned());
                let name = info
                    .get_property_val_str("name")
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| info.get_fullname().to_owned());
                let version = info
                    .get_property_val_str("version")
                    .unwrap_or_default()
                    .to_owned();
                let protocol_version = info
                    .get_property_val_str("proto")
                    .and_then(|s| s.parse::<u32>().ok())
                    .unwrap_or(nexo_proto::PROTOCOL_VERSION);

                let host = pick_best_host(&info);
                let Some(host) = host else {
                    continue;
                };
                found.insert(
                    env_id.clone(),
                    DiscoveredHost {
                        environment_id: env_id,
                        name,
                        host,
                        port,
                        version,
                        protocol_version,
                    },
                );
            }
            Ok(_) => {}
            Err(_) => {}
        }
    }
    let _ = mdns.shutdown();
    Ok(found.into_values().collect())
}

fn pick_best_host(info: &mdns_sd::ResolvedService) -> Option<String> {
    let v4s = info.get_addresses_v4();
    if let Some(ip) = v4s.iter().find(|ip| !ip.is_loopback() && !ip.is_unspecified()) {
        return Some(ip.to_string());
    }
    if let Some(ip) = v4s.iter().next() {
        return Some(ip.to_string());
    }
    info.get_addresses()
        .iter()
        .find_map(|addr| match addr.to_ip_addr() {
            IpAddr::V4(v4) => Some(v4.to_string()),
            IpAddr::V6(v6) if !v6.is_loopback() && !v6.is_unicast_link_local() => Some(v6.to_string()),
            IpAddr::V6(_) => None,
        })
}

pub fn discover_json(timeout_ms: u32) -> Value {
    let clamped = timeout_ms.clamp(400, 8_000);
    match discover(Duration::from_millis(u64::from(clamped))) {
        Ok(hosts) => {
            let rows: Vec<Value> = hosts
                .into_iter()
                .map(|host| {
                    json!({
                        "environmentId": host.environment_id,
                        "name": host.name,
                        "host": host.host,
                        "port": host.port,
                        "version": host.version,
                        "protocolVersion": host.protocol_version,
                    })
                })
                .collect();
            json!({ "ok": true, "hosts": rows })
        }
        Err(message) => json!({ "ok": false, "code": "DISCOVER_FAILED", "message": message }),
    }
}

/// Pairs with a LAN Nexo host using a one-time 6-digit code and saves the
/// issued client token in `http_environments.json`.
pub fn pair(host: &str, port: u16, code: &str, display_name: &str, device_name: &str) -> Result<Value, String> {
    let host = host.trim();
    if host.is_empty() || host.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("HOST_INVALID: enter a valid IP address or hostname".to_owned());
    }
    if port == 0 {
        return Err("PORT_INVALID: enter a valid port number".to_owned());
    }
    let code = code.trim();
    if code.is_empty() {
        return Err("PAIR_CODE_REQUIRED: enter the 6-digit pairing code".to_owned());
    }

    let device_name = if device_name.trim().is_empty() {
        if cfg!(target_os = "android") {
            "Nexo Android"
        } else if cfg!(target_os = "ios") {
            "Nexo iOS"
        } else {
            "Nexo Mobile"
        }
    } else {
        device_name.trim()
    };
    let body = json!({
        "code": code,
        "deviceName": device_name,
    })
    .to_string();

    let (status, answer) = http_json(host, port, "POST", PAIR_PATH, None, Some(&body))?;
    if status == 401 {
        let message = answer
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("invalid pairing code");
        return Err(format!("AUTH_REFUSED: {message}"));
    }
    if status != 200 || answer.get("ok").and_then(Value::as_bool) != Some(true) {
        let message = answer
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("the host refused pairing");
        return Err(format!("PAIR_FAILED: {message}"));
    }

    let env_id = answer
        .get("environmentId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("PAIR_FAILED: host answer had no environmentId")?
        .to_owned();
    let token = answer
        .get("token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("PAIR_FAILED: host answer had no client token")?
        .to_owned();
    let server_name = answer
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(host);
    let final_name = if display_name.trim().is_empty() {
        server_name.to_owned()
    } else {
        display_name.trim().to_owned()
    };
    let target = format!("{TARGET_PREFIX}{env_id}");

    let path = accounts_path()?;
    let mut accounts = read_accounts(&path)?;
    let entry = HttpAccount {
        target: target.clone(),
        environment_id: env_id,
        name: final_name,
        host: host.to_owned(),
        port,
        token,
        added_at_ms: now_ms() as u64,
        relay_url: String::new(),
        relay_code: String::new(),
    };
    if let Some(existing) = accounts.iter_mut().find(|a| a.target == target) {
        *existing = entry;
    } else {
        accounts.push(entry);
    }
    write_accounts(&path, &accounts)?;
    disconnect(&target);

    Ok(json!({
        "ok": true,
        "target": target,
    }))
}

/// Pairs with a host through an outbound relay tunnel: validates the relay URL and
/// connect code, asks the host for its readiness through the relay, and saves a
/// `relay:<environmentId>` account. The phone then reaches the host at
/// `<relay>/c/<code>/…`; no inbound port or six-digit LAN code is involved.
pub fn pair_relay(relay_url: &str, code: &str, display_name: &str) -> Result<Value, String> {
    let endpoint = parse_relay_url(relay_url)?;
    let code = code.trim();
    if !(16..=128).contains(&code.len())
        || !code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(
            "RELAY_CODE_INVALID: enter the host's relay connect code from Settings → Environments"
                .to_owned(),
        );
    }
    let (status, readiness) =
        relay_http_json(&endpoint, code, "GET", READINESS_PATH, None)?;
    if status == 401 || status == 403 || status == 404 {
        return Err(format!(
            "AUTH_REFUSED: the relay refused this connect code (HTTP {status})"
        ));
    }
    if status == 502 || status == 503 || status == 504 {
        return Err(
            "RELAY_UNREACHABLE: the host is not connected to the relay right now".to_owned(),
        );
    }
    if status != 200 || readiness.get("ok").and_then(Value::as_bool) != Some(true) {
        let message = readiness
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("the host refused relay pairing");
        return Err(format!("PAIR_FAILED: {message}"));
    }
    let env_id = readiness
        .get("environmentId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("PAIR_FAILED: host answer had no environmentId")?
        .to_owned();
    let server_name = readiness
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(&endpoint.host);
    let final_name = if display_name.trim().is_empty() {
        server_name.to_owned()
    } else {
        display_name.trim().to_owned()
    };
    let target = format!("{RELAY_TARGET_PREFIX}{env_id}");
    let path = accounts_path()?;
    let mut accounts = read_accounts(&path)?;
    let entry = HttpAccount {
        target: target.clone(),
        environment_id: env_id,
        name: final_name,
        host: endpoint.host.clone(),
        port: endpoint.port,
        token: String::new(),
        added_at_ms: now_ms() as u64,
        relay_url: endpoint.base_url(),
        relay_code: code.to_owned(),
    };
    if let Some(existing) = accounts.iter_mut().find(|a| a.target == target) {
        *existing = entry;
    } else {
        accounts.push(entry);
    }
    write_accounts(&path, &accounts)?;
    disconnect(&target);
    Ok(json!({
        "ok": true,
        "target": target,
    }))
}

pub fn remove(target: &str) -> Result<(), String> {
    let path = accounts_path()?;
    let mut accounts = read_accounts(&path)?;
    accounts.retain(|account| account.target != target);
    write_accounts(&path, &accounts)?;
    disconnect(target);
    Ok(())
}

/// Ensures a local loopback proxy to the paired LAN host is alive and returns
/// its loopback address.
pub fn ensure(target: &str) -> Result<SocketAddr, String> {
    let path = accounts_path()?;
    let account = read_accounts(&path)?
        .into_iter()
        .find(|row| row.target == target)
        .ok_or_else(|| format!("ENVIRONMENT_REFUSED: unknown HTTP environment {target}"))?;

    if let Some(local) = live_proxy(target, &account.token) {
        return Ok(local);
    }

    let mode = if account.is_relay() {
        let endpoint = parse_relay_url(&account.relay_url)?;
        ProxyMode::Relay {
            endpoint,
            code: account.relay_code.clone(),
        }
    } else {
        ProxyMode::Direct(resolve_remote(&account.host, account.port)?)
    };
    let (status, readiness) = match &mode {
        ProxyMode::Direct(_) => http_json(
            &account.host,
            account.port,
            "GET",
            READINESS_PATH,
            Some(&account.token),
            None,
        )?,
        ProxyMode::Relay { endpoint, code } => {
            relay_http_json(endpoint, code, "GET", READINESS_PATH, None)?
        }
    };
    if status == 401 {
        return Err("AUTH_REFUSED: pairing was revoked on the host; pair again".to_owned());
    }
    if status == 502 || status == 503 || status == 504 {
        return Err(format!(
            "the host is not connected to the relay (HTTP {status})"
        ));
    }
    if status != 200 {
        return Err(format!("the host answered HTTP {status}"));
    }
    let working_directory = readiness
        .get("workingDirectory")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|error| format!("could not bind local proxy: {error}"))?;
    let local = listener
        .local_addr()
        .map_err(|error| format!("could not read local proxy port: {error}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("could not configure local proxy: {error}"))?;
    let stopping = Arc::new(AtomicBool::new(false));
    let relays: ActiveRelays = Arc::new(Mutex::new(BTreeMap::new()));
    spawn_proxy(
        listener,
        mode,
        Arc::clone(&stopping),
        Arc::clone(&relays),
    );

    let previous = lock(sessions()).insert(
        target.to_owned(),
        ProxySession {
            local,
            token: account.token,
            working_directory,
            stopping,
            relays,
        },
    );
    if let Some(previous) = previous {
        previous.close();
    }
    Ok(local)
}

pub fn working_directory(target: &str) -> Option<String> {
    lock(sessions())
        .get(target)
        .map(|s| s.working_directory.clone())
        .filter(|d| !d.is_empty())
}

fn target_timeout(target: &str) -> Duration {
    if target.starts_with(RELAY_TARGET_PREFIX) {
        RELAY_TIMEOUT
    } else {
        PROBE_TIMEOUT
    }
}

fn post_ticket(target: &str, local: SocketAddr, token: &str) -> Result<(u16, Value), String> {
    http_json_with_timeout(
        "127.0.0.1",
        local.port(),
        "POST",
        TICKET_PATH,
        Some(token),
        Some(""),
        target_timeout(target),
    )
}

fn ticket_payload(local: SocketAddr, answer: &Value) -> Value {
    json!({
        "ok": true,
        "endpoint": local.to_string(),
        "ticket": answer.get("ticket"),
        "expiresInSeconds": answer.get("expiresInSeconds"),
    })
}

pub fn ticket(target: &str) -> Result<Value, String> {
    let existing = lock(sessions())
        .get(target)
        .map(|s| (s.local, s.token.clone()));
    if let Some((local, token)) = existing {
        if let Ok((200, answer)) = post_ticket(target, local, &token)
            && answer.get("ok").and_then(Value::as_bool) == Some(true)
        {
            return Ok(ticket_payload(local, &answer));
        }
        disconnect(target);
    }

    let local = ensure(target)?;
    let token = {
        let open = lock(sessions());
        open.get(target)
            .map(|s| s.token.clone())
            .ok_or_else(|| format!("no proxy open to {target}"))?
    };
    let (status, answer) = post_ticket(target, local, &token)?;
    if status == 401 {
        disconnect(target);
        return Err("AUTH_REFUSED: pairing was revoked on the host; pair again".to_owned());
    }
    if status != 200 || answer.get("ok").and_then(Value::as_bool) != Some(true) {
        disconnect(target);
        return Err(format!("the host refused a WebSocket ticket (HTTP {status})"));
    }
    Ok(ticket_payload(local, &answer))
}

pub fn disconnect(target: &str) {
    if let Some(session) = lock(sessions()).remove(target) {
        session.close();
    }
}

pub fn disconnect_all() {
    let drained: Vec<ProxySession> = std::mem::take(&mut *lock(sessions())).into_values().collect();
    for session in drained {
        session.close();
    }
}

fn live_proxy(target: &str, token: &str) -> Option<SocketAddr> {
    let local = lock(sessions()).get(target).map(|s| (s.local, s.token.clone()))?;
    if local.1 != token {
        disconnect(target);
        return None;
    }
    let (status, _) = http_json_with_timeout(
        "127.0.0.1",
        local.0.port(),
        "GET",
        READINESS_PATH,
        Some(token),
        None,
        target_timeout(target),
    )
    .ok()?;
    (status == 200).then_some(local.0)
}

fn resolve_remote(host: &str, port: u16) -> Result<SocketAddr, String> {
    let bare = host
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(host);
    (bare, port)
        .to_socket_addrs()
        .map_err(|error| format!("could not resolve {host}:{port}: {error}"))?
        .next()
        .ok_or_else(|| format!("{host}:{port} resolved to no address"))
}

enum ProxyMode {
    Direct(SocketAddr),
    Relay {
        endpoint: RelayEndpoint,
        code: String,
    },
}

impl Clone for ProxyMode {
    fn clone(&self) -> Self {
        match self {
            Self::Direct(addr) => Self::Direct(*addr),
            Self::Relay { endpoint, code } => Self::Relay {
                endpoint: endpoint.clone(),
                code: code.clone(),
            },
        }
    }
}

fn spawn_proxy(
    listener: TcpListener,
    mode: ProxyMode,
    stopping: Arc<AtomicBool>,
    relays: ActiveRelays,
) {
    std::thread::spawn(move || {
        let mut next_id = 1u64;
        while !stopping.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((client, _)) => {
                    let _ = client.set_nonblocking(false);
                    if stopping.load(Ordering::SeqCst) {
                        break;
                    }
                    let id = next_id;
                    next_id = next_id.wrapping_add(1);
                    let stopping = Arc::clone(&stopping);
                    let relays = Arc::clone(&relays);
                    let mode = mode.clone();
                    std::thread::spawn(move || match mode {
                        ProxyMode::Direct(remote) => relay(client, remote, id, stopping, relays),
                        ProxyMode::Relay { endpoint, code } => {
                            relay_connection(client, &endpoint, &code, id, stopping, relays)
                        }
                    });
                }
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(ACCEPT_POLL);
                }
                Err(_) => break,
            }
        }
    });
}

struct RelayGuard {
    relays: ActiveRelays,
    id: u64,
}

impl Drop for RelayGuard {
    fn drop(&mut self) {
        lock(&self.relays).remove(&self.id);
    }
}

fn relay(
    client: TcpStream,
    remote: SocketAddr,
    id: u64,
    stopping: Arc<AtomicBool>,
    relays: ActiveRelays,
) {
    let Ok(client_handle) = client.try_clone() else {
        let _ = client.shutdown(std::net::Shutdown::Both);
        return;
    };
    {
        let mut active = lock(&relays);
        if stopping.load(Ordering::SeqCst) {
            drop(active);
            let _ = client.shutdown(std::net::Shutdown::Both);
            return;
        }
        active.insert(id, (client_handle, None));
    }
    let _guard = RelayGuard {
        relays: Arc::clone(&relays),
        id,
    };

    let Ok(upstream) = TcpStream::connect_timeout(&remote, PROBE_TIMEOUT) else {
        let _ = client.shutdown(std::net::Shutdown::Both);
        return;
    };
    if let Ok(upstream_handle) = upstream.try_clone() {
        let mut active = lock(&relays);
        if stopping.load(Ordering::SeqCst) {
            drop(active);
            let _ = client.shutdown(std::net::Shutdown::Both);
            let _ = upstream.shutdown(std::net::Shutdown::Both);
            return;
        }
        if let Some(slot) = active.get_mut(&id) {
            slot.1 = Some(upstream_handle);
        }
    }
    let _ = client.set_nodelay(true);
    let _ = upstream.set_nodelay(true);

    let (Ok(mut c_read), Ok(mut c_write)) = (client.try_clone(), client.try_clone()) else {
        return;
    };
    let (Ok(mut u_read), Ok(mut u_write)) = (upstream.try_clone(), upstream.try_clone()) else {
        return;
    };
    let t1 = std::thread::spawn(move || {
        let _ = std::io::copy(&mut c_read, &mut u_write);
        let _ = u_write.shutdown(std::net::Shutdown::Write);
    });
    let _ = std::io::copy(&mut u_read, &mut c_write);
    let _ = c_write.shutdown(std::net::Shutdown::Write);
    let _ = t1.join();
}


/* --------------------------------------------------------- relay transport ---- */

fn relay_route(endpoint: &RelayEndpoint, code: &str, path: &str) -> String {
    let path = if path.starts_with('/') {
        path.to_owned()
    } else {
        format!("/{path}")
    };
    format!("{}/c/{code}{path}", endpoint.base_path)
}

enum RelayStream {
    Plain(TcpStream),
    Tls(Box<rustls::StreamOwned<rustls::ClientConnection, TcpStream>>),
}

impl Read for RelayStream {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Self::Plain(stream) => stream.read(buf),
            Self::Tls(stream) => stream.read(buf),
        }
    }
}

impl Write for RelayStream {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self {
            Self::Plain(stream) => stream.write(buf),
            Self::Tls(stream) => stream.write(buf),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Self::Plain(stream) => stream.flush(),
            Self::Tls(stream) => stream.flush(),
        }
    }
}

fn relay_tls_config() -> Result<Arc<rustls::ClientConfig>, String> {
    static CONFIG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    if let Some(config) = CONFIG.get() {
        return Ok(Arc::clone(config));
    }
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let config = Arc::new(
        rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth(),
    );
    let _ = CONFIG.set(Arc::clone(&config));
    Ok(config)
}

fn connect_relay(endpoint: &RelayEndpoint, timeout: Duration) -> Result<RelayStream, String> {
    let address = resolve_remote(&endpoint.host, endpoint.port)?;
    let stream = TcpStream::connect_timeout(&address, timeout)
        .map_err(|error| format!("could not connect to relay {}: {error}", endpoint.authority()))?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    if endpoint.scheme != "https" {
        return Ok(RelayStream::Plain(stream));
    }
    let config = relay_tls_config()?;
    let server_name = rustls::pki_types::ServerName::try_from(endpoint.host.clone())
        .map_err(|_| format!("relay host {} is not a valid TLS name", endpoint.host))?;
    let connection = rustls::ClientConnection::new(config, server_name)
        .map_err(|error| format!("could not start TLS for the relay: {error}"))?;
    Ok(RelayStream::Tls(Box::new(rustls::StreamOwned::new(
        connection, stream,
    ))))
}

fn read_http_head<R: Read>(reader: &mut R) -> Result<Option<HttpHead>, String> {
    let mut bytes = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        match reader.read(&mut byte) {
            Ok(0) => {
                if bytes.is_empty() {
                    return Ok(None);
                }
                return Err("connection closed in the middle of an HTTP head".to_owned());
            }
            Ok(_) => {
                bytes.push(byte[0]);
                if bytes.ends_with(b"\r\n\r\n") {
                    break;
                }
                if bytes.len() > MAX_LOCAL_HEAD_BYTES {
                    return Err("HTTP head over the bound".to_owned());
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(format!("HTTP head read failed: {error}")),
        }
    }
    let text = String::from_utf8_lossy(&bytes[..bytes.len() - 4]).into_owned();
    let mut lines = text.split("\r\n");
    let start = lines.next().unwrap_or("").to_owned();
    let mut headers = Vec::new();
    for line in lines {
        if let Some((key, value)) = line.split_once(':') {
            headers.push((key.trim().to_ascii_lowercase(), value.trim().to_owned()));
        }
    }
    Ok(Some((start, headers)))
}

fn header_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}

fn read_http_body<R: Read>(
    reader: &mut R,
    headers: &[(String, String)],
    limit: usize,
) -> Result<Vec<u8>, String> {
    if header_value(headers, "transfer-encoding")
        .is_some_and(|value| value.to_ascii_lowercase().contains("chunked"))
    {
        let mut body = Vec::new();
        loop {
            let mut line = Vec::new();
            let mut byte = [0u8; 1];
            loop {
                let read = reader
                    .read(&mut byte)
                    .map_err(|error| format!("chunked response read failed: {error}"))?;
                if read == 0 {
                    return Err("chunked response ended early".to_owned());
                }
                line.push(byte[0]);
                if line.ends_with(b"\r\n") {
                    break;
                }
                if line.len() > 64 {
                    return Err("chunked response has an invalid size line".to_owned());
                }
            }
            let size_text = String::from_utf8_lossy(&line[..line.len() - 2]);
            let size = usize::from_str_radix(size_text.trim().split(';').next().unwrap_or(""), 16)
                .map_err(|_| "chunked response has an invalid size".to_owned())?;
            if size == 0 {
                break;
            }
            let next_len = body
                .len()
                .checked_add(size)
                .ok_or_else(|| "response body over the size limit".to_owned())?;
            if next_len > limit {
                return Err("response body over the size limit".to_owned());
            }
            let start = body.len();
            body.resize(next_len, 0);
            reader
                .read_exact(&mut body[start..])
                .map_err(|error| format!("chunked response body read failed: {error}"))?;
            let mut crlf = [0u8; 2];
            reader
                .read_exact(&mut crlf)
                .map_err(|error| format!("chunked response terminator read failed: {error}"))?;
        }
        return Ok(body);
    }
    if let Some(length) = header_value(headers, "content-length").and_then(|v| v.trim().parse::<usize>().ok()) {
        if length > limit {
            return Err("response body over the size limit".to_owned());
        }
        let mut body = vec![0u8; length];
        reader
            .read_exact(&mut body)
            .map_err(|error| format!("response body read failed: {error}"))?;
        return Ok(body);
    }
    let mut body = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        let read = reader
            .read(&mut chunk)
            .map_err(|error| format!("response body read failed: {error}"))?;
        if read == 0 {
            break;
        }
        if body.len().checked_add(read).is_none_or(|n| n > limit) {
            return Err("response body over the size limit".to_owned());
        }
        body.extend_from_slice(&chunk[..read]);
    }
    Ok(body)
}

fn serialize_http_response(status: u16, headers: &[(String, String)], body: &[u8]) -> Vec<u8> {
    let mut out = format!("HTTP/1.1 {status} OK\r\n");
    for (key, value) in headers {
        if matches!(
            key.as_str(),
            "connection" | "transfer-encoding" | "content-length" | "keep-alive" | "upgrade"
        ) {
            continue;
        }
        out.push_str(&format!("{key}: {value}\r\n"));
    }
    out.push_str(&format!(
        "content-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    ));
    let mut bytes = out.into_bytes();
    bytes.extend_from_slice(body);
    bytes
}

fn relay_http_exchange(
    endpoint: &RelayEndpoint,
    code: &str,
    method: &str,
    path: &str,
    extra_headers: &[(String, String)],
    body: &[u8],
) -> Result<HttpResponseParts, String> {
    let route = relay_route(endpoint, code, path);
    if route
        .chars()
        .any(|c| c.is_control() || c == ' ' || c == '\r' || c == '\n')
    {
        return Err("invalid relay request path".to_owned());
    }
    let mut stream = connect_relay(endpoint, RELAY_TIMEOUT)?;
    let mut request = format!(
        "{method} {route} HTTP/1.1\r\nhost: {}\r\nconnection: close\r\n",
        endpoint.host_header()
    );
    for (key, value) in extra_headers {
        let key = key.to_ascii_lowercase();
        if matches!(
            key.as_str(),
            "host"
                | "connection"
                | "content-length"
                | "transfer-encoding"
                | "authorization"
                | "keep-alive"
                | "upgrade"
        ) {
            continue;
        }
        if value.chars().any(|c| c == '\r' || c == '\n') {
            continue;
        }
        request.push_str(&format!("{key}: {value}\r\n"));
    }
    if !body.is_empty() || method != "GET" {
        request.push_str(&format!("content-length: {}\r\n", body.len()));
    }
    request.push_str("\r\n");
    stream
        .write_all(request.as_bytes())
        .and_then(|_| stream.write_all(body))
        .and_then(|_| stream.flush())
        .map_err(|error| format!("relay request write failed: {error}"))?;

    let mut reader = std::io::BufReader::new(&mut stream);
    let Some((status_line, headers)) = read_http_head(&mut reader)? else {
        return Err("relay closed before answering".to_owned());
    };
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| "relay answered without an HTTP status".to_owned())?;
    let body = read_http_body(&mut reader, &headers, MAX_RELAY_RESPONSE_BYTES)?;
    Ok((status, headers, body))
}

fn relay_http_json(
    endpoint: &RelayEndpoint,
    code: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<(u16, Value), String> {
    let mut headers = Vec::new();
    if body.is_some() && method != "GET" {
        headers.push(("content-type".to_owned(), "application/json".to_owned()));
    }
    let (status, _response_headers, response_body) =
        relay_http_exchange(endpoint, code, method, path, &headers, body.unwrap_or("").as_bytes())?;
    let json_body: Value = serde_json::from_slice(&response_body).unwrap_or(Value::Null);
    Ok((status, json_body))
}

struct LocalRequest {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
    /// Any bytes already buffered after `\r\n\r\n` on an upgraded WebSocket
    /// stream, handed to `WebSocketStream::from_partially_read` so pipelined
    /// frames are never discarded.
    leftover: Vec<u8>,
}

fn read_local_request<R: Read>(client: &mut R) -> Result<Option<LocalRequest>, String> {
    let mut reader = std::io::BufReader::new(client);
    let Some((start_line, headers)) = read_http_head(&mut reader)? else {
        return Ok(None);
    };
    let mut parts = start_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_ascii_uppercase();
    let path = parts.next().unwrap_or("/").to_owned();
    if method.is_empty() || !path.starts_with('/') {
        return Err("malformed local HTTP request".to_owned());
    }
    let is_upgrade = header_value(&headers, "upgrade")
        .is_some_and(|value| value.eq_ignore_ascii_case("websocket"));
    if is_upgrade {
        let leftover = reader.buffer().to_vec();
        return Ok(Some(LocalRequest {
            method,
            path,
            headers,
            body: Vec::new(),
            leftover,
        }));
    }
    let is_chunked = header_value(&headers, "transfer-encoding")
        .is_some_and(|value| value.to_ascii_lowercase().contains("chunked"));
    let body = if is_chunked {
        read_http_body(&mut reader, &headers, MAX_LOCAL_BODY_BYTES)?
    } else {
        let length = header_value(&headers, "content-length")
            .and_then(|value| value.trim().parse::<usize>().ok())
            .unwrap_or(0);
        if length > MAX_LOCAL_BODY_BYTES {
            return Err("local request body over the bound".to_owned());
        }
        let mut body = vec![0u8; length];
        if length > 0 {
            reader
                .read_exact(&mut body)
                .map_err(|error| format!("local request body read failed: {error}"))?;
        }
        body
    };
    Ok(Some(LocalRequest {
        method,
        path,
        headers,
        body,
        leftover: Vec::new(),
    }))
}

fn write_local_http_error(client: &mut TcpStream, message: &str) {
    let body = json!({ "ok": false, "code": "RELAY_FAILED", "message": message }).to_string();
    let response = format!(
        "HTTP/1.1 502 Bad Gateway\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = client.write_all(response.as_bytes());
    let _ = client.flush();
}

fn relay_connection(
    mut client: TcpStream,
    endpoint: &RelayEndpoint,
    code: &str,
    id: u64,
    stopping: Arc<AtomicBool>,
    relays: ActiveRelays,
) {
    let Ok(client_handle) = client.try_clone() else {
        let _ = client.shutdown(std::net::Shutdown::Both);
        return;
    };
    {
        let mut active = lock(&relays);
        if stopping.load(Ordering::SeqCst) {
            drop(active);
            let _ = client.shutdown(std::net::Shutdown::Both);
            return;
        }
        active.insert(id, (client_handle, None));
    }
    let _guard = RelayGuard {
        relays: Arc::clone(&relays),
        id,
    };
    let _ = client.set_nodelay(true);
    let _ = client.set_read_timeout(Some(Duration::from_secs(35)));
    let _ = client.set_write_timeout(Some(Duration::from_secs(35)));
    let request = match read_local_request(&mut client) {
        Ok(Some(request)) => request,
        Ok(None) => return,
        Err(message) => {
            write_local_http_error(&mut client, &message);
            return;
        }
    };
    let is_upgrade = header_value(&request.headers, "upgrade")
        .is_some_and(|value| value.eq_ignore_ascii_case("websocket"));
    if is_upgrade {
        let Some(key) = header_value(&request.headers, "sec-websocket-key").map(str::to_owned) else {
            write_local_http_error(&mut client, "missing Sec-WebSocket-Key");
            return;
        };
        if let Err(message) =
            relay_ws_bridge(client, &request.path, &key, request.leftover, endpoint, code)
        {
            // The bridge either already answered or the socket is gone; nothing
            // further can be sent on a stream that may be closed.
            let _ = message;
        }
        return;
    }
    match relay_http_exchange(
        endpoint,
        code,
        &request.method,
        &request.path,
        &request.headers,
        &request.body,
    ) {
        Ok((status, headers, body)) => {
            let response = serialize_http_response(status, &headers, &body);
            let _ = client.write_all(&response);
            let _ = client.flush();
        }
        Err(message) => write_local_http_error(&mut client, &message),
    }
}

fn relay_ws_bridge(
    mut client: TcpStream,
    path: &str,
    key: &str,
    leftover: Vec<u8>,
    endpoint: &RelayEndpoint,
    code: &str,
) -> Result<(), String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let url = format!("{}/c/{code}{path}", endpoint.ws_base());
    let accept = crate::codec::accept_key(key);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("could not start the relay WebSocket runtime: {error}"))?;
    let _ = client.set_read_timeout(None);
    let _ = client.set_write_timeout(None);
    runtime.block_on(async move {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message;
        let connect = tokio::time::timeout(
            RELAY_TIMEOUT,
            tokio_tungstenite::connect_async(url),
        )
        .await;
        let (relay_ws, _response) = match connect {
            Ok(Ok(pair)) => pair,
            Ok(Err(error)) => {
                write_local_http_error(&mut client, &format!("relay WebSocket failed: {error}"));
                return Err(error.to_string());
            }
            Err(_) => {
                write_local_http_error(&mut client, "relay WebSocket timed out");
                return Err("timeout".to_owned());
            }
        };
        let response = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
        );
        client
            .write_all(response.as_bytes())
            .and_then(|_| client.flush())
            .map_err(|error| format!("local WebSocket answer failed: {error}"))?;
        client
            .set_nonblocking(true)
            .map_err(|error| format!("could not configure the local WebSocket: {error}"))?;
        let local_stream = tokio::net::TcpStream::from_std(client)
            .map_err(|error| format!("could not hand the local socket to tokio: {error}"))?;
        let local_ws = if leftover.is_empty() {
            tokio_tungstenite::WebSocketStream::from_raw_socket(
                local_stream,
                tokio_tungstenite::tungstenite::protocol::Role::Server,
                None,
            )
            .await
        } else {
            tokio_tungstenite::WebSocketStream::from_partially_read(
                local_stream,
                leftover,
                tokio_tungstenite::tungstenite::protocol::Role::Server,
                None,
            )
            .await
        };
        let (mut local_sink, mut local_stream) = local_ws.split();
        let (mut relay_sink, mut relay_stream) = relay_ws.split();
        loop {
            tokio::select! {
                message = local_stream.next() => {
                    match message {
                        Some(Ok(Message::Text(text))) => {
                            if relay_sink.send(Message::Text(text)).await.is_err() { break; }
                        }
                        Some(Ok(Message::Binary(bytes))) => {
                            if relay_sink.send(Message::Binary(bytes)).await.is_err() { break; }
                        }
                        Some(Ok(Message::Ping(payload))) => {
                            let _ = local_sink.send(Message::Pong(payload)).await;
                        }
                        Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
                        Some(Ok(Message::Close(_))) | None => {
                            let _ = relay_sink.close().await;
                            break;
                        }
                        Some(Err(_)) => break,
                    }
                }
                message = relay_stream.next() => {
                    match message {
                        Some(Ok(Message::Text(text))) => {
                            if local_sink.send(Message::Text(text)).await.is_err() { break; }
                        }
                        Some(Ok(Message::Binary(bytes))) => {
                            if local_sink.send(Message::Binary(bytes)).await.is_err() { break; }
                        }
                        Some(Ok(Message::Ping(payload))) => {
                            let _ = relay_sink.send(Message::Pong(payload)).await;
                        }
                        Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
                        Some(Ok(Message::Close(_))) | None => {
                            let _ = local_sink.close().await;
                            break;
                        }
                        Some(Err(_)) => break,
                    }
                }
            }
        }
        Ok(())
    })
}

fn http_json(
    host: &str,
    port: u16,
    method: &str,
    path: &str,
    bearer: Option<&str>,
    body: Option<&str>,
) -> Result<(u16, Value), String> {
    http_json_with_timeout(host, port, method, path, bearer, body, PROBE_TIMEOUT)
}

fn http_json_with_timeout(
    host: &str,
    port: u16,
    method: &str,
    path: &str,
    bearer: Option<&str>,
    body: Option<&str>,
    timeout: Duration,
) -> Result<(u16, Value), String> {
    let addr = resolve_remote(host, port)?;
    let mut stream = TcpStream::connect_timeout(&addr, timeout)
        .map_err(|error| format!("could not connect to {host}:{port}: {error}"))?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));

    let payload = body.unwrap_or("");
    let host_header = format_host_header(host, port);
    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nhost: {host_header}\r\nconnection: close\r\n"
    );
    if let Some(token) = bearer {
        req.push_str(&format!("authorization: Bearer {token}\r\n"));
    }
    if method != "GET" {
        req.push_str(&format!(
            "content-type: application/json\r\ncontent-length: {}\r\n",
            payload.len()
        ));
    }
    req.push_str("\r\n");
    req.push_str(payload);
    stream
        .write_all(req.as_bytes())
        .map_err(|error| format!("write {host}:{port}: {error}"))?;
    stream.flush().map_err(|error| format!("flush: {error}"))?;

    const MAX_HTTP_RESPONSE_BYTES: usize = 32 * 1024;
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    let mut expected_total: Option<usize> = None;
    while buffer.len() < MAX_HTTP_RESPONSE_BYTES {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                if expected_total.is_none()
                    && let Some(head_end) = buffer.windows(4).position(|w| w == b"\r\n\r\n")
                {
                    let head_text = String::from_utf8_lossy(&buffer[..head_end]);
                    if let Some(len) = head_text.lines().skip(1).find_map(|line| {
                        let (k, v) = line.split_once(':')?;
                        k.trim().eq_ignore_ascii_case("content-length").then(|| v.trim().parse::<usize>().ok())?
                    }) {
                        let total = checked_http_total(head_end, len, MAX_HTTP_RESPONSE_BYTES)
                            .ok_or_else(|| "the host returned a response over the size limit".to_owned())?;
                        expected_total = Some(total);
                    }
                }
                if let Some(total) = expected_total
                    && buffer.len() >= total
                {
                    buffer.truncate(total);
                    break;
                }
            }
            Err(error) => {
                // If we already received the complete head and body, ignore a late reset.
                if let Some(total) = expected_total
                    && buffer.len() >= total
                {
                    buffer.truncate(total);
                    break;
                }
                return Err(format!("read {host}:{port}: {error}"));
            }
        }
    }
    let response = String::from_utf8_lossy(&buffer);
    let (head, raw_body) = response
        .split_once("\r\n\r\n")
        .ok_or_else(|| "the host returned an invalid HTTP response".to_owned())?;
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| "the host returned no HTTP status".to_owned())?;
    let json_body: Value = serde_json::from_str(raw_body).unwrap_or(Value::Null);
    Ok((status, json_body))
}

fn format_host_header(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

fn checked_http_total(head_end: usize, content_length: usize, max_bytes: usize) -> Option<usize> {
    let total = head_end.checked_add(4)?.checked_add(content_length)?;
    (total <= max_bytes).then_some(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_targets_use_distinct_prefix() {
        assert!(is_http_target("http:abc123"));
        assert!(!is_http_target("user@192.168.1.2"));
    }

    #[test]
    fn host_header_brackets_bare_ipv6_addresses() {
        assert_eq!(format_host_header("192.168.1.5", 47821), "192.168.1.5:47821");
        assert_eq!(format_host_header("fd00::1", 47821), "[fd00::1]:47821");
        assert_eq!(format_host_header("[fd00::1]", 47821), "[fd00::1]:47821");
    }

    #[test]
    fn checked_http_total_rejects_overflow_and_oversized_content_length() {
        assert_eq!(checked_http_total(64, 128, 32 * 1024), Some(196));
        assert_eq!(checked_http_total(64, usize::MAX, 32 * 1024), None);
        assert_eq!(checked_http_total(64, 32 * 1024, 32 * 1024), None);
    }

    #[test]
    fn read_http_body_rejects_chunk_size_overflow_without_panicking() {
        let headers = vec![("transfer-encoding".to_owned(), "chunked".to_owned())];
        let payload = format!("1\r\na\r\n{:x}\r\n", usize::MAX);
        let mut cursor = std::io::Cursor::new(payload.as_bytes());
        let err = read_http_body(&mut cursor, &headers, 1024)
            .expect_err("overflowing chunk size must fail cleanly");
        assert!(err.contains("size limit"), "{err}");
    }

    #[test]
    fn target_timeout_uses_relay_timeout_for_relay_targets() {
        assert_eq!(target_timeout("relay:env-1"), RELAY_TIMEOUT);
        assert_eq!(target_timeout("http:env-1"), PROBE_TIMEOUT);
    }

    #[test]
    fn read_local_request_preserves_pipelined_ws_bytes_and_decodes_chunked_post() {
        let ws_raw = b"GET /ws?ticket=abc HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nSec-WebSocket-Key: abc\r\n\r\nPIPELINED";
        let mut cursor = std::io::Cursor::new(&ws_raw[..]);
        let req = read_local_request(&mut cursor)
            .expect("parse ws request")
            .expect("some");
        assert_eq!(req.leftover, b"PIPELINED");

        let chunked = b"POST /api/test HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n";
        let mut cursor = std::io::Cursor::new(&chunked[..]);
        let req = read_local_request(&mut cursor)
            .expect("parse chunked post")
            .expect("some");
        assert_eq!(req.body, b"hello");
    }

    #[test]
    fn resolve_remote_accepts_bracketed_ipv6_literals() {
        let addr = resolve_remote("[::1]", 47821).expect("resolve bracketed ipv6");
        assert_eq!(addr.port(), 47821);
        assert!(addr.ip().is_ipv6());
    }

    #[test]
    fn closing_proxy_shuts_down_active_relay_sockets() {
        let upstream = TcpListener::bind("127.0.0.1:0").unwrap();
        let upstream_addr = upstream.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut sock, _) = upstream.accept().unwrap();
            let _ = sock.set_read_timeout(Some(Duration::from_secs(2)));
            let mut buf = [0u8; 16];
            // Should see EOF promptly once ProxySession::close shuts down upstream.
            sock.read(&mut buf)
        });

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let local = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let stopping = Arc::new(AtomicBool::new(false));
        let relays: ActiveRelays = Arc::new(Mutex::new(BTreeMap::new()));
        spawn_proxy(listener, ProxyMode::Direct(upstream_addr), Arc::clone(&stopping), Arc::clone(&relays));

        let mut client = TcpStream::connect(local).unwrap();
        client.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        // Wait until relay registers both client and upstream sockets.
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if lock(&relays).values().any(|(_, u)| u.is_some()) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(lock(&relays).values().any(|(_, u)| u.is_some()));

        let session = ProxySession {
            local,
            token: String::new(),
            working_directory: String::new(),
            stopping,
            relays,
        };
        session.close();

        let mut buf = [0u8; 16];
        assert_eq!(client.read(&mut buf).unwrap(), 0);
        assert_eq!(server.join().unwrap().unwrap(), 0);
    }

    struct FakeRelay {
        addr: SocketAddr,
        stop: Arc<AtomicBool>,
        thread: Option<std::thread::JoinHandle<()>>,
    }

    impl Drop for FakeRelay {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            let _ = TcpStream::connect(self.addr);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    fn respond(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8], chunked: bool) {
        let mut head = format!(
            "HTTP/1.1 {status}\r\ncontent-type: {content_type}\r\nconnection: close\r\n"
        );
        if chunked {
            head.push_str("transfer-encoding: chunked\r\n\r\n");
            let _ = stream.write_all(head.as_bytes());
            let mid = body.len() / 2;
            for part in [&body[..mid], &body[mid..]] {
                if part.is_empty() {
                    continue;
                }
                let size = format!("{:x}\r\n", part.len());
                let _ = stream.write_all(size.as_bytes());
                let _ = stream.write_all(part);
                let _ = stream.write_all(b"\r\n");
            }
            let _ = stream.write_all(b"0\r\n\r\n");
        } else {
            head.push_str(&format!("content-length: {}\r\n\r\n", body.len()));
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(body);
        }
        let _ = stream.flush();
    }

    fn handle_fake_relay(mut stream: TcpStream, code: &str) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            match stream.read(&mut byte) {
                Ok(1) => {
                    head.push(byte[0]);
                    if head.ends_with(b"\r\n\r\n") {
                        break;
                    }
                }
                _ => return,
            }
        }
        let text = String::from_utf8_lossy(&head[..head.len() - 4]).into_owned();
        let mut lines = text.split("\r\n");
        let start = lines.next().unwrap_or("");
        let mut parts = start.split_whitespace();
        let method = parts.next().unwrap_or("");
        let path = parts.next().unwrap_or("");
        let mut content_length = 0usize;
        let mut upgrade = false;
        let mut ws_key = String::new();
        for line in lines {
            if let Some((key, value)) = line.split_once(':') {
                let key = key.trim().to_ascii_lowercase();
                let value = value.trim();
                if key == "content-length" {
                    content_length = value.parse().unwrap_or(0);
                }
                if key == "upgrade" && value.eq_ignore_ascii_case("websocket") {
                    upgrade = true;
                }
                if key == "sec-websocket-key" {
                    ws_key = value.to_owned();
                }
            }
        }
        if let Some(rest) = path.strip_prefix(&format!("/c/{code}")) {
            if upgrade && rest.starts_with("/ws") {
                use tokio_tungstenite::tungstenite::Message;
                use tokio_tungstenite::tungstenite::protocol::Role;
                let accept = crate::codec::accept_key(&ws_key);
                let response = format!(
                    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
                );
                stream.write_all(response.as_bytes()).expect("fake relay 101");
                let _ = stream.flush();
                let mut socket = tokio_tungstenite::tungstenite::WebSocket::from_raw_socket(stream, Role::Server, None);
                loop {
                    match socket.read() {
                        Ok(Message::Text(text)) => {
                            let _ = socket.send(Message::Text(text));
                            let _ = socket.flush();
                        }
                        Ok(Message::Binary(bytes)) => {
                            let _ = socket.send(Message::Binary(bytes));
                            let _ = socket.flush();
                        }
                        Ok(Message::Ping(payload)) => {
                            let _ = socket.send(Message::Pong(payload));
                        }
                        Ok(Message::Pong(_)) | Ok(Message::Frame(_)) => {}
                        Ok(Message::Close(_)) | Err(_) => break,
                    }
                }
                return;
            }
            let mut body = vec![0u8; content_length];
            if content_length > 0 && stream.read_exact(&mut body).is_err() {
                return;
            }
            match (method, rest) {
                ("GET", "/.well-known/nexo/environment") => {
                    let payload = json!({
                        "ok": true,
                        "kind": "nexo-environment",
                        "environmentId": "env-relay-1",
                        "name": "Relay Host",
                        "workingDirectory": "/work/relay",
                        "daemonVersion": "0.1.0",
                        "protocolVersion": 1,
                    })
                    .to_string();
                    respond(&mut stream, "200 OK", "application/json", payload.as_bytes(), false);
                }
                ("POST", "/api/auth/websocket-ticket") => {
                    assert!(body.is_empty());
                    let payload = json!({
                        "ok": true,
                        "ticket": "tick-relay-123",
                        "expiresInSeconds": 30,
                    })
                    .to_string();
                    respond(&mut stream, "200 OK", "application/json", payload.as_bytes(), false);
                }
                ("GET", "/error") => {
                    respond(&mut stream, "502 Bad Gateway", "application/json", br#"{"ok":false}"#, false);
                }
                ("GET", "/chunked") => {
                    respond(&mut stream, "200 OK", "application/json", br#"{"ok":true,"chunked":true}"#, true);
                }
                _ => {
                    let payload = json!({
                        "ok": true,
                        "echo": rest,
                        "method": method,
                        "body": String::from_utf8_lossy(&body),
                    })
                    .to_string();
                    respond(&mut stream, "200 OK", "application/json", payload.as_bytes(), false);
                }
            }
        } else {
            respond(&mut stream, "404 Not Found", "application/json", br#"{"ok":false}"#, false);
        }
    }

    fn start_fake_relay() -> FakeRelay {
        let listener = TcpListener::bind("127.0.0.1:0").expect("fake relay bind");
        let addr = listener.local_addr().expect("fake relay addr");
        listener.set_nonblocking(true).expect("nonblocking");
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = Arc::clone(&stop);
        let thread = std::thread::spawn(move || {
            while !stop_thread.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        std::thread::spawn(move || handle_fake_relay(stream, "relaytestcode0123456789"));
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        FakeRelay {
            addr,
            stop,
            thread: Some(thread),
        }
    }

    #[test]
    fn relay_pairing_and_proxy_round_trip() {
        let relay = start_fake_relay();
        let scratch = tempfile::tempdir().expect("temp state dir");
        let previous = std::env::var_os("NEXO_STATE_DIR");
        // SAFETY: no other test in this crate reads NEXO_STATE_DIR at the same time.
        unsafe {
            std::env::set_var("NEXO_STATE_DIR", scratch.path());
        }
        let endpoint = RelayEndpoint {
            scheme: "http".to_owned(),
            host: "127.0.0.1".to_owned(),
            port: relay.addr.port(),
            base_path: String::new(),
        };
        // Chunked relay answers are de-chunked before JSON parsing.
        let (status, headers, body) = relay_http_exchange(
            &endpoint,
            "relaytestcode0123456789",
            "GET",
            "/chunked",
            &[],
            &[],
        )
        .expect("chunked exchange");
        assert_eq!(status, 200);
        assert_eq!(body, br#"{"ok":true,"chunked":true}"#);
        let _ = headers;

        let paired = pair_relay(
            &format!("http://{}", relay.addr),
            "relaytestcode0123456789",
            "My Relay Host",
        )
        .expect("pair relay");
        let target = paired["target"].as_str().expect("target").to_owned();
        assert_eq!(target, "relay:env-relay-1");

        let local = ensure(&target).expect("ensure relay proxy");
        assert_eq!(working_directory(&target).as_deref(), Some("/work/relay"));

        let (status, echo) = http_json("127.0.0.1", local.port(), "GET", "/echo", None, None)
            .expect("http through relay proxy");
        assert_eq!(status, 200);
        assert_eq!(echo["echo"], "/echo");

        let ticket = ticket(&target).expect("ticket through relay proxy");
        assert_eq!(ticket["ticket"], "tick-relay-123");
        assert_eq!(ticket["endpoint"], local.to_string());

        let url = format!("ws://{local}/ws?ticket=tick-relay-123");
        let request = tokio_tungstenite::tungstenite::client::IntoClientRequest::into_client_request(url.as_str())
            .expect("ws request");
        let (mut socket, _) = tokio_tungstenite::tungstenite::connect(request).expect("local ws bridge");
        {
            use tokio_tungstenite::tungstenite::Message;
            socket.send(Message::Text("hello relay".into())).expect("send text");
            let _ = socket.flush();
            match socket.read().expect("read text") {
                Message::Text(text) => assert_eq!(text.as_str(), "hello relay"),
                other => panic!("expected text echo, got {other:?}"),
            }
            socket.send(Message::Binary(vec![1u8, 2, 3].into())).expect("send binary");
            let _ = socket.flush();
            match socket.read().expect("read binary") {
                Message::Binary(bytes) => assert_eq!(&bytes[..], &[1, 2, 3]),
                other => panic!("expected binary echo, got {other:?}"),
            }
            let _ = socket.close(None);
        }

        let accounts = read_accounts(&accounts_path().expect("accounts path")).expect("accounts");
        assert_eq!(accounts.len(), 1);
        assert!(accounts[0].is_relay());
        assert_eq!(accounts[0].relay_code, "relaytestcode0123456789");
        assert!(list_account_rows().expect("rows")[0]["transport"] == "relay");

        disconnect(&target);
        remove(&target).expect("remove relay account");
        match previous {
            Some(value) => unsafe {
                std::env::set_var("NEXO_STATE_DIR", value);
            },
            None => unsafe {
                std::env::remove_var("NEXO_STATE_DIR");
            },
        }
    }
}
