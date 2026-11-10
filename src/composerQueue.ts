/** The queue the composer shows, kept apart from its views so it can be tested
 * headless. T3 Code reads its queue from its server's run records
 * (`deriveThreadQueueWorkflowState`); Pi only reports it, so the mirror here is
 * built from Pi's own `queue_update` snapshots and `clear_queue` responses. */

/** Which of Pi's two queues a prompt sits in: delivered between turns, or after
 * the whole run. T3 Code's steer and its queued turn. */
export type QueueKind = "steering" | "followUp";

/** One queued prompt. Pi's queue is a list of strings, so a row is keyed by its
 * position and text rather than by a run id. */
export type QueuedPrompt = {
  kind: QueueKind;
  text: string;
  /** Position within its own queue, which is what a change addresses. */
  index: number;
};

/** Pi's `queue_update` carries both queues in full, so a snapshot replaces what
 * is on screen instead of needing an add/remove event per prompt. */
export function queueSnapshot(
  steering: readonly string[] | undefined,
  followUp: readonly string[] | undefined,
): QueuedPrompt[] {
  const rows: QueuedPrompt[] = [];
  (steering ?? []).forEach((text, index) => rows.push({ kind: "steering", text, index }));
  (followUp ?? []).forEach((text, index) => rows.push({ kind: "followUp", text, index }));
  return rows;
}

/** `clear_queue` answers with the same two lists, which is the authoritative
 * view right after the queue was emptied. */
export function clearedQueue(
  data: { steering?: string[]; followUp?: string[] } | undefined,
): string[] {
  return [...(data?.steering ?? []), ...(data?.followUp ?? [])];
}

/** A queue change is sent as clear-then-re-send, so the rows that survive keep
 * the queue they were in. */
export type QueueRewrite = { steering: string[]; followUp: string[] };

/** Remove one row, keeping the order of everything else. */
export function withoutQueued(rows: readonly QueuedPrompt[], target: QueuedPrompt): QueueRewrite {
  return rewriteOf(rows.filter((row) => !(row.kind === target.kind && row.index === target.index)));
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
  const kept = rows.filter((row) => !(row.kind === target.kind && row.index === target.index));
  return { rewrite: rewriteOf(kept), text: target.text };
}

/** The draft a cancelled edit re-queues: the prompts already queued, then the
 * edited text, so the queue keeps its order and the edit lands last. */
export function requeueAfterEdit(
  rows: readonly QueuedPrompt[],
  target: QueuedPrompt,
  text: string,
): QueueRewrite {
  const kept = rows.filter((row) => !(row.kind === target.kind && row.index === target.index));
  const next = rewriteOf(kept);
  if (target.kind === "steering") next.steering.push(text);
  else next.followUp.push(text);
  return next;
}

/** The two queues a set of rows would re-send, in Pi's own order. */
export function rewriteOf(rows: readonly QueuedPrompt[]): QueueRewrite {
  return {
    steering: rows.filter((row) => row.kind === "steering").map((row) => row.text),
    followUp: rows.filter((row) => row.kind === "followUp").map((row) => row.text),
  };
}

/** Whether Pi's snapshot already says what a rewrite asked for: the only answer
 * that says a queue change landed. */
export function sameRewrite(rows: readonly QueuedPrompt[], rewrite: QueueRewrite): boolean {
  const next = rewriteOf(rows);
  const same = (a: string[], b: string[]) =>
    a.length === b.length && a.every((text, index) => text === b[index]);
  return same(next.steering, rewrite.steering) && same(next.followUp, rewrite.followUp);
}

/** T3 Code's `QUEUE_VISIBLE_ROWS`: a longer queue shows two rows until opened. */
export const QUEUE_VISIBLE_ROWS = 3;

/** The rows on screen: the first two of a longer queue, unless it is opened. */
export function visibleQueueRows(rows: readonly QueuedPrompt[], expanded: boolean): QueuedPrompt[] {
  return rows.length > QUEUE_VISIBLE_ROWS && !expanded
    ? rows.slice(0, QUEUE_VISIBLE_ROWS - 1)
    : [...rows];
}
