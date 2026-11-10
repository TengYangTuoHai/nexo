import { describe, expect, test } from "nsh/test";
import {
  intentForMode,
  MAX_PROMPT_CHARS,
  promptHistoryEntries,
  promptLengthError,
  resolveDispatchMode,
  stepPromptHistory,
  takeSentPromptIntent,
} from "./src/composer";

describe("dispatch mode", () => {
  test("idle sends; running steers, and the modifier queues", () => {
    expect(resolveDispatchMode({ running: false, alternateModifier: false })).toBe("send");
    expect(resolveDispatchMode({ running: false, alternateModifier: true })).toBe("send");
    expect(resolveDispatchMode({ running: true, alternateModifier: false })).toBe("steer");
    expect(resolveDispatchMode({ running: true, alternateModifier: true })).toBe("queue");
  });
});

describe("prompt length", () => {
  test("the limit is Pi's 120,000 characters", () => {
    expect(promptLengthError("x".repeat(MAX_PROMPT_CHARS))).toBeNull();
    expect(promptLengthError("  " + "x".repeat(MAX_PROMPT_CHARS) + "  ")).toBeNull();
  });
  test("one over names the excess, as T3 Code words it", () => {
    const message = promptLengthError("x".repeat(MAX_PROMPT_CHARS + 1));
    expect(message).toContain("Prompt is 1 character over the 120,000-character limit.");
    expect(message).toContain("Shorten or split it before sending.");
    expect(promptLengthError("x".repeat(MAX_PROMPT_CHARS + 2_000))).toContain("2,000 characters over");
  });
});

describe("prompt history", () => {
  const sent = [
    { role: "user", text: "first" },
    { role: "assistant", text: "answer" },
    { role: "user", text: "second" },
    { role: "user", text: "second" },
    { role: "user", text: "   " },
  ];

  test("only the user's own prompts, oldest first, repeats folded", () => {
    expect(promptHistoryEntries(sent)).toEqual(["first", "second"]);
  });

  test("ArrowUp walks back only from an empty draft", () => {
    expect(stepPromptHistory({ direction: "backward", entries: ["first", "second"], index: null, current: "typing" })).toBeNull();
    expect(stepPromptHistory({ direction: "backward", entries: ["first", "second"], index: null, current: "" })).toEqual({ index: 1, prompt: "second" });
    expect(stepPromptHistory({ direction: "backward", entries: ["first", "second"], index: 1, current: "second" })).toEqual({ index: 0, prompt: "first" });
    expect(stepPromptHistory({ direction: "backward", entries: ["first", "second"], index: 0, current: "first" })).toBeNull();
  });

  test("ArrowDown walks forward and lands back on an empty draft", () => {
    expect(stepPromptHistory({ direction: "forward", entries: ["first", "second"], index: 0, current: "first" })).toEqual({ index: 1, prompt: "second" });
    expect(stepPromptHistory({ direction: "forward", entries: ["first", "second"], index: 1, current: "second" })).toEqual({ index: null, prompt: "" });
    expect(stepPromptHistory({ direction: "forward", entries: ["first", "second"], index: null, current: "" })).toBeNull();
  });

  test("editing a recalled prompt drops the recall", () => {
    /* The draft is no longer what history holds, so it is the user's own again:
     * ArrowUp will not walk past it and ArrowDown has no recall to continue. */
    expect(stepPromptHistory({ direction: "backward", entries: ["first", "second"], index: 1, current: "second edited" })).toBeNull();
    expect(stepPromptHistory({ direction: "forward", entries: ["first", "second"], index: 1, current: "second edited" })).toBeNull();
  });

  test("nothing to recall yet", () => {
    expect(stepPromptHistory({ direction: "backward", entries: [], index: null, current: "" })).toBeNull();
  });
});

describe("the intent a prompt went out with", () => {
  test("steering steers the turn, queueing waits for it", () => {
    expect(intentForMode("steer")).toBe("steer");
    expect(intentForMode("queue")).toBe("queued_turn");
  });

  test("an echo takes back the intent of its own text", () => {
    const pending = [
      { text: "count them", intent: "queued_turn" as const },
      { text: "stop there", intent: "steer" as const },
    ];
    expect(takeSentPromptIntent(pending, "stop there")).toEqual({
      intent: "steer",
      rest: [{ text: "count them", intent: "queued_turn" }],
    });
    /* An echo of something this client did not send carries no intent of its own. */
    expect(takeSentPromptIntent(pending, "typed in another client")).toEqual({
      intent: undefined,
      rest: pending,
    });
  });

  test("matched by text, because a steer reaches Pi before a queue sent earlier", () => {
    /* Queued first, then steered over it: the steer's echo is the one that comes
     * back first, and it must not take the queued prompt's tag. */
    const pending = [
      { text: "later", intent: "queued_turn" as const },
      { text: "now", intent: "steer" as const },
    ];
    expect(takeSentPromptIntent(pending, "now").intent).toBe("steer");
  });

  test("the same prompt sent twice is tagged in the order it went out", () => {
    const pending = [
      { text: "again", intent: "queued_turn" as const },
      { text: "again", intent: "promoted_queued_to_steer" as const },
    ];
    const first = takeSentPromptIntent(pending, "again");
    expect(first.intent).toBe("queued_turn");
    expect(takeSentPromptIntent(first.rest, "again").intent).toBe("promoted_queued_to_steer");
  });
});
