//! nexo's native side, without nsh.
//!
//! This crate owns the work the app's native classes used to inline: starting and
//! talking to a Pi RPC process, running git for managed worktrees, and finding or
//! starting the local daemon. It knows nothing about nsh — no classes, no
//! registry, no JS marshalling. The app crate (`src/lib.rs`) keeps the thin
//! `#[class]` bindings and the wasm placeholders, and is the only place that
//! turns these results into the strings the TSX side parses.
//!
//! T1 moved code; it did not change behaviour. Two known weaknesses are carried
//! over on purpose, each marked where it lives, and are fixed by the task that
//! owns them rather than here:
//!
//! * the event queue drops its oldest records past [`events::MAX_QUEUED_EVENTS`]
//!   instead of reporting loss (T3a/T5 replace this with a durable, sequenced store);
//! * a Pi process dies with the object that owns it, and its exit is reported as a
//!   synthetic `process_exit` record (T4 moves the process under the daemon).

/// Milliseconds since the epoch, the clock every nexo timestamp uses.
#[cfg(not(target_arch = "wasm32"))]
pub fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_millis() as f64)
        .unwrap_or(0.0)
}

// Everything below is native-only: the crate is empty on the web target, where the
// app keeps its placeholder classes instead.
#[cfg(not(target_arch = "wasm32"))]
pub mod agy;
#[cfg(not(target_arch = "wasm32"))]
pub mod bootstrap;
#[cfg(not(target_arch = "wasm32"))]
pub mod codec;
#[cfg(not(target_arch = "wasm32"))]
pub mod codex;
#[cfg(not(target_arch = "wasm32"))]
pub mod bridge;
// What an agent offers before a thread exists: the catalog a composer shows for a
// window that has not sent its first prompt yet.
#[cfg(not(target_arch = "wasm32"))]
pub mod catalog;
// What that catalog answered last, kept beside the daemon's store so a picker opens
// with rows rather than waiting for the agent to come up.
#[cfg(not(target_arch = "wasm32"))]
pub mod catalog_cache;
#[cfg(not(target_arch = "wasm32"))]
pub mod claude;
#[cfg(not(target_arch = "wasm32"))]
pub mod dshweb;
#[cfg(not(target_arch = "wasm32"))]
pub mod dialogs;
#[cfg(not(target_arch = "wasm32"))]
pub mod env;
#[cfg(not(target_arch = "wasm32"))]
pub mod ei;
#[cfg(not(target_arch = "wasm32"))]
pub mod events;
#[cfg(not(target_arch = "wasm32"))]
pub mod http;
#[cfg(not(target_arch = "wasm32"))]
pub(crate) mod host_pool;
#[cfg(not(target_arch = "wasm32"))]
pub mod omp;
#[cfg(not(target_arch = "wasm32"))]
pub mod pi_subagents;
#[cfg(not(target_arch = "wasm32"))]
pub mod records;
#[cfg(not(target_arch = "wasm32"))]
pub mod remote;
#[cfg(not(target_arch = "wasm32"))]
pub mod relay_url;
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
pub mod alma_relay;
// A phone has no ssh binary and no daemon of its own: the transport is an SSH
// client inside this process. It is compiled for the host as well, so its pure
// parts (accounts, validation) are tested by the same `cargo test`.
#[cfg(any(target_os = "ios", target_os = "android", test))]
pub mod remote_ssh;
// Direct LAN HTTP access for paired hosts (no SSH required), with mDNS discovery
// and a local loopback proxy so the token stays on this side of the boundary.
#[cfg(any(target_os = "ios", target_os = "android", test))]
pub mod remote_http;
// The named keys machines sign in with. Same reason: a phone saves them, and the
// host tests read and write them.
#[cfg(any(target_os = "ios", target_os = "android", test))]
pub mod ssh_keys;
#[cfg(not(target_arch = "wasm32"))]
pub mod pairing_qr;
#[cfg(not(target_arch = "wasm32"))]
pub mod private_file;
#[cfg(not(target_arch = "wasm32"))]
mod remote_release;
// Whether the daemon that answers is older than the one this app carries: the rule
// both the local daemon and the machines reached over SSH follow.
mod daemon_version;
pub mod runtime;
#[cfg(not(target_arch = "wasm32"))]
pub mod testkit;
// How a child process is stopped: the rule both agents' teardowns follow.
#[cfg(not(target_arch = "wasm32"))]
pub mod process;
#[cfg(not(target_arch = "wasm32"))]
pub mod platform;
#[cfg(not(target_arch = "wasm32"))]
pub mod project_scripts;
#[cfg(not(target_arch = "wasm32"))]
pub mod projection;
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
pub mod terminal;
#[cfg(not(target_arch = "wasm32"))]
pub mod wsclient;
#[cfg(not(target_arch = "wasm32"))]
pub mod workspace;
#[cfg(not(target_arch = "wasm32"))]
pub mod workspace_changes;
#[cfg(not(target_arch = "wasm32"))]
pub mod workspace_delivery;
#[cfg(not(target_arch = "wasm32"))]
pub mod workspace_files;
