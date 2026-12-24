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
import { Button, ContextMenu } from "nsh/base";
import { t } from "nsh/i18n";
import type { ThreadShell } from "../../threads";
import { activeThreadId } from "../../threads";
import { isSettled } from "../../daemonProjection";
import {
  environmentLabel,
  loadMoreThreadsNearEnd,
  openThread,
  pendingThreadActions,
  projectName,
  projectScope,
  search,
  sidebarDraftProjectLabel,
} from "../../appModel";
import { mobileConnectedShells, mobileDraftText, mobileSelectedGroups } from "../connected";
import {
  buildThreadListItems,
  isThreadsEmpty,
  isThreadsSearching,
  mobileThreadsStatus,
  mobileThreadsView,
  runStatusModel,
  runThreadContextAction,
  showConnectionProblem,
  threadActivityLabel,
  threadContextItems,
  toggleShelf,
} from "../shared/threadsListModel";
import type { ThreadContextIcon, ThreadListItem } from "../shared/threadsListModel";
import { agentMark, agentName } from "../../agents";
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

const ANDROID_MENU_ICON_MAP: Record<ThreadContextIcon, string> = {
  pin: MENU_SVG.pin,
  unpin: MENU_SVG.pin,
  rename: MENU_SVG.rename,
  settle: MENU_SVG.settle,
  unsettle: MENU_SVG.settle,
  archive: MENU_SVG.archive,
  unarchive: MENU_SVG.archive,
  fork: MENU_SVG.fork,
  delete: MENU_SVG.trash,
};

/** The run's state or completed mark, aligned with the desktop sidebar's top-right slot. */
function RunStatusBadge(props: { shell: ThreadShell }) {
  const status = () => runStatusModel(props.shell);
  const runTint = () => {
    const tone = status().state?.tone;
    if (tone === "input") return palette.warning;
    if (tone === "working") return m3.primary;
    return m3.onSurfaceVariant;
  };
  const runIcon = () => (status().state?.tone === "input" ? circleAlertIcon : clockIcon);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
      <If when={status().done}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
          <Icon src={checkIcon} size={12} tint={palette.success} />
          <Text style={{ fontSize: 11, fontWeight: "600", color: palette.success, numberOfLines: 1 }}>
            {t("sidebar.done")}
          </Text>
        </View>
      </If>
      <If when={status().state !== null}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <If when={status().state?.tone === "working"}>
            <WorkingSpinner size={12} tint={m3.primary} />
          </If>
          <If when={status().state?.tone !== "working"}>
            <Icon src={runIcon()} size={12} tint={runTint()} />
          </If>
          <Text style={{ fontSize: 12, fontWeight: "500", color: runTint(), numberOfLines: 1 }}>
            {status().label}
          </Text>
        </View>
      </If>
    </View>
  );
}

function ThreadRow(props: {
  shell: ThreadShell;
  selected: boolean;
  onPress: () => void;
}) {
  const settled = () => isSettled(props.shell);
  const mutedColor = () => (props.selected ? m3.onSecondaryContainer : m3.onSurfaceVariant);

  return (
    <ContextMenu
      title={props.shell.title}
      items={threadContextItems(props.shell, (icon) => ({ svg: ANDROID_MENU_ICON_MAP[icon] }))}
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

            {/* Line 3: remote host name on left, activity time + agent mark on right */}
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
                  {threadActivityLabel(props.shell)}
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
  const searching = () => isThreadsSearching();
  const status = () => mobileThreadsStatus();

  const view = computed(() => mobileThreadsView());
  const listItems = computed<ThreadListItem[]>(() => buildThreadListItems(view()));
  const empty = () => isThreadsEmpty(view());

  return (
    <View testID="threads-page" style={{ flex: 1, minHeight: 0, backgroundColor: surface(), position: "relative" }}>
      <M3TopAppBar
        testID="threads-page-header"
        title={t("mobile.threads")}
        surfaceColor={surface()}
        actions={
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <If when={status().hasFailed}>
              <Button
                testID="offline-machines-button"
                accessibilityLabel={t("mobile.machinesSheet.statusNotConnected")}
                onPress={() => void showConnectionProblem(props.onMachines)}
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
            <If when={status().hasConnecting}>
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
            {status().showFilter ? (
              <M3IconButton
                testID="mobile-project-filter"
                label={t("sidebar.filter")}
                icon={filterIcon}
                size={20}
                compact={props.tablet}
                selected={status().filterActive}
                badge={status().filterActive ? status().filterCount : undefined}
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

      <If when={status().noMachines}>
        <M3EmptyState
          icon={serverIcon}
          title={t("mobile.connectMachineTitle")}
          body={t("mobile.connectMachineBody")}
          actionTitle={t("mobile.addMachine")}
          onAction={props.onMachines}
        />
      </If>

      <If when={!status().noMachines}>
        <View style={{ flex: 1, minHeight: 0 }}>
          {/* Pinned search & active filter chip above the virtualized thread list */}
          <View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8, gap: 8 }}>
            <M3SearchBar
              testID="thread-search"
              value={search()}
              onChange={(value) => search.set(value)}
              placeholder={t("sidebar.search")}
            />

            <If when={mobileSelectedGroups().length > 0}>
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <M3FilterChip
                  testID="mobile-clear-scope"
                  label={mobileSelectedGroups().map((group) => group.label).join(", ")}
                  selected={true}
                  icon={<Icon src={filterIcon} size={14} tint={m3.onSecondaryContainer} />}
                  trailing={<Icon src={xIcon} size={14} tint={m3.onSecondaryContainer} />}
                  onPress={() => projectScope.set([])}
                />
              </View>
            </If>
          </View>

          <If when={empty()}>
            <If when={!status().hasLive}>
              <M3EmptyState
                testID="mobile-no-connected-machines"
                icon={serverIcon}
                title={
                  status().connectingOnly
                    ? t("mobile.machinesSheet.statusConnecting")
                    : t("mobile.machinesSheet.statusNotConnected")
                }
                body={status().connectingOnly ? t("mobile.connectingBody") : t("mobile.disconnectedBody")}
                actionTitle={t("mobile.manageMachines")}
                actionVariant="tonal"
                onAction={props.onMachines}
              />
            </If>
            <If when={status().hasLive}>
              <M3EmptyState
                icon={messageSquareIcon}
                title={mobileConnectedShells().length === 0 ? t("mobile.noThreadsYet") : t("mobile.noMatchingThreads")}
                body={mobileConnectedShells().length === 0 ? t("mobile.pressPlusHint") : t("mobile.clearSearchHint")}
                actionTitle={searching() ? t("messageSearch.title") : undefined}
                actionVariant="tonal"
                onAction={searching() ? props.onSearchMessages : undefined}
              />
            </If>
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
              {(slot) => (
                <Each of={[slot()]} key={(entry) => entry.key}>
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
                                {mobileDraftText()}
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
                          testID={shelf().testID}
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
                </Each>
              )}
            </List>
          </If>
        </View>
      </If>

      <If when={status().hasLive}>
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
