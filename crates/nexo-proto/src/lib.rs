//! The nexo daemon protocol, version 1.
//!
//! This crate is the contract between the GUI and the daemon: the identities each
//! side mints, the frames that cross the wire, the events a subscription replays,
//! and the limits both sides enforce. It knows nothing about nsh, SQLite or Pi —
//! the daemon implements it and the app consumes it, and both compile against the
//! same definitions here.
//!
//! Three rules hold everywhere in this crate, because they are the ones a reader
//! cannot recover from a single type:
//!
//! * **Every number that counts (`seq`, cursors) is a JSON-safe integer.** Rust
//!   refuses to build or encode one past [`MAX_SAFE_SEQ`]; the TypeScript side
//!   refuses to accept one that is not a non-negative safe integer. A `u64` is
//!   never handed to JavaScript unchecked.
//! * **Optional fields are explicit `null`, never absent.** Nothing on the wire
//!   depends on the difference between `null` and a missing key, which keeps the
//!   generated TypeScript types and the hand-written guards in agreement.
//! * **Unknown fields are ignored, unknown variants are not.** A newer daemon can
//!   add a field to an entity without breaking an older GUI; a frame or event of a
//!   kind this version does not know is refused, never skipped. A client that
//!   cannot name the kind it was sent has stopped understanding the stream, and
//!   guessing would render a thread that does not exist.

/// The protocol version this crate describes.
pub const PROTOCOL_VERSION: u32 = 2;
/// The oldest protocol the daemon still serves. A client outside this range is
/// refused with a version frame rather than a broken stream.
pub const MIN_SUPPORTED_PROTOCOL: u32 = 2;

/// The largest integer JSON carries without loss: `2^53 - 1`, the biggest safe
/// integer in JavaScript. Every sequence number must stay at or below it.
pub const MAX_SAFE_SEQ: u64 = 9_007_199_254_740_991;

/// The largest frame either side accepts. The daemon refuses to send a bigger one
/// and the client refuses to read one; nothing is truncated. T5 has to confirm
/// this against the limit nsh's WebSocket client actually enforces.
pub const MAX_FRAME_BYTES: usize = 8 * 1024 * 1024;

/// How much of a page's payload is spent on entities, leaving room inside
/// [`MAX_FRAME_BYTES`] for the envelope.
pub const MAX_PAGE_BYTES: usize = 6 * 1024 * 1024;

/// How many images one prompt may carry, and how many decoded bytes they may
/// add up to. Base64 spends four bytes on every three, so a prompt at this limit
/// leaves room inside [`MAX_FRAME_BYTES`] for its text and the envelope; a prompt
/// over it would be refused by the socket after the client had already read the
/// files. The GUI's `composerImages` mirrors these two numbers so a paste that
/// cannot be sent is refused before the round trip; this is the copy that decides.
pub const MAX_PROMPT_IMAGES: usize = 8;
pub const MAX_PROMPT_IMAGE_BYTES: usize = 4 * 1024 * 1024;

/// How many files one prompt may carry, and the decoded bytes images and files
/// may add up to together. Files are sent inline beside the prompt, so the two
/// share the frame budget instead of each owning a full one.
pub const MAX_PROMPT_FILES: usize = 8;
pub const MAX_PROMPT_FILE_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_PROMPT_ATTACHMENT_BYTES: usize = 4 * 1024 * 1024;

/// How many entities one page carries at most.
pub const MAX_PAGE_ITEMS: usize = 200;

/// How much of a transcript the snapshot behind an open thread carries.
///
/// A page may hold [`MAX_PAGE_ITEMS`] rows and [`MAX_PAGE_BYTES`] of payload, but
/// that is the ceiling a client that asks for history is allowed, not what opening
/// a thread should cost. A window shows one screen, and pages backwards from it
/// with `threads.messages`; asking for the ceiling made every open pay for a page
/// the screen never draws — on a thread whose tool calls carry screenshots, the
/// whole 6 MiB, in the frame that gates the first paint.
pub const OPENING_TRANSCRIPT_ITEMS: usize = 40;
pub const OPENING_TRANSCRIPT_BYTES: usize = 1024 * 1024;

/// Maximum relevant events scanned for a scoped resume. Gaps caused by other
/// subscriptions do not count; over-budget recovery becomes a fresh snapshot.
pub const RESUME_MAX_GAP: u64 = 1_000;

/// The byte budget for one resume replay, for the same reason.
pub const REPLAY_PAYLOAD_BUDGET: usize = 8 * 1024 * 1024;

/// How long a live update may sit in the coalescing window before it is sent.
///
/// The window exists for a burst of text deltas against one row, which arrive
/// faster than any write could keep up with. A status change is not such a burst
/// and never joins one, so it leaves on the same pass it arrived on — see the
/// coalescer's `coalescible` rule.
pub const COALESCE_WINDOW_MS: u64 = 50;

/// How many updates one subscription may hold waiting for that window.
pub const MAX_PENDING_UPDATES: usize = 512;

/// The largest live transcript one subscription keeps before it stops extending.
pub const LIVE_STREAM_MAX_ITEMS: usize = 1_000;

/// The byte ceiling for that same live stream.
pub const LIVE_STREAM_MAX_BYTES: usize = 8 * 1024 * 1024;

/// How long a one-time WebSocket ticket stays valid.
pub const TICKET_TTL_SECONDS: u64 = 30;

/// The project a thread belongs to when nobody named one.
///
/// This is in the protocol rather than in each side because it is a rule about
/// what a row means, not a local default: a GUI that creates a thread without a
/// project and a daemon that fills one in must agree which project the sidebar
/// groups it under, or the same app shows two projects whose names differ only by
/// which side wrote the row first.
pub const DEFAULT_PROJECT_ID: &str = "nexo";

/// Days of inactivity after which the daemon settles a thread by itself.
///
/// The sidebar is a to-do list: a thread nobody has touched is not something they
/// are working on. Only the daemon runs this check — a thread has to settle the
/// same whether or not a window is looking at it, and two windows must not
/// disagree about what is on the shelf — but a client that filters or explains the
/// shelf reads the same threshold.
pub const AUTO_SETTLE_AFTER_DAYS: i64 = 3;

pub mod entities;
pub mod envelope;
pub mod error;
pub mod events;
pub mod export;
pub mod fixtures;
pub mod message_search;
pub mod methods;
pub mod pages;
pub mod project_scripts;
pub mod receipt;
pub mod seq;
pub mod subscribe;

pub use error::{Error, ErrorCode};
pub use seq::Seq;
