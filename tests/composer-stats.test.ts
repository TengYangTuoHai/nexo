/** The composer's statistics, as numbers: the share of a prompt a provider
 * answered from cache, and the rate the finished responses add up to.
 *
 * The rate itself is `tokenRateLabel`'s (`tests/assistant-rows.test.ts`), so what
 * is pinned here is the cache share — including the case that matters most, a
 * nearly-cached prompt that must not read as a fully cached one. */

import { expect, test } from "nsh/test";
import {
  billedInputTokens,
  cacheHitPercent,
  clearStream,
  compactTokens,
  contextPercent,
  endStream,
  estimateTokens,
  observeStream,
  pauseStream,
  streamedTokens,
  streamOutput,
  totalTokens,
} from "../src/composerStats";
import type { Usage } from "../src/protocol";

function usage(buckets: Partial<Usage>): Usage {
  return {
    threadId: "t-1",
    contextUsed: null,
    contextSize: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    throughSeq: 0,
    ...buckets,
  };
}

test("the prompt side is every bucket a request is billed for", () => {
  expect(billedInputTokens(null)).toBe(0);
  expect(billedInputTokens(usage({ inputTokens: 9_000, cacheReadTokens: 4_000, cacheWriteTokens: 1_000 }))).toBe(14_000);
  expect(billedInputTokens(usage({ outputTokens: 300 }))).toBe(0);
});

test("the session total and context share read from the usage row", () => {
  expect(totalTokens(usage({ inputTokens: 9_000, outputTokens: 300, cacheReadTokens: 4_000, cacheWriteTokens: 1_000 }))).toBe(14_300);
  expect(totalTokens(usage({ outputTokens: 300 }))).toBe(300);
  expect(totalTokens(usage({}))).toBeNull();
  expect(totalTokens(null)).toBeNull();

  expect(compactTokens(950)).toBe("950");
  expect(compactTokens(1_200)).toBe("1.2k");
  expect(compactTokens(27_000_000)).toBe("27M");
  expect(compactTokens(27_300_000)).toBe("27.3M");
  expect(compactTokens(128_000_000)).toBe("128M");

  expect(contextPercent(usage({ contextUsed: 78_000, contextSize: 200_000 }))).toBe(39);
  expect(contextPercent(usage({ contextUsed: 0, contextSize: 200_000 }))).toBe(0);
  expect(contextPercent(usage({ contextUsed: 1_000, contextSize: 500 }))).toBe(100);
  expect(contextPercent(usage({ contextUsed: 78_000 }))).toBeNull();
  expect(contextPercent(usage({ contextUsed: 78_000, contextSize: 0 }))).toBeNull();
  expect(contextPercent(null)).toBeNull();
});

test("a cache share reads as the agent reported it", () => {
  /* Half the prompt came back from cache. */
  expect(cacheHitPercent(usage({ inputTokens: 500, cacheReadTokens: 500 }))).toBe("50");
  /* Every token of the prompt did. */
  expect(cacheHitPercent(usage({ cacheReadTokens: 9_000 }))).toBe("100");
  /* An agent that wrote to the cache but read none from it has no share. */
  expect(cacheHitPercent(usage({ inputTokens: 900, cacheWriteTokens: 1_000 }))).toBeNull();
  /* Nothing was billed, so there is no share to state. */
  expect(cacheHitPercent(usage({ outputTokens: 300 }))).toBeNull();
  /* No usage row at all is the same answer. */
  expect(cacheHitPercent(null)).toBeNull();
});

test("a nearly cached prompt never reads as a fully cached one", () => {
  /* Rounded to whole percent this is 100, which is the one number that would
   * claim the prompt was not sent at all. */
  expect(cacheHitPercent(usage({ inputTokens: 4, cacheReadTokens: 996 }))).toBe("99.6");
  expect(cacheHitPercent(usage({ inputTokens: 1, cacheReadTokens: 1_999 }))).toBe("99.95");
  expect(cacheHitPercent(usage({ inputTokens: 1, cacheReadTokens: 99_999 }))).toBe("99.999");
  /* A share that rounds down stays whole. */
  expect(cacheHitPercent(usage({ inputTokens: 611, cacheReadTokens: 389 }))).toBe("39");
});

test("a response in flight is counted from its characters", () => {
  /* A character script carries about one token per character; Latin text a
   * fraction of one. Neither is the agent's count — that is the point of the
   * `≈` the reading wears. */
  expect(estimateTokens("你好")).toBe(2);
  expect(estimateTokens("")).toBe(0);
  expect(Math.round(estimateTokens("12345678") * 1_000) / 1_000).toBe(2.222);
  /* Prose and the thought beside it are both output; a tool call's arguments are
   * not text anyone is waiting to read. */
  expect(streamedTokens([
    { kind: "text", text: "12345678" },
    { kind: "thinking", text: "思考" },
    { kind: "call", call: { id: "c", name: "bash", args: null, at: null, failed: false, running: true } },
  ])).toBeGreaterThan(4.2);
  expect(streamedTokens([
    { kind: "text", text: "12345678" },
    { kind: "thinking", text: "思考" },
    { kind: "call", call: { id: "c", name: "bash", args: null, at: null, failed: false, running: true } },
  ])).toBeLessThan(4.3);
  expect(streamedTokens(undefined)).toBe(0);
});

test("the live rate is timed from the first frame of the response", () => {
  clearStream();
  /* Nothing is being written. */
  expect(streamOutput("t-1", 10_000)).toBeNull();

  observeStream("t-1", "r-1", "m-live", 0, 10_000);
  /* A frame that has just arrived has no rate yet: two characters over no time
   * is noise. */
  expect(streamOutput("t-1", 10_200)).toBeNull();
  observeStream("t-1", "r-1", "m-live", 36, 10_900);
  expect(streamOutput("t-1", 11_000)).toEqual({ tokens: 36, elapsedMs: 1_000, current: true });

  /* A repeated state is not news, and the reading holds for a second rather
   * than moving with every token frame. */
  observeStream("t-1", "r-1", "m-live", 20, 11_100);
  expect(streamOutput("t-1", 11_100)).toEqual({ tokens: 36, elapsedMs: 1_000, current: true });
  observeStream("t-1", "r-1", "m-live", 54, 12_000);
  expect(streamOutput("t-1", 12_000)).toEqual({ tokens: 54, elapsedMs: 2_000, current: true });

  /* Another thread is another window. */
  expect(streamOutput("t-2", 12_000)).toBeNull();

  clearStream();
  expect(streamOutput("t-1", 14_000)).toBeNull();
});

test("a turn's reading survives a tool gap and adds the next step", () => {
  clearStream();
  observeStream("t-1", "r-1", "m-1", 0, 10_000);
  observeStream("t-1", "r-1", "m-1", 36, 10_900);
  expect(streamOutput("t-1", 11_000)).toEqual({ tokens: 36, elapsedMs: 1_000, current: true });

  /* The tool runs: the clock pauses and the reading stays where it was. */
  pauseStream("t-1", 11_000);
  expect(streamOutput("t-1", 30_000)).toEqual({ tokens: 36, elapsedMs: 1_000, current: true });

  /* The next response in the same run adds its characters and resumes the clock
   * from where it paused; the tool's wait is not generation time. */
  observeStream("t-1", "r-1", "m-2", 18, 31_000);
  expect(streamOutput("t-1", 31_000)).toEqual({ tokens: 54, elapsedMs: 1_000, current: true });
  observeStream("t-1", "r-1", "m-2", 36, 32_000);
  expect(streamOutput("t-1", 32_000)).toEqual({ tokens: 72, elapsedMs: 2_000, current: true });
  clearStream();
});

test("the reading stays after the run ends until a new run can replace it", () => {
  clearStream();
  observeStream("t-1", "r-1", "m-1", 0, 10_000);
  observeStream("t-1", "r-1", "m-1", 72, 10_900);
  expect(streamOutput("t-1", 11_000)).toEqual({ tokens: 72, elapsedMs: 1_000, current: true });
  endStream("t-1", 11_000);
  /* No reported timing from the agent: the turn's estimate stays on screen. */
  expect(streamOutput("t-1", 50_000)).toEqual({ tokens: 72, elapsedMs: 1_000, current: true });

  /* A new run warms up under the minimum elapsed: the previous reading stays
   * rather than the slot emptying, then the new reading replaces it. */
  observeStream("t-1", "r-2", "m-2", 0, 60_000);
  observeStream("t-1", "r-2", "m-2", 18, 60_100);
  expect(streamOutput("t-1", 60_500)).toEqual({ tokens: 72, elapsedMs: 1_000, current: false });
  expect(streamOutput("t-1", 60_900)).toEqual({ tokens: 18, elapsedMs: 900, current: true });
  endStream("t-1", 60_900);

  /* Another thread has its own window; the old thread keeps its reading. */
  expect(streamOutput("t-2", 61_000)).toBeNull();
  observeStream("t-2", "r-3", "m-3", 36, 61_000);
  expect(streamOutput("t-2", 62_000)).toEqual({ tokens: 36, elapsedMs: 1_000, current: true });
  expect(streamOutput("t-1", 62_000)).toEqual({ tokens: 18, elapsedMs: 900, current: true });
  clearStream();
});

test("a thread keeps its reading while the screen visits another thread", () => {
  clearStream();
  observeStream("t-1", "r-1", "m-1", 0, 10_000);
  observeStream("t-1", "r-1", "m-1", 72, 10_900);
  expect(streamOutput("t-1", 11_000)).toEqual({ tokens: 72, elapsedMs: 1_000, current: true });
  /* The screen leaves t-1: its clock stops, its reading stays. */
  endStream("t-1", 11_000);

  observeStream("t-2", "r-2", "m-2", 0, 20_000);
  observeStream("t-2", "r-2", "m-2", 36, 20_900);
  expect(streamOutput("t-2", 21_000)).toEqual({ tokens: 36, elapsedMs: 1_000, current: true });
  /* A stream in another thread cannot take t-1's reading away. */
  expect(streamOutput("t-1", 21_000)).toEqual({ tokens: 72, elapsedMs: 1_000, current: true });

  /* And a finished thread keeps it for the next visit as well. */
  expect(streamOutput("t-1", 50_000)).toEqual({ tokens: 72, elapsedMs: 1_000, current: true });
  clearStream();
});

test("a window opened on a response already under way counts only what follows", () => {
  clearStream();
  /* Opening a thread that is already streaming: what it holds arrived before the
   * clock started, so the rate would claim it all arrived in the first instant. */
  observeStream("t-1", "r-1", "m-live", 900, 10_000);
  observeStream("t-1", "r-1", "m-live", 936, 11_000);
  expect(streamOutput("t-1", 11_000)).toEqual({ tokens: 36, elapsedMs: 1_000, current: true });
  clearStream();
});
