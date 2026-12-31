/** The transcript's row model: user bubbles, assistant prose, step-process
 * groups and the fold over a completed turn. Presentation reads these and
 * decides nothing itself. */

import { t } from "nsh/i18n";
import type { RunStatus } from "./protocol";
import { imageSource } from "./promptImages";
import type {
  ChatMessage,
  MessageAttachment,
  MessageFile,
  MessagePart,
  PromptIntent,
  ToolCallRow,
} from "./threads";

export const LIVE_ROW_ID = "streaming";

export type UserMessageRow = {
  kind: "user";
  id: string;
  text: string;
  images: readonly string[];
  files: readonly MessageFile[];
  attachments?: readonly MessageAttachment[];
  at: number | null;
  intent?: PromptIntent;
  groupedWithPrevious: boolean;
  groupedWithNext: boolean;
  continuesSteer: boolean;
  pending?: boolean;
  echo?: boolean;
};

export type PendingSteer = { id: string; text: string; files: readonly MessageFile[] };
export type LocalSubmission = {
  id: string;
  text: string;
  images: readonly string[];
  files: readonly MessageFile[];
  runId?: string | null;
  at: number;
  intent?: PromptIntent;
};

export type AssistantMessageRow = {
  kind: "assistant";
  id: string;
  text: string;
  at: number | null;
  live: boolean;
  streaming?: boolean;
  foldId?: string;
};

/** One image block of an assistant message: a picture the model returned,
 * drawn as its own row so the turn keeps its order. */
export type AssistantImagesRow = {
  kind: "assistantImages";
  id: string;
  images: readonly string[];
  at: number | null;
};

export type AssistantActionsRow = {
  kind: "assistantActions";
  id: string;
  replyId: string;
  text: string;
  at: number | null;
  alwaysVisible: boolean;
  outputTokens?: number | null;
  durationMs?: number | null;
  foldId?: string;
};

/** What kind of row a tool call makes — DeepSeek Harness's `ToolRowVariant`,
 * narrowed to the tools the agents here expose. */
export type ToolVariant = "read" | "search" | "bash" | "write" | "edit" | "code" | "subagent" | "others";

export function toolVariant(
  name: string,
  args?: Record<string, unknown> | null,
  details?: Record<string, unknown> | null,
): ToolVariant {
  const subagent = details?.subagent;
  if (subagent !== null && typeof subagent === "object" && !Array.isArray(subagent)) {
    return "subagent";
  }
  switch (name.toLowerCase()) {
    case "read":
    case "read_file":
    case "read_image":
    case "view_file":
    case "view_file_outline":
    case "view_code_item":
      return "read";
    case "grep":
    case "grep_search":
    case "find":
    case "find_by_name":
    case "glob":
    case "ls":
    case "list_dir":
    case "websearch":
    case "search_web":
      return "search";
    case "bash":
    case "run_command":
      return "bash";
    case "write":
    case "write_file":
    case "write_to_file":
    case "create_file":
      return "write";
    case "edit":
    case "edit_file":
    case "replace_file_content":
    case "multi_replace_file_content":
    case "multiedit":
    case "filechange":
    case "notebookedit":
      return "edit";
    /* A `run_code` program is not a shell command or one of the file tools: its
       body is the source it runs, and the calls it dispatches hang under it. */
    case "run_code":
    case "cua_run_code":
      return "code";
    case "task":
    case "agent":
    case "invoke_subagent":
    case "subagent":
    case "spawn_agent":
    case "spawnagent":
    case "delegate_task":
      return "subagent";
    case "webfetch":
    case "web_fetch":
    case "read_url_content":
      return "read";
    default:
      if (
        args !== null
        && args !== undefined
        && typeof args.subagent_type === "string"
        && args.subagent_type.trim() !== ""
        && typeof args.prompt === "string"
      ) {
        return "subagent";
      }
      return "others";
  }
}

/** What a step-process group counts a call as — DeepSeek Harness's
 * `ProcessActivity`, narrowed to the tools this app classifies. */
export type ProcessActivity = "read" | "search" | "write" | "edit" | "commands" | "code" | "subagent" | "tools";

function activityOf(variant: ToolVariant): ProcessActivity {
  switch (variant) {
    case "read":
      return "read";
    case "search":
      return "search";
    case "write":
      return "write";
    case "edit":
      return "edit";
    case "bash":
      return "commands";
    case "code":
      return "code";
    case "subagent":
      return "subagent";
    default:
      return "tools";
  }
}

/** Unified lifecycle state of a subagent across all supported agents. */
export type SubagentStatus = "running" | "completed" | "failed" | "cancelled";

/** Normalized subagent metadata attached to a delegated tool call. */
export type SubagentMeta = {
  id?: string;
  role: string;
  kind?: string;
  model?: string;
  effort?: string;
  status: SubagentStatus;
  prompt?: string;
  activity?: string;
  background?: boolean;
};

/** One line of a diff card, as DeepSeek Harness's `DiffBlock` draws it. */
export type DiffLine = { kind: "add" | "remove" | "context" | "gap"; text: string };

/** What an edit or write call changed. */
export type CallDiff = {
  added: number;
  removed: number;
  lines: DiffLine[];
  files?: { path: string; lines: DiffLine[] }[];
};

/** One step a subagent took, folded into the call that spawned it. */
export type SubagentStep =
  | { kind: "text"; text: string }
  | { kind: "call"; name: string; text: string | null };

/** One picture a tool result carried.
 *
 * The daemon writes a screenshot beside the thread and names it, so a transcript
 * page, a live update and a replay stay small; the bytes are asked for when the
 * row is drawn. `data` is the older inline form, still worth drawing: a row read
 * from a store that has not moved its images out yet carries it.
 */
export type ToolImage =
  | { kind: "data"; src: string }
  | {
      kind: "ref";
      ref: string;
      mimeType: string;
      bytes: number;
      /** The size the daemon read from the image header, when it could. */
      width?: number;
      height?: number;
    };

/** One tool call as the transcript draws it. */
export type CallRow = {
  kind: "call";
  id: string;
  at: number | null;
  name: string;
  variant: ToolVariant;
  label: string;
  failed: boolean;
  running: boolean;
  output?: string;
  input: string;
  command?: string;
  path?: string;
  pattern?: string;
  offset?: number;
  diff?: CallDiff;
  /** A short, tool-specific line drawn from ei's structured result. */
  detail?: string;
  /** Pictures a tool result carried, in the form the daemon sent them. */
  images?: readonly ToolImage[];
  /** The steps a subagent took while its parent call ran. */
  subagent?: readonly SubagentStep[];
  /** Normalized metadata when this call launched a subagent. */
  subagentMeta?: SubagentMeta;
  /** Unix ms when this call started, when known. */
  startedAtMs?: number | null;
  /** Unix ms when this call finished, when known. */
  endedAtMs?: number | null;
  /** The program a `run_code` call ran, in its own source rather than as the
   * arguments JSON that carries it. */
  code?: string;
  /** The language the call's description names, when it names one. */
  language?: string;
  /** The tools a program dispatched while it ran, in dispatch order. A sub-call
   * is the same row as a root call, so a nested program opens the same way. */
  subcalls?: readonly CallRow[];
};

/** One reasoning block in a step-process group. */
export type ThoughtRow = {
  kind: "thought";
  id: string;
  at: number | null;
  text: string;
};

export type ProcessRow = {
  kind: "process";
  id: string;
  turnId: string;
  at: number | null;
  items: (ThoughtRow | CallRow)[];
  running: boolean;
  openTurn: boolean;
  activity: ProcessActivity | "thinking";
  detail: string;
  counts: { kind: ProcessActivity; count: number }[];
  seat: "fold" | "reply";
  startedAt: number | null;
  endedAt: number | null;
  /** Pictures the chain's tools returned, in the order their calls ran. Drawn
   * outside the chain's disclosure so the images a step read stay in reach. */
  images?: readonly ToolImage[];
  foldId?: string;
};

export type TurnFoldRow = {
  kind: "turnFold";
  id: string;
  turnId: string;
  durationMs: number | null;
  collapsible: boolean;
  outcome?: "failed" | "stopped";
};

/** A context compaction an agent reported: a marker in the flow, not a turn.
 * `summary` is empty when the agent did not share one; `items` and `tokensBefore`
 * are its own counts, `null` when it reports neither. */
export type CompactionRow = {
  kind: "compaction";
  id: string;
  at: number | null;
  summary: string;
  items: number | null;
  tokensBefore: number | null;
};

/** A daemon-owned line in the flow: a model retry, plan mode change, todo
 * update or goal change. It is not agent prose, so it carries no reply actions
 * and never opens or closes a process group of its own. */
export type NoticeRow = {
  kind: "notice";
  id: string;
  at: number | null;
  text: string;
};

export type TranscriptMessageRow = UserMessageRow | AssistantMessageRow | AssistantImagesRow;
export type TranscriptRow =
  | TranscriptMessageRow
  | AssistantActionsRow
  | ProcessRow
  | TurnFoldRow
  | CompactionRow
  | NoticeRow
  | { kind: "working"; id: string };

export type LiveMessage = {
  id: string;
  runId?: string | null;
  index?: number;
  text: string;
  parts?: readonly MessagePart[];
  thoughts: readonly string[];
  calls: readonly ToolCallRow[];
};

export type TranscriptRun = {
  status: RunStatus;
  startedAtMs: number | null;
  completedAtMs: number | null;
};

type RunContext = {
  latestId: string | null;
  inFlight: boolean;
  find: (id: string) => TranscriptRun | undefined;
};

/** DeepSeek Harness's `reasoningText`: a leading `<signature>…</signature>`
 * envelope is not shown; a partial or unclosed one shows nothing at all. */
export function reasoningText(text: string): string {
  if (text[0] !== "<") return text;
  const opening = "<signature>";
  if (opening.startsWith(text)) return "";
  if (!text.startsWith(opening)) return text;
  const closing = "</signature>";
  const end = text.indexOf(closing, opening.length);
  if (end === -1) return "";
  let start = end + closing.length;
  while (start < text.length) {
    if (text[start] === "\n") start += 1;
    else if (text[start] === "\r" && text[start + 1] === "\n") start += 2;
    else break;
  }
  return text.slice(start);
}

export function firstLine(text: string): string {
  const newline = text.indexOf("\n");
  return newline === -1 ? text : text.slice(0, newline);
}

/** The streaming preview: the first line of the last paragraph whose first line
 * has completed, so the collapsed line advances a paragraph at a time. */
export function latestCompletedParagraphFirstLine(text: string): string {
  let summary = "";
  let paragraphStart = 0;
  const separator = /\r?\n(?:[\t ]*\r?\n)+/g;
  for (;;) {
    const nextParagraph = separator.exec(text);
    const paragraphEnd =
      nextParagraph === null ? text.length : nextParagraph.index + nextParagraph[0].indexOf("\n");
    const newline = text.indexOf("\n", paragraphStart);
    if (newline !== -1 && newline <= paragraphEnd) {
      const candidate = text.slice(paragraphStart, newline).trim();
      if (candidate !== "") summary = candidate;
    }
    if (nextParagraph === null) return summary;
    paragraphStart = nextParagraph.index + nextParagraph[0].length;
  }
}

function arg(args: Record<string, unknown> | null, key: string): string {
  const value = args?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function callLabel(
  name: string,
  variant: ToolVariant,
  args: Record<string, unknown> | null,
  command: string,
  path: string,
  pattern: string,
  subagentMeta?: SubagentMeta,
): string {
  if (variant === "subagent") {
    return subagentMeta?.role && subagentMeta.role !== "" ? firstLine(subagentMeta.role) : name;
  }
  if (variant === "code") {
    /* A program's own description is the line a reader needs; the source itself
       belongs in the card, not in the collapsed row. */
    const description = arg(args, "description");
    return description === "" ? name : firstLine(description);
  }
  if (variant === "bash") {
    const description = arg(args, "description") || arg(args, "toolSummary");
    if (description !== "") return firstLine(description);
    if (command !== "") return firstLine(command);
    return name;
  }
  if (variant === "read" || variant === "write" || variant === "edit") {
    return path === "" ? name : firstLine(path);
  }
  if (variant === "search") {
    return pattern === "" ? name : firstLine(pattern);
  }
  for (const value of Object.values(args ?? {})) {
    if (typeof value === "string" && value.trim() !== "") return `${name} · ${firstLine(value.trim())}`;
  }
  return name;
}

function diffPair(oldText: string, newText: string): DiffLine[] {
  const before = contentLines(oldText);
  const after = contentLines(newText);
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  const lines: DiffLine[] = [];
  const contextBefore = Math.min(3, head);
  for (let i = head - contextBefore; i < head; i += 1) lines.push({ kind: "context", text: before[i]! });
  for (let i = head; i < before.length - tail; i += 1) lines.push({ kind: "remove", text: before[i]! });
  for (let i = head; i < after.length - tail; i += 1) lines.push({ kind: "add", text: after[i]! });
  const contextAfter = Math.min(3, tail);
  for (let i = before.length - tail; i < before.length - tail + contextAfter; i += 1) {
    lines.push({ kind: "context", text: before[i]! });
  }
  return lines;
}

function contentLines(text: string): string[] {
  return text === "" ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/);
}

function diffEditPair(edit: Record<string, unknown>): DiffLine[] {
  const before = edit.oldText ?? edit.old_string ?? edit.Target ?? edit.TargetContent;
  const after = edit.newText ?? edit.new_string ?? edit.Replacement ?? edit.ReplacementContent;
  if (typeof before !== "string" && typeof after !== "string") return [];
  return diffPair(typeof before === "string" ? before : "", typeof after === "string" ? after : "");
}

function editDiff(args: Record<string, unknown> | null): CallDiff | undefined {
  if (args === null) return undefined;
  const edits = args.edits ?? args.Edits;
  const pairs = Array.isArray(edits)
    ? edits.flatMap((edit) => typeof edit === "object" && edit !== null ? diffEditPair(edit) : [])
    : [];
  const lines = pairs.length > 0 ? pairs : diffEditPair(args);
  return lines.length === 0 ? undefined : summarizeDiff(lines);
}

function writeDiff(args: Record<string, unknown> | null): CallDiff | undefined {
  const content = args?.content ?? args?.Content ?? args?.CodeContent;
  if (typeof content !== "string" || content === "") return undefined;
  return summarizeDiff(contentLines(content).map((text) => ({ kind: "add" as const, text })));
}

function changeRecords(args: Record<string, unknown> | null): Record<string, unknown>[] {
  const changes = args?.changes;
  return Array.isArray(changes)
    ? changes.filter((change) => change !== null && typeof change === "object" && !Array.isArray(change))
    : [];
}

function changeLines(diff: string, type: unknown): DiffLine[] {
  if (type === "add" || type === "delete") {
    const kind = type === "add" ? "add" : "remove";
    return contentLines(diff).map((text) => ({ kind, text }));
  }
  const lines: DiffLine[] = [];
  let inHunk = false;
  for (const line of contentLines(diff)) {
    if (line.startsWith("@@")) {
      if (inHunk) lines.push({ kind: "gap", text: "" });
      inHunk = true;
    } else if (!inHunk) {
      if (!/^(?:diff --git |index |--- |\+\+\+ )/.test(line)) lines.push({ kind: "context", text: line });
    } else if (line.startsWith("+")) lines.push({ kind: "add", text: line.slice(1) });
    else if (line.startsWith("-")) lines.push({ kind: "remove", text: line.slice(1) });
    else lines.push({ kind: "context", text: line.startsWith(" ") ? line.slice(1) : line });
  }
  return lines;
}

function fileChangeDiff(changes: readonly Record<string, unknown>[]): CallDiff | undefined {
  const files: NonNullable<CallDiff["files"]> = [];
  let totalAdded = 0;
  let totalRemoved = 0;
  for (const change of changes) {
    const path = arg(change, "path");
    if (path === "") continue;
    const kind = typeof change.kind === "object" && change.kind !== null
      ? change.kind as Record<string, unknown> : null;
    const destination = arg(kind, "move_path");
    const lines = typeof change.diff === "string" ? changeLines(change.diff, kind?.type ?? change.kind ?? change.type) : [];
    const { added, removed } = summarizeDiff(lines);
    totalAdded += added;
    totalRemoved += removed;
    files.push({ path: destination === "" ? path : `${path} → ${destination}`, lines });
  }
  return files.length > 0 ? { added: totalAdded, removed: totalRemoved, lines: [], files } : undefined;
}

function summarizeDiff(lines: DiffLine[]): CallDiff {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === "add") added += 1;
    else if (line.kind === "remove") removed += 1;
  }
  return { added, removed, lines };
}

function formatToolBody(args: Record<string, unknown> | null): string {
  if (args === null || Object.keys(args).length === 0) return "";
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return "";
  }
}

type CallSource = Pick<ToolCallRow, "id" | "name" | "args" | "failed" | "running" | "output" | "details"> & {
  at?: number | null;
  endedAtMs?: number | null;
};
const renderedCalls = new WeakMap<CallSource, CallRow>();

function strField(obj: Record<string, unknown> | null | undefined, key: string): string | undefined {
  const value = obj?.[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function normalizeSubagentStatus(raw: unknown, running: boolean, failed: boolean): SubagentStatus {
  if (typeof raw === "string") {
    switch (raw.toLowerCase()) {
      case "running":
      case "pending":
      case "cancelling":
      case "in_progress":
      case "queued":
      case "background":
      case "async_launched":
      case "started":
        return "running";
      case "completed":
      case "done":
      case "success":
        return "completed";
      case "failed":
      case "error":
      case "errored":
        return "failed";
      case "cancelled":
      case "canceled":
      case "aborted":
      case "interrupted":
      case "killed":
      case "stopped":
      case "shutdown":
        return "cancelled";
    }
  }
  if (running) return "running";
  return failed ? "failed" : "completed";
}

function subagentMetaOf(call: CallSource, variant: ToolVariant): SubagentMeta | undefined {
  if (variant !== "subagent") return undefined;
  const details = call.details;
  const rawSub = details?.subagent;
  const sub = rawSub !== null && typeof rawSub === "object" && !Array.isArray(rawSub)
    ? rawSub as Record<string, unknown>
    : null;
  const args = call.args;
  const prompt = strField(sub, "prompt")
    ?? strField(args, "prompt")
    ?? strField(args, "Prompt")
    ?? strField(args, "task");
  const role = strField(sub, "role")
    ?? strField(sub, "title")
    ?? strField(args, "description")
    ?? strField(args, "Role")
    ?? strField(args, "role")
    ?? strField(args, "name")
    ?? strField(args, "title")
    ?? (prompt !== undefined ? firstLine(prompt) : undefined)
    ?? call.name;
  const id = strField(sub, "id") ?? strField(details, "agentId") ?? strField(details, "id");
  const kind = strField(sub, "kind")
    ?? strField(args, "subagent_type")
    ?? strField(args, "TypeName")
    ?? strField(args, "agent")
    ?? strField(args, "type");
  const model = strField(sub, "model") ?? strField(args, "model") ?? strField(args, "Model");
  const effort = strField(sub, "effort")
    ?? strField(args, "reasoning_effort")
    ?? strField(args, "reasoningEffort")
    ?? strField(args, "effort");
  const activity = strField(sub, "activity");
  const background = sub?.background === true
    || args?.run_in_background === true
    || strField(details, "status") === "background";
  const status = normalizeSubagentStatus(sub?.status, call.running, call.failed);
  return {
    ...(id === undefined ? {} : { id }),
    role,
    ...(kind === undefined ? {} : { kind }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    status,
    ...(prompt === undefined ? {} : { prompt }),
    ...(activity === undefined ? {} : { activity }),
    ...(background ? { background: true } : {}),
  };
}

/** Whether a subagent call is currently active, honoring background status even
 * after the launch tool call itself has returned. */
export function isSubagentRunning(call: Pick<CallRow, "running" | "subagentMeta">): boolean {
  const status = call.subagentMeta?.status;
  if (status !== undefined) return status === "running";
  return call.running;
}

/** Collects every subagent call across a thread's stored messages and active
 * streaming draft in chronological order (deduping by call id, latest wins). */
export function collectThreadSubagents(
  messages: readonly ChatMessage[],
  live: LiveMessage | null,
): CallRow[] {
  const order: string[] = [];
  const byId = new Map<string, CallRow>();
  const visit = (call: ToolCallRow, at: number | null) => {
    const row = callRow(call, call.at ?? at);
    if (row.variant !== "subagent") return;
    if (!byId.has(row.id)) order.push(row.id);
    byId.set(row.id, row);
  };
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    if (message.parts !== undefined) {
      for (const part of message.parts) {
        if (part.kind === "call") visit(part.call, message.at);
      }
    } else {
      for (const call of message.calls ?? []) visit(call, message.at);
    }
  }
  if (live !== null) {
    if (live.parts !== undefined) {
      for (const part of live.parts) {
        if (part.kind === "call") visit(part.call, null);
      }
    } else {
      for (const call of live.calls) visit(call, null);
    }
  }
  return order.map((id) => byId.get(id)!);
}

/** A short line drawn from ei's structured tool result, for tools whose answer
 * is more than text (fetch, codemode, subagents, peers). Kept out of `label` so a
 * tool name stays stable while its result is still arriving. */
function detailOf(name: string, details: Record<string, unknown> | null | undefined): string | undefined {
  if (!details || typeof details !== "object") return undefined;
  const tool = name.toLowerCase();
  if (tool === "fetch") {
    const status = details.status;
    const url = typeof details.url === "string" ? details.url : "";
    const type = typeof details.contentType === "string" ? details.contentType : "";
    const parts = [url, typeof status === "number" ? `HTTP ${status}` : "", type].filter(Boolean);
    return parts.join(" · ") || undefined;
  }
  if (tool === "codemode") {
    const calls = Array.isArray(details.calls) ? details.calls : [];
    const names = calls.map((call) => (call && typeof call === "object" && "name" in call ? String((call as { name: unknown }).name) : "")).filter(Boolean);
    return names.length > 0 ? `${names.length} call${names.length === 1 ? "" : "s"}: ${names.slice(0, 6).join(", ")}` : undefined;
  }
  if (tool.startsWith("spawn_agent") || tool.startsWith("wait_agent") || tool.startsWith("cancel_agent") || tool.startsWith("send_agent")) {
    const replies = Array.isArray(details.replies) ? details.replies : [];
    const labels = replies.map((reply) => (reply && typeof reply === "object" && "status" in reply ? String((reply as { status: unknown }).status) : "")).filter(Boolean);
    return labels.length > 0 ? `${labels.length} agent${labels.length === 1 ? "" : "s"}: ${labels.join(", ")}` : undefined;
  }
  if (tool.startsWith("list_peers") || tool.startsWith("send_message")) {
    const peers = Array.isArray(details.peers) ? details.peers : [];
    return peers.length > 0 ? `${peers.length} peer${peers.length === 1 ? "" : "s"}` : undefined;
  }
  return undefined;
}

/** The pictures a tool result carried, in the form it carried them.
 *
 * A current daemon names a file written beside the thread (`ref`) and states the
 * header's size; an older one still inlines the bytes (`data`). Both are drawn by
 * the same row — the first fetches its bytes when it is on screen.
 */
function imagesOf(details: Record<string, unknown> | null | undefined): ToolImage[] {
  const images = details?.images;
  if (!Array.isArray(images)) return [];
  const out: ToolImage[] = [];
  for (const image of images) {
    if (!image || typeof image !== "object") continue;
    const mimeType = "mimeType" in image ? (image as { mimeType: unknown }).mimeType : undefined;
    if (typeof mimeType !== "string" || mimeType === "") continue;
    const reference = "ref" in image ? (image as { ref: unknown }).ref : undefined;
    if (typeof reference === "string" && reference !== "") {
      const bytes = "bytes" in image ? (image as { bytes: unknown }).bytes : undefined;
      const width = "width" in image ? (image as { width: unknown }).width : undefined;
      const height = "height" in image ? (image as { height: unknown }).height : undefined;
      out.push({
        kind: "ref",
        ref: reference,
        mimeType,
        bytes: typeof bytes === "number" ? bytes : 0,
        ...(typeof width === "number" && typeof height === "number" ? { width, height } : {}),
      });
      continue;
    }
    const data = "data" in image ? (image as { data: unknown }).data : undefined;
    if (typeof data !== "string" || data === "") continue;
    out.push({ kind: "data", src: imageSource({ data, mimeType }) });
  }
  return out;
}

/** The steps a subagent took while the call that spawned it ran. */
function subagentOf(details: Record<string, unknown> | null | undefined): SubagentStep[] {
  const subagent = details?.subagent;
  if (!subagent || typeof subagent !== "object" || Array.isArray(subagent)) return [];
  const raw = "steps" in subagent ? (subagent as { steps: unknown }).steps : undefined;
  if (!Array.isArray(raw)) return [];
  const steps: SubagentStep[] = [];
  for (const step of raw) {
    if (!step || typeof step !== "object") continue;
    const kind = "kind" in step ? (step as { kind: unknown }).kind : undefined;
    if (kind === "text") {
      const text = "text" in step ? (step as { text: unknown }).text : undefined;
      if (typeof text === "string" && text.trim() !== "") steps.push({ kind: "text", text });
    } else if (kind === "call") {
      const name = "name" in step ? (step as { name: unknown }).name : undefined;
      const text = "text" in step ? (step as { text: unknown }).text : undefined;
      if (typeof name === "string" && name !== "") {
        steps.push({ kind: "call", name, text: typeof text === "string" && text !== "" ? text : null });
      }
    }
  }
  return steps;
}

/** The language a program's description names, when it names one. */
function codeLanguage(args: Record<string, unknown> | null): string | undefined {
  const described = /`([^`]+)`/.exec(arg(args, "description"))?.[1]?.trim().toLowerCase();
  if (described === undefined) return undefined;
  if (described === "typescript" || described === "javascript") return "TypeScript";
  if (described === "python") return "Python";
  if (described === "rust") return "Rust";
  return undefined;
}

/** One sub-call as the translator recorded it on its program's details. */
type SubcallValue = {
  id: string;
  parent: string;
  name: string;
  args: Record<string, unknown> | null;
  running: boolean;
  failed: boolean;
  output?: string;
  details?: Record<string, unknown>;
  startedAtMs?: number | null;
  endedAtMs?: number | null;
};

function subcallValue(value: unknown): SubcallValue | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || raw.id === "") return null;
  if (typeof raw.name !== "string" || raw.name === "") return null;
  const state = typeof raw.state === "string" ? raw.state : "";
  const args = raw.arguments !== null && typeof raw.arguments === "object" && !Array.isArray(raw.arguments)
    ? raw.arguments as Record<string, unknown>
    : null;
  const output = typeof raw.output === "string" && raw.output !== "" ? raw.output : undefined;
  const details = raw.details !== null && typeof raw.details === "object" && !Array.isArray(raw.details)
    ? raw.details as Record<string, unknown>
    : undefined;
  const startedAtMs = typeof raw.startedAtMs === "number" ? raw.startedAtMs : null;
  const endedAtMs = typeof raw.endedAtMs === "number" ? raw.endedAtMs : null;
  return {
    id: raw.id,
    parent: typeof raw.parentId === "string" ? raw.parentId : "",
    name: raw.name,
    args,
    running: state === "running",
    failed: state === "failed",
    ...(output === undefined ? {} : { output }),
    ...(details === undefined ? {} : { details }),
    startedAtMs,
    endedAtMs,
  };
}

/* A program's sub-calls arrive as one flat list with a parent per entry, which is
 * what lets a nested program keep its own children. The tree here is the reading
 * side of that list; a cycle or a chain deeper than this is drawn without its
 * further children rather than hanging the transcript. */
const SUBCALL_DEPTH_MAX = 32;

function subcallsOf(details: Record<string, unknown> | null | undefined, rootId: string): CallRow[] {
  const values = details?.subCalls;
  if (!Array.isArray(values)) return [];
  const entries: SubcallValue[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const entry = subcallValue(value);
    if (entry === null || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  if (entries.length === 0) return [];
  const rows = new Map<string, CallRow>();
  for (const entry of entries) {
    rows.set(entry.id, callRow({
      id: entry.id,
      name: entry.name,
      args: entry.args,
      failed: entry.failed,
      running: entry.running,
      at: entry.startedAtMs ?? null,
      endedAtMs: entry.endedAtMs ?? null,
      ...(entry.output === undefined ? {} : { output: entry.output }),
      ...(entry.details === undefined ? {} : { details: entry.details }),
    }, entry.startedAtMs ?? null));
  }
  const children = new Map<string, CallRow[]>();
  for (const entry of entries) {
    const parent = entry.parent === "" ? rootId : entry.parent;
    if (parent === entry.id) continue;
    const row = rows.get(entry.id);
    if (row === undefined) continue;
    const siblings = children.get(parent);
    if (siblings === undefined) children.set(parent, [row]);
    else siblings.push(row);
  }
  const attach = (row: CallRow, depth: number, visited: ReadonlySet<string>): CallRow => {
    const kids = children.get(row.id) ?? [];
    if (kids.length === 0 || depth >= SUBCALL_DEPTH_MAX) return row;
    const next = new Set(visited);
    next.add(row.id);
    const nested = kids.filter((kid) => !next.has(kid.id)).map((kid) => attach(kid, depth + 1, next));
    return nested.length === 0 ? row : { ...row, subcalls: nested };
  };
  return entries
    .filter((entry) => {
      const parent = entry.parent === "" ? rootId : entry.parent;
      return parent === rootId || !rows.has(parent);
    })
    .flatMap((entry) => {
      const row = rows.get(entry.id);
      return row === undefined ? [] : [attach(row, 0, new Set())];
    });
}

export function callRow(call: CallSource, at: number | null = null): CallRow {
  const startedAtMs = call.at ?? at;
  const endedAtMs = call.endedAtMs ?? null;
  const cached = renderedCalls.get(call);
  if (cached !== undefined && cached.at === at && cached.startedAtMs === startedAtMs && cached.endedAtMs === endedAtMs) {
    return cached;
  }
  const variant = toolVariant(call.name, call.args, call.details);
  const args = call.args;
  const command = variant === "bash" ? arg(args, "command") || arg(args, "CommandLine") : "";
  const changes = variant === "edit" ? changeRecords(args) : [];
  const path = variant === "read" || variant === "write" || variant === "edit"
    ? arg(args, "path") || arg(args, "file_path") || arg(args, "notebook_path") || arg(args, "url")
      || arg(args, "Path") || arg(args, "AbsolutePath") || arg(args, "TargetFile") || arg(args, "Url")
      || arg(changes[0] ?? null, "path")
    : "";
  const pattern = variant === "search"
    ? arg(args, "pattern") || arg(args, "path") || arg(args, "query")
      || arg(args, "Query") || arg(args, "SearchPath") || arg(args, "DirectoryPath")
    : "";
  const code = variant === "code" ? arg(args, "code") : "";
  const language = variant === "code" ? codeLanguage(args) : undefined;
  const offset = variant === "read" ? args?.offset : undefined;
  const detail = detailOf(call.name, call.details);
  const images = imagesOf(call.details);
  const subagent = subagentOf(call.details);
  const subagentMeta = subagentMetaOf(call, variant);
  const subcalls = subcallsOf(call.details, call.id);
  let input: string | undefined;
  let diff: CallDiff | null | undefined;
  const row: CallRow = {
    kind: "call",
    id: call.id,
    at,
    name: call.name,
    variant,
    label: callLabel(call.name, variant, args, command, path, pattern, subagentMeta),
    failed: call.failed || subagentMeta?.status === "failed",
    running: call.running,
    ...(call.output ? { output: call.output } : {}),
    get input() { return input ??= (code !== "" ? code : formatToolBody(args)); },
    get diff() {
      if (diff === undefined) {
        diff = (changes.length > 0 ? fileChangeDiff(changes)
          : variant === "edit" ? editDiff(args)
          : variant === "write" ? writeDiff(args) : undefined) ?? null;
      }
      return diff ?? undefined;
    },
    ...(command !== "" ? { command } : {}),
    ...(path !== "" ? { path } : {}),
    ...(pattern !== "" ? { pattern } : {}),
    ...(code !== "" ? { code } : {}),
    ...(language === undefined ? {} : { language }),
    ...(detail ? { detail } : {}),
    ...(typeof offset === "number" && Number.isInteger(offset) && offset >= 1 ? { offset } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(subagent.length > 0 ? { subagent } : {}),
    ...(subagentMeta === undefined ? {} : { subagentMeta }),
    ...(startedAtMs === null ? {} : { startedAtMs }),
    ...(endedAtMs === null ? {} : { endedAtMs }),
    ...(subcalls.length > 0 ? { subcalls } : {}),
  };
  renderedCalls.set(call, row);
  return row;
}

type Part = MessagePart;

function orderedParts(message: ChatMessage | LiveMessage): readonly Part[] {
  if (message.parts !== undefined) return message.parts;
  const parts: Part[] = [];
  for (const text of message.thoughts ?? []) parts.push({ kind: "thinking", text });
  if (message.text !== "") parts.push({ kind: "text", text: message.text });
  for (const call of message.calls ?? []) parts.push({ kind: "call", call });
  for (const src of ("images" in message ? message.images : undefined) ?? []) parts.push({ kind: "image", src });
  return parts;
}

function textRowId(messageId: string, textIndex: number): string {
  return textIndex === 0 ? messageId : `${messageId}:text:${textIndex}`;
}

/** The pictures a chain's calls returned, in call order. */
function processImages(items: readonly (ThoughtRow | CallRow)[]): ToolImage[] {
  const images: ToolImage[] = [];
  const visit = (call: CallRow) => {
    if (call.images) images.push(...call.images);
    for (const sub of call.subcalls ?? []) visit(sub);
  };
  for (const item of items) {
    if (item.kind === "call") visit(item);
  }
  return images;
}

function activityCounts(items: readonly (ThoughtRow | CallRow)[]): { kind: ProcessActivity; count: number }[] {
  const priority: Record<ProcessActivity, number> = {
    subagent: 0,
    commands: 0,
    edit: 0,
    write: 0,
    code: 0,
    read: 1,
    search: 1,
    tools: 2,
  };
  const counts = new Map<ProcessActivity, { count: number; first: number }>();
  const add = (kind: ProcessActivity, index: number) => {
    const seen = counts.get(kind);
    if (seen) seen.count += 1;
    else counts.set(kind, { count: 1, first: index });
  };
  /* A program's sub-calls are what the chain actually did, so they count beside
     the program itself; a subagent's own inner calls stay inside its card so a
     process group reads "Ran 1 subagent" rather than inflating every inner read. */
  const visit = (call: CallRow, index: number) => {
    add(activityOf(call.variant), index);
    if (call.variant !== "subagent") {
      for (const sub of call.subcalls ?? []) visit(sub, index);
    }
  };
  for (const [index, item] of items.entries()) {
    if (item.kind !== "call") continue;
    visit(item, index);
  }
  return [...counts.entries()]
    .sort((a, b) => priority[a[0]] - priority[b[0]] || a[1].first - b[1].first)
    .map(([kind, { count }]) => ({ kind, count }));
}

/** The call that is moving now, preferring a program's sub-call over the program
 * that is waiting on it. A subagent reports itself directly so the live header
 * names the subagent rather than one of its inner reads. */
function runningLeaf(call: CallRow): CallRow | null {
  if (!call.running && !isSubagentRunning(call)) return null;
  if (call.variant === "subagent") return call;
  for (const sub of call.subcalls ?? []) {
    const leaf = runningLeaf(sub);
    if (leaf !== null) return leaf;
  }
  return call;
}

function liveActivity(items: readonly (ThoughtRow | CallRow)[]): {
  activity: ProcessActivity | "thinking";
  detail: string;
} {
  for (const item of items) {
    if (item.kind !== "call") continue;
    const leaf = runningLeaf(item);
    if (leaf !== null) return { activity: activityOf(leaf.variant), detail: leaf.label };
  }
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]!;
    if (item.kind === "thought") {
      return { activity: "thinking", detail: latestCompletedParagraphFirstLine(reasoningText(item.text)) };
    }
  }
  return { activity: "thinking", detail: "" };
}

export function isSteerIntent(intent: PromptIntent | undefined): boolean {
  return intent === "steer" || intent === "promoted_queued_to_steer";
}

export function showsSteerMarker(row: UserMessageRow): boolean {
  return isSteerIntent(row.intent) && !row.continuesSteer;
}

/** The user messages of a thread, in order, with the grouping flags the bubble
 * corners and row spacing read. Assistant messages break a group; the steering
 * prompts the host already holds follow the stored rows. */
export function userMessageRows(
  messages: readonly ChatMessage[],
  pendingSteers: readonly PendingSteer[] = [],
  localSubmission: LocalSubmission | null = null,
): UserMessageRow[] {
  return transcriptRows(messages, null, false, pendingSteers, localSubmission)
    .filter((row): row is UserMessageRow => row.kind === "user");
}

/* The rows a stored message contributes, cached on the message object so an
 * unchanged message rebuilds nothing. Replaying a leaf runs the same
 * operations the loop would — stamps, run pushes, flush — per call, which is
 * what keeps fold and turn structure live. Cached rows are never mutated: the
 * fold marks process rows, which are built fresh on every call, in place, and
 * gives an assistant row the copy `foldedLeaf` keeps for it. */
type AssistantLeafItem = { row: ThoughtRow | CallRow; stampAt: number | null };
type AssistantLeaf = {
  operations: Array<
    { kind: "run"; items: AssistantLeafItem[] }
    | { kind: "text"; row: AssistantMessageRow; actions: { text: string; outputTokens: number | null | undefined; durationMs: number | null | undefined } | null }
    | { kind: "images"; row: AssistantImagesRow }
  >;
};
const assistantLeafCache = new WeakMap<ChatMessage, { parts: readonly MessagePart[]; leaf: AssistantLeaf }>();
const userLeafCache = new WeakMap<ChatMessage, { parts: readonly MessagePart[] | undefined; leaf: UserMessageRow }>();
const systemLeafCache = new WeakMap<ChatMessage, { parts: readonly MessagePart[] | undefined; rows: (CompactionRow | NoticeRow)[] }>();
/* The copy a fold owns of a cached assistant row. Kept per row and fold so a
 * rebuild that folds the same row hands the list the object it already has,
 * instead of a fresh copy every event. */
const foldedLeafCache = new WeakMap<AssistantMessageRow, { foldId: string; row: AssistantMessageRow }>();

function foldedLeaf(row: AssistantMessageRow, foldId: string): AssistantMessageRow {
  const cached = foldedLeafCache.get(row);
  if (cached !== undefined && cached.foldId === foldId) return cached.row;
  const copy = { ...row, foldId };
  foldedLeafCache.set(row, { foldId, row: copy });
  return copy;
}

/* A system message is a daemon marker: a compaction or a notice. It is cached
 * like the other leaves: an unrelated projection update rebuilds the row list,
 * not this row. */
function systemRowsOf(stored: ChatMessage): (CompactionRow | NoticeRow)[] {
  const parts = stored.parts;
  const cached = systemLeafCache.get(stored);
  if (cached !== undefined && cached.parts === parts) return cached.rows;
  const rows: (CompactionRow | NoticeRow)[] = [];
  for (const [index, part] of (parts ?? []).entries()) {
    if (part.kind === "compaction") {
      rows.push({
        kind: "compaction",
        id: parts !== undefined && parts.length === 1 ? stored.id : `${stored.id}:compaction:${index}`,
        at: stored.at,
        summary: part.compaction.summary,
        items: part.compaction.items,
        tokensBefore: part.compaction.tokensBefore,
      });
    } else if (part.kind === "notice") {
      const text = part.text.trim();
      if (text === "") continue;
      rows.push({
        kind: "notice",
        id: parts !== undefined && parts.length === 1 ? stored.id : `${stored.id}:notice:${index}`,
        at: stored.at,
        text,
      });
    }
  }
  systemLeafCache.set(stored, { parts, rows });
  return rows;
}

function assistantLeaf(stored: ChatMessage): AssistantLeaf {
  const parts = orderedParts(stored);
  const cached = assistantLeafCache.get(stored);
  if (cached !== undefined && cached.parts === parts) return cached.leaf;
  let lastTextIndex = -1;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]!;
    if (part.kind === "text" && part.text.trim() !== "") { lastTextIndex = index; break; }
  }
  const at = stored.at;
  const operations: AssistantLeaf["operations"] = [];
  let textIndex = 0;
  for (const [index, part] of parts.entries()) {
    if (part.kind === "thinking") {
      if (part.text.trim() === "") continue;
      pushLeafRun(operations, { row: { kind: "thought", id: `thought:${stored.id}:${index}`, at, text: part.text }, stampAt: at });
      continue;
    }
    if (part.kind === "call") {
      pushLeafRun(operations, { row: callRow(part.call, at), stampAt: part.call.at ?? at });
      continue;
    }
    if (part.kind === "image") {
      if (part.src.trim() === "") continue;
      operations.push({
        kind: "images",
        row: { kind: "assistantImages", id: `image:${stored.id}:${index}`, at, images: [part.src] },
      });
      continue;
    }
    // A compaction or notice belongs to a system row, which never takes this path.
    if (part.kind === "compaction" || part.kind === "notice") continue;
    if (part.text.trim() === "") continue;
    const id = textRowId(stored.id, textIndex++);
    const isFinalText = index === lastTextIndex;
    operations.push({
      kind: "text",
      row: { kind: "assistant", id, text: part.text, at, live: false },
      actions: isFinalText
        ? { text: part.text, outputTokens: stored.outputTokens, durationMs: stored.durationMs }
        : null,
    });
  }
  const leaf: AssistantLeaf = { operations };
  assistantLeafCache.set(stored, { parts, leaf });
  return leaf;
}

function pushLeafRun(operations: AssistantLeaf["operations"], item: AssistantLeafItem): void {
  const last = operations[operations.length - 1];
  if (last !== undefined && last.kind === "run") {
    last.items.push(item);
    return;
  }
  operations.push({ kind: "run", items: [item] });
}

/** The last prose a turn wrote: the one reply a closed turn leaves in the flow
 * while its fold holds the rest. */
function lastReplyId(rows: readonly TranscriptRow[]): string | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind === "assistant") return row.id;
  }
  return null;
}

type PrefixRunState = {
  runId: string;
  status: RunStatus | undefined;
  startedAtMs: number | null | undefined;
  completedAtMs: number | null | undefined;
};

type PrefixCache = {
  messageCount: number;
  messages: readonly ChatMessage[];
  rows: readonly TranscriptRow[];
  lastRunId: string | null;
  hasRunContext: boolean;
  runStates: readonly PrefixRunState[];
};

let lastPrefix: PrefixCache | null = null;

function startsNewTurn(message: ChatMessage | LiveMessage, lastRunId: string | null): boolean {
  const stored = "role" in message ? message : null;
  if (stored?.role === "system") return false;
  if (stored?.role === "user") {
    if (isSteerIntent(stored.intent)) return Boolean(stored.runId) && lastRunId !== null && stored.runId !== lastRunId;
    return !stored.runId || stored.runId !== lastRunId;
  }
  return Boolean(message.runId) && lastRunId !== null && message.runId !== lastRunId;
}

function canReusePrefix(
  cache: PrefixCache,
  messages: readonly ChatMessage[],
  live: LiveMessage | null,
  liveIndex: number,
  context: RunContext | null,
): boolean {
  if (cache.hasRunContext !== (context !== null)) return false;
  if (messages.length < cache.messageCount) return false;
  if (live !== null && liveIndex < cache.messageCount) return false;
  if (live !== null && liveIndex === cache.messageCount) {
    if (!startsNewTurn(live, cache.lastRunId)) return false;
  } else if (cache.messageCount < messages.length) {
    if (!startsNewTurn(messages[cache.messageCount]!, cache.lastRunId)) return false;
  } else {
    return false;
  }
  for (let index = 0; index < cache.messageCount; index += 1) {
    if (messages[index] !== cache.messages[index]) return false;
  }
  if (context !== null) {
    for (const entry of cache.runStates) {
      const current = context.find(entry.runId);
      if (
        current?.status !== entry.status
        || current?.startedAtMs !== entry.startedAtMs
        || current?.completedAtMs !== entry.completedAtMs
      ) {
        return false;
      }
    }
  }
  return true;
}

function groupUserRows(rows: TranscriptRow[], startIndex: number): TranscriptRow[] {
  for (let index = startIndex; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.kind !== "user") continue;
    const previous = rows[index - 1];
    const next = rows[index + 1];
    const groupedWithPrevious = previous?.kind === "user";
    /* Stored rows only look ahead to another stored row; pending rows look
     * ahead through their own list. The last pending row does not join the
     * local echo that follows it, matching the durable handover. */
    const groupedWithNext = next?.kind === "user"
      && (row.pending !== true ? next.pending !== true : next.pending === true && next.echo !== true);
    if (!groupedWithPrevious && !groupedWithNext) continue;
    rows[index] = {
      ...row,
      groupedWithPrevious,
      groupedWithNext,
    };
  }
  return rows;
}

/** The rows on screen: the thread's messages, the live reply, and the prompts
 * the host is holding. Thinking and tool calls join a step-process group, prose
 * stands outside it, and a completed turn folds its steps and its earlier prose
 * above the last reply it wrote. */
export function transcriptRows(
  messages: readonly ChatMessage[],
  live: LiveMessage | null,
  runs: boolean | RunContext,
  pendingSteers: readonly PendingSteer[] = [],
  localSubmission: LocalSubmission | null = null,
): TranscriptRow[] {
  const context = typeof runs === "boolean" ? null : runs;
  const pendingRunId = context?.latestId ?? null;
  const inFlight = typeof runs === "boolean" ? runs : runs.inFlight;
  const openingPrompt = localSubmission !== null && !isSteerIntent(localSubmission.intent);
  const liveIndex = live?.index ?? messages.length;

  const reused = lastPrefix !== null && canReusePrefix(lastPrefix, messages, live, liveIndex, context)
    ? lastPrefix
    : null;
  const rows: TranscriptRow[] = reused !== null ? reused.rows.slice() : [];
  const startIndex = reused !== null ? reused.messageCount : 0;
  const groupedStart = rows.length;
  const prefixRunStates: PrefixRunState[] = reused !== null ? reused.runStates.slice() : [];
  let nextPrefix: { messageCount: number; rowCount: number; lastRunId: string | null; runStateCount: number } | null = null;
  let currentMessageIndex = startIndex;
  let pushingLive = false;
  let liveSeen = false;

  let turnId = "t0";
  let turnRunId: string | null = null;
  let stopReason: string | null = null;
  let runIndex = 0;
  let run: (ThoughtRow | CallRow)[] = [];
  let runStartedAt: number | null = null;
  let runEndedAt: number | null = null;
  let turnStartedAt: number | null = null;
  let turnEndedAt: number | null = null;
  let turnRows: TranscriptRow[] = [];
  let closingActions: AssistantActionsRow | null = null;
  let interleavedInput = false;
  let turnHasLive = false;
  let hasSteered = false;

  const stamp = (at: number | null) => {
    if (at === null) return;
    if (runStartedAt === null || at < runStartedAt) runStartedAt = at;
    if (runEndedAt === null || at > runEndedAt) runEndedAt = at;
    if (turnStartedAt === null || at < turnStartedAt) turnStartedAt = at;
    if (turnEndedAt === null || at > turnEndedAt) turnEndedAt = at;
  };

  const flushRun = (running: boolean) => {
    if (run.length === 0) return;
    const live = running ? liveActivity(run) : null;
    const images = processImages(run);
    turnRows.push({
      kind: "process",
      id: `process:${turnId}:${runIndex}`,
      turnId,
      at: runStartedAt,
      items: run,
      running,
      openTurn: false,
      activity: live?.activity ?? "thinking",
      detail: live?.detail ?? "",
      counts: activityCounts(run),
      seat:
        turnRows.length > 0 && turnRows[turnRows.length - 1]!.kind === "assistant"
          ? "reply"
          : "fold",
      startedAt: runStartedAt,
      endedAt: runEndedAt,
      ...(images.length > 0 ? { images } : {}),
    });
    runIndex += 1;
    run = [];
    runStartedAt = null;
    runEndedAt = null;
  };

  const closeTurn = (last = false) => {
    const outcome = turnRunId !== null ? context?.find(turnRunId)
      : last && pendingRunId !== null && !openingPrompt
        ? context?.find(pendingRunId) : undefined;
    const status = outcome?.status;
    if (!last && !liveSeen && turnRunId !== null) {
      prefixRunStates.push({
        runId: turnRunId,
        status,
        startedAtMs: outcome?.startedAtMs,
        completedAtMs: outcome?.completedAtMs,
      });
    }
    const current = last && !openingPrompt && (pendingRunId === null || turnRunId === null || turnRunId === pendingRunId);
    const open = status === "waiting" || status === "running" || status === "starting"
      || status === "preparing" || status === "queued"
      || (status === undefined && (turnHasLive || (current && inFlight)));
    flushRun(open);
    const failure = status === "failed" || (status === undefined && stopReason === "error");
    const stopped = status === "interrupted" || status === "cancelled" || status === "rolledBack"
      || (status === undefined && (stopReason === "aborted" || stopReason === "cancelled"));
    const terminal = open ? undefined : failure ? "failed" : stopped ? "stopped" : undefined;
    const foldId = `turn:${turnId}`;
    /* A fold holds everything the turn produced except its last prose: the
     * thinking, the calls, and the narration on the way to the answer. */
    const answerId = open ? null : lastReplyId(turnRows);
    const folds = (row: TranscriptRow) =>
      row.kind === "process" || (row.kind === "assistant" && row.id !== answerId);
    const hasContent = !open && turnRows.some(folds);
    const collapsible = hasContent && !interleavedInput && terminal === undefined;
    const tail = turnRows.at(-1);
    let addedHeader = false;
    for (const row of turnRows) {
      if (!addedHeader && !open && row.kind !== "user" && (hasContent || terminal !== undefined)) {
        const started = outcome?.startedAtMs ?? turnStartedAt;
        const ended = outcome?.completedAtMs ?? turnEndedAt;
        rows.push({
          kind: "turnFold", id: foldId, turnId,
          durationMs: terminal === undefined && started !== null && ended !== null
            ? Math.max(1000, ended - started) : null,
          outcome: terminal, collapsible,
        });
        addedHeader = true;
      }
      // Process rows are freshly built each call, so the fold marks them in
      // place; a cached reply row takes the copy the fold keeps for it.
      if (row.kind === "process") {
        row.openTurn = open;
        if (collapsible) row.foldId = foldId;
        rows.push(row);
        continue;
      }
      if (collapsible && row.kind === "assistant" && row.id !== answerId) {
        rows.push(foldedLeaf(row, foldId));
        continue;
      }
      rows.push(row);
    }
    if (terminal !== undefined && !addedHeader && turnRows.length > 0) {
      rows.push({ kind: "turnFold", id: foldId, turnId, durationMs: null, outcome: terminal, collapsible: false });
    }
    if (!open && closingActions !== null) {
      closingActions.alwaysVisible = current && tail?.id === closingActions.replyId;
      // The actions copy the reply they belong to, so they fold with it.
      if (collapsible && closingActions.replyId !== answerId) closingActions.foldId = foldId;
      rows.push(closingActions);
    }
    turnRows = [];
    stopReason = null;
    closingActions = null;
    interleavedInput = false;
    turnHasLive = false;
    turnStartedAt = null;
    turnEndedAt = null;
  };

  const enterRun = (id: string | null | undefined, rowId: string, startsTurn: boolean) => {
    if (turnRows.length === 0 && run.length === 0 || (id && turnRunId && id !== turnRunId)
        || (startsTurn && (!id || id !== turnRunId))) {
      const priorRunId = turnRunId;
      const hadRows = turnRows.length > 0 || run.length > 0;
      closeTurn();
      if (
        hadRows
        && !liveSeen
        && !pushingLive
        && rows.length > 0
        && rows[rows.length - 1]!.kind !== "user"
      ) {
        nextPrefix = {
          messageCount: currentMessageIndex,
          rowCount: rows.length,
          lastRunId: priorRunId,
          runStateCount: prefixRunStates.length,
        };
      }
      turnId = id ?? rowId;
      turnRunId = id ?? null;
      runIndex = 0;
      hasSteered = false;
    } else if (turnRunId === null && id) {
      turnRunId = id;
    }
  };

  const userRow = (row: Omit<UserMessageRow, "groupedWithPrevious" | "groupedWithNext" | "continuesSteer">): UserMessageRow => {
    const steered = isSteerIntent(row.intent);
    const continuesSteer = steered && hasSteered;
    if (steered) hasSteered = true;
    return {
      ...row,
      groupedWithPrevious: false,
      groupedWithNext: false,
      continuesSteer,
    };
  };

  const pushMessage = (message: ChatMessage | LiveMessage, streaming = false) => {
    const stored = "role" in message ? message : null;
    /* A compaction closes the steps before it and then stands alone: it is not a
     * turn, so it does not open a run or take part in a reply's actions. */
    if (stored?.role === "system") {
      flushRun(false);
      if (stored.at !== null) {
        turnStartedAt ??= stored.at;
        turnEndedAt = Math.max(turnEndedAt ?? stored.at, stored.at);
      }
      for (const row of systemRowsOf(stored)) turnRows.push(row);
      return;
    }
    if (stored?.role === "user") {
      enterRun(message.runId, message.id, !isSteerIntent(stored.intent));
      flushRun(false);
      const previous = turnRows.at(-1);
      if (previous !== undefined && previous.kind !== "user") interleavedInput = true;
      if (stored.at !== null) {
        turnStartedAt ??= stored.at;
        turnEndedAt = Math.max(turnEndedAt ?? stored.at, stored.at);
      }
      const parts = stored.parts;
      const steered = isSteerIntent(stored.intent);
      const continuesSteer = steered && hasSteered;
      if (steered) hasSteered = true;
      const cached = userLeafCache.get(stored);
      let leaf: UserMessageRow;
      if (cached !== undefined && cached.parts === parts && cached.leaf.continuesSteer === continuesSteer) {
        leaf = cached.leaf;
      } else {
        leaf = {
          kind: "user",
          id: stored.id,
          text: stored.text,
          images: stored.images ?? [],
          files: stored.files ?? [],
          at: stored.at,
          attachments: stored.attachments,
          intent: stored.intent,
          groupedWithPrevious: false,
          groupedWithNext: false,
          continuesSteer,
        };
        userLeafCache.set(stored, { parts, leaf });
      }
      turnRows.push(leaf);
      return;
    }
    enterRun(message.runId, message.id, false);
    turnHasLive ||= streaming;
    const runState = turnRunId === null ? undefined : context?.find(turnRunId)?.status;
    const writing = streaming && (runState === undefined || runState === "running");
    const at = stored?.at ?? null;
    if (stored?.stopReason) stopReason = stored.stopReason;
    const storedMessage = stored !== null && !streaming ? stored : null;
    if (storedMessage !== null) {
      const leaf = assistantLeaf(storedMessage);
      for (const operation of leaf.operations) {
        if (operation.kind === "run") {
          for (const item of operation.items) {
            stamp(item.stampAt);
            run.push(item.row);
          }
          continue;
        }
        flushRun(false);
        if (at !== null) {
          turnStartedAt ??= at;
          turnEndedAt = Math.max(turnEndedAt ?? at, at);
        }
        turnRows.push(operation.row);
        if (operation.kind === "text" && operation.actions !== null) {
          closingActions = {
            kind: "assistantActions", id: `actions:${turnId}`, replyId: operation.row.id, at,
            text: operation.actions.text,
            alwaysVisible: false,
            outputTokens: operation.actions.outputTokens,
            durationMs: operation.actions.durationMs,
          };
        }
      }
      return;
    }
    const parts = orderedParts(message);
    let lastTextIndex = -1;
    for (let index = parts.length - 1; index >= 0; index--) {
      const part = parts[index]!;
      if (part.kind === "text" && part.text.trim() !== "") {
        lastTextIndex = index;
        break;
      }
    }
    let textIndex = 0;
    for (const [index, part] of parts.entries()) {
      if (part.kind === "thinking") {
        if (part.text.trim() === "") continue;
        stamp(at);
        run.push({ kind: "thought", id: `thought:${message.id}:${index}`, at, text: part.text });
        continue;
      }
      if (part.kind === "call") {
        stamp(part.call.at ?? at);
        run.push(callRow(part.call, at));
        continue;
      }
      if (part.kind === "image") {
        if (part.src.trim() === "") continue;
        flushRun(false);
        if (at !== null) {
          turnStartedAt ??= at;
          turnEndedAt = Math.max(turnEndedAt ?? at, at);
        }
        turnRows.push({
          kind: "assistantImages",
          id: `image:${message.id}:${index}`,
          at,
          images: [part.src],
        });
        continue;
      }
      // A compaction or notice belongs to a system row, which never takes this path.
      if (part.kind === "compaction" || part.kind === "notice") continue;
      if (part.text.trim() === "") continue;
      flushRun(false);
      if (at !== null) {
        turnStartedAt ??= at;
        turnEndedAt = Math.max(turnEndedAt ?? at, at);
      }
      const id = textRowId(message.id, textIndex++);
      if (index === lastTextIndex && !streaming) {
        closingActions = {
          kind: "assistantActions", id: `actions:${turnId}`, replyId: id, at,
          text: part.text,
          alwaysVisible: false, outputTokens: stored?.outputTokens, durationMs: stored?.durationMs,
        };
      }
      turnRows.push({
        kind: "assistant",
        id,
        text: part.text,
        at,
        live: writing && index === parts.length - 1,
        streaming: streaming && index === lastTextIndex,
      });
    }
  };

  for (let index = startIndex; index <= messages.length; index++) {
    currentMessageIndex = index;
    if (live !== null && index === liveIndex) {
      pushingLive = true;
      pushMessage(live, true);
      pushingLive = false;
      liveSeen = true;
    }
    if (index < messages.length) pushMessage(messages[index]!);
  }

  closeTurn(true);
  const working = { kind: "working" as const, id: "status:working" };
  if (inFlight && !openingPrompt) rows.push(working);
  if (pendingRunId !== null && turnRunId !== pendingRunId) hasSteered = false;
  for (const pending of pendingSteers) {
    rows.push(userRow({
      kind: "user",
      id: `pending:${pending.id}`,
      text: pending.text,
      images: [],
      files: pending.files,
      at: null,
      intent: "steer",
      pending: true,
    }));
  }
  if (localSubmission !== null) {
    rows.push(userRow({
      kind: "user",
      id: localSubmission.id,
      text: localSubmission.text,
      images: localSubmission.images,
      files: localSubmission.files,
      at: localSubmission.at,
      ...(localSubmission.intent === undefined ? {} : { intent: localSubmission.intent }),
      pending: true,
      echo: true,
    }));
  }
  if (inFlight && openingPrompt) rows.push(working);

  groupUserRows(rows, groupedStart);

  const boundary = nextPrefix as { messageCount: number; rowCount: number; lastRunId: string | null; runStateCount: number } | null;
  if (boundary !== null) {
    lastPrefix = {
      messageCount: boundary.messageCount,
      messages: messages.slice(0, boundary.messageCount),
      rows: rows.slice(0, boundary.rowCount),
      lastRunId: boundary.lastRunId,
      hasRunContext: context !== null,
      runStates: prefixRunStates.slice(0, boundary.runStateCount),
    };
  }
  return rows;
}

/** Expanding a turn restores everything its fold hides, in order. */
export function visibleTranscriptRows(
  rows: readonly TranscriptRow[],
  openedTurnFolds: readonly string[],
): TranscriptRow[] {
  const openTurns = new Set(openedTurnFolds);
  return rows.filter(
    (row) => !("foldId" in row) || row.foldId === undefined || openTurns.has(row.foldId),
  );
}

/** How long the run has been going: whole seconds under a minute, then only the
 * non-zero h / m / s parts. */
export function formatWorkingDuration(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor((Number.isFinite(elapsedMs) ? elapsedMs : 0) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const parts: string[] = [];
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) parts.push(t("time.hours", { count: hours }));
  if (minutes > 0) parts.push(t("time.minutes", { count: minutes }));
  if (rest > 0) parts.push(t("time.seconds", { count: rest }));
  return parts.join(" ");
}

/** How long a closed turn took: the seconds always show beside minutes. */
export function formatRunDuration(elapsedMs: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(elapsedMs) ? elapsedMs : 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(t("time.hours", { count: hours }));
  if (total >= 60) parts.push(t("time.minutes", { count: minutes }));
  parts.push(t("time.seconds", { count: seconds }));
  return parts.join(" ");
}

/** How fast a finished response generated. */
export function tokenRateLabel(
  outputTokens: number | null | undefined,
  durationMs: number | null | undefined,
): string | null {
  if (outputTokens == null || durationMs == null || outputTokens <= 0 || durationMs <= 0) return null;
  const perSecond = outputTokens / (durationMs / 1000);
  const rounded = perSecond < 10 ? Math.round(perSecond * 10) / 10 : Math.round(perSecond);
  return `${rounded} tok/s`;
}

export function processTitle(counts: readonly { kind: ProcessActivity; count: number }[]): string {
  const selected = counts.slice(0, 2).map(({ kind, count }) => processCountLabel(kind, count));
  const remaining = counts.slice(2).reduce((total, { count }) => total + count, 0);
  const labels = remaining > 0
    ? [...selected, t(`process.remaining.${remaining === 1 ? "one" : "many"}`, { count: remaining })]
    : selected;
  const first = labels[0];
  if (first === undefined) return processKindLabel("thinking");
  const second = labels[1];
  if (second === undefined) return first;
  if (labels.length === 2) return t("process.pair", { first, second: lower(second) });
  return t("process.triple", { first, second: lower(second), third: lower(labels[2]!) });
}

export function processKindLabel(kind: ProcessActivity | "thinking"): string {
  return t(`process.${kind}`);
}

function processCountLabel(kind: ProcessActivity, count: number): string {
  return t(`process.counts.${kind}.${count === 1 ? "one" : "many"}`, { count });
}

export function thoughtPreview(text: string): string {
  return firstLine(reasoningText(text)).replaceAll("**", "").trim();
}

export function processGroupTitle(row: ProcessRow): string {
  if (row.counts.length > 0) return processTitle(row.counts);
  if (row.items.length > 1) return t("process.thoughts", { count: row.items.length });
  for (let index = row.items.length - 1; index >= 0; index -= 1) {
    const item = row.items[index]!;
    if (item.kind !== "thought") continue;
    const preview = thoughtPreview(item.text);
    return preview === "" ? processKindLabel("thinking") : preview;
  }
  return processKindLabel("thinking");
}

function lower(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** A message clock: `HH:mm` today, `M/D HH:mm` earlier this year, and
 * `YYYY/M/D HH:mm` before that. */
export function formatMessageClock(at: number, now: number = Date.now()): string {
  const date = new Date(at);
  const current = new Date(now);
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (
    date.getFullYear() === current.getFullYear()
    && date.getMonth() === current.getMonth()
    && date.getDate() === current.getDate()
  ) {
    return clock;
  }
  const day = `${date.getMonth() + 1}/${date.getDate()}`;
  return date.getFullYear() === current.getFullYear()
    ? `${day} ${clock}`
    : `${date.getFullYear()}/${day} ${clock}`;
}
