/** The composer's rules, kept apart from its views so they can be tested headless.
 * Each one mirrors T3 Code: the dispatch mode of `state/composerDispatch.ts`, the
 * recall of `composerPromptHistory.ts`, the limit of `composerSubmission.ts`. */

import { t } from "nsh/i18n";

/** Pi's own limit for one prompt, as T3 Code's `PROVIDER_SEND_TURN_MAX_INPUT_CHARS`. */
export const MAX_PROMPT_CHARS = 120_000;

/** What the primary button does, given the run and the modifier the user held. */
export type DispatchMode = "send" | "steer" | "queue";

/** T3 Code sends steering as `prompt` with `streamingBehavior: "steer"`, and a
 * queue as `follow_up`; ⌘/Ctrl+Enter flips which of the two the button does. */
export function resolveDispatchMode(input: { running: boolean; alternateModifier: boolean }): DispatchMode {
  if (!input.running) return "send";
  return input.alternateModifier ? "queue" : "steer";
}

/** What the composer's one action control is doing. Send, the steer/queue variants
 * of it, the wait for a submission the daemon has accepted but not yet run, and a
 * live run's Stop are the same control in the same slot; only its glyph, fill and
 * accessible name change. Keeping the decision here, apart from the view, is what
 * lets a unit test name every state without drawing one. */
export type ComposerAction =
  | { phase: "send"; mode: DispatchMode }
  | { phase: "stop" }
  | { phase: "submitting"; preparation: "preparing" | "starting" | "queued" | null };

export function resolveComposerAction(input: {
  locked: boolean;
  preparation: "preparing" | "starting" | "queued" | null;
  running: boolean;
  hasDraft: boolean;
  alternateModifier: boolean;
}): ComposerAction {
  if (input.locked) return { phase: "submitting", preparation: input.preparation };
  if (input.running && !input.hasDraft) return { phase: "stop" };
  return { phase: "send", mode: resolveDispatchMode(input) };
}

/** The in-card notice T3 Code shows over 120,000 characters, or null when the
 * prompt still fits. */
export function promptLengthError(text: string): string | null {
  const excess = text.trim().length - MAX_PROMPT_CHARS;
  if (excess <= 0) return null;
  /* Both counts are written as the app's language writes numbers, which is also
   * how the limit is quoted. */
  const args = { excess: excess.toLocaleString(), limit: MAX_PROMPT_CHARS.toLocaleString() };
  return excess === 1 ? t("composer.tooLong.one", args) : t("composer.tooLong.many", args);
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
