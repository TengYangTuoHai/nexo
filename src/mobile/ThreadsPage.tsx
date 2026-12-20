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
import type { JSX } from "nsh";
import { Button, Input } from "nsh/base";
import { t } from "nsh/i18n";
import type { ThreadShell } from "../threads";
import { lastActivityMs, sidebarRunStatus } from "../threads";
import { sidebarThreads } from "../sidebar";
import { environmentReady, environmentSession, environmentSessions } from "../environments";
import {
  allShells,
  environmentLabel,
  expandedProjectScope,
  loadMoreThreadsNearEnd,
  loadingThreads,
  now,
  openThread,
  projectGroupLabels,
  projectName,
  projects,
  relativeTime,
  search,
  sidebarEnvironmentLabels,
} from "../appModel";
import { projectMark } from "../projectIdentity";
import { palette } from "../theme";
import { Page } from "./components";
import { Icon } from "../ui";
import chevronRightIcon from "../../assets/icons/chevron-right.svg";
import searchIcon from "../../assets/icons/search.svg";
import xIcon from "../../assets/icons/x.svg";
import { c } from "./components";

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
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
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
      {tone() === "input" ? (
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c().accent }} />
      ) : tone() === "working" ? (
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c().working }} />
      ) : tone() === "waiting" ? (
        <View style={{ width: 7, height: 7, borderRadius: 4, borderWidth: 1.5, borderColor: c().muted }} />
      ) : null}
    </View>
  );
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
  );
}

function Section(props: { title: string; count: number; children: JSX.Element; footer?: string }) {
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingTop: 10 }}>
        <Text style={{ color: c().muted, fontSize: 13, fontWeight: "600", letterSpacing: 0.4 }}>{`${props.title.toUpperCase()}  ${props.count}`}</Text>
      </View>
      <View style={{ backgroundColor: c().card, borderTopWidth: 1, borderBottomWidth: 1, borderColor: c().border, overflow: "hidden" }}>
        {props.children}
      </View>
      {props.footer ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Text style={{ color: c().dim, fontSize: 12 }}>{props.footer}</Text>
        </View>
      ) : null}
    </View>
  );
}

export function ThreadsPage(props: { onNewThread: () => void; onEnvironments: () => void; onSearchMessages: () => void }) {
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

  return (
    <Page
      title="Threads"
      large={true}
      leftSymbol="server.rack"
      left={<HeaderSlot testID="open-machines" onPress={props.onEnvironments} label="Machines" />}
      rightSymbol="square.and.pencil"
      right={<HeaderSlot testID="new-thread" onPress={props.onNewThread} label="New thread" />}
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
                <Button testID="open-message-search" accessibilityLabel={t("messageSearch.title")} onPress={props.onSearchMessages} style={{ minWidth: 28, minHeight: 36, alignItems: "center", justifyContent: "center" }}>
                  <Icon src={searchIcon} size={20} tint={c().dim} />
                </Button>
                <Input
                  testID="thread-search"
                  value={search()}
                  onChange={(event) => search.set(event.value)}
                  placeholder="Search"
                  autoCorrect={false}
                  style={{ flex: 1, height: 36, color: c().text, placeholderColor: c().dim, fontSize: 16, backgroundColor: "transparent", borderWidth: 0, padding: 0 }}
                />
                {search().length > 0 ? (
                  <Button accessibilityLabel="Clear search" onPress={() => search.set("")} style={{ padding: 4 }}>
                    <Icon src={xIcon} size={15} tint={c().dim} />
                  </Button>
                ) : null}
              </View>
            </View>

            {noMachines() ? (
              <View style={{ paddingHorizontal: 16, paddingTop: 40, alignItems: "center", gap: 12 }}>
                <Text style={{ color: c().text, fontSize: 20, fontWeight: "600", textAlign: "center" }}>Connect a machine</Text>
                <Text style={{ color: c().muted, fontSize: 14, textAlign: "center", lineHeight: 20 }}>
                  Nexo runs the work on your own machines. Connect directly over LAN or SSH — this phone does not run an agent itself.
                </Text>
                <Button
                  accessibilityLabel="Add a machine"
                  onPress={props.onEnvironments}
                  style={{ marginTop: 6, minHeight: 44, paddingHorizontal: 20, borderRadius: 12, backgroundColor: c().accent, justifyContent: "center" }}
                >
                  <Text style={{ color: palette.onData, fontSize: 16, fontWeight: "600" }}>Add a machine</Text>
                </Button>
              </View>
            ) : null}

            {rows().it.pinned.length > 0 ? (
              <Section title="Pinned" count={rows().it.pinned.length}>
                <View>
                  {rows().it.pinned.map((shell, index) => rows().row(shell, index === rows().it.pinned.length - 1))}
                </View>
              </Section>
            ) : null}

            {rows().it.working.length > 0 ? (
              <Section title="Working" count={rows().it.working.length}>
                <View>
                  {rows().it.working.map((shell, index) => rows().row(shell, index === rows().it.working.length - 1))}
                </View>
              </Section>
            ) : null}

            {rows().it.active.length > 0 ? (
              <Section title="Active" count={rows().it.active.length}>
                <View>
                  {rows().it.active.map((shell, index) => rows().row(shell, index === rows().it.active.length - 1))}
                </View>
              </Section>
            ) : null}

            {rows().it.settled.listed.length > 0 ? (
              <Section
                title="Settled"
                count={rows().it.settled.listed.length + rows().it.settled.olderCount}
                footer={
                  rows().it.settled.olderCount > 0 ? `${rows().it.settled.olderCount} older settled threads live on the machine.` : undefined
                }
              >
                <View>
                  {rows().it.settled.listed.map((shell, index) => rows().row(shell, index === rows().it.settled.listed.length - 1))}
                </View>
              </Section>
            ) : null}

            {rows().it.archived.listed.length > 0 ? (
              <Section title="Archived" count={rows().it.archived.listed.length + rows().it.archived.olderCount}>
                <View>
                  {rows().it.archived.listed.map((shell, index) => rows().row(shell, index === rows().it.archived.listed.length - 1))}
                </View>
              </Section>
            ) : null}

            {empty() && !noMachines() ? (
              <View style={{ paddingHorizontal: 16, paddingTop: 48, alignItems: "center", gap: 8 }}>
                <Text style={{ color: c().text, fontSize: 17, fontWeight: "500" }}>
                  {allShells().length === 0 ? "No threads yet" : "No threads match the search"}
                </Text>
                <Text style={{ color: c().muted, fontSize: 13, textAlign: "center" }}>
                  {allShells().length === 0 ? "Press + to start one on a project." : "Clear the search to see the rest."}
                </Text>
              </View>
            ) : null}

            {environmentSessions().some((session) => session.status !== "live") && !noMachines() ? (
              <View style={{ paddingHorizontal: 16 }}>
                <Button
                  accessibilityLabel="Manage machines"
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
                <Button accessibilityLabel="Machines" onPress={props.onEnvironments} style={{ minHeight: 32, justifyContent: "center" }}>
                  <Text style={{ color: c().accent, fontSize: 13 }}>Machines ({environmentSessions().length})</Text>
                </Button>
              </View>
            ) : null}
          </View>
        </Scroll>
      </View>
    </Page>
  );
}

/** A header slot the system draws, with a press target under it. */
function HeaderSlot(props: { label: string; onPress: () => void; testID?: string }) {
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label}
      role="button"
      focusable
      onPress={props.onPress}
      activeStyle={{ opacity: 0.4 }}
      style={{ width: 44, height: 44 }}
    />
  );
}
