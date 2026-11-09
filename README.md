# Nexo

A dark, T3 Code-inspired coding-agent UI built with NSH TSX and Tailwind classes. Pi runs as a local subprocess in RPC mode (`pi --mode rpc`); the Rust crate reads and writes Pi's JSONL protocol and exposes a small session class to TSX.

## Requirements

- NSH CLI 0.4 or newer
- Node.js 22.19 or newer for the Pi CLI
- Pi coding agent installed and authenticated on this machine

Install Pi and sign in once:

```sh
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
pi
```

Then run `/login` in Pi. Start the app from this workspace so Pi uses it as its working directory:

```sh
nsh run
```

If `pi` is not on the app's `PATH`, set `PI_BINARY` to the full executable path before launching `nsh run`.

## Session state

The sidebar does not read Pi's event stream directly. `src/threads.ts` keeps three
separate things, modelled on how T3 Code drives its sidebar:

- **A durable, sequenced event log** (`Storage` key `nexo.threads.log.v1`). The Rust
  reader thread stamps every Pi event with a per-process `epoch` and `seq`; the app
  appends each event to the log with its own monotonic sequence before applying it.
- **A projection snapshot plus a cursor** (`nexo.threads.snapshot.v1`): the thread
  shells, their transcripts, the active thread, and the sequence of the last event
  folded in. Loading is *snapshot at N, then apply log events with seq > N*, so a
  replay is a no-op and a crash between the two writes loses nothing.
- **Derived sidebar state.** `working` is computed — a run is active, or ended less
  than `WORKING_EXIT_GRACE_MS` ago, and the thread is not blocked on the user — while
  `settled` is an explicit override with a timestamp (`settledOverride` / `settledAt`),
  applied by hand or by `applyAutoSettle` after `AUTO_SETTLE_AFTER_DAYS` of inactivity.
  Threads that are neither land in `active`.

A thread shell carries what a row needs and nothing more: title, project, branch,
Pi's `sessionId`/`sessionFile`, run status and timestamps, `pendingRuntimeRequest`,
the last visible message, item count, and the pin/settle fields. Opening a row resumes
the real Pi session with `switch_session` and re-reads it with `get_messages`. On load,
a thread whose run was still active is marked `interrupted` — a run cannot outlive the
process that ran it.

## Current scope

The chat composer streams Pi text responses and supports new sessions, resume, naming
(`set_session_name`), and abort. Pi's configured model is displayed from `get_state`.
Not wired yet: replies to Pi extension dialogs (`select` / `confirm` / `input` / `editor`
are recognised as blocking and shown, not answered), model and thinking-level switching,
project actions, and a Pinned section (the store tracks `pinnedAt`; the list does not
render it).
