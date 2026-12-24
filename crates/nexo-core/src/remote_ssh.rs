//! A phone's way to another machine: an SSH client inside this process.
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
//! Accounts, not `~/.ssh/config`: a phone has no ssh config and no agent, so an
//! environment is a saved host, port, user and one secret. The secret is either a
//! password or a named key from [`crate::ssh_keys`]; both, and the machine list,
//! live in the app's own state directory (0600, inside the sandbox) and never
//! reach the script side.
//!
//! A machine may also name another saved machine as its jump host (`ProxyJump`):
//! the connection then opens a `direct-tcpip` channel on the jump host and speaks
//! SSH through it. Each hop authenticates and pins its own host key, so a jump
//! machine is trusted exactly as much as the machine behind it.

use crate::{bootstrap, now_ms, private_file, remote, ssh_keys};
use russh::ChannelMsg;
use russh::client::{self, Handle};
use russh::keys::{PrivateKey, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};
use std::time::{Duration, Instant};

/// The saved environments, under the local state directory. The same file name a
/// desktop uses, with the fields a phone needs: a desktop `target` is handed to
/// `ssh`, which owns the credentials; here the credentials are the account.
pub const ACCOUNTS_FILE: &str = "environments.json";
/// How long one connect may take before the UI is told it failed. One deadline
/// covers a whole jump-host chain, not each hop.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// The most jump hosts a chain may name, so a hand-edited file cannot make one
/// connection walk forever.
const MAX_JUMPS: usize = 5;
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
    /// What the rows call it. Empty reads as the target, so a machine saved
    /// before names existed keeps reading as its address.
    pub name: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    /// The password, for a machine that accepts one. Empty when the account uses a key.
    pub password: String,
    /// The named key in [`crate::ssh_keys`] this machine signs in with.
    pub key_id: String,
    /// An OpenSSH private key carried by the machine itself. Written by builds
    /// before the key list existed; a machine may still have one, and it is used
    /// when no key id is set.
    pub private_key: String,
    /// The inline key's passphrase, empty when it has none.
    pub passphrase: String,
    /// Another saved machine to reach this one through, as `ssh -J` does. Empty
    /// reaches it directly.
    pub via: String,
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
        name: entry.get("name").and_then(Value::as_str).unwrap_or_default().to_owned(),
        host,
        user,
        port,
        password: entry.get("password").and_then(Value::as_str).unwrap_or_default().to_owned(),
        key_id: entry.get("keyId").and_then(Value::as_str).unwrap_or_default().to_owned(),
        private_key: entry.get("privateKey").and_then(Value::as_str).unwrap_or_default().to_owned(),
        passphrase: entry.get("passphrase").and_then(Value::as_str).unwrap_or_default().to_owned(),
        via: entry.get("via").and_then(Value::as_str).unwrap_or_default().to_owned(),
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
                "name": account.name,
                "host": account.host,
                "port": account.port,
                "user": account.user,
                "password": account.password,
                "keyId": account.key_id,
                "privateKey": account.private_key,
                "passphrase": account.passphrase,
                "via": account.via,
                "hostKey": account.host_key,
                "addedAtMs": account.added_at_ms,
            })
        })
        .collect();
    private_file::write_json(path, &json!({ "version": 3, "environments": rows }))
}

/// An account from the JSON the add sheet sends: `{ host, port, user, password |
/// privateKey, passphrase }`. The fields are checked here, because a host name is
/// put into a DNS lookup and a user name into an SSH handshake, and neither may be
/// empty or carry whitespace the user only meant as typing.
///
/// The target is derived from the account, not sent by the sheet: `user@host`, with
/// the port when it is not 22. It is the row's id, so it must not be able to say
/// two different things for one machine.
pub fn parse_account(input: &str, previous: Option<&Account>) -> Result<Account, String> {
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
    let name = text("name");
    let password = parsed
        .get("password")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let key_id = text("keyId");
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
    let via = text("via");

    let mut account = Account {
        name,
        host,
        port,
        user,
        password,
        key_id,
        private_key,
        passphrase,
        via,
        added_at_ms: now_ms() as u64,
        ..Account::default()
    };
    account.target = account.target();

    // A sheet that leaves the credential out keeps the one the row already had
    // (a label or a jump host is not a reason to type the password again).
    if account.password.is_empty() && account.key_id.is_empty() && account.private_key.is_empty()
        && let Some(previous) = previous
    {
        account.password = previous.password.clone();
        account.key_id = previous.key_id.clone();
        account.private_key = previous.private_key.clone();
        account.passphrase = previous.passphrase.clone();
    }
    // A named key replaces the copy a machine carried.
    if !account.key_id.is_empty() {
        account.private_key.clear();
        account.passphrase.clear();
    }
    if account.password.is_empty() && account.key_id.is_empty() && account.private_key.is_empty() {
        return Err("an environment needs a password or a key".to_owned());
    }
    if !account.private_key.is_empty() && !account.private_key.contains("PRIVATE KEY") {
        return Err("that is not an OpenSSH private key".to_owned());
    }
    if account.via == account.target() {
        return Err("a machine cannot be its own jump host".to_owned());
    }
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

/// Saves the machine sheet's words, adding a machine when `previous` is empty and
/// replacing that row when it names one.
///
/// Replacement is where the rules live, because it is the only operation that can
/// change a machine's id:
///
/// * the same host and port keep the host key they were trusted with; a new
///   address is another machine and is trusted afresh;
/// * machines that jumped through the old id jump through the new one;
/// * every chain is resolved against the result, so a save cannot leave a loop or
///   a jump host that is not saved;
/// * the connections the change invalidates are closed, so the next look
///   reconnects with the new words.
pub fn save_account(
    accounts_path: &Path,
    keys_path: &Path,
    previous: &str,
    input: &str,
) -> Result<(Vec<Account>, String), String> {
    let accounts = read_accounts(accounts_path)?;
    let previous = previous.trim();
    let old = if previous.is_empty() {
        None
    } else {
        Some(
            accounts
                .iter()
                .find(|account| account.target() == previous)
                .cloned()
                .ok_or_else(|| format!("{previous} is not a saved environment"))?,
        )
    };
    let mut account = parse_account(input, old.as_ref())?;
    if !account.key_id.is_empty() {
        let keys = ssh_keys::read_keys(keys_path)?;
        if ssh_keys::find(&keys, &account.key_id).is_none() {
            return Err(format!(
                "KEY_MISSING: no saved key has the id {}",
                account.key_id
            ));
        }
    }
    if let Some(old) = &old {
        if old.host.eq_ignore_ascii_case(&account.host) && old.port == account.port {
            account.host_key = old.host_key.clone();
        }
        account.added_at_ms = if old.added_at_ms == 0 {
            account.added_at_ms
        } else {
            old.added_at_ms
        };
    }

    let mut next = accounts.clone();
    match old
        .as_ref()
        .and_then(|old| next.iter().position(|saved| saved.target == old.target))
    {
        Some(index) => {
            // Editing one machine onto another saved machine's address would
            // leave two rows sharing a target; deleting either later would remove
            // both, and jump-host resolution would have two answers.
            if next
                .iter()
                .enumerate()
                .any(|(other, saved)| other != index && saved.target() == account.target())
            {
                return Err(format!("{} is already saved", account.target()));
            }
            next[index] = account.clone();
        }
        None => {
            if next.iter().any(|saved| saved.target() == account.target()) {
                return Err(format!("{} is already saved", account.target()));
            }
            next.push(account.clone());
        }
    }
    if !previous.is_empty() && previous != account.target() {
        for saved in &mut next {
            if saved.via == previous {
                saved.via = account.target.clone();
            }
        }
    }
    for saved in &next {
        resolve_chain(&saved.target(), &next)?;
    }

    let touched = touched_by(&accounts, &[previous, &account.target()]);
    write_accounts(accounts_path, &next)?;
    let mut touched = touched;
    touched.extend(touched_by(&next, &[&account.target()]));
    close_touched(touched);
    Ok((next, account.target()))
}

/// Removes one account, and closes its connection with it. A machine another one
/// jumps through is kept: silently pointing that machine somewhere else would
/// break its connection for a deletion the person did not mean.
pub fn remove_account(path: &Path, target: &str) -> Result<Vec<Account>, String> {
    let mut accounts = read_accounts(path)?;
    let users: Vec<String> = accounts
        .iter()
        .filter(|account| account.via == target && account.target() != target)
        .map(Account::target)
        .collect();
    if !users.is_empty() {
        return Err(format!(
            "JUMP_IN_USE: {target} is the jump host for {}",
            users.join(", ")
        ));
    }
    accounts.retain(|account| account.target() != target);
    write_accounts(path, &accounts)?;
    close_session(target);
    Ok(accounts)
}

/// Forgets the host key a machine was trusted with, and closes its connection so
/// the next one is a first contact again.
pub fn forget_host_key(path: &Path, target: &str) -> Result<Vec<Account>, String> {
    let mut accounts = read_accounts(path)?;
    let account = accounts
        .iter_mut()
        .find(|account| account.target() == target)
        .ok_or_else(|| format!("{target} is not a saved environment"))?;
    account.host_key.clear();
    write_accounts(path, &accounts)?;
    close_session(target);
    Ok(accounts)
}

/// The saved machines whose route goes through one of `targets`: their
/// connections depend on the change. The given machines themselves are included.
fn touched_by(accounts: &[Account], targets: &[&str]) -> Vec<String> {
    accounts
        .iter()
        .filter(|account| {
            targets.contains(&account.target().as_str()) || chain_hits(account, accounts, targets)
        })
        .map(Account::target)
        .collect()
}

/// Whether the machine's jump-host chain names one of `targets`.
fn chain_hits(account: &Account, accounts: &[Account], targets: &[&str]) -> bool {
    let mut cursor = account.via.clone();
    let mut seen = std::collections::BTreeSet::new();
    while !cursor.is_empty() && seen.insert(cursor.clone()) {
        if targets.contains(&cursor.as_str()) {
            return true;
        }
        match accounts.iter().find(|account| account.target() == cursor) {
            Some(next) => cursor = next.via.clone(),
            None => break,
        }
    }
    false
}

fn close_touched(targets: Vec<String>) {
    for target in targets {
        close_session(&target);
    }
}

/// Forgets one key and returns the refreshed list. A key a machine signs in with
/// stays: removing it would leave that machine saved but unable to connect, and
/// swapping it for nothing is not what the person asked for.
pub fn remove_key_and_list(id: &str) -> Value {
    let path = match accounts_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    let keys_path = match ssh_keys::keys_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match remove_key_at(&path, &keys_path, id) {
        Ok(()) => ssh_keys::list_keys(),
        Err(message) => json!({ "ok": false, "code": "KEY_REFUSED", "message": message }),
    }
}

/// Removes one key unless a machine signs in with it.
pub fn remove_key_at(accounts_path: &Path, keys_path: &Path, id: &str) -> Result<(), String> {
    let accounts = read_accounts(accounts_path)?;
    let users: Vec<String> = accounts
        .iter()
        .filter(|account| account.key_id == id)
        .map(Account::target)
        .collect();
    if !users.is_empty() {
        return Err(format!("KEY_IN_USE: that key signs in to {}", users.join(", ")));
    }
    ssh_keys::remove_key(keys_path, id).map(|_| ())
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
                        "name": account.name,
                        "state": state,
                        "endpoint": endpoint,
                        "host": account.host,
                        "port": account.port,
                        "user": account.user,
                        "hostKey": account.host_key,
                        "keyId": account.key_id,
                        "via": account.via,
                        // What the editor may keep instead of asking again; the
                        // secret itself never crosses the boundary.
                        "hasPassword": !account.password.is_empty(),
                        "hasInlineKey": !account.private_key.is_empty(),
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
    let account = match parse_account(input, None) {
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

/// Saves the machine sheet's words and returns the refreshed list.
pub fn save_and_list(previous: &str, input: &str) -> Value {
    let path = match accounts_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    let keys_path = match ssh_keys::keys_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match save_account(&path, &keys_path, previous, input) {
        Ok((_, target)) => {
            let mut answer = list_environments();
            // The row's id, so the sheet can open the machine it just saved even
            // when the address — and with it the id — changed.
            answer["target"] = json!(target);
            answer
        }
        Err(message) => json!({ "ok": false, "code": "ENVIRONMENT_REFUSED", "message": message }),
    }
}

/// Forgets one machine's host key and returns the refreshed list.
pub fn forget_host_key_and_list(target: &str) -> Value {
    let path = match accounts_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match forget_host_key(&path, target) {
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

/// One live connection and its forward. Every SSH session on the chain is kept
/// alive here — the target first, then the jump hosts it was reached through —
/// because the inner session rides a channel of the outer one.
struct Session {
    /// The loopback address the GUI connects to.
    local: SocketAddr,
    /// The remote daemon instance behind it. A forward that answers as a different
    /// instance is a restarted daemon, not a healthy session.
    instance: String,
    token: String,
    /// The daemon's own working directory on that machine.
    working_directory: String,
    /// Target first, jump hosts after it.
    handles: Vec<Arc<Handle<Client>>>,
    forward: tokio::task::JoinHandle<()>,
}

impl Session {
    /// The machine's own connection: the one the forward runs on.
    fn handle(&self) -> &Arc<Handle<Client>> {
        &self.handles[0]
    }

    fn close(self) {
        self.forward.abort();
        for handle in self.handles {
            runtime().spawn(async move {
                let _ = handle
                    .disconnect(russh::Disconnect::ByApplication, "", "en")
                    .await;
            });
        }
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

/// Default timeout for remote shell commands run over SSH.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
/// Timeout for uploading and installing the remote daemon binary.
const INSTALL_TIMEOUT: Duration = Duration::from_secs(240);
/// Size of each chunk streamed over SSH stdin.
const STDIN_CHUNK_BYTES: usize = 32 * 1024;

/// Each target serializes its own connection attempts and carries a generation
/// counter so `disconnect(target)` cancels an in-flight `ensure` before it can
/// insert a stale session. Weak entries are pruned in batches so forgotten
/// targets cannot leave an unbounded lock registry behind.
#[derive(Default)]
struct TargetControl {
    ensure: Mutex<()>,
    generation: AtomicU64,
}

fn controls() -> &'static Mutex<BTreeMap<String, Weak<TargetControl>>> {
    static CONTROLS: OnceLock<Mutex<BTreeMap<String, Weak<TargetControl>>>> = OnceLock::new();
    CONTROLS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

fn target_control_in(
    all: &mut BTreeMap<String, Weak<TargetControl>>,
    target: &str,
) -> Arc<TargetControl> {
    if let Some(control) = all.get(target).and_then(Weak::upgrade) {
        return control;
    }
    if all.len() >= 64 && all.len().is_multiple_of(64) {
        all.retain(|_, control| control.strong_count() > 0);
    }
    let control = Arc::new(TargetControl::default());
    all.insert(target.to_owned(), Arc::downgrade(&control));
    control
}

fn target_control(target: &str) -> Arc<TargetControl> {
    target_control_in(&mut lock(controls()), target)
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
        .map(|session| !session.handle().is_closed());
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
    ensure_with_progress(target, release_version, &|_| {})
}

/// [`ensure`], reporting what the connection is doing before the daemon answers.
pub fn ensure_with_progress(
    target: &str,
    release_version: &str,
    progress: &dyn Fn(remote::PrepareStage),
) -> Result<SocketAddr, String> {
    ensure_at(&accounts_path()?, target, release_version, progress)
}

/// As [`ensure`], against one accounts file: a test owns its own directory, and the
/// app owns the one under its state directory.
fn ensure_at(
    accounts: &Path,
    target: &str,
    release_version: &str,
    progress: &dyn Fn(remote::PrepareStage),
) -> Result<SocketAddr, String> {
    let control = target_control(target);
    let _serial = lock(&control.ensure);
    let generation = control.generation.load(Ordering::SeqCst);
    if let Some(local) = live_session(target) {
        return Ok(local);
    }
    progress(remote::PrepareStage::Connecting);
    rebuild(accounts, target, release_version, progress, &control, generation)
}

fn live_session(target: &str) -> Option<SocketAddr> {
    let (local, instance, token) = {
        let open = lock(sessions());
        let session = open.get(target)?;
        if session.handle().is_closed() {
            return None;
        }
        (session.local, session.instance.clone(), session.token.clone())
    };
    let answer = remote::probe(local, &token)?;
    (answer.get("daemonInstanceId").and_then(Value::as_str) == Some(instance.as_str()))
        .then_some(local)
}

/// Brings one connection up: SSH first — through the jump hosts the machine
/// names — then the remote daemon, then its token, then the forward, then
/// readiness through it.
fn rebuild(
    accounts: &Path,
    target: &str,
    release_version: &str,
    progress: &dyn Fn(remote::PrepareStage),
    control: &TargetControl,
    generation: u64,
) -> Result<SocketAddr, String> {
    remove_session(target);
    let path = accounts;
    let saved = read_accounts(path)?;
    let chain = resolve_chain(target, &saved)?;
    // Every file read and every key decoded before the network is touched: the
    // async side only speaks SSH.
    let hops: Vec<Hop> = chain
        .iter()
        .map(|account| {
            Ok(Hop {
                account: account.clone(),
                credential: credential(account)?,
            })
        })
        .collect::<Result<_, String>>()?;
    remote::remote_log(&format!("connect {target}"));
    let (handles, pins) = runtime().block_on(connect_chain(&hops))?;
    if control.generation.load(Ordering::SeqCst) != generation {
        disconnect_all_of(&handles);
        return Err(format!("connection to {target} was cancelled"));
    }
    let handle = handles[0].clone();
    let outcome = runtime().block_on(prepare(&handle, target, release_version, progress));
    let (descriptor, token, instance) = match outcome {
        Ok(prepared) => prepared,
        Err(message) => {
            disconnect_all_of(&handles);
            return Err(message);
        }
    };
    let remote_endpoint = remote::remote_endpoint(&descriptor)
        .inspect_err(|_| disconnect_all_of(&handles))?;
    let working_directory = descriptor
        .get("workingDirectory")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    // A first contact accepted each machine's key; keep it so the next connection
    // can demand the same one. A jump host is a saved machine too, and its row
    // learns its key the same way.
    pin_host_keys(path, &pins);
    if control.generation.load(Ordering::SeqCst) != generation {
        disconnect_all_of(&handles);
        return Err(format!("connection to {target} was cancelled"));
    }
    progress(remote::PrepareStage::Forwarding);
    let (local, forward) = runtime()
        .block_on(start_forward(handle.clone(), remote_endpoint.port()))
        .inspect_err(|_| disconnect_all_of(&handles))?;
    let token_for_probe = token.clone();
    let deadline = Instant::now() + FORWARD_TIMEOUT;
    loop {
        if control.generation.load(Ordering::SeqCst) != generation {
            forward.abort();
            disconnect_all_of(&handles);
            return Err(format!("connection to {target} was cancelled"));
        }
        if let Some(answer) = remote::probe(local, &token_for_probe)
            && answer.get("daemonInstanceId").and_then(Value::as_str) == Some(instance.as_str())
        {
            break;
        }
        if Instant::now() > deadline {
            forward.abort();
            remove_session(target);
            disconnect_all_of(&handles);
            return Err(format!(
                "the forward to {target} did not answer within {} ms",
                FORWARD_TIMEOUT.as_millis()
            ));
        }
        std::thread::sleep(Duration::from_millis(80));
    }
    if control.generation.load(Ordering::SeqCst) != generation {
        forward.abort();
        disconnect_all_of(&handles);
        return Err(format!("connection to {target} was cancelled"));
    }
    lock(sessions()).insert(
        target.to_owned(),
        Session {
            local,
            instance,
            token,
            working_directory,
            handles,
            forward,
        },
    );
    Ok(local)
}

/// Closes the SSH sessions a failed connection opened, innermost last.
fn disconnect_all_of(handles: &[Arc<Handle<Client>>]) {
    for handle in handles {
        let handle = handle.clone();
        runtime().spawn(async move {
            let _ = handle
                .disconnect(russh::Disconnect::ByApplication, "", "en")
                .await;
        });
    }
}

/// Records the host key each machine presented when it had none recorded yet.
/// Read fresh, so a pin written for one machine cannot undo an edit made to
/// another while this connection was coming up.
fn pin_host_keys(path: &Path, pins: &[(String, String)]) {
    let Ok(mut accounts) = read_accounts(path) else {
        return;
    };
    let mut changed = false;
    for (target, seen) in pins {
        if seen.is_empty() {
            continue;
        }
        if let Some(account) = accounts.iter_mut().find(|account| &account.target() == target)
            && account.host_key.is_empty()
        {
            account.host_key = seen.clone();
            changed = true;
        }
    }
    if changed {
        let _ = write_accounts(path, &accounts);
    }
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
    let local = ensure_at(accounts, target, release_version, &|_| {})?;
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
    let live_controls: Vec<Arc<TargetControl>> = lock(controls())
        .values()
        .filter_map(Weak::upgrade)
        .collect();
    for control in live_controls {
        control.generation.fetch_add(1, Ordering::SeqCst);
    }
    let drained: Vec<Session> = std::mem::take(&mut *lock(sessions()))
        .into_values()
        .collect();
    for session in drained {
        session.close();
    }
}

fn remove_session(target: &str) {
    if let Some(session) = lock(sessions()).remove(target) {
        session.close();
    }
}

fn close_session(target: &str) {
    target_control(target)
        .generation
        .fetch_add(1, Ordering::SeqCst);
    remove_session(target);
}

/* ------------------------------------------------------------- ssh calls ---- */

/// One machine on the way to the target: what it is, and how it signs in.
struct Hop {
    account: Account,
    credential: Credential,
}

/// What one hop signs in with.
enum Credential {
    Key(Box<PrivateKey>),
    Password(String),
}

/// The chain from the target outwards: the target first, then its jump host, then
/// that machine's jump host, until one is reached directly.
///
/// The sheet refuses a loop, a missing jump host and a chain deeper than
/// [`MAX_JUMPS`], and this reads the file the same way — a file can be edited by
/// hand, and a broken chain has to fail with words rather than by walking
/// forever.
fn resolve_chain(target: &str, accounts: &[Account]) -> Result<Vec<Account>, String> {
    let mut chain: Vec<Account> = Vec::new();
    let mut cursor = target.to_owned();
    loop {
        if chain.len() > MAX_JUMPS {
            return Err(format!("JUMP_TOO_DEEP: more than {MAX_JUMPS} jump hosts"));
        }
        if let Some(start) = chain.iter().position(|account| account.target() == cursor) {
            let mut names: Vec<String> = chain[start..].iter().map(Account::target).collect();
            names.push(cursor);
            return Err(format!("JUMP_LOOP: {}", names.join(" → ")));
        }
        let account = match accounts.iter().find(|account| account.target() == cursor) {
            Some(account) => account.clone(),
            None if chain.is_empty() => return Err(format!("{target} is not a saved environment")),
            None => return Err(format!("JUMP_MISSING: the jump host {cursor} is not saved")),
        };
        cursor = account.via.clone();
        chain.push(account);
        if cursor.is_empty() {
            return Ok(chain);
        }
    }
}

/// What one machine signs in with. The key is decoded here, on the caller's
/// thread, so the async side only opens sockets.
fn credential(account: &Account) -> Result<Credential, String> {
    if !account.key_id.is_empty() {
        let keys = ssh_keys::read_keys(&ssh_keys::keys_path()?)?;
        let key = ssh_keys::find(&keys, &account.key_id).ok_or_else(|| {
            format!("KEY_MISSING: the key for {} was removed", account.target())
        })?;
        return ssh_keys::decode(key).map(|key| Credential::Key(Box::new(key)));
    }
    // A machine saved before the key list carries its own copy.
    if !account.private_key.is_empty() {
        let key = russh::keys::decode_secret_key(
            &account.private_key,
            Some(account.passphrase.as_str()).filter(|passphrase| !passphrase.is_empty()),
        )
        .map_err(|error| {
            format!(
                "the private key for {target} could not be read: {error}",
                target = account.target()
            )
        })?;
        return Ok(Credential::Key(Box::new(key)));
    }
    if !account.password.is_empty() {
        return Ok(Credential::Password(account.password.clone()));
    }
    Err(format!(
        "NO_CREDENTIAL: {target} has no password or key saved",
        target = account.target()
    ))
}

/// Connects every hop of the chain and authenticates each one. Returns the
/// sessions target-first, and the host key each machine presented.
///
/// The outermost machine is reached over TCP; every machine inside it gets a
/// `direct-tcpip` channel on the connection outside it, which carries an SSH
/// connection of its own (`ProxyJump`). One deadline covers the whole chain, so
/// a machine that never answers cannot stretch a dial to a minute.
type ConnectedChain = (Vec<Arc<Handle<Client>>>, Vec<(String, String)>);

async fn connect_chain(hops: &[Hop]) -> Result<ConnectedChain, String> {
    let deadline = Instant::now() + CONNECT_TIMEOUT;
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(15)),
        keepalive_max: 3,
        nodelay: true,
        ..client::Config::default()
    });
    let mut handles: Vec<Arc<Handle<Client>>> = Vec::new();
    let mut pins: Vec<(String, String)> = Vec::new();
    let mut outer: Option<Arc<Handle<Client>>> = None;

    for hop in hops.iter().rev() {
        let check = Arc::new(Mutex::new(HostKeyCheck {
            pinned: hop.account.host_key.clone(),
            ..HostKeyCheck::default()
        }));
        let target = hop.account.target();
        let connecting = handshake(&config, hop, &check, outer.clone());
        let mut handle = match tokio::time::timeout(remaining(deadline), connecting).await {
            Ok(Ok(handle)) => handle,
            Ok(Err(message)) => {
                disconnect_all_of(&handles);
                return Err(message);
            }
            Err(_) => {
                disconnect_all_of(&handles);
                return Err(format!(
                    "{target} did not answer within {} s",
                    CONNECT_TIMEOUT.as_secs()
                ));
            }
        };
        let signing_in = authenticate(&mut handle, &hop.account, &hop.credential);
        match tokio::time::timeout(remaining(deadline), signing_in).await {
            Ok(Ok(())) => {}
            Ok(Err(message)) => {
                disconnect_all_of(&handles);
                return Err(message);
            }
            Err(_) => {
                disconnect_all_of(&handles);
                return Err(format!(
                    "{target} did not accept a sign-in within {} s",
                    CONNECT_TIMEOUT.as_secs()
                ));
            }
        }
        let seen = lock(&check).seen.clone();
        pins.push((target, seen));
        let handle = Arc::new(handle);
        outer = Some(handle.clone());
        handles.push(handle);
    }

    // Built from the outside in; the caller reads the target first.
    handles.reverse();
    pins.reverse();
    Ok((handles, pins))
}

/// What is left of a deadline, never negative.
fn remaining(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

/// One SSH connection: over TCP for the outermost machine, over a `direct-tcpip`
/// channel of the connection outside it for every other.
async fn handshake(
    config: &Arc<client::Config>,
    hop: &Hop,
    check: &Arc<Mutex<HostKeyCheck>>,
    outer: Option<Arc<Handle<Client>>>,
) -> Result<Handle<Client>, String> {
    let handler = Client { check: check.clone() };
    let connected = match outer {
        None => {
            client::connect(
                config.clone(),
                (hop.account.host.as_str(), hop.account.port),
                handler,
            )
            .await
        }
        Some(outer) => {
            let channel = outer
                .channel_open_direct_tcpip(
                    hop.account.host.clone(),
                    u32::from(hop.account.port),
                    "127.0.0.1".to_owned(),
                    0,
                )
                .await
                .map_err(|error| {
                    format!(
                        "the jump host could not reach {target}: {error}",
                        target = hop.account.target()
                    )
                })?;
            client::connect_stream(config.clone(), channel.into_stream(), handler).await
        }
    };
    connected.map_err(|error| connect_error(&hop.account, check, &error))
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

/// Authenticates with the hop's key and then the account's password, telling the
/// user which one the machine refused. A machine may accept both, and the key is
/// the stronger of the two; a key saved beside a password keeps the password as
/// the fallback it always was.
async fn authenticate(
    handle: &mut Handle<Client>,
    account: &Account,
    credential: &Credential,
) -> Result<(), String> {
    if let Credential::Key(key) = credential {
        let hash = handle
            .best_supported_rsa_hash()
            .await
            .map_err(|error| format!("the key exchange asked no hash: {error}"))?
            .flatten();
        let result = handle
            .authenticate_publickey(
                account.user.clone(),
                PrivateKeyWithHashAlg::new(Arc::new((**key).clone()), hash),
            )
            .await
            .map_err(|error| format!("the key was not accepted: {error}"))?;
        if result.success() {
            return Ok(());
        }
    }
    // A machine may accept both; a key saved beside a password keeps the
    // password as the fallback it always was.
    let password = match credential {
        Credential::Password(password) => Some(password.as_str()),
        Credential::Key(_) => Some(account.password.as_str()).filter(|password| !password.is_empty()),
    };
    if let Some(password) = password {
        let result = handle
            .authenticate_password(account.user.clone(), password.to_owned())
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
                        let answers = vec![password.to_owned(); prompts.len()];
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
/// A machine whose daemon is not the one this app ships with is given that release
/// over the same connection — the desktop's `remote_ensure` with an exec channel
/// where `ssh_with_input` was.
async fn prepare(
    handle: &Handle<Client>,
    target: &str,
    release_version: &str,
    progress: &dyn Fn(remote::PrepareStage),
) -> Result<(Value, String, String), String> {
    let script = remote::remote_ensure_script(release_version)?;
    progress(remote::PrepareStage::Checking);
    let mut descriptor = answer_from(handle, target, release_version, &script).await?;
    if let Some(build) = remote::release_to_install(&descriptor, release_version)? {
        progress(remote::PrepareStage::Downloading);
        let daemon = tokio::task::block_in_place(|| {
            crate::remote_release::resolve(release_version, &build.os, &build.arch, &|| false)
        })
        .map_err(|error| match remote::machine_version(&descriptor) {
            Some(found) => format!(
                "OUTDATED_DAEMON: {target} runs daemon {found} and this app needs {release_version}; fetching that version failed: {error}"
            ),
            None => error,
        })?;
        progress(remote::PrepareStage::Installing);
        install_daemon(handle, release_version, &daemon).await?;
        progress(remote::PrepareStage::Starting);
        descriptor = answer_from(handle, target, release_version, &script).await?;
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
    remote::require_answering_version(target, &descriptor, release_version)?;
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
async fn answer_from(handle: &Handle<Client>, target: &str, version: &str, script: &str) -> Result<Value, String> {
    let output = run_script(handle, script).await?;
    let answer = remote::parse_remote_answer(target, &output)?;
    match remote::upgrade_script(&answer, version, script) {
        Some(upgrade) => remote::parse_remote_answer(target, &run_script(handle, &upgrade).await?),
        None => Ok(answer),
    }
}

enum StdinSource {
    Bytes(Vec<u8>),
    File(PathBuf),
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
    run_command(
        handle,
        &command,
        Some(StdinSource::File(daemon.binary.clone())),
        true,
        INSTALL_TIMEOUT,
    )
    .await
    .map(|_| ())
    .map_err(|error| format!("REMOTE_INSTALL: {error}"))
}

/// Runs a script with `sh -s` and returns its stdout. The script arrives on stdin,
/// so no quoting layer stands between this side and the remote shell.
async fn run_script(handle: &Handle<Client>, script: &str) -> Result<String, String> {
    run_command(
        handle,
        "sh -s",
        Some(StdinSource::Bytes(script.as_bytes().to_vec())),
        false,
        COMMAND_TIMEOUT,
    )
    .await
}

/// Runs one command on the remote host, optionally streaming `stdin` into it, and
/// returns its stdout. The exec request carries the command, so nothing here is
/// interpreted twice: `sh -s` reads the script from stdin, and the installer reads
/// the daemon's bytes from it.
async fn run_command(
    handle: &Handle<Client>,
    command: &str,
    stdin: Option<StdinSource>,
    quiet_stdout: bool,
    timeout: Duration,
) -> Result<String, String> {
    tokio::time::timeout(timeout, async move {
        let mut channel = handle
            .channel_open_session()
            .await
            .map_err(|error| format!("could not open a channel: {error}"))?;
        channel
            .exec(true, command)
            .await
            .map_err(|error| format!("could not run the remote command: {error}"))?;
        if let Some(source) = stdin {
            match source {
                StdinSource::Bytes(bytes) => {
                    for chunk in bytes.chunks(STDIN_CHUNK_BYTES) {
                        channel.data(chunk).await.map_err(|error| {
                            format!("could not send to the remote command: {error}")
                        })?;
                    }
                }
                StdinSource::File(path) => {
                    use std::io::Read;
                    let mut file = std::fs::File::open(&path).map_err(|error| {
                        format!("could not read the downloaded daemon: {error}")
                    })?;
                    let mut buffer = vec![0u8; STDIN_CHUNK_BYTES];
                    loop {
                        let read = tokio::task::block_in_place(|| file.read(&mut buffer)).map_err(
                            |error| format!("could not read the downloaded daemon: {error}"),
                        )?;
                        if read == 0 {
                            break;
                        }
                        channel.data(&buffer[..read]).await.map_err(|error| {
                            format!("could not send to the remote command: {error}")
                        })?;
                    }
                }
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
                ChannelMsg::ExtendedData { data, ext: 1 } => {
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
    })
    .await
    .map_err(|_| format!("the remote command timed out after {}s", timeout.as_secs()))?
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

    use russh::Channel;
    use russh::ChannelId;
    use russh::server::{Auth, Msg, Server as _, Session};
    use std::io::{Read, Write};

    const DESCRIPTOR: &str =
        r#"{"ok":true,"endpoint":"127.0.0.1:1","daemonInstanceId":"inst-1","workingDirectory":"/srv/checkout"}"#;
    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef";

    /// A real SSH server on loopback: it accepts one password, answers the daemon
    /// script with a descriptor and the token script with a token. A forwarded
    /// channel is either echoed back (`bridge` off, the machine behind the
    /// forward) or piped to the address the channel asked for (`bridge` on, a
    /// jump host).
    struct TestServer {
        password: String,
        bridge: bool,
    }

    impl russh::server::Server for TestServer {
        type Handler = TestHandler;
        fn new_client(&mut self, _: Option<SocketAddr>) -> TestHandler {
            TestHandler {
                password: self.password.clone(),
                bridge: self.bridge,
                forwarded: Vec::new(),
                bridged: Vec::new(),
            }
        }
    }

    struct TestHandler {
        password: String,
        /// Whether a `direct-tcpip` channel is piped to its destination.
        bridge: bool,
        /// Channels opened as `direct-tcpip`, which echo what they receive.
        forwarded: Vec<ChannelId>,
        /// Channels a jump host is piping, whose bytes it does not touch.
        bridged: Vec<ChannelId>,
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
            host: &str,
            port: u32,
            _origin: &str,
            _origin_port: u32,
            reply: russh::server::ChannelOpenHandle,
            _session: &mut Session,
        ) -> Result<(), Self::Error> {
            reply.accept().await;
            if self.bridge {
                // A jump host: the channel is a TCP connection the machine behind
                // it opens, so the bytes go to the address the client asked for.
                self.bridged.push(channel.id());
                let destination = format!("{host}:{port}");
                tokio::spawn(async move {
                    let Ok(mut ahead) = tokio::net::TcpStream::connect(destination).await else {
                        return;
                    };
                    let mut channel = channel.into_stream();
                    let _ = tokio::io::copy_bidirectional(&mut ahead, &mut channel).await;
                });
                return Ok(());
            }
            self.forwarded.push(channel.id());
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
            if self.bridged.contains(&channel) {
                // A jump host: the bytes belong to the connection behind it.
                return Ok(());
            }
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

    /// Starts the server on a loopback port and returns the port it listens on.
    fn start_server(password: &str, bridge: bool) -> u16 {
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
                let mut server = TestServer { password, bridge };
                let _ = server.run_on_socket(config, &listener).await;
            });
        });
        port
    }

    fn account_for(port: u16) -> Account {
        let mut account = Account {
            host: "127.0.0.1".to_owned(),
            port,
            user: "ada".to_owned(),
            password: "secret".to_owned(),
            ..Account::default()
        };
        account.target = account.target();
        account
    }

    fn hop_for(account: &Account) -> Hop {
        Hop {
            account: account.clone(),
            credential: credential(account).expect("a saved credential"),
        }
    }

    fn connect_one(account: &Account) -> Result<ConnectedChain, String> {
        runtime().block_on(connect_chain(&[hop_for(account)]))
    }

    #[test]
    fn a_phone_authenticates_executes_and_forwards() {
        let port = start_server("secret", false);
        let account = account_for(port);

        let (handles, pins) = connect_one(&account).expect("connect");
        let seen = &pins[0].1;
        assert!(seen.starts_with("SHA256:"), "the host key is pinned as {seen}");
        let handle = handles[0].clone();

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
        stream.read_exact(&mut echoed).unwrap();
        assert_eq!(&echoed, b"ping", "the forward carries bytes both ways");
        forward.abort();
    }

    #[test]
    fn a_machine_is_reached_through_its_jump_host() {
        let target_port = start_server("target-secret", false);
        let jump_port = start_server("jump-secret", true);
        let mut target = account_for(target_port);
        target.password = "target-secret".to_owned();
        let mut jump = account_for(jump_port);
        jump.password = "jump-secret".to_owned();
        target.via = jump.target();

        let (handles, pins) = runtime()
            .block_on(connect_chain(&[hop_for(&target), hop_for(&jump)]))
            .expect("the chain connects");
        assert_eq!(handles.len(), 2, "the target rides the jump host's connection");
        assert_eq!(pins.len(), 2);
        assert_eq!(pins[0].0, target.target());
        assert_eq!(pins[1].0, jump.target());
        assert!(pins.iter().all(|(_, seen)| seen.starts_with("SHA256:")));

        // The inner connection is a full SSH session: it runs the daemon script...
        let descriptor = runtime()
            .block_on(run_script(&handles[0], "cat \"$HOME/.nexo/daemon.json\""))
            .expect("the prepare script runs through the jump host");
        assert!(descriptor.contains("daemonInstanceId"));

        // ...and its forward comes back through both hops.
        let (local, forward) = runtime()
            .block_on(start_forward(handles[0].clone(), 4242))
            .expect("a forward starts");
        let mut stream = std::net::TcpStream::connect_timeout(&local, Duration::from_secs(2)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        stream.write_all(b"hello").unwrap();
        let mut echoed = [0u8; 5];
        stream.read_exact(&mut echoed).unwrap();
        assert_eq!(&echoed, b"hello");
        forward.abort();
    }

    #[test]
    fn a_jump_channel_carries_bytes_to_an_echo_server() {
        let echo = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let echo_port = echo.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in echo.incoming() {
                let Ok(mut stream) = stream else { continue };
                std::thread::spawn(move || {
                    let mut buffer = [0u8; 1024];
                    loop {
                        match stream.read(&mut buffer) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                if stream.write_all(&buffer[..n]).is_err() {
                                    break;
                                }
                            }
                        }
                    }
                });
            }
        });
        let jump_port = start_server("jump-secret", true);
        let mut jump = account_for(jump_port);
        jump.password = "jump-secret".to_owned();
        let (handles, _) = connect_one(&jump).expect("connect to the jump host");
        let channel = runtime()
            .block_on(handles[0].channel_open_direct_tcpip(
                "127.0.0.1",
                u32::from(echo_port),
                "127.0.0.1",
                0,
            ))
            .expect("a forwarded channel");
        runtime().block_on(async {
            let mut stream = channel.into_stream();
            tokio::io::AsyncWriteExt::write_all(&mut stream, b"ping").await.unwrap();
            let mut echoed = [0u8; 4];
            tokio::io::AsyncReadExt::read_exact(&mut stream, &mut echoed).await.unwrap();
            assert_eq!(&echoed, b"ping");
        });
    }

    #[test]
    fn a_changed_host_key_is_refused_in_words() {
        let port = start_server("secret", false);
        let mut account = account_for(port);
        account.host_key = "SHA256:not-the-same-key".to_owned();
        let message = connect_one(&account).err().expect("refused");
        assert!(message.contains("HOST_KEY_CHANGED"), "{message}");
        assert!(message.contains("SHA256:not-the-same-key"), "{message}");
    }

    #[test]
    fn a_wrong_password_is_refused_in_words() {
        let port = start_server("secret", false);
        let mut account = account_for(port);
        account.password = "wrong".to_owned();
        let message = connect_one(&account).err().expect("refused");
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
        let account =
            parse_account(r#"{"host":"mac.local","user":"ada","password":"x"}"#, None).unwrap();
        assert_eq!(account.target(), format!("{}@{}", "ada", "mac.local"));
        assert_eq!(account.port, 22);
        let account = parse_account(
            r#"{"host":"mac.local","port":2222,"user":"ada","password":"x"}"#,
            None,
        )
        .unwrap();
        assert_eq!(account.target(), format!("{}@{}:2222", "ada", "mac.local"));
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
            assert!(
                parse_account(refused, None).is_err(),
                "{refused} must be refused"
            );
        }
    }

    #[test]
    fn a_credential_left_out_keeps_the_saved_one() {
        let previous = Account {
            host: "mac.local".to_owned(),
            user: "ada".to_owned(),
            password: "saved".to_owned(),
            ..Account::default()
        };
        let account =
            parse_account(r#"{"host":"mac.local","user":"ada","name":"studio"}"#, Some(&previous))
                .unwrap();
        assert_eq!(account.password, "saved");
        assert_eq!(account.name, "studio");
    }

    #[test]
    fn accounts_round_trip_and_re_saving_keeps_the_host_key() {
        let path = temp_dir("accounts").join(ACCOUNTS_FILE);
        assert!(read_accounts(&path).unwrap().is_empty());
        let mut account = parse_account(
            r#"{"host":"mac.local","user":"ada","password":"first","privateKey":""}"#,
            None,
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
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0, "the account file is 0600");
        }
        remove_account(&path, &account.target()).unwrap();
        assert!(read_accounts(&path).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    /// One machine list and one key list in this run's own directory.
    fn files(name: &str) -> (PathBuf, PathBuf) {
        let directory = temp_dir(name);
        (
            directory.join(ACCOUNTS_FILE),
            directory.join(ssh_keys::KEYS_FILE),
        )
    }

    #[test]
    fn a_machine_is_saved_with_a_name_and_a_jump_host() {
        let (accounts, keys) = files("named-jump");
        save_account(
            &accounts,
            &keys,
            "",
            r#"{"name":"studio","host":"mac.local","user":"ada","password":"x"}"#,
        )
        .unwrap();
        save_account(
            &accounts,
            &keys,
            "",
            r#"{"name":"bastion","host":"jump.local","user":"ada","password":"y"}"#,
        )
        .unwrap();
        let saved = read_accounts(&accounts).unwrap();
        let studio = saved.iter().find(|account| account.name == "studio").unwrap().clone();
        let bastion = saved.iter().find(|account| account.name == "bastion").unwrap().clone();
        save_account(
            &accounts,
            &keys,
            &studio.target(),
            &json!({
                "name": "studio",
                "host": "mac.local",
                "user": "ada",
                "via": bastion.target(),
            })
            .to_string(),
        )
        .unwrap();
        let saved = read_accounts(&accounts).unwrap();
        let studio = saved.iter().find(|account| account.name == "studio").unwrap();
        assert_eq!(studio.via, bastion.target());
        assert_eq!(studio.password, "x", "the credential was kept");
        assert_eq!(saved.len(), 2);
        let _ = std::fs::remove_dir_all(accounts.parent().unwrap());
    }

    #[test]
    fn editing_a_machine_keeps_its_host_key_only_at_the_same_address() {
        let (accounts, keys) = files("host-key-edit");
        save_account(
            &accounts,
            &keys,
            "",
            r#"{"host":"mac.local","user":"ada","password":"x"}"#,
        )
        .unwrap();
        let mut saved = read_accounts(&accounts).unwrap();
        saved[0].host_key = "SHA256:pinned".to_owned();
        write_accounts(&accounts, &saved).unwrap();

        let target = read_accounts(&accounts).unwrap()[0].target();

        // Another label, same machine: the key it was trusted with stays.
        save_account(
            &accounts,
            &keys,
            &target,
            r#"{"name":"studio","host":"mac.local","user":"ada"}"#,
        )
        .unwrap();
        let saved = read_accounts(&accounts).unwrap();
        assert_eq!(saved[0].host_key, "SHA256:pinned");
        assert_eq!(saved[0].name, "studio");

        // Another address is another machine: it is trusted afresh.
        save_account(
            &accounts,
            &keys,
            &target,
            r#"{"name":"studio","host":"mac.local","port":2222,"user":"ada"}"#,
        )
        .unwrap();
        let saved = read_accounts(&accounts).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].port, 2222);
        assert_eq!(saved[0].host_key, "");
        assert_eq!(saved[0].password, "x");
        let _ = std::fs::remove_dir_all(accounts.parent().unwrap());
    }

    #[test]
    fn renaming_a_machine_points_its_jumpers_at_the_new_id() {
        let (accounts, keys) = files("rename");
        save_account(
            &accounts,
            &keys,
            "",
            r#"{"host":"jump.local","user":"ada","password":"y"}"#,
        )
        .unwrap();
        let jump = read_accounts(&accounts).unwrap()[0].clone();
        save_account(
            &accounts,
            &keys,
            "",
            &json!({ "host": "mac.local", "user": "ada", "password": "x", "via": jump.target() }).to_string(),
        )
        .unwrap();
        // The jump host moves to another name.
        save_account(
            &accounts,
            &keys,
            &jump.target(),
            r#"{"host":"bastion.local","user":"ada"}"#,
        )
        .unwrap();
        let saved = read_accounts(&accounts).unwrap();
        let moved = saved.iter().find(|account| account.host == "bastion.local").unwrap();
        let studio = saved.iter().find(|account| account.host == "mac.local").unwrap();
        assert_eq!(studio.via, moved.target());
        let _ = std::fs::remove_dir_all(accounts.parent().unwrap());
    }

    #[test]
    fn editing_an_account_onto_another_saved_target_is_refused() {
        let (accounts, keys) = files("duplicate-target");
        save_account(
            &accounts,
            &keys,
            "",
            r#"{"name":"one","host":"one.local","user":"ada","password":"x"}"#,
        )
        .unwrap();
        save_account(
            &accounts,
            &keys,
            "",
            r#"{"name":"two","host":"two.local","user":"ada","password":"y"}"#,
        )
        .unwrap();
        let saved = read_accounts(&accounts).unwrap();
        let one = saved.iter().find(|account| account.name == "one").unwrap().clone();
        let two = saved.iter().find(|account| account.name == "two").unwrap().clone();
        let refused = save_account(
            &accounts,
            &keys,
            &one.target(),
            &r#"{"name":"one","host":"two.local","user":"ada","password":"x"}"#.to_owned(),
        )
        .unwrap_err();
        assert!(refused.contains("already saved"), "{refused}");
        let after = read_accounts(&accounts).unwrap();
        assert_eq!(after.len(), 2, "both machines stay saved exactly once");
        assert!(after.iter().any(|account| account.target() == one.target()));
        assert!(after.iter().any(|account| account.target() == two.target()));
        // Deleting one removes only that one.
        remove_account(&accounts, &two.target()).unwrap();
        let after = read_accounts(&accounts).unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].target(), one.target());
        let _ = std::fs::remove_dir_all(accounts.parent().unwrap());
    }

    #[test]
    fn a_jump_host_loop_is_refused_when_it_is_saved() {
        let (accounts, keys) = files("loop");
        save_account(
            &accounts,
            &keys,
            "",
            r#"{"host":"a.local","user":"ada","password":"x"}"#,
        )
        .unwrap();
        let a = read_accounts(&accounts).unwrap()[0].clone();
        save_account(
            &accounts,
            &keys,
            "",
            &json!({ "host": "b.local", "user": "ada", "password": "y", "via": a.target() }).to_string(),
        )
        .unwrap();
        let b = read_accounts(&accounts).unwrap()[1].clone();
        let refused = save_account(
            &accounts,
            &keys,
            &a.target(),
            &json!({ "host": "a.local", "user": "ada", "via": b.target() }).to_string(),
        )
        .unwrap_err();
        assert!(refused.contains("JUMP_LOOP"), "{refused}");
        // The file still says what it said.
        assert_eq!(read_accounts(&accounts).unwrap().len(), 2);
        let _ = std::fs::remove_dir_all(accounts.parent().unwrap());
    }

    #[test]
    fn a_jump_host_that_is_not_saved_is_refused() {
        let (accounts, keys) = files("missing-hint");
        let nowhere = format!("{}@{}", "nobody", "nowhere.invalid");
        let refused = save_account(
            &accounts,
            &keys,
            "",
            &json!({ "host": "a.local", "user": "ada", "password": "x", "via": nowhere }).to_string(),
        )
        .unwrap_err();
        assert!(refused.contains("JUMP_MISSING"), "{refused}");
        let _ = std::fs::remove_dir_all(accounts.parent().unwrap());
    }

    #[test]
    fn removing_a_jump_host_in_use_is_refused() {
        let (accounts, keys) = files("jump-in-use");
        save_account(
            &accounts,
            &keys,
            "",
            r#"{"host":"jump.local","user":"ada","password":"y"}"#,
        )
        .unwrap();
        let jump = read_accounts(&accounts).unwrap()[0].clone();
        save_account(
            &accounts,
            &keys,
            "",
            &json!({ "host": "mac.local", "user": "ada", "password": "x", "via": jump.target() }).to_string(),
        )
        .unwrap();
        let refused = remove_account(&accounts, &jump.target()).unwrap_err();
        assert!(refused.contains("JUMP_IN_USE"), "{refused}");
        let studio = read_accounts(&accounts).unwrap()[1].clone();
        remove_account(&accounts, &studio.target()).unwrap();
        remove_account(&accounts, &jump.target()).unwrap();
        assert!(read_accounts(&accounts).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(accounts.parent().unwrap());
    }

    #[test]
    fn a_key_a_machine_signs_in_with_cannot_be_removed() {
        let (accounts, keys) = files("key-in-use");
        ssh_keys::write_keys(
            &keys,
            &[ssh_keys::SshKey {
                id: "abc".to_owned(),
                name: "studio".to_owned(),
                key_type: "ED25519".to_owned(),
                private_key: "PRIVATE KEY".to_owned(),
                ..ssh_keys::SshKey::default()
            }],
        )
        .unwrap();
        let mut account = account_for(2222);
        account.key_id = "abc".to_owned();
        account.password.clear();
        let target = account.target();
        add_account(&accounts, account).unwrap();

        let refused = remove_key_at(&accounts, &keys, "abc").unwrap_err();
        assert!(refused.contains("KEY_IN_USE"), "{refused}");
        remove_account(&accounts, &target).unwrap();
        remove_key_at(&accounts, &keys, "abc").unwrap();
        assert!(ssh_keys::read_keys(&keys).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(accounts.parent().unwrap());
    }

    #[test]
    fn forgetting_a_host_key_makes_the_next_contact_a_first_one() {
        let (accounts, _keys) = files("forget");
        let account = account_for(2222);
        add_account(&accounts, account.clone()).unwrap();
        let mut saved = read_accounts(&accounts).unwrap();
        saved[0].host_key = "SHA256:pinned".to_owned();
        write_accounts(&accounts, &saved).unwrap();

        forget_host_key(&accounts, &account.target()).unwrap();
        assert_eq!(read_accounts(&accounts).unwrap()[0].host_key, "");
        let _ = std::fs::remove_dir_all(accounts.parent().unwrap());
    }

    #[test]
    fn the_ensure_script_is_the_desktops() {
        // One script, so a phone and a desktop start the same remote daemon.
        let script = remote::remote_ensure_script("0.0.1").unwrap();
        assert!(script.contains("daemon.json"));
        assert!(script.contains("NO_HELPER"));
    }
}
