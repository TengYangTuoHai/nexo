/**
 * Native iOS / iPadOS thread list body and iPad sidebar column.
 *
 * Uses Apple UIKit `insetGrouped` styling (borderless cards on `iosTheme.groupedBg`,
 * 0.5pt inset separators, borderless system-fill search pill as item 0 of `<List>`
 * so UIKit's `headerLargeTitle` expands and collapses smoothly on scroll), 3-line
 * desktop/Android-aligned rows with colored `<ProjectMark>`, always-shown remote
 * host name, localized run status, and colored Agent `<PiMark>`, plus full virtualized
 * `<List>` rendering with `sidebarThreads(..., Infinity)`.
 */

import { List, Text, View, computed, safeAreaInsets } from "nsh";
import type { HeaderItem, JSX } from "nsh";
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
import { palette } from "../../theme";
import { Icon, PiMark, ProjectMark, WorkingSpinner } from "../../ui";
import { IosEmptyState, IosHeaderButton, IosSearchBar, c, hapticSelection } from "./ui";
import checkIcon from "../../../assets/icons/check.svg";
import chevronDownIcon from "../../../assets/icons/chevron-down.svg";
import chevronRightIcon from "../../../assets/icons/chevron-right.svg";
import circleAlertIcon from "../../../assets/icons/circle-alert.svg";
import clockIcon from "../../../assets/icons/clock.svg";
import composeIcon from "../../../assets/icons/compose.svg";
import filterIcon from "../../../assets/icons/filter.svg";
import messageSquareIcon from "../../../assets/icons/message-square.svg";
import pinIcon from "../../../assets/icons/pin.svg";
import refreshIcon from "../../../assets/icons/refresh.svg";
import serverIcon from "../../../assets/icons/server.svg";
import settingsIcon from "../../../assets/icons/settings.svg";
import squarePenIcon from "../../../assets/icons/square-pen.svg";
import xIcon from "../../../assets/icons/x.svg";

const IOS_MENU_SYMBOLS: Record<ThreadContextIcon, string> = {
  pin: "pin",
  unpin: "pin.slash",
  rename: "pencil",
  settle: "checkmark.circle",
  unsettle: "arrow.uturn.backward",
  archive: "archivebox",
  unarchive: "tray.and.arrow.up",
  fork: "arrow.branch",
  delete: "trash",
};

/** The run's state or completed mark, aligned with desktop and Android. */
function RunStatusBadge(props: { shell: ThreadShell }) {
  const status = () => runStatusModel(props.shell);
  const runTint = () => {
    const tone = status().state?.tone;
    if (tone === "input") return palette.warning;
    if (tone === "working") return c().working;
    return c().muted;
  };
  const runIcon = () => (status().state?.tone === "input" ? circleAlertIcon : clockIcon);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
      <If when={status().done}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
          <Icon src={checkIcon} size={12} tint={palette.success} />
          <Text style={{ fontSize: 12, fontWeight: "600", color: palette.success, numberOfLines: 1 }}>
            {t("sidebar.done")}
          </Text>
        </View>
      </If>
      <If when={status().state !== null}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <If when={status().state?.tone === "working"}>
            <WorkingSpinner size={12} tint={c().working} />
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
  first: boolean;
  last: boolean;
  onPress: () => void;
}) {
  const settled = () => isSettled(props.shell);

  return (
    <ContextMenu
      title={props.shell.title}
      items={threadContextItems(props.shell, (icon) => ({ icon: IOS_MENU_SYMBOLS[icon] }))}
      onSelect={({ id }) => {
        void runThreadContextAction(props.shell, id);
      }}
      trigger={
        <Button
          testID={`thread-row-${props.shell.id}`}
          accessibilityLabel={props.shell.title}
          selected={props.selected}
          onPress={props.onPress}
          activeStyle={{ backgroundColor: c().fill }}
          style={{
            width: "100%",
            minHeight: 74,
            paddingHorizontal: 14,
            paddingVertical: 11,
            backgroundColor: props.selected ? c().accentTint : c().card,
            borderTopLeftRadius: props.first ? 12 : 0,
            borderTopRightRadius: props.first ? 12 : 0,
            borderBottomLeftRadius: props.last ? 12 : 0,
            borderBottomRightRadius: props.last ? 12 : 0,
            justifyContent: "center",
            overflow: "hidden",
          }}
        >
          <View style={{ width: "100%", gap: 4 }}>
            {/* Line 1: colored project mark + pin + project name + localized run/done status */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 20 }}>
              <ProjectMark name={projectName(props.shell.project)} size={16} />
              <If when={props.shell.pinnedAt !== null}>
                <Icon src={pinIcon} size={12} tint={c().accent} style={{ flexShrink: 0 }} />
              </If>
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  color: c().muted,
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

            {/* Line 2: full-width thread title */}
            <Text
              style={{
                color: settled() && !props.selected ? c().muted : c().text,
                fontSize: 16,
                fontWeight: props.selected ? "600" : "500",
                lineHeight: 21,
                numberOfLines: 1,
                textOverflow: "ellipsis",
              }}
            >
              {props.shell.title}
            </Text>

            {/* Line 3: always-shown remote host name on left, activity time + colored agent mark on right */}
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flex: 1, minWidth: 0 }}>
                <Icon src={serverIcon} size={12} tint={c().muted} style={{ flexShrink: 0 }} />
                <Text
                  testID={`thread-row-device-${props.shell.id}`}
                  style={{
                    flexShrink: 1,
                    minWidth: 0,
                    color: c().muted,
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
                  <WorkingSpinner size={12} tint={c().accent} />
                </If>
                <Text
                  style={{
                    color: c().muted,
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
          <If when={!props.last}>
            <View
              style={{
                position: "absolute",
                left: 14,
                right: 0,
                bottom: 0,
                height: 0.5,
                backgroundColor: c().separator,
              }}
            />
          </If>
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
    <View style={{ paddingTop: 14, paddingBottom: 4 }}>
      <If when={props.collapsible === true}>
        <Button
          testID={props.testID}
          accessibilityLabel={`${props.title} ${props.count}`}
          onPress={() => {
            hapticSelection();
            props.onToggle?.();
          }}
          activeStyle={{ opacity: 0.5 }}
          style={{
            minHeight: 44,
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 14,
            gap: 6,
          }}
        >
          <Text
            style={{
              flex: 1,
              color: c().muted,
              fontSize: 13,
              fontWeight: "500",
              letterSpacing: 0.2,
              numberOfLines: 1,
            }}
          >
            {`${props.title.toUpperCase()}  ${props.count}`}
          </Text>
          <Icon src={props.expanded ? chevronDownIcon : chevronRightIcon} size={14} tint={c().dim} />
        </Button>
      </If>
      <If when={props.collapsible !== true}>
        <View
          style={{
            minHeight: 26,
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 14,
            gap: 6,
          }}
        >
          <Text
            style={{
              color: c().muted,
              fontSize: 13,
              fontWeight: "500",
              letterSpacing: 0.2,
              numberOfLines: 1,
            }}
          >
            {`${props.title.toUpperCase()}  ${props.count}`}
          </Text>
        </View>
      </If>
    </View>
  );
}

/** Reactive navigation-bar items for the phone root `NavPage`. */
export function buildIosThreadsHeader(callbacks: {
  onNewThread: () => void;
  onFilterProjects: () => void;
  onSettings: () => void;
  onMachines: () => void;
}): {
  iosLeftItems: HeaderItem[];
  iosRightItems: HeaderItem[];
  left: JSX.Element | undefined;
  right: JSX.Element;
} {
  const { hasLive, hasFailed, hasConnecting, showFilter, filterCount, filterActive } =
    mobileThreadsStatus();

  const iosLeftItems: HeaderItem[] = [];
  if (hasFailed) {
    iosLeftItems.push({
      key: "offline-machines-button",
      symbol: "exclamationmark.triangle.fill",
      label: t("mobile.machinesSheet.statusNotConnected"),
      onPress: () => void showConnectionProblem(callbacks.onMachines),
    });
  } else if (hasConnecting) {
    iosLeftItems.push({
      key: "connecting-machines-button",
      symbol: "arrow.triangle.2.circlepath",
      label: t("mobile.machinesSheet.statusConnecting"),
      onPress: callbacks.onMachines,
    });
  }

  /* UIKit orders `headerRightItems` from trailing edge inward (index 0 is
   * rightmost), so visually left-to-right the bar shows:
   *   [Filter (when > 1 project)]  [Settings]  [New Thread] */
  const iosRightItems: HeaderItem[] = [];
  if (hasLive) {
    iosRightItems.push({
      key: "new-thread",
      symbol: "square.and.pencil",
      label: t("sidebar.newThread"),
      onPress: callbacks.onNewThread,
    });
  }
  iosRightItems.push({
    key: "open-settings",
    symbol: "gearshape",
    label: t("sidebar.settings"),
    onPress: callbacks.onSettings,
  });
  if (showFilter) {
    iosRightItems.push({
      key: "mobile-project-filter",
      symbol: filterActive ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle",
      badge: filterActive ? `${filterCount}` : undefined,
      label: t("sidebar.filter"),
      onPress: callbacks.onFilterProjects,
    });
  }

  const left: JSX.Element | undefined =
    iosLeftItems.length > 0 ? (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        {hasFailed ? (
          <IosHeaderButton
            testID="offline-machines-button"
            label={t("mobile.machinesSheet.statusNotConnected")}
            icon={circleAlertIcon}
            tint={c().failed}
            onPress={() => void showConnectionProblem(callbacks.onMachines)}
          />
        ) : hasConnecting ? (
          <IosHeaderButton
            testID="connecting-machines-button"
            label={t("mobile.machinesSheet.statusConnecting")}
            icon={refreshIcon}
            tint={c().muted}
            onPress={callbacks.onMachines}
          />
        ) : null}
      </View>
    ) : undefined;

  const right: JSX.Element = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
      {showFilter ? (
        <IosHeaderButton
          testID="mobile-project-filter"
          label={t("sidebar.filter")}
          icon={filterIcon}
          tint={filterActive ? c().accent : c().muted}
          badge={filterActive ? filterCount : undefined}
          onPress={callbacks.onFilterProjects}
        />
      ) : null}
      <IosHeaderButton
        testID="open-settings"
        label={t("sidebar.settings")}
        icon={settingsIcon}
        onPress={callbacks.onSettings}
      />
      {hasLive ? (
        <IosHeaderButton
          testID="new-thread"
          label={t("sidebar.newThread")}
          icon={composeIcon}
          onPress={callbacks.onNewThread}
        />
      ) : null}
    </View>
  );

  return { iosLeftItems, iosRightItems, left, right };
}

/** Shared virtualized thread list body used by both iPhone (`headerLargeTitle`)
 * and iPad sidebar column. Putting the borderless search pill as item 0 inside
 * `<List>` lets UIKit collapse `headerLargeTitle` smoothly on scroll. */
export function IosThreadsBody(props: {
  highlightSelected?: boolean;
  onSelectThread?: (id: string, envId: string) => void;
  onOpenDraft: () => void;
  onSearchMessages: () => void;
  onMachines: () => void;
}) {
  const insets = safeAreaInsets();
  const status = () => mobileThreadsStatus();
  const searching = () => isThreadsSearching();

  const view = computed(() => mobileThreadsView());
  const listItems = computed<ThreadListItem[]>(() =>
    buildThreadListItems(view(), { includeSearchAndEmpty: true }),
  );

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: c().groupedSurface }}>
      <If when={status().noMachines}>
        <IosEmptyState
          icon={serverIcon}
          title={t("mobile.connectMachineTitle")}
          body={t("mobile.connectMachineBody")}
          actionTitle={t("mobile.addMachine")}
          onAction={props.onMachines}
        />
      </If>

      <If when={!status().noMachines}>
        <List
          testID="threads-list"
          each={listItems()}
          keyExtractor={(item) => item.key}
          estimatedItemSize={80}
          keyboardShouldPersistTaps="handled"
          onScroll={(event) => loadMoreThreadsNearEnd(event.contentSize.height - event.size.height - event.offset.y)}
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{
            paddingHorizontal: 16,
            paddingBottom: Math.max(28, insets().bottom + 20),
          }}
        >
          {(slot) => (
            <Each of={[slot()]} key={(entry) => entry.key}>
              {(entry) => {
                const item = entry();
                if (item.kind === "search") {
                  return (
                    <View style={{ paddingTop: 4, paddingBottom: 8, gap: 8 }}>
                      <IosSearchBar
                        testID="thread-search"
                        value={search()}
                        onChange={(value) => search.set(value)}
                        placeholder={t("sidebar.search")}
                      />
                      <If when={mobileSelectedGroups().length > 0}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <Button
                            testID="mobile-clear-scope"
                            accessibilityLabel={t("sidebar.showAllProjects")}
                            onPress={() => {
                              hapticSelection();
                              projectScope.set([]);
                            }}
                            activeStyle={{ opacity: 0.55 }}
                            style={{
                              minHeight: 36,
                              paddingHorizontal: 12,
                              borderRadius: 999,
                              backgroundColor: c().accentTint,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 6,
                              maxWidth: "100%",
                            }}
                          >
                            <Icon src={filterIcon} size={13} tint={c().accent} style={{ flexShrink: 0 }} />
                            <Text
                              style={{
                                flexShrink: 1,
                                minWidth: 0,
                                color: c().accent,
                                fontSize: 13,
                                fontWeight: "600",
                                numberOfLines: 1,
                              }}
                            >
                              {mobileSelectedGroups().map((group) => group.label).join(", ")}
                            </Text>
                            <Icon src={xIcon} size={14} tint={c().accent} style={{ flexShrink: 0 }} />
                          </Button>
                        </View>
                      </If>
                    </View>
                  );
                }
                if (item.kind === "empty") {
                  return (
                    <View style={{ paddingTop: 64 }}>
                      <If when={!status().hasLive}>
                        <IosEmptyState
                          testID="mobile-no-connected-machines"
                          icon={serverIcon}
                          title={
                            status().connectingOnly
                              ? t("mobile.machinesSheet.statusConnecting")
                              : t("mobile.machinesSheet.statusNotConnected")
                          }
                          body={status().connectingOnly ? t("mobile.connectingBody") : t("mobile.disconnectedBody")}
                          actionTitle={t("mobile.manageMachines")}
                          actionPrimary={false}
                          onAction={props.onMachines}
                        />
                      </If>
                      <If when={status().hasLive}>
                        <IosEmptyState
                          icon={messageSquareIcon}
                          title={mobileConnectedShells().length === 0 ? t("mobile.noThreadsYet") : t("mobile.noMatchingThreads")}
                          body={mobileConnectedShells().length === 0 ? t("mobile.pressPlusHint") : t("mobile.clearSearchHint")}
                          actionTitle={searching() ? t("messageSearch.title") : undefined}
                          actionPrimary={false}
                          onAction={searching() ? props.onSearchMessages : undefined}
                        />
                      </If>
                    </View>
                  );
                }
                if (item.kind === "draft") {
                  return (
                    <View style={{ paddingTop: 6, paddingBottom: 4 }}>
                      <Button
                        testID="mobile-draft-row"
                        accessibilityLabel={t("mobile.draft")}
                        onPress={props.onOpenDraft}
                        activeStyle={{ opacity: 0.6 }}
                        style={{
                          minHeight: 64,
                          paddingHorizontal: 14,
                          paddingVertical: 10,
                          borderRadius: 12,
                          backgroundColor: c().accentTint,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 10,
                        }}
                      >
                        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <Icon src={squarePenIcon} size={13} tint={c().accent} style={{ flexShrink: 0 }} />
                            <ProjectMark name={sidebarDraftProjectLabel()} size={16} />
                            <Text
                              style={{
                                flex: 1,
                                minWidth: 0,
                                color: c().accent,
                                fontSize: 12,
                                fontWeight: "600",
                                numberOfLines: 1,
                              }}
                            >
                              {`${t("mobile.draft")} · ${sidebarDraftProjectLabel()}`}
                            </Text>
                          </View>
                          <Text
                            style={{
                              color: c().text,
                              fontSize: 16,
                              fontWeight: "500",
                              numberOfLines: 1,
                              textOverflow: "ellipsis",
                            }}
                          >
                            {mobileDraftText()}
                          </Text>
                        </View>
                        <Icon src={chevronRightIcon} size={14} tint={c().accent} />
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
                      <WorkingSpinner size={18} tint={c().accent} />
                    </View>
                  );
                }
                const rowItem = () => entry() as Extract<ThreadListItem, { kind: "thread" }>;
                return (
                  <ThreadRow
                    shell={rowItem().shell}
                    first={rowItem().first}
                    last={rowItem().last}
                    selected={props.highlightSelected === true && activeThreadId() === rowItem().shell.id}
                    onPress={() => {
                      openThread(rowItem().shell.id, rowItem().shell.environmentId);
                      props.onSelectThread?.(rowItem().shell.id, rowItem().shell.environmentId);
                    }}
                  />
                );
              }}
            </Each>
          )}
        </List>
      </If>
    </View>
  );
}

/** iPadOS wide sidebar column styled to match Apple Mail / Notes on iPad. */
export function IosThreadsSidebar(props: {
  onSelectThread?: (id: string, envId: string) => void;
  onNewThread: () => void;
  onOpenDraft: () => void;
  onSearchMessages: () => void;
  onFilterProjects: () => void;
  onSettings: () => void;
  onMachines: () => void;
}) {
  const insets = safeAreaInsets();
  const status = () => mobileThreadsStatus();

  return (
    <View
      testID="tablet-sidebar-pane"
      style={{
        width: 340,
        minWidth: 300,
        maxWidth: 380,
        flexShrink: 0,
        minHeight: 0,
        backgroundColor: c().groupedSurface,
        borderRightWidth: 0.5,
        borderRightColor: c().separator,
      }}
    >
      <View
        style={{
          paddingTop: insets().top + 8,
          paddingLeft: 18,
          paddingRight: 8,
          paddingBottom: 4,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
        }}
      >
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            color: c().text,
            fontSize: 28,
            fontWeight: "700",
            letterSpacing: -0.4,
            numberOfLines: 1,
          }}
        >
          {t("mobile.threads")}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 0, flexShrink: 0 }}>
          <If when={status().hasFailed}>
            <IosHeaderButton
              testID="offline-machines-button"
              label={t("mobile.machinesSheet.statusNotConnected")}
              icon={circleAlertIcon}
              tint={c().failed}
              onPress={() => void showConnectionProblem(props.onMachines)}
            />
          </If>
          <If when={status().hasConnecting}>
            <IosHeaderButton
              testID="connecting-machines-button"
              label={t("mobile.machinesSheet.statusConnecting")}
              icon={refreshIcon}
              tint={c().muted}
              onPress={props.onMachines}
            />
          </If>
          <If when={status().showFilter}>
            <IosHeaderButton
              testID="mobile-project-filter"
              label={t("sidebar.filter")}
              icon={filterIcon}
              tint={status().filterActive ? c().accent : c().muted}
              badge={status().filterActive ? status().filterCount : undefined}
              onPress={props.onFilterProjects}
            />
          </If>
          <IosHeaderButton
            testID="open-settings"
            label={t("sidebar.settings")}
            icon={settingsIcon}
            onPress={props.onSettings}
          />
          <If when={status().hasLive}>
            <IosHeaderButton
              testID="new-thread"
              label={t("sidebar.newThread")}
              icon={composeIcon}
              onPress={props.onNewThread}
            />
          </If>
        </View>
      </View>

      <IosThreadsBody
        highlightSelected={true}
        onSelectThread={props.onSelectThread}
        onOpenDraft={props.onOpenDraft}
        onSearchMessages={props.onSearchMessages}
        onMachines={props.onMachines}
      />
    </View>
  );
}
