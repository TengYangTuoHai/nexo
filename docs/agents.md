# Agents

A thread runs one agent program. Which one is decided when the thread is created and
never changes, because the agents speak different transports and keep different
session identities — there is no conversation to carry across.

`AgentKind` is the wire and store word (`pi`, `dsh`, `codex`, `claude`, `omp`, `ei`, `agy`); the
thread row carries it, and a row written before the field existed reads as Pi because
that was the only agent the older build could start.

Every agent is a `Transport` plus four answers — a generation stamped on its records,
one request/answer pair, the record stream's shape, and a stop. Everything above the
seam (runtime table, catalog cache, picker, fold, store) is written against that
shape, so a new agent inherits it. What a new agent has to answer is the trait's own
signatures; what it must *not* do is reimplement the parts above it.

## One record vocabulary

The fold reads one dialect: `message_update`, `message_end`,
`tool_execution_start`, `tool_execution_end`, `agent_start`, `agent_settled`,
`agent_failed`, `extension_ui_request`, `process_exit`, `bridge_error`, plus the
`response` records a command's answer travels in. Each agent's own words are
translated at the transport, never forwarded as they are — that is why the fold has
one implementation instead of five.

Two rules the record shape carries, and that a translator must respect:

- **A committed message closes the row its deltas opened.** Its text is not re-sent as
  deltas, and a step that said nothing but called a tool still produces a row.
- **A snapshot is not a transcript.** A host's copy of an existing conversation is
  dropped: this daemon owns the conversation, and replaying the host's copy would
  duplicate every row of a resumed session.

A tool's structured result (`details`) is kept whole, because a client draws a
tool-specific card from it. Pictures are the one part a translator has to report in
the shape the daemon lifts out: `details.images` is a list of
`{ "data": <base64>, "mimeType": "image/…" }`. The store writes those bytes beside
the thread, names them in the row (`ref`), and serves them on demand (`threads.image`),
so a screenshot costs every frame that lists the call nothing. An agent whose images
arrive some other way reads inline in the transcript, and every page that mentions
them carries them.

A reply's own Markdown can name a picture by path instead (`![shot](/…/shot.png)`),
which is what an agent that took a screenshot writes. The window cannot load that:
nsh reads local media only under `capabilities.fs.read`, and this app grants none —
the window reads nothing from the disk, the daemon does. So the daemon reads the file
for it (`threads.imageFile`), resolving a relative destination against the thread's
workspace, the directory the agent ran in; the answer has the shape a tool call's
image already has, and the transcript draws both from a `data:` URI. Only a regular
file whose own bytes are an image this build reads is answered, so a reply that names
a document, a directory or a device is refused rather than boxed.

Clickable file links in Markdown (`[name](file:///…)`, `[name](src/a.ts#L10-L20)`,
or relative/absolute paths) go through the same boundary (`threads.readFile`): the
daemon resolves `~/` and relative paths against the thread's workspace and classifies
the target as UTF-8 text (capped to a bounded preview prefix when large), an image,
a binary file, or a directory, so desktop, remote SSH and mobile clients all open the
same in-app preview. On a desktop connected to the local environment, the preview
also offers opening the resolved file in its default OS app or revealing it in the
file manager through `nexo-core`, keeping subprocesses behind the native boundary.

The epoch on a source record is not a label. `source_records` dedupes by
`(epoch, epoch_seq)` and keeps that key for the life of the state directory, so an
epoch has to name one process generation for good: a generation that restarts at 1
with every daemon would let a fresh daemon replay its first stream as duplicates of an
older one — silently, since a duplicate is skipped rather than rejected.

## Work mode

`ThreadShell.work_mode` is an **id the agent owns**, not a closed enum: the agent's
catalog names what is real right now and only those ids are accepted. The daemon
stores whatever the catalog lists, including presets this build has never heard of,
because the ids belong to the host. An agent that enforces nothing (Pi asks before no
tool) still gets an id, because the choice is the thread's to record.

A thread with no live agent answers with what its agent is known to ship, so a
reclaimed thread can still be given a mode before its process exists; a live agent's
answer replaces it.

A work mode is what a thread may do without asking. An **agent preset** is what the
session is composed of — which plugins, and so which tools, it has. The two are
separate roads: a preset only applies before a session's first turn, so the daemon
passes the draft's pick to the session's creation and keeps the session's own record
as the projection. Nothing stores it twice.

## The queue

Every agent's queue rewrite is **clear and re-send**: there is no primitive for
reordering in place, and every client sees the host's next projection either way.
Claude Code's stream-json input exposes no queue of its own, so the transport
holds prompts sent while a turn runs and writes the next one only when the turn's
`result` arrives; the `queue_update` snapshot it reports is the daemon's own. A
`steer` waits in the steering list for the same reason — the CLI has no mid-turn
injection, so it runs when the current turn ends.

- A queued prompt keeps three things: the words its card shows, the prompt text the
  agent was sent, and the file references it carried — a rewrite re-sends the text and
  keeps the references, so file cards survive instead of degrading to text.
- A transcript row for a prompt is the agent's own echo, written when the prompt is
  delivered into a turn: at once for a turn start, later for a queued one.
- A request id that repeats one the agent already admitted is dropped, and an agent's
  history outlives the daemon — so an id carries the stream's epoch, not just a
  counter.

A line that starts with `/` is a command only when it names one the catalog holds and
carries no images or files.

## Subagents

Subagents fold into the originating tool call's structured `details` (`subagent`
metadata and nested `subCalls` rows) instead of inventing a parallel entity or wire
message. Keeping the child's status, prompt, live activity and nested calls on the
parent `Call` lets replay, persistence, transcript cards and the composer's live
subagent dock share one source of truth with zero protocol breakage.

Because a background or async delegation returns its launch tool call immediately
while the child keeps running, `details.subagent.status` is the authority on whether
the child is still active; each transport emits `tool_execution_update` records on the
parent call id as child work arrives and settles:

- **Antigravity (`agy`)**: `invoke_subagent` returns after launch while the child runs
  independently; the transport holds the synthetic `Task` call open, folds older
  forwarded `<uuid>:<n>` child calls, and polls the session's subagent manifests and
  child `transcript.jsonl` files until a `send_message` report, `manage_subagents`
  kill, or turn end settles it.
- **Claude Code**: live `parent_tool_use_id` assistant/tool_result frames stream
  nested `subCalls` and steps onto the parent `Task`/`Agent` call, and background
  launches synchronize with `task_progress` / `task_updated` / `task_notification`.
- **Codex**: `collabAgentToolCall` (`spawnAgent`, `wait`, `sendInput`, `closeAgent`,
  `resumeAgent`, `interruptAgent`) and `subAgentActivity` update the originating
  spawn call, and synthetic `<subagent_notification>` user messages settle the child
  without rendering raw XML as a user bubble.
- **ei**: `spawn_agent` binds `agent_id` to its call, `subagent_status_changed`
  updates live status, and `wait_agent`/`cancel_agent`/`send_agent` mirror reports
  back onto the spawn call.
- **omp**: opts into `set_subagent_subscription` (`progress`) when supported and
  translates `subagent_lifecycle`, `subagent_progress`, and `TaskToolDetails`
  (`partialResult`/`result`) into `subagent` + `subCalls`.
- **DeepSeek Harness (`dsh`)**: normalizes `subagent` delegation (foreground,
  background job, and continuable child via `subagent-settled`) and attaches
  `tool-workflow/*` child agents onto the open workflow call.
- **Pi**: normalizes extension-backed `Agent`/`Task`/`subagent` calls (including
  `partialResult.details` and `subagents:record` background updates) while leaving
  all other Pi records untouched.

## Background jobs

A job is not a tool call: the call returns while the process keeps going, and the
agent lists the job separately. That is why it is its own entity.

The roster re-sends the **whole set** after every lifecycle change, and the follow
stream carries the bytes; the transport diffs the roster by id. "Gone from the roster"
is therefore not "finished": a job the host stops listing is removed, and the output
kept for it goes with it, because nothing can open a job that has no row.

Two readers want different amounts of output: a row keeps a tail, because a job is a
status line and every roster update would otherwise carry the whole log, and a panel
opened on the job reads what the transport kept, once, when it opens.

## Credentials

A harness route with no key fails its turn with the harness's own message, which
names the reference it wanted. The harness reads its provider credentials from its
own store or from the launching environment; a route with no key still fails its
first turn with the harness's own message, and the daemon reports it as
`agent_failed`, so the thread ends failed with the reason shown rather than sitting in
"working" forever.

## Usage

The meter is two projections that can move independently — cumulative provider
buckets, and what the next request's prompt would cost against the route's window — so
they fold into one row that is replaced whole whenever either moves. An absent figure
stays absent: a thread that has not run a turn has no usage row, which is a different
claim from having spent nothing.

`usage_records` is the history a meter cannot keep. When a `UsageReplace` commits,
the store computes each channel's delta against `usage_baselines`, writes one row if
any channel grew — at the event's time, with the thread's model copied then — and
replaces the meter. The baselines are separate from the displayed meter so a bucket
one host leaves out of one report does not rebase the next report, and a lower
number after a session reset starts a new baseline rather than a negative record.
Pi, omp and ei sum their per-response `message_end.usage` in the projector; Claude
Code, Codex and DeepSeek Harness report cumulative `usage_update`s themselves;
Antigravity reports per-turn token usage over ACP, which its transport accumulates
per session into cumulative `usage_update` records.
Hydration also restores the meter: without it a restarted daemon would start a Pi
thread's cumulative sum again. The agent and project label are joined at read time
from the thread (a project rename follows); the model is the row's own snapshot
because a later pick did not run the earlier turn. No dollar price is attached:
the app has no price source, and an invented estimate would be worse than no
number. History begins with migration 20; the old meter has no timestamps to
backfill honestly.

History is not only what the live meter saw. `usage.list` also scans the
agents' own transcript files on demand (T3 Code's shape): Pi, omp and ei
JSONL under their agent directories, Claude Code's `~/.claude/projects`,
Codex's `$CODEX_HOME/sessions` and `archived_sessions`, and DeepSeek
Harness's zstd journals under `~/.dsh/sessions`. Each parser reads the
per-response buckets the agent wrote, in the same uncached-input terms the
live translators use, and the result is merged with the live table,
de-duplicated on thread, buckets and a two-minute time window. Scanned
records attribute to the Nexo thread owning the session, or to a synthetic
project named after the session when Nexo never ran that turn — the spend
happened either way. A `(size, mtime)` cache in the state directory keeps
repeat scans cheap; files that have not grown are not re-parsed. Antigravity
keeps no scannable local transcript files, so it has no history to scan.

## Verification

Translation, framing and handshakes are covered by tests beside the code, so the
daemon's side runs without an installed agent, a network or a model. The agents that
need a real process are `#[ignore]`d: `cargo test -p nexo-core --test <agent> --
--ignored`. The window is covered by `tests/*-ui.test.tsx` through `scripts/test.sh`,
with each agent replaced by a scripted one from `tests/support/`.
