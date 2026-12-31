//! The app's native boundary: nsh classes over `nexo-core`.
//!
//! Everything here is marshalling. The behaviour lives in `crates/nexo-core`
//! (`pi`, `workspace`, `bootstrap`), which does not know nsh exists. These
//! bindings keep the shapes the TSX side already parses: a command returns an
//! empty string on success or a readable error, and a batch of events or a
//! description returns JSON.

use nsh_core::prelude::*;

mod terminal_screen;

#[cfg(target_os = "android")]
fn configure_mobile_state() {
    use std::sync::atomic::{AtomicBool, Ordering};

    static READY: AtomicBool = AtomicBool::new(false);
    if READY.load(Ordering::Relaxed) {
        return;
    }
    if let Some(dir) = nsh_core::data_dir() {
        nexo_core::bootstrap::set_state_dir(dir);
        READY.store(true, Ordering::Relaxed);
    }
}

#[cfg(not(target_os = "android"))]
fn configure_mobile_state() {}

#[native_module("nexo/native")]
fn native(registry: &mut Registry) {
    registry.class::<Bootstrap>();
    registry.class::<RemoteEnvironments>();
    registry.register::<terminal_screen::TerminalScreen>();
}

/// The local daemon's bootstrap: find it, start it if it is not running, and
/// trade its token for a WebSocket ticket. A device without a daemon of its own
/// (a phone) reports `NO_LOCAL_DAEMON` instead of starting one.
///
/// It never holds the daemon, never speaks its protocol, and never stops it from
/// the GUI — the daemon's own lifetime is its own. `nsh`'s `process.spawn` is
/// deliberately not used: nsh-core supervises the VM's children as a `Local` and
/// kills every one of them when the VM goes, which is exactly the behaviour the
/// daemon has to escape.
///
/// `ensure` and `ticket` are `async` because they wait — for a spawn lock, for a
/// process to start, for readiness, for one HTTP round trip — and none of that may
/// happen on the thread that draws the window. They run as tasks of the core, with
/// the blocking part on a blocking thread, so the UI stays responsive through a
/// cold start.
#[cfg(not(target_arch = "wasm32"))]
#[class]
pub struct Bootstrap;

#[cfg(not(target_arch = "wasm32"))]
impl Default for Bootstrap {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[class]
impl Bootstrap {
    /// Creates a bootstrap handle; it owns no process.
    pub fn new() -> Self {
        configure_mobile_state();
        Self {}
    }

    /// Where the state directory and the helper binary would be, and the checkout
    /// this app was launched in, as JSON. The last of those is the project a thread
    /// belongs to unless its row says otherwise; the script side has no other way
    /// to learn it.
    pub fn paths(&mut self) -> String {
        configure_mobile_state();
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            // No helper and no checkout: a phone has neither a daemon to find nor
            // a project of its own, and saying so is better than naming a path
            // that does not exist.
            let state = nexo_core::bootstrap::state_dir()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_default();
            return json_of(serde_json::json!({
                "stateDir": state,
                "helper": null,
                "workingDirectory": "",
            }));
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        serde_json::to_string(&nexo_core::bootstrap::Bootstrap::new().paths())
            .unwrap_or_else(|_| "{}".to_owned())
    }

    /// Reports the daemon that is already running, without starting one.
    pub fn probe(&mut self) -> String {
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            return json_of(serde_json::json!({
                "ok": true,
                "live": false,
                "reason": "NO_LOCAL_DAEMON",
            }));
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        serde_json::to_string(&nexo_core::bootstrap::Bootstrap::new().probe())
            .unwrap_or_else(|_| "{}".to_owned())
    }

    /// Makes sure one local daemon is running and returns its connection
    /// descriptor: endpoint, instance id, store id, versions and pid.
    ///
    /// A promise, and deliberately so: this is the one start path that can take
    /// seconds — the spawn lock, the helper, then readiness — and a window that
    /// freezes for that long looks hung. Waiting is still the right behaviour
    /// inside: a second window must not start a second daemon, and the socket must
    /// not be opened before anything is listening.
    pub async fn ensure(this: Instance<Self>) -> String {
        let _ = this;
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            return json_of(no_local_daemon());
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let report = blocking(|| {
                nexo_core::bootstrap::Bootstrap::new().ensure(env!("NEXO_DAEMON_RELEASE_VERSION"))
            }).await;
            json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the bootstrap task was cancelled")))
        }
    }

    /// Trades the running daemon's token for a single-use WebSocket ticket, as
    /// JSON: `{ ok, endpoint, ticket, expiresInSeconds }`. The token itself never
    /// reaches the script side.
    ///
    /// A promise because it is a TCP round trip to the daemon, and a reconnect
    /// asks for a fresh ticket every time.
    pub async fn ticket(this: Instance<Self>) -> String {
        let _ = this;
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            return json_of(no_local_daemon());
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let report = blocking(|| nexo_core::bootstrap::Bootstrap::new().ticket()).await;
            json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the bootstrap task was cancelled")))
        }
    }

    /// Asks the running daemon to stop.
    ///
    /// A GUI does not stop the daemon — it may have another window open, and the
    /// daemon outlives all of them. This is the cleanup a test run uses.
    pub fn stop(&mut self) -> String {
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            return json_of(no_local_daemon());
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        serde_json::to_string(&nexo_core::bootstrap::Bootstrap::new().stop())
            .unwrap_or_else(|_| "{}".to_owned())
    }

    /// Reads the local daemon's opt-in LAN access status and paired clients.
    pub async fn lan_status(this: Instance<Self>) -> String {
        let _ = this;
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            return json_of(no_local_daemon());
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let report = blocking(|| nexo_core::bootstrap::Bootstrap::new().lan_status()).await;
            json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the LAN status task was cancelled")))
        }
    }

    /// Turns the local daemon's LAN listener and mDNS advertisement on or off.
    pub async fn lan_set_enabled(this: Instance<Self>, enabled: bool) -> String {
        let _ = this;
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            let _ = enabled;
            return json_of(no_local_daemon());
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let report = blocking(move || nexo_core::bootstrap::Bootstrap::new().lan_set_enabled(enabled)).await;
            json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the LAN toggle task was cancelled")))
        }
    }

    /// Mints a fresh single-use 6-digit pairing code on the local daemon.
    pub async fn lan_create_pairing_code(this: Instance<Self>) -> String {
        let _ = this;
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            return json_of(no_local_daemon());
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let report = blocking(|| nexo_core::bootstrap::Bootstrap::new().lan_create_pairing_code()).await;
            json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the pairing code task was cancelled")))
        }
    }

    /// Revokes one paired LAN client token immediately.
    pub async fn lan_revoke_client(this: Instance<Self>, client_id: String) -> String {
        let _ = this;
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            let _ = client_id;
            return json_of(no_local_daemon());
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let report = blocking(move || nexo_core::bootstrap::Bootstrap::new().lan_revoke_client(&client_id)).await;
            json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the revoke task was cancelled")))
        }
    }

    /// Reads the local daemon's outbound relay tunnel status.
    pub async fn relay_status(this: Instance<Self>) -> String {
        let _ = this;
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            return json_of(no_local_daemon());
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let report = blocking(|| nexo_core::bootstrap::Bootstrap::new().relay_status()).await;
            json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the relay status task was cancelled")))
        }
    }

    /// Updates the local daemon's outbound relay tunnel configuration.
    pub async fn relay_configure(this: Instance<Self>, request: String) -> String {
        let _ = this;
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            let _ = request;
            return json_of(no_local_daemon());
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let report = blocking(move || {
                let parsed: serde_json::Value = serde_json::from_str(&request).unwrap_or(serde_json::Value::Null);
                nexo_core::bootstrap::Bootstrap::new().relay_configure(&parsed)
            })
            .await;
            json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the relay configuration task was cancelled")))
        }
    }

    /// Imports the self-hosted relay server and registration key already configured
    /// in the Alma desktop app on this computer, and enables the relay here.
    pub async fn relay_import_alma(this: Instance<Self>) -> String {
        let _ = this;
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            return json_of(no_local_daemon());
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let report = blocking(move || nexo_core::bootstrap::Bootstrap::new().relay_import_alma()).await;
            json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the Alma relay import task was cancelled")))
        }
    }

    /// A pairing link as a QR code picture: a PNG `data:` URL and the picture's
    /// edge in pixels, for the settings window to draw so a phone scans the
    /// screen instead of typing the code. It reaches nothing, so it runs on the
    /// caller's thread.
    pub fn pairing_qr(&mut self, link: String, max_px: u32) -> String {
        match nexo_core::pairing_qr::png_data_url(&link, max_px) {
            Ok((data_url, pixels)) => json_of(serde_json::json!({
                "ok": true,
                "dataUrl": data_url,
                "pixels": pixels,
            })),
            Err(message) => json_of(error_payload("QR_FAILED", &message)),
        }
    }

    /// Opens an existing absolute path on this machine in its default desktop app.
    pub async fn open_path(this: Instance<Self>, path: String) -> String {
        let _ = this;
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            let _ = path;
            return json_of(error_payload(
                "UNSUPPORTED",
                "Opening local files is only supported on desktop.",
            ));
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let report = blocking(move || {
                nexo_core::platform::open_local_path(std::path::Path::new(&path))
            })
            .await;
            match report {
                Ok(Ok(())) => json_of(serde_json::json!({ "ok": true })),
                Ok(Err(message)) => json_of(error_payload("OPEN_FAILED", &message)),
                Err(_) => json_of(error_payload("BLOCKED", "the open-path task was cancelled")),
            }
        }
    }

    /// Reveals an existing absolute path on this machine in the OS file manager.
    pub async fn reveal_path(this: Instance<Self>, path: String) -> String {
        let _ = this;
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            let _ = path;
            return json_of(error_payload(
                "UNSUPPORTED",
                "Revealing local files is only supported on desktop.",
            ));
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let report = blocking(move || {
                nexo_core::platform::reveal_local_path(std::path::Path::new(&path))
            })
            .await;
            match report {
                Ok(Ok(())) => json_of(serde_json::json!({ "ok": true })),
                Ok(Err(message)) => json_of(error_payload("REVEAL_FAILED", &message)),
                Err(_) => json_of(error_payload("BLOCKED", "the reveal-path task was cancelled")),
            }
        }
    }
}

/// Environments on other machines: what is saved, and the SSH tunnel to one.
///
/// The native side owns the tunnel and the remote token; the script side gets a
/// local endpoint and a one-use ticket, exactly as it does for the local daemon.
/// Every method that reaches another machine is `async`, so the nsh boundary can
/// run the SSH wait on a blocking thread rather than the thread that draws.
#[cfg(not(target_arch = "wasm32"))]
#[class]
#[derive(Default)]
pub struct RemoteEnvironments;

#[cfg(not(target_arch = "wasm32"))]
#[class]
impl RemoteEnvironments {
    /// Creates an environment handle. The tunnels are process state, not this object's.
    pub fn new() -> Self {
        configure_mobile_state();
        Self
    }

    /// The named hosts in `~/.ssh/config`, as JSON array items
    /// `{ alias, aliases, hostname, user }`.
    pub fn hosts(&mut self) -> String {
        environment_hosts()
    }

    /// The saved environments and whether each one's forward is up, as
    /// `{ ok, environments: [{ target, state, endpoint }] }`.
    pub fn list(&mut self) -> String {
        configure_mobile_state();
        json_of(environment_list())
    }

    /// Saves a target and returns the refreshed list.
    pub fn add(&mut self, target: String) -> String {
        json_of(environment_add(&target))
    }

    /// Saves a machine — host, port, user, one secret, and an optional jump host —
    /// which is how a device without an ssh config names one. `previous` is the
    /// machine being edited, empty for a new one. Returns the refreshed list.
    pub fn save_account(&mut self, previous: String, account: String) -> String {
        configure_mobile_state();
        json_of(environment_save_account(&previous, &account))
    }

    /// Forgets a machine's host key, so the next connection is a first contact.
    pub fn forget_host_key(&mut self, target: String) -> String {
        configure_mobile_state();
        json_of(environment_forget_host_key(&target))
    }

    /// The keys this device keeps, as `{ ok, keys: [{ id, name, type, fingerprint,
    /// publicKey }] }`. The private text never crosses this boundary.
    pub fn keys(&mut self) -> String {
        configure_mobile_state();
        json_of(environment_keys())
    }

    /// Saves a key and returns the refreshed key list.
    pub fn add_key(&mut self, key: String) -> String {
        configure_mobile_state();
        json_of(environment_add_key(&key))
    }

    /// Renames a key, returning the refreshed key list.
    pub fn rename_key(&mut self, id: String, name: String) -> String {
        configure_mobile_state();
        json_of(environment_rename_key(&id, &name))
    }

    /// Forgets a key no machine signs in with, returning the refreshed key list.
    pub fn remove_key(&mut self, id: String) -> String {
        configure_mobile_state();
        json_of(environment_remove_key(&id))
    }

    /// Forgets a target and closes its forward, returning the refreshed list.
    pub fn remove(&mut self, target: String) -> String {
        configure_mobile_state();
        json_of(environment_remove(&target))
    }

    /// Scans the local network via mDNS for Nexo hosts advertising `_nexo._tcp.local.`.
    pub async fn discover_lan(this: Instance<Self>, timeout_ms: Option<u32>) -> String {
        let _ = this;
        configure_mobile_state();
        let report = blocking(move || environment_discover_lan(timeout_ms.unwrap_or(2_500))).await;
        match report {
            Ok(answer) => json_of(answer),
            Err(_) => json_of(error_payload("BLOCKED", "the LAN discovery task was cancelled")),
        }
    }

    /// Pairs with a LAN Nexo host using a one-time pairing code and saves its client token.
    pub async fn pair_http(
        this: Instance<Self>,
        host: String,
        port: u32,
        code: String,
        name: String,
    ) -> String {
        let _ = this;
        configure_mobile_state();
        let report = blocking(move || environment_pair_http(&host, port, &code, &name)).await;
        match report {
            Ok(Ok(answer)) => json_of(answer),
            Ok(Err(message)) => json_of(remote_error(&message)),
            Err(_) => json_of(error_payload("BLOCKED", "the pairing task was cancelled")),
        }
    }

    /// Pairs with a Nexo host through an outbound relay tunnel using its relay
    /// URL and connect code, saving the account like LAN pairing does.
    pub async fn pair_relay(
        this: Instance<Self>,
        relay_url: String,
        code: String,
        name: String,
    ) -> String {
        let _ = this;
        configure_mobile_state();
        let report = blocking(move || environment_pair_relay(&relay_url, &code, &name)).await;
        match report {
            Ok(Ok(answer)) => json_of(answer),
            Ok(Err(message)) => json_of(remote_error(&message)),
            Err(_) => json_of(error_payload("BLOCKED", "the relay pairing task was cancelled")),
        }
    }

    /// Makes sure the target's daemon answers through a forward, as
    /// `{ ok, endpoint, workingDirectory }` or `{ ok: false, code, message }`. The
    /// working directory is that daemon's own, so a window never substitutes its
    /// computer's checkout for a thread on another machine.
    pub async fn ensure(
        this: Instance<Self>,
        target: String,
        #[args(stage)] on_stage: Option<Callback<String>>,
    ) -> String {
        let _ = this;
        configure_mobile_state();
        let (stages, mut progress) = tokio::sync::mpsc::unbounded_channel::<&'static str>();
        let work = blocking(move || {
            environment_ensure(&target, env!("NEXO_DAEMON_RELEASE_VERSION"), &|stage| {
                let _ = stages.send(stage.as_str());
            })
        });
        let mut work = std::pin::pin!(work);
        let report = loop {
            tokio::select! {
                result = &mut work => break result,
                Some(stage) = progress.recv() => {
                    if let Some(callback) = &on_stage {
                        callback.post(stage.to_owned());
                    }
                }
            }
        };
        while let Ok(stage) = progress.try_recv() {
            if let Some(callback) = &on_stage {
                callback.post(stage.to_owned());
            }
        }
        match report {
            Ok(Ok((endpoint, working_directory))) => json_of(serde_json::json!({
                "ok": true,
                "endpoint": endpoint,
                "workingDirectory": working_directory,
            })),
            Ok(Err(message)) => json_of(remote_error(&message)),
            Err(_) => json_of(error_payload("BLOCKED", "the environment task was cancelled")),
        }
    }

    /// Buys a WebSocket ticket from the target's daemon through the forward. The
    /// remote token stays here; the script side receives only the ticket.
    pub async fn ticket(this: Instance<Self>, target: String) -> String {
        let _ = this;
        configure_mobile_state();
        let report = blocking(move || environment_ticket(&target, env!("NEXO_DAEMON_RELEASE_VERSION"))).await;
        match report {
            Ok(Ok(answer)) => json_of(answer),
            Ok(Err(message)) => json_of(remote_error(&message)),
            Err(_) => json_of(error_payload("BLOCKED", "the ticket task was cancelled")),
        }
    }

    /// Closes one forward. The remote daemon keeps running.
    pub fn disconnect(&mut self, target: String) -> String {
        environment_disconnect(&target);
        String::new()
    }

    /// Closes every forward, for the window's cleanup.
    pub fn disconnect_all(&mut self) -> String {
        environment_disconnect_all();
        String::new()
    }
}

/// An environment failure as JSON, lifting an error code such as `NO_HELPER:` out
/// of a message whose text is the useful part.
#[cfg(not(target_arch = "wasm32"))]
fn remote_error(message: &str) -> serde_json::Value {
    let (code, text) = match message.split_once(": ") {
        Some((code, text)) if !code.is_empty()
            && code
                .chars()
                .all(|c| c.is_ascii_uppercase() || c == '_' || c.is_ascii_digit()) =>
        {
            (code, text)
        }
        _ => ("REMOTE_FAILED", message),
    };
    serde_json::json!({ "ok": false, "code": code, "message": text })
}

/// A bootstrap report as JSON text, the shape the script side parses.
#[cfg(not(target_arch = "wasm32"))]
fn json_of(report: serde_json::Value) -> String {
    serde_json::to_string(&report).unwrap_or_else(|_| "{}".to_owned())
}

/// The one failure this boundary can add: the task that was supposed to do the
/// waiting went away. Everything else is reported by `nexo-core`'s own payload.
#[cfg(not(target_arch = "wasm32"))]
fn error_payload(code: &str, message: &str) -> serde_json::Value {
    serde_json::json!({ "ok": false, "code": code, "message": message })
}


/* --------------------------------------------------- which transport? ---- */

/* A desktop window starts a daemon here and reaches other machines with `ssh`.
 * A phone does neither: it has no daemon of its own and no `ssh` to start, so
 * `nexo-core::remote_ssh` talks SSH inside this process. The class shapes above
 * stay the same; only these calls change. */

/// Whether this device runs a daemon of its own.
#[cfg(any(target_os = "ios", target_os = "android"))]
pub const LOCAL_DAEMON: bool = false;
#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub const LOCAL_DAEMON: bool = true;

/// A path in an error payload, for a device that has no local daemon.
#[cfg(any(target_os = "ios", target_os = "android"))]
fn no_local_daemon() -> serde_json::Value {
    error_payload(
        "NO_LOCAL_DAEMON",
        "This device controls other machines; it does not run a daemon of its own.",
    )
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_hosts() -> String {
    let hosts: Vec<serde_json::Value> = nexo_core::remote::read_ssh_hosts()
        .into_iter()
        .map(|host| {
            serde_json::json!({
                "alias": host.alias,
                "aliases": host.aliases,
                "hostname": host.hostname,
                "user": host.user,
            })
        })
        .collect();
    serde_json::to_string(&hosts).unwrap_or_else(|_| "[]".to_owned())
}

/// A phone has no ssh config: the sheet asks for an account instead.
#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_hosts() -> String {
    "[]".to_owned()
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_list() -> serde_json::Value {
    nexo_core::remote::list_environments()
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn merge_http_environments(mut ssh: serde_json::Value) -> serde_json::Value {
    if ssh.get("ok").and_then(serde_json::Value::as_bool) != Some(true) {
        return ssh;
    }
    let mut rows: Vec<serde_json::Value> = Vec::new();
    if let Some(items) = ssh.get("environments").and_then(serde_json::Value::as_array) {
        for item in items {
            let mut row = item.clone();
            if let Some(obj) = row.as_object_mut() {
                obj.entry("transport".to_owned())
                    .or_insert_with(|| serde_json::json!("ssh"));
            }
            rows.push(row);
        }
    }
    match nexo_core::remote_http::list_account_rows() {
        Ok(http_rows) => rows.extend(http_rows),
        Err(message) => return error_payload("ENVIRONMENTS_UNREADABLE", &message),
    }
    if let Some(obj) = ssh.as_object_mut() {
        obj.insert("environments".to_owned(), serde_json::Value::Array(rows));
    }
    ssh
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_list() -> serde_json::Value {
    merge_http_environments(nexo_core::remote_ssh::list_environments())
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_add(target: &str) -> serde_json::Value {
    nexo_core::remote::add_and_list(target)
}

/// A device without an ssh config cannot use an ssh-config name; its sheet sends
/// a whole account, and this path says so rather than saving a name that could
/// never connect.
#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_add(_target: &str) -> serde_json::Value {
    error_payload(
        "ACCOUNT_REQUIRED",
        "Add a machine with its host, user and password or key.",
    )
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_save_account(_previous: &str, _account: &str) -> serde_json::Value {
    error_payload(
        "ACCOUNTS_UNSUPPORTED",
        "This machine adds environments with its ssh config.",
    )
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_save_account(previous: &str, account: &str) -> serde_json::Value {
    merge_http_environments(nexo_core::remote_ssh::save_and_list(previous, account))
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_forget_host_key(_target: &str) -> serde_json::Value {
    error_payload(
        "ACCOUNTS_UNSUPPORTED",
        "This machine adds environments with its ssh config.",
    )
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_forget_host_key(target: &str) -> serde_json::Value {
    merge_http_environments(nexo_core::remote_ssh::forget_host_key_and_list(target))
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_keys() -> serde_json::Value {
    error_payload(
        "ACCOUNTS_UNSUPPORTED",
        "This machine reads its keys from its ssh config.",
    )
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_keys() -> serde_json::Value {
    nexo_core::ssh_keys::list_keys()
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_add_key(_key: &str) -> serde_json::Value {
    error_payload(
        "ACCOUNTS_UNSUPPORTED",
        "This machine reads its keys from its ssh config.",
    )
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_add_key(key: &str) -> serde_json::Value {
    nexo_core::ssh_keys::add_and_list(key)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_remove_key(_id: &str) -> serde_json::Value {
    error_payload(
        "ACCOUNTS_UNSUPPORTED",
        "This machine reads its keys from its ssh config.",
    )
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_remove_key(id: &str) -> serde_json::Value {
    nexo_core::remote_ssh::remove_key_and_list(id)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_rename_key(_id: &str, _name: &str) -> serde_json::Value {
    error_payload(
        "ACCOUNTS_UNSUPPORTED",
        "This machine reads its keys from its ssh config.",
    )
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_rename_key(id: &str, name: &str) -> serde_json::Value {
    nexo_core::ssh_keys::rename_and_list(id, name)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_remove(target: &str) -> serde_json::Value {
    nexo_core::remote::remove_and_list(target)
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_remove(target: &str) -> serde_json::Value {
    if nexo_core::remote_http::is_proxy_target(target) {
        if let Err(message) = nexo_core::remote_http::remove(target) {
            return error_payload("ENVIRONMENT_REFUSED", &message);
        }
        return environment_list();
    }
    match nexo_core::remote_ssh::remove_and_list(target) {
        answer if answer.get("ok").and_then(serde_json::Value::as_bool) == Some(true) => environment_list(),
        other => other,
    }
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_discover_lan(_timeout_ms: u32) -> serde_json::Value {
    error_payload("UNSUPPORTED", "LAN discovery is used by mobile devices.")
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_discover_lan(timeout_ms: u32) -> serde_json::Value {
    nexo_core::remote_http::discover_json(timeout_ms)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_pair_http(_host: &str, _port: u32, _code: &str, _name: &str) -> Result<serde_json::Value, String> {
    Err("UNSUPPORTED: LAN pairing is used by mobile devices.".to_owned())
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_pair_http(host: &str, port: u32, code: &str, name: &str) -> Result<serde_json::Value, String> {
    let port = u16::try_from(port).map_err(|_| "PORT_INVALID: enter a valid port number".to_owned())?;
    let device_name = if cfg!(target_os = "android") { "Nexo Android" } else { "Nexo iOS" };
    let paired = nexo_core::remote_http::pair(host, port, code, name, device_name)?;
    let target = paired.get("target").and_then(serde_json::Value::as_str).unwrap_or_default();
    let mut answer = environment_list();
    if let Some(obj) = answer.as_object_mut() {
        obj.insert("target".to_owned(), serde_json::json!(target));
    }
    Ok(answer)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_pair_relay(_relay_url: &str, _code: &str, _name: &str) -> Result<serde_json::Value, String> {
    Err("UNSUPPORTED: relay pairing is used by mobile devices.".to_owned())
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_pair_relay(relay_url: &str, code: &str, name: &str) -> Result<serde_json::Value, String> {
    let paired = nexo_core::remote_http::pair_relay(relay_url, code, name)?;
    let target = paired.get("target").and_then(serde_json::Value::as_str).unwrap_or_default();
    let mut answer = environment_list();
    if let Some(obj) = answer.as_object_mut() {
        obj.insert("target".to_owned(), serde_json::json!(target));
    }
    Ok(answer)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_ensure(
    target: &str,
    version: &str,
    progress: &dyn Fn(nexo_core::remote::PrepareStage),
) -> Result<(String, Option<String>), String> {
    nexo_core::remote::ensure_with_progress(target, version, progress)
        .map(|endpoint| (endpoint.to_string(), nexo_core::remote::working_directory(target)))
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_ensure(
    target: &str,
    version: &str,
    progress: &dyn Fn(nexo_core::remote::PrepareStage),
) -> Result<(String, Option<String>), String> {
    if nexo_core::remote_http::is_proxy_target(target) {
        progress(nexo_core::remote::PrepareStage::Connecting);
        return nexo_core::remote_http::ensure(target)
            .map(|endpoint| (endpoint.to_string(), nexo_core::remote_http::working_directory(target)));
    }
    nexo_core::remote_ssh::ensure_with_progress(target, version, progress)
        .map(|endpoint| (endpoint.to_string(), nexo_core::remote_ssh::working_directory(target)))
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_ticket(target: &str, version: &str) -> Result<serde_json::Value, String> {
    nexo_core::remote::ticket(target, version)
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_ticket(target: &str, version: &str) -> Result<serde_json::Value, String> {
    if nexo_core::remote_http::is_proxy_target(target) {
        return nexo_core::remote_http::ticket(target);
    }
    nexo_core::remote_ssh::ticket(target, version)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_disconnect(target: &str) {
    nexo_core::remote::disconnect(target);
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_disconnect(target: &str) {
    if nexo_core::remote_http::is_proxy_target(target) {
        nexo_core::remote_http::disconnect(target);
        return;
    }
    nexo_core::remote_ssh::disconnect(target);
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn environment_disconnect_all() {
    nexo_core::remote::disconnect_all();
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn environment_disconnect_all() {
    nexo_core::remote_ssh::disconnect_all();
    nexo_core::remote_http::disconnect_all();
}

/* ------------------------------------------------------ web placeholders ---- */

/// Browser preview placeholder. A browser cannot start a local process.
#[cfg(target_arch = "wasm32")]
#[class]
pub struct Bootstrap;

#[cfg(target_arch = "wasm32")]
#[class]
pub struct RemoteEnvironments;

#[cfg(target_arch = "wasm32")]
#[class]
impl RemoteEnvironments {
    pub fn new() -> Self {
        Self
    }

    pub fn hosts(&mut self) -> String {
        "[]".to_owned()
    }

    pub fn list(&mut self) -> String {
        "{\"ok\":false,\"code\":\"UNSUPPORTED\",\"message\":\"Remote environments need the desktop host.\"}".to_owned()
    }

    pub fn add(&mut self, _target: String) -> String {
        self.list()
    }

    pub fn save_account(&mut self, _previous: String, _account: String) -> String {
        self.list()
    }

    pub fn forget_host_key(&mut self, _target: String) -> String {
        self.list()
    }

    pub fn keys(&mut self) -> String {
        "{\"ok\":false,\"code\":\"UNSUPPORTED\",\"message\":\"Keys need the desktop host.\"}".to_owned()
    }

    pub fn add_key(&mut self, _key: String) -> String {
        self.keys()
    }

    pub fn rename_key(&mut self, _id: String, _name: String) -> String {
        self.keys()
    }

    pub fn remove_key(&mut self, _id: String) -> String {
        self.keys()
    }

    pub fn remove(&mut self, _target: String) -> String {
        self.list()
    }

    pub async fn discover_lan(this: Instance<Self>, _timeout_ms: Option<u32>) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\",\"message\":\"LAN discovery needs a native host.\"}".to_owned()
    }

    pub async fn pair_http(
        this: Instance<Self>,
        _host: String,
        _port: u32,
        _code: String,
        _name: String,
    ) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\",\"message\":\"LAN pairing needs a native host.\"}".to_owned()
    }

    pub async fn pair_relay(
        this: Instance<Self>,
        _relay_url: String,
        _code: String,
        _name: String,
    ) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\",\"message\":\"Relay pairing needs a native host.\"}".to_owned()
    }

    pub async fn ensure(
        this: Instance<Self>,
        _target: String,
        #[args(stage)] _on_stage: Option<Callback<String>>,
    ) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\",\"message\":\"Remote environments need the desktop host.\"}".to_owned()
    }

    pub async fn ticket(this: Instance<Self>, _target: String) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\",\"message\":\"Remote environments need the desktop host.\"}".to_owned()
    }

    pub fn disconnect(&mut self, _target: String) -> String {
        String::new()
    }

    pub fn disconnect_all(&mut self) -> String {
        String::new()
    }
}

#[cfg(target_arch = "wasm32")]
#[class]
impl Bootstrap {
    pub fn new() -> Self {
        Self {}
    }

    pub fn paths(&mut self) -> String {
        "{}".to_owned()
    }

    pub fn probe(&mut self) -> String {
        "{\"ok\":true,\"live\":false,\"reason\":\"NOT_RUNNING\"}".to_owned()
    }

    pub async fn ensure(this: Instance<Self>) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\",\"message\":\"The daemon is only available in the desktop host.\"}".to_owned()
    }

    pub async fn ticket(this: Instance<Self>) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub fn stop(&mut self) -> String {
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub async fn lan_status(this: Instance<Self>) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub async fn lan_set_enabled(this: Instance<Self>, _enabled: bool) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub async fn lan_create_pairing_code(this: Instance<Self>) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub async fn lan_revoke_client(this: Instance<Self>, _client_id: String) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub async fn relay_status(this: Instance<Self>) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub async fn relay_configure(this: Instance<Self>, _request: String) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub async fn relay_import_alma(this: Instance<Self>) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub fn pairing_qr(&mut self, _link: String, _max_px: u32) -> String {
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub async fn open_path(this: Instance<Self>, _path: String) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }

    pub async fn reveal_path(this: Instance<Self>, _path: String) -> String {
        let _ = this;
        "{\"ok\":false,\"code\":\"UNSUPPORTED\"}".to_owned()
    }
}
