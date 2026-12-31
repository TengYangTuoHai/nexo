import type { TerminalSession } from "./daemonCommands";

const selectedTabs = new Map<string, string>();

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
