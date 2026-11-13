/** Derive logical projects from daemon-owned checkouts. An unknown repository
 * stays separate; neither its display name nor its path identifies it remotely. */
import type { Project } from "./protocol";

export type GroupMember = Project & { environmentId: string; daemonId: string };
export type ProjectGroup<T extends GroupMember = GroupMember> = {
  id: string;
  label: string;
  representative: T;
  members: T[];
};

export function groupProjects<T extends GroupMember>(projects: readonly T[], repositoryKey: (id: string) => string | null): ProjectGroup<T>[] {
  const groups = new Map<string, ProjectGroup<T>>();
  for (const project of projects) {
    const repository = repositoryKey(project.id);
    const id = JSON.stringify(repository === null ? ["project", project.id] : ["repository", repository]);
    const group = groups.get(id);
    if (group) {
      group.members.push(project);
      if (project.environmentId === "local" && group.representative.environmentId !== "local") group.representative = project;
    } else {
      groups.set(id, { id, label: project.label, representative: project, members: [project] });
    }
  }
  for (const group of groups.values()) {
    const names = new Set(group.members.map((member) => member.label.trim()).filter(Boolean));
    const repository = repositoryKey(group.representative.id);
    group.label = names.size > 1 && repository ? repository.split("/").slice(1).join("/") : group.representative.label;
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

/** A physical project anchors a selection across identity resolution. Every member
 * of the corresponding logical group is included in the visible thread scope. */
export function selectedProjectGroups<T extends GroupMember>(groups: readonly ProjectGroup<T>[], scope: readonly string[]): ProjectGroup<T>[] {
  const selected = new Set(scope);
  return groups.filter((group) => group.members.some((member) => selected.has(member.id)));
}

export function expandProjectScope<T extends GroupMember>(groups: readonly ProjectGroup<T>[], scope: readonly string[]): string[] {
  if (scope.length === 0) return [];
  return selectedProjectGroups(groups, scope).flatMap((group) => group.members.map((member) => member.id));
}
