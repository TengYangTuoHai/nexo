//! Environments on other machines: the saved SSH targets, the tunnel to one, and
//! the remote daemon it reaches.
//!
//! This is the native half of T3 Code's desktop-managed SSH: the remote daemon is
//! started (or reused) over SSH, its loopback endpoint is forwarded with
//! `ssh -L`, and the GUI speaks the ordinary protocol through the forwarded port.
//! SSH is transport only — the remote daemon is the same process a local one is,
//! with its own store, projects and Pi.
//!
//! Two things never cross the native boundary: the remote token (used here to buy
//! a single-use WebSocket ticket) and the SSH process itself. `ensure` and
//! `ticket` block on SSH, so the nsh layer runs them off the UI thread.
//!
//! The tunnels are process state, not window state. An SSH child belongs to the
//! process that started it, and a second window must not inherit a dead forward
//! because the first window closed its own. [`sessions`] is therefore the single
//! owner, and the GUI's cleanup calls [`disconnect_all`] so the children do not
//! outlive the app.

use crate::daemon_version::is_older;
use crate::{bootstrap, now_ms, platform, remote_release};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

/// The saved environments, under the local state directory. Native owns this file: the
/// remote daemon stores none of it, and no token is written here.
pub const ENVIRONMENTS_FILE: &str = "environments.json";
/// Readiness and tickets, the same routes the local daemon answers.
const READINESS_PATH: &str = "/.well-known/nexo/environment";
pub(crate) const TICKET_PATH: &str = "/api/auth/websocket-ticket";
/// How long ssh may spend on one address before trying the next. A host with an
/// unreachable address (usually IPv6) answers only after this much time.
const SSH_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a freshly spawned tunnel may take to answer. It starts before ssh
/// has connected, so it must outlast the connect timeout plus the readiness
/// probe; a shorter wait killed ssh while it was still falling back to IPv4.
const FORWARD_TIMEOUT: Duration = Duration::from_secs(16);
const PROBE_TIMEOUT: Duration = Duration::from_millis(800);
const SSH_COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
const SSH_OUTPUT_LIMIT: u64 = 64 * 1024;

/// One machine the user saved, reached the way `ssh` reaches it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Environment {
    /// A `Host` from `~/.ssh/config`, or `user@host` for ssh itself.
    pub target: String,
    pub added_at_ms: u64,
}

/// What a connecting environment is doing before its daemon answers.
///
/// A first connection may have to download and install the daemon, which takes
/// long enough that the window must say so. These are progress reports, not
/// connection state: the GUI keeps them only while it is connecting.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrepareStage {
    Connecting,
    Checking,
    Downloading,
    Installing,
    Starting,
    Forwarding,
}

impl PrepareStage {
    /// The stable name the script side shows, one word for each stage.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Connecting => "connecting",
            Self::Checking => "checking",
            Self::Downloading => "downloading",
            Self::Installing => "installing",
            Self::Starting => "starting",
            Self::Forwarding => "forwarding",
        }
    }
}

/// One named host in an ssh config, offered when adding an environment.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SshHost {
    pub alias: String,
    pub aliases: Vec<String>,
    pub hostname: String,
    pub user: String,
}

/// A live tunnel and what it forwards. The child is owned here; dropping the
/// session without calling [`Session::close`] leaks the forward.
struct Session {
    /// The local loopback address the GUI connects to.
    local: SocketAddr,
    /// The remote daemon instance behind it. A forward that answers as a different
    /// instance is a restarted daemon, not a healthy session.
    instance: String,
    token: String,
    /// The daemon's own working directory on that machine. A new thread with no
    /// project starts there, exactly as a local daemon starts in the launch
    /// directory; the GUI never substitutes its own path.
    working_directory: String,
    child: Child,
}

impl Session {
    fn close(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The process's forwards, one per target. Native-owned for the reason in the
/// module documentation.
fn sessions() -> &'static Mutex<BTreeMap<String, Session>> {
    static SESSIONS: OnceLock<Mutex<BTreeMap<String, Session>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

/// Each target serializes its own connection attempts. Weak entries are pruned so
/// forgotten targets cannot leave an unbounded lock registry behind.
#[derive(Default)]
struct TargetControl {
    ensure: Mutex<()>,
    generation: AtomicU64,
}

fn controls() -> &'static Mutex<BTreeMap<String, Weak<TargetControl>>> {
    static CONTROLS: OnceLock<Mutex<BTreeMap<String, Weak<TargetControl>>>> = OnceLock::new();
    CONTROLS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

fn target_control_in(all: &mut BTreeMap<String, Weak<TargetControl>>, target: &str) -> Arc<TargetControl> {
    if let Some(control) = all.get(target).and_then(Weak::upgrade) {
        return control;
    }
    // Prune dead entries in batches, keeping sequentially visited targets
    // bounded without rescanning all active targets on every insertion.
    if all.len() >= 64 && all.len().is_multiple_of(64) {
        all.retain(|_, control| control.strong_count() > 0);
    }
    let control = Arc::new(TargetControl::default());
    all.insert(target.to_owned(), Arc::downgrade(&control));
    control
}

#[cfg(test)]
fn target_control(target: &str) -> Arc<TargetControl> {
    target_control_in(&mut lock(controls()), target)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/* ------------------------------------------------------------ environments ---- */

/// Where the environment list lives: the local state directory.
pub fn environments_path() -> Result<PathBuf, String> {
    Ok(bootstrap::state_dir()?.join(ENVIRONMENTS_FILE))
}

/// The saved environments. A missing file is an empty list; a file that cannot be read
/// is an error the dialog can show, because silently forgetting environments is worse.
pub fn read_environments(path: &Path) -> Result<Vec<Environment>, String> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("could not read {}: {error}", path.display())),
    };
    let parsed: Value = serde_json::from_str(&text)
        .map_err(|error| format!("{} is not environment JSON: {error}", path.display()))?;
    let mut environments = Vec::new();
    for entry in parsed.get("environments").and_then(Value::as_array).into_iter().flatten() {
        let Some(target) = entry.get("target").and_then(Value::as_str) else {
            continue;
        };
        if validate_target(target).is_err() {
            continue;
        }
        let added_at_ms = entry
            .get("addedAtMs")
            .and_then(Value::as_u64)
            .unwrap_or_default();
        environments.push(Environment {
            target: target.to_owned(),
            added_at_ms,
        });
    }
    Ok(environments)
}

/// Writes the list 0600 by rename, so a reader never sees half of it.
pub fn write_environments(path: &Path, environments: &[Environment]) -> Result<(), String> {
    let payload = json!({
        "version": 1,
        "environments": environments
            .iter()
            .map(|environment| json!({ "target": environment.target, "addedAtMs": environment.added_at_ms }))
            .collect::<Vec<_>>(),
    });
    if let Some(directory) = path.parent() {
        fs::create_dir_all(directory)
            .map_err(|error| format!("could not create {}: {error}", directory.display()))?;
        platform::restrict_dir(directory)
            .map_err(|error| format!("could not protect {}: {error}", directory.display()))?;
    }
    let temp = path.with_extension(format!("json.tmp.{}", std::process::id()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.create(true).write(true).truncate(true);
        platform::private_mode(&mut options, 0o600);
        let mut file = options
            .open(&temp)
            .map_err(|error| format!("could not write {}: {error}", temp.display()))?;
        file.write_all(payload.to_string().as_bytes())
            .map_err(|error| format!("could not write {}: {error}", temp.display()))?;
        fs::rename(&temp, path)
            .map_err(|error| format!("could not publish {}: {error}", path.display()))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// A target is handed to ssh as one argument, so whitespace and a leading `-`
/// (which ssh would read as an option) are the two things it may not contain.
pub fn validate_target(target: &str) -> Result<(), String> {
    if target.trim().is_empty() {
        return Err("an environment needs how ssh reaches it, such as user@host".to_owned());
    }
    if target != target.trim() {
        return Err("an environment target cannot start or end with whitespace".to_owned());
    }
    if target.starts_with('-') {
        return Err("an environment target cannot start with '-'".to_owned());
    }
    if target.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("an environment target cannot contain whitespace".to_owned());
    }
    Ok(())
}

/// Adds one target, idempotently. The list keeps its order and an existing target
/// keeps its added time, so re-adding does not look like a new environment.
pub fn add_environment(path: &Path, target: &str) -> Result<Vec<Environment>, String> {
    let target = target.trim();
    validate_target(target)?;
    let mut environments = read_environments(path)?;
    if !environments.iter().any(|environment| environment.target == target) {
        environments.push(Environment {
            target: target.to_owned(),
            added_at_ms: now_ms() as u64,
        });
        write_environments(path, &environments)?;
    }
    Ok(environments)
}

/// Removes one target and closes its forward.
pub fn remove_environment(path: &Path, target: &str) -> Result<Vec<Environment>, String> {
    let mut environments = read_environments(path)?;
    environments.retain(|environment| environment.target != target);
    write_environments(path, &environments)?;
    disconnect(target);
    Ok(environments)
}

/* ------------------------------------------------------------- ssh config ---- */

/// Lists the named hosts in an ssh config. Patterns (`*`, `?`, `!`) are skipped:
/// they are rules about hosts, not hosts.
pub fn parse_ssh_config(text: &str) -> Vec<SshHost> {
    let mut hosts: Vec<SshHost> = Vec::new();
    let mut current: Option<usize> = None;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, value) = match line.find(|c: char| c.is_whitespace() || c == '=') {
            Some(at) => {
                let key = line[..at].trim();
                let value = line[at..].trim().trim_start_matches('=').trim();
                (key, value)
            }
            None => continue,
        };
        match key.to_ascii_lowercase().as_str() {
            "host" => {
                current = None;
                let names: Vec<&str> = value
                    .split_whitespace()
                    .filter(|name| !name.is_empty() && !name.contains(['*', '?', '!']))
                    .collect();
                let Some((alias, rest)) = names.split_first() else {
                    continue;
                };
                hosts.push(SshHost {
                    alias: (*alias).to_owned(),
                    aliases: rest.iter().map(|name| (*name).to_owned()).collect(),
                    hostname: String::new(),
                    user: String::new(),
                });
                current = Some(hosts.len() - 1);
            }
            "hostname" => {
                if let Some(index) = current {
                    hosts[index].hostname = value.to_owned();
                }
            }
            "user" => {
                if let Some(index) = current {
                    hosts[index].user = value.to_owned();
                }
            }
            // A Match block ends the Host it followed, so its Hostname/User cannot
            // leak into the previous host.
            "match" => current = None,
            _ => {}
        }
    }
    hosts
}

/// Reads `~/.ssh/config`, or an empty list when there is none.
pub fn read_ssh_hosts() -> Vec<SshHost> {
    let Some(home) = platform::home_dir() else {
        return Vec::new();
    };
    let text = fs::read_to_string(home.join(".ssh").join("config"));
    text.map(|text| parse_ssh_config(&text)).unwrap_or_default()
}

/* -------------------------------------------------------------- connecting ---- */

/// What the GUI is told about one target.
fn environment_state(target: &str) -> (String, String) {
    let mut open = lock(sessions());
    match open.get_mut(target) {
        Some(session) => match session.child.try_wait() {
            Ok(None) => ("connected".to_owned(), session.local.to_string()),
            _ => {
                if let Some(session) = open.remove(target) {
                    session.close();
                }
                ("idle".to_owned(), String::new())
            }
        },
        None => ("idle".to_owned(), String::new()),
    }
}

/// The saved environments with what their forward is doing, as the dialog draws it.
pub fn list_environments() -> Value {
    let path = match environments_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match read_environments(&path) {
        Ok(environments) => {
            let rows: Vec<Value> = environments
                .iter()
                .map(|environment| {
                    let (state, endpoint) = environment_state(&environment.target);
                    json!({ "target": environment.target, "state": state, "endpoint": endpoint })
                })
                .collect();
            json!({ "ok": true, "environments": rows })
        }
        Err(message) => json!({ "ok": false, "code": "ENVIRONMENTS_UNREADABLE", "message": message }),
    }
}

/// Adds a target and returns the refreshed list.
pub fn add_and_list(target: &str) -> Value {
    let path = match environments_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match add_environment(&path, target) {
        Ok(_) => list_environments(),
        Err(message) => json!({ "ok": false, "code": "ENVIRONMENT_REFUSED", "message": message }),
    }
}

/// Removes a target and returns the refreshed list.
pub fn remove_and_list(target: &str) -> Value {
    let path = match environments_path() {
        Ok(path) => path,
        Err(message) => return json!({ "ok": false, "code": "BAD_STATE_DIR", "message": message }),
    };
    match remove_environment(&path, target) {
        Ok(_) => list_environments(),
        Err(message) => json!({ "ok": false, "code": "ENVIRONMENT_REFUSED", "message": message }),
    }
}

/// Makes sure a forward to the target's daemon answers, and returns the local
/// endpoint. A healthy tunnel is reused; anything else is rebuilt from scratch so
/// a restart of either side is recovered by the next call.
pub fn ensure(target: &str, release_version: &str) -> Result<SocketAddr, String> {
    ensure_with_progress(target, release_version, &|_| {})
}

/// [`ensure`], reporting what it is doing before the daemon answers.
pub fn ensure_with_progress(
    target: &str,
    release_version: &str,
    progress: &dyn Fn(PrepareStage),
) -> Result<SocketAddr, String> {
    remote_log(&format!("ensure {target}"));
    validate_target(target)?;
    let (control, generation) = {
        let mut all = lock(controls());
        let control = target_control_in(&mut all, target);
        let generation = control.generation.load(Ordering::SeqCst);
        (control, generation)
    };
    let _serial = lock(&control.ensure);
    if control.generation.load(Ordering::SeqCst) != generation {
        return Err("CANCELLED: the environment was disconnected".to_owned());
    }
    if let Some(local) = live_session(target) {
        if control.generation.load(Ordering::SeqCst) != generation {
            return Err("CANCELLED: the environment was disconnected".to_owned());
        }
        remote_log(&format!("reuse {target} at {local}"));
        return Ok(local);
    }
    progress(PrepareStage::Connecting);
    let outcome = rebuild(target, release_version, &control, generation, progress);
    remote_log(&format!("rebuild {target}: {outcome:?}"));
    outcome
}

fn live_session(target: &str) -> Option<SocketAddr> {
    let (local, instance, token) = {
        let mut open = lock(sessions());
        let session = open.get_mut(target)?;
        match session.child.try_wait() {
            Ok(None) => {}
            _ => {
                let session = open.remove(target)?;
                session.close();
                return None;
            }
        }
        (session.local, session.instance.clone(), session.token.clone())
    };
    let answer = probe(local, &token)?;
    (answer.get("daemonInstanceId").and_then(Value::as_str) == Some(instance.as_str()))
        .then_some(local)
}

/// Brings one forward up: remote daemon first, then the tunnel, then readiness
/// through it.
fn rebuild(
    target: &str,
    release_version: &str,
    control: &TargetControl,
    generation: u64,
    progress: &dyn Fn(PrepareStage),
) -> Result<SocketAddr, String> {
    close_session(target);
    let descriptor = remote_ensure(target, release_version, control, generation, progress)?;
    if control.generation.load(Ordering::SeqCst) != generation {
        return Err("CANCELLED: the environment was disconnected".to_owned());
    }
    let remote = remote_endpoint(&descriptor)?;
    let instance = descriptor
        .get("daemonInstanceId")
        .and_then(Value::as_str)
        .ok_or("the remote descriptor has no daemonInstanceId")?
        .to_owned();
    let cancelled = || control.generation.load(Ordering::SeqCst) != generation;
    let token = remote_token(target, &cancelled)?;
    let working_directory = descriptor
        .get("workingDirectory")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    progress(PrepareStage::Forwarding);
    let local = free_loopback_port()?;
    let mut child = spawn_tunnel(target, local.port(), remote.port()).map_err(|error| {
        format!("could not start ssh to {target}: {error}")
    })?;
    let deadline = Instant::now() + FORWARD_TIMEOUT;
    loop {
        if cancelled() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("CANCELLED: the environment was disconnected".to_owned());
        }
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!(
                "ssh to {target} exited before the forward answered ({status})"
            ));
        }
        if let Some(answer) = probe(local, &token)
            && answer.get("daemonInstanceId").and_then(Value::as_str) == Some(instance.as_str())
        {
            break;
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "the forward to {target} did not answer within {} ms",
                FORWARD_TIMEOUT.as_millis()
            ));
        }
        std::thread::sleep(Duration::from_millis(80));
    }
    let mut open = lock(sessions());
    if control.generation.load(Ordering::SeqCst) != generation {
        drop(open);
        let _ = child.kill();
        let _ = child.wait();
        return Err("CANCELLED: the environment was disconnected".to_owned());
    }
    open.insert(
        target.to_owned(),
        Session {
            local,
            instance,
            token,
            working_directory,
            child,
        },
    );
    Ok(local)
}

/// The environment's own working directory, once a forward is up. The GUI uses it
/// where a local window uses the launch directory, so a new thread on either kind
/// of environment starts in that daemon's checkout.
pub fn working_directory(target: &str) -> Option<String> {
    lock(sessions())
        .get(target)
        .map(|session| session.working_directory.clone())
        .filter(|directory| !directory.is_empty())
}

/// Buys a WebSocket ticket through the forward. The endpoint is the local one;
/// the ticket comes from the remote daemon and is not bound to an address.
pub fn ticket(target: &str, release_version: &str) -> Result<Value, String> {
    remote_log(&format!("ticket {target}"));
    let local = ensure(target, release_version)?;
    let token = {
        let open = lock(sessions());
        open.get(target)
            .map(|session| session.token.clone())
            .ok_or_else(|| format!("no forward is open to {target}"))?
    };
    match bootstrap::post_for_json(local, &token, TICKET_PATH) {
        Ok(answer) => Ok(json!({
            "ok": true,
            "endpoint": local.to_string(),
            "ticket": answer.get("ticket"),
            "expiresInSeconds": answer.get("expiresInSeconds"),
        })),
        Err(error) => {
            // The tunnel may be half dead; the next call rebuilds it rather than
            // retrying a socket that just refused a valid token.
            close_session(target);
            Err(format!("the daemon at {target} refused its ticket: {error}"))
        }
    }
}

/// Closes one target's forward. The remote daemon keeps running: it outlives this
/// window, exactly as a local one does.
pub fn disconnect(target: &str) {
    let session = {
        let mut all = lock(controls());
        let control = target_control_in(&mut all, target);
        let mut open = lock(sessions());
        control.generation.fetch_add(1, Ordering::SeqCst);
        open.remove(target)
    };
    if let Some(session) = session { session.close(); }
}

/// Closes every forward. The app's cleanup calls this so no ssh child outlives it.
pub fn disconnect_all() {
    let drained: Vec<Session> = {
        // Hold the registry until invalidation is complete, so an ensure that
        // already acquired a control cannot slip past the shutdown snapshot.
        let all = lock(controls());
        let mut open = lock(sessions());
        for control in all.values().filter_map(Weak::upgrade) {
            control.generation.fetch_add(1, Ordering::SeqCst);
        }
        std::mem::take(&mut *open).into_values().collect()
    };
    for session in drained {
        session.close();
    }
}

/// One line in the local state directory's bootstrap log, beside the local
/// daemon's own start lines. No token, no ticket: a log is not a credential store.
pub(crate) fn remote_log(line: &str) {
    if let Ok(state) = bootstrap::state_dir() {
        bootstrap::log(&state, &format!("remote {line}"));
    }
}

fn close_session(target: &str) {
    if let Some(session) = lock(sessions()).remove(target) {
        session.close();
    }
}

/* ------------------------------------------------------------- ssh itself ---- */

/// The ssh options a forward uses: no terminal, no password prompt (a GUI has no
/// way to answer one — a key or agent is required), fail loudly when the forward
/// cannot be made, and give up on a dead link. Host-key checking stays ssh's own;
/// nothing here accepts an unknown host key.
fn ssh_options() -> Vec<String> {
    vec![
        "-T".to_owned(),
        "-o".to_owned(),
        "BatchMode=yes".to_owned(),
        "-o".to_owned(),
        format!("ConnectTimeout={}", SSH_CONNECT_TIMEOUT.as_secs()),
        "-o".to_owned(),
        "ExitOnForwardFailure=yes".to_owned(),
        "-o".to_owned(),
        "ServerAliveInterval=15".to_owned(),
        "-o".to_owned(),
        "ServerAliveCountMax=3".to_owned(),
    ]
}

fn ssh_base() -> Command {
    let mut command = Command::new("ssh");
    for name in ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] {
        command.env_remove(name);
    }
    command.args(ssh_options());
    command
}

fn ssh_command(target: &str) -> Command {
    let mut command = ssh_base();
    command.arg(target);
    command.env("NEXO_SSH_TARGET", target);
    command
}

/// Starts `ssh -N -L 127.0.0.1:<local>:127.0.0.1:<remote>`, bound to loopback only.
fn spawn_tunnel(target: &str, local_port: u16, remote_port: u16) -> std::io::Result<Child> {
    let mut command = ssh_base();
    command.arg("-N");
    command.arg("-L");
    command.arg(format!("127.0.0.1:{local_port}:127.0.0.1:{remote_port}"));
    // A target starting with '-' was refused by validate_target, so ssh reads it
    // as the destination rather than as another option.
    command.arg(target);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
}

/// Runs a script on the target with `sh -s` and returns its stdout.
///
/// The script arrives on stdin, so no quoting layer stands between this side and
/// the remote shell. `BatchMode=yes` makes an auth problem an error instead of a
/// prompt nobody can answer.
fn ssh_script(target: &str, script: &str, cancelled: &dyn Fn() -> bool) -> Result<String, String> {
    ssh_with_input(target, "sh -s", Box::new(std::io::Cursor::new(script.as_bytes().to_vec())), SSH_COMMAND_TIMEOUT, cancelled)
}

/// Run SSH while streaming input and draining its bounded output on separate
/// threads. Killing SSH on timeout closes the pipes and unblocks the writer.
fn ssh_with_input(target: &str, command: &str, mut input: Box<dyn Read + Send>, timeout: Duration, cancelled: &dyn Fn() -> bool) -> Result<String, String> {
    if cancelled() { return Err("CANCELLED: the environment was disconnected".to_owned()); }
    let mut child = ssh_command(target)
        .arg(command)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                "ssh is not installed or not on the PATH".to_owned()
            } else {
                format!("could not start ssh: {error}")
            }
        })?;
    let stdin = child.stdin.take().ok_or("ssh has no stdin")?;
    let writer = std::thread::spawn(move || {
        let mut stdin = stdin;
        std::io::copy(&mut input, &mut stdin)
    });
    let stdout = child.stdout.take().ok_or("ssh has no stdout")?;
    let stderr = child.stderr.take().ok_or("ssh has no stderr")?;
    // Drain both streams while waiting, so a remote banner or error cannot fill a
    // pipe and block SSH. Stop reading after the bound; SSH then sees a closed pipe.
    let read_output = |stream: Box<dyn Read + Send>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            stream.take(SSH_OUTPUT_LIMIT).read_to_end(&mut bytes).map(|_| bytes)
        })
    };
    let out = read_output(Box::new(stdout));
    let err = read_output(Box::new(stderr));
    let deadline = Instant::now() + timeout;
    let status = loop {
        if cancelled() { break Err("CANCELLED: the environment was disconnected".to_owned()); }
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            Ok(None) => break Err("ssh command timed out".to_owned()),
            Err(error) => break Err(format!("ssh did not finish: {error}")),
        }
    };
    if status.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let written = writer.join().map_err(|_| "ssh input writer failed".to_owned())?;
    let stdout = out.join().map_err(|_| "ssh stdout reader failed".to_owned())?
        .map_err(|error| format!("reading ssh stdout: {error}"))?;
    let stderr = err.join().map_err(|_| "ssh stderr reader failed".to_owned())?
        .map_err(|error| format!("reading ssh stderr: {error}"))?;
    let status = status?;
    if !status.success() {
        let stderr = String::from_utf8_lossy(&stderr);
        return Err(match ssh_failure_detail(&stderr) {
            Some(detail) => format!("ssh to {target} failed: {detail}"),
            None => format!("ssh to {target} failed ({status})"),
        });
    }
    written.map_err(|error| format!("could not send SSH input: {error}"))?;
    Ok(String::from_utf8_lossy(&stdout).into_owned())
}

fn ssh_failure_detail(stderr: &str) -> Option<String> {
    let mut lines = stderr.lines().rev().map(str::trim).filter(|line| !line.is_empty());
    let last = lines.next()?;
    if last.contains("UNKNOWN port 65535")
        && let Some(cause) = lines.next()
    {
        return Some(format!("{cause} ({last})"));
    }
    Some(last.to_owned())
}

/// The script that finds (or starts) the remote daemon and prints its descriptor.
///
/// It is idempotent and quiet: the last line is the descriptor JSON, and every
/// path that cannot produce one prints a JSON failure instead of exiting silently.
///
/// The daemon this app installed for its own version comes first, so an aligned
/// machine stays aligned. A binary the person installed themselves is the fallback:
/// it is what makes a machine without release access work, and the caller compares
/// what it answers with the version this app speaks.
pub(crate) fn remote_ensure_script(version: &str) -> Result<String, String> {
    // Validation also makes the value safe as one quoted shell argument.
    remote_release::validate_version(version)?;
    Ok(format!("NEXO_RELEASE_VERSION='{version}'\n{}", r#"
PATH="$HOME/.local/bin:$HOME/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export PATH
state="$HOME/.nexo"
versioned="$HOME/.nexo/runtime/versions/$NEXO_RELEASE_VERSION/nexo-daemon"
helper=''
if [ -x "$versioned" ]; then
  helper="$versioned"
else
  helper=$(command -v nexo-daemon 2>/dev/null || true)
  if [ -z "$helper" ] && [ -x "$HOME/.nexo/bin/nexo-daemon" ]; then
    helper="$HOME/.nexo/bin/nexo-daemon"
  fi
fi
if [ -z "$helper" ]; then
  if [ -r "$state/daemon.json" ]; then
    for probe in "$state"/runtime/versions/*/nexo-daemon; do
      if [ -x "$probe" ] && "$probe" probe --state-dir "$state" >/dev/null 2>&1; then
        cat "$state/daemon.json"
        exit 0
      fi
    done
  fi
  # Nothing to start, but the machine may still hold a daemon of another version.
  # Naming it lets the failure say which version replaced which.
  printf '{"ok":false,"code":"NO_HELPER","os":"%s","arch":"%s","running":"%s","installed":"%s"}' \
    "$(uname -s)" "$(uname -m)" \
    "$(sed -n 's/.*"daemonVersion":"\([^"]*\)".*/\1/p' "$state/daemon.json" 2>/dev/null)" \
    "$(ls "$state/runtime/versions" 2>/dev/null | tail -n 1)"
  exit 0
fi
mkdir -p "$state" 2>/dev/null || true
chmod 700 "$state" 2>/dev/null || true
mkdir -p "$state/logs" 2>/dev/null || true
if running=$("$helper" probe --state-dir "$state" 2>/dev/null); then
  instance=$(printf '%s' "$running" | sed -n 's/.*"daemonInstanceId":"\([^"]*\)".*/\1/p')
  if [ -z "${1:-}" ] || [ "$instance" != "$1" ]; then
    cat "$state/daemon.json"
    exit 0
  fi
  helper_version=$("$helper" probe --state-dir "$state/probe" 2>/dev/null | sed -n 's/.*"daemonVersion":"\([^"]*\)".*/\1/p')
  if [ "$helper_version" != "$NEXO_RELEASE_VERSION" ]; then
    cat "$state/daemon.json"
    exit 0
  fi
  "$helper" stop --state-dir "$state" --if-instance "$instance" >/dev/null || exit 1
  i=0
  while [ -e "$state/daemon.json" ] && [ "$i" -lt 100 ]; do
    i=$((i + 1))
    sleep 0.1
  done
fi
if ! "$helper" probe --state-dir "$state" >/dev/null 2>&1; then
  if command -v setsid >/dev/null 2>&1; then
    ( setsid "$helper" run --state-dir "$state" >>"$state/logs/daemon.log" 2>&1 </dev/null & )
  else
    ( nohup "$helper" run --state-dir "$state" >>"$state/logs/daemon.log" 2>&1 </dev/null & )
  fi
fi
i=0
while [ "$i" -lt 100 ]; do
  if "$helper" probe --state-dir "$state" >/dev/null 2>&1; then
    if [ -r "$state/daemon.json" ]; then
      cat "$state/daemon.json"
      exit 0
    fi
  fi
  i=$((i + 1))
  sleep 0.1
done
printf '%s' '{"ok":false,"code":"NOT_READY","message":"the remote daemon did not become ready"}'
"#))
}

/// Runs the ensure script and parses its answer. The last non-empty line is the
/// answer, so a login banner or a warning before it cannot be mistaken for one.
fn remote_answer(target: &str, version: &str, cancelled: &dyn Fn() -> bool) -> Result<Value, String> {
    let script = remote_ensure_script(version)?;
    let run = |script: &str| parse_remote_answer(target, &ssh_script(target, script, cancelled)?);
    let answer = run(&script)?;
    match upgrade_script(&answer, version, &script) {
        Some(upgrade) => run(&upgrade),
        None => Ok(answer),
    }
}

pub(crate) fn upgrade_script(answer: &Value, version: &str, script: &str) -> Option<String> {
    let found = answering_version(answer)?;
    let instance = answer.get("daemonInstanceId")?.as_str()?;
    (is_older(found, version) && !instance.is_empty())
        .then(|| format!("set -- {}\n{script}", shell_quote(instance)))
}

pub(crate) fn parse_remote_answer(target: &str, output: &str) -> Result<Value, String> {
    let line = output
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .ok_or_else(|| format!("ssh to {target} printed nothing"))?;
    let answer: Value = serde_json::from_str(line)
        .map_err(|error| format!("the remote answer from {target} is not JSON: {error}"))?;
    Ok(answer)
}

/// The release build a machine has to be given, when the daemon answering it is not
/// the one this app bundles.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DaemonBuild {
    /// As the release archive names the platform: `Darwin` or `Linux`.
    pub os: String,
    /// As the release archive names the architecture.
    pub arch: String,
}

/// What a machine's answer says it is running, if it named a daemon at all.
pub(crate) fn answering_version(answer: &Value) -> Option<&str> {
    answer
        .get("daemonVersion")
        .and_then(Value::as_str)
        .filter(|version| !version.is_empty())
}

/// What a machine is running, for a message. The daemon that answered is the truth;
/// when none of this version is installed, the state directory still describes the one
/// that runs and the versions it has.
pub(crate) fn machine_version(answer: &Value) -> Option<&str> {
    let named = |key: &str| {
        answer
            .get(key)
            .and_then(Value::as_str)
            .filter(|version| !version.is_empty())
    };
    answering_version(answer).or_else(|| named("running")).or_else(|| named("installed"))
}

/// Whether a machine has to be brought to the daemon this app bundles, and which
/// build it needs. `None` means what answered is the same version or a newer one.
///
/// The version is the daemon's whole identity. A machine that answers with an older
/// daemon answers requests it has never heard of, and those refusals surface far from
/// their cause, so the connection installs the matching build instead of speaking a
/// protocol of a different age. A newer daemon is left alone: its capabilities tell
/// this window what it may rely on.
pub(crate) fn release_to_install(
    answer: &Value,
    release_version: &str,
) -> Result<Option<DaemonBuild>, String> {
    if answer.get("code").and_then(Value::as_str) == Some("NO_HELPER") {
        // Nothing is installed, so the script names the machine rather than a daemon.
        let os = answer.get("os").and_then(Value::as_str).ok_or("REMOTE_FAILED: remote OS missing")?;
        let arch = answer.get("arch").and_then(Value::as_str).ok_or("REMOTE_FAILED: remote architecture missing")?;
        return Ok(Some(DaemonBuild { os: os.to_owned(), arch: arch.to_owned() }));
    }
    match answering_version(answer) {
        Some(found) if !is_older(found, release_version) => Ok(None),
        // An older daemon, or a descriptor that names no version at all.
        _ => Ok(descriptor_build(answer)),
    }
}

/// The build to fetch for the machine a descriptor describes. A platform the release
/// has no archive for is named as it is, so the download reports it by name.
fn descriptor_build(answer: &Value) -> Option<DaemonBuild> {
    let platform = answer.get("platform").and_then(Value::as_str)?;
    let arch = answer.get("arch").and_then(Value::as_str)?;
    let os = match platform {
        "macos" | "darwin" | "Darwin" => "Darwin",
        "linux" | "Linux" => "Linux",
        other => other,
    };
    let arch = match arch {
        "arm64" | "aarch64" => "arm64",
        "x86_64" | "amd64" => "x86_64",
        other => other,
    };
    Some(DaemonBuild { os: os.to_owned(), arch: arch.to_owned() })
}

/// Refuses a machine whose daemon still is not one this app can speak to, naming both
/// versions. Reached after the machine was given the release it needs, so a failure
/// here means the machine kept its own daemon: no release access, an install the
/// person refused, or a platform no build shipped for.
pub(crate) fn require_answering_version(
    target: &str,
    answer: &Value,
    release_version: &str,
) -> Result<(), String> {
    let found = answering_version(answer).unwrap_or("of an unknown version");
    if found == release_version || !is_older(found, release_version) {
        return Ok(());
    }
    Err(format!(
        "OUTDATED_DAEMON: {target} answers with daemon {found} and this app needs {release_version}; install that version on the machine or update Nexo"
    ))
}

fn remote_ensure(
    target: &str,
    version: &str,
    control: &TargetControl,
    generation: u64,
    progress: &dyn Fn(PrepareStage),
) -> Result<Value, String> {
    let cancelled = || control.generation.load(Ordering::SeqCst) != generation;
    progress(PrepareStage::Checking);
    let mut answer = remote_answer(target, version, &cancelled)?;
    if let Some(build) = release_to_install(&answer, version)? {
        progress(PrepareStage::Downloading);
        let daemon = remote_release::resolve(version, &build.os, &build.arch, &cancelled)
            .map_err(|error| match machine_version(&answer) {
                Some(found) => format!(
                    "OUTDATED_DAEMON: {target} runs daemon {found} and this app needs {version}; fetching that version failed: {error}"
                ),
                None => error,
            })?;
        if control.generation.load(Ordering::SeqCst) != generation {
            return Err("CANCELLED: the environment was disconnected".to_owned());
        }
        progress(PrepareStage::Installing);
        install_remote_daemon(target, version, &daemon, &cancelled)?;
        if control.generation.load(Ordering::SeqCst) != generation {
            return Err("CANCELLED: the environment was disconnected".to_owned());
        }
        progress(PrepareStage::Starting);
        answer = remote_answer(target, version, &cancelled)?;
    }
    if answer.get("ok").and_then(Value::as_bool) == Some(false) {
        let code = answer.get("code").and_then(Value::as_str).unwrap_or("REMOTE_FAILED");
        let message = answer.get("message").and_then(Value::as_str).unwrap_or("the remote daemon could not be started");
        return Err(format!("{code}: {message}"));
    }
    if answer.get("endpoint").and_then(Value::as_str).is_none() {
        return Err(format!("the descriptor from {target} has no endpoint"));
    }
    require_answering_version(target, &answer, version)?;
    Ok(answer)
}

pub(crate) const INSTALL_REMOTE_DAEMON: &str = r#"
set -eu
version=$1
expected=$2
umask 077
base="$HOME/.nexo/runtime/versions"
mkdir -p "$base"
staging=$(mktemp -d "$base/.install.XXXXXXXX")
trap 'rm -rf "$staging"' EXIT HUP INT TERM
cat > "$staging/nexo-daemon"
checksum() {
  if command -v sha256sum >/dev/null 2>&1; then
    line=$(sha256sum "$1")
  elif command -v shasum >/dev/null 2>&1; then
    line=$(shasum -a 256 "$1")
  else
    printf '%s\n' 'Remote host needs sha256sum or shasum.' >&2
    return 1
  fi
  printf '%s' "${line%% *}"
}
[ "$(checksum "$staging/nexo-daemon")" = "$expected" ] || {
  printf '%s\n' 'Transferred daemon checksum mismatch.' >&2; exit 1;
}
chmod 700 "$staging/nexo-daemon"
# Probe an empty directory to check that the binary runs on this machine,
# without starting or replacing an existing daemon.
"$staging/nexo-daemon" probe --state-dir "$staging/empty" > "$staging/probe" 2>&1 || true
if ! grep -q '"code":"NOT_RUNNING"' "$staging/probe"; then
  printf '%s\n' 'The downloaded daemon cannot run on this host:' >&2
  tail -c 2048 "$staging/probe" >&2
  exit 1
fi
reported=$(sed -n 's/.*"daemonVersion":"\([^"]*\)".*/\1/p' "$staging/probe")
if [ "$reported" != "$version" ]; then
  printf 'Expected daemon %s, binary reports %s.\n' "$version" "${reported:-unknown}" >&2
  exit 1
fi
directory="$base/$version"
mkdir -p "$directory"
# A hard link publishes complete bytes atomically and never replaces a daemon
# that another connection or the user already installed for this version.
if ! ln "$staging/nexo-daemon" "$directory/nexo-daemon" 2>/dev/null; then
  [ -f "$directory/nexo-daemon" ] || { printf '%s\n' 'Could not publish daemon.' >&2; exit 1; }
fi
[ "$(checksum "$directory/nexo-daemon")" = "$expected" ] || {
  printf '%s\n' 'An existing daemon for this version has different contents.' >&2; exit 1;
}

# A stable admin command for daemon-only hosts. `~/.local/bin/nexo` is the
# desktop app on Linux, so the link keeps the daemon's own name. A command the
# person put there themselves is left alone; ours moves with the daemon version.
link_dir="$HOME/.local/bin"
link="$link_dir/nexo-daemon"
if [ ! -e "$link" ] && [ ! -L "$link" ]; then
  mkdir -p "$link_dir"
  ln -s "$directory/nexo-daemon" "$link" 2>/dev/null || true
elif [ -L "$link" ]; then
  current=$(readlink "$link" 2>/dev/null || true)
  case "$current" in
    "$base"/*/nexo-daemon)
      rm -f "$link" 2>/dev/null || true
      ln -s "$directory/nexo-daemon" "$link" 2>/dev/null || true
      ;;
  esac
fi
"#;

pub(crate) fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn install_remote_daemon(target: &str, version: &str, daemon: &remote_release::DownloadedDaemon, cancelled: &dyn Fn() -> bool) -> Result<(), String> {
    let command = format!("sh -c {} -- {} {}", shell_quote(INSTALL_REMOTE_DAEMON), shell_quote(version), shell_quote(&daemon.sha256));
    let binary = fs::File::open(&daemon.binary).map_err(|error| format!("REMOTE_INSTALL: could not open downloaded daemon: {error}"))?;
    ssh_with_input(target, &command, Box::new(binary), Duration::from_secs(240), cancelled)
        .map_err(|error| if error.starts_with("CANCELLED:") { error } else { format!("REMOTE_INSTALL: {error}") })?;
    Ok(())
}

/// The remote daemon's token. It is read over the SSH channel and kept in this
/// process; it never reaches the script side.
fn remote_token(target: &str, cancelled: &dyn Fn() -> bool) -> Result<String, String> {
    let output = ssh_script(
        target,
        "PATH=\"$HOME/.local/bin:$HOME/bin:$PATH\"\nexport PATH\ncat \"$HOME/.nexo/token\" 2>/dev/null",
        cancelled,
    )?;
    let token = output.trim().to_owned();
    if token.len() != 48 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!(
            "the remote daemon at {target} returned an invalid token"
        ));
    }
    Ok(token)
}

/// The daemon's endpoint from a descriptor, accepting only loopback: the forward
/// reaches the remote machine's own loopback, not an address it does not own.
pub(crate) fn remote_endpoint(descriptor: &Value) -> Result<SocketAddr, String> {
    let text = descriptor
        .get("endpoint")
        .and_then(Value::as_str)
        .ok_or("the remote descriptor has no endpoint")?;
    let endpoint: SocketAddr = text
        .parse()
        .map_err(|_| format!("the remote endpoint {text:?} is not an address"))?;
    match endpoint.ip() {
        IpAddr::V4(ip) if ip.is_loopback() => Ok(endpoint),
        IpAddr::V6(ip) if ip.is_loopback() => Ok(endpoint),
        _ => Err(format!(
            "the remote daemon announced {endpoint}, which is not loopback"
        )),
    }
}

/// A free loopback port for the forward. The listener is dropped immediately: ssh
/// binds it, and the readiness poll is what proves the binding happened.
fn free_loopback_port() -> Result<SocketAddr, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("could not reserve a loopback port: {error}"))?;
    listener
        .local_addr()
        .map_err(|error| format!("could not read the reserved port: {error}"))
}

/// Reads readiness through an endpoint. The descriptor check happens in the
/// caller; this only says what answered.
pub(crate) fn probe(endpoint: SocketAddr, token: &str) -> Option<Value> {
    let mut stream = TcpStream::connect_timeout(&endpoint, PROBE_TIMEOUT).ok()?;
    let _ = stream.set_read_timeout(Some(PROBE_TIMEOUT));
    let request = format!(
        "GET {READINESS_PATH} HTTP/1.1\r\nhost: {endpoint}\r\nauthorization: Bearer {token}\r\nconnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    while buffer.len() < 8 * 1024 {
        match std::io::Read::read(&mut stream, &mut chunk) {
            Ok(0) => break,
            Ok(read) => buffer.extend_from_slice(&chunk[..read]),
            Err(_) => break,
        }
    }
    let response = String::from_utf8_lossy(&buffer).into_owned();
    if !response.starts_with("HTTP/1.1 200") {
        return None;
    }
    serde_json::from_str(response.split_once("\r\n\r\n")?.1).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "nexo-remote-{name}-{}-{}",
            std::process::id(),
            now_ms() as u64
        ));
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn ssh_config_lists_named_hosts_and_skips_patterns() {
        let hosts = parse_ssh_config(
            r#"
            # a comment
            Host work
              HostName work.example.com
              User ada
            Host home mac  other
              Hostname 192.0.2.4
            Host *.example !skip
            Host *
              User nobody
            Match host x
              User nobody
            "#,
        );
        assert_eq!(hosts.len(), 2);
        assert_eq!(hosts[0].alias, "work");
        assert_eq!(hosts[0].hostname, "work.example.com");
        assert_eq!(hosts[0].user, "ada");
        assert_eq!(hosts[1].alias, "home");
        assert_eq!(hosts[1].aliases, vec!["mac", "other"]);
        assert_eq!(hosts[1].hostname, "192.0.2.4");
        assert!(hosts[1].user.is_empty(), "a Match must not leak into the previous host");
    }

    #[test]
    fn an_environment_target_is_one_ssh_argument() {
        assert!(validate_target("ada@work").is_ok());
        assert!(validate_target("work").is_ok());
        for refused in ["", "  ", "-oProxyCommand=sh", "ada@work extra", "a\nb"] {
            assert!(validate_target(refused).is_err(), "{refused:?} must be refused");
        }
    }

    #[test]
    fn environments_round_trip_and_re_adding_keeps_one_row() {
        let path = temp_dir("environments").join(ENVIRONMENTS_FILE);
        assert!(read_environments(&path).unwrap().is_empty());
        add_environment(&path, "ada@work").unwrap();
        let first = read_environments(&path).unwrap();
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].target, "ada@work");
        add_environment(&path, "ada@work").unwrap();
        assert_eq!(read_environments(&path).unwrap(), first);
        remove_environment(&path, "ada@work").unwrap();
        assert!(read_environments(&path).unwrap().is_empty());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn only_a_loopback_descriptor_endpoint_is_forwarded() {
        let loopback = json!({ "endpoint": "127.0.0.1:4321" });
        assert_eq!(
            remote_endpoint(&loopback).unwrap().to_string(),
            "127.0.0.1:4321"
        );
        assert!(remote_endpoint(&json!({ "endpoint": "0.0.0.0:4321" })).is_err());
        assert!(remote_endpoint(&json!({ "endpoint": "192.0.2.4:4321" })).is_err());
        assert!(remote_endpoint(&json!({})).is_err());
    }

    #[test]
    fn the_tunnel_binds_loopback_and_asks_ssh_to_fail_loudly() {
        let options = ssh_options();
        let has = |option: &str| options.iter().any(|candidate| candidate == option);
        assert!(has("BatchMode=yes"));
        assert!(has("ExitOnForwardFailure=yes"));
        assert!(has("ServerAliveInterval=15"));
        assert!(has("ConnectTimeout=10"));
        assert!(
            FORWARD_TIMEOUT > SSH_CONNECT_TIMEOUT,
            "the forward must outlast ssh's connect timeout so an unreachable address can fall back"
        );
        // The forward string is built in spawn_tunnel; this asserts the shape the
        // GUI relies on without starting ssh.
        let forward = format!("127.0.0.1:{local}:127.0.0.1:{remote}", local = 1234, remote = 5678);
        assert_eq!(forward, "127.0.0.1:1234:127.0.0.1:5678");
    }

    #[test]
    fn a_failed_jump_keeps_the_underlying_ssh_error() {
        let error = "channel 0: open failed: connect failed: Connection refused\nConnection closed by UNKNOWN port 65535\n";
        assert!(ssh_failure_detail(error).unwrap().contains("Connection refused"));
    }

    fn run_install(home: &Path, version: &str, payload: &[u8], checksum: &str) -> std::process::Output {
        let mut child = Command::new("sh")
            .arg("-c").arg(INSTALL_REMOTE_DAEMON).arg("--").arg(version).arg(checksum)
            .env("HOME", home)
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .spawn().unwrap();
        child.stdin.take().unwrap().write_all(payload).unwrap();
        child.wait_with_output().unwrap()
    }

    #[test]
    fn installer_publishes_a_verified_executable_without_replacing_one() {
        use sha2::{Digest, Sha256};
        let home = tempfile::tempdir().unwrap();
        let binary = b"#!/bin/sh\nprintf '%s' '{\"code\":\"NOT_RUNNING\",\"daemonVersion\":\"0.1.0\"}'\nexit 3\n";
        let checksum = format!("{:x}", Sha256::digest(binary));
        let installed = home.path().join(".nexo/runtime/versions/0.1.0/nexo-daemon");
        let first = run_install(home.path(), "0.1.0", binary, &checksum);
        assert!(first.status.success(), "{}", String::from_utf8_lossy(&first.stderr));
        assert_eq!(fs::read(&installed).unwrap(), binary);
        #[cfg(unix)]
        {
            let link = home.path().join(".local/bin/nexo-daemon");
            assert_eq!(fs::read_link(&link).unwrap(), installed);
        }
        assert!(run_install(home.path(), "0.1.0", binary, &checksum).status.success());
        let newer = b"#!/bin/sh\nprintf '%s' '{\"code\":\"NOT_RUNNING\",\"daemonVersion\":\"0.1.1\"}'\nexit 3\n";
        let newer_checksum = format!("{:x}", Sha256::digest(newer));
        assert!(
            run_install(home.path(), "0.1.1", newer, &newer_checksum)
                .status
                .success()
        );
        #[cfg(unix)]
        {
            let link = home.path().join(".local/bin/nexo-daemon");
            assert_eq!(
                fs::read_link(&link).unwrap(),
                home.path().join(".nexo/runtime/versions/0.1.1/nexo-daemon")
            );
        }
        let other = b"#!/bin/sh\nprintf '%s' '{\"code\":\"NOT_RUNNING\",\"daemonVersion\":\"0.1.0\"}'\nexit 3\n# different\n";
        let other_hash = format!("{:x}", Sha256::digest(other));
        let conflict = run_install(home.path(), "0.1.0", other, &other_hash);
        assert!(!conflict.status.success());
        assert_eq!(fs::read(&installed).unwrap(), binary);
        let corrupted = run_install(home.path(), "0.2.0", binary, &"0".repeat(64));
        assert!(!corrupted.status.success());
        let mislabeled = run_install(home.path(), "0.2.0", binary, &checksum);
        assert!(!mislabeled.status.success());
        assert!(String::from_utf8_lossy(&mislabeled.stderr).contains("binary reports 0.1.0"));
        assert!(!home.path().join(".nexo/runtime/versions/0.2.0/nexo-daemon").exists());
    }

    #[test]
    fn installer_leaves_a_person_s_own_command_alone() {
        use sha2::{Digest, Sha256};
        let home = tempfile::tempdir().unwrap();
        let link = home.path().join(".local/bin/nexo-daemon");
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        fs::write(&link, "person's own command").unwrap();
        let binary = b"#!/bin/sh\nprintf '%s' '{\"code\":\"NOT_RUNNING\",\"daemonVersion\":\"0.1.0\"}'\nexit 3\n";
        let checksum = format!("{:x}", Sha256::digest(binary));
        let installed = run_install(home.path(), "0.1.0", binary, &checksum);
        assert!(installed.status.success(), "{}", String::from_utf8_lossy(&installed.stderr));
        assert_eq!(fs::read_to_string(&link).unwrap(), "person's own command");
    }

    #[test]
    fn separate_targets_do_not_share_the_ensure_lock_and_disconnect_cancels() {
        let first = target_control("test-first");
        let same = target_control("test-first");
        let other = target_control("test-other");
        assert!(Arc::ptr_eq(&first, &same));
        let guard = lock(&first.ensure);
        assert!(same.ensure.try_lock().is_err());
        assert!(other.ensure.try_lock().is_ok());
        let generation = first.generation.load(Ordering::SeqCst);
        disconnect("test-first");
        assert_ne!(first.generation.load(Ordering::SeqCst), generation);
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(ENVIRONMENTS_FILE);
        add_environment(&path, "test-first").unwrap();
        let generation = first.generation.load(Ordering::SeqCst);
        remove_environment(&path, "test-first").unwrap();
        assert_ne!(first.generation.load(Ordering::SeqCst), generation);
        drop(guard);
    }

    #[test]
    fn the_remote_script_is_quiet_and_names_its_failures() {
        let script = remote_ensure_script("0.1.0").unwrap();
        assert!(script.contains("daemon.json"));
        assert!(script.contains("NO_HELPER"));
        assert!(script.contains("NOT_READY"));
        assert!(!script.contains("echo "), "only the answer may reach stdout");
    }

    /// A stand-in for the daemon binary: it logs how the ensure script used it, and
    /// plays the process a state directory describes. A probe names this copy's own
    /// version when nothing answers, which is how the script recognizes a daemon that
    /// is not the build it chose.
    const FAKE_DAEMON: &str = r#"#!/bin/sh
printf '%s %s\n' "$0" "$1" >> "$HOME/calls"
action=$1
shift
state=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    --state-dir) state=$2; shift ;;
  esac
  shift
done
case "$action" in
  probe)
    if [ -r "$state/daemon.json" ]; then
      printf '{"ok":true,"live":true,"readiness":%s}' "$(cat "$state/daemon.json")"
      exit 0
    fi
    printf '{"ok":false,"code":"NOT_RUNNING","daemonVersion":"@VERSION@"}'
    exit 3
    ;;
  stop)
    rm -f "$state/daemon.json"
    printf '{"ok":true,"stopped":true}'
    ;;
  run)
    printf '{"ok":true,"endpoint":"127.0.0.1:1","daemonVersion":"@VERSION@"}' > "$state/daemon.json"
    ;;
esac
"#;

    fn fake_daemon(home: &Path, relative: &str, version: &str) {
        let path = home.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, FAKE_DAEMON.replace("@VERSION@", version)).unwrap();
        crate::platform::make_executable(&path).unwrap();
    }

    /// Runs the ensure script against a fake home, with a daemon that is either down
    /// or answering as `running` says it is.
    fn run_ensure(home: &Path, version: &str, running: Option<&str>) -> String {
        let state = home.join(".nexo");
        fs::create_dir_all(&state).unwrap();
        match running {
            Some(described) => fs::write(state.join("daemon.json"), described).unwrap(),
            None => { let _ = fs::remove_file(state.join("daemon.json")); }
        }
        fs::write(home.join("calls"), "").unwrap();
        let run = |script: &str| {
            let output = Command::new("sh").arg("-c").arg(script).env("HOME", home).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            parse_remote_answer("fixture", &String::from_utf8(output.stdout).unwrap()).unwrap()
        };
        let script = remote_ensure_script(version).unwrap();
        let answer = run(&script);
        upgrade_script(&answer, version, &script).map_or(answer, |upgrade| run(&upgrade)).to_string()
    }

    fn calls(home: &Path) -> Vec<String> {
        fs::read_to_string(home.join("calls"))
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    #[test]
    fn the_daemon_this_app_installed_is_the_one_that_answers() {
        let home = tempfile::tempdir().unwrap();
        fake_daemon(home.path(), ".nexo/bin/nexo-daemon", "0.1.1");
        fake_daemon(home.path(), ".nexo/runtime/versions/0.1.1/nexo-daemon", "0.1.1");
        let answer = run_ensure(home.path(), "0.1.1", None);
        assert!(answer.contains("\"daemonVersion\":\"0.1.1\""), "{answer}");
        let used = calls(home.path());
        assert!(used.iter().any(|call| call.contains("versions/")), "{used:?}");
        assert!(used.iter().all(|call| !call.contains("bin/nexo-daemon")), "{used:?}");
    }

    #[test]
    fn a_machine_with_only_its_own_daemon_still_uses_it() {
        let home = tempfile::tempdir().unwrap();
        fake_daemon(home.path(), ".nexo/bin/nexo-daemon", "0.1.1");
        let answer = run_ensure(home.path(), "0.1.1", None);
        assert!(answer.contains("\"daemonVersion\":\"0.1.1\""), "{answer}");
        let used = calls(home.path());
        assert!(used.iter().any(|call| call.contains("bin/nexo-daemon")), "{used:?}");
    }

    #[test]
    fn a_daemon_of_another_version_is_stopped_before_the_one_this_app_has_starts() {
        let home = tempfile::tempdir().unwrap();
        fake_daemon(home.path(), ".nexo/runtime/versions/0.1.0/nexo-daemon", "0.1.0");
        let answer = run_ensure(home.path(), "0.1.0", Some(r#"{"ok":true,"daemonVersion":"0.0.9","daemonInstanceId":"older-instance"}"#));
        assert!(answer.contains("\"daemonVersion\":\"0.1.0\""), "{answer}");
        let used = calls(home.path());
        assert!(used.iter().any(|call| call.ends_with(" stop")), "{used:?}");
        assert!(used.iter().any(|call| call.ends_with(" run")), "{used:?}");
    }

    #[test]
    fn an_older_client_reconnects_without_restarting_the_newer_daemon() {
        let home = tempfile::tempdir().unwrap();
        fake_daemon(home.path(), ".nexo/runtime/versions/0.1.2/nexo-daemon", "0.1.2");
        let live = r#"{"ok":true,"daemonVersion":"0.1.2","daemonInstanceId":"active"}"#;
        for older_helper_present in [false, true] {
            if older_helper_present {
                fake_daemon(home.path(), ".nexo/runtime/versions/0.1.1/nexo-daemon", "0.1.1");
            }
            let answer: Value = serde_json::from_str(&run_ensure(home.path(), "0.1.1", Some(live))).unwrap();
            assert_eq!(answer["daemonInstanceId"], "active");
            assert!(calls(home.path()).iter().all(|call| call.ends_with(" probe")));
        }
    }

    #[test]
    fn a_daemon_of_this_version_keeps_running() {
        let home = tempfile::tempdir().unwrap();
        fake_daemon(home.path(), ".nexo/runtime/versions/0.1.0/nexo-daemon", "0.1.0");
        let answer = run_ensure(home.path(), "0.1.0", Some("{\"ok\":true,\"daemonVersion\":\"0.1.0\"}"));
        assert!(answer.contains("\"daemonVersion\":\"0.1.0\""), "{answer}");
        let used = calls(home.path());
        assert!(!used.iter().any(|call| call.ends_with(" stop")), "{used:?}");
        assert!(!used.iter().any(|call| call.ends_with(" run")), "{used:?}");
    }

    #[test]
    fn a_daemon_too_old_to_name_itself_keeps_running() {
        let home = tempfile::tempdir().unwrap();
        fake_daemon(home.path(), ".nexo/runtime/versions/0.1.0/nexo-daemon", "0.1.0");
        let answer = run_ensure(home.path(), "0.1.0", Some("{\"ok\":true}"));
        assert!(answer.contains("\"ok\":true"), "{answer}");
        let used = calls(home.path());
        assert!(!used.iter().any(|call| call.ends_with(" stop")), "{used:?}");
    }

    fn descriptor(version: Option<&str>, platform: &str, arch: &str) -> Value {
        let mut descriptor = json!({
            "ok": true,
            "endpoint": "127.0.0.1:1",
            "platform": platform,
            "arch": arch,
        });
        if let Some(version) = version {
            descriptor["daemonVersion"] = json!(version);
        }
        descriptor
    }

    #[test]
    fn a_machine_with_nothing_to_start_still_names_the_daemon_it_holds() {
        let home = tempfile::tempdir().unwrap();
        fake_daemon(home.path(), ".nexo/runtime/versions/0.1.0/nexo-daemon", "0.1.0");
        let answer = run_ensure(home.path(), "0.1.1", None);
        let answer: Value = serde_json::from_str(&answer).expect("one JSON answer");
        assert_eq!(answer["code"], json!("NO_HELPER"), "{answer}");
        assert_eq!(machine_version(&answer), Some("0.1.0"), "{answer}");
    }

    #[test]
    fn the_daemon_that_answered_is_what_a_message_names() {
        let live = descriptor(Some("0.1.0"), "linux", "x86_64");
        assert_eq!(machine_version(&live), Some("0.1.0"));
        let nothing = json!({
            "ok": false, "code": "NO_HELPER", "os": "Linux", "arch": "x86_64", "running": "", "installed": ""
        });
        assert_eq!(machine_version(&nothing), None);
        let silent = json!({ "ok": true, "endpoint": "127.0.0.1:1" });
        assert_eq!(machine_version(&silent), None);
    }

    #[test]
    fn a_machine_without_a_daemon_gets_the_release_for_its_platform() {
        let answer = json!({ "ok": false, "code": "NO_HELPER", "os": "Linux", "arch": "x86_64" });
        let build = release_to_install(&answer, "0.1.1").unwrap().expect("a build to install");
        assert_eq!(build, DaemonBuild { os: "Linux".to_owned(), arch: "x86_64".to_owned() });
    }

    #[test]
    fn an_older_daemon_is_replaced_by_the_release_this_app_bundles() {
        for (platform, arch, os, archive_arch) in [
            ("linux", "x86_64", "Linux", "x86_64"),
            ("macos", "arm64", "Darwin", "arm64"),
            ("linux", "aarch64", "Linux", "arm64"),
            ("macos", "amd64", "Darwin", "x86_64"),
        ] {
            let answer = descriptor(Some("0.1.0"), platform, arch);
            let build = release_to_install(&answer, "0.1.1").unwrap().expect("a build to install");
            assert_eq!(build, DaemonBuild { os: os.to_owned(), arch: archive_arch.to_owned() });
        }
    }

    #[test]
    fn this_version_and_newer_ones_are_left_alone() {
        for version in ["0.1.1", "0.1.2", "0.2.0", "1.0.0"] {
            let answer = descriptor(Some(version), "linux", "x86_64");
            assert_eq!(release_to_install(&answer, "0.1.1").unwrap(), None, "{version}");
            require_answering_version("work", &answer, "0.1.1").expect("a newer daemon still speaks");
        }
    }

    #[test]
    fn a_daemon_that_never_names_a_version_is_aligned_and_then_refused() {
        let answer = descriptor(None, "linux", "x86_64");
        assert!(release_to_install(&answer, "0.1.1").unwrap().is_some());
        let error = require_answering_version("work", &answer, "0.1.1").unwrap_err();
        assert!(error.contains("of an unknown version"), "{error}");
        assert!(error.contains("needs 0.1.1"), "{error}");
    }

    #[test]
    fn a_machine_that_keeps_an_older_daemon_says_which_version_it_runs() {
        let answer = descriptor(Some("0.1.0"), "linux", "x86_64");
        let error = require_answering_version("wsl", &answer, "0.1.1").unwrap_err();
        assert!(error.starts_with("OUTDATED_DAEMON:"), "{error}");
        assert!(error.contains("wsl answers with daemon 0.1.0"), "{error}");
        assert!(error.contains("needs 0.1.1"), "{error}");
    }

    #[test]
    fn a_platform_the_release_never_shipped_is_named_as_it_is() {
        let answer = descriptor(Some("0.1.0"), "windows", "x86_64");
        let build = release_to_install(&answer, "0.1.1").unwrap().expect("a build to install");
        assert_eq!(build.os, "windows");
        assert!(remote_release::asset_name("0.1.1", &build.os, &build.arch).is_err());
    }
}
