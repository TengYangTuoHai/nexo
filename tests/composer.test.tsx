import { describe, expect, test } from "nsh/test";
import {
  MAX_PROMPT_CHARS,
  promptHistoryEntries,
  promptLengthError,
  resolveComposerAction,
  resolveDispatchMode,
  stepPromptHistory,
} from "../src/composer";

describe("dispatch mode", () => {
  test("idle sends; running steers, and the modifier queues", () => {
    expect(resolveDispatchMode({ running: false, alternateModifier: false })).toBe("send");
    expect(resolveDispatchMode({ running: false, alternateModifier: true })).toBe("send");
    expect(resolveDispatchMode({ running: true, alternateModifier: false })).toBe("steer");
    expect(resolveDispatchMode({ running: true, alternateModifier: true })).toBe("queue");
  });
});

describe("the composer's one action", () => {
  const idle = { locked: false, preparation: null, running: false, hasDraft: true, alternateModifier: false };

  test("an idle composer sends, and a running one steers or queues", () => {
    expect(resolveComposerAction(idle)).toEqual({ phase: "send", mode: "send" });
    expect(resolveComposerAction({ ...idle, running: true })).toEqual({ phase: "send", mode: "steer" });
    expect(resolveComposerAction({ ...idle, running: true, alternateModifier: true }))
      .toEqual({ phase: "send", mode: "queue" });
  });

  test("a running turn with an empty composer is Stop", () => {
    expect(resolveComposerAction({ ...idle, running: true, hasDraft: false })).toEqual({ phase: "stop" });
  });

  test("a submission wait owns the control, whoever else is asking", () => {
    const waiting = { ...idle, locked: true, running: true, hasDraft: false };
    expect(resolveComposerAction(waiting)).toEqual({ phase: "submitting", preparation: null });
    expect(resolveComposerAction({ ...waiting, preparation: "preparing" }))
      .toEqual({ phase: "submitting", preparation: "preparing" });
    expect(resolveComposerAction({ ...waiting, preparation: "starting" }))
      .toEqual({ phase: "submitting", preparation: "starting" });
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
