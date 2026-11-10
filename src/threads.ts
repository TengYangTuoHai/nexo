/**
 * The sidebar's session state: a thread-shell projection over Pi's RPC event log.
 *
 * Three separate things, deliberately not mixed:
 *  - a durable, sequenced event log (`nexo.threads.log.v1`), the source of truth;
 *  - a projection snapshot (`nexo.threads.snapshot.v1`) plus the cursor of the last
 *    event folded into it — load = snapshot at N, then apply log events with seq > N;
 *  - the derived sidebar state: `working` is computed (with an exit grace), `settled`
 *    is an explicit override with a timestamp.
 */

import { signal, Storage } from "nsh";
import { AUTO_SETTLE_AFTER_DAYS as PROTOCOL_AUTO_SETTLE_AFTER_DAYS } from "./protocol";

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

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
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
};

/** One tool call, as the transcript shows it. `name` and `args` come from the
 * call; `failed` and `running` from whether a result came back and what it said —
 * Pi's `toolResult` message (history) or `tool_execution_end` (live). */
export type ToolCallRow = {
  id: string;
  name: string;
  args: Record<string, unknown> | null;
  /** Unix ms of the message that asked for it. */
  at: number | null;
  failed: boolean;
  running: boolean;
  /** What the tool printed, clipped to `OUTPUT_CHARS`. Kept in memory only: Pi
   * hands the same text back in the `toolResult` message when the thread is read
   * again, so it is not worth writing to disk. */
  output?: string;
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
  expiresAt: string | null;
  createdAt: string;
};

/** One sidebar row: everything the list needs, nothing the detail needs. */
export type ThreadShell = {
  id: string;
  title: string;
  project: string;
  branch: string | null;
  /** The managed worktree this thread runs in, null for the project's own checkout. */
  worktreePath: string | null;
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
  createdAt: string;
  updatedAt: string;
};

type ThreadRecord = { shell: ThreadShell; messages: ChatMessage[] };
type LogRecord = { seq: number; epoch: string; event: Record<string, unknown> };
type Snapshot = {
  version: number;
  cursor: number;
  savedAt: string;
  activeId: string | null;
  order: string[];
  records: Record<string, ThreadRecord>;
};

/** Exported for the test that checks what does and does not reach disk. */
export const SNAPSHOT_KEY = "nexo.threads.snapshot.v1";
const LOG_KEY = "nexo.threads.log.v1";
const SNAPSHOT_VERSION = 1;
const LOG_CAP = 400;
const MESSAGES_PER_THREAD = 200;

/** How long a thread keeps reading as working after its run ends. Pi can settle a
 * turn a moment before its continuation starts; without this the row flickers out
 * of Working and back in. */
export const WORKING_EXIT_GRACE_MS = 2_000;
/** Idle threads settle themselves, so the list stays a to-do list.
 *
 * The daemon owns that decision and runs the sweep; this is the same number read
 * from the protocol, so the shelf a client draws and the sweep that fills it
 * cannot drift apart. `applyAutoSettle` is the old GUI-side sweep, kept only while
 * the sidebar still reads its rows from here; it goes with that path. */
export const AUTO_SETTLE_AFTER_DAYS = PROTOCOL_AUTO_SETTLE_AFTER_DAYS;
/** Rows the Settled shelf holds; the rest are counted, not listed. */
export const SETTLED_SHELF_LIMIT = 25;

const records = signal<Record<string, ThreadRecord>>({});
const order = signal<string[]>([]);
const activeId = signal<string | null>(null);
const loaded = signal(false);
/** Ticks whenever a shell changes, so selectors re-run. */
const revision = signal(0);

let log: LogRecord[] = [];
let logFrom = 1;
let lastSeq = 0;
let appliedCursor = 0;
let logTimer: ReturnType<typeof setTimeout> | null = null;
let snapshotTimer: ReturnType<typeof setTimeout> | null = null;

const nowIso = () => new Date().toISOString();

export function threadsLoaded(): boolean {
  return loaded();
}

export function activeThreadId(): string | null {
  return activeId();
}

export function threadIds(): string[] {
  order();
  revision();
  return order();
}

export function shellOf(id: string): ThreadShell | null {
  revision();
  return records()[id]?.shell ?? null;
}

export function messagesOf(id: string): ChatMessage[] {
  revision();
  return records()[id]?.messages ?? [];
}

export function activeShell(): ThreadShell | null {
  const id = activeId();
  return id === null ? null : shellOf(id);
}

function newShell(project: string, title: string): ThreadShell {
  const at = nowIso();
  return {
    id: `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    project,
    branch: null,
    worktreePath: null,
    sessionFile: null,
    sessionId: null,
    model: null,
    thinkingLevel: null,
    status: "idle",
    activityRunStatus: null,
    activityRunStartedAt: null,
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    runEndedAt: null,
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserAuthoredMessageAt: null,
    itemCount: 0,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    pinnedAt: null,
    createdAt: at,
    updatedAt: at,
  };
}

/** Adds a thread and makes it the active one. */
export function createThread(project: string, title = "New thread"): string {
  const shell = newShell(project, title);
  records.set({ ...records(), [shell.id]: { shell, messages: [] } });
  order.set([...order(), shell.id]);
  activeId.set(shell.id);
  revision.update((n) => n + 1);
  scheduleSnapshot();
  return shell.id;
}

export function setActiveThread(id: string | null): void {
  activeId.set(id);
}

/** Records where a thread runs: its branch and, for a managed checkout, its path. */
export function setThreadWorkspace(
  id: string,
  workspace: { branch: string | null; worktreePath: string | null },
): void {
  const current = records()[id];
  if (!current) return;
  records.set({
    ...records(),
    [id]: {
      ...current,
      shell: {
        ...current.shell,
        branch: workspace.branch,
        worktreePath: workspace.worktreePath,
        updatedAt: nowIso(),
      },
    },
  });
  revision.update((n) => n + 1);
  scheduleSnapshot();
}

function updateActive(mutate: (shell: ThreadShell) => ThreadShell): void {
  const id = activeId();
  if (id === null) return;
  const current = records()[id];
  if (!current) return;
  const next = mutate({ ...current.shell });
  next.updatedAt = nowIso();
  records.set({ ...records(), [id]: { ...current, shell: next } });
  revision.update((n) => n + 1);
}

function pushMessage(id: string, message: ChatMessage): void {
  const current = records()[id];
  if (!current) return;
  const messages = [...current.messages, message].slice(-MESSAGES_PER_THREAD);
  records.set({ ...records(), [id]: { ...current, messages } });
  revision.update((n) => n + 1);
}

export function setMessages(id: string, messages: ChatMessage[]): void {
  const current = records()[id];
  if (!current) return;
  records.set({ ...records(), [id]: { ...current, messages: messages.slice(-MESSAGES_PER_THREAD) } });
  revision.update((n) => n + 1);
  scheduleSnapshot();
}

/** Marks a tool call finished on the message that asked for it: Pi's result can
 * reach the client after that message was recorded. */
export function finishCall(
  id: string,
  callId: string,
  failed: boolean,
  output?: string,
): void {
  const current = records()[id];
  if (!current) return;
  let touched = false;
  const messages = current.messages.map((message) => {
    if (!message.calls?.some((call) => call.id === callId && call.running)) return message;
    touched = true;
    return {
      ...message,
      calls: message.calls!.map((call) =>
        call.id === callId
          ? {
              ...call,
              running: false,
              failed,
              ...(output ? { output: clip(output, OUTPUT_CHARS) } : {}),
            }
          : call,
      ),
    };
  });
  if (!touched) return;
  records.set({ ...records(), [id]: { ...current, messages } });
  revision.update((n) => n + 1);
}

export function renameThread(id: string, title: string): void {
  const current = records()[id];
  /* T3 Code's rename rule, kept here so every caller shares it: a blank title is
   * rejected, and an unchanged one is a no-op rather than a fresh `updatedAt`. */
  const next = title.trim();
  if (!current || next === "" || current.shell.title === next) return;
  records.set({
    ...records(),
    [id]: { ...current, shell: { ...current.shell, title: next, updatedAt: nowIso() } },
  });
  revision.update((n) => n + 1);
  scheduleSnapshot();
}

export function settleThread(id: string): void {
  const current = records()[id];
  if (!current || current.shell.settledOverride === "settled") return;
  records.set({
    ...records(),
    [id]: {
      ...current,
      shell: {
        ...current.shell,
        settledOverride: "settled",
        settledAt: nowIso(),
        activityRunStatus: null,
        updatedAt: nowIso(),
      },
    },
  });
  revision.update((n) => n + 1);
  scheduleSnapshot();
}

export function unsettleThread(id: string): void {
  const current = records()[id];
  if (!current || current.shell.settledOverride === "active") return;
  records.set({
    ...records(),
    [id]: {
      ...current,
      shell: {
        ...current.shell,
        settledOverride: "active",
        unsettledAt: nowIso(),
        settledAt: null,
        updatedAt: nowIso(),
      },
    },
  });
  revision.update((n) => n + 1);
  scheduleSnapshot();
}

export function togglePin(id: string): void {
  const current = records()[id];
  if (!current) return;
  records.set({
    ...records(),
    [id]: { ...current, shell: { ...current.shell, pinnedAt: current.shell.pinnedAt ? null : nowIso() } },
  });
  revision.update((n) => n + 1);
  scheduleSnapshot();
}

/* --------------------------------------------------------------------------
 * Working / Settled: derived vs. explicit.
 * ------------------------------------------------------------------------ */

/** A thread is working while a run is active, for a grace after it ends, and
 * never while it is blocked waiting on the user. */
export function isThreadWorking(shell: ThreadShell, nowMs: number): boolean {
  if (shell.pendingRuntimeRequest !== null) return false;
  if (shell.activityRunStatus !== null) return true;
  const endedAt = shell.runEndedAt === null ? Number.NaN : Date.parse(shell.runEndedAt);
  return Number.isFinite(endedAt) && nowMs - endedAt < WORKING_EXIT_GRACE_MS;
}

export function isSettled(shell: ThreadShell): boolean {
  return shell.settledOverride === "settled";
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

/* The four sidebar views are pure over a list of shells, with a thin wrapper that
 * reads this module's own records. The daemon-fed projection (`daemonProjection`)
 * passes its own list, so both paths sort and filter by the same rule. */

export function workingFrom(shells: ThreadShell[], nowMs: number): ThreadShell[] {
  return shells
    .filter((shell) => !isSettled(shell) && isThreadWorking(shell, nowMs))
    .sort((left, right) => sendTimeMs(right) - sendTimeMs(left) || left.id.localeCompare(right.id));
}

export function workingThreads(nowMs: number): ThreadShell[] {
  return workingFrom(listedShells(), nowMs);
}

/** Neither working nor settled: idle threads waiting to be picked up again.
 * `nowMs` is a parameter, not `Date.now()`, so callers keep the grace period
 * live: a component that reads a ticking clock re-runs this as it expires. */
export function activeFrom(shells: ThreadShell[], nowMs: number = Date.now()): ThreadShell[] {
  return shells
    .filter((shell) => !isSettled(shell) && !isThreadWorking(shell, nowMs))
    .sort((left, right) => sendTimeMs(right) - sendTimeMs(left) || left.id.localeCompare(right.id));
}

export function activeThreads(nowMs: number = Date.now()): ThreadShell[] {
  return activeFrom(listedShells(), nowMs);
}

/** Threads the Settled shelf lists; `olderCount` is what it leaves out. */
export function settledFrom(
  shells: ThreadShell[],
  limit = SETTLED_SHELF_LIMIT,
): { listed: ThreadShell[]; olderCount: number } {
  const settled = shells
    .filter((shell) => isSettled(shell))
    .sort(
      (left, right) =>
        (Date.parse(right.settledAt ?? right.updatedAt) || 0) -
          (Date.parse(left.settledAt ?? left.updatedAt) || 0) || left.id.localeCompare(right.id),
    );
  return { listed: settled.slice(0, limit), olderCount: Math.max(0, settled.length - limit) };
}

export function settledThreads(limit = SETTLED_SHELF_LIMIT): { listed: ThreadShell[]; olderCount: number } {
  return settledFrom(listedShells(), limit);
}

export function pinnedFrom(shells: ThreadShell[]): ThreadShell[] {
  return shells.filter((shell) => shell.pinnedAt !== null);
}

export function pinnedThreads(): ThreadShell[] {
  return pinnedFrom(listedShells());
}

function listedShells(): ThreadShell[] {
  return threadIds()
    .map((id) => shellOf(id))
    .filter((shell): shell is ThreadShell => shell !== null);
}

/** Mirrors the server-side candidate filter: never settle something pinned,
 * overridden, still running, or waiting on the user. */
export function applyAutoSettle(nowMs: number, days = AUTO_SETTLE_AFTER_DAYS): number {
  const cutoff = nowMs - days * 24 * 60 * 60 * 1000;
  let settled = 0;
  for (const id of threadIds()) {
    const shell = shellOf(id);
    if (shell === null) continue;
    if (shell.pinnedAt !== null || shell.settledOverride !== null) continue;
    if (shell.pendingRuntimeRequest !== null || shell.activityRunStatus !== null) continue;
    if (isThreadWorking(shell, nowMs)) continue;
    if (lastActivityMs(shell) >= cutoff) continue;
    settleThread(id);
    settled += 1;
  }
  return settled;
}

/* --------------------------------------------------------------------------
 * The reducer: one Pi RPC event onto the active thread's shell.
 * ------------------------------------------------------------------------ */

/** Pi's message body: content blocks, or one plain string. */
export type MessageContent = string | Array<{
  type?: string;
  text?: string;
  /** A thinking block: Pi's `ThinkingContent` (docs/message-types.md). */
  thinking?: string;
  /** A tool call block: Pi's `ToolCall` (docs/message-types.md). */
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
}>;

type PiEvent = {
  type?: string;
  command?: string;
  method?: string;
  id?: string;
  success?: boolean;
  aborted?: boolean;
  message?: {
    role?: string;
    content?: MessageContent;
    stopReason?: string;
    timestamp?: number;
    toolCallId?: string;
    toolName?: string;
    isError?: boolean;
  };
  toolName?: string;
  toolCallId?: string;
  args?: unknown;
  isError?: boolean;
  result?: unknown;
  data?: {
    sessionFile?: string;
    sessionId?: string;
    sessionName?: string;
    model?: { id?: string; name?: string; provider?: string };
    thinkingLevel?: string;
    disposition?: string;
    cancelled?: boolean;
    messages?: Array<{
      role?: string;
      content?: MessageContent;
      timestamp?: number;
      toolCallId?: string;
      toolName?: string;
      isError?: boolean;
    }>;
  };
};

/** Only these block Pi until the client answers; the rest are notifications. */
const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);

export function isExtensionDialog(event: { method?: string }): boolean {
  return DIALOG_METHODS.has(event.method ?? "");
}

/** One `extension_ui_request` into the question the UI draws.
 *
 * The dialog's own fields are read off the raw event, not the typed one: Pi puts
 * a `confirm`'s body in `message`, which elsewhere in the stream is a transcript
 * row, so no single declared shape covers both.
 *
 * Pi's `timeout` is its own deadline in ms, counted from when it sent the request;
 * the GUI's clock is what it has, so the expiry is measured from when this event
 * was recorded. That is never earlier than Pi's own deadline, so the UI never says
 * "Pi decided on its own" before it has. */
function pendingFromEvent(raw: Record<string, unknown>, seq: number, at: string): PendingRuntimeRequest {
  const text = (key: string): string | null => {
    const value = raw[key];
    return typeof value === "string" ? value : null;
  };
  const timeout = typeof raw.timeout === "number" && Number.isFinite(raw.timeout) ? raw.timeout : null;
  return {
    id: String(raw.id ?? seq),
    kind: text("method") ?? "dialog",
    title: text("title"),
    message: text("message"),
    placeholder: text("placeholder"),
    prefill: text("prefill"),
    options: Array.isArray(raw.options)
      ? raw.options.filter((option): option is string => typeof option === "string")
      : [],
    expiresAt: timeout === null ? null : new Date(Date.now() + timeout).toISOString(),
    createdAt: at,
  };
}

/** A message's text. Pi sends `content` as blocks, but a plain string too
 * (`docs/json.md`: `{"role":"user","content":"Review this repository"}`), so
 * reading it as an array alone throws and drops the whole event batch. */
export function contentText(content: MessageContent | undefined): string {
  if (typeof content === "string") return content;
  return (content ?? [])
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text ?? "")
    .join("");
}

/** The tool calls a message asked for, in source order. */
export function contentCalls(content: MessageContent | undefined): { id: string; name: string; args: Record<string, unknown> | null }[] {
  if (typeof content === "string" || !content) return [];
  return content
    .filter((block) => block.type === "toolCall" && typeof block.name === "string")
    .map((block) => ({
      id: block.id ?? "",
      name: block.name as string,
      args: block.arguments && typeof block.arguments === "object" ? block.arguments : null,
    }));
}

/** What a model thought before it spoke, in source order. */
export function contentThoughts(content: MessageContent | undefined): string[] {
  if (typeof content === "string" || !content) return [];
  return content
    .filter((block) => block.type === "thinking" && typeof block.thinking === "string")
    .map((block) => (block.thinking as string).trim())
    .filter((text) => text !== "");
}

/** How much of a tool's output and of a thought a row keeps. Both are only ever
 * read on demand, one at a time, and Pi can hand either back when the thread is
 * read again — so a row holds the start of them, not all of them. */
const OUTPUT_CHARS = 2000;
const THOUGHT_CHARS = 4000;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…`;
}

/** A tool result as text: Pi's result is `{ content }` of blocks, but a bare
 * string or an unknown shape can come through an extension's tool. */
export function resultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (Array.isArray(result)) return result.map(resultText).join("");
  if (result && typeof result === "object") {
    const content = (result as { content?: unknown }).content;
    if (content !== undefined) return contentText(content as MessageContent);
    try {
      return JSON.stringify(result) ?? "";
    } catch {
      return "";
    }
  }
  return result === undefined || result === null ? "" : String(result);
}

function messageText(event: PiEvent): string {
  return contentText(event.message?.content);
}

/** Pi's `Model` object, narrowed to what a shell keeps. A model Pi reports
 * without a provider or id cannot be aimed at again, so it is not kept. */
function modelFromPi(raw: unknown): ThreadModel | null {
  if (typeof raw !== "object" || raw === null) return null;
  const model = raw as { id?: unknown; name?: unknown; provider?: unknown };
  if (typeof model.id !== "string" || typeof model.provider !== "string") return null;
  return {
    provider: model.provider,
    id: model.id,
    name: typeof model.name === "string" && model.name !== "" ? model.name : model.id,
  };
}

/** Folds one event into the projection. Idempotent for a given `seq`. */
export function applyEvent(seq: number, raw: Record<string, unknown>): void {
  if (seq <= appliedCursor) return;
  appliedCursor = seq;
  const event = raw as PiEvent;
  const at = nowIso();

  if (event.type === "response" && event.command === "get_state" && event.success) {
    updateActive((shell) => ({
      ...shell,
      sessionFile: event.data?.sessionFile ?? shell.sessionFile,
      sessionId: event.data?.sessionId ?? shell.sessionId,
      title: event.data?.sessionName && shell.title === "New thread" ? event.data.sessionName : shell.title,
      /* Pi is the source of truth for what a session runs with, so the shell
       * mirrors its answer instead of keeping a choice the app made. */
      model: modelFromPi(event.data?.model) ?? shell.model,
      thinkingLevel: event.data?.thinkingLevel ?? shell.thinkingLevel,
    }));
    return;
  }

  /* Pi answers `set_model` with the model it switched to — the object itself,
   * not wrapped — which is what the trigger and the details row should show. */
  if (event.type === "response" && event.command === "set_model" && event.success) {
    const model = modelFromPi(event.data?.model ?? event.data);
    if (model !== null) updateActive((shell) => ({ ...shell, model }));
    return;
  }

  if (event.type === "response" && event.command === "get_messages" && event.success) {
    const id = activeId();
    const stored = event.data?.messages ?? [];
    /* A tool call's own outcome lives in the `toolResult` message that answers it,
     * which is not a row of the transcript — it only says how the call ended and
     * what it printed. */
    const resultByCall = new Map<string, { failed: boolean; output: string }>();
    for (const message of stored) {
      if (message.role === "toolResult" && typeof message.toolCallId === "string") {
        resultByCall.set(message.toolCallId, {
          failed: message.isError === true,
          output: clip(contentText(message.content), OUTPUT_CHARS),
        });
      }
    }
    const mapped = stored
      .filter((message) => message.role === "user" || message.role === "assistant")
      .map((message, index) => {
        const at = typeof message.timestamp === "number" ? message.timestamp : null;
        const calls = contentCalls(message.content).map((call) => {
          const result = resultByCall.get(call.id);
          return {
            id: call.id,
            name: call.name,
            args: call.args,
            at,
            failed: result?.failed === true,
            /* No `toolResult` for it yet: the run is still inside it, or Pi ended
             * before one was written. */
            running: !resultByCall.has(call.id),
            ...(result && result.output !== "" ? { output: result.output } : {}),
          };
        });
        const thoughts = contentThoughts(message.content).map((text) => clip(text, THOUGHT_CHARS));
        return {
          id: `${id ?? "thread"}-${index}`,
          role: message.role as "user" | "assistant",
          text: contentText(message.content),
          /* Pi's message timestamps are Unix ms (docs/message-types.md); a row it
           * sends without one simply shows no timestamp. */
          at,
          ...(calls.length > 0 ? { calls } : {}),
          ...(thoughts.length > 0 ? { thoughts } : {}),
        };
      })
      /* A message that asked for tools is a row even when it said nothing. */
      .filter((message) => message.text !== "" || (message.calls?.length ?? 0) > 0);
    if (id !== null && mapped.length > 0) setMessages(id, mapped);
    return;
  }

  if (event.type === "agent_start") {
    updateActive((shell) => ({
      ...shell,
      status: "running",
      activityRunStatus: "running",
      activityRunStartedAt: at,
      latestRunRequestedAt: shell.latestRunRequestedAt ?? at,
      latestRunStartedAt: at,
      latestRunCompletedAt: null,
      runEndedAt: null,
    }));
    return;
  }

  if (event.type === "response" && event.command === "prompt" && event.success) {
    updateActive((shell) => ({
      ...shell,
      status: event.data?.disposition === "handled" ? shell.status : "queued",
      latestRunRequestedAt: shell.latestRunRequestedAt ?? at,
      runEndedAt: null,
    }));
    return;
  }

  if (event.type === "message_end") {
    const role = event.message?.role;
    if (role === "user") {
      updateActive((shell) => ({ ...shell, itemCount: shell.itemCount + 1, latestUserAuthoredMessageAt: at }));
    } else if (role) {
      const text = messageText(event);
      updateActive((shell) => ({
        ...shell,
        itemCount: shell.itemCount + 1,
        latestVisibleMessage: text ? { role, text: text.slice(0, 200), updatedAt: at } : shell.latestVisibleMessage,
      }));
    }
    return;
  }

  if (event.type === "agent_settled" || event.type === "process_exit") {
    const stopped = event.type === "process_exit";
    updateActive((shell) => ({
      ...shell,
      status: stopped ? "interrupted" : "completed",
      activityRunStatus: null,
      latestRunCompletedAt: at,
      runEndedAt: at,
    }));
    return;
  }

  if (event.type === "response" && event.command === "abort") {
    updateActive((shell) => ({
      ...shell,
      status: event.aborted ? "cancelled" : shell.status,
      activityRunStatus: null,
      latestRunCompletedAt: at,
      runEndedAt: at,
    }));
    return;
  }

  if (event.type === "extension_ui_request") {
    if (!isExtensionDialog(event)) return;
    updateActive((shell) => ({
      ...shell,
      status: "waiting",
      activityRunStatus: "waiting",
      pendingRuntimeRequest: pendingFromEvent(raw, seq, at),
    }));
    return;
  }

  if (event.type === "extension_ui_response") {
    updateActive((shell) => ({
      ...shell,
      pendingRuntimeRequest: null,
      status: shell.activityRunStatus === "waiting" ? "running" : shell.status,
    }));
    return;
  }
}

/** Records a user prompt in the transcript and on the shell. `intent` is what
 * the composer sent it as; an echo from Pi that this client did not send has none. */
export function recordUserMessage(id: string, text: string, intent?: PromptIntent): void {
  const atMs = Date.now();
  const at = new Date(atMs).toISOString();
  pushMessage(id, {
    id: `user-${at}-${messageSeq++}`,
    role: "user",
    text,
    at: atMs,
    ...(intent === undefined ? {} : { intent }),
  });
  const current = records()[id];
  if (!current) return;
  records.set({
    ...records(),
    [id]: {
      ...current,
      shell: {
        ...current.shell,
        itemCount: current.shell.itemCount + 1,
        latestUserAuthoredMessageAt: at,
        latestVisibleMessage: { role: "user", text: text.slice(0, 200), updatedAt: at },
        settledOverride: current.shell.settledOverride === "settled" ? "active" : current.shell.settledOverride,
        unsettledAt: current.shell.settledOverride === "settled" ? at : current.shell.unsettledAt,
        updatedAt: at,
      },
    },
  });
  revision.update((n) => n + 1);
}

/** Appends an assistant message (streamed text is folded into one row). */
export function recordAssistantMessage(
  id: string,
  text: string,
  at?: number,
  calls?: ToolCallRow[],
  thoughts?: string[],
): void {
  if (text === "" && (calls?.length ?? 0) === 0 && (thoughts?.length ?? 0) === 0) return;
  pushMessage(id, {
    id: `assistant-${Date.now()}-${messageSeq++}`,
    role: "assistant",
    text,
    at: at ?? Date.now(),
    ...(calls && calls.length > 0 ? { calls } : {}),
    ...(thoughts && thoughts.length > 0
      ? { thoughts: thoughts.map((thought) => clip(thought, THOUGHT_CHARS)) }
      : {}),
  });
}

/** Keeps a message id unique when two land in the same millisecond. */
let messageSeq = 0;
/* --------------------------------------------------------------------------
 * Durability: log first, snapshot behind it.
 * ------------------------------------------------------------------------ */

function scheduleLog(): void {
  if (logTimer !== null) return;
  logTimer = setTimeout(() => {
    logTimer = null;
    void Storage.setItem(LOG_KEY, JSON.stringify({ from: logFrom, lastSeq, entries: log }));
  }, 250);
}

function scheduleSnapshot(): void {
  if (snapshotTimer !== null) return;
  snapshotTimer = setTimeout(() => {
    snapshotTimer = null;
    void saveSnapshot();
  }, 1200);
}

export async function saveSnapshot(): Promise<void> {
  const snapshot: Snapshot = {
    version: SNAPSHOT_VERSION,
    cursor: appliedCursor,
    savedAt: nowIso(),
    activeId: activeId(),
    order: order(),
    /* What a tool printed stays out of the snapshot: it is the bulk of a
     * transcript's bytes, it is only read when a row is opened, and Pi hands it
     * back in the `toolResult` message when the thread is opened again. */
    records: withoutToolOutput(records()),
  };
  try {
    await Storage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    // Quota or a failed write leaves the in-memory projection usable; the log
    // still holds what the snapshot missed.
  }
}

/** Snapshot at N, then the log's events after N. */
export async function loadStore(): Promise<{ restored: number; replayed: number }> {
  let snapshot: Snapshot | null = null;
  try {
    const raw = await Storage.getItem(SNAPSHOT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Snapshot;
      if (parsed.version === SNAPSHOT_VERSION) snapshot = parsed;
    }
  } catch {
    snapshot = null;
  }

  let entries: LogRecord[] = [];
  try {
    const rawLog = await Storage.getItem(LOG_KEY);
    if (rawLog) {
      const parsed = JSON.parse(rawLog) as { from: number; lastSeq: number; entries: LogRecord[] };
      entries = Array.isArray(parsed.entries) ? parsed.entries : [];
      logFrom = parsed.from ?? 1;
      lastSeq = parsed.lastSeq ?? 0;
    }
  } catch {
    entries = [];
  }

  if (snapshot) {
    /* An older snapshot has no workspace fields; read them as unset rather than
     * letting `undefined` leak into a shell the UI then compares against null. */
    const restoredRecords: Record<string, ThreadRecord> = {};
    for (const [id, record] of Object.entries(snapshot.records ?? {})) {
      restoredRecords[id] = {
        ...record,
        shell: {
          ...record.shell,
          worktreePath: record.shell.worktreePath ?? null,
          /* A snapshot from before the model mirror has no model to restore;
           * the next `get_state` fills it in. */
          model: record.shell.model ?? null,
          thinkingLevel: record.shell.thinkingLevel ?? null,
        },
      };
    }
    records.set(restoredRecords);
    order.set(snapshot.order ?? Object.keys(restoredRecords));
    appliedCursor = snapshot.cursor ?? 0;
    const restored = snapshot.activeId ?? null;
    if (restored !== null && (snapshot.records ?? {})[restored]) activeId.set(restored);

    /* A run cannot outlive the process that ran it: mark it interrupted rather
     * than letting the sidebar keep showing a spinner. */
    const recovered: Record<string, ThreadRecord> = { ...records() };
    let changed = false;
    for (const [id, record] of Object.entries(recovered)) {
      if (record.shell.activityRunStatus === null) continue;
      recovered[id] = {
        ...record,
        shell: {
          ...record.shell,
          status: "interrupted",
          activityRunStatus: null,
          latestRunCompletedAt: nowIso(),
          runEndedAt: nowIso(),
        },
      };
      changed = true;
    }
    if (changed) records.set(recovered);
  }

  const first = entries.find((entry) => entry.seq > appliedCursor);
  if (!snapshot && first) logFrom = first.seq;
  log = entries.filter((entry) => entry.seq >= logFrom);

  let replayed = 0;
  for (const entry of entries) {
    if (entry.seq <= appliedCursor) continue;
    applyEvent(entry.seq, entry.event);
    replayed += 1;
  }
  lastSeq = Math.max(lastSeq, appliedCursor);
  loaded.set(true);
  return { restored: order().length, replayed };
}

/** The single entry point the UI uses for a live Pi event: append, then apply. */
export function ingest(epoch: string, event: Record<string, unknown>): number {
  /* The log's high-water mark never falls behind what the projection has folded
   * in, or a replayed event would be dropped as already applied. */
  const seq = Math.max(lastSeq, appliedCursor) + 1;
  lastSeq = seq;
  log.push({ seq, epoch, event });
  if (log.length > LOG_CAP) {
    log = log.slice(log.length - LOG_CAP);
    logFrom = log[0]?.seq ?? logFrom;
  }
  applyEvent(seq, event);
  scheduleLog();
  scheduleSnapshot();
  return seq;
}

/** Drops what the tools printed from a copy of the records, for disk. */
function withoutToolOutput(all: Record<string, ThreadRecord>): Record<string, ThreadRecord> {
  return Object.fromEntries(
    Object.entries(all).map(([id, record]) => [
      id,
      {
        ...record,
        messages: record.messages.map((message) =>
          message.calls
            ? {
                ...message,
                calls: message.calls.map(({ output: _output, ...call }) => call),
              }
            : message,
        ),
      },
    ]),
  );
}

/** The snapshot's own cursor: what the projection already contains. */
export function projectionCursor(): number {
  return appliedCursor;
}

export function logWindow(): { from: number; to: number; size: number } {
  return { from: logFrom, to: lastSeq, size: log.length };
}

export async function flushStore(): Promise<void> {
  if (logTimer !== null) {
    clearTimeout(logTimer);
    logTimer = null;
  }
  if (snapshotTimer !== null) {
    clearTimeout(snapshotTimer);
    snapshotTimer = null;
  }
  await Storage.setItem(LOG_KEY, JSON.stringify({ from: logFrom, lastSeq, entries: log }));
  await saveSnapshot();
}
