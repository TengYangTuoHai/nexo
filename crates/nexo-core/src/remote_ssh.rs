//! iOS's way to another machine: an SSH client inside this process.
//!
//! A phone has no `ssh` to start and no daemon of its own, so both halves of the
//! desktop transport move here: the connection is `russh` in this process, and the
//! forward is a loopback listener whose accepted connections become `direct-tcpip`
//! channels on that connection. Everything above this module — the HTTP readiness
//! probe, the ticket, the WebSocket the GUI speaks — is exactly what a desktop
//! window does through `ssh -L`, so the protocol and the UI need no second path.
//!
//! The remote daemon is still the same process on the same machine; this module
//! starts it with the same script `remote` uses, over an exec channel, and keeps
//! its token here. A phone therefore controls a machine without running anything
//! on itself that the machine could not run.
//!
//! Accounts, not `~/.ssh/config`: iOS has no ssh config and no agent, so an
//! environment is a saved host, port, user and one secret. The secret lives in the
//! app's own state directory (0600, inside the sandbox); it never reaches the
//! script side.

use crate::{bootstrap, now_ms, remote};
use russh::ChannelMsg;
use russh::keys::PublicKeyOrCertificate;
use russh::client::{self, Handle};
use russh::keys::PrivateKeyWithHashAlg;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Write;
use std::net::SocketAddr;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

/// The saved environments, under the local state directory. The same file name a
/// desktop uses, with the fields a phone needs: a desktop `target` is handed to
/// `ssh`, which owns the credentials; here the credentials are the account.
pub const ACCOUNTS_FILE: &str = "environments.json";
/// How long one connect may take before the UI is told it failed.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// How long a freshly built forward may take to answer.
const FORWARD_TIMEOUT: Duration = Duration::from_millis(6_000);
/// What a remote shell may print before its answer; the rest is dropped.
const OUTPUT_LIMIT: usize = 64 * 1024;

/// One saved machine.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Account {
    /// The id a window uses for this environment, `user@host` (with `:port` when it
    /// is not 22), so a row reads as the machine it belongs to.
    pub target: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    /// The password, for a machine that accepts one. Empty when the account uses a key.
    pub password: String,
    /// An OpenSSH private key, pasted or imported by the user. Empty for a password.
    pub private_key: String,
    /// The key's passphrase, empty when it has none.
    pub passphrase: String,
    /// The host key accepted on first contact, as a `SHA256:` fingerprint. A later
    /// connection that presents another key is refused.
    pub host_key: String,
    pub added_at_ms: u64,
}

impl Account {
    /// The id the window uses for this account.
    pub fn target(&self) -> String {
        if self.port == 22 {
            format!("{}@{}", self.user, self.host)
        } else {
            format!("{}@{}:{}", self.user, self.host, self.port)
        }
    }
}

/* ------------------------------------------------------------------ store ---- */

/// Where the accounts live: the app's own state directory.
pub fn accounts_path() -> Result<PathBuf, String> {
    Ok(bootstrap::state_dir()?.join(ACCOUNTS_FILE))
}

/// The saved accounts. A missing file is an empty list; one that cannot be read is
/// an error the UI shows, because silently forgetting a machine is worse.
pub fn read_accounts(path: &Path) -> Result<Vec<Account>, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("could not read {}: {error}", path.display())),
    };
    let parsed: Value = serde_json::from_str(&text)
        .map_err(|error| format!("{} is not account JSON: {error}", path.display()))?;
    let mut accounts = Vec::new();
    for entry in parsed.get("environments").and_then(Value::as_array).into_iter().flatten() {
        let Some(account) = account_of(entry) else {
            continue;
        };
        accounts.push(account);
    }
    Ok(accounts)
}

/// One stored row, or `None` when it is missing what a connection needs.
fn account_of(entry: &Value) -> Option<Account> {
    let host = entry.get("host")?.as_str()?.trim().to_owned();
    let user = entry.get("user")?.as_str()?.trim().to_owned();
    if host.is_empty() || user.is_empty() {
        return None;
    }
    let port = entry.get("port").and_then(Value::as_u64).unwrap_or(22) as u16;
    let mut account = Account {
        host,
        user,
        port,
        password: entry.get("password").and_then(Value::as_str).unwrap_or_default().to_owned(),
        private_key: entry.get("privateKey").and_then(Value::as_str).unwrap_or_default().to_owned(),
        passphrase: entry.get("passphrase").and_then(Value::as_str).unwrap_or_default().to_owned(),
        host_key: entry.get("hostKey").and_then(Value::as_str).unwrap_or_default().to_owned(),
        added_at_ms: entry.get("addedAtMs").and_then(Value::as_u64).unwrap_or_default(),
        ..Account::default()
    };
    account.target = account.target();
    Some(account)
}

/// Writes the list 0600 by rename, so a reader never sees half of it.
pub fn write_accounts(path: &Path, accounts: &[Account]) -> Result<(), String> {
    let rows: Vec<Value> = accounts
        .iter()
        .map(|account| {
            json!({
                "target": account.target(),
                "host": account.host,
                "port": account.port,
                "user": account.user,
                "password": account.password,
                "privateKey": account.private_key,
                "passphrase": account.passphrase,
                "hostKey": account.host_key,
                "addedAtMs": account.added_at_ms,
            })
        })
        .collect();
    let payload = json!({ "version": 2, "environments": rows });
    if let Some(directory) = path.parent() {
        std::fs::create_dir_all(directory)
            .map_err(|error| format!("could not create {}: {error}", directory.display()))?;
        std::fs::set_permissions(directory, std::fs::Permissions::from_mode(0o700))
            .map_err(|error| format!("could not protect {}: {error}", directory.display()))?;
    }
    let temp = path.with_extension(format!("json.tmp.{}", std::process::id()));
    let result = (|| {
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(&temp)
            .map_err(|error| format!("could not write {}: {error}", temp.display()))?;
        file.write_all(payload.to_string().as_bytes())
            .map_err(|error| format!("could not write {}: {error}", temp.display()))?;
        std::fs::rename(&temp, path)
            .map_err(|error| format!("could not publish {}: {error}", path.display()))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

/// An account from the JSON the add sheet sends: `{ host, port, user, password |
/// privateKey, passphrase }`. The fields are checked here, because a host name is
/// put into a DNS lookup and a user name into an SSH handshake, and neither may be
/// empty or carry whitespace the user only meant as typing.
///
/// The target is derived from the account, not sent by the sheet: `user@host`, with
/// the port when it is not 22. It is the row's id, so it must not be able to say
/// two different things for one machine.
pub fn parse_account(input: &str) -> Result<Account, String> {
    let parsed: Value = serde_json::from_str(input)
        .map_err(|error| format!("the account is not JSON: {error}"))?;
    let text = |field: &str| -> String {
        parsed
            .get(field)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_owned()
    };
    let host = text("host");
    if host.is_empty() {
        return Err("an environment needs a host".to_owned());
    }
    if host.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("a host cannot contain whitespace".to_owned());
    }
    let user = text("user");
    if user.is_empty() {
        return Err("an environment needs a user name".to_owned());
    }
    if user.chars().any(|c| c.is_whitespace() || c.is_control() || c == '@') {
        return Err("a user name cannot contain whitespace or '@'".to_owned());
    }
    let port = match parsed.get("port") {
        None | Some(Value::Null) => 22,
        Some(value) => value
            .as_u64()
            .filter(|port| (1..=65_535).contains(port))
            .ok_or("a port is a number from 1 to 65535")? as u16,
    };
    let password = parsed
        .get("password")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    // A key is pasted with its own newlines, so it is not trimmed to nothing.
    let private_key = parsed
        .get("privateKey")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    let passphrase = parsed
        .get("passphrase")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    if password.is_empty() && private_key.is_empty() {
        return Err("an environment needs a password or a private key".to_owned());
    }
    if !private_key.is_empty() && !private_key.contains("PRIVATE KEY") {
        return Err("that is not an OpenSSH private key".to_owned());
    }
    let mut account = Account {
        host,
        port,
        user,
        password,
        private_key,
        passphrase,
        added_at_ms: now_ms() as u64,
        ..Account::default()
    };
    account.target = account.target();
    Ok(account)
}

/// Adds one account, replacing the row with the same target so re-saving a machine
/// after a password change does not create a second one. A new row keeps the host
/// key the previous row had: a credential change is not a new machine.
pub fn add_account(path: &Path, account: Account) -> Result<Vec<Account>, String> {
    let mut accounts = read_accounts(path)?;
    match accounts.iter_mut().find(|saved| saved.target == account.target) {
        Some(saved) => {
            let host_key = std::mem::take(&mut saved.host_key);
            let added_at_ms = saved.added_at_ms;
            *saved = Account {
                host_key: if account.host_key.is_empty() { host_key } else { account.host_key },
                added_at_ms: if added_at_ms == 0 { account.added_at_ms } else { added_at_ms },
                ..account
            };
        }
        None => accounts.push(account),
    }
    write_accounts(path, &accounts)?;
    Ok(accounts)
}

/// Removes one account, and closes its connection with it.
pub fn remove_account(path: &Path, target: &str) -> Result<Vec<Account>, String> {
    let mut accounts = read_accounts(path)?;
    accounts.retain(|account| account.target() != target);
    write_accounts(path, &accounts)?;
    close_session(target);
    Ok(accounts)
}

/* ------------------------------------------------------------------ lists ---- */

/// The saved environments with what their connection is doing, as the settings list
/// draws them.
pub fn list_environments() -> Value {
    let path = match accounts_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match read_accounts(&path) {
        Ok(accounts) => {
            let rows: Vec<Value> = accounts
                .iter()
                .map(|account| {
                    let (state, endpoint) = environment_state(&account.target());
                    json!({
                        "target": account.target(),
                        "state": state,
                        "endpoint": endpoint,
                        "host": account.host,
                        "port": account.port,
                        "user": account.user,
                        "hostKey": account.host_key,
                    })
                })
                .collect();
            json!({ "ok": true, "environments": rows })
        }
        Err(message) => json!({ "ok": false, "code": "ENVIRONMENTS_UNREADABLE", "message": message }),
    }
}

/// Adds one account from the sheet's words and returns the refreshed list.
pub fn add_and_list(input: &str) -> Value {
    let account = match parse_account(input) {
        Ok(account) => account,
        Err(message) => return json!({ "ok": false, "code": "ENVIRONMENT_REFUSED", "message": message }),
    };
    let path = match accounts_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match add_account(&path, account) {
        Ok(_) => list_environments(),
        Err(message) => json!({ "ok": false, "code": "ENVIRONMENT_REFUSED", "message": message }),
    }
}

/// Forgets one account and returns the refreshed list.
pub fn remove_and_list(target: &str) -> Value {
    let path = match accounts_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match remove_account(&path, target) {
        Ok(_) => list_environments(),
        Err(message) => json!({ "ok": false, "code": "ENVIRONMENT_REFUSED", "message": message }),
    }
}

/* ------------------------------------------------------------- connecting ---- */

/// One live connection and its forward. The handle is shared with the forward's
/// tasks, so it is an `Arc`; the session owns the one reference the app can close.
struct Session {
    /// The loopback address the GUI connects to.
    local: SocketAddr,
    /// The remote daemon instance behind it. A forward that answers as a different
    /// instance is a restarted daemon, not a healthy session.
    instance: String,
    token: String,
    /// The daemon's own working directory on that machine.
    working_directory: String,
    handle: Arc<Handle<Client>>,
    forward: tokio::task::JoinHandle<()>,
}

impl Session {
    fn close(self) {
        self.forward.abort();
        let handle = self.handle.clone();
        runtime().spawn(async move {
            let _ = handle
                .disconnect(russh::Disconnect::ByApplication, "", "en")
                .await;
        });
    }
}

/// What the host key check learned while connecting. The handler cannot return a
/// reason, only yes or no, so it leaves the reason here for the caller to read.
#[derive(Default)]
struct HostKeyCheck {
    pinned: String,
    seen: String,
    mismatch: bool,
}

/// The SSH client's handler: the one decision the transport leaves to us is which
/// host keys are acceptable.
///
/// First contact with a machine accepts its key and records the fingerprint, which
/// the account keeps so the next connection can demand the same one. A key that
/// changed is refused: that is either a rebuilt machine or a machine being
/// impersonated, and only the person can tell which.
struct Client {
    check: Arc<Mutex<HostKeyCheck>>,
}

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let fingerprint = server_public_key
            .public_key()
            .fingerprint(russh::keys::HashAlg::Sha256)
            .to_string();
        let mut check = lock(&self.check);
        check.seen = fingerprint.clone();
        if check.pinned.is_empty() {
            return Ok(true);
        }
        if check.pinned == fingerprint {
            return Ok(true);
        }
        check.mismatch = true;
        Ok(false)
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The process's connections, one per target, and the one SSH runtime they share.
fn sessions() -> &'static Mutex<BTreeMap<String, Session>> {
    static SESSIONS: OnceLock<Mutex<BTreeMap<String, Session>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

/// Serializes whole ensure passes so two opens cannot start two connections for the
/// same environment.
fn ensure_lock() -> &'static Mutex<()> {
    static ENSURE: OnceLock<Mutex<()>> = OnceLock::new();
    ENSURE.get_or_init(|| Mutex::new(()))
}

/// The runtime the SSH client runs on. The GUI's own code calls into it from a
/// blocking thread (nsh's async boundary), which is why it lives here rather than
/// being owned by a window.
fn runtime() -> &'static tokio::runtime::Runtime {
    static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("the SSH runtime starts")
    })
}

/// What the GUI is told about one target.
fn environment_state(target: &str) -> (String, String) {
    let alive = lock(sessions())
        .get(target)
        .map(|session| !session.handle.is_closed());
    if alive == Some(true) {
        let open = lock(sessions());
        if let Some(session) = open.get(target) {
            return ("connected".to_owned(), session.local.to_string());
        }
    }
    // A dropped connection is not a session: forget it now rather than letting a
    // later ticket call use a socket nobody listens on.
    if let Some(session) = lock(sessions()).remove(target) {
        session.close();
    }
    ("idle".to_owned(), String::new())
}

/// Makes sure the target's daemon answers through a forward, and returns the local
/// endpoint. A healthy connection is reused; anything else is rebuilt from scratch.
pub fn ensure(target: &str, release_version: &str) -> Result<SocketAddr, String> {
    ensure_at(&accounts_path()?, target, release_version)
}

/// As [`ensure`], against one accounts file: a test owns its own directory, and the
/// app owns the one under its state directory.
fn ensure_at(accounts: &Path, target: &str, release_version: &str) -> Result<SocketAddr, String> {
    let _serial = lock(ensure_lock());
    if let Some(local) = live_session(target) {
        return Ok(local);
    }
    rebuild(accounts, target, release_version)
}

fn live_session(target: &str) -> Option<SocketAddr> {
    let (local, instance, token) = {
        let open = lock(sessions());
        let session = open.get(target)?;
        if session.handle.is_closed() {
            return None;
        }
        (session.local, session.instance.clone(), session.token.clone())
    };
    let answer = remote::probe(local, &token)?;
    (answer.get("daemonInstanceId").and_then(Value::as_str) == Some(instance.as_str()))
        .then_some(local)
}

/// Brings one connection up: SSH first, then the remote daemon, then its token,
/// then the forward, then readiness through it.
fn rebuild(accounts: &Path, target: &str, release_version: &str) -> Result<SocketAddr, String> {
    close_session(target);
    let path = accounts;
    let account = read_accounts(path)?
        .into_iter()
        .find(|account| account.target() == target)
        .ok_or_else(|| format!("{target} is not a saved environment"))?;
    remote::remote_log(&format!("connect {target}"));
    let (handle, check) = runtime().block_on(connect(&account))?;
    let outcome = runtime().block_on(prepare(&handle, target, release_version));
    let (descriptor, token, instance) = match outcome {
        Ok(prepared) => prepared,
        Err(message) => {
            let handle = handle.clone();
            runtime().spawn(async move {
                let _ = handle
                    .disconnect(russh::Disconnect::ByApplication, "", "en")
                    .await;
            });
            return Err(message);
        }
    };
    let remote_endpoint = remote::remote_endpoint(&descriptor)?;
    let working_directory = descriptor
        .get("workingDirectory")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    // A first contact accepted the machine's key; keep it so the next connection
    // can demand the same one.
    let seen = lock(&check).seen.clone();
    if account.host_key.is_empty() && !seen.is_empty() {
        let mut updated = account.clone();
        updated.host_key = seen;
        let _ = add_account(&path, updated);
    }
    let (local, forward) = runtime()
        .block_on(start_forward(handle.clone(), remote_endpoint.port()))
        .map_err(|error| {
            let handle = handle.clone();
            runtime().spawn(async move {
                let _ = handle
                    .disconnect(russh::Disconnect::ByApplication, "", "en")
                    .await;
            });
            error
        })?;
    let token_for_probe = token.clone();
    let deadline = Instant::now() + FORWARD_TIMEOUT;
    loop {
        if let Some(answer) = remote::probe(local, &token_for_probe)
            && answer.get("daemonInstanceId").and_then(Value::as_str) == Some(instance.as_str())
        {
            break;
        }
        if Instant::now() > deadline {
            lock(sessions()).remove(target).map(|session| session.close());
            return Err(format!(
                "the forward to {target} did not answer within {} ms",
                FORWARD_TIMEOUT.as_millis()
            ));
        }
        std::thread::sleep(Duration::from_millis(80));
    }
    lock(sessions()).insert(
        target.to_owned(),
        Session {
            local,
            instance,
            token,
            working_directory,
            handle,
            forward,
        },
    );
    Ok(local)
}

/// The environment's own working directory, once a connection is up.
pub fn working_directory(target: &str) -> Option<String> {
    lock(sessions())
        .get(target)
        .map(|session| session.working_directory.clone())
        .filter(|directory| !directory.is_empty())
}

/// Buys a WebSocket ticket through the forward. The endpoint is the local one; the
/// ticket comes from the remote daemon and is not bound to an address.
pub fn ticket(target: &str, release_version: &str) -> Result<Value, String> {
    ticket_at(&accounts_path()?, target, release_version)
}

/// As [`ticket`], against one accounts file.
fn ticket_at(accounts: &Path, target: &str, release_version: &str) -> Result<Value, String> {
    let local = ensure_at(accounts, target, release_version)?;
    let token = {
        let open = lock(sessions());
        open.get(target)
            .map(|session| session.token.clone())
            .ok_or_else(|| format!("no connection is open to {target}"))?
    };
    match bootstrap::post_for_json(local, &token, remote::TICKET_PATH) {
        Ok(answer) => Ok(json!({
            "ok": true,
            "endpoint": local.to_string(),
            "ticket": answer.get("ticket"),
            "expiresInSeconds": answer.get("expiresInSeconds"),
        })),
        Err(error) => {
            // The connection may be half dead; the next call rebuilds it rather
            // than retrying a socket that just refused a valid token.
            close_session(target);
            Err(format!("the daemon at {target} refused its ticket: {error}"))
        }
    }
}

/// Closes one connection. The remote daemon keeps running.
pub fn disconnect(target: &str) {
    close_session(target);
}

/// Closes every connection, for the app's cleanup.
pub fn disconnect_all() {
    let drained: Vec<Session> = std::mem::take(&mut *lock(sessions()))
        .into_values()
        .collect();
    for session in drained {
        session.close();
    }
}

fn close_session(target: &str) {
    if let Some(session) = lock(sessions()).remove(target) {
        session.close();
    }
}

/* ------------------------------------------------------------- ssh calls ---- */

/// Connects and authenticates. The key, when the account has one, is tried first:
/// a machine may accept both, and the key is the stronger of the two.
async fn connect(account: &Account) -> Result<(Arc<Handle<Client>>, Arc<Mutex<HostKeyCheck>>), String> {
    let check = Arc::new(Mutex::new(HostKeyCheck {
        pinned: account.host_key.clone(),
        ..HostKeyCheck::default()
    }));
    let handler = Client { check: check.clone() };
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(15)),
        keepalive_max: 3,
        nodelay: true,
        ..client::Config::default()
    });
    let connecting = client::connect(config, (account.host.as_str(), account.port), handler);
    let mut handle = match tokio::time::timeout(CONNECT_TIMEOUT, connecting).await {
        Ok(Ok(handle)) => handle,
        Ok(Err(error)) => return Err(connect_error(account, &check, &error)),
        Err(_) => {
            return Err(format!(
                "{target} did not answer within {} s",
                CONNECT_TIMEOUT.as_secs(),
                target = account.target()
            ));
        }
    };
    authenticate(&mut handle, account).await?;
    Ok((Arc::new(handle), check))
}

/// The one message a connect failure gets: a changed host key is the case the
/// person must see in their own words, because the way out is theirs to choose.
fn connect_error(account: &Account, check: &Arc<Mutex<HostKeyCheck>>, error: &russh::Error) -> String {
    let check = lock(check);
    if check.mismatch {
        return format!(
            "HOST_KEY_CHANGED: {target} presented a different host key ({seen}); it was {pinned} when it was added",
            target = account.target(),
            seen = check.seen,
            pinned = check.pinned
        );
    }
    if error.to_string().to_lowercase().contains("key") && !check.seen.is_empty() {
        return format!(
            "HOST_KEY_REFUSED: {target} presented a host key this device does not trust ({seen})",
            target = account.target(),
            seen = check.seen
        );
    }
    format!("could not reach {target}: {error}", target = account.target())
}

/// Authenticates with the account's key and then its password, telling the user
/// which one the machine refused.
async fn authenticate(handle: &mut Handle<Client>, account: &Account) -> Result<(), String> {
    if !account.private_key.is_empty() {
        let key = russh::keys::decode_secret_key(
            &account.private_key,
            Some(account.passphrase.as_str()).filter(|pass| !pass.is_empty()),
        )
        .map_err(|error| format!("the private key could not be read: {error}"))?;
        let hash = handle
            .best_supported_rsa_hash()
            .await
            .map_err(|error| format!("the key exchange asked no hash: {error}"))?
            .flatten();
        let result = handle
            .authenticate_publickey(
                account.user.clone(),
                PrivateKeyWithHashAlg::new(Arc::new(key), hash),
            )
            .await
            .map_err(|error| format!("the key was not accepted: {error}"))?;
        if result.success() {
            return Ok(());
        }
    }
    if !account.password.is_empty() {
        let result = handle
            .authenticate_password(account.user.clone(), account.password.clone())
            .await
            .map_err(|error| format!("the password was not accepted: {error}"))?;
        if result.success() {
            return Ok(());
        }
        // macOS authenticates a password through keyboard-interactive as often as
        // through plain password auth; a machine that offers only the first would
        // otherwise refuse a password that is correct.
        if let Ok(mut response) = handle
            .authenticate_keyboard_interactive_start(account.user.clone(), None::<String>)
            .await
        {
            loop {
                match response {
                    client::KeyboardInteractiveAuthResponse::Success => return Ok(()),
                    client::KeyboardInteractiveAuthResponse::Failure { .. } => break,
                    client::KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                        let answers = vec![account.password.clone(); prompts.len()];
                        match handle.authenticate_keyboard_interactive_respond(answers).await {
                            Ok(next) => response = next,
                            Err(_) => break,
                        }
                    }
                }
            }
        }
        return Err(format!(
            "AUTH_REFUSED: {target} refused the password for {user}",
            target = account.target(),
            user = account.user
        ));
    }
    Err(format!(
        "AUTH_REFUSED: {target} refused the private key",
        target = account.target()
    ))
}

/// Runs the daemon's ensure script over an exec channel, then reads its token.
///
/// A machine that has no daemon gets the release this app ships with, installed
/// over the same connection — the desktop's `remote_ensure` with an exec channel
/// where `ssh_with_input` was.
async fn prepare(
    handle: &Handle<Client>,
    target: &str,
    release_version: &str,
) -> Result<(Value, String, String), String> {
    let script = remote::remote_ensure_script(release_version)?;
    let mut descriptor = answer_from(handle, target, &script).await?;
    if descriptor.get("code").and_then(Value::as_str) == Some("NO_HELPER") {
        let os = descriptor
            .get("os")
            .and_then(Value::as_str)
            .ok_or("REMOTE_FAILED: remote OS missing")?;
        let arch = descriptor
            .get("arch")
            .and_then(Value::as_str)
            .ok_or("REMOTE_FAILED: remote architecture missing")?;
        let daemon = tokio::task::block_in_place(|| {
            crate::remote_release::download(release_version, os, arch, &|| false)
        })?;
        install_daemon(handle, release_version, &daemon).await?;
        descriptor = answer_from(handle, target, &script).await?;
    }
    if descriptor.get("ok").and_then(Value::as_bool) == Some(false) {
        let code = descriptor
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("REMOTE_FAILED");
        let message = descriptor
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("the remote daemon could not be started");
        return Err(format!("{code}: {message}"));
    }
    if descriptor.get("endpoint").and_then(Value::as_str).is_none() {
        return Err(format!("the descriptor from {target} has no endpoint"));
    }
    let instance = descriptor
        .get("daemonInstanceId")
        .and_then(Value::as_str)
        .ok_or("the remote descriptor has no daemonInstanceId")?
        .to_owned();
    let token = run_script(
        handle,
        "PATH=\"$HOME/.local/bin:$HOME/bin:$PATH\"\nexport PATH\ncat \"$HOME/.nexo/token\" 2>/dev/null",
    )
    .await?
    .trim()
    .to_owned();
    if token.len() != 48 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!(
            "the remote daemon at {target} returned an invalid token"
        ));
    }
    Ok((descriptor, token, instance))
}

/// One run of the ensure script, as the JSON its last line carries.
async fn answer_from(handle: &Handle<Client>, target: &str, script: &str) -> Result<Value, String> {
    let output = run_script(handle, script).await?;
    let line = output
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .ok_or_else(|| format!("{target} printed nothing"))?;
    serde_json::from_str(line)
        .map_err(|error| format!("the remote answer from {target} is not JSON: {error}"))
}

/// Sends the downloaded daemon and runs the installer with it on stdin.
async fn install_daemon(
    handle: &Handle<Client>,
    version: &str,
    daemon: &crate::remote_release::DownloadedDaemon,
) -> Result<(), String> {
    let command = format!(
        "sh -c {} -- {} {}",
        remote::shell_quote(remote::INSTALL_REMOTE_DAEMON),
        remote::shell_quote(version),
        remote::shell_quote(&daemon.sha256)
    );
    let bytes = std::fs::read(&daemon.binary)
        .map_err(|error| format!("REMOTE_INSTALL: could not read the downloaded daemon: {error}"))?;
    run_command(handle, &command, Some(bytes), true)
        .await
        .map(|_| ())
        .map_err(|error| format!("REMOTE_INSTALL: {error}"))
}

/// Runs a script with `sh -s` and returns its stdout. The script arrives on stdin,
/// so no quoting layer stands between this side and the remote shell.
async fn run_script(handle: &Handle<Client>, script: &str) -> Result<String, String> {
    run_command(handle, "sh -s", Some(script.as_bytes().to_vec()), false).await
}

/// Runs one command on the remote host, optionally streaming `stdin` into it, and
/// returns its stdout. The exec request carries the command, so nothing here is
/// interpreted twice: `sh -s` reads the script from stdin, and the installer reads
/// the daemon's bytes from it.
async fn run_command(
    handle: &Handle<Client>,
    command: &str,
    stdin: Option<Vec<u8>>,
    quiet_stdout: bool,
) -> Result<String, String> {
    let mut channel = handle
        .channel_open_session()
        .await
        .map_err(|error| format!("could not open a channel: {error}"))?;
    channel
        .exec(true, command)
        .await
        .map_err(|error| format!("could not run the remote command: {error}"))?;
    if let Some(bytes) = stdin {
        for chunk in bytes.chunks(32 * 1024) {
            channel
                .data(chunk)
                .await
                .map_err(|error| format!("could not send to the remote command: {error}"))?;
        }
        channel
            .eof()
            .await
            .map_err(|error| format!("could not close the remote command's stdin: {error}"))?;
    }
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut status = None;
    while let Some(message) = channel.wait().await {
        match message {
            ChannelMsg::Data { data } => {
                if !quiet_stdout && stdout.len() < OUTPUT_LIMIT {
                    stdout.extend_from_slice(&data);
                }
            }
            ChannelMsg::ExtendedData { data, ext } if ext == 1 => {
                if stderr.len() < OUTPUT_LIMIT {
                    stderr.extend_from_slice(&data);
                }
            }
            ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
            ChannelMsg::Close => break,
            _ => {}
        }
    }
    if status.is_some_and(|status| status != 0) {
        let stderr = String::from_utf8_lossy(&stderr);
        let detail = stderr.lines().rev().find(|line| !line.trim().is_empty());
        return Err(match detail {
            Some(detail) => detail.trim().to_owned(),
            None => format!("the remote command exited with {}", status.unwrap_or_default()),
        });
    }
    Ok(String::from_utf8_lossy(&stdout).into_owned())
}

/// Binds a loopback listener whose connections become `direct-tcpip` channels to
/// the remote daemon's own loopback. This is `ssh -L` without a child process: the
/// GUI connects to the address this returns and sees the protocol unchanged.
async fn start_forward(
    handle: Arc<Handle<Client>>,
    remote_port: u16,
) -> Result<(SocketAddr, tokio::task::JoinHandle<()>), String> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|error| format!("could not reserve a loopback port: {error}"))?;
    let local = listener
        .local_addr()
        .map_err(|error| format!("could not read the reserved port: {error}"))?;
    let task = tokio::spawn(async move {
        loop {
            let Ok((stream, origin)) = listener.accept().await else {
                break;
            };
            let handle = handle.clone();
            tokio::spawn(async move {
                let Ok(channel) = handle
                    .channel_open_direct_tcpip(
                        "127.0.0.1",
                        u32::from(remote_port),
                        origin.ip().to_string(),
                        u32::from(origin.port()),
                    )
                    .await
                else {
                    return;
                };
                let mut stream = stream;
                let mut channel = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut stream, &mut channel).await;
            });
        }
    });
    Ok((local, task))
}

#[cfg(test)]
mod tests {
    use super::*;

    use russh::ChannelId;
    use russh::server::{Auth, Msg, Server as _, Session};
    use russh::Channel;

    const DESCRIPTOR: &str =
        r#"{"ok":true,"endpoint":"127.0.0.1:1","daemonInstanceId":"inst-1","workingDirectory":"/srv/checkout"}"#;
    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef";

    /// A real SSH server on loopback: it accepts one password, answers the daemon
    /// script with a descriptor and the token script with a token, and echoes back
    /// anything that arrives on a forwarded channel.
    struct TestServer {
        password: String,
    }

    impl russh::server::Server for TestServer {
        type Handler = TestHandler;
        fn new_client(&mut self, _: Option<SocketAddr>) -> TestHandler {
            TestHandler {
                password: self.password.clone(),
                forwarded: Vec::new(),
            }
        }
    }

    struct TestHandler {
        password: String,
        /// Channels opened as `direct-tcpip`, which echo what they receive.
        forwarded: Vec<ChannelId>,
    }

    impl russh::server::Handler for TestHandler {
        type Error = russh::Error;

        async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
            if user == "ada" && password == self.password {
                Ok(Auth::Accept)
            } else {
                Ok(Auth::reject())
            }
        }

        async fn channel_open_session(
            &mut self,
            _channel: Channel<Msg>,
            reply: russh::server::ChannelOpenHandle,
            _session: &mut Session,
        ) -> Result<(), Self::Error> {
            reply.accept().await;
            Ok(())
        }

        async fn channel_open_direct_tcpip(
            &mut self,
            channel: Channel<Msg>,
            _host: &str,
            _port: u32,
            _origin: &str,
            _origin_port: u32,
            reply: russh::server::ChannelOpenHandle,
            _session: &mut Session,
        ) -> Result<(), Self::Error> {
            self.forwarded.push(channel.id());
            reply.accept().await;
            Ok(())
        }

        async fn exec_request(
            &mut self,
            channel: ChannelId,
            _command: &[u8],
            session: &mut Session,
        ) -> Result<(), Self::Error> {
            session.channel_success(channel)?;
            Ok(())
        }

        async fn data(
            &mut self,
            channel: ChannelId,
            data: &[u8],
            session: &mut Session,
        ) -> Result<(), Self::Error> {
            if self.forwarded.contains(&channel) {
                session.data(channel, data.to_vec())?;
                return Ok(());
            }
            let script = String::from_utf8_lossy(data);
            let answer = if script.contains("daemon.json") { DESCRIPTOR } else { TOKEN };
            session.data(channel, answer.as_bytes().to_vec())?;
            session.eof(channel)?;
            session.exit_status_request(channel, 0)?;
            session.close(channel)?;
            Ok(())
        }
    }

    /// Starts the server on a loopback port and returns it.
    fn start_server(password: &str) -> u16 {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let password = password.to_owned();
        std::thread::spawn(move || {
            runtime().block_on(async move {
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                let key = russh::keys::PrivateKey::random(
                    &mut rand::rng(),
                    russh::keys::Algorithm::Ed25519,
                )
                .unwrap();
                let config = Arc::new(russh::server::Config {
                    keys: vec![key],
                    auth_rejection_time: Duration::from_millis(20),
                    auth_rejection_time_initial: Some(Duration::from_millis(0)),
                    inactivity_timeout: None,
                    ..russh::server::Config::default()
                });
                let mut server = TestServer { password };
                let _ = server.run_on_socket(config, &listener).await;
            });
        });
        port
    }

    fn account_for(port: u16) -> Account {
        Account {
            target: "ada@127.0.0.1".to_owned(),
            host: "127.0.0.1".to_owned(),
            port,
            user: "ada".to_owned(),
            password: "secret".to_owned(),
            ..Account::default()
        }
    }

    #[test]
    fn a_phone_authenticates_executes_and_forwards() {
        let port = start_server("secret");
        let account = account_for(port);

        let (handle, check) = runtime().block_on(connect(&account)).expect("connect");
        let seen = lock(&check).seen.clone();
        assert!(seen.starts_with("SHA256:"), "the host key is pinned as {seen}");

        let descriptor = runtime()
            .block_on(run_script(&handle, "cat \"$HOME/.nexo/daemon.json\""))
            .expect("the prepare script runs");
        assert!(descriptor.contains("daemonInstanceId"));
        let token = runtime()
            .block_on(run_script(&handle, "cat \"$HOME/.nexo/token\""))
            .expect("the token script runs");
        assert_eq!(token.trim(), TOKEN);

        let (local, forward) = runtime()
            .block_on(start_forward(handle.clone(), 4242))
            .expect("a forward starts");
        let mut stream = std::net::TcpStream::connect_timeout(&local, Duration::from_secs(2)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        stream.write_all(b"ping").unwrap();
        let mut echoed = [0u8; 4];
        std::io::Read::read_exact(&mut stream, &mut echoed).unwrap();
        assert_eq!(&echoed, b"ping", "the forward carries bytes both ways");
        forward.abort();
    }

    #[test]
    fn a_changed_host_key_is_refused_in_words() {
        let port = start_server("secret");
        let mut account = account_for(port);
        account.host_key = "SHA256:not-the-same-key".to_owned();
        let failure = runtime().block_on(connect(&account));
        let message = match failure {
            Ok(_) => panic!("a changed host key must be refused"),
            Err(message) => message,
        };
        assert!(message.contains("HOST_KEY_CHANGED"), "{message}");
        assert!(message.contains("SHA256:not-the-same-key"), "{message}");
    }

    #[test]
    fn a_wrong_password_is_refused_in_words() {
        let port = start_server("secret");
        let mut account = account_for(port);
        account.password = "wrong".to_owned();
        let message = runtime().block_on(connect(&account)).err().expect("refused");
        assert!(message.contains("AUTH_REFUSED"), "{message}");
    }

    fn temp_dir(name: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "nexo-ssh-{name}-{}-{}",
            std::process::id(),
            now_ms() as u64
        ));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn an_account_names_its_machine_and_its_port() {
        let account = parse_account(r#"{"host":"mac.local","user":"ada","password":"x"}"#).unwrap();
        assert_eq!(account.target(), "ada@mac.local");
        assert_eq!(account.port, 22);
        let account =
            parse_account(r#"{"host":"mac.local","port":2222,"user":"ada","password":"x"}"#).unwrap();
        assert_eq!(account.target(), "ada@mac.local:2222");
    }

    #[test]
    fn an_account_needs_a_host_a_user_and_one_secret() {
        for refused in [
            r#"{"user":"ada","password":"x"}"#,
            r#"{"host":"mac.local","password":"x"}"#,
            r#"{"host":"mac.local","user":"ada"}"#,
            r#"{"host":"mac local","user":"ada","password":"x"}"#,
            r#"{"host":"mac.local","user":"a@da","password":"x"}"#,
            r#"{"host":"mac.local","port":0,"user":"ada","password":"x"}"#,
            r#"{"host":"mac.local","user":"ada","privateKey":"not a key"}"#,
            "not json",
        ] {
            assert!(parse_account(refused).is_err(), "{refused} must be refused");
        }
    }

    #[test]
    fn accounts_round_trip_and_re_saving_keeps_the_host_key() {
        let path = temp_dir("accounts").join(ACCOUNTS_FILE);
        assert!(read_accounts(&path).unwrap().is_empty());
        let mut account = parse_account(
            r#"{"host":"mac.local","user":"ada","password":"first","privateKey":""}"#,
        )
        .unwrap();
        account.host_key = "SHA256:abc".to_owned();
        add_account(&path, account.clone()).unwrap();
        let mut changed = account.clone();
        changed.password = "second".to_owned();
        changed.host_key = String::new();
        add_account(&path, changed).unwrap();
        let saved = read_accounts(&path).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].password, "second");
        assert_eq!(saved[0].host_key, "SHA256:abc");
        assert_eq!(saved[0].added_at_ms, account.added_at_ms);
        // The file is not readable by anyone else.
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o077, 0, "the account file is 0600");
        remove_account(&path, &account.target()).unwrap();
        assert!(read_accounts(&path).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn the_ensure_script_is_the_desktops() {
        // One script, so a phone and a desktop start the same remote daemon.
        let script = remote::remote_ensure_script("0.0.1").unwrap();
        assert!(script.contains("daemon.json"));
        assert!(script.contains("NO_HELPER"));
    }
}
