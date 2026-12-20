/**
 * The phone's first screen: every thread, by what its run is doing.
 *
 * The sections are the desktop's shelves and the rule that builds them is the
 * same `sidebarThreads`, so a thread is in the same place on both. What a row
 * says about its run is `sidebarRunStatus` — the four states a session can be in:
 *
 * * **Working** — a run is going (setting up, queued, starting, running);
 * * **Waiting** — a run paused on the machine;
 * * **Input** — the run is blocked on the person;
 * * **idle** — no run, so the row shows when it was last touched.
 *
 * The first three are words and a colour, never a colour alone: a reader who
 * cannot tell them apart still reads which one it is.
 */

import { View, Text, Scroll, safeAreaInsets } from "nsh";
import type { HeaderItem, JSX } from "nsh";
import { AlertDialog, Button, ContextMenu, Input } from "nsh/base";
import type { MenuButtonItem } from "nsh/base";
import { t } from "nsh/i18n";
import type { ThreadShell } from "../threads";
import { doneMarkVisible, lastActivityMs, sidebarRunStatus } from "../threads";
import { isSettled } from "../daemonProjection";
import { sidebarThreads } from "../sidebar";
import { environmentReady, environmentSession, environmentSessions } from "../environments";
import {
  allShells,
  archivedShelfOpen,
  changeThreadState,
  confirmDeleteThread,
  environmentLabel,
  expandedProjectScope,
  forkThread,
  loadMoreThreadsNearEnd,
  loadingThreads,
  now,
  openThread,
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
} from "../appModel";
import { projectMark } from "../projectIdentity";
import { palette } from "../theme";
import { HeaderButton, Page, c } from "./components";
import { Icon } from "../ui";
import chevronDownIcon from "../../assets/icons/chevron-down.svg";
import chevronRightIcon from "../../assets/icons/chevron-right.svg";
import composeIcon from "../../assets/icons/compose.svg";
import filterIcon from "../../assets/icons/filter.svg";
import searchIcon from "../../assets/icons/search.svg";
import serverIcon from "../../assets/icons/server.svg";
import settingsIcon from "../../assets/icons/settings.svg";
import squarePenIcon from "../../assets/icons/square-pen.svg";
import xIcon from "../../assets/icons/x.svg";

/** The run's four states, as a row's trailing slot says them. */
function RunBadge(props: { shell: ThreadShell }) {
  const state = () => sidebarRunStatus(props.shell, now());
  const label = () => state()?.label ?? "";
  const elapsed = () => {
    const started = state()?.startedAtMs;
    if (started === null || started === undefined) return "";
    return relativeTime(started);
  };
  const tone = () => state()?.tone ?? null;
  const done = () => label() === "" && doneMarkVisible(props.shell);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
      {done() ? (
        <Text style={{ fontSize: 12, fontWeight: 600, color: palette.success, numberOfLines: 1 }}>
          {t("sidebar.done")}
        </Text>
      ) : (
        <Text
          style={{
            fontSize: 12,
            fontWeight: tone() === "input" ? 600 : 500,
            color: tone() === "input" ? c().accent : tone() === "working" ? c().working : c().muted,
            numberOfLines: 1,
          }}
        >
          {label() === "" ? relativeTime(lastActivityMs(props.shell)) : `${label()}${elapsed() === "" ? "" : ` ${elapsed()}`}`}
        </Text>
      )}
      {done() ? (
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: palette.success }} />
      ) : tone() === "input" ? (
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c().accent }} />
      ) : tone() === "working" ? (
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c().working }} />
      ) : tone() === "waiting" ? (
        <View style={{ width: 7, height: 7, borderRadius: 4, borderWidth: 1.5, borderColor: c().muted }} />
      ) : null}
    </View>
  );
}

function threadContextItems(shell: ThreadShell): MenuButtonItem[] {
  const settled = isSettled(shell);
  const pinned = shell.pinnedAt !== null;
  const archived = shell.archivedAt !== null;
  return [
    {
      id: "pin",
      label: pinned ? t("threadMenu.unpin") : t("threadMenu.pin"),
      icon: pinned ? "pin.slash" : "pin",
    },
    {
      id: "rename",
      label: t("threadMenu.rename"),
      icon: "pencil",
    },
    {
      id: "settle",
      label: settled ? t("threadMenu.unsettle") : t("threadMenu.settle"),
      icon: settled ? "arrow.uturn.backward" : "checkmark.circle",
    },
    {
      id: "archive",
      label: archived ? t("threadMenu.unarchive") : t("threadMenu.archive"),
      icon: archived ? "tray.and.arrow.up" : "archivebox",
    },
    {
      id: "fork",
      label: t("threadMenu.fork"),
      icon: "arrow.branch",
    },
    {
      id: "danger",
      label: "",
      inline: true,
      items: [
        {
          id: "delete",
          label: t("threadMenu.delete"),
          icon: "trash",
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
    changeThreadState(shell.id, shell.archivedAt !== null ? "unarchive" : "archive");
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

function ThreadListRow(props: { shell: ThreadShell; onPress: () => void; showEnvironment: boolean; last: boolean }) {
  const mark = () => projectMark(projectName(props.shell.project));
  const offline = () => !environmentReady(props.shell.environmentId);
  const envStatus = () => environmentSession(props.shell.environmentId)?.status ?? "down";
  const under = () => {
    const parts: string[] = [projectName(props.shell.project)];
    if (props.shell.branch !== null && props.shell.branch !== "") parts.push(props.shell.branch);
    if (props.showEnvironment) parts.push(environmentLabel(props.shell.environmentId));
    if (offline()) {
      parts.push(
        envStatus() === "reconnecting" || envStatus() === "connecting"
          ? t("environment.reconnecting")
          : t("environment.disconnected"),
      );
    }
    return parts.join("  ·  ");
  };
  return (
    <ContextMenu
      title={props.shell.title}
      items={threadContextItems(props.shell)}
      onSelect={({ id }) => {
        void runThreadContextAction(props.shell, id);
      }}
      trigger={
        <Button
          accessibilityLabel={props.shell.title}
          onPress={props.onPress}
          activeStyle={{ backgroundColor: palette.accent }}
          style={{ width: "100%", justifyContent: "center", minHeight: 62, paddingHorizontal: 14, paddingVertical: 10, opacity: offline() ? 0.58 : 1 }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, width: "100%" }}>
            <View
              style={{
                width: 30,
                height: 30,
                borderRadius: 9,
                flexShrink: 0,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: mark().tint,
              }}
            >
              <Text style={{ color: mark().color, fontSize: 12, fontWeight: "700", fontFamily: "ui-monospace" }}>{mark().monogram}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text style={{ color: c().text, fontSize: 16, fontWeight: "500", numberOfLines: 1 }}>{props.shell.title}</Text>
              <Text style={{ color: c().muted, fontSize: 12, numberOfLines: 1 }}>{under()}</Text>
            </View>
            <RunBadge shell={props.shell} />
            <Icon src={chevronRightIcon} size={15} tint={c().dim} style={{ marginLeft: -2 }} />
          </View>
          {props.last ? null : (
            <View style={{ position: "absolute", left: 56, right: 0, bottom: 0, height: 1, backgroundColor: c().separator }} />
          )}
        </Button>
      }
    />
  );
}

function Section(props: {
  title: string;
  count: number;
  children?: JSX.Element;
  footer?: string;
  collapsible?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  testID?: string;
}) {
  const open = () => (props.collapsible ? props.expanded === true : true);
  return (
    <View style={{ gap: 6 }}>
      {props.collapsible ? (
        <Button
          testID={props.testID}
          accessibilityLabel={`${props.title} ${props.count}`}
          onPress={() => props.onToggle?.()}
          activeStyle={{ opacity: 0.5 }}
          style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingTop: 10, paddingBottom: 2, gap: 6 }}
        >
          <Text style={{ flex: 1, color: c().muted, fontSize: 13, fontWeight: "600", letterSpacing: 0.4 }}>
            {`${props.title.toUpperCase()}  ${props.count}`}
          </Text>
          <Icon src={open() ? chevronDownIcon : chevronRightIcon} size={14} tint={c().dim} />
        </Button>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingTop: 10 }}>
          <Text style={{ color: c().muted, fontSize: 13, fontWeight: "600", letterSpacing: 0.4 }}>
            {`${props.title.toUpperCase()}  ${props.count}`}
          </Text>
        </View>
      )}
      {open() ? (
        <View style={{ backgroundColor: c().card, borderTopWidth: 1, borderBottomWidth: 1, borderColor: c().border, overflow: "hidden" }}>
          {props.children}
        </View>
      ) : null}
      {open() && props.footer ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Text style={{ color: c().dim, fontSize: 12 }}>{props.footer}</Text>
        </View>
      ) : null}
    </View>
  );
}

export function ThreadsPage(props: {
  onNewThread: () => void;
  onOpenDraft: () => void;
  onEnvironments: () => void;
  onSearchMessages: () => void;
  onFilterProjects: () => void;
  onSettings: () => void;
}) {
  const insets = safeAreaInsets();
  const view = () =>
    sidebarThreads(
      allShells(),
      projects(),
      expandedProjectScope(),
      search(),
      now(),
      sidebarEnvironmentLabels(),
      projectGroupLabels(),
    );
  const rows = () => {
    const it = view();
    const multipleEnvironments = environmentSessions().length > 1;
    const row = (shell: ThreadShell, last: boolean) => (
      <ThreadListRow
        shell={shell}
        last={last}
        showEnvironment={multipleEnvironments}
        onPress={() => openThread(shell.id, shell.environmentId)}
      />
    );
    return { it, row, multipleEnvironments };
  };
  const empty = () => rows().it.total === 0 && !loadingThreads();
  const noMachines = () => environmentSessions().length === 0;
  const searching = () => search().trim() !== "";
  const settledExpanded = () => searching() || settledShelfOpen();
  const archivedExpanded = () => searching() || archivedShelfOpen();

  const iosLeftItems: HeaderItem[] = [
    { key: "open-machines", symbol: "server.rack", label: t("mobile.machines"), onPress: props.onEnvironments },
    { key: "open-settings", symbol: "gearshape", label: t("sidebar.settings"), onPress: props.onSettings },
  ];
  const iosRightItems: HeaderItem[] = [
    { key: "new-thread", symbol: "square.and.pencil", label: t("sidebar.newThread"), onPress: props.onNewThread },
  ];

  return (
    <Page
      testID="threads-page"
      title={t("mobile.threads")}
      large={true}
      iosLeftItems={iosLeftItems}
      iosRightItems={iosRightItems}
      leftSymbol="server.rack"
      left={<HeaderButton testID="open-machines" onPress={props.onEnvironments} label={t("mobile.machines")} icon={serverIcon} />}
      rightSymbol="square.and.pencil"
      right={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <HeaderButton testID="open-settings" onPress={props.onSettings} label={t("sidebar.settings")} icon={settingsIcon} />
          <HeaderButton testID="new-thread" onPress={props.onNewThread} label={t("sidebar.newThread")} icon={composeIcon} />
        </View>
      }
    >
      <View style={{ flex: 1, minHeight: 0 }}>
        <Scroll
          keyboardShouldPersistTaps="handled"
          style={{ flex: 1, minHeight: 0 }}
          onScroll={(event) => loadMoreThreadsNearEnd(event.contentSize.height - event.size.height - event.offset.y)}
        >
          <View style={{ paddingBottom: Math.max(24, insets().bottom + 16), gap: 14 }}>
            <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingTop: 4, alignItems: "center" }}>
              <View
                style={{
                  flex: 1,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  height: 38,
                  borderRadius: 10,
                  paddingHorizontal: 10,
                  backgroundColor: c().card,
                  borderWidth: 1,
                  borderColor: c().border,
                }}
              >
                <Button
                  testID="open-message-search"
                  accessibilityLabel={t("messageSearch.title")}
                  onPress={props.onSearchMessages}
                  style={{ minWidth: 28, minHeight: 36, alignItems: "center", justifyContent: "center" }}
                >
                  <Icon src={searchIcon} size={20} tint={c().dim} />
                </Button>
                <Input
                  testID="thread-search"
                  value={search()}
                  onChange={(event) => search.set(event.value)}
                  placeholder={t("sidebar.search")}
                  autoCorrect={false}
                  style={{ flex: 1, height: 36, color: c().text, placeholderColor: c().dim, fontSize: 16, backgroundColor: "transparent", borderWidth: 0, padding: 0 }}
                />
                {search().length > 0 ? (
                  <Button accessibilityLabel={t("sidebar.clearSearch")} onPress={() => search.set("")} style={{ padding: 4 }}>
                    <Icon src={xIcon} size={15} tint={c().dim} />
                  </Button>
                ) : null}
              </View>
              {projectGroups().length > 1 ? (
                <Button
                  testID="mobile-project-filter"
                  accessibilityLabel={t("sidebar.filter")}
                  onPress={props.onFilterProjects}
                  activeStyle={{ opacity: 0.5 }}
                  style={{
                    width: 38,
                    height: 38,
                    borderRadius: 10,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: projectScope().length > 0 ? palette.accent : c().card,
                    borderWidth: 1,
                    borderColor: projectScope().length > 0 ? c().accent : c().border,
                  }}
                >
                  <Icon src={filterIcon} size={17} tint={projectScope().length > 0 ? c().accent : c().dim} />
                </Button>
              ) : null}
            </View>

            {projectScope().length > 0 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16 }}>
                <Text style={{ flex: 1, minWidth: 0, color: c().accent, fontSize: 13, fontWeight: "500", numberOfLines: 1 }}>
                  {selectedGroups().map((group) => group.label).join(", ")}
                </Text>
                <Button
                  testID="mobile-clear-scope"
                  accessibilityLabel={t("sidebar.showAllProjects")}
                  onPress={() => projectScope.set([])}
                  style={{ paddingHorizontal: 8, paddingVertical: 4 }}
                >
                  <Text style={{ color: c().muted, fontSize: 13 }}>{t("sidebar.showAllProjects")}</Text>
                </Button>
              </View>
            ) : null}

            {sidebarDraftText().length > 0 ? (
              <View style={{ paddingHorizontal: 16 }}>
                <Button
                  testID="mobile-draft-row"
                  accessibilityLabel={t("mobile.draft")}
                  onPress={props.onOpenDraft}
                  activeStyle={{ opacity: 0.5 }}
                  style={{
                    minHeight: 56,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: c().accent,
                    backgroundColor: c().card,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                  }}
                >
                  <Icon src={squarePenIcon} size={18} tint={c().accent} style={{ flexShrink: 0 }} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ color: c().text, fontSize: 15, fontWeight: "500", numberOfLines: 1 }}>
                      {sidebarDraftText()}
                    </Text>
                    <Text style={{ color: c().muted, fontSize: 12, numberOfLines: 1 }}>
                      {`${t("mobile.draft")}  ·  ${sidebarDraftProjectLabel()}`}
                    </Text>
                  </View>
                  <Icon src={chevronRightIcon} size={15} tint={c().dim} />
                </Button>
              </View>
            ) : null}

            {noMachines() ? (
              <View style={{ paddingHorizontal: 16, paddingTop: 40, alignItems: "center", gap: 12 }}>
                <Text style={{ color: c().text, fontSize: 20, fontWeight: "600", textAlign: "center" }}>
                  {t("mobile.connectMachineTitle")}
                </Text>
                <Text style={{ color: c().muted, fontSize: 14, textAlign: "center", lineHeight: 20 }}>
                  {t("mobile.connectMachineBody")}
                </Text>
                <Button
                  accessibilityLabel={t("mobile.addMachine")}
                  onPress={props.onEnvironments}
                  style={{ marginTop: 6, minHeight: 44, paddingHorizontal: 20, borderRadius: 12, backgroundColor: c().accent, justifyContent: "center" }}
                >
                  <Text style={{ color: palette.onData, fontSize: 16, fontWeight: "600" }}>
                    {t("mobile.addMachine")}
                  </Text>
                </Button>
              </View>
            ) : null}

            {rows().it.pinned.length > 0 ? (
              <Section title={t("sidebar.pinned")} count={rows().it.pinned.length}>
                <View>
                  {rows().it.pinned.map((shell, index) => rows().row(shell, index === rows().it.pinned.length - 1))}
                </View>
              </Section>
            ) : null}

            {rows().it.working.length > 0 ? (
              <Section title={t("sidebar.working")} count={rows().it.working.length}>
                <View>
                  {rows().it.working.map((shell, index) => rows().row(shell, index === rows().it.working.length - 1))}
                </View>
              </Section>
            ) : null}

            {rows().it.active.length > 0 ? (
              <Section title={t("sidebar.active")} count={rows().it.active.length}>
                <View>
                  {rows().it.active.map((shell, index) => rows().row(shell, index === rows().it.active.length - 1))}
                </View>
              </Section>
            ) : null}

            {rows().it.settled.listed.length > 0 ? (
              <Section
                testID="mobile-settled-toggle"
                title={t("sidebar.settled")}
                count={rows().it.settled.listed.length + rows().it.settled.olderCount}
                collapsible={!searching()}
                expanded={settledExpanded()}
                onToggle={() => settledShelfOpen.set(!settledShelfOpen())}
                footer={
                  rows().it.settled.olderCount > 0
                    ? t("mobile.olderSettledFooter", { count: rows().it.settled.olderCount })
                    : undefined
                }
              >
                <View>
                  {rows().it.settled.listed.map((shell, index) => rows().row(shell, index === rows().it.settled.listed.length - 1))}
                </View>
              </Section>
            ) : null}

            {rows().it.archived.listed.length > 0 ? (
              <Section
                testID="mobile-archived-toggle"
                title={t("sidebar.archived")}
                count={rows().it.archived.listed.length + rows().it.archived.olderCount}
                collapsible={!searching()}
                expanded={archivedExpanded()}
                onToggle={() => archivedShelfOpen.set(!archivedShelfOpen())}
                footer={
                  rows().it.archived.olderCount > 0
                    ? t("mobile.olderArchivedFooter", { count: rows().it.archived.olderCount })
                    : undefined
                }
              >
                <View>
                  {rows().it.archived.listed.map((shell, index) => rows().row(shell, index === rows().it.archived.listed.length - 1))}
                </View>
              </Section>
            ) : null}

            {empty() && !noMachines() ? (
              <View style={{ paddingHorizontal: 16, paddingTop: 48, alignItems: "center", gap: 8 }}>
                <Text style={{ color: c().text, fontSize: 17, fontWeight: "500" }}>
                  {allShells().length === 0 ? t("mobile.noThreadsYet") : t("mobile.noMatchingThreads")}
                </Text>
                <Text style={{ color: c().muted, fontSize: 13, textAlign: "center" }}>
                  {allShells().length === 0 ? t("mobile.pressPlusHint") : t("mobile.clearSearchHint")}
                </Text>
              </View>
            ) : null}

            {environmentSessions().some((session) => session.status !== "live") && !noMachines() ? (
              <View style={{ paddingHorizontal: 16 }}>
                <Button
                  accessibilityLabel={t("mobile.manageMachines")}
                  onPress={props.onEnvironments}
                  style={{ minHeight: 44, borderRadius: 12, borderWidth: 1, borderColor: c().border, backgroundColor: c().card, justifyContent: "center", alignItems: "center" }}
                >
                  <Text style={{ color: c().failed, fontSize: 14 }}>
                    {environmentSessions().filter((session) => session.status !== "live").map((session) => session.error || session.label).join(" · ")}
                  </Text>
                </Button>
              </View>
            ) : null}

            {environmentSessions().length > 0 ? (
              <View style={{ paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1 }} />
                <Button accessibilityLabel={t("mobile.machines")} onPress={props.onEnvironments} style={{ minHeight: 32, justifyContent: "center" }}>
                  <Text style={{ color: c().accent, fontSize: 13 }}>
                    {t("mobile.machinesCount", { count: environmentSessions().length })}
                  </Text>
                </Button>
              </View>
            ) : null}
          </View>
        </Scroll>
      </View>
    </Page>
  );
}
