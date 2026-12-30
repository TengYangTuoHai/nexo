/** The queue the composer shows, kept apart from its views so it can be tested
 * headless. T3 Code reads its queue from its server's run records
 * (`deriveThreadQueueWorkflowState`); Pi only reports it, so the rows here come
 * from the queue the daemon mirrors from Pi, and every change is sent back to the
 * daemon as a whole replacement. */

/** Which of Pi's two queues a prompt sits in: delivered between turns, or after
 * the whole run. T3 Code's steer and its queued turn. */
import type { StoredFile } from "./protocol";

export type QueueKind = "steering" | "followUp";

/** One queued prompt.
 *
 * `id` is the daemon's queue-item id, and it is what "Send now" addresses a row
 * by: pulling one prompt out of Pi's queue is a question about *that* item, not
 * about a position that another window may have already shifted. `index` stays
 * because a whole-queue replacement is written by position, and the composer's
 * rows are keyed by it. */
export type QueuedPrompt = {
  /** The daemon's id for the item, which is what "Send now" addresses it by. */
  id: string;
  kind: QueueKind;
  text: string;
  /** What Pi was sent, including any file-path note; empty on a legacy row. */
  promptText: string;
  files: StoredFile[];
  /** Position within its own queue, which is what a change addresses. */
  index: number;
};

/** One queued prompt as the daemon's queue row carries it. */
export type QueuedItem = {
  id: string;
  text: string;
  promptText?: string;
  files?: readonly StoredFile[];
};

/** Pi reports both queues in full, so a snapshot replaces what is on screen
 * instead of needing an add/remove event per prompt. */
export function queueSnapshot(
  steering: readonly QueuedItem[] | undefined,
  followUp: readonly QueuedItem[] | undefined,
): QueuedPrompt[] {
  const rows: QueuedPrompt[] = [];
  const add = (kind: QueueKind, entries: readonly QueuedItem[] | undefined) => {
    (entries ?? []).forEach((entry, index) => rows.push({
      id: entry.id,
      kind,
      text: entry.text,
      promptText: entry.promptText ?? entry.text,
      files: [...(entry.files ?? [])],
      index,
    }));
  };
  add("steering", steering);
  add("followUp", followUp);
  return rows;
}

/** The two lists a queue change asks for. The daemon does the clear-and-re-send in
 * order and answers with the queue it ended up holding, so a client never waits for
 * a snapshot to agree with it. */
export type QueueRewriteItem = {
  text: string;
  promptText: string;
  files: StoredFile[];
};
export type QueueRewrite = { steering: QueueRewriteItem[]; followUp: QueueRewriteItem[] };

function isTargetRow(row: QueuedPrompt, target: QueuedPrompt): boolean {
  if (target.id !== "" && row.id !== "") return row.id === target.id;
  return row.kind === target.kind && row.index === target.index;
}

/** Remove one row, keeping the order of everything else. */
export function withoutQueued(rows: readonly QueuedPrompt[], target: QueuedPrompt): QueueRewrite {
  return rewriteOf(rows.filter((row) => !isTargetRow(row, target)));
}

/** Take one row out of the queue and hand its text back to the composer, as T3
 * Code's "Edit queued message" does. */
export function editQueued(
  rows: readonly QueuedPrompt[],
  target: QueuedPrompt,
): { rewrite: QueueRewrite; text: string } {
  return { rewrite: withoutQueued(rows, target), text: target.text };
}

/** Move the first queued prompt into the running turn: Pi accepts `prompt` with
 * `streamingBehavior: "steer"` while streaming, and starts a turn with a plain
 * `prompt` once it has settled. */
export function promoteQueued(
  rows: readonly QueuedPrompt[],
  target: QueuedPrompt,
): { rewrite: QueueRewrite; text: string } {
  const kept = rows.filter((row) => !isTargetRow(row, target));
  return { rewrite: rewriteOf(kept), text: target.text };
}

/** The draft a cancelled edit re-queues: the prompts already queued, then the
 * edited text, so the queue keeps its order and the edit lands last. */
export function requeueAfterEdit(
  rows: readonly QueuedPrompt[],
  target: QueuedPrompt,
  text: string,
): QueueRewrite {
  const kept = rows.filter((row) => !isTargetRow(row, target));
  const next = rewriteOf(kept);
  const item = {
    text,
    promptText: text === target.text ? target.promptText : "",
    files: target.files,
  };
  if (target.kind === "steering") next.steering.push(item);
  else next.followUp.push(item);
  return next;
}

/** The two queues a set of rows would re-send, in Pi's own order. */
export function rewriteOf(rows: readonly QueuedPrompt[]): QueueRewrite {
  return {
    steering: rows.filter((row) => row.kind === "steering").map((row) => ({
      text: row.text,
      promptText: row.promptText,
      files: row.files,
    })),
    followUp: rows.filter((row) => row.kind === "followUp").map((row) => ({
      text: row.text,
      promptText: row.promptText,
      files: row.files,
    })),
  };
}

/** T3 Code's `QUEUE_VISIBLE_ROWS`: a longer queue shows two rows until opened. */
export const QUEUE_VISIBLE_ROWS = 3;

/** The prompts Pi holds for the turn that is running, as the transcript shows them.
 *
 * Their words are already the user's — Pi accepted them — so they belong in the flow
 * where they were said, not in a card that waits for a turn. Keeping them here, over
 * Pi's own queue, is what makes the row appear the moment the daemon has them and
 * disappear again if the turn never takes them (Esc clears the queue first). */
export function pendingSteerRows(rows: readonly QueuedPrompt[]): {
  id: string;
  text: string;
  files: StoredFile[];
}[] {
  return rows
    .filter((row) => row.kind === "steering")
    .map((row) => ({ id: row.id, text: row.text, files: row.files }));
}

/** The queue card's rows: the prompts that wait for the whole turn.
 *
 * A follow-up has no transcript row until the turn it waits for ends, which is what
 * the card is for; a steering prompt has one already and would be said twice. */
export function followUpRows(rows: readonly QueuedPrompt[]): QueuedPrompt[] {
  return rows.filter((row) => row.kind === "followUp");
}

/** The rows on screen: the first two of a longer queue, unless it is opened. */
export function visibleQueueRows(rows: readonly QueuedPrompt[], expanded: boolean): QueuedPrompt[] {
  return rows.length > QUEUE_VISIBLE_ROWS && !expanded
    ? rows.slice(0, QUEUE_VISIBLE_ROWS - 1)
    : [...rows];
}
