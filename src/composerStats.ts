/** The composer's statistics: how fast the thread's agent generates, and how much
 * of the prompt its provider served from cache.
 *
 * There are two speeds, and one reading slot. A turn in flight states the rate of
 * what its responses have streamed so far — estimated from the characters that
 * arrived and timed over the stretches that were actually streaming. The window
 * follows the whole run rather than a single response, so a tool call between two
 * steps pauses the clock without blanking the reading, and a new step continues
 * the same totals. A finished turn states the rate its agent reported when its
 * rows carry one; agents that report no per-response timing keep the turn's
 * estimate in the slot rather than letting the reading disappear once the stream
 * stops.
 *
 * The window on the response in flight belongs to this module: it is a measurement
 * of the stream, not a copy of anything the daemon owns. Each thread has its own
 * window, so leaving a thread and coming back keeps the reading its composer
 * showed; a finished run keeps its last reading until another run opens. The
 * number is resampled at most once a second so it reads as a rate rather than
 * flickering with every frame. */

import type { Usage } from "./protocol";
import type { ChatMessage } from "./threads";

/** Characters per token for text that is not written in a character script: the
 * familiar four-to-one of English prose, a little below it because code and tool
 * arguments tokenize worse than prose does. */
const CHARS_PER_TOKEN = 3.6;

/** A response must have been streaming this long before its rate means anything:
 * a rate measured over two characters is noise. */
const LIVE_RATE_MIN_ELAPSED_MS = 800;

/** Opening a window on a response that already holds more than this was never
 * timed — the person opened a thread that was already streaming — so its backlog
 * is left out of the rate and only what follows is counted. */
const LIVE_WINDOW_OPEN_TOKENS = 40;

/** How often a streaming reading is allowed to change. A number that moves on
 * every token frame is harder to read than one that holds still for a second. */
const RATE_SAMPLE_MS = 1000;

/** Whether a character is written in a script a token holds about one character
 * of: Chinese, Japanese kana, Korean, and the full-width forms that go with them. */
function isWideScript(code: number): boolean {
  return (
    (code >= 0x3000 && code <= 0x303f) // CJK punctuation
    || (code >= 0x3040 && code <= 0x30ff) // hiragana and katakana
    || (code >= 0x3400 && code <= 0x4dbf) // CJK extension A
    || (code >= 0x4e00 && code <= 0x9fff) // CJK unified ideographs
    || (code >= 0xac00 && code <= 0xd7af) // Hangul syllables
    || (code >= 0xff00 && code <= 0xffef) // full-width forms
  );
}

/** Counts wide-script and narrow characters in `text[start..end)` by index,
 * avoiding per-character string allocations while keeping surrogate pairs
 * aligned with code-point iteration. */
function countTextUnits(text: string, start = 0, end = text.length): { wide: number; narrow: number } {
  let wide = 0;
  let narrow = 0;
  for (let i = start; i < end; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        narrow += 1;
        i += 1;
        continue;
      }
    }
    if (isWideScript(code)) wide += 1;
    else narrow += 1;
  }
  return { wide, narrow };
}

/** The tokens a piece of streamed text stands for, estimated from its characters.
 *
 * An estimate is the point: Pi reports no token count while it writes, and a
 * character script carries about one token per character while Latin text carries
 * a fraction of one. */
export function estimateTokens(text: string): number {
  const { wide, narrow } = countTextUnits(text);
  return wide + narrow / CHARS_PER_TOKEN;
}

const STREAM_PART_CACHE_LIMIT = 64;
const SIGNATURE_LEN = 16;

type PartTokenCache = {
  kind: "text" | "thinking";
  length: number;
  wide: number;
  narrow: number;
  head: string;
  mid: string;
  tail: string;
  lastCode: number;
};

/** Materialize a tiny flat signature string so cached entries never hold a
 * sliced-string reference to a large streaming buffer. */
function flatSlice(text: string, start: number, end: number): string {
  const clampedStart = Math.max(0, start);
  const clampedEnd = Math.min(text.length, end);
  const codes: number[] = [];
  for (let i = clampedStart; i < clampedEnd; i += 1) codes.push(text.charCodeAt(i));
  return String.fromCharCode(...codes);
}

function signatureMatches(text: string, cached: PartTokenCache): boolean {
  const len = cached.length;
  if (text.length < len) return false;
  const headLen = Math.min(SIGNATURE_LEN, len);
  for (let i = 0; i < headLen; i += 1) {
    if (text.charCodeAt(i) !== cached.head.charCodeAt(i)) return false;
  }
  if (len > SIGNATURE_LEN) {
    const midStart = len >> 1;
    const midLen = cached.mid.length;
    for (let i = 0; i < midLen; i += 1) {
      if (text.charCodeAt(midStart + i) !== cached.mid.charCodeAt(i)) return false;
    }
    const tailStart = len - cached.tail.length;
    for (let i = 0; i < cached.tail.length; i += 1) {
      if (text.charCodeAt(tailStart + i) !== cached.tail.charCodeAt(i)) return false;
    }
  }
  return true;
}

function makePartCache(kind: "text" | "thinking", text: string, wide: number, narrow: number): PartTokenCache {
  const len = text.length;
  const headLen = Math.min(SIGNATURE_LEN, len);
  const midStart = len >> 1;
  const midLen = len > SIGNATURE_LEN ? Math.min(SIGNATURE_LEN, len - midStart) : 0;
  const tailLen = len > SIGNATURE_LEN ? Math.min(SIGNATURE_LEN, len) : 0;
  return {
    kind,
    length: len,
    wide,
    narrow,
    head: flatSlice(text, 0, headLen),
    mid: flatSlice(text, midStart, midStart + midLen),
    tail: flatSlice(text, len - tailLen, len),
    lastCode: len > 0 ? text.charCodeAt(len - 1) : 0,
  };
}

const streamPartCaches = new Map<string, PartTokenCache[]>();

/** Incremental variant of `streamedTokens` for a message being streamed.
 *
 * When a text/thinking part grows by appending deltas, only the newly appended
 * suffix `[prevLen .. text.length)` is scanned instead of rescanning from 0.
 * If text shrinks or its cached prefix signature changes, it falls back to a
 * full scan of that part. */
export function streamedTokensFor(messageId: string, parts: ChatMessage["parts"]): number {
  if (parts === undefined) return 0;
  let cached = streamPartCaches.get(messageId);
  if (cached !== undefined) {
    streamPartCaches.delete(messageId);
    streamPartCaches.set(messageId, cached);
  } else {
    cached = [];
    streamPartCaches.set(messageId, cached);
    while (streamPartCaches.size > STREAM_PART_CACHE_LIMIT) {
      const oldest = streamPartCaches.keys().next().value;
      if (oldest === undefined) break;
      streamPartCaches.delete(oldest);
    }
  }
  let wide = 0;
  let narrow = 0;
  let textIndex = 0;
  for (const part of parts) {
    if (part.kind !== "text" && part.kind !== "thinking") continue;
    const text = part.text;
    const prev = cached[textIndex];
    if (prev !== undefined && prev.kind === part.kind && signatureMatches(text, prev)) {
      if (text.length === prev.length) {
        wide += prev.wide;
        narrow += prev.narrow;
      } else {
        let scanStart = prev.length;
        let partWide = prev.wide;
        let partNarrow = prev.narrow;
        // If the previous chunk ended on a lone high surrogate, re-scan it with
        // the newly appended low surrogate so the pair counts as one character.
        if (prev.length > 0 && prev.lastCode >= 0xd800 && prev.lastCode <= 0xdbff) {
          scanStart -= 1;
          partNarrow -= 1;
        }
        const delta = countTextUnits(text, scanStart, text.length);
        partWide += delta.wide;
        partNarrow += delta.narrow;
        cached[textIndex] = makePartCache(part.kind, text, partWide, partNarrow);
        wide += partWide;
        narrow += partNarrow;
      }
    } else {
      const counted = countTextUnits(text);
      cached[textIndex] = makePartCache(part.kind, text, counted.wide, counted.narrow);
      wide += counted.wide;
      narrow += counted.narrow;
    }
    textIndex += 1;
  }
  if (cached.length > textIndex) cached.length = textIndex;
  return wide + narrow / CHARS_PER_TOKEN;
}

/** What a response in flight has produced so far: its prose and the thought it is
 * writing, which its agent counts as output too. Tool calls are left out — their
 * arguments are generated, but not as text anyone is waiting to read. */
export function streamedTokens(parts: ChatMessage["parts"]): number {
  if (parts === undefined) return 0;
  let tokens = 0;
  for (const part of parts) {
    if (part.kind === "text" || part.kind === "thinking") tokens += estimateTokens(part.text);
  }
  return tokens;
}

/** A reading: the two numbers a rate is made of. */
export type StreamReading = { tokens: number; elapsedMs: number };

/** What the slot states, and whether it belongs to the run now in flight: a
 * reading carried over from the previous run is a fallback, not this run's rate. */
export type ShownReading = StreamReading & { current: boolean };

/** One turn as this module has watched it.
 *
 * `settledTokens` is what the run's earlier responses contributed; `messageBase`
 * is what the response being written already held when this module first saw it,
 * and `messageSeen` the most it has held since. `elapsedMs` is streaming time
 * already banked, plus time since `activeSinceMs` while a frame is arriving;
 * `activeSinceMs` is null during a tool call or after the run ends, which pauses
 * the clock without dropping the reading. */
type Observation = {
  runId: string | null;
  messageId: string;
  elapsedMs: number;
  activeSinceMs: number | null;
  settledTokens: number;
  messageBase: number;
  messageSeen: number;
  /** The run reached its end; the next frame is a new run even if its id matches. */
  ended: boolean;
  /** The new run has not put its first reading in the slot yet. */
  fresh: boolean;
  /** The reading last stated for this thread and the time bucket that stated it. */
  shown: (StreamReading & { bucket: number }) | null;
};

/** One window per thread that has streamed in this window. Kept after its thread
 * leaves the screen so coming back finds the reading it showed before. */
const windows = new Map<string, Observation>();

function currentTokens(current: Observation): number {
  return current.settledTokens + Math.max(0, current.messageSeen - current.messageBase);
}

function currentElapsed(current: Observation, atMs: number): number {
  return current.elapsedMs
    + (current.activeSinceMs === null ? 0 : Math.max(0, atMs - current.activeSinceMs));
}

function readingOf(current: Observation, atMs: number): StreamReading | null {
  const elapsedMs = currentElapsed(current, atMs);
  const tokens = currentTokens(current);
  if (elapsedMs < LIVE_RATE_MIN_ELAPSED_MS || tokens <= 0) return null;
  return { tokens, elapsedMs };
}

function rememberShown(current: Observation, reading: StreamReading, atMs: number): void {
  current.shown = {
    tokens: reading.tokens,
    elapsedMs: reading.elapsedMs,
    bucket: Math.floor(atMs / RATE_SAMPLE_MS),
  };
}

/** Tells the window how much the turn's current response holds now. A different
 * run keeps the previous reading in the slot until the new one has something to
 * say; a new response in the same run adds what the previous one produced to the
 * turn's totals. */
export function observeStream(
  threadId: string,
  runId: string | null,
  messageId: string,
  tokens: number,
  atMs: number,
): void {
  const previous = windows.get(threadId);
  if (previous !== undefined && !previous.ended && previous.runId === runId) {
    if (previous.messageId === messageId) {
      /* A stream only grows; a re-read that repeats an earlier state is not news. */
      previous.messageSeen = Math.max(previous.messageSeen, tokens);
    } else {
      previous.settledTokens += Math.max(0, previous.messageSeen - previous.messageBase);
      previous.messageId = messageId;
      previous.messageBase = 0;
      previous.messageSeen = tokens;
    }
    if (previous.activeSinceMs === null) previous.activeSinceMs = atMs;
    return;
  }
  windows.set(threadId, {
    runId,
    messageId,
    elapsedMs: 0,
    activeSinceMs: atMs,
    settledTokens: 0,
    messageBase: tokens > LIVE_WINDOW_OPEN_TOKENS ? tokens : 0,
    messageSeen: tokens,
    ended: false,
    fresh: true,
    shown: previous?.shown ?? null,
  });
}

/** The run is between responses (a tool call, a permission prompt): bank the
 * streaming time so far and hold the reading where it is. */
export function pauseStream(threadId: string, atMs: number): void {
  const current = windows.get(threadId);
  if (current === undefined || current.ended) return;
  if (current.activeSinceMs !== null) {
    current.elapsedMs += Math.max(0, atMs - current.activeSinceMs);
    current.activeSinceMs = null;
  }
  const reading = readingOf(current, atMs);
  if (reading !== null) {
    rememberShown(current, reading, atMs);
    current.fresh = false;
  }
}

/** The run is over. Its last reading stays in the slot until a new run replaces
 * it; the run is only marked closed so the next frame opens a fresh window. */
export function endStream(threadId: string, atMs: number): void {
  const current = windows.get(threadId);
  if (current === undefined) return;
  pauseStream(threadId, atMs);
  current.ended = true;
  streamPartCaches.delete(current.messageId);
}

/** Drops every window, or the one thread's (a test starts from a clean slate). */
export function clearStream(threadId?: string): void {
  if (threadId === undefined) {
    windows.clear();
    streamPartCaches.clear();
    return;
  }
  const current = windows.get(threadId);
  if (current !== undefined) streamPartCaches.delete(current.messageId);
  windows.delete(threadId);
}

/** What the thread's rate reading should state now, or null before any response
 * has produced one.
 *
 * The live totals are used as soon as they mean something; while a new run is
 * warming up (under the minimum elapsed or before its first token) the previous
 * reading stays in the slot, so the composer's banner does not blink off between
 * turns. A paused or finished run keeps its last totals, and a streaming one is
 * resampled at most once a second. */
export function streamOutput(threadId: string | null, atMs: number): ShownReading | null {
  if (threadId === null) return null;
  const current = windows.get(threadId);
  if (current === undefined) return null;
  const reading = readingOf(current, atMs);
  if (reading === null) {
    if (current.shown === null) return null;
    return { tokens: current.shown.tokens, elapsedMs: current.shown.elapsedMs, current: false };
  }
  const baseline = current.shown;
  const bucket = Math.floor(atMs / RATE_SAMPLE_MS);
  if (baseline === null || current.fresh || baseline.bucket !== bucket) {
    rememberShown(current, reading, atMs);
    current.fresh = false;
    return { ...reading, current: true };
  }
  return { tokens: baseline.tokens, elapsedMs: baseline.elapsedMs, current: true };
}

/** Everything the thread's agent has billed for the session, summed across its
 * buckets, or null when it has reported none of them. */
export function totalTokens(usage: Usage | null): number | null {
  if (usage === null) return null;
  let reported = false;
  let total = 0;
  for (const bucket of [usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens]) {
    if (typeof bucket !== "number") continue;
    reported = true;
    total += bucket;
  }
  return reported ? total : null;
}

/** A token count short enough for the composer's single stats line: `27M`,
 * `1.2M`, `850k`. */
export function compactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  for (const [unit, suffix] of [[1_000_000_000, "B"], [1_000_000, "M"], [1_000, "k"]] as const) {
    if (tokens < unit) continue;
    const scaled = tokens / unit;
    const rounded = scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10;
    return `${rounded}${suffix}`;
  }
  return `${Math.round(tokens)}`;
}

/** How full the route's context window is, as a whole percentage, or null when
 * the agent has not reported both the used and the total side. */
export function contextPercent(usage: Usage | null): number | null {
  if (usage === null) return null;
  const used = usage.contextUsed ?? null;
  const size = usage.contextSize ?? null;
  if (used === null || size === null || size <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((used / size) * 100)));
}

/** The prompt-side buckets a request is billed for: what the provider had to
 * prefill, what it read back from its cache, and what it wrote there. */
export function billedInputTokens(usage: Usage | null): number {
  if (usage === null) return 0;
  return (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
}

/** The share of the prompt the provider answered from its cache, as a percentage.
 *
 * A nearly-cached prompt gains decimals just until it reads below the whole, so
 * 99.6 never rounds up to 100: the one number that means something different.
 * A prompt the agent billed no input for, or one it served from nothing, has no
 * share to state. */
export function cacheHitPercent(usage: Usage | null): string | null {
  if (usage === null) return null;
  const billed = billedInputTokens(usage);
  const cached = usage.cacheReadTokens ?? 0;
  if (billed <= 0 || cached <= 0 || cached > billed) return null;
  if (cached === billed) return "100";
  const percent = (cached / billed) * 100;
  for (let places = 0; places <= 3; places += 1) {
    const text = percent.toFixed(places);
    if (Number(text) < 100) return text;
  }
  return "99.999";
}
