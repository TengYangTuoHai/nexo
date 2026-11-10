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

/** The rows on screen: the thread's stored messages, then the live reply when Pi
 * is still writing one. */
export function timelineRows(messages: readonly ChatMessage[], liveText: string): TimelineRow[] {
  const rows: TimelineRow[] = messages.map((message) => ({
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
  }));
  if (liveText !== "") rows.push(liveTimelineRow(liveText));

  /* T3 Code groups only the user's own turns; every user row here is one. */
  return rows.map((row, index) => {
    if (row.role !== "user") return row;
    const previous = rows[index - 1];
    const groupedWithPrevious = previous?.role === "user";
    const groupedWithNext = rows[index + 1]?.role === "user";
    if (!groupedWithPrevious && !groupedWithNext) return row;
    return {
      ...row,
      groupedWithPrevious,
      groupedWithNext,
      continuesSteer: groupedWithPrevious && isSteer(row.intent) && isSteer(previous.intent),
    };
  });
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

