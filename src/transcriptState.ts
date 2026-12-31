/** Disclosure, hover and copy feedback for transcript rows. Kept outside the
 * row model so a recycled list cell can hand its state to the next row. */

import { Clipboard, signal } from "nsh";

export const COPY_FEEDBACK_MS = 1000;

/** The row under the pointer; a finished reply reveals its actions on hover. */
export const hoveredRow = signal<string | null>(null);
/** The row whose copy button just succeeded. */
export const copiedRow = signal<string | null>(null);

export const expandedTurnFolds = signal<string[]>([]);
export const expandedUserMessages = signal<string[]>([]);
export const expandedProcessGroups = signal<string[]>([]);
export const expandedCalls = signal<string[]>([]);
export const expandedThoughts = signal<string[]>([]);
export const expandedCompactions = signal<string[]>([]);

/** A one-shot request to reveal and scroll to a specific tool call (e.g. from
 * the composer's subagent dock). */
export const transcriptJumpRequest = signal<{ callId: string; seq: number } | null>(null);
let nextJumpSeq = 0;

export function requestJumpToCall(callId: string): void {
  nextJumpSeq += 1;
  transcriptJumpRequest.set({ callId, seq: nextJumpSeq });
}

/** The ledgers above hold row ids for one conversation; switching conversations
 * empties them, so a stale id never outlives its rows and the ledgers do not
 * grow with the session. */
export function clearTranscriptDisclosure(): void {
  expandedTurnFolds.set([]);
  expandedUserMessages.set([]);
  expandedProcessGroups.set([]);
  expandedCalls.set([]);
  expandedThoughts.set([]);
  expandedCompactions.set([]);
  transcriptJumpRequest.set(null);
}

export function toggleOpen(
  read: () => string[],
  write: (ids: string[]) => void,
  id: string,
): void {
  const ids = read();
  write(ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]);
}

const copyTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function copyTranscriptText(id: string, text: string): void {
  const previous = copyTimers.get(id);
  if (previous !== undefined) {
    clearTimeout(previous);
    copyTimers.delete(id);
  }
  void Clipboard.writeText(text).then((result) => {
    /* Only a write the platform took shows the feedback; a refused one must
     * leave the row as it is. */
    if (result === "failed") return;
    copiedRow.set(id);
    const timer = setTimeout(() => {
      copyTimers.delete(id);
      if (copiedRow() === id) copiedRow.set(null);
    }, COPY_FEEDBACK_MS);
    copyTimers.set(id, timer);
  }).catch(() => {});
}

export function clearTranscriptTimers(): void {
  for (const timer of copyTimers.values()) clearTimeout(timer);
  copyTimers.clear();
}
