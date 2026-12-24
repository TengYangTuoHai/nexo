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
pub const HTTP_ENVIRONMENTS_FILE: &str = "http_environments.json";
pub const SERVICE_TYPE: &str = "_nexo._tcp.local.";
const READINESS_PATH: &str = "/.well-known/nexo/environment";
const TICKET_PATH: &str = "/api/auth/websocket-ticket";
const PAIR_PATH: &str = "/api/auth/pair";
const PROBE_TIMEOUT: Duration = Duration::from_millis(2_000);
const ACCEPT_POLL: Duration = Duration::from_millis(50);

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
        let Some(host) = entry.get("host").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Some(port) = entry.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok()).filter(|&p| p > 0) else {
            continue;
        };
        let Some(token) = entry.get("token").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let name = entry
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(host)
            .to_owned();
        rows.push(HttpAccount {
            target: format!("{TARGET_PREFIX}{env_id}"),
            environment_id: env_id.to_owned(),
            name,
            host: host.to_owned(),
            port,
            token: token.to_owned(),
            added_at_ms: entry.get("addedAtMs").and_then(Value::as_u64).unwrap_or_default(),
        });
    }
    Ok(rows)
}

pub fn write_accounts(path: &Path, accounts: &[HttpAccount]) -> Result<(), String> {
    let rows: Vec<Value> = accounts
        .iter()
        .map(|account| {
            json!({
                "target": account.target,
                "environmentId": account.environment_id,
                "name": account.name,
                "host": account.host,
                "port": account.port,
                "token": account.token,
                "addedAtMs": account.added_at_ms,
            })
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
                "transport": "http",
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

    let (status, readiness) = http_json(
        &account.host,
        account.port,
        "GET",
        READINESS_PATH,
        Some(&account.token),
        None,
    )?;
    if status == 401 {
        return Err("AUTH_REFUSED: pairing was revoked on the host; pair again".to_owned());
    }
    if status != 200 {
        return Err(format!("the host answered HTTP {status}"));
    }
    let working_directory = readiness
        .get("workingDirectory")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();

    let remote_addr = resolve_remote(&account.host, account.port)?;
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
        remote_addr,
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

fn post_ticket(local: SocketAddr, token: &str) -> Result<(u16, Value), String> {
    http_json(
        "127.0.0.1",
        local.port(),
        "POST",
        TICKET_PATH,
        Some(token),
        Some(""),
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
        if let Ok((200, answer)) = post_ticket(local, &token)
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
    let (status, answer) = post_ticket(local, &token)?;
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
    let (status, _) = http_json(
        "127.0.0.1",
        local.0.port(),
        "GET",
        READINESS_PATH,
        Some(token),
        None,
    )
    .ok()?;
    (status == 200).then_some(local.0)
}

fn resolve_remote(host: &str, port: u16) -> Result<SocketAddr, String> {
    (host, port)
        .to_socket_addrs()
        .map_err(|error| format!("could not resolve {host}:{port}: {error}"))?
        .next()
        .ok_or_else(|| format!("{host}:{port} resolved to no address"))
}

fn spawn_proxy(
    listener: TcpListener,
    remote: SocketAddr,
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
                    std::thread::spawn(move || relay(client, remote, id, stopping, relays));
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

fn http_json(
    host: &str,
    port: u16,
    method: &str,
    path: &str,
    bearer: Option<&str>,
    body: Option<&str>,
) -> Result<(u16, Value), String> {
    let addr = resolve_remote(host, port)?;
    let mut stream = TcpStream::connect_timeout(&addr, PROBE_TIMEOUT)
        .map_err(|error| format!("could not connect to {host}:{port}: {error}"))?;
    let _ = stream.set_read_timeout(Some(PROBE_TIMEOUT));
    let _ = stream.set_write_timeout(Some(PROBE_TIMEOUT));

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
        spawn_proxy(listener, upstream_addr, Arc::clone(&stopping), Arc::clone(&relays));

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
}
