/** The composer's statistics: how fast the thread's agent generates, and how much
 * of the prompt its provider served from cache.
 *
 * There are two speeds, and one reading of them. A response that has finished
 * states the rate its agent reported — the tokens it counted against the time it
 * measured — and the response being written states the rate of what has arrived so
 * far. DSH's composer dock states the finished one; nothing in Pi's stream carries
 * a token count, so the live one is estimated from the characters and the reading
 * says so.
 *
 * The window on the response in flight belongs to this module: it is a measurement
 * of the stream, not a copy of anything the daemon owns, and it is opened by the
 * first frame of a response and closed when that response is no longer the live
 * one. */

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

/** The tokens a piece of streamed text stands for, estimated from its characters.
 *
 * An estimate is the point: Pi reports no token count while it writes, and a
 * character script carries about one token per character while Latin text carries
 * a fraction of one. */
export function estimateTokens(text: string): number {
  let wide = 0;
  let narrow = 0;
  for (const character of text) {
    if (isWideScript(character.codePointAt(0) ?? 0)) wide += 1;
    else narrow += 1;
  }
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

/** One response being written, as this module has watched it. `base` is what it
 * already held when the window opened, `seen` the most it has held since. */
type Observation = {
  threadId: string;
  messageId: string;
  startedAtMs: number;
  base: number;
  seen: number;
};

let observation: Observation | null = null;

/** Tells the window how much the response in flight holds now. A different thread
 * or a different message is a new window: the previous one is dropped. */
export function observeStream(threadId: string, messageId: string, tokens: number, atMs: number): void {
  const current = observation;
  if (current !== null && current.threadId === threadId && current.messageId === messageId) {
    /* A stream only grows; a re-read that repeats an earlier state is not news. */
    current.seen = Math.max(current.seen, tokens);
    return;
  }
  observation = {
    threadId,
    messageId,
    startedAtMs: atMs,
    base: tokens > LIVE_WINDOW_OPEN_TOKENS ? tokens : 0,
    seen: tokens,
  };
}

/** Drops the window: nothing is being written on screen any more. */
export function clearStream(): void {
  observation = null;
}

/** What the response in flight has generated and how long it has taken: the two
 * numbers a rate is made of, timed from the first frame that arrived on screen. */
export function liveOutput(threadId: string | null, atMs: number): { tokens: number; elapsedMs: number } | null {
  const current = observation;
  if (current === null || threadId === null || current.threadId !== threadId) return null;
  const elapsedMs = atMs - current.startedAtMs;
  const tokens = current.seen - current.base;
  if (elapsedMs < LIVE_RATE_MIN_ELAPSED_MS || tokens <= 0) return null;
  return { tokens, elapsedMs };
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
