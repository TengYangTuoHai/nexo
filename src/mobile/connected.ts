/**
 * Derived mobile view state restricted to hosts that are actually connected.
 *
 * The shared daemon projection keeps cached rows across disconnects so desktop
 * can keep dimmed offline rows readable and `DaemonClient` can resume from its
 * cursor on reconnect. Mobile hides tasks and projects from any host whose
 * session is not `live`, showing them only once the connection is truly up.
 */

import { computed } from "nsh";
import { environmentReady, environmentSessions } from "../environments";
import { expandProjectScope, groupProjects, selectedProjectGroups } from "../projectGrouping";
import {
  allShells,
  draftEnvironment,
  projectEnvironment,
  projectId,
  projectRepositories,
  projectScope,
  projects,
  sidebarDraftText,
  type ScopedProject,
} from "../appModel";

/** Saved remote sessions whose WebSocket handshake has completed and is live. */
export const mobileLiveSessions = computed(() =>
  environmentSessions().filter((session) => session.status === "live"),
);

/** Whether at least one host is currently live. */
export const mobileHasLiveMachine = computed(() => mobileLiveSessions().length > 0);

/** Thread shells belonging to hosts that are currently live. */
export const mobileConnectedShells = computed(() =>
  allShells().filter((shell) => environmentReady(shell.environmentId)),
);

/** Projects belonging to hosts that are currently live. */
export const mobileConnectedProjects = computed<Record<string, ScopedProject>>(() => {
  const next: Record<string, ScopedProject> = {};
  for (const [id, project] of Object.entries(projects())) {
    if (environmentReady(project.environmentId)) next[id] = project;
  }
  return next;
});

/** Logical project groups across live hosts only. */
export const mobileProjectGroups = computed(() =>
  groupProjects(Object.values(mobileConnectedProjects()), (id) => projectRepositories.key(id)),
);

/** Project group label lookup matching `mobileProjectGroups`. */
export const mobileProjectGroupLabels = computed(() => {
  const labels: Record<string, string> = {};
  for (const group of mobileProjectGroups()) {
    for (const member of group.members) labels[member.id] = group.label;
  }
  return labels;
});

/** Active project filter groups restricted to live hosts. */
export const mobileSelectedGroups = computed(() =>
  selectedProjectGroups(mobileProjectGroups(), projectScope()),
);

/** Expanded project ids for filtering live mobile threads. */
export const mobileExpandedProjectScope = computed(() =>
  expandProjectScope(mobileProjectGroups(), projectScope()),
);

/** Preview of the in-progress draft only while its target host is live. */
export const mobileDraftText = computed(() => {
  const text = sidebarDraftText();
  if (text === "") return "";
  const envId = projectEnvironment(projectId()) ?? draftEnvironment();
  return envId !== "" && environmentReady(envId) ? text : "";
});
