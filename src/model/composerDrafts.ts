/**
 * Per-session composer draft state: text, pasted/picked images and files,
 * attachment errors, prompt recall index, active queue edit, and terminal
 * context chips.
 */

import { computed, signal } from "nsh";
import { t } from "nsh/i18n";
import { promptLengthError } from "../composer";
import type { QueuedPrompt } from "../composerQueue";
import { projectedShell } from "../daemonProjection";
import type { ComposerFile } from "../promptFiles";
import type { ComposerImage } from "../promptImages";
import { formatTerminalContexts, promptWithTerminalContext, TERMINAL_CONTEXT_LIMIT } from "../terminalContext";
import type { TerminalContext } from "../terminalContext";
import { activeThreadId } from "../threads";
import type { EnvironmentId } from "../threads";
import { connectionError } from "./errors";

export const draft = signal("");
/** The composer's box, kept per session: its text, images, files, paste notice,
 * the recall it came from, the queue row being edited, and the terminal
 * contexts attached to it. The composer shows the current session's box through
 * these globals; the store holds every other session's box, so a switch away and
 * back never carries one session's draft into another. */
export type ComposerDraftState = {
  text: string;
  images: ComposerImage[];
  files: ComposerFile[];
  imageError: string | null;
  fileError: string | null;
  historyIndex: number | null;
  editingQueueRow: QueuedPrompt | null;
  terminalContexts: readonly TerminalContext[];
};
export const DRAFT_KEY = "draft";
export const composerDrafts = signal(new Map<string, ComposerDraftState>());
export const terminalDraftKey = (environment: EnvironmentId, id: string) => JSON.stringify([environment, id]);
export const emptyTerminalDraft: readonly TerminalContext[] = [];

/** Images pasted or picked into the draft. They travel with its text: a send takes
 * both, and an image that cannot go says why in `draftImageError` instead of
 * disappearing. */
export const draftImages = signal<ComposerImage[]>([]);
/** Files pasted or picked into the draft. They travel with its text and images. */
export const draftFiles = signal<ComposerFile[]>([]);
/** The last image a paste refused, and why. Cleared by the next paste or removal. */
export const draftImageError = signal<string | null>(null);
/** The last file a paste refused, and why. */
export const draftFileError = signal<string | null>(null);
/** Which recalled prompt the draft holds (null: the draft is the user's own). */
export const historyIndex = signal<number | null>(null);
/** A queued prompt whose text is sitting in the composer to be rewritten. */
export const editingQueueRow = signal<QueuedPrompt | null>(null);
/** Input/navigation revisions protect a submission's snapshot from later editing. */
export const composerView = signal(0);
let composerRevision = 0;

export function currentComposerRevision(): number {
  return composerRevision;
}

export function bumpComposerRevision(): void {
  ++composerRevision;
}

/** Names one draft image or file. The ids only have to tell one from another while
 * the draft holds them; the daemon mints nothing for an attachment. */
export let nextDraftImageId = 0;
export let nextDraftFileId = 0;

export function nextDraftImageKey(): string {
  return `image-${++nextDraftImageId}`;
}

export function nextDraftFileKey(): string {
  return `file-${++nextDraftFileId}`;
}

export const focusComposerRequest = signal(0);
/** Bumped when a prompt is sent: the transcript jumps to its end so the sent row
 * is in view whatever the reader had scrolled to. A request rather than a flag,
 * so every send is seen, and one send's jump is not repeated on a later mount. */
export const transcriptFollowRequest = signal(0);
let nextTerminalContext = 0;

export function emptyComposerDraft(): ComposerDraftState {
  return { text: "", images: [], files: [], imageError: null, fileError: null, historyIndex: null, editingQueueRow: null, terminalContexts: [] };
}

export function isEmptyComposerDraft(record: ComposerDraftState): boolean {
  return record.text === "" && record.images.length === 0 && record.files.length === 0
    && record.imageError === null && record.fileError === null && record.historyIndex === null
    && record.editingQueueRow === null && record.terminalContexts.length === 0;
}

/** One session's store key: its environment and id, or the threadless draft's
 * own slot. A thread whose row has not arrived has no key yet and holds no saved
 * box — the same rule the terminal contexts follow. */
export function composerSessionKey(threadId: string | null): string {
  if (threadId === null) return DRAFT_KEY;
  const shell = projectedShell(threadId);
  return shell === null ? `thread:${threadId}` : terminalDraftKey(shell.environmentId, threadId);
}

/** Writes the live box into the store under the session leaving the composer. */
export function saveComposerDraft(key: string): void {
  const drafts = new Map(composerDrafts());
  const record: ComposerDraftState = {
    text: draft(),
    images: [...draftImages()],
    files: [...draftFiles()],
    imageError: draftImageError(),
    fileError: draftFileError(),
    historyIndex: historyIndex(),
    editingQueueRow: editingQueueRow(),
    terminalContexts: drafts.get(key)?.terminalContexts ?? [],
  };
  if (isEmptyComposerDraft(record)) drafts.delete(key);
  else drafts.set(key, record);
  composerDrafts.set(drafts);
}

/** Reads the current session's saved box back into the live signals. A session
 * with no saved box opens empty — what the fixed reset gave a new thread. */
export function loadComposerDraft(): void {
  const id = activeThreadId();
  const drafts = composerDrafts();
  const key = composerSessionKey(id);
  const record = id === null
    ? drafts.get(DRAFT_KEY)
    : (drafts.get(key) ?? drafts.get(`thread:${id}`));
  const next = record ?? emptyComposerDraft();
  draft.set(next.text);
  draftImages.set([...next.images]);
  draftFiles.set([...next.files]);
  draftImageError.set(next.imageError);
  draftFileError.set(next.fileError);
  historyIndex.set(next.historyIndex);
  editingQueueRow.set(next.editingQueueRow);
}

/** Updates one session's saved box without loading it into the live signals.
 * Used by a reply or queue callback that belongs to a session the person has
 * since left, so it lands in that session rather than the one on screen. */
export function updateStoredComposerDraft(key: string, update: (record: ComposerDraftState) => void): void {
  const drafts = new Map(composerDrafts());
  const current = drafts.get(key) ?? emptyComposerDraft();
  const next: ComposerDraftState = {
    ...current,
    images: [...current.images],
    files: [...current.files],
    terminalContexts: [...current.terminalContexts],
  };
  update(next);
  if (isEmptyComposerDraft(next)) drafts.delete(key);
  else drafts.set(key, next);
  composerDrafts.set(drafts);
}

/** Whether the composer is still showing the session and view an async action
 * started from. A different thread, draft or view owns the live signals now. */
export function composerStillOwns(threadId: string | null, view: number): boolean {
  return activeThreadId() === threadId && composerView() === view;
}

/** Single-line preview of the threadless new-session draft while another thread
 * is shown. Empty when the draft itself is open or nothing has been typed. */
export const sidebarDraftText = computed(() => {
  if (activeThreadId() === null) return "";
  return (composerDrafts().get(DRAFT_KEY)?.text ?? "").trim().replace(/\s+/g, " ");
});

const activeTerminalDraftKey = computed(() => {
  const id = activeThreadId();
  const shell = id === null ? null : projectedShell(id);
  return shell === null ? null : terminalDraftKey(shell.environmentId, shell.id);
});
export const draftTerminalContexts = computed(() => {
  const key = activeTerminalDraftKey();
  if (key === null) return emptyTerminalDraft;
  return composerDrafts().get(key)?.terminalContexts ?? emptyTerminalDraft;
});
export const draftTerminalContextText = computed(() => formatTerminalContexts(draftTerminalContexts()));

/** The draft's own refusal line: the first reason a send would lose what is in
 * the box. It is a window notification, shown as a toast. */
export const composerNotice = computed<string | null>(() =>
  draftImageError() ?? draftFileError() ?? promptLengthError(promptWithTerminalContext(draft(), draftTerminalContextText()))
);

export function setTerminalDraft(key: string | null, contexts: readonly TerminalContext[]): void {
  if (key === null) return;
  const drafts = new Map(composerDrafts());
  const prior = drafts.get(key);
  const record: ComposerDraftState = prior === undefined ? emptyComposerDraft() : { ...prior };
  record.terminalContexts = contexts;
  if (isEmptyComposerDraft(record)) drafts.delete(key);
  else drafts.set(key, record);
  composerDrafts.set(drafts);
}

export function addDraftTerminalContext(key: string | null, terminalId: string, label: string, text: string): void {
  if (key !== activeTerminalDraftKey() || !text) return;
  const contexts = draftTerminalContexts();
  if (!contexts.some((context) => context.terminalId === terminalId && context.text === text)) {
    if (contexts.length >= TERMINAL_CONTEXT_LIMIT) {
      connectionError.set(t("terminal.contextLimit", { limit: TERMINAL_CONTEXT_LIMIT }));
      return;
    }
    bumpComposerRevision();
    setTerminalDraft(key, [...contexts, { id: String(++nextTerminalContext), terminalId, label, text }]);
  }
  focusComposerRequest.set(focusComposerRequest() + 1);
}

export function removeDraftTerminalContext(id: string): void {
  const key = activeTerminalDraftKey();
  if (key === null) return;
  bumpComposerRevision();
  setTerminalDraft(key, draftTerminalContexts().filter((context) => context.id !== id));
}

export function changeComposerDraft(value: string): void {
  bumpComposerRevision();
  draft.set(value);
}
