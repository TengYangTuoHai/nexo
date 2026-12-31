/**
 * The sidebar's vocabulary: what a thread row says, and what the shelves mean.
 *
 * The rows themselves come from the daemon (`src/daemonProjection.ts` folds the
 * entities it pushes). What lives here is the part with no I/O in it: the types a
 * row is written in, and the rules that turn a list of rows into the Working,
 * Active and Settled shelves. Those rules are pure over the rows they are given,
 * so the projection and a test can both call them and get the same answer.
 *
 * The window's own state lives here: which thread it is looking at, and the
 * completions it has dismissed. Dismissals are kept in the app's storage so a
 * mark dismissed in one window stays dismissed in the next; the active thread
 * is the window's alone, so it is not kept.
 */

import { signal, Storage } from "nsh";
import type { AgentKind, AskQuestion, Job, WorkMode } from "./protocol";

/** Identifies the daemon a row belongs to: `local`, or the ssh target of a saved
 * environment. Rows from different environments share the window, not an id. */
export type EnvironmentId = string;

export type RunStatus =
  | "preparing"
  | "queued"
  | "starting"
  | "running"
  | "waiting"
  | "completed"
  | "interrupted"
  | "failed"
  | "cancelled"
  | "rolled_back";

/** The run statuses that mean "this thread's run has not finished". `queued` is
 * the run the daemon mints when a prompt is accepted but Pi has not started the
 * turn yet; a client that did not read it as active would have to keep its own
 * optimistic "busy" beside it, and the two would disagree in the gap between a
 * send and Pi's `agent_start`. */
export type ActivityRunStatus = "preparing" | "queued" | "starting" | "running" | "waiting";
export type ThreadStatus = "idle" | RunStatus;

/** How a user prompt reached Pi, in T3 Code's words (`inputIntent`): a turn of
 * its own, one that waited in the queue, one that steered the running turn, or
 * one pulled out of the queue to steer it. */
export type PromptIntent = "turn_start" | "queued_turn" | "steer" | "promoted_queued_to_steer";

export type MessageFile = {
  name: string;
  mimeType: string;
  size: number;
  /** Present once the daemon has written the bytes; a local echo has none yet. */
  path?: string;
};

export type MessageAttachment = { kind: "image"; src: string } | { kind: "file"; file: MessageFile };

export type ChatMessage = {
  id: string;
  runId?: string | null;
  stopReason?: string | null;
  attachments?: MessageAttachment[];
  role: "user" | "assistant" | "system";
  text: string;
  /** An assistant message's content in the order it arrived: prose, thinking and
   * tool calls are one sequence, not three collections. The transcript draws the
   * rows from this, so prose that followed a call stays after it. `text`,
   * `thoughts` and `calls` remain views over the same blocks for callers that
   * only need one kind. */
  parts?: MessagePart[];
  /** The images the prompt carried, as `data:` URIs an `Image` draws. Only a user
   * prompt has them; the daemon keeps the bytes Pi was given. */
  images?: string[];
  /** The files the prompt carried, written beside the thread by the daemon. */
  files?: MessageFile[];
  /** When it was sent, in Unix ms — Pi's own `timestamp` for a message it sent,
   * the local clock for one we recorded. Null for a row stored before this existed. */
  at: number | null;
  /** Only a user prompt has one; history read back from Pi carries none. */
  intent?: PromptIntent;
  /** The tool calls an assistant message asked for, in the order it asked. They
   * are part of the message, not separate rows: their results only say how each
   * one ended. */
  calls?: ToolCallRow[];
  /** What the model thought before it said this, clipped to `THOUGHT_CHARS`.
   * Pi keeps it in the message, so it survives a reload. */
  thoughts?: string[];
  /** What this response generated, as Pi counted it. Null when the agent did not
   * report a count; a reply without one shows no rate. */
  outputTokens?: number | null;
  /** How long Pi measured the response taking, from request start to its end.
   * Null for legacy rows and agents that report no clock. */
  durationMs?: number | null;
};

/** One ordered piece of a message. A system row carries a compaction or a notice. */
export type MessagePart =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "call"; call: ToolCallRow }
  | { kind: "image"; src: string }
  | { kind: "compaction"; compaction: CompactionInfo }
  /** A daemon-owned line that is neither agent prose nor a prompt: a model
   * retry, plan mode change, todo update or goal change. */
  | { kind: "notice"; text: string };

/** What an agent said about a context compaction: the summary it left (empty
 * when it shared none), how many rows the summary replaced and how large the
 * prompt was before it. The counts are what the agent reports, not estimates
 * this app makes. */
export type CompactionInfo = {
  summary: string;
  items: number | null;
  tokensBefore: number | null;
};

/** One tool call, as the transcript shows it. `name` and `args` come from the
 * call; `failed` and `running` from whether a result came back and what it said —
 * Pi's `toolResult` message (history) or `tool_execution_end` (live). */
export type ToolCallRow = {
  id: string;
  name: string;
  args: Record<string, unknown> | null;
  /** Unix ms of the message that asked for it, or when the call started. */
  at: number | null;
  /** Unix ms when the call settled, when reported by the daemon. */
  endedAtMs?: number | null;
  failed: boolean;
  running: boolean;
  /** What the tool printed, clipped to `OUTPUT_CHARS`. Kept in memory only: Pi
   * hands the same text back in the `toolResult` message when the thread is read
   * again, so it is not worth writing to disk. */
  output?: string;
  /** A structured result for tools that answer in more than text — ei's
   * details, or Claude's tool-result images and subagent steps. */
  details?: Record<string, unknown> | null;
};

/** One model of Pi's, as the session names it. Pi's `Model` object carries more;
 * only what a row and a trigger have to show is kept. */
export type ThreadModel = {
  provider: string;
  id: string;
  name: string;
};

/** The question Pi is blocked on, in the shape the UI draws it.
 *
 * `kind` is one of `isExtensionDialog`'s four; the rest of the fields are Pi's
 * own words, and which ones matter depends on the kind — a `select` needs its
 * `options`, an `editor` its `prefill`. `expiresAt` is Pi's own deadline: when it
 * passes, Pi resolves the dialog itself, so the UI says so instead of waiting on
 * an answer that can no longer be given. */
export type PendingRuntimeRequest = {
  id: string;
  kind: string;
  title: string | null;
  message: string | null;
  placeholder: string | null;
  prefill: string | null;
  options: string[];
  /** ei's multi-question `ask`: empty for the single-question methods. */
  questions: AskQuestion[];
  expiresAt: string | null;
  createdAt: string;
};

/** One sidebar row: everything the list needs, nothing the detail needs. */
export type ThreadShell = {
  id: string;
  /** The environment whose daemon owns this thread. Every command for it goes
   * there, not to whichever environment happens to be in focus. */
  environmentId: EnvironmentId;
  title: string;
  project: string;
  branch: string | null;
  /** The managed worktree this thread runs in, null for the project's own checkout. */
  worktreePath: string | null;
  /** Which agent program runs this thread. It cannot change once the thread has a
   * conversation: the two agents speak different protocols and keep different
   * sessions. */
  agent: AgentKind;
  /** What this thread may do without asking. Enforced by the daemon where the
   * agent asks, so it belongs to the thread and not to a window. */
  workMode: WorkMode;
  /** Pi's own session, so a row can be resumed with `switch_session`. */
  sessionFile: string | null;
  sessionId: string | null;
  /** The model this thread's Pi session answers with, mirrored from Pi's own
   * `get_state` / `set_model` answers — T3 Code's per-thread `modelSelection`.
   * Null until Pi has named one. */
  model: ThreadModel | null;
  /** Pi's thinking level for that model, mirrored the same way. */
  thinkingLevel: string | null;
  status: ThreadStatus;
  activityRunStatus: ActivityRunStatus | null;
  activityRunStartedAt: string | null;
  latestRunId: string | null;
  latestRunRequestedAt: string | null;
  latestRunStartedAt: string | null;
  latestRunCompletedAt: string | null;
  /** When the last run left the active set; only feeds the working-exit grace. */
  runEndedAt: string | null;
  pendingRuntimeRequest: PendingRuntimeRequest | null;
  latestVisibleMessage: { role: string; text: string; updatedAt: string } | null;
  latestUserAuthoredMessageAt: string | null;
  itemCount: number;
  settledOverride: "settled" | "active" | null;
  settledAt: string | null;
  unsettledAt: string | null;
  pinnedAt: string | null;
  /** When the thread was archived out of the list, null while it is not.
   * Reversible, and it says nothing about the run: a thread keeps its status.
   * A deleted thread never appears here at all — the projection drops its row. */
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** How long a thread keeps reading as working after its run ends. Pi can settle a
 * turn a moment before its continuation starts; without this the row flickers out
 * of Working and back in. */
export const WORKING_EXIT_GRACE_MS = 2_000;
/** The placeholder title the daemon stores for a thread created without one
 * (`crates/nexo-core/src/projection/raw.rs`). It is data, not UI copy, so it keeps
 * this literal in every language; the window compares titles against it rather
 * than against the localized "New thread" label. */
export const DEFAULT_THREAD_TITLE = "New thread";
/** Whether a row still carries the daemon's placeholder title. */
export function hasDefaultThreadTitle(title: string): boolean {
  return title === DEFAULT_THREAD_TITLE;
}
/** Rows the Settled shelf holds; the rest are counted, not listed. */
export const SETTLED_SHELF_LIMIT = 25;
/** Rows the Archived shelf holds; the rest are counted, not listed. */
export const ARCHIVED_SHELF_LIMIT = 25;

/* --------------------------------------------------------------------------
 * Working / Settled: derived vs. explicit.
 * ------------------------------------------------------------------------ */

/** A thread is working while a run is active, for a grace after it ends, and
 * never while it is blocked waiting on the user. */
export function isThreadWorking(shell: ThreadShell, nowMs: number): boolean {
  if (shell.pendingRuntimeRequest !== null) return false;
  if (shell.activityRunStatus !== null) return true;
  // Preparation failed before the agent began; no continuation is in flight.
  if (shell.status === "failed" && shell.latestRunStartedAt === null) return false;
  const endedAt = shell.runEndedAt === null ? Number.NaN : Date.parse(shell.runEndedAt);
  return Number.isFinite(endedAt) && nowMs - endedAt < WORKING_EXIT_GRACE_MS;
}

export function isSettled(shell: ThreadShell): boolean {
  return shell.settledOverride === "settled";
}

/** The "done" mark a completed run leaves on its row: a run that ended as
 * completed is the news the row can still carry. Settled and archived rows say
 * their own thing — settled is the user's own mark, archived is put away. */
/** Whether the archive action is offered for a row. A thread whose run is going
 * is not offered for archiving — the row would leave the list with work still
 * attached to it, and the daemon does not refuse the request — while an already
 * archived row can always be put back. The sidebar and the phone's menus read
 * this one rule so they cannot offer different actions for the same row. */
export function archiveActionAllowed(shell: ThreadShell, working: boolean): boolean {
  return shell.archivedAt !== null || !working;
}

export function isDone(shell: ThreadShell): boolean {
  return shell.status === "completed"
    && shell.latestRunCompletedAt !== null
    && !isSettled(shell)
    && shell.archivedAt === null;
}

/** The background work a window shows above the composer: the jobs still doing
 * something, which are the ones with output to watch and a process to stop.
 *
 * "The agent still lists it" is not that claim. Harness keeps every job its owner
 * ever started on its roster, so a thread there would stack a card per command it
 * has run, each with the spinner that says work is going. A settled job's story is
 * the call row that started it, not a card that outlives the turn. */
export function liveBackgroundJobs(jobs: readonly Job[]): Job[] {
  return jobs.filter((job) => job.status === "running" || job.status === "stopping");
}

/** Whether a turn is in flight right now, without the exit grace `isThreadWorking`
 * keeps for the shelves.
 *
 * Only a turn the agent has actually started has a step to steer into: Pi holds a
 * `steer` until the run it was aimed at reaches its next step, so a prompt offered
 * as one after the run ended would sit in Pi's queue with nothing to deliver it.
 * `preparing` and `starting` are still the daemon admitting the first prompt, and
 * `queued` is the transport's acknowledgement landing before the agent's
 * `agent_start` — none of those has a running turn yet, so a second prompt in
 * that window is a new turn, not a steer into the first. */
export function hasRunInFlight(shell: ThreadShell): boolean {
  return shell.activityRunStatus === "running" || shell.activityRunStatus === "waiting";
}

/** What a row says about the run it has in flight: T3 Code's `topStatus`, the state
 * a run is in before it ends rather than the time the row was last touched. */
export type SidebarRunStatus = {
  /** Which state the run is in; the row reads its words (`transcript.run.*`). */
  label: "preparing" | "working" | "waiting" | "input";
  /** A run going, one waiting on the machine, or one waiting on the person. */
  tone: "working" | "waiting" | "input";
  /** When this run began, for the elapsed time beside the label. Null when the
   * window never saw it begin, as when it opens on a run already going. */
  startedAtMs: number | null;
};

/** The run a row leads with, or null when the row shows the time instead. A thread
 * blocked on the user is a state of its own even though it is not working: it is
 * the one the person has to answer. */
export function sidebarRunStatus(shell: ThreadShell, nowMs: number): SidebarRunStatus | null {
  const parsed = shell.activityRunStartedAt === null ? Number.NaN : Date.parse(shell.activityRunStartedAt);
  const startedAtMs = Number.isFinite(parsed) ? parsed : null;
  if (shell.pendingRuntimeRequest !== null) return { label: "input", tone: "input", startedAtMs };
  if (!isThreadWorking(shell, nowMs)) return null;
  /* A `queued` run is a prompt the daemon accepted but the agent has not started
   * yet; it reads as working so a send does not flash a separate status before
   * `agent_start`. */
  switch (shell.activityRunStatus) {
    case "preparing": return { label: "preparing", tone: "working", startedAtMs };
    case "waiting": return { label: "waiting", tone: "waiting", startedAtMs };
    default: return { label: "working", tone: "working", startedAtMs };
  }
}

function sendTimeMs(shell: ThreadShell): number {
  const sent = shell.latestUserAuthoredMessageAt ?? shell.latestRunRequestedAt ?? shell.createdAt;
  return Math.max(Date.parse(shell.createdAt) || 0, Date.parse(sent) || 0);
}

export function lastActivityMs(shell: ThreadShell): number {
  return Math.max(
    Date.parse(shell.createdAt) || 0,
    Date.parse(shell.latestRunRequestedAt ?? "") || 0,
    Date.parse(shell.latestRunStartedAt ?? "") || 0,
    Date.parse(shell.latestRunCompletedAt ?? "") || 0,
    Date.parse(shell.updatedAt) || 0,
  );
}

/* The four sidebar views are pure over a list of shells: the daemon-fed projection
 * passes its own list, so what a test pins and what the window draws is one rule. */

/** Parse each row's timestamp once per selection, rather than on every sort
 * comparison. Keys live only for this call, so updates cannot leave stale order. */
function newestFirst(shells: ThreadShell[], time: (shell: ThreadShell) => number): ThreadShell[] {
  return shells
    .map((shell) => ({ shell, at: time(shell) }))
    .sort((left, right) => right.at - left.at || left.shell.id.localeCompare(right.shell.id))
    .map((entry) => entry.shell);
}

export function workingFrom(shells: ThreadShell[], nowMs: number): ThreadShell[] {
  return newestFirst(shells.filter((shell) => !isSettled(shell) && isThreadWorking(shell, nowMs)), sendTimeMs);
}

/** Neither working nor settled: idle threads waiting to be picked up again.
 * `nowMs` is a parameter, not `Date.now()`, so callers keep the grace period
 * live: a component that reads a ticking clock re-runs this as it expires. */
export function activeFrom(shells: ThreadShell[], nowMs: number = Date.now()): ThreadShell[] {
  return newestFirst(shells.filter((shell) => !isSettled(shell) && !isThreadWorking(shell, nowMs)), sendTimeMs);
}

/** Threads the Settled shelf lists; `olderCount` is what it leaves out. */
export function settledFrom(
  shells: ThreadShell[],
  limit = SETTLED_SHELF_LIMIT,
): { listed: ThreadShell[]; olderCount: number } {
  const settled = newestFirst(
    shells.filter((shell) => isSettled(shell)),
    (shell) => Date.parse(shell.settledAt ?? shell.updatedAt) || 0,
  );
  return { listed: settled.slice(0, limit), olderCount: Math.max(0, settled.length - limit) };
}

export function pinnedFrom(shells: ThreadShell[]): ThreadShell[] {
  return newestFirst(shells.filter((shell) => shell.pinnedAt !== null), (shell) => Date.parse(shell.createdAt) || 0);
}

/** The Archived shelf, most recently archived first. Same shape as `settledFrom`
 * because the sidebar draws it the same way: a limit, and a count of what the
 * limit left out. Archiving is a shelf, not a status — an archived thread keeps
 * whatever its last run left it as, so it is not counted in Active, Working or
 * Settled as well. */
export function archivedFrom(
  shells: ThreadShell[],
  limit = ARCHIVED_SHELF_LIMIT,
): { listed: ThreadShell[]; olderCount: number } {
  const archived = newestFirst(
    shells.filter((shell) => shell.archivedAt !== null),
    (shell) => Date.parse(shell.archivedAt ?? shell.updatedAt) || 0,
  );
  return { listed: archived.slice(0, limit), olderCount: Math.max(0, archived.length - limit) };
}

/* --------------------------------------------------------------------------
 * Which thread this window is looking at.
 * ------------------------------------------------------------------------ */

const activeId = signal<string | null>(null);

export function activeThreadId(): string | null {
  return activeId();
}

export function setActiveThread(id: string | null): void {
  activeId.set(id);
}

/** The completions the person has dismissed, keyed by thread, recording the
 * completion it dismissed: a run that ends as completed shows the mark again,
 * even for a thread dismissed by an earlier run. Kept in storage, so a mark
 * dismissed in one window stays dismissed in the next. */
const DONE_MARK_STORAGE_KEY = "done_mark_dismissed";

const doneMarkDismissed = signal<Record<string, string>>({});

function storeDoneMarks(): void {
  void Storage.setItem(DONE_MARK_STORAGE_KEY, JSON.stringify(doneMarkDismissed())).catch(() => {});
}

/** Clicking the session dismisses the mark it left: the person is looking at it. */
export function dismissDoneMark(shell: ThreadShell): void {
  if (shell.latestRunCompletedAt === null) return;
  doneMarkDismissed.set({ ...doneMarkDismissed(), [shell.id]: shell.latestRunCompletedAt });
  storeDoneMarks();
}

/** Whether the row carries the "done" mark: the run ended as completed, and the
 * person has not clicked the session since. */
export function doneMarkVisible(shell: ThreadShell): boolean {
  return isDone(shell) && doneMarkDismissed()[shell.id] !== shell.latestRunCompletedAt;
}

/** A done mark on the thread the active window is looking at is already read:
 * the completion happened in front of the person, or the window came back to
 * it while that thread was on screen. */
export function dismissWatchedDoneMark(shell: ThreadShell | null, active: boolean): void {
  if (!active || shell === null || shell.id !== activeThreadId()) return;
  if (!doneMarkVisible(shell)) return;
  dismissDoneMark(shell);
}

/** The dismissals a previous window kept, applied once per launch. A read that
 * fails, or holds something that is not a completion word, leaves the marks
 * visible, which is the safe default. */
export async function restoreDoneMarks(): Promise<void> {
  try {
    const raw = await Storage.getItem(DONE_MARK_STORAGE_KEY);
    if (raw === null) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
    const next: Record<string, string> = {};
    for (const [threadId, completedAt] of Object.entries(parsed)) {
      if (threadId === "" || typeof completedAt !== "string" || completedAt === "") continue;
      next[threadId] = completedAt;
    }
    doneMarkDismissed.set(next);
  } catch {
    return;
  }
}
