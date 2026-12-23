/**
 * Android Material 3 thread list pane.
 *
 * Used both as the full-screen root on phones and as the collapsible left pane
 * on tablets and unfolded foldables. Exposes a single clean Settings action in
 * the top app bar (with Machines housed inside Settings), a dedicated Message
 * Search action, a Material 3 pill filter bar with project chips, tonal thread
 * rows with native Material ripple and SVG-icon context menus, and a bottom-
 * right FAB for starting a new thread.
 */

import { List, Text, View, computed, safeAreaInsets } from "nsh";
import { AlertDialog, Button, ContextMenu } from "nsh/base";
import type { MenuButtonItem } from "nsh/base";
import { t } from "nsh/i18n";
import type { ThreadShell } from "../../threads";
import { activeThreadId, archiveActionAllowed, doneMarkVisible, isThreadWorking, lastActivityMs, sidebarRunStatus } from "../../threads";
import { isSettled, projectedShell } from "../../daemonProjection";
import { formatWorkingDuration, sidebarThreads } from "../../sidebar";
import { environmentReady, environmentSession, environmentSessions, retryEnvironment } from "../../environments";
import {
  activeShelfOpen,
  allShells,
  archivedShelfOpen,
  canLoadMoreThreads,
  changeThreadState,
  confirmDeleteThread,
  environmentLabel,
  expandedProjectScope,
  forkThread,
  loadMoreThreads,
  loadMoreThreadsNearEnd,
  loadingThreads,
  now,
  openThread,
  pendingThreadActions,
  pinnedShelfOpen,
  projectGroupLabels,
  projectGroups,
  projectName,
  projectScope,
  projects,
  relativeTime,
  runThreadCommand,
  search,
  selectedGroups,
  settle,
  settledShelfOpen,
  sidebarDraftProjectLabel,
  sidebarDraftText,
  sidebarEnvironmentLabels,
} from "../../appModel";
import { agentMark, agentName } from "../../agents";
import { canForkConversation } from "../../agentKinds";
import { m3, palette } from "../../theme";
import { Icon, PiMark, ProjectMark, WorkingSpinner } from "../../ui";
import {
  M3EmptyState,
  M3Fab,
  M3FilterChip,
  M3IconButton,
  M3SearchBar,
  M3TopAppBar,
  m3Ripple,
} from "./ui";
import checkIcon from "../../../assets/icons/check.svg";
import chevronDownIcon from "../../../assets/icons/chevron-down.svg";
import chevronRightIcon from "../../../assets/icons/chevron-right.svg";
import circleAlertIcon from "../../../assets/icons/circle-alert.svg";
import clockIcon from "../../../assets/icons/clock.svg";
import composeIcon from "../../../assets/icons/compose.svg";
import filterIcon from "../../../assets/icons/filter.svg";
import messageSquareIcon from "../../../assets/icons/message-square.svg";
import pinIcon from "../../../assets/icons/pin.svg";
import serverIcon from "../../../assets/icons/server.svg";
import settingsIcon from "../../../assets/icons/settings.svg";
import sidebarIcon from "../../../assets/icons/sidebar.svg";
import squarePenIcon from "../../../assets/icons/square-pen.svg";
import xIcon from "../../../assets/icons/x.svg";

/** Inline template SVGs for Android's native long-press context menu. */
const MENU_SVG = {
  pin: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>',
  rename: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
  settle: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  archive: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>',
  fork: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/></svg>',
  trash: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
} as const;

/** The run's state or completed mark, aligned with the desktop sidebar's top-right slot. */
function RunStatusBadge(props: { shell: ThreadShell }) {
  const state = () => sidebarRunStatus(props.shell, now());
  const done = () => state() === null && doneMarkVisible(props.shell);
  const runTint = () => {
    const tone = state()?.tone;
    if (tone === "input") return palette.warning;
    if (tone === "working") return m3.primary;
    return m3.onSurfaceVariant;
  };
  const runIcon = () => (state()?.tone === "input" ? circleAlertIcon : clockIcon);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
      <If when={done()}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
          <Icon src={checkIcon} size={12} tint={palette.success} />
          <Text style={{ fontSize: 11, fontWeight: "600", color: palette.success, numberOfLines: 1 }}>
            {t("sidebar.done")}
          </Text>
        </View>
      </If>
      <If when={state() !== null}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <If when={state()?.tone === "working"}>
            <WorkingSpinner size={12} tint={m3.primary} />
          </If>
          <If when={state()?.tone !== "working"}>
            <Icon src={runIcon()} size={12} tint={runTint()} />
          </If>
          <Text style={{ fontSize: 12, fontWeight: "500", color: runTint(), numberOfLines: 1 }}>
            {state() === null ? "" : t(`transcript.run.${state()!.label}`)}
          </Text>
        </View>
      </If>
    </View>
  );
}

function threadContextItems(shell: ThreadShell): MenuButtonItem[] {
  const settled = isSettled(shell);
  const pinned = shell.pinnedAt !== null;
  const archived = shell.archivedAt !== null;
  const archiveAllowed = archiveActionAllowed(shell, isThreadWorking(shell, now()));
  return [
    {
      id: "pin",
      label: pinned ? t("threadMenu.unpin") : t("threadMenu.pin"),
      svg: MENU_SVG.pin,
    },
    {
      id: "rename",
      label: t("threadMenu.rename"),
      svg: MENU_SVG.rename,
    },
    {
      id: "settle",
      label: settled ? t("threadMenu.unsettle") : t("threadMenu.settle"),
      svg: MENU_SVG.settle,
    },
    {
      id: "archive",
      label: archived ? t("threadMenu.unarchive") : t("threadMenu.archive"),
      svg: MENU_SVG.archive,
      disabled: !archiveAllowed,
    },
    ...(canForkConversation(shell.agent)
      ? [{
          id: "fork",
          label: t("threadMenu.fork"),
          svg: MENU_SVG.fork,
        }]
      : []),
    {
      id: "danger",
      label: "",
      inline: true,
      items: [
        {
          id: "delete",
          label: t("threadMenu.delete"),
          svg: MENU_SVG.trash,
          destructive: true,
        },
      ],
    },
  ];
}

async function runThreadContextAction(shell: ThreadShell, actionId: string): Promise<void> {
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

function ThreadRow(props: {
  shell: ThreadShell;
  selected: boolean;
  onPress: () => void;
}) {
  const settled = () => isSettled(props.shell);
  const offline = () => !environmentReady(props.shell.environmentId);
  const envStatus = () => environmentSession(props.shell.environmentId)?.status ?? "down";
  const offlineLabel = () =>
    envStatus() === "reconnecting" || envStatus() === "connecting"
      ? t("environment.reconnecting")
      : t("environment.disconnected");
  const run = () => sidebarRunStatus(props.shell, now());
  const activityLabel = () => {
    const current = run();
    if (current !== null && current.tone !== "input" && current.startedAtMs !== null) {
      return formatWorkingDuration(now() - current.startedAtMs);
    }
    return relativeTime(lastActivityMs(props.shell));
  };
  const mutedColor = () => (props.selected ? m3.onSecondaryContainer : m3.onSurfaceVariant);

  return (
    <ContextMenu
      title={props.shell.title}
      items={threadContextItems(props.shell)}
      onSelect={({ id }) => {
        void runThreadContextAction(props.shell, id);
      }}
      trigger={
        <Button
          testID={`thread-row-${props.shell.id}`}
          accessibilityLabel={props.shell.title}
          selected={props.selected}
          onPress={props.onPress}
          android={{ ripple: m3Ripple(false) }}
          style={{
            width: "100%",
            minHeight: 74,
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderRadius: 16,
            backgroundColor: props.selected ? m3.secondaryContainer : "transparent",
            justifyContent: "center",
            overflow: "hidden",
            opacity: offline() ? 0.56 : 1,
          }}
        >
          <View style={{ width: "100%", gap: 4 }}>
            {/* Line 1: colored project mark + pin + project name + run/done status */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 20 }}>
              <ProjectMark name={projectName(props.shell.project)} size={16} />
              <If when={props.shell.pinnedAt !== null}>
                <Icon src={pinIcon} size={12} tint={m3.primary} style={{ flexShrink: 0 }} />
              </If>
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  color: mutedColor(),
                  fontSize: 12,
                  fontWeight: "500",
                  lineHeight: 16,
                  numberOfLines: 1,
                  textOverflow: "ellipsis",
                }}
              >
                {projectName(props.shell.project)}
              </Text>
              <RunStatusBadge shell={props.shell} />
            </View>

            {/* Line 2: thread title */}
            <Text
              style={{
                color: props.selected
                  ? m3.onSecondaryContainer
                  : settled()
                    ? m3.onSurfaceVariant
                    : m3.onSurface,
                fontSize: 15,
                fontWeight: props.selected ? "600" : "500",
                lineHeight: 20,
                numberOfLines: 1,
                textOverflow: "ellipsis",
              }}
            >
              {props.shell.title}
            </Text>

            {/* Line 3: remote host name (+ offline state) on left, activity time + agent mark on right */}
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flex: 1, minWidth: 0 }}>
                <Icon src={serverIcon} size={12} tint={mutedColor()} style={{ flexShrink: 0 }} />
                <Text
                  testID={`thread-row-device-${props.shell.id}`}
                  style={{
                    flexShrink: 1,
                    minWidth: 0,
                    color: mutedColor(),
                    fontSize: 12,
                    lineHeight: 16,
                    numberOfLines: 1,
                    textOverflow: "ellipsis",
                  }}
                >
                  {environmentLabel(props.shell.environmentId)}
                </Text>
                <If when={offline()}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 3,
                        backgroundColor:
                          envStatus() === "reconnecting" || envStatus() === "connecting"
                            ? palette.warning
                            : m3.error,
                      }}
                    />
                    <Text
                      style={{
                        color:
                          envStatus() === "reconnecting" || envStatus() === "connecting"
                            ? palette.warning
                            : m3.error,
                        fontSize: 11,
                        lineHeight: 15,
                        numberOfLines: 1,
                      }}
                    >
                      {offlineLabel()}
                    </Text>
                  </View>
                </If>
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <If when={pendingThreadActions().includes(props.shell.id)}>
                  <WorkingSpinner size={12} tint={m3.primary} />
                </If>
                <Text
                  style={{
                    color: mutedColor(),
                    fontSize: 12,
                    lineHeight: 16,
                    fontVariant: ["tabular-nums"],
                    numberOfLines: 1,
                  }}
                >
                  {activityLabel()}
                </Text>
                <View
                  testID={`thread-row-agent-${props.shell.id}`}
                  accessibilityLabel={agentName(props.shell.agent)}
                  style={{ alignItems: "center", justifyContent: "center" }}
                >
                  <PiMark size={14} {...agentMark(props.shell.agent)} />
                </View>
              </View>
            </View>
          </View>
        </Button>
      }
    />
  );
}

function ShelfHeaderRow(props: {
  title: string;
  count: number;
  collapsible?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  testID?: string;
}) {
  return (
    <View style={{ paddingTop: 8, paddingBottom: 2 }}>
      <If when={props.collapsible === true}>
        <Button
          testID={props.testID}
          accessibilityLabel={`${props.title} ${props.count}`}
          onPress={() => props.onToggle?.()}
          android={{ ripple: m3Ripple(false) }}
          style={{
            minHeight: 44,
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 14,
            borderRadius: 12,
            gap: 8,
            overflow: "hidden",
          }}
        >
          <Text style={{ flex: 1, color: m3.onSurfaceVariant, fontSize: 13, fontWeight: "600" }}>
            {props.title}
          </Text>
          <View
            style={{
              paddingHorizontal: 8,
              height: 22,
              borderRadius: 11,
              backgroundColor: m3.surfaceContainerHigh,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text style={{ color: m3.onSurfaceVariant, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
              {`${props.count}`}
            </Text>
          </View>
          <Icon src={props.expanded ? chevronDownIcon : chevronRightIcon} size={16} tint={m3.onSurfaceVariant} />
        </Button>
      </If>
      <If when={props.collapsible !== true}>
        <View
          style={{
            minHeight: 34,
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 14,
            gap: 8,
          }}
        >
          <Text style={{ color: m3.primary, fontSize: 13, fontWeight: "600" }}>
            {props.title}
          </Text>
          <Text style={{ color: m3.onSurfaceVariant, fontSize: 12, fontVariant: ["tabular-nums"] }}>
            {`${props.count}`}
          </Text>
        </View>
      </If>
    </View>
  );
}

type ThreadListItem =
  | { kind: "draft"; key: string }
  | {
      kind: "shelf";
      key: string;
      shelf: "pinned" | "working" | "active" | "settled" | "archived";
      title: string;
      count: number;
      collapsible: boolean;
      expanded: boolean;
      testID?: string;
    }
  | { kind: "thread"; key: string; shell: ThreadShell }
  | { kind: "loading"; key: string };

export function AndroidThreadsPane(props: {
  tablet?: boolean;
  onCollapseSidebar?: () => void;
  onNewThread: () => void;
  onOpenDraft: () => void;
  onSearchMessages: () => void;
  onFilterProjects: () => void;
  onSettings: () => void;
  onMachines: () => void;
}) {
  const insets = safeAreaInsets();
  const surface = () => (props.tablet ? m3.surfaceContainerLow : m3.surface);
  const searching = () => search().trim() !== "";
  const pinnedExpanded = () => searching() || pinnedShelfOpen();
  const activeExpanded = () => searching() || activeShelfOpen();
  const settledExpanded = () => searching() || settledShelfOpen();
  const archivedExpanded = () => searching() || archivedShelfOpen();

  /* Pass `Infinity` as the shelf limit on Android so the virtualized `<List>`
   * shows every settled and archived thread without the 25-row truncation cap. */
  const view = computed(() =>
    sidebarThreads(
      allShells(),
      projects(),
      expandedProjectScope(),
      search(),
      now(),
      sidebarEnvironmentLabels(),
      projectGroupLabels(),
      Infinity,
    ),
  );

  const listItems = computed<ThreadListItem[]>(() => {
    const it = view();
    const items: ThreadListItem[] = [];

    if (sidebarDraftText().length > 0) {
      items.push({ kind: "draft", key: "draft" });
    }

    if (it.pinned.length > 0) {
      const expanded = pinnedExpanded();
      items.push({
        kind: "shelf",
        key: "shelf:pinned",
        shelf: "pinned",
        title: t("sidebar.pinned"),
        count: it.pinned.length,
        collapsible: !searching(),
        expanded,
        testID: "mobile-pinned-toggle",
      });
      if (expanded) {
        for (const shell of it.pinned) {
          items.push({ kind: "thread", key: `thread:${shell.id}`, shell });
        }
      }
    }

    if (it.working.length > 0) {
      items.push({
        kind: "shelf",
        key: "shelf:working",
        shelf: "working",
        title: t("sidebar.working"),
        count: it.working.length,
        collapsible: false,
        expanded: true,
      });
      for (const shell of it.working) {
        items.push({ kind: "thread", key: `thread:${shell.id}`, shell });
      }
    }

    if (it.active.length > 0) {
      const expanded = activeExpanded();
      items.push({
        kind: "shelf",
        key: "shelf:active",
        shelf: "active",
        title: t("sidebar.active"),
        count: it.active.length,
        collapsible: !searching(),
        expanded,
        testID: "mobile-active-toggle",
      });
      if (expanded) {
        for (const shell of it.active) {
          items.push({ kind: "thread", key: `thread:${shell.id}`, shell });
        }
      }
    }

    if (it.settled.listed.length > 0) {
      const expanded = settledExpanded();
      items.push({
        kind: "shelf",
        key: "shelf:settled",
        shelf: "settled",
        title: t("sidebar.settled"),
        count: it.settled.listed.length,
        collapsible: !searching(),
        expanded,
        testID: "mobile-settled-toggle",
      });
      if (expanded) {
        for (const shell of it.settled.listed) {
          items.push({ kind: "thread", key: `thread:${shell.id}`, shell });
        }
      }
    }

    if (it.archived.listed.length > 0) {
      const expanded = archivedExpanded();
      items.push({
        kind: "shelf",
        key: "shelf:archived",
        shelf: "archived",
        title: t("sidebar.archived"),
        count: it.archived.listed.length,
        collapsible: !searching(),
        expanded,
        testID: "mobile-archived-toggle",
      });
      if (expanded) {
        for (const shell of it.archived.listed) {
          items.push({ kind: "thread", key: `thread:${shell.id}`, shell });
        }
      }
    }

    if (loadingThreads()) {
      items.push({ kind: "loading", key: "loading" });
    }

    return items;
  });

  const toggleShelf = (shelf: "pinned" | "working" | "active" | "settled" | "archived") => {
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
  };

  const empty = () => view().total === 0 && !loadingThreads() && sidebarDraftText().length === 0;
  const noMachines = () => environmentSessions().length === 0;
  const failedSessions = () => environmentSessions().filter((session) => session.status === "down");
  const connectingSessions = () =>
    environmentSessions().filter((session) => session.status === "connecting" || session.status === "reconnecting");

  const showConnectionProblem = async () => {
    const failed = failedSessions();
    if (failed.length === 0) {
      props.onMachines();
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
      props.onMachines();
    }
  };

  return (
    <View testID="threads-page" style={{ flex: 1, minHeight: 0, backgroundColor: surface(), position: "relative" }}>
      <M3TopAppBar
        testID="threads-page-header"
        title={t("mobile.threads")}
        surfaceColor={surface()}
        actions={
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <If when={!noMachines() && failedSessions().length > 0}>
              <Button
                testID="offline-machines-button"
                accessibilityLabel={t("mobile.machinesSheet.statusNotConnected")}
                onPress={() => void showConnectionProblem()}
                android={{ ripple: m3Ripple(true) }}
                style={{
                  width: props.tablet ? 40 : 48,
                  height: 48,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <View
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 17,
                    backgroundColor: m3.errorContainer,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Icon src={circleAlertIcon} size={18} tint={m3.onErrorContainer} />
                </View>
              </Button>
            </If>
            <If when={!noMachines() && failedSessions().length === 0 && connectingSessions().length > 0}>
              <Button
                testID="connecting-machines-button"
                accessibilityLabel={t("mobile.machinesSheet.statusConnecting")}
                onPress={props.onMachines}
                android={{ ripple: m3Ripple(true) }}
                style={{
                  width: props.tablet ? 40 : 48,
                  height: 48,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <WorkingSpinner size={16} tint={m3.onSurfaceVariant} />
              </Button>
            </If>
            {!noMachines() && projectGroups().length > 1 ? (
              <M3IconButton
                testID="mobile-project-filter"
                label={t("sidebar.filter")}
                icon={filterIcon}
                size={20}
                compact={props.tablet}
                selected={projectScope().length > 0}
                badge={projectScope().length > 0 ? projectScope().length : undefined}
                onPress={props.onFilterProjects}
              />
            ) : null}
            <M3IconButton
              testID="open-settings"
              label={t("sidebar.settings")}
              icon={settingsIcon}
              compact={props.tablet}
              onPress={props.onSettings}
            />
            {props.tablet && props.onCollapseSidebar !== undefined ? (
              <M3IconButton
                testID="collapse-sidebar"
                label={t("mobile.toggleThreadList")}
                icon={sidebarIcon}
                compact={props.tablet}
                onPress={props.onCollapseSidebar}
              />
            ) : null}
          </View>
        }
      />

      <If when={noMachines()}>
        <M3EmptyState
          icon={serverIcon}
          title={t("mobile.connectMachineTitle")}
          body={t("mobile.connectMachineBody")}
          actionTitle={t("mobile.addMachine")}
          onAction={props.onMachines}
        />
      </If>

      <If when={!noMachines()}>
        <View style={{ flex: 1, minHeight: 0 }}>
          {/* Pinned search & active filter chip above the virtualized thread list */}
          <View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8, gap: 8 }}>
            <M3SearchBar
              testID="thread-search"
              value={search()}
              onChange={(value) => search.set(value)}
              placeholder={t("sidebar.search")}
            />

            <If when={projectScope().length > 0}>
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <M3FilterChip
                  testID="mobile-clear-scope"
                  label={selectedGroups().map((group) => group.label).join(", ")}
                  selected={true}
                  icon={<Icon src={filterIcon} size={14} tint={m3.onSecondaryContainer} />}
                  trailing={<Icon src={xIcon} size={14} tint={m3.onSecondaryContainer} />}
                  onPress={() => projectScope.set([])}
                />
              </View>
            </If>
          </View>

          <If when={empty()}>
            <M3EmptyState
              icon={messageSquareIcon}
              title={allShells().length === 0 ? t("mobile.noThreadsYet") : t("mobile.noMatchingThreads")}
              body={allShells().length === 0 ? t("mobile.pressPlusHint") : t("mobile.clearSearchHint")}
              actionTitle={searching() ? t("messageSearch.title") : undefined}
              actionVariant="tonal"
              onAction={searching() ? props.onSearchMessages : undefined}
            />
          </If>

          <If when={!empty()}>
            <List
              testID="threads-list"
              each={listItems()}
              keyExtractor={(item) => item.key}
              estimatedItemSize={78}
              keyboardShouldPersistTaps="handled"
              onScroll={(event) => loadMoreThreadsNearEnd(event.contentSize.height - event.size.height - event.offset.y)}
              style={{ flex: 1, minHeight: 0 }}
              contentStyle={{
                paddingHorizontal: 12,
                paddingBottom: Math.max(96, insets().bottom + 88),
                gap: 2,
              }}
            >
              {(entry) => {
                const item = entry();
                if (item.kind === "draft") {
                  return (
                    <View style={{ paddingBottom: 8 }}>
                      <Button
                        testID="mobile-draft-row"
                        accessibilityLabel={t("mobile.draft")}
                        onPress={props.onOpenDraft}
                        android={{ ripple: m3Ripple(false) }}
                        style={{
                          minHeight: 62,
                          paddingHorizontal: 14,
                          paddingVertical: 10,
                          borderRadius: 16,
                          backgroundColor: m3.primaryContainer,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 12,
                          overflow: "hidden",
                        }}
                      >
                        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <Icon src={squarePenIcon} size={14} tint={m3.onPrimaryContainer} style={{ flexShrink: 0 }} />
                            <ProjectMark name={sidebarDraftProjectLabel()} size={16} />
                            <Text
                              style={{
                                flex: 1,
                                minWidth: 0,
                                color: m3.onPrimaryContainer,
                                fontSize: 12,
                                fontWeight: "500",
                                opacity: 0.85,
                                numberOfLines: 1,
                              }}
                            >
                              {sidebarDraftProjectLabel()}
                            </Text>
                          </View>
                          <Text
                            style={{
                              color: m3.onPrimaryContainer,
                              fontSize: 15,
                              fontWeight: "600",
                              numberOfLines: 1,
                              textOverflow: "ellipsis",
                            }}
                          >
                            {sidebarDraftText()}
                          </Text>
                        </View>
                      </Button>
                    </View>
                  );
                }
                if (item.kind === "shelf") {
                  const shelf = () => entry() as Extract<ThreadListItem, { kind: "shelf" }>;
                  return (
                    <ShelfHeaderRow
                      testID={item.testID}
                      title={shelf().title}
                      count={shelf().count}
                      collapsible={shelf().collapsible}
                      expanded={shelf().expanded}
                      onToggle={() => toggleShelf(shelf().shelf)}
                    />
                  );
                }
                if (item.kind === "loading") {
                  return (
                    <View style={{ paddingVertical: 16, alignItems: "center", justifyContent: "center" }}>
                      <WorkingSpinner size={18} tint={m3.primary} />
                    </View>
                  );
                }
                const shell = () => (entry() as Extract<ThreadListItem, { kind: "thread" }>).shell;
                return (
                  <ThreadRow
                    shell={shell()}
                    selected={props.tablet === true && activeThreadId() === shell().id}
                    onPress={() => openThread(shell().id, shell().environmentId)}
                  />
                );
              }}
            </List>
          </If>
        </View>
      </If>

      <If when={!noMachines()}>
        <View
          style={{
            position: "absolute",
            right: 16,
            bottom: Math.max(16, insets().bottom + 16),
          }}
        >
          <M3Fab
            testID="new-thread"
            label={t("sidebar.newThread")}
            icon={composeIcon}
            onPress={props.onNewThread}
          />
        </View>
      </If>
    </View>
  );
}
