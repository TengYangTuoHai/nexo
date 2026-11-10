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
  `settled` is a timestamp on the row (`settledAtMs`), set by hand through
  `threads.settle` / `threads.unsettle` or by the daemon's own sweep after
  `AUTO_SETTLE_AFTER_DAYS` of inactivity. Threads that are neither land in `active`.
  The sweep is the daemon's, not a window's: a thread settles the same whether or not
  anyone is looking at it, and two windows cannot put different rows on the shelf. The
  threshold is in the protocol so a client that explains the shelf reads the same
  number; `Projector::auto_settle` is the only place that decides.

A thread shell carries what a row needs and nothing more: title, project, branch,
Pi's `sessionId`/`sessionFile`, run status and timestamps, `pendingRuntimeRequest`,
the last visible message, item count, and the pin/settle fields. Opening a row resumes
the real Pi session with `switch_session` and re-reads it with `get_messages`. On load,
a thread whose run was still active is marked `interrupted` — a run cannot outlive the
process that ran it.

## Header

The chat column's header is T3 Code's `ChatHeader`: the thread's breadcrumb and
nothing else (`App.tsx:TopBar`). It shares one height with the sidebar's own title
bar — `titleBar().height`, the area the system's window controls occupy, which
macOS sets to 66pt for regular chrome and 40pt for compact (T3 Code's web app uses
`--workspace-topbar-height` of 52pt) — so the two bars sit on one line, and both
use T3 Code's 20pt gutter (`--workspace-gutter` at `sm`).

- **Project, then thread.** The project's mark and name (14pt medium, muted) start a
  thread in that project, T3 Code's `onNewThreadInProject`; the thread's title
  follows in the foreground and takes the rest of the row, truncated.
- **Thread actions.** A single click on the title opens the thread's menu, but only
  after T3 Code's 500ms rename delay, so a double click can still cancel it and
  rename in place; a right click anywhere on the breadcrumb opens the same menu at
  the pointer, and the chevron that appears under the pointer opens it at once. The
  menu is the native one (`Menu.popup`) and holds only what Nexo can do: rename,
  settle / un-settle, copy the path or the branch. A draft thread has no menu, so it
  shows no chevron.
- **Rename** commits on Return or on blur, and Esc leaves it. The rule — a blank
  title is rejected, an unchanged one is a no-op — lives in `renameThread`, so the
  commit a blur follows an Enter with cannot double-apply or wipe the title.

### Panel controls and thread details

The header's right end carries T3 Code's `PanelLayoutControls`: ghost toggles, 28pt
square, 16pt lucide icon, 4pt apart, `--accent` (white at 4%) on hover and while
pressed. T3 Code's three are thread details, terminal drawer, and right panel; Nexo
has the first, and shows the other two **disabled** with an "… is unavailable"
tooltip — the way T3 Code renders a panel it cannot open — rather than leaving them
out or wiring them to something else.

The card is T3 Code's `--thread-details-panel-width` (280pt), in the mode T3 Code's
canvas picks when the chat lane is too narrow to sit beside one (`DETAILS_CARD_CLEARANCE`
plus a 640pt `minChatWidth` leave no room at Nexo's widths): it floats over the canvas,
12pt in from its top and right edge (`THREAD_DETAILS_CARD_GAP`), in the composer card's
own glass (`dropdown-glass`: 16pt radius, a 1pt border at white/10, `blur(16px)
saturate(1.08)`). Its height is the content's own, capped by the canvas less the two
gaps — the content and the canvas are both measured, because a scroll view reports no
height of its own — so a short window scrolls the rows instead of growing the card. T3 Code fills it with the sections it owns (environment, editor, project
scripts, branch, git actions and change counts, servers, automations, usage); Nexo
shows the three groups it has data for — workspace (project, checkout, and the
workspace label `src/workspace.ts` already resolves for the composer's strip), version
control (branch), and session (model, status, message count, activity, Pi session
file) — with no headings, as T3 Code's panel hides them, and in its row anatomy: 32pt
tall, a 16pt icon in the muted foreground, a 13pt medium label at 80% of the
foreground, a muted value at the trailing edge. T3 Code's rows are controls that open
pickers; Nexo's report state and take no press, and a row it cannot fill is left out
rather than faked. Its visibility is one app-wide flag, not T3 Code's per-thread map:
the card shows the thread on screen, so there is nothing per-thread to remember.

### Thread details: rows waiting on data

The card shows only rows Nexo can back, and takes no press on them. T3 Code's card
(`apps/web/src/components/chat/ThreadDetailsPanel.tsx`) has more; each row below is
blocked on data Nexo does not collect yet, not on layout — `DetailsRow` already takes an
icon, a label and a trailing value, and would take a chevron and a press once there is
something behind them.

| T3 Code's row | The data Nexo lacks | Where it would come from |
| --- | --- | --- |
| Run context: the machine name | the host name | nsh has no hostname API; a `host()` command in `src/lib.rs` (`uname` / `$HOSTNAME`), or a field on `Workspace::probe` |
| Open in editor | which editors exist, and a way to launch one | a native open call in `src/lib.rs`; the editor list belongs in `src/workspace.ts` decisions, not the card |
| Project scripts | a script store and a runner | a project-level script list plus a subprocess with output events, the way `create_worktree` reports `worktree_setup` |
| Branch picker (chevron) | a checkout / switch operation | `Workspace::branches` already lists names; switching needs a new Rust command and the same progress events as worktree setup |
| Git actions (commit, push, publish) | write git operations and their progress | new `src/lib.rs` commands; they must report progress as events rather than block, like `create_worktree` does |
| Changes `+N −M` | diff counts against the branch's base | a `changes(directory)` on `Workspace` (`git diff --numstat <base>`); it needs a cache with explicit invalidation (turn end, window focus), not a call in the render path |
| Usage limits, Context window | token usage per turn | Pi's RPC exposes none to nexo today (`get_state` carries the model only); the session file each thread already names (`sessionFile`) carries usage per assistant message, so a lazy read of it would do |
| Servers, Automations, Lineage, Side chats | no Nexo subsystem at all | out of scope until those features exist |

## Composer

The composer mirrors T3 Code's (`apps/web/src/components/chat/ChatComposer.tsx`), with
the dispatch rules in `src/composer.ts` so they are testable without a renderer:

- **Dispatch mode** is `resolveDispatchMode`: idle sends a new turn; while Pi is running,
  Return *steers* (`prompt` with `streamingBehavior: "steer"`) and ⌘/Ctrl+Return *queues*
  one (`streamingBehavior: "followUp"`). The primary button shows the mode it will use:
  an up arrow at rest, a red stop square when running with an empty draft, and a
  corner-up-right arrow (or a list-plus when the modifier is held) when running with text.
- **Prompt history**: ArrowUp/ArrowDown walk the thread's own user prompts. The bindings
  are only live while the draft is empty or is itself a recall, so an arrow key still
  moves the caret inside a typed prompt; editing a recalled prompt drops the recall.
- **Esc** follows Pi's RPC docs: `clear_queue` first, and the cleared steering and
  follow-up prompts go back into the draft, then `abort` if the run is still active.
- **Size**: the editor grows from two lines to T3 Code's `max-h-52` (208pt) and scrolls
  past that; the content lane is 736pt wide, the same `max-w-[46rem]` the web app uses.

### Queued prompts

T3 Code's `QueuedRunsControl` sits between the transcript and the composer. Pi reports
its queues with a `queue_update` event that carries both lists in full
(`{ "steering": [...], "followUp": [...] }`), so the app mirrors that snapshot rather
than tallying adds and removes — `src/composerQueue.ts` turns it into rows.

Pi has no RPC for one queued message, so every change is sent as `clear_queue` followed
by re-sends in the queue each row came from (`steer` for steering, `follow_up` for
follow-ups; `queue_steer` in `src/lib.rs`, because `prompt` with
`streamingBehavior: "steer"` would *start* a run when Pi is idle). A rewrite is only
done when a `queue_update` after the re-sends agrees with it — a snapshot from before
them can match by luck, which would let the clear's own answer drop the text back into
the draft.

- **Send now** (⌘/Ctrl+Shift+Enter, T3 Code's `thread.steerQueuedMessage`) pulls the
  first row out of the queue and delivers it: `steer` into the running turn, or a new
  turn once Pi has settled.
- **Edit** (⌥↑, `thread.editQueuedMessage`) moves the last row into the composer and
  keeps showing it with "Editing in the composer" and Cancel; Esc leaves the edit and
  re-queues the text in the queue it came from.
- **Remove** drops one row and leaves the rest in their own queues.
- A queue longer than two rows collapses behind "Show all N queued".

### Model picker

The composer's model control opens T3 Code's `ProviderModelPicker` (`src/modelPicker.tsx`):
an `Overlay` anchored to the control itself, `placement="top" align="end"`, so it opens
above the control right-aligned to it, moves to the other side when the window has no
room there, and closes on a press outside it or on Esc. Its three columns are T3 Code's
proportions — a 44pt provider rail with a 3×20pt bar of `--primary` marking one entry, a
324pt column whose 44pt search row carries the accent underline and whose 34pt rows list
the model, its provider and the ⌘1…⌘9 that picks it, and a 192pt thinking column with the
levels of the model the thread runs with. The sheet is `--popover` (#111) with a 1pt
`#29292b` border and a 12pt radius; the rail and the thinking column sit on
`bg-muted/30`.

The catalog is Pi's, not the app's: opening asks for `get_available_models` and
`get_available_thinking_levels`, and the answers arrive on the same event stream as every
other Pi message, so the popover never waits on the subprocess. `src/modelCatalog.ts`
mirrors those answers and owns the rules the picker applies — the search (every token has
to match somewhere in the model's name, id or provider), the rail's providers, and Pi's
level ids in T3 Code's words (`xhigh` is "Extra High"). Which model a thread runs with is
the other half and lives on that thread's shell (`model`, `thinkingLevel` in
`src/threads.ts`), mirrored from Pi's own `get_state` and `set_model` answers, so
switching threads cannot show another thread's model and a restart cannot invent one.
A pick sends `set_model` for the thread's session; thinking levels belong to the model,
so they are re-read after it, and a level Pi accepted comes back through `get_state`
rather than being assumed. The rail lists Pi's providers and filters the list to one —
T3 Code's rail switches between provider instances (agents), which Nexo has one of.

While it is open the picker owns the keys: the arrows move the highlight, Return picks the
row under it, and ⌘1…⌘9 pick by position. Those bindings are made while it renders and
go away with it, so ⌘2 is a jump key in the popover and nothing outside it.

## Workspaces

A thread carries where it runs — `worktreePath` and `branch` on its shell — and the
composer's choice is derived from that (`src/workspace.ts`, modelled on T3 Code's
`BranchToolbar.logic.ts`): a thread already in a checkout is locked to it, so its
row is quiet text; only a thread without one can aim at a new worktree. The strip
under the composer card is the control: `Current checkout` / `New worktree` /
`Worktree`, with `Previous worktree (<branch>)` for reusing a checkout another
thread made, and `Start from the remote tip` for the base.

**Pi's RPC has no way to move a running process to another working directory**, so
the process follows the thread: `PiSession::open_for` restarts `pi --mode rpc` in
the thread's checkout and the app resumes its session file on the new stream. The
durable log already stamps every event with a per-process `epoch`, so a new
generation folds in cleanly.

Creating one mirrors T3 Code's `ThreadLaunchService`, in three stages — `fetch`,
`checkout`, `agent` (nexo has no project setup scripts yet, and a repository with
no remote skips the fetch rather than failing it):

- The branch is named from the first prompt (`nexo/<slug>`, suffixed when taken);
  T3 Code asks a model for this, which nexo does not do yet.
- The checkout is nexo's, not the caller's: `<worktreesDir>/<repo>/<branch-slug>-<hash16>`,
  under `~/.nexo/worktrees` or `NEXO_WORKTREES_DIR`, so a path is never guessed at.
- `Workspace::create_worktree` runs on its own thread and republishes the whole
  snapshot per stage change (T3 Code's tracker publishes snapshots, not deltas), so
  a long checkout never blocks the UI; the prompt waits in `pendingSend` and goes in
  once the `agent` stage starts.
- Removing a checkout follows T3 Code's orphan rule: only the last thread on a path
  may delete it.

## Message flow

The transcript is T3 Code's timeline (`MessagesTimeline.tsx`, `TimelineUserMessageRow.tsx`)
row by row, for the rows nexo has. `src/timeline.ts` owns the rules — which rows a
thread's messages make, how they group, what folds, how a turn stamps itself — so
`App.tsx` only draws them (`UserTurn`, `AssistantTurn`, the working row):

- **Rows carry their own spacing**: 16pt under a row (`pb-4`), 4pt between two of our
  turns that group, and 16pt above the first and below the last (`h-4`).
- **Our turn** sits right-aligned, its bubble at most 80% of the lane (`max-w-[80%]`),
  on `--message-surface` — neutral-950 at 92% with white, `#1e1e1e` — with a 16pt radius
  (`rounded-2xl`), 12pt of padding (`p-3`), and 6pt corners (`rounded-md`) where two of
  our turns meet. Its text is `text-sm leading-relaxed`: 14pt at 22.75pt leading, at 90%
  of the foreground, the colour `--contrast-message-foreground` settles to.
- **Its actions** — the day-aware stamp and the copy button — sit right under the bubble
  (`pe-1`), transparent until the row is under the pointer (200ms, T3 Code's
  `ACTIONS_REVEAL_CLASS_NAME`), and move to the bubble's left, vertically centred and 8pt
  off it, when the turn groups with the next one and the lane reaches T3 Code's 37rem
  container query (they take 20% of it less that 8pt). The stamp is T3 Code's
  `formatDayAwareTimestamp`: the time alone today, "yesterday at …" for yesterday, a
  numeric date before that, and the year when the year differs; its tooltip spells the
  day out ("10:40 AM, 5th November 2025"). T3 Code's `Edit from here` and prompt link are
  left out — nexo has no checkpoints to rewind to and no host to link a prompt to.
- **A long prompt folds** at T3 Code's thresholds — over 600 characters or 8 lines of
  visible text, a markdown link counted as its label — to 176pt (`max-h-44`) with its
  last 1.75rem fading into the bubble, and a ghost `xs` button opens it again
  ("Show full message" / "Show less"). T3 Code masks the text out; nsh paints the bubble's
  own surface back over it, which on a flat bubble is the same picture.
- **A steer says so.** The intent a prompt went out with rides on the row, in T3 Code's
  words (`inputIntent`), and a turn that steered the running one carries the marker above
  its bubble — once per run, since a steer that follows another continues the mark. Pi's
  echoed user message carries no intent, so the composer remembers the intent of what it
  sent until the echo takes it back, matched by text: a steer reaches Pi before a
  follow-up sent earlier, so position would tag the wrong row.

- **Timestamps** come from Pi's own `message.timestamp` (Unix ms) when a message is read
  back, and from the local clock when the row is recorded here; a message Pi sends without
  one shows no stamp rather than a wrong one.
- **The assistant turn** is markdown prose on the canvas — no bubble and no width cap,
  `px-1 py-0.5` inside the row, the same 14pt / 22.75pt at 90% of the foreground as our
  own turn (`text-sm leading-relaxed`). A reply still streaming keeps one row whose text
  grows and carries no meta line; a finished one that produced nothing reads
  "(empty response)".
- **Its meta line** — the copy button, then the day-aware stamp — sits 6pt under the prose
  (`mt-1.5`), invisible until the pointer is over the row, exactly as the user turn's
  actions are. T3 Code's fork button and its status badge are left out: forking needs a
  run to fork from, and the badge reads `projectedItem.item.status`, a status nexo does
  not keep per message.
- **While a run is going** the transcript ends with T3 Code's working row: a 24pt line
  (`h-6`) over a hairline of `--border`, `pt-1 pb-2`, reading "Working for 12s" in the
  same 14pt muted text with tabular figures — whole seconds under a minute, then only the
  non-zero `h` / `m` / `s` parts. It says that alone: what Pi is inside has rows of its
  own now, a work row per call and a thinking row.
- **The list is virtualised and follows the end.** nsh's `List` recycles the rows near the
  viewport (T3 Code's `LegendList`) and its `maintainVisibleContentPosition` /
  `autoscrollToBottomThreshold` is `maintainScrollAtEnd`: a transcript at the end of its
  content stays there as a reply streams in, and one scrolled up keeps what is on screen.
  A cell is reused for another row, so it re-keys its turn (`Each` keyed by row id) and
  what a turn remembers — hover, fold, copy — lives in signals keyed by id, never in the
  cell.
- **Tool calls are work rows.** A call is one line of T3 Code's work log (`WorkLogLine`):
  a 24pt row, a 16pt icon in a 24pt box, 6pt of gap, one truncated line in
  `--secondary-label`, and the row's stamp at its end once the pointer is over it. The
  icon and the wording follow what the call is — `read` reads, `edit`/`write` change,
  `bash`/`ls` run, `grep`/`find` search, anything else is a tool — and the line names what
  the call was on, not what it printed: the command, `Read <path>`, `Searched <pattern>`.
  One call shows that line; several in one message show T3 Code's summary instead —
  "Ran 2 commands", "Read 1 file and ran 2 commands", the two most telling kinds first by
  priority and said in the order they happened, with "performed N other actions" for the
  rest — and pressing it opens the group to its calls. A message that only asked for
  tools is its work row, with no empty prose row above it, and a message whose every call
  is still running has no row yet: the live row is it, so a call is never shown twice.
  Work rows sit flush against each other and against a thinking row (`WorkLogBlock
  continues`, `pb-0`), and 8pt apart from anything else (`pb-2`).
- **A call opens to what it printed** — T3 Code's `WorkLogDetails`: 28pt in past the icon
  (`ms-7`), scrollable to 256pt (`max-h-64`), in the code face at 11pt / 16.5pt
  (`text-2xs leading-relaxed`) in `--secondary-label`. A group's calls open the same way
  once the group is open.
- **Thinking is a line too.** While Pi thinks, the work-log line says what it is thinking
  about — the first heading or sentence of the thought, markdown stripped, T3 Code's
  `liveThoughtLine` — or the word "Thinking" before there is anything to say. Afterwards
  the thought is a row of its own before what it said, "Thought" or "Thought (×N)"
  (`summarizeToolGroup` of a group that is all reasoning), opened to what the model wrote.
  T3 Code renders that as markdown; nexo shows it as text, as it shows every prose row.
- **What a tool printed is not a row.** Pi's `toolResult` messages carry the outcome of a
  call — whether it failed, and what it printed — and nothing else; their text stays out of
  the transcript until a call is opened. A row keeps the first 2000 characters of a tool's
  output and the first 4000 of a thought, and the output is not written to disk: it is the
  bulk of a transcript's bytes, it is only read when a row is opened, and Pi hands it back
  in the `toolResult` message when the thread is opened again.
- **A row of a run that is still going shimmers**, as T3 Code's `live-activity-focus`
  does: the same line again in the full-strength foreground, masked to a band 4.5rem wide,
  swept across the muted line in 2.2s. The band rides a copy of the line that is moved
  aside and moved back by the same amount, so the bright text stays exactly over the muted
  one. A row that leaves the screen stops its sweep.

What the rows still cannot show is waiting on data, not layout: attachments and media,
agent and automation attribution, and the per-message status badge
(`projectedItem.item.status`). T3 Code's remaining row kinds are all the same story —
`turn-fold` and `attempt-fold` group work it deferred to another run, `context-compaction`
and `worktree-setup` mark things nexo's Pi RPC does not report, and `event`,
`proposed-plan`, `html-render` and `mcp-app` carry payloads nexo does not have. There is
no divider between runs to copy: the one hairline in T3 Code's timeline is the working
row's, and nexo draws it.

## Message content

Pi's `message.content` is either a plain string or an array of blocks
(`src/threads.ts:357`); `contentText` flattens both. Assuming the array form used to
throw on string content, which dropped a whole batch of events and left the run state
out of sync.

## Current scope

The chat composer streams Pi text responses and supports new sessions, resume, naming
(`set_session_name`), and abort. Each thread's model and thinking level are mirrored from
Pi's answers and changed from the model picker (`set_model`, `set_thinking_level`).
Not wired yet: replies to Pi extension dialogs (`select` / `confirm` / `input` / `editor`
are recognised as blocking and shown, not answered),
project actions, and a Pinned section (the store tracks `pinnedAt`; the list does not
render it). For workspaces: recreating a checkout that vanished from disk (T3 Code's
`recreateMissingWorktree`), submodules, project setup scripts, and a model-chosen branch
name — nexo slugs the prompt instead. Of the header's three panel controls, the
terminal drawer and the right panel have no Nexo feature behind them yet, so they
render disabled. The thread details card is the same story in miniature: the rows it
shows are complete for the data Nexo has, and the ones it leaves out are listed under
*Thread details: rows waiting on data*. In the transcript, our own turn, the assistant's,
the working row, the tool calls' work rows (opened to what a call printed), the thinking
rows and the shimmer over a live row are aligned. What is left is blocked on data, not on
layout: attachments and media, attribution, the per-message status badge, and T3 Code's
rows for work it deferred to another run.
