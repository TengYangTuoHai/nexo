//! The nexo daemon: one process that owns the Pi processes, the store and the
//! subscriptions, and is reachable by more than one window.
//!
//! The crate is a binary, but the modules are a library so the integration tests
//! can start a real daemon on a loopback port and talk to it over a real
//! WebSocket. Nothing here is meant to be embedded by the GUI: the GUI speaks the
//! protocol, not these types.
//!
//! Layers, outermost first:
//!
//! * [`instance`] — the file lock that makes it one daemon per state directory,
//!   the token, the descriptor.
//! * [`httpd`] — readiness and ticket issuance over HTTP, and the upgrade.
//! * [`ws`] — RFC 6455 framing.
//! * [`session`] — one connection: handshake, method table, subscriptions, and a
//!   bounded way out for a slow client.
//! * [`hub`] — fan-out from a commit to the subscriptions that care.
//! * [`serve`] — start and stop the whole thing; what the binary and the tests use.
//! * [`tickets`] — the one-time credentials the socket handshake presents.
//!
//! The business rules are not here. They live in `nexo-service`, which this crate
//! calls synchronously; the daemon's job is transport, ordering and backpressure.

pub mod config;
pub mod control;
pub mod hub;
pub mod httpd;
pub mod instance;
pub mod lan;
pub mod pairing;
pub mod relay;
pub mod serve;
pub mod session;
pub mod tickets;
pub mod ws;

/// What the daemon advertises in `welcome.capabilities`.
///
/// A capability is a promise about behaviour, not a feature flag: a client that
/// does not know a name simply does not rely on it.
pub const CAPABILITIES: &[&str] = &[
    "snapshot",
    "resume",
    "coalesce",
    "commandReceipts",
    "submissionProgress",
    "agentCatalog",
    "pagedTranscript",
    "projectBrowse",
    "projectRepository",
    "workspaceChanges",
    "workspaceFiles",
    "imageFiles",
    "readFiles",
    "projectScripts",
    "messageSearch",
    "gitDelivery",
    "terminal",
    "usageHistory",
    "agentSettings",
];
