/**
 * The GUI's copy of the daemon's projection.
 *
 * The daemon sends whole entities, not diffs: a `ThreadEvent` says "this thread
 * now looks like this", and the client replaces its row. That makes this module
 * small — there is no fold, no ordering of partial updates to get right, no
 * replay logic — but it does mean every field the sidebar and the transcript read
 * has to come from a protocol row. Where the protocol has no answer, this file
 * says so rather than inventing one.
 *
 * Two things are deliberately not here:
 *   - the rules for what counts as working, settled or pinned. Those live in
 *     `threads.ts` and are reused, so the sidebar cannot read one rule while a
 *     test checks another.
 *   - any transport. Events arrive from `daemonClient`; tests hand them over by
 *     hand.
 */

import { signal } from "nsh";
import type { Signal } from "nsh";
import { scopedProjectId } from "./environmentIdentity";
import { DEFAULT_PROJECT_ID } from "./protocol";
import type {
  Call,
  ContentBlock,
  Dialog,
  Message,
  PromptIntent as ProtocolPromptIntent,
  Queue,
  Runtime,
  Run,
  Snapshot,
  ThreadEvent,
  ThreadPage,
  TranscriptPage,
  Job,
  TodoItem,
  ThreadShell as ProtocolThreadShell,
  Usage,
  WorktreeSetup,
} from "./protocol";
import type {
  ChatMessage,
  EnvironmentId,
  MessageAttachment,
  MessagePart,
  PendingRuntimeRequest,
  ThreadModel,
  ThreadShell,
  ToolCallRow,
} from "./threads";
import type { SetupSnapshot } from "./workspace";
import { setupSnapshotFromProtocol } from "./workspace";
import { imageSource } from "./promptImages";
import type { QueuedPrompt } from "./composerQueue";
import { queueSnapshot } from "./composerQueue";
import {
  activeFrom,
  isSettled,
  isThreadWorking,
  lastActivityMs,
  pinnedFrom,
  settledFrom,
  workingFrom,
} from "./threads";

/** One thread's row and transcript, as the UI wants them. */
type VersionSignal = Signal<number>;

type Row = {
  shell: ThreadShell;
  /** The daemon that owns this row. Thread ids are UUIDs from one store; the tag
   * is what routes a command and keeps a snapshot from one environment from
   * retiring another environment's rows. */
  environmentId: EnvironmentId;
  /** The runtime row for this thread, `null` when the daemon has none. The
   * question Pi is blocked on lives here, not on the thread row, because it
   * cannot outlive the process that asked it. */
  runtime: Runtime | null;
  messages: ChatMessage[];
  messageIndex: Map<string, number>;
  runs: Map<string, { run: Run; seq: number }>;
  /** Per-entity accepted sequence numbers for this thread, so retiring or
   * pruning a thread is O(1) instead of scanning a window-global map. */
  versions: Map<string, number>;
  /** Fine-grained reactive signals for this row, bumped at most once per batch. */
  shellSignal: VersionSignal;
  transcriptSignal: VersionSignal;
  metaSignal: VersionSignal;
  nextCursor: string | null;
  snapshotSeq: number;
  generation: number;
  /** Bumped each time this thread's own snapshot replaces its transcript state.
   *  Unlike `generation`, shell rows and events never move it: it is how a read
   *  knows its fresh snapshot has landed. */
  snapshotEpoch: number;
  /** The row Pi is still writing, as it arrived; `null` when nothing is being
   * written. It stays in `messages` — its tool calls are their own entities and
   * attach to the message they belong to — and this is a reference to the same
   * row, kept because the blocks it is being built from are what say how far the
   * stream has got. Cleared the moment the row arrives with `streaming: false`. */
  streaming: Message | null;
  /** Calls whose message has not arrived yet. A call is its own entity, so it can
   * legitimately reach the client first; dropping it would lose a tool call from
   * the transcript for good. */
  waitingCalls: Map<string, Call>;
  /** The worktree setup this thread has in flight, or the last one it finished.
   * `null` means the thread never asked for a checkout, which is an answer. */
  setup: WorktreeSetup | null;
  /** Pi's two queues for this thread, as the daemon mirrors them. `null` means the
   * thread's process has reported no queue, which is an empty queue rather than an
   * unknown one — Pi sends both lists in full whenever either changes. */
  queue: Queue | null;
  /** What this thread has spent, as its agent last reported it. */
  usage: Usage | null;
  /** The background jobs the thread's agent still lists, newest first. */
  jobs: Job[];
  /** The thread's current todo list, whole-value: the latest snapshot wins. */
  todos: TodoItem[];
  /** Bumped whenever anything the transcript's row model can read changes:
   * messages, runs, the shell. A cheap signal for the memo keyed on it, and
   * it costs nothing to bump. */
  viewVersion: number;
  /** Bumped when a finished message changes — the live message grows for
   * free, so it does not count. The cached messages view is keyed on it. */
  messagesVersion: number;
  /** One-slot caches of the stable views the transcript reads. A cache is
   * used exactly while its key is unchanged; a different answer replaces it. */
  messagesCache: { version: number; liveId: string | null; messages: ChatMessage[] } | null;
  streamingCache: { live: Message | null; carried: ChatMessage | undefined; result: StreamingRow | null } | null;
  shellCache: { shell: ThreadShell; dialog: Dialog | null | undefined; result: ThreadShell } | null;
  queueCache: { queue: Queue; value: QueuedPrompt[] } | null;
  setupCache: { setup: WorktreeSetup; value: SetupSnapshot } | null;
  latestRunCache: {
    shell: ThreadShell;
    runId: string;
    status: Run["status"];
    value: Pick<Run, "status" | "startedAtMs" | "completedAtMs">;
  } | null;
  reportedCache: { version: number; liveId: string | null; totals: ReportedOutput } | null;
};

/** An absent queue or an empty transcript is an empty answer, and the empty
 * answer is one reference: a stale-free memo keyed on it must not miss per
 * revision. */
const NO_MESSAGES: ChatMessage[] = [];
const NO_QUEUE: QueuedPrompt[] = [];
const NO_JOBS: Job[] = [];
const NO_TODOS: readonly TodoItem[] = [];

const rows = new Map<string, Row>();
const order: string[] = [];
/** Last accepted `"shell"` seq for deleted threads so older updates cannot
 * resurrect a row once its `Row` (and `row.versions`) has been removed. */
const retiredShellSeqs = new Map<string, number>();
let nextGeneration = 0;

function bump(sig: VersionSignal): void {
  sig.update((value) => value + 1);
}

function bumpRowSignals(row: Row): void {
  bump(row.shellSignal);
  bump(row.transcriptSignal);
  bump(row.metaSignal);
}

type DirtyBatch = {
  shellsGlobal: boolean;
  shell: Set<Row>;
  transcript: Set<Row>;
  meta: Set<Row>;
};

function newBatch(): DirtyBatch {
  return { shellsGlobal: false, shell: new Set(), transcript: new Set(), meta: new Set() };
}

function flushBatch(batch: DirtyBatch): void {
  if (batch.shellsGlobal) bump(shellsRevision);
  for (const row of batch.shell) bump(row.shellSignal);
  for (const row of batch.transcript) bump(row.transcriptSignal);
  for (const row of batch.meta) bump(row.metaSignal);
}

/** Each environment's shell paging cursor. A subscription is per daemon, so its
 * cursor is too; one environment's page must never advance another's. */
const shellPages = new Map<EnvironmentId, { cursor: string | null; generation: number; project: string | null }>();
function shellPage(environmentId: EnvironmentId) {
  let page = shellPages.get(environmentId);
  if (!page) {
    page = { cursor: null, generation: ++nextGeneration, project: null };
    shellPages.set(environmentId, page);
  }
  return page;
}
function acceptOnRow(row: Row, entity: string, seq: number): boolean {
  if ((row.versions.get(entity) ?? -1) >= seq) return false;
  row.versions.set(entity, seq);
  return true;
}
function accept(threadId: string, entity: string, seq: number): boolean {
  const row = rows.get(threadId);
  if (row !== undefined) return acceptOnRow(row, entity, seq);
  if (entity === "shell") {
    if ((retiredShellSeqs.get(threadId) ?? -1) >= seq) return false;
    retiredShellSeqs.set(threadId, seq);
    return true;
  }
  return true;
}
function forgetRowVersions(row: Row, keepShell = false): void {
  if (!keepShell) {
    row.versions.clear();
    return;
  }
  const shellSeq = row.versions.get("shell");
  row.versions.clear();
  if (shellSeq !== undefined) row.versions.set("shell", shellSeq);
}
/** Takes a thread out of this window's projection for good.
 *
 * The shell's version key is left behind on purpose: it is what makes a row update
 * older than the deletion arrive and be refused rather than put the row back.
 * Everything else the thread owned — its transcript, its runtime, its queue — goes
 * with it, because a deleted thread has no screen that can show them.
 */
function retireThread(threadId: string): boolean {
  const row = rows.get(threadId);
  if (row === undefined) return false;
  const shellSeq = row.versions.get("shell");
  if (shellSeq !== undefined) {
    const prior = retiredShellSeqs.get(threadId);
    if (prior === undefined || shellSeq > prior) retiredShellSeqs.set(threadId, shellSeq);
  }
  bumpRowSignals(row);
  rows.delete(threadId);
  const at = order.indexOf(threadId);
  if (at >= 0) order.splice(at, 1);
  return true;
}
function reindex(row: Row): void {
  row.messageIndex.clear();
  row.messages.forEach((message, index) => row.messageIndex.set(message.id, index));
}


/** A question Pi asked, in the shape the UI draws. `timeoutMs` is Pi's own
 * deadline measured from when the daemon saw the request, so the expiry this
 * derives is never earlier than Pi's — past it, Pi has already decided. */
function pendingFromDialog(dialog: Dialog | null | undefined): PendingRuntimeRequest | null {
  if (!dialog) return null;
  return {
    id: dialog.id,
    kind: dialog.kind,
    title: dialog.title,
    message: dialog.message,
    placeholder: dialog.placeholder,
    prefill: dialog.prefill,
    options: dialog.options,
    questions: dialog.questions,
    expiresAt:
      dialog.timeoutMs === null
        ? null
        : iso(dialog.askedAtMs + dialog.timeoutMs) ?? null,
    createdAt: iso(dialog.askedAtMs) ?? requiredIso(dialog.askedAtMs),
  };
}

/** The thread row and the runtime row as one sidebar row.
 *
 * `row.shell.pendingRuntimeRequest` is always `null` — `shellFromProtocol` and
 * `emptyShell` leave it there, because a thread row has no opinion about what its
 * process is waiting on. Putting the two together happens here, so the question
 * has one source (the runtime row) rather than a copy that can outlive it. */
function shellOf(row: Row): ThreadShell {
  const dialog = row.runtime?.dialog;
  const cache = row.shellCache;
  if (cache !== null && cache.shell === row.shell && cache.dialog === dialog) return cache.result;
  const result = dialog === null || dialog === undefined ? row.shell
    : { ...row.shell, pendingRuntimeRequest: pendingFromDialog(dialog) };
  row.shellCache = { shell: row.shell, dialog, result };
  return result;
}

/** Bumped only when thread list membership/order changes or any thread's shell
 * or runtime dialog changes. Streaming transcript deltas and metadata updates
 * wake only the owning row's fine-grained signal instead of the whole sidebar. */
const shellsRevision = signal(0);

/* --------------------------------------------------------- shell observers ---- */

/** One row's shell-level state, announced after every accepted change to it.
 *
 * A listener that needs the change rather than the state keeps what it saw last:
 * the projection reports rows, and "this run just finished" is a fact about two
 * of them, not about the one on hand. */
export type ShellListener = (environmentId: EnvironmentId, shell: ThreadShell) => void;

const shellListeners = new Set<ShellListener>();

/** Listens to every accepted change of a row's shell-level state. Returns the
 * function that stops listening. */
export function onShellChange(listener: ShellListener): () => void {
  shellListeners.add(listener);
  return () => { shellListeners.delete(listener); };
}

/** Reports the merged row, so a question on the runtime row is part of what a
 * listener sees. */
function publishShellChange(environmentId: EnvironmentId, row: Row): void {
  if (shellListeners.size === 0) return;
  const shell = shellOf(row);
  for (const listener of shellListeners) listener(environmentId, shell);
}

/* ------------------------------------------------------------------ mapping ---- */

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

const requiredIso = (ms: number): string => new Date(ms).toISOString();

/** The protocol spells a terminal status `rolledBack`; the app's own vocabulary,
 * and its stored history, use `rolled_back`. One translation, in one place. */
function statusFromProtocol(status: string): ThreadShell["status"] {
  return status === "rolledBack" ? "rolled_back" : (status as ThreadShell["status"]);
}

/* A run is "still going" to the sidebar while it is queued, preparing, starting or
 * running. `queued` belongs here because it is the daemon's own answer for "a
 * prompt was accepted and the turn has not begun": leaving it out would make the
 * sidebar drop the thread out of Working for the whole gap between a send and Pi's
 * `agent_start`, and the composer would have to guess busy from its own request.
 *
 * `waiting` is deliberately not one of them: the daemon uses it for a run blocked
 * on a person, and the sidebar's rule is that a thread waiting on the user is not
 * working — it belongs in Active, where it can be picked up. */
const ACTIVE_RUN = new Set(["preparing", "queued", "starting", "running"]);
/** A run that has finished, however it finished. `waiting` is not one of these
 * either: it is paused, not over, so it must not start the exit grace. */
const ENDED_RUN = new Set(["completed", "interrupted", "failed", "cancelled", "rolledBack"]);

function modelFromProtocol(model: { provider: string; id: string; name: string } | null): ThreadModel | null {
  return model === null ? null : { provider: model.provider, id: model.id, name: model.name };
}

/** One protocol row into one sidebar row.
 *
 * `settledOverride` is how the sidebar decides shelf membership, and the daemon's
 * answer to that question is `settledAtMs`: set means settled, null means not.
 * The old GUI kept its own override because it also ran auto-settle locally; with
 * the daemon owning the row, the timestamp is the whole story.
 */
export function shellFromProtocol(row: ProtocolThreadShell, environmentId: EnvironmentId = "local", scoped = false): ThreadShell {
  const run = row.run;
  const runStatus = run === null ? null : statusFromProtocol(run.status);
  const active = run !== null && ACTIVE_RUN.has(run.status);
  const settled = row.settledAtMs !== null;
  const ended = run !== null && ENDED_RUN.has(run.status) ? run.completedAtMs ?? run.startedAtMs : null;

  return {
    id: row.id,
    environmentId,
    title: row.title,
    project: scoped ? scopedProjectId(environmentId, row.projectId) : row.projectId,
    branch: row.branch,
    worktreePath: row.worktreePath,
    agent: row.agent,
    workMode: row.workMode,
    sessionFile: row.sessionFile,
    sessionId: row.sessionId,
    model: modelFromProtocol(row.model),
    thinkingLevel: row.thinkingLevel,
    status: runStatus ?? "idle",
    activityRunStatus: active ? (runStatus as ThreadShell["activityRunStatus"]) : null,
    activityRunStartedAt: run === null ? null : iso(run.startedAtMs),
    latestRunId: run === null ? null : run.id,
    latestRunRequestedAt: run === null ? null : iso(run.requestedAtMs),
    latestRunStartedAt: run === null ? null : iso(run.startedAtMs),
    latestRunCompletedAt: run === null ? null : iso(run.completedAtMs),
    runEndedAt: iso(ended),
    // A thread row has no opinion about what its process is waiting on: the
    // question belongs to the runtime row. `shellOf` puts the two together.
    pendingRuntimeRequest: null,
    latestVisibleMessage:
      row.latestMessage === null
        ? null
        : {
            role: row.latestMessage.role,
            text: row.latestMessage.text,
            updatedAt: iso(row.latestMessage.atMs) ?? requiredIso(row.updatedAtMs),
          },
    latestUserAuthoredMessageAt:
      row.latestMessage !== null && row.latestMessage.role === "user"
        ? iso(row.latestMessage.atMs)
        : null,
    itemCount: Number(row.messageCount),
    settledOverride: settled ? "settled" : null,
    settledAt: iso(row.settledAtMs),
    unsettledAt: iso(row.unsettledAtMs),
    pinnedAt: iso(row.pinnedAtMs),
    archivedAt: iso(row.archivedAtMs),
    createdAt: requiredIso(row.createdAtMs),
    updatedAt: requiredIso(row.updatedAtMs),
  };
}

/** The protocol spells an intent `promotedQueuedToSteer`; the app's own words, and
 * its stored history, use `promoted_queued_to_steer`. */
function intentFromProtocol(intent: ProtocolPromptIntent | null): ChatMessage["intent"] {
  if (intent === null) return undefined;
  return INTENTS[intent];
}

const INTENTS: Record<ProtocolPromptIntent, ChatMessage["intent"]> = {
  turnStart: "turn_start",
  queuedTurn: "queued_turn",
  steer: "steer",
  promotedQueuedToSteer: "promoted_queued_to_steer",
};

/** What one row's body says: its prose, the images a prompt carried, and the
 * files the daemon wrote beside the thread. One pass, because every projection
 * update of a row goes through it and the answers come from the same blocks. */
function bodyOf(message: Message): {
  text: string;
  images: string[];
  files: NonNullable<ChatMessage["files"]>;
  attachments: MessageAttachment[];
} {
  if (typeof message.content === "string") return { text: message.content, images: [], files: [], attachments: [] };
  let text = "";
  const images: string[] = [];
  const files: NonNullable<ChatMessage["files"]> = [];
  const attachments: MessageAttachment[] = [];
  for (const block of message.content) {
    // Thinking and tool calls are their own parts of a row; only prose joins.
    if (block.type === "text") text += block.text;
    // The daemon keeps a prompt's images base64, the way Pi does; a `data:` URI is
    // that string behind its type.
    else if (block.type === "image" && block.data !== "") {
      const src = imageSource({ data: block.data, mimeType: block.mime_type });
      images.push(src);
      attachments.push({ kind: "image", src });
    } else if (block.type === "file") {
      const file = {
        name: block.name,
        mimeType: block.mime_type,
        size: block.size,
        path: block.path,
      };
      files.push(file);
      attachments.push({ kind: "file", file });
    }
  }
  return { text, images, files, attachments };
}

/** The thought being written into this row right now, `null` when the last thing
 * streamed was prose or a tool call.
 *
 * The daemon merges each `thinking_delta` into the row's last thinking block and
 * opens a new block when anything else came between, so the last block is exactly
 * "the most recent thing streamed" — the question the thinking row answers. It is
 * read from the blocks rather than from a flag of its own so there is one source:
 * the row Pi is writing. */
function currentThought(message: Message): string | null {
  if (typeof message.content === "string") return null;
  const last = message.content.at(-1);
  return last?.type === "thinking" ? (last.thinking ?? "") : null;
}

/** Every thinking block written into this row so far, in order. The daemon
 * merges each `thinking_delta` into the row's blocks, so the blocks — not a
 * separate list — are the one source of what has been thought. */
function thoughtBlocks(message: Message): string[] {
  if (typeof message.content === "string") return [];
  const blocks: string[] = [];
  for (const block of message.content) {
    if (block.type === "thinking") blocks.push(block.thinking ?? "");
  }
  return blocks;
}

function callFromProtocol(call: Call): ToolCallRow {
  return {
    id: call.id,
    name: call.name,
    args: call.arguments === null || typeof call.arguments !== "object" ? null : (call.arguments as Record<string, unknown>),
    at: call.startedAtMs,
    endedAtMs: call.endedAtMs,
    failed: call.state === "failed",
    running: call.state === "running",
    output: call.output ?? undefined,
    details: call.details !== null && typeof call.details === "object" && !Array.isArray(call.details)
      ? (call.details as Record<string, unknown>)
      : undefined,
  };
}

/** One message's blocks in the order the agent wrote them, with each call
 * carrying the state its own entity has learned. An assistant message is walked
 * for prose, thoughts, images and calls; a system row is the daemon's compaction
 * marker and carries only that. A call block that arrived before its entity
 * still gets a row, so the transcript can place it; calls without a block (a
 * legacy row, or one still waiting for its message) follow the blocks rather
 * than disappearing. */
function partsOf(message: Message, carried: readonly ToolCallRow[]): MessagePart[] | undefined {
  if (message.role === "system") {
    if (typeof message.content === "string") {
      const text = message.content.trim();
      return text === "" ? undefined : [{ kind: "notice", text }];
    }
    const parts: MessagePart[] = [];
    for (const block of message.content) {
      if (block.type === "compaction") {
        parts.push({
          kind: "compaction",
          compaction: {
            summary: block.summary,
            items: block.items,
            tokensBefore: block.tokensBefore,
          },
        });
      } else if (block.type === "text" && block.text.trim() !== "") {
        parts.push({ kind: "notice", text: block.text.trim() });
      }
    }
    return parts.length > 0 ? parts : undefined;
  }
  if (message.role !== "assistant") return undefined;
  const byId = new Map(carried.map((call) => [call.id, call]));
  const used = new Set<string>();
  const parts: MessagePart[] = [];
  if (typeof message.content === "string") {
    for (const text of message.thinking) parts.push({ kind: "thinking", text });
    if (message.content !== "") parts.push({ kind: "text", text: message.content });
  } else {
    if (!message.content.some((block) => block.type === "thinking")) {
      for (const text of message.thinking) parts.push({ kind: "thinking", text });
    }
    for (const block of message.content) {
      if (block.type === "text") {
        const previous = parts.at(-1);
        if (previous?.kind === "text") previous.text += block.text;
        else parts.push({ kind: "text", text: block.text });
      } else if (block.type === "thinking") {
        parts.push({ kind: "thinking", text: block.thinking });
      } else if (block.type === "image" && block.data !== "") {
        parts.push({ kind: "image", src: imageSource({ data: block.data, mimeType: block.mime_type }) });
      } else if (block.type === "toolCall") {
        const call = byId.get(block.id) ?? {
          id: block.id,
          name: block.name,
          args:
            block.arguments === null || typeof block.arguments !== "object"
              ? null
              : (block.arguments as Record<string, unknown>),
          at: message.atMs,
          failed: false,
          running: false,
        };
        used.add(block.id);
        parts.push({ kind: "call", call });
      }
    }
  }
  for (const call of carried) {
    if (used.has(call.id)) continue;
    used.add(call.id);
    parts.push({ kind: "call", call });
  }
  return parts;
}

/** One protocol message into one transcript row, keeping any calls already held
 * for it. */
export function messageFromProtocol(message: Message, carried: ToolCallRow[] = []): ChatMessage {
  const body = bodyOf(message);
  const thoughts = thoughtBlocks(message).filter((thought) => thought.trim() !== "");
  const parts = partsOf(message, carried);
  return {
    id: message.id,
    runId: message.runId,
    stopReason: message.stopReason,
    role: message.role,
    text: body.text,
    ...(parts === undefined ? {} : { parts }),
    ...(body.images.length === 0 ? {} : { images: body.images }),
    ...(body.files.length === 0 ? {} : { files: body.files }),
    ...(body.attachments.length === 0 ? {} : { attachments: body.attachments }),
    at: message.atMs,
    intent: intentFromProtocol(message.intent),
    calls: carried,
    thoughts: thoughts.length > 0 ? thoughts : message.thinking,
    outputTokens: message.outputTokens,
    durationMs: message.durationMs,
  };
}

/* ------------------------------------------------------------------ applying ---- */

function assertThreadOwner(threadId: string, environmentId: EnvironmentId): void {
  const existing = rows.get(threadId);
  if (existing !== undefined && existing.environmentId !== environmentId) {
    throw new Error(`Thread ID collision between environments ${existing.environmentId} and ${environmentId}`);
  }
}

function rowFor(threadId: string, environmentId: EnvironmentId = "local", batch?: DirtyBatch): Row {
  assertThreadOwner(threadId, environmentId);
  let row = rows.get(threadId);
  if (!row) {
    const versions = new Map<string, number>();
    const retiredShellSeq = retiredShellSeqs.get(threadId);
    if (retiredShellSeq !== undefined) {
      versions.set("shell", retiredShellSeq);
      retiredShellSeqs.delete(threadId);
    }
    row = {
      shell: emptyShell(threadId, environmentId),
      environmentId,
      runtime: null,
      messages: [],
      messageIndex: new Map(),
      runs: new Map(),
      versions,
      shellSignal: signal(0),
      transcriptSignal: signal(0),
      metaSignal: signal(0),
      nextCursor: null, snapshotSeq: -1, generation: ++nextGeneration, snapshotEpoch: 0,
      streaming: null,
      waitingCalls: new Map(),
      setup: null,
      queue: null,
      usage: null,
      jobs: NO_JOBS,
      todos: [],
      viewVersion: 0,
      messagesVersion: 0,
      messagesCache: null,
      streamingCache: null,
      shellCache: null,
      queueCache: null,
      setupCache: null,
      latestRunCache: null,
      reportedCache: null,
    };
    rows.set(threadId, row);
    order.push(threadId);
    if (batch !== undefined) batch.shellsGlobal = true;
  }
  return row;
}

function emptyShell(threadId: string, environmentId: EnvironmentId): ThreadShell {
  const now = requiredIso(Date.now());
  return {
    id: threadId,
    environmentId,
    title: "",
    // A row the daemon has not described yet. The project is the protocol's own
    // default, so a placeholder and the row that replaces it cannot disagree.
    project: DEFAULT_PROJECT_ID,
    branch: null,
    worktreePath: null,
    // A row the daemon has not described yet: Pi and full access are what the
    // fields default to on the wire, and the row that replaces this one carries
    // the real answer.
    agent: "pi",
    workMode: "fullAccess",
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
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function flushWaitingCalls(row: Row, messageId: string): ToolCallRow[] {
  const carried = [...row.waitingCalls.values()].filter((call) => call.messageId === messageId);
  for (const call of carried) row.waitingCalls.delete(call.id);
  return carried.map(callFromProtocol);
}

function upsertMessage(row: Row, message: Message): void {
  const existing = row.messageIndex.get(message.id) ?? -1;
  const carried =
    existing === -1
      ? flushWaitingCalls(row, message.id)
      : (row.messages[existing].calls ?? []).concat(flushWaitingCalls(row, message.id));
  const next = messageFromProtocol(message, carried);
  const wasLive = row.streaming?.id === message.id;
  if (existing === -1) { row.messageIndex.set(message.id, row.messages.length); row.messages.push(next); }
  else row.messages[existing] = next;
  // The flag is the whole story: Pi's row is either still being written or it is
  // not, and the daemon publishes the same id both ways, so a row that finished
  // stops being the live one without the client having to guess from a timestamp.
  if (message.streaming) row.streaming = message;
  else if (row.streaming?.id === message.id) row.streaming = null;
  row.viewVersion += 1;
  if (!wasLive) row.messagesVersion += 1;
}

function upsertCall(row: Row, call: Call): boolean {
  const rendered = callFromProtocol(call);
  const index = row.messageIndex.get(call.messageId);
  const message = index === undefined ? undefined : row.messages[index];
  if (message && index !== undefined) {
    const calls = message.calls ?? [];
    const callPos = calls.findIndex(entry => entry.id === call.id);
    const nextCalls =
      callPos < 0
        ? [...calls, rendered]
        : calls.map((entry, position) => (position === callPos ? rendered : entry));
    let nextParts = message.parts;
    if (message.parts !== undefined) {
      const position = message.parts.findIndex((part) => part.kind === "call" && part.call.id === call.id);
      nextParts =
        position < 0
          ? [...message.parts, { kind: "call", call: rendered }]
          : message.parts.map((part, partIndex) =>
              partIndex === position ? { kind: "call", call: rendered } : part,
            );
    }
    // Replace the message object immutably so `timeline.ts`'s `lastPrefix`
    // identity check and `projectedMessages`'s versioned cache see late call
    // updates instead of serving a stale running call.
    row.messages[index] = {
      ...message,
      calls: nextCalls,
      ...(nextParts === undefined ? {} : { parts: nextParts }),
    };
    row.streamingCache = null;
    row.viewVersion += 1;
    if (row.streaming?.id !== message.id) row.messagesVersion += 1;
    return true;
  }
  row.waitingCalls.set(call.id, call);
  return false;
}

function rememberRun(row: Row, run: Run, seq: number): boolean {
  if (run.threadId !== row.shell.id || (row.runs.get(run.id)?.seq ?? -1) >= seq) return false;
  row.runs.set(run.id, { run, seq });
  row.viewVersion += 1;
  return true;
}

function replaceShell(row: Row, shell: ProtocolThreadShell, scoped: boolean, seq = shell.throughSeq): void {
  row.shell = shellFromProtocol(shell, row.environmentId, scoped);
  if (row.snapshotSeq >= 0 && shell.run) rememberRun(row, shell.run, seq);
  row.viewVersion += 1;
}

/** Replaces what the snapshot's scope answers, at the position the snapshot names.
 *
 * A thread scope is that thread's whole story: its row and its entire transcript,
 * so anything it does not carry is gone. A shell scope lists rows only — it never
 * carries a transcript — so it must not empty the transcript of the thread the
 * window has open, and a page cut by a limit is not the whole list, so rows it
 * does not name stay.
 */
export function applySnapshot(snapshot: Snapshot, environmentId: EnvironmentId = "local"): void {
  const scoped = arguments.length > 1;
  // Validate the entire batch before changing any cursor or row. A duplicated ID
  // cannot safely be used as a window-global thread key.
  for (const thread of snapshot.threads.items) assertThreadOwner(thread.id, environmentId);
  if (snapshot.scope.kind === "thread") assertThreadOwner(snapshot.scope.threadId, environmentId);
  if (snapshot.scope.kind === "thread") {
    const id = snapshot.scope.threadId;
    const shell = snapshot.threads.items.find((entry) => entry.id === id);
    const existing = rows.get(id);
    if (existing !== undefined && snapshot.throughSeq < existing.snapshotSeq) return;
    if (!shell) {
      // A thread scope is that thread's whole story, so a snapshot that names one
      // and carries no row for it is the daemon's answer that the thread is gone —
      // a deleted thread is left out of every read that offers an action on it.
      retireThread(id);
      bump(shellsRevision);
      return;
    }
    const created = existing === undefined;
    const row = rowFor(id, environmentId);
    const prevDialog = row.runtime?.dialog ?? null;
    let shellChanged = created;
    row.snapshotSeq = snapshot.throughSeq;
    row.generation = ++nextGeneration;
    row.snapshotEpoch += 1;
    row.nextCursor = snapshot.transcript?.nextCursor ?? null;
    if (acceptOnRow(row, "shell", snapshot.throughSeq)) {
      replaceShell(row, shell, scoped, snapshot.throughSeq);
      shellChanged = true;
    }
    // The runtime row is part of a thread scope's answer, and so is the question
    // it may be holding: `null` means the process is waiting on nothing.
    forgetRowVersions(row, true);
    row.runtime = snapshot.runtime;
    if ((snapshot.runtime?.dialog ?? null) !== prevDialog) shellChanged = true;
    // A thread snapshot answers the setup question too: `null` is "this thread
    // has never made a checkout", not "no opinion". The queue is answered the same
    // way, and a snapshot that carries none is a thread whose process has queued
    // nothing.
    row.setup = snapshot.setup;
    row.queue = snapshot.queue;
    row.usage = snapshot.usage;
    row.todos = snapshot.todos?.items ?? [];
    row.jobs = snapshot.jobs.length === 0 ? NO_JOBS : snapshot.jobs;
    if (snapshot.transcript) {
      row.messages = [];
      row.messageIndex.clear();
      row.runs.clear();
      for (const run of snapshot.transcript.runs ?? []) rememberRun(row, run, snapshot.transcript.throughSeq);
      if (shell.run) rememberRun(row, shell.run, snapshot.throughSeq);
      row.streaming = null;
      row.waitingCalls.clear();
      for (const message of snapshot.transcript.messages) {
        row.versions.set(`message:${message.id}`, message.throughSeq);
        upsertMessage(row, message);
      }
      for (const call of snapshot.transcript.calls ?? []) {
        row.versions.set(`call:${call.id}`, call.throughSeq);
        upsertCall(row, call);
      }
      row.viewVersion += 1;
      row.messagesVersion += 1;
    }
    publishShellChange(environmentId, row);
    if (shellChanged) {
      bump(row.shellSignal);
      bump(shellsRevision);
    }
    bump(row.transcriptSignal);
    bump(row.metaSignal);
    return;
  }

  const batch = newBatch();
  const page = shellPage(environmentId);
  page.cursor = snapshot.threads.nextCursor;
  page.project = snapshot.scope.projectId;
  page.generation = ++nextGeneration;
  mergeThreadPage(snapshot.threads, environmentId, scoped, snapshot.runtimes, snapshot.throughSeq, batch);
  if (snapshot.threads.nextCursor === null && !snapshot.threads.truncated) {
    const listed = new Set(snapshot.threads.items.map(shell => shell.id));
    const expectedProject = page.project === null ? null : (scoped ? scopedProjectId(environmentId, page.project) : page.project);
    let pruned = false;
    for (let index = order.length - 1; index >= 0; index -= 1) {
      const id = order[index]!;
      const row = rows.get(id)!;
      if (row.environmentId !== environmentId) continue;
      if (listed.has(id) || (expectedProject !== null && row.shell.project !== expectedProject)
        || (row.versions.get("shell") ?? -1) > snapshot.throughSeq) continue;
      bumpRowSignals(row);
      rows.delete(id);
      order.splice(index, 1);
      pruned = true;
    }
    if (pruned) batch.shellsGlobal = true;
  }
  batch.shellsGlobal = true;
  flushBatch(batch);
}

/** Applies a shell page's rows, and — for a snapshot — the runtime rows of the
 * threads it lists. A shell row carries no question of its own: what the thread
 * is blocked on lives on the runtime row, so a sidebar that never opens a
 * blocked thread still learns it is waiting on a person. */
function mergeThreadPage(
  page: ThreadPage,
  environmentId: EnvironmentId = "local",
  scoped = false,
  runtimes: readonly Runtime[] = [],
  snapshotSeq: number | null = null,
  batch?: DirtyBatch,
): void {
  const byThread = new Map(runtimes.map((runtime) => [runtime.threadId, runtime]));
  for (const shell of page.items) {
    let row = rows.get(shell.id);
    let changed = false;
    if (accept(shell.id, "shell", shell.throughSeq)) {
      row = rowFor(shell.id, environmentId, batch);
      replaceShell(row, shell, scoped);
      batch?.shell.add(row);
      batch?.transcript.add(row);
      if (batch !== undefined) batch.shellsGlobal = true;
      changed = true;
    }
    if (snapshotSeq !== null && row !== undefined && row.environmentId === environmentId) {
      if (acceptOnRow(row, "runtimeUpsert", snapshotSeq)) {
        const nextRuntime = byThread.get(shell.id) ?? null;
        const dialogChanged = (row.runtime?.dialog ?? null) !== (nextRuntime?.dialog ?? null);
        row.runtime = nextRuntime;
        batch?.meta.add(row);
        if (dialogChanged) {
          batch?.shell.add(row);
          if (batch !== undefined) batch.shellsGlobal = true;
        }
        changed = true;
      }
    }
    if (changed && row !== undefined) publishShellChange(environmentId, row);
  }
}
export function projectedThreadPaging(environmentId: EnvironmentId = "local"): { cursor: string | null; generation: number; projectId: string | null } {
  shellsRevision();
  const page = shellPage(environmentId);
  return { cursor: page.cursor, generation: page.generation, projectId: page.project };
}
export function projectedMessagePaging(id: string): { cursor: string | null; generation: number } {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return { cursor: null, generation: 0 };
  }
  row.transcriptSignal();
  return { cursor: row.nextCursor, generation: row.generation };
}
export function applyThreadPage(page: ThreadPage, cursor: string, generation: number, environmentId: EnvironmentId = "local"): void {
  const state = shellPage(environmentId);
  if (state.cursor !== cursor || state.generation !== generation) return;
  for (const thread of page.items) assertThreadOwner(thread.id, environmentId);
  const batch = newBatch();
  mergeThreadPage(page, environmentId, arguments.length > 3, [], null, batch);
  state.cursor = page.nextCursor;
  batch.shellsGlobal = true;
  flushBatch(batch);
}
export function applyTranscriptPage(page: TranscriptPage, cursor: string, generation: number): boolean {
  const row = rows.get(page.threadId);
  if (!row || row.nextCursor !== cursor || row.generation !== generation || page.throughSeq < row.snapshotSeq) return false;
  const newIds: string[] = [];
  for (const run of page.runs ?? []) rememberRun(row, run, page.throughSeq);
  for (const message of page.messages) {
    if (!acceptOnRow(row, `message:${message.id}`, message.throughSeq)) continue;
    if (!row.messageIndex.has(message.id)) newIds.push(message.id);
    upsertMessage(row, message);
  }
  for (const call of page.calls ?? []) {
    if (acceptOnRow(row, `call:${call.id}`, call.throughSeq)) upsertCall(row, call);
  }
  if (newIds.length > 0) {
    const added = new Set(newIds);
    const older = row.messages.filter(message => added.has(message.id));
    row.messages = older.concat(row.messages.filter(message => !added.has(message.id)));
    reindex(row);
    row.viewVersion += 1;
    row.messagesVersion += 1;
  }
  row.nextCursor = page.nextCursor;
  bump(row.transcriptSignal);
  return true;
}

/** Applies one entity update. Whole rows, so order between events does not matter
 * beyond a call waiting for the message it belongs to. */
function applyEventInternal(
  event: ThreadEvent,
  environmentId: EnvironmentId,
  scoped: boolean,
  batch: DirtyBatch,
): void {
  assertThreadOwner(event.threadId, environmentId);
  const body = event.body;
  const existing = rows.get(event.threadId);
  if (body.kind !== "threadUpsert" && event.seq <= (existing?.snapshotSeq ?? -1)) return;
  const entity = body.kind === "threadUpsert" || body.kind === "runUpsert" ? "shell"
    : body.kind === "messageUpsert" ? `message:${body.message.id}`
    : body.kind === "messageRemove" ? `message:${body.messageId}`
    : body.kind === "callUpsert" ? `call:${body.call.id}`
    : body.kind === "todoReplace" ? "todos" : body.kind;
  if (!accept(event.threadId, entity, event.seq)) return;
  switch (body.kind) {
    case "threadUpsert": {
      if (body.thread.deletedAtMs !== null) {
        // The daemon keeps a deleted thread's row because its log points at it, so
        // this update is how a window that was behind learns the row is gone: not a
        // missing row, which it could not tell from a page it was never given.
        if (retireThread(body.thread.id)) batch.shellsGlobal = true;
        break;
      }
      const row = rowFor(body.thread.id, environmentId, batch);
      replaceShell(row, body.thread, scoped, event.seq);
      batch.shell.add(row);
      batch.transcript.add(row);
      batch.shellsGlobal = true;
      publishShellChange(environmentId, row);
      break;
    }
    case "messageUpsert": {
      const row = rowFor(body.message.threadId, environmentId, batch);
      row.versions.set(entity, event.seq);
      upsertMessage(row, body.message);
      batch.transcript.add(row);
      break;
    }
    case "callUpsert": {
      const row = rowFor(body.call.threadId, environmentId, batch);
      row.versions.set(entity, event.seq);
      if (upsertCall(row, body.call)) batch.transcript.add(row);
      break;
    }
    case "todoReplace": {
      const row = rowFor(body.todos.threadId, environmentId, batch);
      row.versions.set(entity, event.seq);
      row.todos = body.todos.items;
      batch.meta.add(row);
      break;
    }
    case "messageRemove": {
      // The event names a message; the thread it belongs to is the envelope's.
      const row = rowFor(event.threadId, environmentId, batch);
      row.versions.set(entity, event.seq);
      row.messages = row.messages.filter((entry) => entry.id !== body.messageId);
      reindex(row);
      if (row.streaming?.id === body.messageId) row.streaming = null;
      for (const [id, call] of row.waitingCalls) {
        if (call.messageId === body.messageId) row.waitingCalls.delete(id);
      }
      row.viewVersion += 1;
      row.messagesVersion += 1;
      batch.transcript.add(row);
      break;
    }
    case "runUpsert": {
      // A run is part of its thread's row; the thread row carries it. A run event
      // on its own updates the same fields without touching the rest.
      const row = rowFor(body.run.threadId, environmentId, batch);
      if (row.snapshotSeq >= 0 && rememberRun(row, body.run, event.seq)) {
        batch.transcript.add(row);
      }
      const shell = row.shell;
      const active = ACTIVE_RUN.has(body.run.status);
      const endedAt = ENDED_RUN.has(body.run.status)
        ? body.run.completedAtMs ?? body.run.startedAtMs
        : null;
      row.shell = {
        ...shell,
        status: statusFromProtocol(body.run.status),
        activityRunStatus: active ? (statusFromProtocol(body.run.status) as ThreadShell["activityRunStatus"]) : null,
        activityRunStartedAt: iso(body.run.startedAtMs),
        latestRunId: body.run.id,
        latestRunRequestedAt: iso(body.run.requestedAtMs),
        latestRunStartedAt: iso(body.run.startedAtMs),
        latestRunCompletedAt: iso(body.run.completedAtMs),
        runEndedAt: iso(endedAt),
      };
      batch.shell.add(row);
      batch.shellsGlobal = true;
      publishShellChange(environmentId, row);
      break;
    }
    case "runtimeUpsert": {
      // The question Pi is blocked on travels with the runtime row, and a
      // sidebar row has to be able to say "waiting on you" rather than showing a
      // spinner. A shell subscription hears runtime rows for threads it may not
      // list (an older page): that row is not in this window's list and must not
      // be conjured into it. The rest of what a runtime says is T6c's own signal.
      const row = rows.get(body.runtime.threadId);
      if (row === undefined || row.environmentId !== environmentId) break;
      const dialogChanged = (row.runtime?.dialog ?? null) !== (body.runtime.dialog ?? null);
      row.runtime = body.runtime;
      batch.meta.add(row);
      if (dialogChanged) {
        batch.shell.add(row);
        batch.shellsGlobal = true;
      }
      publishShellChange(environmentId, row);
      break;
    }
    case "usageReplace": {
      const row = rowFor(body.usage.threadId, environmentId, batch);
      row.versions.set(entity, event.seq);
      row.usage = body.usage;
      batch.meta.add(row);
      break;
    }
    case "jobUpsert": {
      const row = rowFor(body.job.threadId, environmentId, batch);
      row.versions.set(entity, event.seq);
      const at = row.jobs.findIndex((job) => job.id === body.job.id);
      // Newest first, the order the roster list is read in.
      if (at >= 0) {
        const next = row.jobs.slice();
        next[at] = body.job;
        row.jobs = next;
      } else {
        row.jobs = [...row.jobs, body.job].sort((a, b) => b.startedAtMs - a.startedAtMs);
      }
      batch.meta.add(row);
      break;
    }
    case "jobRemove": {
      const row = rowFor(event.threadId, environmentId, batch);
      row.versions.set(entity, event.seq);
      const next = row.jobs.filter((job) => job.id !== body.jobId);
      row.jobs = next.length === 0 ? NO_JOBS : next;
      batch.meta.add(row);
      break;
    }
    case "queueReplace": {
      // Pi reports both queues in full, so the newest one replaces the mirror;
      // there is no per-item add/remove to apply.
      const row = rowFor(body.queue.threadId, environmentId, batch);
      row.versions.set(entity, event.seq);
      row.queue = body.queue;
      batch.meta.add(row);
      break;
    }
    case "interrupted":
    case "bridgeError":
      // Read by the parts of the UI that show a queue, not by a sidebar row. T6c
      // wires those to their own signals; a sidebar row must not pretend to carry
      // what the protocol keeps separate.
      break;
    case "worktreeSetup": {
      // A whole snapshot, never a stage delta, so the newest one is the answer.
      const row = rowFor(body.setup.threadId, environmentId, batch);
      row.versions.set(entity, event.seq);
      row.setup = body.setup;
      batch.meta.add(row);
      break;
    }
  }
}

export function applyEvent(event: ThreadEvent, notify = true, environmentId: EnvironmentId = "local"): void {
  const batch = newBatch();
  applyEventInternal(event, environmentId, arguments.length > 2, batch);
  if (notify) flushBatch(batch);
}

/** One published revision for a complete committed transaction. */
export function applyEvents(events: ThreadEvent[], environmentId: EnvironmentId = "local"): void {
  for (const event of events) assertThreadOwner(event.threadId, environmentId);
  const scoped = arguments.length > 1;
  const batch = newBatch();
  for (const event of events) applyEventInternal(event, environmentId, scoped, batch);
  flushBatch(batch);
}

/** Drops one environment's rows, or every environment's when none is named. */
export function clearProjection(environmentId?: EnvironmentId): void {
  if (environmentId === undefined) {
    for (const row of rows.values()) bumpRowSignals(row);
    rows.clear();
    retiredShellSeqs.clear();
    order.length = 0;
    shellPages.clear();
    bump(shellsRevision);
    return;
  }
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const id = order[index]!;
    const row = rows.get(id);
    if (row?.environmentId !== environmentId) continue;
    bumpRowSignals(row);
    rows.delete(id);
    order.splice(index, 1);
  }
  shellPages.delete(environmentId);
  bump(shellsRevision);
}

/* ---------------------------------------------------------------- selectors ---- */

/** Reads the shells revision so a `computed` over thread list membership re-runs on a change. */
export function projectionRevision(): number {
  return shellsRevision();
}

export function projectedThreadIds(): string[] {
  shellsRevision();
  return [...order];
}

/** The version the transcript's row model is built on: bumps on any change
 * to the row's own content — messages, runs, the shell — cheap enough to key
 * a memo on. */
export function projectedViewVersion(id: string): number {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return 0;
  }
  row.transcriptSignal();
  return row.viewVersion;
}

/** The background jobs one thread's agent still lists, newest first. */
export function projectedJobs(id: string): Job[] {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return NO_JOBS;
  }
  row.metaSignal();
  return row.jobs.length === 0 ? NO_JOBS : row.jobs;
}

/** What one thread's agent has spent, or `null` before it has reported anything. */
export function projectedUsage(id: string): Usage | null {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return null;
  }
  row.metaSignal();
  return row.usage;
}

/** The tokens and the time a thread's finished responses reported, summed. */
export type ReportedOutput = { tokens: number; durationMs: number };
const NO_OUTPUT: ReportedOutput = { tokens: 0, durationMs: 0 };

/** What a thread's responses said they generated, summed: the two numbers a speed
 * reading is made of. A response that reported one figure and not the other is no
 * rate, so it is left out of both sums.
 *
 * The sum covers the transcript the daemon gave this window, and it is one slot on
 * the row, keyed the way the stored rows are: the messages' version, plus which row
 * is still being written — the upsert that ends a draft keeps the version it grew
 * under, so the live id is what says its figures have arrived. */
export function projectedReportedOutput(id: string): ReportedOutput {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return NO_OUTPUT;
  }
  row.transcriptSignal();
  const liveId = row.streaming?.id ?? null;
  const cache = row.reportedCache;
  if (cache !== null && cache.version === row.messagesVersion && cache.liveId === liveId) return cache.totals;
  let tokens = 0;
  let durationMs = 0;
  for (const message of row.messages) {
    const output = message.outputTokens;
    const duration = message.durationMs;
    if (typeof output !== "number" || typeof duration !== "number") continue;
    if (output <= 0 || duration <= 0) continue;
    tokens += output;
    durationMs += duration;
  }
  const totals: ReportedOutput = { tokens, durationMs };
  row.reportedCache = { version: row.messagesVersion, liveId, totals };
  return totals;
}

export function projectedShell(id: string): ThreadShell | null {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return null;
  }
  row.shellSignal();
  return shellOf(row);
}

/** How many snapshots of this thread have landed. A shell row describes its
 * sidebar entry only, never its transcript; a read captures the epoch when it
 * opens and its loading state ends when the epoch moves, so a thread read before
 * still has its transcript cached but it is not this read's answer. */
export function projectedThreadSnapshotEpoch(id: string): number {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return 0;
  }
  row.transcriptSignal();
  return row.snapshotEpoch;
}

/** The runtime row for a thread, or `null` while the daemon has none. Read by the
 * composer's command catalog so it re-asks when a process appears or restarts. */
export function projectedRuntime(id: string): Runtime | null {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return null;
  }
  row.metaSignal();
  return row.runtime;
}

/** The finished rows of a thread's transcript.
 *
 * The row Pi is still writing is deliberately not among them. It is not a turn
 * yet: it has no timestamp, no actions, and its text can still grow, so drawing it
 * as a stored row would show a half sentence as a finished reply. `projectedStreaming`
 * hands it over instead, and the timeline keeps it as its own live row. */
export function projectedMessages(id: string): ChatMessage[] {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return NO_MESSAGES;
  }
  row.transcriptSignal();
  const liveId = row.streaming?.id ?? null;
  const cache = row.messagesCache;
  if (cache !== null && cache.version === row.messagesVersion && cache.liveId === liveId) return cache.messages;
  const messages = liveId === null
    ? [...row.messages]
    : row.messages.filter((entry) => entry.id !== liveId);
  row.messagesCache = { version: row.messagesVersion, liveId, messages };
  return messages;
}

export function projectedHasMessage(threadId: string, messageId: string): boolean {
  const row = rows.get(threadId);
  if (row === undefined) {
    shellsRevision();
    return false;
  }
  row.transcriptSignal();
  return row.messageIndex.has(messageId);
}

export function projectedRun(threadId: string, runId: string): Pick<Run, "status" | "startedAtMs" | "completedAtMs"> | undefined {
  const row = rows.get(threadId);
  if (row === undefined) {
    shellsRevision();
    return undefined;
  }
  row.transcriptSignal();
  row.shellSignal();
  const shell = row.shell;
  if (shell.latestRunId === runId && shell.status !== "idle") {
    const status: Run["status"] = shell.status === "rolled_back" ? "rolledBack"
      : row.runtime?.dialog && shell.status === "running" ? "waiting" : shell.status;
    const cache = row.latestRunCache;
    if (cache !== null && cache.shell === shell && cache.runId === runId && cache.status === status) {
      return cache.value;
    }
    const value = {
      status,
      startedAtMs: shell.latestRunStartedAt === null ? null : Date.parse(shell.latestRunStartedAt),
      completedAtMs: shell.latestRunCompletedAt === null ? null : Date.parse(shell.latestRunCompletedAt),
    };
    row.latestRunCache = { shell, runId, status, value };
    return value;
  }
  return row.runs.get(runId)?.run;
}

/** The reply Pi is still writing, or `null` when it is not writing one.
 *
 * Everything the live rows of the transcript need, from the one row the daemon is
 * building: the prose so far, the thought if the last thing streamed was thinking,
 * and the calls it has asked for — including the ones still running, which are
 * what the live work row shows. */
export type StreamingRow = {
  id: string;
  runId: string | null;
  index: number;
  text: string;
  /** The live row's blocks in the order they arrived. This is what the timeline
   * walks; `text`, `thought` and `calls` are the same content viewed by kind. */
  parts: MessagePart[];
  /** The thought being written, `null` while prose or a tool call is what is moving. */
  thought: string | null;
  /** Every thinking block of the row, in order — the ones already finished draw
   * their own Think rows alongside the one still moving. */
  thoughts: string[];
  calls: ToolCallRow[];
};

export function projectedStreaming(id: string): StreamingRow | null {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return null;
  }
  row.transcriptSignal();
  const live = row.streaming;
  if (live === null) return null;
  const index = row.messageIndex.get(live.id);
  const carried = index === undefined ? undefined : row.messages[index];
  const cache = row.streamingCache;
  if (cache !== null && cache.live === live && cache.carried === carried) return cache.result;
  const result: StreamingRow = {
    id: live.id,
    runId: live.runId,
    index: index ?? row.messages.length,
    text: carried?.text ?? "",
    parts: carried?.parts ?? [],
    thought: currentThought(live),
    thoughts: thoughtBlocks(live),
    calls: [...(carried?.calls ?? [])],
  };
  row.streamingCache = { live, carried, result };
  return result;
}

/** The setup card's view of a thread's worktree setup: the protocol row the
 * projection holds, in the shape the card already draws. Derived rather than
 * stored, so there is one copy of the state. */
export function projectedSetup(id: string): SetupSnapshot | null {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return null;
  }
  row.metaSignal();
  const setup = row.setup;
  if (setup === null || setup === undefined) return null;
  const cache = row.setupCache;
  if (cache !== null && cache.setup === setup) return cache.value;
  const value = setupSnapshotFromProtocol(setup);
  row.setupCache = { setup, value };
  return value;
}

/** One thread's queue in the shape the composer draws.
 *
 * The daemon's item ids travel with the rows, because "Send now" asks for one item
 * by id: a position is something another window may have already moved. A whole-queue
 * edit still goes by position, which is what `index` is for. */
export function projectedQueue(id: string): QueuedPrompt[] {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return NO_QUEUE;
  }
  row.metaSignal();
  const queue = row.queue;
  if (queue === null || queue === undefined) return NO_QUEUE;
  const cache = row.queueCache;
  if (cache !== null && cache.queue === queue) return cache.value;
  const value = queueSnapshot(queue.steering, queue.followUp);
  row.queueCache = { queue, value };
  return value;
}

/** The queue's revision, the number a replacement has to match. A client that
 * edits the queue sends this back as `expectedQueueRevision`; if the daemon has
 * moved on, another window changed it first. */
export function projectedQueueRevision(id: string): number {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return 0;
  }
  row.metaSignal();
  return Number(row.queue?.throughSeq ?? 0);
}

/** The thread's current todo list, empty before its first write or after a
 * clearing write. The todo panel hides itself on the empty answer. */
export function projectedTodos(id: string): readonly TodoItem[] {
  const row = rows.get(id);
  if (row === undefined) {
    shellsRevision();
    return NO_TODOS;
  }
  row.metaSignal();
  return row.todos;
}

/** The sidebar's views. Each one is `threads.ts`'s own rule over the projected
 * rows, so the shelf, the Working list and the pin test cannot drift apart. */
export function projectedWorking(nowMs: number): ThreadShell[] {
  return workingFrom(projectedRows(), nowMs);
}

export function projectedActive(nowMs: number = Date.now()): ThreadShell[] {
  return activeFrom(projectedRows(), nowMs);
}

export function projectedSettled(limit?: number): { listed: ThreadShell[]; olderCount: number } {
  return settledFrom(projectedRows(), limit);
}

export function projectedPinned(): ThreadShell[] {
  return pinnedFrom(projectedRows());
}

function projectedRows(): ThreadShell[] {
  shellsRevision();
  return order.map((id) => shellOf(rows.get(id)!));
}

export { isSettled, isThreadWorking, lastActivityMs };
