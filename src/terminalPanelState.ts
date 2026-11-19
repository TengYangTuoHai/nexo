import { signal, Storage } from "nsh";
import type { TerminalSession } from "./daemonCommands";

export const TERMINAL_PANEL_MIN_WIDTH = 280;
export const terminalPanelWidth = signal(420);
const widthKey = "terminal_panel_width";
const visibleThreads = signal<ReadonlySet<string>>(new Set());
const selectedTabs = new Map<string, string>();

export function terminalPanelOpen(threadKey: string | null): boolean {
  return threadKey !== null && visibleThreads().has(threadKey);
}

export function toggleTerminalPanel(threadKey: string): void {
  const next = new Set(visibleThreads());
  if (!next.delete(threadKey)) next.add(threadKey);
  visibleThreads.set(next);
}

export function selectedTerminalTab(threadKey: string): string | null {
  return selectedTabs.get(threadKey) ?? null;
}

export function selectTerminalTab(threadKey: string, tabId: string | null): void {
  if (tabId === null) selectedTabs.delete(threadKey);
  else selectedTabs.set(threadKey, tabId);
}

export function groupTerminals(sessions: readonly TerminalSession[]) {
  const tabs = new Map<string, TerminalSession[]>();
  for (const session of sessions) {
    const existing = tabs.get(session.tabId);
    if (existing) existing.push(session);
    else tabs.set(session.tabId, [session]);
  }
  return [...tabs].map(([id, panes]) => ({ id, panes }));
}

export async function restoreTerminalPanelWidth(): Promise<void> {
  try {
    const raw = await Storage.getItem(widthKey);
    if (raw === null) return;
    const width = Number(raw);
    if (Number.isFinite(width)) terminalPanelWidth.set(Math.max(TERMINAL_PANEL_MIN_WIDTH, width));
  } catch {}
}

export function keepTerminalPanelWidth(width: number): void {
  const value = Math.round(width);
  terminalPanelWidth.set(value);
  void Storage.setItem(widthKey, String(value)).catch(() => {});
}
