/** The transcript's rows: which rows a thread's messages make, how they group,
 * and what one turn shows. Mirrors T3 Code's `MessagesTimeline.logic.ts` (rows
 * and grouping) and `TimelineUserMessageRow.tsx` / `timestampFormat.ts` (what a
 * turn carries) for the rows nexo has: a user turn, an assistant turn, and the
 * reply still streaming. Presentation reads these and decides nothing itself. */

import type { ChatMessage, PromptIntent } from "./threads";

/** The reply still streaming in, shown as one assistant row. */
export const LIVE_ROW_ID = "streaming";

/** One row of the transcript. */
export type TimelineRow = {
  kind: "message";
  id: string;
  role: "user" | "assistant";
  text: string;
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
};

function isSteer(intent: PromptIntent | undefined): boolean {
  return intent === "steer" || intent === "promoted_queued_to_steer";
}

/** Whether a row marks itself "Steer" above the bubble. T3 Code marks a steer, but
 * only once per run: a steer that follows one continues the mark the first made. */
export function showsSteerMarker(row: TimelineRow): boolean {
  return isSteer(row.intent) && !row.continuesSteer;
}

/** The reply still streaming in, as one assistant row: T3 Code keeps its row in
 * the timeline while only its text grows. */
export function liveTimelineRow(text: string): TimelineRow {
  return {
    kind: "message",
    id: LIVE_ROW_ID,
    role: "assistant",
    text,
    at: null,
    groupedWithPrevious: false,
    groupedWithNext: false,
    continuesSteer: false,
    collapsible: false,
    live: true,
  };
}

/** What kind of thing a tool call is — T3 Code's `toolGroupAction`, for the tools
 * Pi has (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, and whatever an
 * extension adds). It picks the icon and how a group of them is counted. */
export type ToolAction = "read" | "edit" | "command" | "search" | "other";

/** One tool call as the transcript draws it: an icon, one line, and how it ended. */
export type WorkCall = {
  id: string;
  action: ToolAction;
  /** The line for the call itself — the command, the path, the pattern — as T3
   * Code's `workEntryDisplayLabel` settles it. */
  label: string;
  failed: boolean;
  running: boolean;
  /** What the tool printed, when it has printed something: what T3 Code's
   * `WorkLogDetails` opens to. */
  output?: string;
};

/** A message's tool calls: one row when there is one call, one summary row for a
 * group of them (T3 Code's `work` and `work-toggle` rows). */
export type WorkRow = {
  kind: "work";
  id: string;
  /** When the message that asked for them was sent, in Unix ms — the row's own
   * timestamp, as a thinking row's is; the calls themselves carry none. */
  at: number | null;
  calls: WorkCall[];
  /** The group's own line, T3 Code's `summarizeToolGroup`. */
  summary: string;
  /** The action the row's icon stands for. */
  action: ToolAction;
  live: boolean;
  /** The row above was a work row too, so there is no gap between them
   * (T3 Code's `WorkLogBlock continues`). */
  continuesWorkLog: boolean;
};

/** What a message's thinking blocks add to the transcript: one line, opened to
 * what the model wrote (T3 Code's reasoning entries in the work log). */
export type ThoughtRow = {
  kind: "thought";
  id: string;
  at: number | null;
  texts: string[];
  continuesWorkLog: boolean;
};

/** What the transcript list holds: a turn, the tool calls one asked for, or what
 * it thought first. */
export type TranscriptRow = TimelineRow | WorkRow | ThoughtRow;

/** T3 Code's `summarizeToolGroup` for a group that is all reasoning. */
export function thoughtLabel(count: number): string {
  return count === 1 ? "Thought" : `Thought (×${count})`;
}

/** The live thinking line: T3 Code's `liveThoughtLine` — the first heading, or
 * the first sentence, of what the model has thought so far, with the markdown
 * stripped. */
export function liveThoughtLine(markdown: string): string {
  const heading = /^\s*\*\*([^*\r\n]+)\*\*[ \t]*\r?(?:\n|$)/.exec(markdown)?.[1];
  const text = (heading ?? markdown)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gm, "")
    .replace(/`+|\*\*|~~/g, "")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?![\w*])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (heading !== undefined) return text;
  const end = /[.?!]["'”’)]?(?=\s)/.exec(text);
  return end ? text.slice(0, end.index + end[0].length) : text;
}

/** Pi's tool name to the kind of thing it is. */
export function toolAction(name: string): ToolAction {
  switch (name) {
    case "read":
      return "read";
    case "edit":
    case "write":
      return "edit";
    case "bash":
    case "ls":
      return "command";
    case "grep":
    case "find":
      return "search";
    default:
      return "other";
  }
}

/** A string argument, when the call carried one. */
function arg(args: Record<string, unknown> | null, key: string): string {
  const value = args?.[key];
  return typeof value === "string" ? value.trim() : "";
}

/** The one line a call gets: what it was on, not what it returned. */
export function workCallLabel(name: string, action: ToolAction, args: Record<string, unknown> | null): string {
  if (action === "command") {
    const command = name === "ls" ? "" : arg(args, "command");
    if (command !== "") return command.replace(/\s+/g, " ");
    const path = arg(args, "path");
    return path === "" ? name : `ls ${path}`;
  }
  if (action === "read") {
    const path = arg(args, "path") || arg(args, "file_path");
    return path === "" ? "Read file" : `Read ${path}`;
  }
  if (action === "edit") {
    const path = arg(args, "path") || arg(args, "file_path");
    return path === "" ? name : path;
  }
  if (action === "search") {
    const pattern = arg(args, "pattern") || arg(args, "path");
    return pattern === "" ? name : `Searched ${pattern}`;
  }
  return name;
}

/** One call, from what Pi reported of it. */
export function workCall(call: ToolCallLike): WorkCall {
  const action = toolAction(call.name);
  return {
    id: call.id,
    action,
    label: workCallLabel(call.name, action, call.args),
    failed: call.failed,
    running: call.running,
    ...(call.output ? { output: call.output } : {}),
  };
}

/** How a group of one action reads, T3 Code's `toolGroupActionLabel`. */
function workActionLabel(action: ToolAction, count: number): string {
  const plural = count === 1 ? "" : "s";
  switch (action) {
    case "read":
      return `Read ${count} file${plural}`;
    case "edit":
      return `Changed ${count} file${plural}`;
    case "command":
      return `Ran ${count} command${plural}`;
    case "search":
      return `Searched code ${count} time${plural}`;
    case "other":
      return `Used ${count} tool${plural}`;
  }
}

/** T3 Code's `summaryActionPriority`: commands and edits lead, everything else
 * comes after, and unnamed tools last. */
function workActionPriority(action: ToolAction): number {
  if (action === "command" || action === "edit") return 0;
  if (action === "other") return 2;
  return 1;
}

/** The group's line, T3 Code's `summarizeToolGroup`: the two most telling kinds of
 * call, in the order they happened, joined as a sentence, and whatever is left
 * counted as "performed N other actions". */
export function workGroupSummary(calls: readonly WorkCall[]): { summary: string; action: ToolAction } {
  if (calls.length === 0) return { summary: "", action: "other" };
  const groups: { action: ToolAction; first: number; count: number }[] = [];
  for (const [index, call] of calls.entries()) {
    const group = groups.find((candidate) => candidate.action === call.action);
    if (group) group.count += 1;
    else groups.push({ action: call.action, first: index, count: 1 });
  }
  const picked = [...groups]
    .sort((a, b) => workActionPriority(a.action) - workActionPriority(b.action) || a.first - b.first)
    .slice(0, 2)
    .sort((a, b) => a.first - b.first);
  const labels = picked.map((group) => workActionLabel(group.action, group.count));
  const left = calls.length - picked.reduce((total, group) => total + group.count, 0);
  if (left > 0) labels.push(`performed ${left} other ${left === 1 ? "action" : "actions"}`);
  const sentence = labels.map((label, index) =>
    index === 0 ? label : `${label.charAt(0).toLowerCase()}${label.slice(1)}`,
  );
  const summary =
    sentence.length < 3
      ? sentence.join(" and ")
      : `${sentence.slice(0, -1).join(", ")}, and ${sentence.at(-1)}`;
  const lead = [...groups].sort(
    (a, b) => workActionPriority(a.action) - workActionPriority(b.action) || b.first - a.first,
  )[0]!;
  return { summary, action: lead.action };
}

/** The rows one message's tool calls make: a single call shows what it was on, a
 * group shows its summary until asked to open it. T3 Code counts a lone edit as a
 * group too, so it reads "Changed 1 file" rather than a bare path. */
export function workRow(
  messageId: string,
  calls: readonly ToolCallLike[],
  live: boolean,
  at: number | null = null,
): WorkRow {
  const mapped = calls.map(workCall);
  const { summary, action } = workGroupSummary(mapped);
  return {
    kind: "work",
    id: `work:${messageId}`,
    at,
    calls: mapped,
    summary: mapped.length === 1 && mapped[0]!.action !== "edit" ? mapped[0]!.label : summary,
    action,
    live,
    continuesWorkLog: false,
  };
}

/** What a call needs to become a row: Pi's stored `toolCall` block or the live
 * `tool_execution_start` event, both reduced to the same three facts. */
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

/** The rows on screen: the thread's stored messages, then the live reply when Pi
 * is still writing one. */
export function timelineRows(
  messages: readonly TranscriptMessage[],
  liveText: string,
  /** Calls the run is still inside: the live work row shows them, so the message
   * that asked for them must not show them as well. */
  liveCallIds?: ReadonlySet<string>,
): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  for (const message of messages) {
    const asked = message.calls ?? [];
    const calls = asked.filter((call) => !liveCallIds?.has(call.id));
    const thoughts = message.thoughts ?? [];
    if (thoughts.length > 0) {
      rows.push({
        kind: "thought",
        id: `thought:${message.id}`,
        at: message.at,
        texts: [...thoughts],
        continuesWorkLog: false,
      });
    }
    /* A message that only asked for tools is its work row: T3 Code has no prose
     * row for a tool call, and "(empty response)" is for a reply that said
     * nothing at all. When every call it asked for is still running, the live row
     * is that row and this message has none of its own. */
    if (message.text === "" && message.role === "assistant" && asked.length > 0) {
      if (calls.length > 0) rows.push(workRow(message.id, calls, false, message.at));
      continue;
    }
    rows.push({
      kind: "message",
      id: message.id,
      role: message.role,
      text: message.text,
      at: message.at,
      ...(message.intent === undefined ? {} : { intent: message.intent }),
      groupedWithPrevious: false,
      groupedWithNext: false,
      continuesSteer: false,
      collapsible: message.role === "user" && shouldCollapsePrompt(message.text),
      live: false,
    });
    if (calls.length > 0) rows.push(workRow(message.id, calls, false, message.at));
  }
  if (liveText !== "") rows.push(liveTimelineRow(liveText));

  /* T3 Code groups only the user's own turns; every user row here is one. A tool
   * or thinking row between two turns is not a turn, so it is skipped when
   * looking for a neighbour. */
  const roleOf = (row: TranscriptRow | undefined): "user" | "assistant" | null =>
    row === undefined || row.kind !== "message" ? null : row.role;
  /* The turn before, when there is one: a work or thinking row in between is not
   * a turn, and carries no intent to compare against. */
  const userRowOf = (row: TranscriptRow | undefined): TimelineRow | undefined =>
    row !== undefined && row.kind === "message" && row.role === "user" ? row : undefined;
  return rows.map((row, index) => {
    /* Work rows sit flush against each other and against a thinking row
     * (T3 Code's `WorkLogBlock continues`). */
    if (row.kind !== "message") {
      return isWorkLogRow(rows[index - 1]) ? { ...row, continuesWorkLog: true } : row;
    }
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

/** A row of the work log: a tool call, a group of them, or a thought. */
export function isWorkLogRow(row: TranscriptRow | undefined): boolean {
  return row !== undefined && row.kind !== "message";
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

/** The fold's ceiling, T3 Code's `max-h-44`, and the height of the fade that
 * says the text continues (`COLLAPSED_USER_MESSAGE_FADE_HEIGHT_REM`). */
export const COLLAPSED_BODY_HEIGHT = 176;
export const COLLAPSED_FADE_HEIGHT = 28;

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

function ordinal(n: number): string {
  const ones = n % 10;
  const tens = n % 100;
  if (ones === 1 && tens !== 11) return `${n}st`;
  if (ones === 2 && tens !== 12) return `${n}nd`;
  if (ones === 3 && tens !== 13) return `${n}rd`;
  return `${n}th`;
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
  if (dayDiff === 1) return `yesterday at ${time}`;
  const sameYear = date.getFullYear() === new Date(nowMs).getFullYear();
  const day = (sameYear ? dateFormatter : dateWithYearFormatter)().format(date);
  return `${day} ${time}`;
}

/** The tooltip's fuller form, T3 Code's `formatChatTimestampTooltip`:
 * "10:40 AM, 5th November 2025". */
export function formatPromptTimestampTooltip(at: number | null): string {
  if (at === null) return "";
  const date = new Date(at);
  return `${timeOf(date)}, ${ordinal(date.getDate())} ${longDateFormatter().format(date)}`;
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
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (rest > 0) parts.push(`${rest}s`);
  return parts.join(" ");
}

