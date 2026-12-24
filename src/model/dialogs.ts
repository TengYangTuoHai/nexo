/**
 * Runtime dialog and `ask` prompt draft state and answer submission.
 */

import { signal } from "nsh";
import { projectedShell } from "../daemonProjection";
import { activeThreadId } from "../threads";
import { commandsForThread, reportFailure } from "./errors";

/** The text typed into Pi's `input` / `editor` question, and the question it was
 * typed for. The id is what says whether the text still applies: a new question
 * starts with nothing typed, and an answer already sent is not kept around to be
 * sent again. */
export const dialogAnswer = signal("");
export const dialogAnswerFor = signal<string | null>(null);
/** One question's draft in an `ask` card: the chosen option labels — several
 * when the question is multi-select — and the text typed in its other/text
 * field. The card owns this state. */
export type DialogAskDraft = { choices: string[]; text: string };
/** Drafts in an `ask`, keyed by the dialog and the question's own id so a new
 * question starts blank rather than keeping an old answer. */
export const dialogAskAnswers = signal<Record<string, DialogAskDraft>>({});

export function setDialogAskAnswer(id: string, draft: DialogAskDraft): void {
  dialogAskAnswers.set({ ...dialogAskAnswers(), [id]: draft });
}

/** An answer is on its way to the daemon. The question leaves the row when the
 * daemon takes it, so this only covers the stretch before that. */
export const dialogBusy = signal(false);

/** The question the thread on screen is blocked on, `null` when it is not blocked.
 * The runtime row owns it, so there is nothing here to clear: answering it, Pi
 * resolving its own timeout, and the process dying all take it away. */
export function pendingDialogFor(loading: boolean) {
  const id = activeThreadId();
  const shell = id === null ? null : projectedShell(id);
  return loading ? null : shell?.pendingRuntimeRequest ?? null;
}

/** Answers the question Pi is blocked on, and lets the runtime row say it is gone.
 *
 * The daemon refuses an answer for a question it no longer holds — another window
 * got there first, or Pi's own timeout passed and it decided alone. Both are
 * answers rather than faults, and the daemon's words say which; the card goes away
 * either way, because the row says the question is gone. */
export function submitDialogAnswer(
  loading: boolean,
  answer: { cancelled?: boolean; confirmed?: boolean; value?: string; answers?: { id: string; answer: string }[] },
): void {
  const id = activeThreadId();
  const question = pendingDialogFor(loading);
  const daemon = commandsForThread(id);
  if (id === null || question === null || daemon === null || dialogBusy()) return;
  dialogBusy.set(true);
  dialogAnswerFor.set(question.id);
  void daemon
    .answerDialog(id, question.id, answer)
    .catch((error: unknown) => reportFailure("pi.answerDialog", error))
    .then(() => dialogBusy.set(false));
}
