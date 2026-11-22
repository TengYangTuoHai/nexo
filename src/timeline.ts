/** The transcript's row model: user bubbles, assistant prose, step-process
 * groups and the fold over a completed turn. Presentation reads these and
 * decides nothing itself. */

import { t } from "nsh/i18n";
import type {
  ChatMessage,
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
  at: number;
  intent?: PromptIntent;
};

export type AssistantMessageRow = {
  kind: "assistant";
  id: string;
  text: string;
  at: number | null;
  live: boolean;
  showsMeta: boolean;
  outputTokens?: number | null;
  durationMs?: number | null;
};

/** What kind of row a tool call makes — DeepSeek Harness's `ToolRowVariant`,
 * narrowed to the tools the agents here expose. */
export type ToolVariant = "read" | "search" | "bash" | "write" | "edit" | "others";

export function toolVariant(name: string): ToolVariant {
  switch (name) {
    case "read":
      return "read";
    case "grep":
    case "find":
      return "search";
    case "bash":
      return "bash";
    case "write":
      return "write";
    case "edit":
      return "edit";
    default:
      return "others";
  }
}

/** What a step-process group counts a call as — DeepSeek Harness's
 * `ProcessActivity`, narrowed to the tools this app classifies. */
export type ProcessActivity = "read" | "search" | "write" | "edit" | "commands" | "tools";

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
    default:
      return "tools";
  }
}

/** One line of a diff card, as DeepSeek Harness's `DiffBlock` draws it. */
export type DiffLine = { kind: "add" | "remove" | "context" | "gap"; text: string };

/** What an edit or write call changed. */
export type CallDiff = { added: number; removed: number; lines: DiffLine[] };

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
};

export type TurnFoldRow = {
  kind: "turnFold";
  id: string;
  turnId: string;
  durationMs: number | null;
};

export type TranscriptMessageRow = UserMessageRow | AssistantMessageRow;
export type TranscriptRow = TranscriptMessageRow | ProcessRow | TurnFoldRow;

export type LiveMessage = {
  id: string;
  text: string;
  parts?: readonly MessagePart[];
  thoughts: readonly string[];
  calls: readonly ToolCallRow[];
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

function callLabel(name: string, variant: ToolVariant, args: Record<string, unknown> | null): string {
  if (variant === "bash") {
    const description = arg(args, "description");
    if (description !== "") return firstLine(description);
    const command = arg(args, "command");
    if (command !== "") return firstLine(command);
    return name;
  }
  if (variant === "read" || variant === "write" || variant === "edit") {
    const path = arg(args, "path") || arg(args, "file_path");
    return path === "" ? name : firstLine(path);
  }
  if (variant === "search") {
    const pattern = arg(args, "pattern") || arg(args, "path");
    return pattern === "" ? name : firstLine(pattern);
  }
  for (const value of Object.values(args ?? {})) {
    if (typeof value === "string" && value.trim() !== "") return `${name} · ${firstLine(value.trim())}`;
  }
  return name;
}

function diffPair(oldText: string, newText: string): DiffLine[] {
  const before = oldText.split("\n");
  const after = newText.split("\n");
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

function editDiff(args: Record<string, unknown> | null): CallDiff | undefined {
  const pairs: { oldText: string; newText: string }[] = [];
  const edits = args?.edits;
  if (Array.isArray(edits)) {
    for (const edit of edits) {
      if (typeof edit !== "object" || edit === null) continue;
      const oldText = (edit as Record<string, unknown>).oldText;
      const newText = (edit as Record<string, unknown>).newText;
      if (typeof oldText === "string" && typeof newText === "string") pairs.push({ oldText, newText });
    }
  }
  if (pairs.length === 0) {
    const oldText = arg(args, "oldText");
    const newText = arg(args, "newText");
    if (oldText !== "" || newText !== "") pairs.push({ oldText, newText });
  }
  if (pairs.length === 0) return undefined;
  const lines = pairs.flatMap(({ oldText, newText }) => diffPair(oldText, newText));
  return summarizeDiff(lines);
}

function writeDiff(args: Record<string, unknown> | null): CallDiff | undefined {
  const content = args?.content;
  if (typeof content !== "string" || content === "") return undefined;
  return summarizeDiff(content.split("\n").map((text) => ({ kind: "add" as const, text })));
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

export function callRow(call: Pick<ToolCallRow, "id" | "name" | "args" | "failed" | "running" | "output">, at: number | null = null): CallRow {
  const variant = toolVariant(call.name);
  const command = variant === "bash" ? arg(call.args, "command") : "";
  const path = variant === "read" || variant === "write" || variant === "edit"
    ? arg(call.args, "path") || arg(call.args, "file_path")
    : "";
  const pattern = variant === "search" ? arg(call.args, "pattern") || arg(call.args, "path") : "";
  const offset = variant === "read" ? call.args?.offset : undefined;
  return {
    kind: "call",
    id: call.id,
    at,
    name: call.name,
    variant,
    label: callLabel(call.name, variant, call.args),
    failed: call.failed,
    running: call.running,
    ...(call.output ? { output: call.output } : {}),
    input: formatToolBody(call.args),
    ...(command !== "" ? { command } : {}),
    ...(path !== "" ? { path } : {}),
    ...(pattern !== "" ? { pattern } : {}),
    ...(typeof offset === "number" && Number.isInteger(offset) && offset >= 1 ? { offset } : {}),
    ...(variant === "edit" ? { diff: editDiff(call.args) }
      : variant === "write" ? { diff: writeDiff(call.args) }
      : {}),
  };
}

type Part = { kind: "text"; text: string } | { kind: "thinking"; text: string } | { kind: "call"; call: ToolCallRow };

function orderedParts(message: ChatMessage): Part[] {
  if (message.parts !== undefined) return [...message.parts];
  const parts: Part[] = [];
  for (const text of message.thoughts ?? []) parts.push({ kind: "thinking", text });
  if (message.text !== "") parts.push({ kind: "text", text: message.text });
  for (const call of message.calls ?? []) parts.push({ kind: "call", call });
  return parts;
}

function liveParts(message: LiveMessage): Part[] {
  if (message.parts !== undefined) return [...message.parts];
  const parts: Part[] = [];
  for (const text of message.thoughts) parts.push({ kind: "thinking", text });
  if (message.text !== "") parts.push({ kind: "text", text: message.text });
  for (const call of message.calls) parts.push({ kind: "call", call });
  return parts;
}

function textRowId(messageId: string, textIndex: number): string {
  return textIndex === 0 ? messageId : `${messageId}:text:${textIndex}`;
}

function activityCounts(items: readonly (ThoughtRow | CallRow)[]): { kind: ProcessActivity; count: number }[] {
  const priority: Record<ProcessActivity, number> = {
    commands: 0,
    edit: 0,
    write: 0,
    read: 1,
    search: 1,
    tools: 2,
  };
  const counts = new Map<ProcessActivity, { count: number; first: number }>();
  for (const [index, item] of items.entries()) {
    if (item.kind !== "call") continue;
    const kind = activityOf(item.variant);
    const seen = counts.get(kind);
    if (seen) seen.count += 1;
    else counts.set(kind, { count: 1, first: index });
  }
  return [...counts.entries()]
    .sort((a, b) => priority[a[0]] - priority[b[0]] || a[1].first - b[1].first)
    .map(([kind, { count }]) => ({ kind, count }));
}

function liveActivity(items: readonly (ThoughtRow | CallRow)[]): {
  activity: ProcessActivity | "thinking";
  detail: string;
} {
  for (const item of items) {
    if (item.kind === "call" && item.running) return { activity: activityOf(item.variant), detail: item.label };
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

/** The rows on screen: the thread's messages, the live reply, and the prompts
 * the host is holding. Thinking and tool calls join a step-process group, prose
 * stands outside it, and a closed turn's groups sit behind a fold row. */
export function transcriptRows(
  messages: readonly ChatMessage[],
  live: LiveMessage | null,
  turnOpen: boolean,
  pendingSteers: readonly PendingSteer[] = [],
  localSubmission: LocalSubmission | null = null,
): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  let turnId = "t0";
  let runIndex = 0;
  let run: (ThoughtRow | CallRow)[] = [];
  let runStartedAt: number | null = null;
  let runEndedAt: number | null = null;
  let turnStartedAt: number | null = null;
  let turnEndedAt: number | null = null;
  let turnRows: TranscriptRow[] = [];
  let turnHasGroups = false;

  const stamp = (at: number | null) => {
    if (at === null) return;
    if (runStartedAt === null || at < runStartedAt) runStartedAt = at;
    if (runEndedAt === null || at > runEndedAt) runEndedAt = at;
    if (turnStartedAt === null || at < turnStartedAt) turnStartedAt = at;
    if (turnEndedAt === null || at > turnEndedAt) turnEndedAt = at;
  };

  const flushRun = (running: boolean, openTurn = false) => {
    if (run.length === 0) return;
    const active = running || run.some((item) => item.kind === "call" && item.running);
    const live = liveActivity(run);
    turnRows.push({
      kind: "process",
      id: `process:${turnId}:${runIndex}`,
      turnId,
      at: runStartedAt,
      items: run,
      running: active,
      openTurn,
      activity: active ? live.activity : "thinking",
      detail: active ? live.detail : "",
      counts: activityCounts(run),
      seat:
        turnRows.length > 0 && turnRows[turnRows.length - 1]!.kind === "assistant"
          ? "reply"
          : "fold",
      startedAt: runStartedAt,
      endedAt: runEndedAt,
    });
    turnHasGroups = true;
    runIndex += 1;
    run = [];
    runStartedAt = null;
    runEndedAt = null;
  };

  const closeTurn = (open: boolean) => {
    flushRun(false);
    if (open) {
      turnRows = turnRows.map((row): TranscriptRow =>
        row.kind === "process" ? { ...row, openTurn: true } : row
      );
    }
    if (turnRows.length > 0) {
      if (turnHasGroups && !open) {
        rows.push({
          kind: "turnFold",
          id: `turn:${turnId}`,
          turnId,
          durationMs:
            turnStartedAt !== null && turnEndedAt !== null
              ? Math.max(1000, turnEndedAt - turnStartedAt)
              : null,
        });
      }
      if (!open) {
        for (let index = turnRows.length - 1; index >= 0; index -= 1) {
          const row = turnRows[index]!;
          if (row.kind !== "assistant" || row.live) continue;
          turnRows[index] = { ...row, showsMeta: true };
          break;
        }
      }
      rows.push(...turnRows);
    }
    turnRows = [];
    turnHasGroups = false;
  };

  const pushUser = (row: Omit<UserMessageRow, "groupedWithPrevious" | "groupedWithNext" | "continuesSteer">) => {
    closeTurn(false);
    turnId = row.id;
    runIndex = 0;
    turnStartedAt = row.at;
    turnEndedAt = row.at;
    rows.push({
      ...row,
      groupedWithPrevious: false,
      groupedWithNext: false,
      continuesSteer: false,
    });
  };

  const pushMessage = (message: ChatMessage) => {
    if (message.role === "user") {
      pushUser({
        kind: "user",
        id: message.id,
        text: message.text,
        images: message.images ?? [],
        files: message.files ?? [],
        at: message.at,
        ...(message.intent === undefined ? {} : { intent: message.intent }),
      });
      return;
    }
    const parts = orderedParts(message);
    if (parts.some((part) => part.kind === "thinking") && run.some((item) => item.kind === "thought")) {
      flushRun(false);
    }
    stamp(message.at);
    let textIndex = 0;
    for (const [index, part] of parts.entries()) {
      if (part.kind === "thinking") {
        if (part.text.trim() === "") continue;
        run.push({ kind: "thought", id: `thought:${message.id}:${index}`, at: message.at, text: part.text });
        continue;
      }
      if (part.kind === "call") {
        run.push(callRow(part.call, message.at));
        continue;
      }
      if (part.text === "") continue;
      flushRun(false);
      turnRows.push({
        kind: "assistant",
        id: textRowId(message.id, textIndex),
        text: part.text,
        at: message.at,
        live: false,
        showsMeta: false,
        outputTokens: message.outputTokens ?? null,
        durationMs: message.durationMs ?? null,
      });
      textIndex += 1;
    }
  };

  for (const message of messages) pushMessage(message);

  if (live !== null) {
    const parts = liveParts(live);
    if (parts.some((part) => part.kind === "thinking") && run.some((item) => item.kind === "thought")) {
      flushRun(false, turnOpen);
    }
    const textParts = parts.filter((part) => part.kind === "text" && part.text !== "").length;
    let textIndex = 0;
    for (const [index, part] of parts.entries()) {
      if (part.kind === "thinking") {
        if (part.text.trim() === "") continue;
        run.push({ kind: "thought", id: `thought:${live.id}:${index}`, at: null, text: part.text });
        continue;
      }
      if (part.kind === "call") {
        run.push(callRow(part.call, null));
        continue;
      }
      if (part.text === "") continue;
      flushRun(false, turnOpen);
      turnRows.push({
        kind: "assistant",
        id: textRowId(live.id, textIndex),
        text: part.text,
        at: null,
        live: textIndex === textParts - 1,
        showsMeta: false,
      });
      textIndex += 1;
    }
    if (run.length > 0) {
      const tail = parts[parts.length - 1];
      flushRun(turnOpen && tail !== undefined && tail.kind !== "text", turnOpen);
    }
  }

  for (const pending of pendingSteers) {
    pushUser({
      kind: "user",
      id: `pending:${pending.id}`,
      text: pending.text,
      images: [],
      files: pending.files,
      at: null,
      intent: "steer",
      pending: true,
    });
  }
  if (localSubmission !== null) {
    pushUser({
      kind: "user",
      id: localSubmission.id,
      text: localSubmission.text,
      images: localSubmission.images,
      files: localSubmission.files,
      at: localSubmission.at,
      ...(localSubmission.intent === undefined ? {} : { intent: localSubmission.intent }),
      pending: true,
      echo: true,
    });
  }
  closeTurn(turnOpen);

  return rows.map((row, index) => {
    if (row.kind !== "user") return row;
    const previous = rows[index - 1];
    const next = rows[index + 1];
    const groupedWithPrevious = previous?.kind === "user";
    /* Stored rows only look ahead to another stored row; pending rows look
     * ahead through their own list. The last pending row does not join the
     * local echo that follows it, matching the durable handover. */
    const groupedWithNext = next?.kind === "user"
      && (row.pending !== true ? next.pending !== true : next.pending === true && next.echo !== true);
    if (!groupedWithPrevious && !groupedWithNext) return row;
    return {
      ...row,
      groupedWithPrevious,
      groupedWithNext,
      continuesSteer: groupedWithPrevious
        && isSteerIntent(row.intent)
        && isSteerIntent(previous?.kind === "user" ? previous.intent : undefined),
    };
  });
}

/** A closed turn's groups sit behind its fold: they are in the list only while
 * the fold is open. The running turn's groups always show. */
export function visibleTranscriptRows(
  rows: readonly TranscriptRow[],
  openedTurnFolds: readonly string[],
): TranscriptRow[] {
  const openTurns = new Set(
    rows.flatMap((row) =>
      row.kind === "turnFold" && openedTurnFolds.includes(row.id) ? [row.turnId] : []
    ),
  );
  return rows.filter(
    (row) => row.kind !== "process" || row.openTurn || row.running || openTurns.has(row.turnId),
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
