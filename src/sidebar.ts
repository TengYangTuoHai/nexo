/** Window-local sidebar decisions. Project and thread entities stay daemon-owned. */
import type { Project } from "./protocol";
import { activeFrom, settledFrom, workingFrom } from "./threads";
import type { ThreadShell } from "./threads";

export function matchingProjects(projects: readonly Project[], query: string): Project[] {
  const needle = query.trim().toLowerCase();
  return projects
    .filter((project) => `${project.label} ${project.path}`.toLowerCase().includes(needle))
    .sort((left, right) => left.label.localeCompare(right.label) || left.path.localeCompare(right.path));
}

/** Ordinary selection replaces the scope; Shift keeps the menu open and toggles. */
export function selectProjectScope(scope: readonly string[], id: string | null, multiple = false): string[] {
  if (id === null) return [];
  if (!multiple) return [id];
  return scope.includes(id) ? scope.filter((key) => key !== id) : [...scope, id];
}

/** Null asks the caller to show the project picker. A single scoped project wins
 * over the thread on screen, so a hidden thread cannot redirect a new session. */
export function newThreadProject(
  projects: readonly Project[],
  scope: readonly string[],
  current: string | null,
  useCurrent = false,
): Project | null {
  if (useCurrent) return projects.find((project) => project.id === current) ?? projects[0] ?? null;
  const scoped = scope.length === 0 ? projects : projects.filter((project) => scope.includes(project.id));
  return scoped.length === 1 ? scoped[0] : null;
}

/** Filter once, before the shelf limit. No transcript reads or per-row I/O. */
export function sidebarThreads(
  shells: ThreadShell[],
  projects: Readonly<Record<string, Project>>,
  scope: readonly string[],
  query: string,
  nowMs: number,
) {
  const selected = new Set(scope);
  const needle = query.trim().toLowerCase();
  const filtered = shells.filter((shell) =>
    (selected.size === 0 || selected.has(shell.project)) &&
    (needle === "" || `${projects[shell.project]?.label ?? shell.project} ${shell.title} ${shell.branch ?? ""}`
      .toLowerCase().includes(needle)),
  );
  return {
    active: activeFrom(filtered, nowMs),
    working: workingFrom(filtered, nowMs),
    settled: settledFrom(filtered),
    total: filtered.length,
  };
}
