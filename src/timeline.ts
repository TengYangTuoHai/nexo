/** The transcript's rows: which rows a thread's messages make, and how they group.
 * Mirrors DeepSeek Harness's conversation layout: a turn's thinking blocks and
 * tool calls join a step-process group (`ChatGroupSeat`), the assistant's prose
 * stands outside it, and a closed turn folds its groups behind a duration row
 * (`TurnProcessNodeView`). Presentation reads these and decides nothing itself. */

import { t } from "nsh/i18n";
import type { ChatMessage, MessagePart, PromptIntent } from "./threads";

/** What the reply row is called while the model is still writing it. The row itself
 * is keyed by the message's own id — the daemon publishes the same one when the
 * message settles — and this only names the state, for the tests that tell a reply
 * still arriving from one that landed. */
export const LIVE_ROW_ID = "streaming";

/** One row of the transcript. */
export type TimelineRow = {
  kind: "message";
  id: string;
  role: "user" | "assistant";
  text: string;
  /** The images the prompt carried, above its text in the bubble. Only a user
   * prompt has them. */
  images?: readonly string[];
  /** When it was sent, in Unix ms; null when its source carried no timestamp. */
  at: number | null;
  /** How a user prompt reached Pi — T3 Code's `inputIntent`. */
  intent?: PromptIntent;
  /** The row before / after is another of our own user turns, so the two bubbles
   * group: their facing corners tighten and they sit 4pt apart (T3 Code's
   * `groupedWithPrevious` / `groupedWithNext`). */
  groupedWithPrevious: boolean;
  groupedWithNext: boolean;
  /** A steer that follows another steer: T3 Code marks the run once, not each row. */
  continuesSteer: boolean;
  /** The prompt is long enough that T3 Code folds it until asked to show it. */
  collapsible: boolean;
  /** The reply still streaming: no timestamp, no actions, no fold. */
  live: boolean;
  /** The actions under the reply — copy, then when it landed. T3 Code's
   * `showAssistantMeta`: only the reply that ended a response carries them, so a
   * turn whose answer came in several messages does not repeat the line under each
   * one, and a response still under way carries none. */
  showsMeta: boolean;
  /** What this finished response generated, as Pi counted it. Only the assistant
   * reply that ended a response can state a rate; live and user rows carry none. */
  outputTokens?: number | null;
  /** Pi's own clock for that response, from request start to its end. */
  durationMs?: number | null;
};

function isSteer(intent: PromptIntent | undefined): boolean {
  return intent === "steer" || intent === "promoted_queued_to_steer";
}

/** Whether a row marks itself "Steer" above the bubble. T3 Code marks a steer, but
 * only once per run: a steer that follows one continues the mark the first made. */
export function showsSteerMarker(row: TimelineRow): boolean {
  return isSteer(row.intent) && !row.continuesSteer;
}

/** The reply still streaming in, as one assistant row: DeepSeek Harness keeps its
 * row in the timeline while only its text grows.
 *
 * The row carries the id of the message being written, which is the id the daemon
 * settles it under: one message, one row, from the first token to the stored turn.
 * Keyed by a constant instead, the row a reader was watching was removed and another
 * put where it had stood the moment the message ended, so everything in it was built
 * again — the markdown body included. */
export function liveTimelineRow(id: string, text: string, live = true): TimelineRow {
  return {
    kind: "message",
    id,
    role: "assistant",
    text,
    at: null,
    groupedWithPrevious: false,
    groupedWithNext: false,
    continuesSteer: false,
    collapsible: false,
    live,
    showsMeta: false,
  };
}

/** What kind of row a tool call makes — DeepSeek Harness's `ToolRowVariant`, for
 * the tools Pi has (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, and
 * whatever an extension adds). It picks the icon, the title, and the card the
 * row opens to. `ls` is deliberately unclassified, as in DSH: it is a tool call
 * like any other, titled by its name. */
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
 * `ProcessActivity`, narrowed to the tools Pi has. It feeds the closed group's
 * title ("Ran commands, Read files") and the live one ("Running commands"). */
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

/** One line of a diff card, as DeepSeek Harness's `DiffBlock` draws it; "gap"
 * is the ⋯ row that stands in for the lines a cap hides. */
export type DiffLine = { kind: "add" | "remove" | "context" | "gap"; text: string };

/** What an edit or write call changed: the totals the collapsed row badges
 * (+N −M) and the lines its card opens to. */
export type CallDiff = { added: number; removed: number; lines: DiffLine[] };

/** One tool call as the transcript draws it — DeepSeek Harness's `ToolRowModel`,
 * from what Pi reported of it. */
export type CallRow = {
  kind: "call";
  id: string;
  at: number | null;
  /** The wire name: the generic row titles itself by it, and it selects the card. */
  name: string;
  variant: ToolVariant;
  /** The collapsed line — the command, the path, the pattern — as DSH's
   * `deriveSummary` settles it: what the call was on, not what it returned. */
  label: string;
  failed: boolean;
  running: boolean;
  /** What the tool printed, when it has printed something: the card's OUT. */
  output?: string;
  /** The arguments as the generic card shows them (DSH's `formatToolBody`). */
  input: string;
  /** What the card is built from: the command, the path, the pattern, the line
   * the read opened at. Absent when the call did not carry one. */
  command?: string;
  path?: string;
  pattern?: string;
  offset?: number;
  /** For an edit or write call, what it changed, read off its arguments. */
  diff?: CallDiff;
};

/** What one thinking block adds to a step-process group — DeepSeek Harness's
 * `ReasoningRow`, one row per block, in the order the model wrote them. */
export type ThoughtRow = {
  kind: "thought";
  id: string;
  at: number | null;
  text: string;
};

/** A run of thinking blocks and tool calls between prose or input: DeepSeek
 * Harness's step-process group. Its header carries the live title while the turn
 * runs and the counted title once it closes. */
export type ProcessRow = {
  kind: "process";
  id: string;
  /** The turn this group belongs to: the fold above it keys on this. */
  turnId: string;
  at: number | null;
  items: (ThoughtRow | CallRow)[];
  /** The turn is still running: the header shimmers and titles the live activity. */
  running: boolean;
  /** The turn is still running, so this group stays on screen even after its
   * step settled: an open turn has no fold to reveal it, and hiding it would
   * make the work between two replies appear only when the turn ends. */
  openTurn: boolean;
  /** The live title's activity — the running call's kind, else thinking. */
  activity: ProcessActivity | "thinking";
  /** The live title's detail: the running call's line, or the thought's. */
  detail: string;
  /** Distinct calls per kind, most first: the closed title's ingredients. */
  counts: { kind: ProcessActivity; count: number }[];
  /** What the group sits under: the reply it followed, or — as the turn's first
   * row — the fold above it. A group under a reply takes the flow gap DSH gives
   * prose (`PROCESS_FLOW_GAP`), not the 16pt it takes under a fold, so a reply
   * with no actions does not leave a line of air under itself. */
  seat: "fold" | "reply";
  /** The first and last timestamp the group's messages carry. */
  startedAt: number | null;
  endedAt: number | null;
};

/** The fold a closed turn puts above its groups — DeepSeek Harness's
 * `TurnProcessNodeView`: "Completed in 12s", opened to the step process. */
export type TurnFoldRow = {
  kind: "turnFold";
  id: string;
  turnId: string;
  /** How long the turn took, in ms; null when its messages carried no stamps. */
  durationMs: number | null;
};

/** What the transcript list holds: a turn's prose, a step-process group, or the
 * fold over a closed turn's groups. A group's items — thoughts and calls — are
 * rows of the group body, never of the list itself. */
export type TranscriptRow = TimelineRow | ProcessRow | TurnFoldRow;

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

/** The settled preview: the block's first line (DeepSeek Harness's `firstLine`). */
export function firstLine(text: string): string {
  const newline = text.indexOf("\n");
  return newline === -1 ? text : text.slice(0, newline);
}

/** The streaming preview (DeepSeek Harness's `latestCompletedParagraphFirstLine`):
 * the first line of the last paragraph whose first line has completed, so the
 * collapsed line advances a paragraph at a time as the model writes — and stays
 * still while the model stalls. */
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

/** A string argument, when the call carried one. */
function arg(args: Record<string, unknown> | null, key: string): string {
  const value = args?.[key];
  return typeof value === "string" ? value.trim() : "";
}

/** The one line a call gets — DeepSeek Harness's `SUMMARY_KEYS`: the command's
 * description before the command, the path for file tools, the pattern for
 * search, and for a generic tool its name leads the summary. */
export function callLabel(name: string, variant: ToolVariant, args: Record<string, unknown> | null): string {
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
  // The generic row keeps the wire name in the summary slot (DSH's `toolRowModel`).
  for (const value of Object.values(args ?? {})) {
    if (typeof value === "string" && value.trim() !== "") return `${name} · ${firstLine(value.trim())}`;
  }
  return name;
}

/** The lines a replacement touches: whole lines common to both sides are kept
 * as context (three at most per side), the rest split into removals and adds. */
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

/** What an edit call changed, read off Pi's arguments: `{path, edits: [{oldText,
 * newText}]}`, or the older `{path, oldText, newText}`. */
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

/** What a write call wrote: every line of the content it carried is an add. */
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

/** One call, from what Pi reported of it. */
export function callRow(call: ToolCallLike, at: number | null = null): CallRow {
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

/** The generic card's IN text, DSH's `formatToolBody`: the arguments as pretty
 * JSON, or nothing when the call carried none. */
function formatToolBody(args: Record<string, unknown> | null): string {
  if (args === null || Object.keys(args).length === 0) return "";
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return "";
  }
}

/** What a call needs to become a row: Pi's stored `toolCall` block or the live
 * `tool_execution_start` event, both reduced to the same facts. */
export type ToolCallLike = {
  id: string;
  name: string;
  args: Record<string, unknown> | null;
  failed: boolean;
  running: boolean;
  output?: string;
};

/** A message as the timeline reads it. A stored row already carries its calls as
 * `ToolCallRow`s, which are `ToolCallLike`s with a timestamp added; the live run
 * hands them over without one, so the timeline asks only for what a row uses. */
export type TranscriptMessage = Omit<ChatMessage, "calls"> & {
  calls?: readonly ToolCallLike[];
  thoughts?: readonly string[];
};

/** The reply still being written, as the timeline reads it: the same shapes a
 * stored message carries, with the live message's id so a block's row keeps its
 * id across the handover. */
export type LiveMessage = {
  id: string;
  text: string;
  /** The live row's blocks in the order they arrived, when the projection has
   * them; the three views below are the fallback for hand-built rows. */
  parts?: readonly MessagePart[];
  thoughts: readonly string[];
  calls: readonly ToolCallLike[];
};

/** A message's blocks in the order it was written. Rows built by hand carry the
 * three views instead, in the order the old timeline put them: thinking, prose,
 * then calls. */
type Part = { kind: "text"; text: string } | { kind: "thinking"; text: string } | { kind: "call"; call: ToolCallLike };

function orderedParts(message: TranscriptMessage): Part[] {
  if (message.parts !== undefined) return message.parts;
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

/** The row id of one prose block. The first block keeps the message's own id, so
 * the row a reader watches while it streams is the same row once it settles;
 * later blocks need their own keys because one message can hold several. */
function textRowId(messageId: string, textIndex: number): string {
  return textIndex === 0 ? messageId : `${messageId}:text:${textIndex}`;
}

/** The closed group's title ingredients: distinct calls per kind, most first,
 * ties in the order they happened (DSH's `ProcessActivitySummary.counts`). */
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

/** The live title's activity and detail: the call the run is inside, else the
 * thought it is writing (DSH's `summary.running` / `summary.runningDetail`). */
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

/** One prompt Pi is holding for the running turn, as the transcript shows it: the
 * words are already the user's, so they take their place in the flow the moment the
 * daemon has them, rather than when Pi gets round to delivering them. */
export type PendingSteer = {
  id: string;
  text: string;
};

/** The rows on screen: the thread's messages, the live reply, and the prompts Pi is
 * holding for the running turn, grouped the way DeepSeek Harness lays a turn out —
 * thinking and tool calls join a step-process group, prose stands outside it and
 * splits the runs, and a closed turn's groups sit behind a fold row. */
export function timelineRows(
  messages: readonly TranscriptMessage[],
  live: LiveMessage | null,
  /** Whether the turn on screen is still running: its groups title live, and no
   * fold row appears above them. */
  turnOpen: boolean,
  /** Prompts queued to steer the running turn. They were said after everything
   * already in the transcript and before anything Pi writes next, so they close the
   * live reply's turn and open one of their own. */
  pendingSteers: readonly PendingSteer[] = [],
): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  let turnId = "t0";
  let runIndex = 0;
  let run: (ThoughtRow | CallRow)[] = [];
  let runStartedAt: number | null = null;
  let runEndedAt: number | null = null;
  let turnStartedAt: number | null = null;
  let turnEndedAt: number | null = null;
  /* A turn's rows — its groups and its prose, interleaved as they came — are held
   * until the turn closes (the next prompt, or the end of the walk), because only
   * then is it known whether the turn is over: a closed turn gets the fold row
   * above its groups, a running one never does. */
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
      /* The run was opened by prose: the row above it in this turn is the reply
       * it followed. A turn's first group has no row above it here, and sits
       * under the fold the turn closes with. */
      seat:
        turnRows.length > 0 && turnRows[turnRows.length - 1]!.kind === "message" &&
        (turnRows[turnRows.length - 1] as TimelineRow).role === "assistant"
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
    /* The open turn's groups are part of the live transcript even when the step
     * that made them has already settled: there is no fold row yet to reveal
     * them, so they must not wait for the turn to end. */
    if (open) {
      turnRows = turnRows.map((row) =>
        row.kind === "process" ? { ...row, openTurn: true } : row,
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
      /* T3 Code's `showAssistantMeta`: the reply that ended the response carries
       * the actions once that response is over. A turn still running, or an
       * earlier message of a longer answer, carries none. */
      if (!open) {
        for (let index = turnRows.length - 1; index >= 0; index -= 1) {
          const row = turnRows[index]!;
          if (row.kind !== "message" || row.role !== "assistant" || row.live) continue;
          turnRows[index] = { ...row, showsMeta: true };
          break;
        }
      }
      rows.push(...turnRows);
    }
    turnRows = [];
    turnHasGroups = false;
  };

  const pushMessage = (message: TranscriptMessage) => {
    if (message.role === "user") {
      closeTurn(false);
      turnId = message.id;
      runIndex = 0;
      turnStartedAt = message.at;
      turnEndedAt = message.at;
      rows.push({
        kind: "message",
        id: message.id,
        role: "user",
        text: message.text,
        ...(message.images === undefined || message.images.length === 0 ? {} : { images: message.images }),
        at: message.at,
        ...(message.intent === undefined ? {} : { intent: message.intent }),
        groupedWithPrevious: false,
        groupedWithNext: false,
        continuesSteer: false,
        collapsible: shouldCollapsePrompt(message.text),
        live: false,
        showsMeta: false,
      });
      return;
    }
    /* An assistant message: its thinking blocks join the run, its prose closes
     * the run and stands outside it, and its calls join the run that asked for
     * them — DSH's `assistant-step`: "its reasoning row joins the step run and
     * its reply row stands outside it".
     *
     * A new reasoning item starts a new step. Agents that keep one item per
     * message (Harness, Pi) already arrive that way; Codex batches several items
     * into one message unless its translator closes each one, and a run that
     * swallowed them all would show only the last thought in its title. */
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
        kind: "message",
        id: textRowId(message.id, textIndex),
        role: "assistant",
        text: part.text,
        at: message.at,
        ...(message.intent === undefined ? {} : { intent: message.intent }),
        groupedWithPrevious: false,
        groupedWithNext: false,
        continuesSteer: false,
        collapsible: false,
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
      /* Prose closes the run before it: whatever thought or call led to this
       * sentence is no longer the live tail. */
      flushRun(false, turnOpen);
      turnRows.push(liveTimelineRow(textRowId(live.id, textIndex), part.text, textIndex === textParts - 1));
      textIndex += 1;
    }
    if (run.length > 0) {
      const tail = parts[parts.length - 1];
      flushRun(turnOpen && tail !== undefined && tail.kind !== "text", turnOpen);
    }
  }
  for (const pending of pendingSteers) {
    pushMessage({
      id: `queue:${pending.id}`,
      role: "user",
      text: pending.text,
      at: null,
      intent: "steer",
    });
  }
  closeTurn(turnOpen);

  /* T3 Code groups only the user's own turns; every user row here is one. A group
   * or fold row between two turns is not a turn, so it is skipped when looking
   * for a neighbour. */
  const roleOf = (row: TranscriptRow | undefined): "user" | "assistant" | null =>
    row === undefined || row.kind !== "message" ? null : row.role;
  const userRowOf = (row: TranscriptRow | undefined): TimelineRow | undefined =>
    row !== undefined && row.kind === "message" && row.role === "user" ? row : undefined;
  return rows.map((row, index) => {
    if (row.kind !== "message") return row;
    if (row.role !== "user") return row;
    const previous = rows[index - 1];
    const groupedWithPrevious = roleOf(previous) === "user";
    const groupedWithNext = roleOf(rows[index + 1]) === "user";
    if (!groupedWithPrevious && !groupedWithNext) return row;
    return {
      ...row,
      groupedWithPrevious,
      groupedWithNext,
      continuesSteer: groupedWithPrevious && isSteer(row.intent) && isSteer(userRowOf(previous)?.intent),
    };
  });
}

/** The rows the transcript draws: open folds show their turn's groups, a running
 * turn shows its live groups without a fold, and everything else waits for a
 * click on the fold. */
export function visibleTranscriptRows(
  rows: readonly TranscriptRow[],
  openedTurnFolds: readonly string[],
): TranscriptRow[] {
  const openTurns = new Set(
    rows.flatMap((row) =>
      row.kind === "turnFold" && openedTurnFolds.includes(row.id) ? [row.turnId] : [],
    ),
  );
  return rows.filter(
    (row) => row.kind !== "process" || row.openTurn || row.running || openTurns.has(row.turnId),
  );
}

/** T3 Code's `MAX_COLLAPSED_USER_MESSAGE_LINES` and `..._LENGTH`: a prompt longer
 * than either is folded to `max-h-44` until asked. */
const MAX_COLLAPSED_LINES = 8;
const MAX_COLLAPSED_CHARS = 600;
const MARKDOWN_LINK = /!?\[([^\]\n]*)\]\((?:<[^>\n]*>|[^\s)]*)\)/g;

/** Whether a prompt is long enough to fold. Measured on the text a reader sees,
 * so a markdown link counts as its label, as T3 Code's `visibleUserMessageText`
 * does (its citations have no Nexo counterpart). */
export function shouldCollapsePrompt(text: string): boolean {
  const visible = text.replace(MARKDOWN_LINK, "$1");
  if (visible.trim() === "") return false;
  return visible.length > MAX_COLLAPSED_CHARS || visible.split("\n").length > MAX_COLLAPSED_LINES;
}

/** The height of the fade that says a folded prompt continues
 * (`COLLAPSED_USER_MESSAGE_FADE_HEIGHT_REM`). */
export const COLLAPSED_FADE_HEIGHT = 28;

/** The part of a folded prompt a reader sees before asking for the rest. T3
 * Code cuts the bubble at `max-h-44` and fades the line the cut falls in; a text
 * view draws its blocks past a ceiling it is given rather than cutting them, so
 * the fold cuts the text instead — the first `MAX_COLLAPSED_LINES` lines, which
 * is the height that ceiling was sized for. */
export function foldedPrompt(text: string): string {
  return text.split("\n").slice(0, MAX_COLLAPSED_LINES).join("\n");
}

/* Each shape is built once: the transcript asks for the same ones for every row,
 * on every commit. A runtime without the locale data still has to show the row. */
function memoFormatter(make: () => Intl.DateTimeFormat): () => Intl.DateTimeFormat {
  let cached: Intl.DateTimeFormat | null = null;
  return () => {
    if (cached === null) {
      try {
        cached = make();
      } catch {
        cached = { format: (date: Date) => date.toISOString() } as unknown as Intl.DateTimeFormat;
      }
    }
    return cached;
  };
}

const timeFormatter = memoFormatter(() =>
  new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }),
);
const dateFormatter = memoFormatter(() =>
  new Intl.DateTimeFormat(undefined, { month: "numeric", day: "numeric" }),
);
const dateWithYearFormatter = memoFormatter(() =>
  new Intl.DateTimeFormat(undefined, { month: "numeric", day: "numeric", year: "numeric" }),
);
const longDateFormatter = memoFormatter(() =>
  new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" }),
);

function timeOf(date: Date): string {
  return timeFormatter().format(date);
}

/** The day count T3 Code's `calendarDay` compares: whole days in the local zone. */
function dayIndex(date: Date): number {
  return Math.floor(dayStartMs(date.getTime()) / 86_400_000);
}

/** The first instant of `ms`'s local day. Any moment inside that day answers a
 * row's stamp the same way, so a caller can hold one and ask again only when the
 * day rolls over, instead of on every tick of the clock. */
export function dayStartMs(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** The row's timestamp, T3 Code's `formatDayAwareTimestamp`: the time alone for
 * today, "yesterday at …" for yesterday, and a numeric date before that. */
export function formatPromptTime(at: number | null, nowMs: number): string {
  if (at === null) return "";
  const date = new Date(at);
  const time = timeOf(date);
  const dayDiff = dayIndex(new Date(nowMs)) - dayIndex(date);
  if (dayDiff <= 0) return time;
  if (dayDiff === 1) return t("time.yesterdayAt", { time });
  const sameYear = date.getFullYear() === new Date(nowMs).getFullYear();
  const day = (sameYear ? dateFormatter : dateWithYearFormatter)().format(date);
  return t("time.dayAt", { day, time });
}

/** The tooltip's fuller form, T3 Code's `formatChatTimestampTooltip`: the time
 * and the day spelled out ("10:40 AM, November 5, 2025"). The date's order and
 * month name are Intl's, so the tooltip reads as the app's language writes dates;
 * an ordinal suffix like "5th" is English grammar and stays out of it. */
export function formatPromptTimestampTooltip(at: number | null): string {
  if (at === null) return "";
  const date = new Date(at);
  return t("time.tooltip", { time: timeOf(date), date: longDateFormatter().format(date) });
}

/** How long the run has been going, T3 Code's working timer
 * (`formatWorkingTimer` + `formatDuration`): whole seconds under a minute, then
 * only the non-zero h / m / s parts — "45s", "1m", "2m 5s", "1h 4m 9s". */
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

/** How long a closed turn took, DeepSeek Harness's `formatRunDuration`: the
 * seconds always show, even beside minutes — "12s", "1m 30s", "1h 1m 5s". */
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

/** How fast a finished response generated: T3 Code's end-of-turn readout, one
 * decimal below ten per second and whole numbers above — "2.5 tok/s", "123 tok/s".
 * Either half being unknown or zero means there is no rate to state. */
export function tokenRateLabel(
  outputTokens: number | null | undefined,
  durationMs: number | null | undefined,
): string | null {
  if (outputTokens == null || durationMs == null || outputTokens <= 0 || durationMs <= 0) return null;
  const perSecond = outputTokens / (durationMs / 1000);
  const rounded = perSecond < 10 ? Math.round(perSecond * 10) / 10 : Math.round(perSecond);
  return `${rounded} tok/s`;
}

/** The closed group's title, T3 Code's `summarizeToolGroup`: the top kinds with
 * how many of each, not a bare kind name. */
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
  /* The kinds after the first are written as a continuation of the sentence:
   * English lowercases them, a language without case leaves them as they are. */
  if (labels.length === 2) return t("process.pair", { first, second: lower(second) });
  return t("process.triple", { first, second: lower(second), third: lower(labels[2]!) });
}

/** What a settled group did, one kind at a time: DSH's counts, in the language
 * the app shows. Read while drawing, never held in a table. */
export function processKindLabel(kind: ProcessActivity | "thinking"): string {
  return t(`process.${kind}`);
}

function processCountLabel(kind: ProcessActivity, count: number): string {
  return t(`process.counts.${kind}.${count === 1 ? "one" : "many"}`, { count });
}

/** One thought's line the way a header shows it: the block's first line, without
 * its signature envelope or bold markers — the settled preview the Think row
 * draws. */
export function thoughtPreview(text: string): string {
  return firstLine(reasoningText(text)).replaceAll("**", "").trim();
}

/** What a closed group's header says — `processTitle`'s counted kinds, except for a
 * group that only thought: that one is titled by the thought itself, the way T3
 * Code labels a work group of one reasoning entry (`singleToolCallLabel`: its text,
 * else "Thought"). The reasoning between two replies then reads as a line of its
 * own instead of a bare "Analysis completed", and a block whose thinking was only
 * a signature envelope falls back to that settled label. */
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
