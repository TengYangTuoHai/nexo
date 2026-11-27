# Agents

A thread runs one agent program. Which one is decided when the thread is created
and never changes, because the agents speak different transports and keep
different session identities — there is no conversation to carry across.

| Agent | Program | Transport | Session identity |
|---|---|---|---|
| Pi | `pi --mode rpc` | one JSON record per line over stdio, id-correlated | a session file |
| DeepSeek Harness | `dsh web --host 127.0.0.1 --port 0` | its browser API: unary HTTP calls plus one multiplexed WebSocket | a session id |
| OpenAI Codex | `codex app-server --listen stdio://` | JSON-RPC over stdio, one resident server | a thread id |
| Claude Code | `claude -p --input-format stream-json --output-format stream-json` | stream-json messages plus a `control_request`/`control_response` channel on the same stdio | a session id |
| omp | `omp --mode rpc` | Pi's line protocol, with its own word for the end of a turn | a session file |

`AgentKind` in `crates/nexo-proto/src/entities.rs` is the wire and store word
(`pi`, `dsh`, `codex`, `claude`, `omp`); the thread row carries it, and a row written before the
field existed reads as Pi because that was the only agent the older build could
start.

## Adding an agent

An agent is a `Transport` plus four answers. Everything above it — the runtime table,
the catalog cache, the picker, the fold, the store — is written against that shape, so
a new agent inherits it rather than reimplementing it. What a new one owes:

- `AgentKind` (`crates/nexo-proto/src/entities.rs`): the wire and store word, and its
  `from_stored` arm, so a row written by an older build still reads.
- A `Transport` (`crates/nexo-core/src/runtime.rs`): the generation stamped on its
  records, liveness, one request/answer pair, the record stream's shape, and a stop.
  `Bridge` is the per-thread Pi child; `DshSession` is the resident-server one to read
  when the agent serves many threads from one process; `ClaudeSession`
  (`crates/nexo-core/src/claude/`) is the per-thread one whose agent has a second
  protocol on the same pipe.
- One startup arm in `start_process`: what "open" means for it — spawn and confirm a
  session, or join a host and create one there. The runtime table starts it outside
  its lock, counts the start against the ceiling, and makes a second caller for the
  same thread wait for it.
- One live answer in `catalog_without_thread`: what it offers a thread that does not
  exist yet, as a `catalog_cache::Catalog`. Any successful answer is kept (one
  `agent-catalog-<agent>.json` beside the store) and served to a `cacheOnly` read
  without starting anything, so the picker opens with rows for every agent.
- `presets` in that `Catalog` only for an agent whose threads are composed. An agent
  with nothing to compose leaves it `None`, and its answer has no such field.
- A compaction record when the agent compacts its own context: the translator
  writes `{"type":"compaction","summary","items","tokensBefore"}` and the fold
  turns it into the system marker the transcript draws. An agent that speaks
  Pi's protocol instead gets the fold's `compaction_end` and `compactionSummary`
  handling for free. A marker with no summary is valid; the row says the
  summary is unavailable rather than inventing one.
- `crates/nexo-core/src/process.rs` is the stop the transports use — signal the group,
  wait a bounded grace, kill — so an agent that spawns children of its own, or ignores
  its stdin, needs nothing written for it.

## The Harness host

Unlike Pi, Harness is a resident server: `dsh web` serves many sessions and every
session names its own working directory, so **one process serves every thread**.
`crates/nexo-core/src/dshweb/host.rs` owns it:

1. it prints `dsh web: http://127.0.0.1:PORT/?token=…` once it is listening;
2. `GET /?token=…` trades that token for a `dsh-auth-*` cookie (`303`), which every
   later request presents;
3. `POST /api/<method>` takes one `client-request` envelope and answers
   `server-response`, `ok` or `error`;
4. `/api/remote.mux` carries every stream of every session as `item` frames tagged
   with the `streamId` this client minted.

The host runs under a small shell guardian, and the guardian is what makes a closed
pipe mean "no client left": the host does not read its stdin, so it would outlive a
daemon that died without cleanup. The guardian holds the daemon's pipe, gives the
host `/dev/null` instead, and signals the host when that pipe ends — including when
the operating system closes it because the daemon is gone. A stop signals the
process group and escalates to `SIGKILL` only if the guardian and the host both
ignore it. Hosts are pooled by binary (`host::acquire`) in one slot per program: a
start and a stop are ordered against each other, and a caller that arrives while a
boot is in flight waits for that boot instead of starting a second host — two over
one Harness session store is the race the slot prevents.

Asking an agent what it can run costs a process for every agent this build has, so the
composer starts the read when its thread or draft is ready rather than when the picker
is pressed. A draft reads every agent's cache and its remembered agent's live catalog;
the other live probes wait for the picker, so they do not compete with the prompt that
creates the thread. The daemon keeps what the agent last offered (`catalog_cache`, one
`agent-catalog-<agent>.json` beside the store) and answers a `cacheOnly` read from it
without starting anything; the live read replaces those rows, and is the only thing that
writes them. A read
that failed or answered nothing leaves the file alone, so a broken install cannot
shrink a picker, and the record names the program that wrote it — a daemon pointed at
another binary reads no cache at all. An agent added later answers one live read in
`catalog_without_thread` and inherits the rest: the file, the cache-only answer and
the picker are the same for all of them.

The two clients underneath are hand-written for the same reason the daemon's
WebSocket server is: no runtime crate is pulled in. `crates/nexo-core/src/wsclient.rs`
is the client half of the handshake, `crates/nexo-core/src/http.rs` is the HTTP/1.1
client, and both share `crates/nexo-core/src/codec.rs` with the daemon's server.

## The Codex app server

Codex is resident like the harness, but its wire is JSON-RPC over one object per
line. `crates/nexo-core/src/codex/host.rs` owns the process: one app server per
resolved program for the daemon's whole life, booted by `initialize`, shared by
every thread and by the model catalog. The pool is stronger than the harness's on
purpose — Codex's first turn loads the user's MCP servers and hooks, so a host that
stopped whenever a picker closed would pay that cost again on the next thread.

- **Answers are matched by id**, registered before the write. A late answer for a
  request nobody waits for is dropped, never handed to the next caller.
- **Frames are routed by thread.** Notifications and server requests name a
  `threadId`; a request for a thread no session owns is answered (a refusal) rather
  than left blocking the server.
- **The reader never waits.** It is the only thread that can deliver a response, so
  approvals are answered with a write and queued turns are started by the session's
  own worker thread.
- **A dead host closes every session**, and the next `acquire` boots a replacement.

A thread is `thread/start` (with its own `cwd`) or `thread/resume` by the stored
thread id; `excludeTurns` keeps the daemon from receiving history it already has.
`thread/unsubscribe` is sent when a session retires; the host remains up.

Translation lives in `codex/translate.rs` and speaks the same record vocabulary as
the other agents. Two details are Codex's:

- **Tool calls are items, not message content.** The fold's assistant `message_end`
  takes its content from the record, so the translator accumulates a reasoning
  item and the calls it asked for as one step. A new reasoning item or the reply
  closes that step, which keeps each Think row attached to its own calls instead
  of collapsing a turn's chains into one block. The reply is its own row after
  the step it followed.
- **Reasoning may arrive only when an item completes.** The translator reads a
  completed reasoning item's `summary` and `content` as a thinking step, and the
  fold carries streamed thinking blocks into a final message that omits them.
  A host that streams a thought but drops it from its own final message still
  leaves a Think row behind. The reasoning item's own start and completion are
  the block boundaries: they arrive as `thinking_start` / `thinking_end` records,
  and `thinking_end`'s content replaces the deltas the draft accumulated.
- **The queue is the session's.** App-server 0.169 has no client-facing queue
  methods, so a prompt sent while a turn runs is held by `CodexSession` and started
  when the turn completes. `queue_update` is the same event the composer already
  reads; a queue is lost with the process, exactly as Pi's is.

Work modes pair a sandbox with an approval policy, and `codex/translate.rs`'s
`sandbox_for` is the one place that mapping lives:

| Mode | Sandbox | Approval |
|---|---|---|
| `read-only` | `read-only` | `never` |
| `workspace-write` (default) | `workspace-write` | `on-request` |
| `danger-full-access` | `danger-full-access` | `never` |

`read-only` never asks on purpose: an approval-capable read-only mode can be
approved into writing. Work modes can be changed while the thread is idle; an
active turn keeps its current mode until it ends. `turn/start` carries
`sandboxPolicy` and `approvalPolicy`; model and effort choices also travel with
the next turn.

An approval request becomes the same `select` dialog the harness uses (`Allow once`
/ `Deny`); the answer is returned in the shape the method that asked expects,
including the legacy `execCommandApproval` / `applyPatchApproval` envelope.
`requestUserInput` is shown when it is one question with options and refused with a
`bridge_error` otherwise, because the composer has no form for several at once.

The verified protocol is `codex-cli 0.169.0`. app-server is experimental, so the
translator ignores notifications and fields it does not know instead of failing a
thread over them.

What this integration does not have yet: continuing an existing Codex thread from
the new-thread picker, forking one from the sidebar, a Codex settings page (login
is `codex login` outside Nexo), slash commands (the app-server advertises no list),
and background jobs (there is no roster to read).

The protocol translation and the host's framing are covered by unit tests beside
the code, and the transport end to end by `crates/nexo-core/tests/codex.rs` over
`tests/support/fake-codex`. The window is covered by `tests/codex-ui.test.tsx`, run through
`scripts/test.sh` with `CODEX_BINARY` pointing at the same fake.

## The Claude Code process

Claude Code is a per-thread child like Pi, but it has two protocols on one stdio.
The launch is `claude -p --verbose --input-format stream-json --output-format
stream-json --include-partial-messages --replay-user-messages
--permission-prompt-tool stdio --permission-mode <mode>`; the mode is the thread's
work mode, spelled `manual` on the flag for the canonical `default`. The process
stays up across turns, and closing its stdin ends its session.

`crates/nexo-core/src/claude/` owns:

1. the `initialize` control request, sent at startup. Its answer is the model
   catalog (`value`, `displayName`, `supportedEffortLevels`) and the slash commands;
   a process that cannot answer it is refused rather than left half-open;
2. `control_request` / `control_response` correlation by id, for `set_model`,
   `set_permission_mode`, `apply_flag_settings`, `rename_session` and `interrupt`;
3. `can_use_tool`: the CLI's ask becomes an `extension_ui_request` dialog, and the
   daemon's answer becomes a control response. An allow hands back the same
   `updatedInput` the CLI sent, which its channel requires;
4. the record stream: the reader stamps and translates every stdout line, and
   `crate::process` stops the process group on teardown.

A catalog probe starts the same process but with `--no-session-persistence`: it
asks one question and must leave no conversation in the person's own store.

The CLI keeps its prompt queue and its transcript, so `clear_queue`, `get_messages`,
`new_session`, `switch_session`, `fork_session` and the job calls are refused with
the CLI's own limit as the reason. A prompt sent while a turn is running is queued
by the CLI for the next turn — it has no mid-turn steer, so `pi.steer` travels the
same way — and its replay is the row it gets. A resumed thread passes the session id
on its row as `--resume`.

## The omp process

omp is a fork of Pi, and its RPC mode speaks Pi's line protocol: the same
`get_state`/`switch_session` handshake over a session file, the same
`get_available_models`, `set_model` and `set_thinking_level`, the same
`message_update`/`message_end`/`tool_execution_*` records, and the same
`queue_update` with `steering` and `followUp` lists. The transport is
`crates/nexo-core/src/omp/`, and it is deliberately thin — it exists for the parts
that are omp's, not for a second copy of Pi's:

- **A turn ends with `session_settled`.** Pi ends one with `agent_settled`, and the
  fold settles on that record. The translation is one function, applied by the
  bridge to every record it reads (`BridgeConfig::translate`), so the vocabulary the
  fold sees stays one. Without it a thread would sit "running" with nothing left to
  read.
- **The queue is removed one prompt at a time.** omp has no `clear_queue`; it
  answers `remove_queued_message` by queue-chip text and queue name. `clear_queue`
  is answered from `get_state` plus one removal per entry, which keeps the daemon's
  clear-and-re-send rewrite the same sequence for every agent.
- **The approval mode is a launch option.** omp takes `--approval-mode
  always-ask|always-ask-cached|write|yolo`, reads it once when the process starts,
  and has no record that changes it. A thread's `work_mode` is one of those ids, and
  a change on an idle thread retires the process so the next start uses the new mode;
  a thread with a turn in flight is refused. The mode is also what turns an
  approval into a dialog: omp asks with `extension_ui_request`/`select` and the
  daemon's Allow / Deny answer goes back as `extension_ui_response`.

omp's model rows declare thinking as `thinking.efforts`, which
`crates/nexo-core/src/catalog.rs` flattens into the picker's `levels` with `off`
first — the same independent-probe path as Pi, with `omp` as the program.

What this integration does not have: continuing or forking a stored omp
conversation from the new-thread picker, and background jobs. omp 18.22.0 also
never answers its own `new_session` RPC once a session is persisted, so
`pi.newSession` reaches that limit; the window does not use that command.

## One record vocabulary

`crates/nexo-core/src/projection/` folds one dialect of records — `message_update`,
`message_end`, `tool_execution_start`, `tool_execution_end`, `agent_start`,
`agent_settled`, `agent_failed`, `extension_ui_request`, `process_exit`,
`bridge_error`, plus the `response` records a command's answer travels in. A
`message_update` carries a `text_delta` / `thinking_delta` for the stream, and a
thinking block boundary: `thinking_start` opens the next block and
`thinking_end` replaces the deltas the draft accumulated with the block's own
content. Each of those carries the host's own `contentIndex` for the block it
belongs to; a delta for a different block seals the one being written.
`thinking_level_changed` — the agent choosing a level itself — moves the
row's level directly, so the composer and the mobile shell follow the agent
instead of the last `get_state`. On Pi (and omp) the CLI emits it natively;
the Claude, Codex and harness sessions emit it after their own `set_effort`
succeeds, the same way they emit the `response` records for a session change. Pi's own
RPC speaks it directly; omp speaks the same one with `session_settled` where Pi says
`agent_settled`, and its transport translates that one word. Harness does not, so
`crates/nexo-core/src/dshweb/translate.rs` translates its journals:

| Harness | The daemon's record |
|---|---|
| `turn/start` · `turn/end` (`completed` / `max-tokens` / other) | `agent_start` · `agent_settled` / `agent_failed` |
| `assistant-stream` chunks (`text-delta`, `reasoning-delta`) | `message_update` with `text_delta` / `thinking_delta` |
| `assistant-stream` chunks (`block-start` / `block-end`, reasoning) | `message_update` with `thinking_start` / `thinking_end` |
| `assistant/message` (durable, with text / reasoning / tool-call blocks) | `message_end` |
| `tool/call` · `tool/result` | `tool_execution_start` · `tool_execution_end` |
| `session/title` | a `get_state` answer carrying `sessionName` |
| `waterfall` `approval/request` | `extension_ui_request` (a `select` dialog) |
| host closed | `process_exit` |

A committed `assistant/message` closes the row the deltas opened; its text is not
re-sent as deltas, and a step that said nothing but called a tool still produces a
row. The opening `snapshot`'s records are **dropped**: they are the host's copy of
the conversation, and this daemon owns one — replaying them would duplicate every
row of a resumed session.

Claude Code's messages are Anthropic's, so `crates/nexo-core/src/claude/translate.rs`
maps them as well:

| Claude Code | The daemon's record |
|---|---|
| `system/init` | a `get_state` answer carrying the session id, model and permission mode |
| `stream_event` `text_delta` / `thinking_delta` | `message_update` with `text_delta` / `thinking_delta` |
| `stream_event` `content_block_start` / `content_block_stop` (thinking) | `message_update` with `thinking_start` / `thinking_end` |
| `assistant` (text, thinking, `tool_use` blocks) | `message_end`, with calls as `toolCall` blocks |
| `user` `tool_result` blocks | `tool_execution_end` |
| a replayed `user` message (`isReplay`) | `message_end` role `user` — the row for a queued prompt |
| `result` (`success` / other) | `agent_settled` / `agent_failed`, plus `usage_update` |
| CLI closed | `process_exit` |

A subagent's output (`parent_tool_use_id` non-null) and the CLI's own `user`
notices (an interrupt marker) are not transcript rows. The first streamed message
of a turn opens the run; the `result` closes it. The `result` after an interrupt is
not reported: the daemon already cancelled that run.

The seam for every agent is the `Transport` trait in
`crates/nexo-core/src/runtime.rs`: epoch, liveness, ask, write, stop.

The epoch is not a label: `source_records` dedupes by `(epoch, epoch_seq)` and keeps
that key for the life of the state directory, so an epoch has to name one process
generation for good. Pi's carries the child's pid and start time; the harness's
carries its host's boot identity and the session's generation, because the
generation alone restarts at 1 with every daemon and a fresh daemon would otherwise
replay its first stream as duplicates of an older one — silently, since a duplicate
is skipped rather than rejected.

## Work mode

`ThreadShell.work_mode` is the thread's, written by `threads.setWorkMode` and stored
on its row. It is an **id the agent owns**, not a closed enum: `pi.availableWorkModes`
answers with the catalog that is real right now, and only those ids are accepted.
A new thread may also carry `initialWorkMode` on its first `threads.submit`; the daemon
checks it against that catalog and writes the row before opening the runtime, so the
first turn already runs under the chosen mode. An existing thread changes it only
through `threads.setWorkMode`.

| Agent | Catalog | Enforced by |
|---|---|---|
| Pi | T3 Code's `supervised`, `autoAcceptEdits`, `fullAccess` | nothing — Pi never asks before a tool |
| DeepSeek Harness | the host's `permissionPresets/catalog` (`read-only`, `workspace-write`, `danger-full-access` by default) | the host, which bundles a sandbox mode with an approval policy |
| Claude Code | its own `PermissionMode`: `default`, `acceptEdits`, `plan`, `dontAsk`, `auto`, `bypassPermissions` | the CLI; an ask is a `can_use_tool` control request, shown as the daemon's dialog |
| omp | its own `tools.approvalMode`: `always-ask`, `always-ask-cached`, `write`, `yolo` | omp, by tool tier; an ask is an `extension_ui_request` select. The mode travels on the launch line, so an idle process restarts when it changes |

A harness work mode is the host's own preset: switching runs `/permission <id>`
through `commands/execute`, and the current value comes back in the `permissions`
projection. The daemon stores whatever the host's catalog lists — including presets
this build has never heard of — because the ids belong to the host.

A thread with no live agent answers the catalog question with what its agent is
known to ship (Pi's three, the harness's default presets, omp's four approval
modes), so a reclaimed thread can still be given a mode before its process exists; a
live agent's answer replaces it. A harness thread starts `workspace-write`, a Pi
thread `fullAccess` and an omp thread `write`, which auto-approves reads and writes
and asks before commands.

The picker draws the label and the description from the catalog — a profile that
names its presets gets those names — and only the glyph is this side's.

## Work mode and agent preset

Two different things are called a mode, and they travel different roads.

`ThreadShell.work_mode` (above) is what a thread may do without asking. A harness
**agent preset** is what the session is composed of: which plugins, and so which
tools, it has. `ptc`, for instance, mounts `@deepseek-ai/dsh-tool-executor-ptc`, and
its tools are called from `run_code` programs instead of one call at a time.

- `agentPresets/list` is the host's roster — `{id, isDefault, name?, description?,
  broken?}`. It is host-wide, so a composer with no thread asks it the same way:
  `pi.availableAgentPresets` without a `threadId`.
- `agentPresets/select { agentId, agentPreset }` composes an agent, and only a
  session that has not started its first turn accepts it. The daemon passes the
  draft's pick to `session/create` instead (`threads.create` and
  `workspace.createWorktree` carry `agentPreset`), which is the same thing at the
  only moment it still applies.
- The session's record of its composition is the `agentPreset` projection, and it is
  what `pi.availableAgentPresets` answers with for a thread. A resumed conversation
  keeps the one its log holds, so nothing here stores it twice.

## The queue

The host holds every prompt it has not run yet and reports them in its `inbox`
projection, with its own item ids. Those reach the transcript as the queue event
the fold already speaks, so the cards work as they do for Pi — and because the ids
are the host's, they are what an edit or a removal names.

- `pi.send` is `session/prompt` with `mode: "queue"`; `pi.steer` is the same call
  with `mode: "steer"`, so a prompt can go into the running turn.
- `pi.clearQueue` asks for one `session/updateQueue` removal per item. The queue
  rewrite behind `pi.queueSteer` and `threads.replaceQueue` is therefore clear and
  re-send, exactly as for Pi, and every client sees the host's next projection.
- A prompt's transcript row is the host's own echo, written when the prompt is
  delivered into a turn — at once for a turn start, later for a queued one.
- A prompt's `requestId` carries the stream's epoch. The host refuses an id it
  already finds in the session log, and that log outlives the daemon: a counter
  alone restarts at 1 after a restart and the first prompt of a resumed
  conversation is accepted as a repeat of the one that opened it, and dropped.

A prompt's images ride the same call. The daemon names them `{ data, mimeType }`
and the host's parts say `mediaType`, so the transport rewrites the part rather
than dropping it: the host reads the raster and its declared type itself, and
refuses what it cannot take at the prompt, which is a better answer than a turn
that quietly ran without what was attached to it. A line that starts with `/` is
only read as a command when it carries no images or files — a command has no use
for them.

A prompt's files ride beside its images. The daemon writes each one under its
state directory, names the absolute path in the prompt text, and keeps a `file`
block on the user row for the UI card. The agent reads the file with its own
tools, so every agent gets the same workspace-style attachment without a
per-agent upload API.

A queued prompt keeps three things: the words its card shows, the prompt text
the agent was sent, and the file references it carried. A queue rewrite or a
promotion to steering re-sends the prompt text and keeps the references, so the
file cards survive the clear-and-re-send instead of degrading to text.

## Continuing a stored conversation

A harness thread can start on a conversation the host already holds. `session/list`
names them — the host's own titles, their directories, their ids — and the new-thread
picker offers them after the project. A chosen id is adopted by opening its streams
and prompting it: the host composes an Agent for a stored session on first use, which
is why `session/create` (that only reuses a *blank* session) is not the way in.

The list is host-wide, so `pi.availableSessions` asks the pooled host rather than any
one thread, and booting it on a cold state directory is the one place where listing
takes seconds. Blank sessions, subagents and fork children are the host's own
bookkeeping and are left out.

A conversation can also be **branched**: `pi.forkSession` asks the host for a fork
(`session/fork`, cut at the latest completed turn) and the daemon makes a thread of
it — same checkout, same agent, on the branch's session id. The sidebar menu offers
it for a harness thread, which is the only agent that keeps a conversation to
branch; a fork needs a completed turn, and the host's refusal for one that has none
is shown as it is.

## Commands

A line that names one of the host's commands — `/permission read-only`, `/compact`,
whatever the profile adds — is a command, not prose: it runs through
`commands/execute`, answers `handled` so the fold knows no turn is coming, and its
output becomes a row. A line that merely starts with a slash (`/tmp/x is broken`)
is still a message.

The composer's `/` list is that catalog (`pi.availableCommands`), opened by typing
`/` in the draft. Pi pushes its list once its process is up and the daemon keeps it;
a harness host is asked for its own. Return completes the word while it is still one word; the
next Return sends the line. Escape closes the list and keeps the draft.

A mode the agent changed on its own reaches the row too: the `permissions`
projection is translated into a `work_mode_update` record, so a `/permission` line
moves the composer's control without the client asking.

## Background jobs

A job is not a tool call: the call returns while the process keeps going, and the
host lists the job separately — by id, for as long as its registry remembers it.
That is why it is its own entity.

`job/list` is a stream per session and re-sends the **whole set** after every
lifecycle change. The transport diffs it: a job that is new or moved becomes a
`job_update` record, and one the host no longer lists becomes `job_remove` — so
"gone from the roster" is not confused with "finished". The composer shows the open ones above the input with a Stop button
(`pi.killJob` → `job/kill`) and the last line it printed.

Output comes from `job/follow`, one stream per running job, read from offset zero.
Two readers want different amounts of it: the row keeps a tail (`JOB_OUTPUT_CHARS`,
600) because a job is a status line and every roster update would otherwise carry
the whole log, and a panel opened on the job reads what the transport kept
(`JOB_LOG_CHARS`, 16k) through `pi.jobOutput` — one read when it opens, not a
subscription. The tail outlives a roster frame that says nothing new, because the
roster carries the lifecycle and the stream carries the bytes.

## Usage

The host's meter is two projections: `tokenUsage` (cumulative provider buckets) and
`contextPressure` (what the next request's prompt would cost, and the route's
window). Either can move without the other, so both are folded into one row —
`ThreadShell`'s sibling entity `Usage`, carried by `usageReplace` events and in the
thread snapshot — and the row is replaced whole every time either moves.

The transcript's details card reads it: "Context 11.4k / 1.0M" and "2.9k in · 1 out
· 8.4k cached". An absent figure stays absent — a thread that has not run a turn has
no usage row, which is a different claim from having spent nothing.

## What the Harness route does not have yet

- **A command list before anything runs.** Both agents answer — Pi from the
  `available_commands_update` it pushes once its process is up, a harness host from
  its own `commands/list` — but a thread with no live process offers none, because a
  query must not start one.
- **Nothing else from the settings page.** Nexo reads the credential references and
  writes them; renaming models, provider routes and other harness settings stays in
  the harness's own web page.

## Verification

The translation, the framing and the host's handshake are covered by unit tests
beside the code, so the daemon's side runs without a harness, a network or a model.
The real host is covered by `crates/nexo-core/tests/dshweb.rs`, which is `#[ignore]`d
because it needs an installed Harness with a working profile:

```sh
cargo test -p nexo-core --test dshweb -- --ignored --nocapture
```

Claude Code's transport is covered against a script that speaks its protocol, and
its real handshake by an `#[ignore]`d test that starts no model turn:

```sh
cargo test -p nexo-core --test claude
cargo test -p nexo-core --test claude -- --ignored
```

omp's transport is covered the same way, against `tests/support/fake-omp` and then a real
installed `omp` that runs one turn:

```sh
cargo test -p nexo-core --test omp
cargo test -p nexo-core --test omp -- --ignored --nocapture
```

The first exercises the settle translation, the launch line, the pushed commands
and the one-at-a-time queue clear; the real one proves omp's own `session_settled`
reaches the fold. `tests/omp-ui.test.tsx` drives the window: a thread made from omp's
rail entry, its turn settling, and an approval-mode change on an idle thread.

It opens a session, reads the profile's own catalog, runs a turn to its end, and
switches the work mode to `full-access`. The same three things are checked through a
scratch daemon of this build by `tests/dsh-end-to-end.test.tsx`:

```sh
cargo build -p nexo-daemon
cp target/debug/nexo-daemon .nsh/rust/target/debug/nexo-daemon
codesign -s - --force .nsh/rust/target/debug/nexo-daemon  # a copied binary is killed on launch
NEXO_STATE_DIR=$(mktemp -d) nsh test tests/dsh-end-to-end.test.tsx
```

`tests/workmode-ui.test.tsx` drives the real app's work-mode control on a harness
thread and reads the mode back from the row the daemon broadcasts.

## Credentials

A harness route with no key fails its turn with the harness's own message, which
names the reference it wanted. The Settings dialog's Harness page closes that gap:
it reads the references the host's own settings declare — a namespace with one
provider names `apiKeyEnv` directly, a namespace with several names one per provider
— asks the credential store which are set, and offers a field per reference. A value
goes one way only: `credentials/set` stores it in the host's store and no read path
brings it back, so the page can show "set (file)" but never the key.

A reference that is not configured yet is still writable, which is the case that
matters: the default route's `DEEPSEEK_API_KEY` is exactly that on a fresh machine.

A route the page cannot help with — one whose key the harness takes from its own
profile file rather than the credential store — still fails its turn with the
harness's own message. The daemon reports that as `agent_failed`, so the thread ends
`failed` with the reason shown rather than sitting in "working" forever.
