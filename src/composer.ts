import type { PromptIntent } from "./threads";

/** The composer's rules, kept apart from its views so they can be tested headless.
 * Each one mirrors T3 Code: the dispatch mode of `state/composerDispatch.ts`, the
 * recall of `composerPromptHistory.ts`, the limit of `composerSubmission.ts`. */

/** Pi's own limit for one prompt, as T3 Code's `PROVIDER_SEND_TURN_MAX_INPUT_CHARS`. */
export const MAX_PROMPT_CHARS = 120_000;

/** What the primary button does, given the run and the modifier the user held. */
export type DispatchMode = "send" | "steer" | "queue";

/** How a dispatch mode sends, in the transcript's words: what the row Pi echoes
 * back should be marked as. A plain send is recorded locally and needs no tag. */
export function intentForMode(mode: Exclude<DispatchMode, "send">): PromptIntent {
  return mode === "steer" ? "steer" : "queued_turn";
}

/** A prompt this client sent through the queue, with the intent it went out as.
 * Pi's echoed user message carries no intent of its own, so the composer holds
 * these until the echo takes one back. */
export type SentPrompt = { text: string; intent: PromptIntent };

/** The intent of the oldest remembered prompt with the echo's text — matched by
 * text, not by position, because a steer reaches Pi before a follow-up sent
 * earlier. The rest stay for the echoes still to come. */
export function takeSentPromptIntent(
  pending: readonly SentPrompt[],
  text: string,
): { intent: PromptIntent | undefined; rest: SentPrompt[] } {
  const index = pending.findIndex((entry) => entry.text === text);
  if (index < 0) return { intent: undefined, rest: [...pending] };
  return { intent: pending[index].intent, rest: pending.filter((_, i) => i !== index) };
}

/** T3 Code sends steering as `prompt` with `streamingBehavior: "steer"`, and a
 * queue as `follow_up`; ⌘/Ctrl+Enter flips which of the two the button does. */
export function resolveDispatchMode(input: { running: boolean; alternateModifier: boolean }): DispatchMode {
  if (!input.running) return "send";
  return input.alternateModifier ? "queue" : "steer";
}

/** The in-card notice T3 Code shows over 120,000 characters, or null when the
 * prompt still fits. */
export function promptLengthError(text: string): string | null {
  const excess = text.trim().length - MAX_PROMPT_CHARS;
  if (excess <= 0) return null;
  const label = excess === 1 ? "character" : "characters";
  return `Prompt is ${excess.toLocaleString("en-US")} ${label} over the ${MAX_PROMPT_CHARS.toLocaleString("en-US")}-character limit. Shorten or split it before sending.`;
}

/** What ArrowUp/ArrowDown can recall: the prompts the user sent, oldest first,
 * with repeats of the same text folded into one entry. */
export function promptHistoryEntries(messages: { role: string; text: string }[]): string[] {
  const entries: string[] = [];
  for (const message of messages) {
    if (message.role !== "user") continue;
    const prompt = message.text.trim();
    if (prompt === "") continue;
    if (entries[entries.length - 1] === prompt) continue;
    entries.push(prompt);
  }
  return entries;
}

/** Where a recall stands: an entry of the history, or back at the empty draft. */
export type HistoryStep = { index: number; prompt: string } | { index: null; prompt: string };

/** One ArrowUp ("backward") or ArrowDown ("forward") step through the history.
 * Backward only starts from an empty draft, and forward only continues a recall
 * still sitting in the editor, as T3 Code's `stepComposerPromptHistory` does. */
export function stepPromptHistory(input: {
  direction: "backward" | "forward";
  entries: string[];
  index: number | null;
  current: string;
}): HistoryStep | null {
  const { entries, current } = input;
  const active = input.index !== null && input.index < entries.length && entries[input.index] === current ? input.index : -1;

  if (input.direction === "backward") {
    if (active < 0 && current.length > 0) return null;
    const index = active < 0 ? entries.length - 1 : active - 1;
    if (index < 0) return null;
    return { index, prompt: entries[index] };
  }

  if (active < 0) return null;
  if (active + 1 >= entries.length) return { index: null, prompt: "" };
  return { index: active + 1, prompt: entries[active + 1] };
}
