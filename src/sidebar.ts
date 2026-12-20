/** Window-local sidebar decisions. Project and thread entities stay daemon-owned. */
import { t } from "nsh/i18n";
import type { Project } from "./protocol";
import { activeFrom, archivedFrom, isSettled, pinnedFrom, settledFrom, workingFrom } from "./threads";
import type { ThreadShell } from "./threads";

export function matchingProjects<T extends Project>(projects: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  return projects
    .filter((project) => `${project.label} ${project.path}`.toLowerCase().includes(needle))
    .sort((left, right) => left.label.localeCompare(right.label) || left.path.localeCompare(right.path));
}

/** How long a run has been going, T3 Code's working timer
 * (`formatWorkingTimer` + `formatDuration`): whole seconds under a minute, then
 * only the non-zero h / m / s parts — "45s", "1m", "2m 5s", "1h 4m 9s". */
export function formatWorkingDuration(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor((Number.isFinite(elapsedMs) ? elapsedMs : 0) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const parts: string[] = [];
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) parts.push(t("time.hours", { count: hours }));
  if (minutes > 0) parts.push(t("time.minutes", { count: minutes }));
  if (rest > 0) parts.push(t("time.seconds", { count: rest }));
  return parts.join(" ");
}

/** Ordinary selection replaces the scope; Shift keeps the menu open and toggles. */
export function selectProjectScope(scope: readonly string[], id: string | null, multiple = false): string[] {
  if (id === null) return [];
  if (!multiple) return [id];
  return scope.includes(id) ? scope.filter((key) => key !== id) : [...scope, id];
}

/** The row to show when the one on screen leaves the list you are looking at —
 * settled out of the shelves, or deleted from the list altogether. Null means
 * there is nobody else to show. */
export function nextThreadAfterClose(view: ReturnType<typeof sidebarThreads>, id: string): string | null {
  const ordered = [...view.pinned, ...view.active, ...view.working];
  const index = ordered.findIndex((shell) => shell.id === id);
  if (index < 0 || ordered.length < 2) return null;
  return ordered[(index + 1) % ordered.length].id;
}

/** Filter once, before the shelf limit. No transcript reads or per-row I/O. */
export function sidebarThreads(
  shells: ThreadShell[],
  projects: Readonly<Record<string, Project>>,
  scope: readonly string[],
  query: string,
  nowMs: number,
  environmentLabels: Readonly<Record<string, string>> = {},
  groupLabels: Readonly<Record<string, string>> = {},
  shelfLimit?: number,
) {
  const selected = new Set(scope);
  const needle = query.trim().toLowerCase();
  const filtered = shells.filter((shell) =>
    (selected.size === 0 || selected.has(shell.project)) &&
    (needle === "" || `${groupLabels[shell.project] ?? ""} ${projects[shell.project]?.label ?? shell.project} ${shell.title} ${shell.branch ?? ""} ${environmentLabels[shell.environmentId] ?? shell.environmentId}`
      .toLowerCase().includes(needle)),
  );
  // An archived thread is in none of the other shelves: archiving is where the row
  // shows, not what its last run ended as, so a row cannot be both Active and
  // Archived. Partitioning before the shelves keeps that one rule in one place.
  const archived: ThreadShell[] = [];
  const visible: ThreadShell[] = [];
  for (const shell of filtered) {
    (shell.archivedAt === null ? visible : archived).push(shell);
  }
  // T3 keeps pins above the inbox; settling takes precedence over pinning.
  const pinned: ThreadShell[] = [];
  const inbox: ThreadShell[] = [];
  for (const shell of visible) {
    (shell.pinnedAt !== null && !isSettled(shell) ? pinned : inbox).push(shell);
  }
  return {
    pinned: pinnedFrom(pinned),
    active: activeFrom(inbox, nowMs),
    working: workingFrom(inbox, nowMs),
    settled: settledFrom(inbox, shelfLimit),
    archived: archivedFrom(archived, shelfLimit),
    total: filtered.length,
  };
}
