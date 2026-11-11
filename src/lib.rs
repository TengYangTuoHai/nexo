//! The app's native boundary: nsh classes over `nexo-core`.
//!
//! Everything here is marshalling. The behaviour lives in `crates/nexo-core`
//! (`pi`, `workspace`, `bootstrap`), which does not know nsh exists. These
//! bindings keep the shapes the TSX side already parses: a command returns an
//! empty string on success or a readable error, and a batch of events or a
//! description returns JSON.

use nsh_core::prelude::*;

mod project_folders;
use project_folders::ProjectFolders;

#[native_module("nexo/native")]
fn native(registry: &mut Registry) {
    registry.class::<Bootstrap>();
    registry.class::<ProjectFolders>();
}

/// The local daemon's bootstrap: find it, start it if it is not running, and
/// trade its token for a WebSocket ticket.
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
        Self {}
    }

    /// Where the state directory and the helper binary would be, and the checkout
    /// this app was launched in, as JSON. The last of those is the project a thread
    /// belongs to unless its row says otherwise; the script side has no other way
    /// to learn it.
    pub fn paths(&mut self) -> String {
        serde_json::to_string(&nexo_core::bootstrap::Bootstrap::new().paths())
            .unwrap_or_else(|_| "{}".to_owned())
    }

    /// Reports the daemon that is already running, without starting one.
    pub fn probe(&mut self) -> String {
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
        let report = blocking(|| nexo_core::bootstrap::Bootstrap::new().ensure()).await;
        json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the bootstrap task was cancelled")))
    }

    /// Trades the running daemon's token for a single-use WebSocket ticket, as
    /// JSON: `{ ok, endpoint, ticket, expiresInSeconds }`. The token itself never
    /// reaches the script side.
    ///
    /// A promise because it is a TCP round trip to the daemon, and a reconnect
    /// asks for a fresh ticket every time.
    pub async fn ticket(this: Instance<Self>) -> String {
        let _ = this;
        let report = blocking(|| nexo_core::bootstrap::Bootstrap::new().ticket()).await;
        json_of(report.unwrap_or_else(|_| error_payload("BLOCKED", "the bootstrap task was cancelled")))
    }

    /// Asks the running daemon to stop.
    ///
    /// A GUI does not stop the daemon — it may have another window open, and the
    /// daemon outlives all of them. This is the cleanup a test run uses.
    pub fn stop(&mut self) -> String {
        serde_json::to_string(&nexo_core::bootstrap::Bootstrap::new().stop())
            .unwrap_or_else(|_| "{}".to_owned())
    }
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

/* ------------------------------------------------------ web placeholders ---- */

/// Browser preview placeholder. A browser cannot start a local process.
#[cfg(target_arch = "wasm32")]
#[class]
pub struct Bootstrap;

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
}
