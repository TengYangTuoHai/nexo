/**
 * Single source of truth for the desktop unified right sidebar: per-thread open
 * state, active tab (`terminal` | `changes` | `scripts` | `file`), return target
 * when dismissing a contextual file preview, and persisted panel width.
 */

import { signal, Storage } from "nsh";

export type PersistentRightPanelTab = "terminal" | "changes" | "scripts";
export type RightPanelTab = PersistentRightPanelTab | "file";

export type RightPanelThreadState = {
  readonly open: boolean;
  readonly tab: RightPanelTab;
  readonly returnTab: PersistentRightPanelTab | null;
};

export const RIGHT_PANEL_MIN_WIDTH = 300;
export const RIGHT_PANEL_DEFAULT_WIDTH = 440;

const WIDTH_STORAGE_KEY = "right_panel_width";
const LEGACY_TERMINAL_WIDTH_KEY = "terminal_panel_width";

const DEFAULT_THREAD_STATE: RightPanelThreadState = {
  open: false,
  tab: "changes",
  returnTab: null,
};

export const rightPanelWidth = signal(RIGHT_PANEL_DEFAULT_WIDTH);
const threadStates = signal<ReadonlyMap<string, RightPanelThreadState>>(new Map());

function readState(threadKey: string): RightPanelThreadState {
  return threadStates().get(threadKey) ?? DEFAULT_THREAD_STATE;
}

function writeState(threadKey: string, next: RightPanelThreadState): void {
  const updated = new Map(threadStates());
  updated.set(threadKey, next);
  threadStates.set(updated);
}

/** Resolves which tab is visibly active for `threadKey`, or `null` when closed.
 * If the remembered tab is `"file"` but no file preview is active on this thread,
 * falls back cleanly to `returnTab` (or closed when `returnTab` is `null`). */
export function activeRightPanelTab(
  threadKey: string | null,
  hasFilePreview: boolean,
): RightPanelTab | null {
  if (threadKey === null) return null;
  const state = readState(threadKey);
  if (!state.open) return null;
  if (state.tab === "file" && !hasFilePreview) {
    return state.returnTab;
  }
  return state.tab;
}

/** Whether the unified right sidebar is currently visible for `threadKey`. */
export function isRightPanelOpen(
  threadKey: string | null,
  hasFilePreview: boolean,
): boolean {
  return activeRightPanelTab(threadKey, hasFilePreview) !== null;
}

/** Opens the right sidebar on `tab`, or switches to `tab` if already open. */
export function openRightPanelTab(
  threadKey: string,
  tab: RightPanelTab,
  hasFilePreview = false,
): void {
  const current = readState(threadKey);
  if (tab === "file") {
    const active = activeRightPanelTab(threadKey, hasFilePreview);
    const returnTab: PersistentRightPanelTab | null =
      active === null
        ? null
        : active === "file"
          ? current.returnTab
          : active;
    writeState(threadKey, { open: true, tab: "file", returnTab });
    return;
  }
  writeState(threadKey, { open: true, tab, returnTab: null });
}

/** Toggles a primary right-sidebar tab from a header button or shortcut:
 * pressing the already-active tab collapses the sidebar; pressing another tab
 * (or while closed) opens/switches directly to that tab. */
export function toggleRightPanelTab(
  threadKey: string,
  tab: PersistentRightPanelTab,
  hasFilePreview = false,
): void {
  const active = activeRightPanelTab(threadKey, hasFilePreview);
  if (active === tab) {
    writeState(threadKey, { open: false, tab, returnTab: null });
    return;
  }
  writeState(threadKey, { open: true, tab, returnTab: null });
}

/** Collapses the right sidebar for `threadKey`. Returns `true` when the
 * contextual `"file"` tab was active so the caller can clear the transient
 * preview target as well. */
export function closeRightPanel(
  threadKey: string,
  hasFilePreview = false,
): boolean {
  const current = readState(threadKey);
  const active = activeRightPanelTab(threadKey, hasFilePreview);
  const wasFile = active === "file";
  const nextTab: PersistentRightPanelTab =
    current.tab === "file" ? (current.returnTab ?? "changes") : current.tab;
  writeState(threadKey, { open: false, tab: nextTab, returnTab: null });
  return wasFile;
}

/** Dismisses the contextual `"file"` tab for `threadKey`. When `"file"` was
 * active, returns to `returnTab` (or closes the panel if none). When another
 * tab was active, leaves that tab open untouched. */
export function dismissRightPanelFileTab(threadKey: string): void {
  const current = readState(threadKey);
  if (current.tab !== "file") return;
  if (current.open && current.returnTab !== null) {
    writeState(threadKey, { open: true, tab: current.returnTab, returnTab: null });
    return;
  }
  writeState(threadKey, {
    open: false,
    tab: current.returnTab ?? "changes",
    returnTab: null,
  });
}

export async function restoreRightPanelWidth(): Promise<void> {
  try {
    const raw =
      (await Storage.getItem(WIDTH_STORAGE_KEY)) ??
      (await Storage.getItem(LEGACY_TERMINAL_WIDTH_KEY));
    if (raw === null) return;
    const width = Number(raw);
    if (Number.isFinite(width)) {
      rightPanelWidth.set(Math.max(RIGHT_PANEL_MIN_WIDTH, Math.round(width)));
    }
  } catch {}
}

export function keepRightPanelWidth(width: number): void {
  const value = Math.max(RIGHT_PANEL_MIN_WIDTH, Math.round(width));
  rightPanelWidth.set(value);
  void Storage.setItem(WIDTH_STORAGE_KEY, String(value)).catch(() => {});
}

/** Resets in-memory right-panel state; intended for unit tests. */
export function resetRightPanelState(): void {
  threadStates.set(new Map());
  rightPanelWidth.set(RIGHT_PANEL_DEFAULT_WIDTH);
}
