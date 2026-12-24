/** Shared thread-list model, context menu actions, shelf toggling, and
 * connection status helpers for the iOS and Android thread panes. */

import { AlertDialog } from "nsh/base";
import type { MenuButtonItem } from "nsh/base";
import { t } from "nsh/i18n";
import type { ThreadShell } from "../../threads";
import {
  archiveActionAllowed,
  doneMarkVisible,
  isThreadWorking,
  lastActivityMs,
  sidebarRunStatus,
} from "../../threads";
import { isSettled, projectedShell } from "../../daemonProjection";
import { formatWorkingDuration, sidebarThreads } from "../../sidebar";
import { environmentSessions, retryEnvironment } from "../../environments";
import {
  activeShelfOpen,
  archivedShelfOpen,
  canLoadMoreThreads,
  changeThreadState,
  confirmDeleteThread,
  forkThread,
  loadMoreThreads,
  loadingThreads,
  now,
  pinnedShelfOpen,
  relativeTime,
  runThreadCommand,
  search,
  settle,
  settledShelfOpen,
  sidebarEnvironmentLabels,
} from "../../appModel";
import {
  mobileConnectedProjects,
  mobileConnectedShells,
  mobileDraftText,
  mobileExpandedProjectScope,
  mobileHasLiveMachine,
  mobileProjectGroupLabels,
  mobileProjectGroups,
  mobileSelectedGroups,
} from "../connected";
import { canForkConversation } from "../../agentKinds";

export type ThreadShelfId = "pinned" | "working" | "active" | "settled" | "archived";

export type ThreadContextIcon =
  | "pin"
  | "unpin"
  | "rename"
  | "settle"
  | "unsettle"
  | "archive"
  | "unarchive"
  | "fork"
  | "delete";

export type ThreadListItem =
  | { kind: "search"; key: string }
  | { kind: "empty"; key: string }
  | { kind: "draft"; key: string }
  | {
      kind: "shelf";
      key: string;
      shelf: ThreadShelfId;
      title: string;
      count: number;
      collapsible: boolean;
      expanded: boolean;
      testID?: string;
    }
  | { kind: "thread"; key: string; shell: ThreadShell; first: boolean; last: boolean }
  | { kind: "loading"; key: string };

export type MobileThreadsView = ReturnType<typeof sidebarThreads>;

export function runStatusModel(shell: ThreadShell) {
  const state = sidebarRunStatus(shell, now());
  const done = state === null && doneMarkVisible(shell);
  const label = state === null ? "" : t(`transcript.run.${state.label}`);
  return { state, done, label };
}

export function threadActivityLabel(shell: ThreadShell): string {
  const current = sidebarRunStatus(shell, now());
  if (current !== null && current.tone !== "input" && current.startedAtMs !== null) {
    return formatWorkingDuration(now() - current.startedAtMs);
  }
  return relativeTime(lastActivityMs(shell));
}

export function threadContextItems(
  shell: ThreadShell,
  iconFor: (icon: ThreadContextIcon) => Pick<MenuButtonItem, "icon" | "svg">,
): MenuButtonItem[] {
  const settled = isSettled(shell);
  const pinned = shell.pinnedAt !== null;
  const archived = shell.archivedAt !== null;
  const archiveAllowed = archiveActionAllowed(shell, isThreadWorking(shell, now()));
  return [
    {
      id: "pin",
      label: pinned ? t("threadMenu.unpin") : t("threadMenu.pin"),
      ...iconFor(pinned ? "unpin" : "pin"),
    },
    {
      id: "rename",
      label: t("threadMenu.rename"),
      ...iconFor("rename"),
    },
    {
      id: "settle",
      label: settled ? t("threadMenu.unsettle") : t("threadMenu.settle"),
      ...iconFor(settled ? "unsettle" : "settle"),
    },
    {
      id: "archive",
      label: archived ? t("threadMenu.unarchive") : t("threadMenu.archive"),
      ...iconFor(archived ? "unarchive" : "archive"),
      disabled: !archiveAllowed,
    },
    ...(canForkConversation(shell.agent)
      ? [
          {
            id: "fork",
            label: t("threadMenu.fork"),
            ...iconFor("fork"),
          },
        ]
      : []),
    {
      id: "danger",
      label: "",
      inline: true,
      items: [
        {
          id: "delete",
          label: t("threadMenu.delete"),
          ...iconFor("delete"),
          destructive: true,
        },
      ],
    },
  ];
}

export async function runThreadContextAction(shell: ThreadShell, actionId: string): Promise<void> {
  if (actionId === "pin") {
    changeThreadState(shell.id, shell.pinnedAt !== null ? "unpin" : "pin");
    return;
  }
  if (actionId === "settle") {
    settle(shell.id, !isSettled(shell));
    return;
  }
  if (actionId === "archive") {
    // A native menu can outlive the row's state; read the current row and refuse
    // archiving a thread whose run is still going, as the sidebar does.
    const current = projectedShell(shell.id) ?? shell;
    if (!archiveActionAllowed(current, isThreadWorking(current, now()))) return;
    changeThreadState(shell.id, current.archivedAt !== null ? "unarchive" : "archive");
    return;
  }
  if (actionId === "fork") {
    forkThread(shell.id);
    return;
  }
  if (actionId === "rename") {
    const result = await AlertDialog.show({
      title: t("threadMenu.rename"),
      input: {
        defaultValue: shell.title,
        placeholder: t("dialogs.rename.label"),
        selectTextOnFocus: true,
        required: true,
      },
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t("mobile.save"), id: "save" },
      ],
    });
    const next = result.value?.trim() ?? "";
    if (result.action === "save" && next !== "" && next !== shell.title) {
      runThreadCommand(shell.id, "threads.rename", (daemon) => daemon.renameThread(shell.id, next));
    }
    return;
  }
  if (actionId === "delete") {
    const result = await AlertDialog.show({
      title: t("dialogs.deleteThread.title", { title: shell.title }),
      description: t("dialogs.deleteThread.body"),
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t("common.delete"), role: "destructive", id: "delete" },
      ],
    });
    if (result.action === "delete") {
      confirmDeleteThread(shell.id);
    }
  }
}

export function isThreadsSearching(): boolean {
  return search().trim() !== "";
}

/** Pass `Infinity` as the shelf limit on mobile so the virtualized `<List>`
 * shows every settled and archived thread without the 25-row truncation cap. */
export function mobileThreadsView(): MobileThreadsView {
  return sidebarThreads(
    mobileConnectedShells(),
    mobileConnectedProjects(),
    mobileExpandedProjectScope(),
    search(),
    now(),
    sidebarEnvironmentLabels(),
    mobileProjectGroupLabels(),
    Infinity,
  );
}

export function isThreadsEmpty(view: MobileThreadsView): boolean {
  return view.total === 0 && !loadingThreads() && mobileDraftText().length === 0;
}

export function buildThreadListItems(
  view: MobileThreadsView,
  options?: { includeSearchAndEmpty?: boolean },
): ThreadListItem[] {
  const searching = isThreadsSearching();
  const pinnedExpanded = searching || pinnedShelfOpen();
  const activeExpanded = searching || activeShelfOpen();
  const settledExpanded = searching || settledShelfOpen();
  const archivedExpanded = searching || archivedShelfOpen();

  const items: ThreadListItem[] = [];
  if (options?.includeSearchAndEmpty) {
    items.push({ kind: "search", key: "search-bar" });
    if (isThreadsEmpty(view)) {
      items.push({ kind: "empty", key: "empty-state" });
      return items;
    }
  }

  const pushGroup = (shells: ThreadShell[]) => {
    for (let i = 0; i < shells.length; i++) {
      const shell = shells[i]!;
      items.push({
        kind: "thread",
        key: `thread:${shell.id}`,
        shell,
        first: i === 0,
        last: i === shells.length - 1,
      });
    }
  };

  if (mobileDraftText().length > 0) {
    items.push({ kind: "draft", key: "draft" });
  }

  if (view.pinned.length > 0) {
    items.push({
      kind: "shelf",
      key: "shelf:pinned",
      shelf: "pinned",
      title: t("sidebar.pinned"),
      count: view.pinned.length,
      collapsible: !searching,
      expanded: pinnedExpanded,
      testID: "mobile-pinned-toggle",
    });
    if (pinnedExpanded) pushGroup(view.pinned);
  }

  if (view.working.length > 0) {
    items.push({
      kind: "shelf",
      key: "shelf:working",
      shelf: "working",
      title: t("sidebar.working"),
      count: view.working.length,
      collapsible: false,
      expanded: true,
    });
    pushGroup(view.working);
  }

  if (view.active.length > 0) {
    items.push({
      kind: "shelf",
      key: "shelf:active",
      shelf: "active",
      title: t("sidebar.active"),
      count: view.active.length,
      collapsible: !searching,
      expanded: activeExpanded,
      testID: "mobile-active-toggle",
    });
    if (activeExpanded) pushGroup(view.active);
  }

  if (view.settled.listed.length > 0) {
    items.push({
      kind: "shelf",
      key: "shelf:settled",
      shelf: "settled",
      title: t("sidebar.settled"),
      count: view.settled.listed.length,
      collapsible: !searching,
      expanded: settledExpanded,
      testID: "mobile-settled-toggle",
    });
    if (settledExpanded) pushGroup(view.settled.listed);
  }

  if (view.archived.listed.length > 0) {
    items.push({
      kind: "shelf",
      key: "shelf:archived",
      shelf: "archived",
      title: t("sidebar.archived"),
      count: view.archived.listed.length,
      collapsible: !searching,
      expanded: archivedExpanded,
      testID: "mobile-archived-toggle",
    });
    if (archivedExpanded) pushGroup(view.archived.listed);
  }

  if (loadingThreads()) {
    items.push({ kind: "loading", key: "loading" });
  }

  return items;
}

export function toggleShelf(shelf: ThreadShelfId): void {
  if (shelf === "pinned") {
    pinnedShelfOpen.set(!pinnedShelfOpen());
  } else if (shelf === "active") {
    activeShelfOpen.set(!activeShelfOpen());
  } else if (shelf === "settled") {
    const next = !settledShelfOpen();
    settledShelfOpen.set(next);
    if (next && canLoadMoreThreads()) void loadMoreThreads();
  } else if (shelf === "archived") {
    const next = !archivedShelfOpen();
    archivedShelfOpen.set(next);
    if (next && canLoadMoreThreads()) void loadMoreThreads();
  }
}

export function mobileThreadsStatus() {
  const sessions = environmentSessions();
  const noMachines = sessions.length === 0;
  const hasLive = mobileHasLiveMachine();
  const failedSessions = sessions.filter((session) => session.status === "down");
  const connectingSessions = sessions.filter(
    (session) => session.status === "connecting" || session.status === "reconnecting",
  );
  const hasFailed = !noMachines && failedSessions.length > 0;
  const hasConnecting = !noMachines && !hasFailed && connectingSessions.length > 0;
  const connectingOnly = !hasLive && connectingSessions.length > 0;
  const showFilter = !noMachines && mobileProjectGroups().length > 1;
  const filterCount = mobileSelectedGroups().length;
  const filterActive = filterCount > 0;
  return {
    noMachines,
    hasLive,
    failedSessions,
    connectingSessions,
    hasFailed,
    hasConnecting,
    connectingOnly,
    showFilter,
    filterCount,
    filterActive,
  };
}

export async function showConnectionProblem(onMachines: () => void): Promise<void> {
  const failed = environmentSessions().filter((session) => session.status === "down");
  if (failed.length === 0) {
    onMachines();
    return;
  }
  const detail = failed
    .map((session) => `${session.label}: ${session.error || t("mobile.machinesSheet.statusNotConnected")}`)
    .join("\n");
  const result = await AlertDialog.show({
    title: t("mobile.machinesSheet.statusNotConnected"),
    description: detail,
    actions: [
      { label: t("common.cancel"), role: "cancel", id: "cancel" },
      { label: t("mobile.manageMachines"), id: "manage" },
      { label: t("mobile.machinesSheet.reconnect"), id: "reconnect" },
    ],
  });
  if (result.action === "reconnect") {
    for (const session of failed) {
      void retryEnvironment(session.id);
    }
    return;
  }
  if (result.action === "manage") {
    onMachines();
  }
}
