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
  estimateTokens,
  liveOutput,
  observeStream,
  streamedTokens,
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
  expect(liveOutput("t-1", 10_000)).toBeNull();

  observeStream("t-1", "m-live", 0, 10_000);
  /* A frame that has just arrived has no rate yet: two characters over no time
   * is noise. */
  expect(liveOutput("t-1", 10_200)).toBeNull();
  observeStream("t-1", "m-live", 36, 10_900);
  expect(liveOutput("t-1", 11_000)).toEqual({ tokens: 36, elapsedMs: 1_000 });

  /* A repeated state is not news, and the rate must not go backwards. */
  observeStream("t-1", "m-live", 20, 11_100);
  expect(liveOutput("t-1", 11_100)).toEqual({ tokens: 36, elapsedMs: 1_100 });

  /* Another thread is another window. */
  expect(liveOutput("t-2", 11_100)).toBeNull();

  /* And a new response opens a new one. */
  observeStream("t-1", "m-next", 30, 12_000);
  expect(liveOutput("t-1", 13_000)).toEqual({ tokens: 30, elapsedMs: 1_000 });

  clearStream();
  expect(liveOutput("t-1", 14_000)).toBeNull();
});

test("a window opened on a response already under way counts only what follows", () => {
  clearStream();
  /* Opening a thread that is already streaming: what it holds arrived before the
   * clock started, so the rate would claim it all arrived in the first instant. */
  observeStream("t-1", "m-live", 900, 10_000);
  observeStream("t-1", "m-live", 936, 11_000);
  expect(liveOutput("t-1", 11_000)).toEqual({ tokens: 36, elapsedMs: 1_000 });
  clearStream();
});
