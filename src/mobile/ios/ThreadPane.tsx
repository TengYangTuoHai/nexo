/**
 * Native iOS / iPadOS conversation view.
 *
 * - `IosThreadPage`: full-screen `<NavPage>` pushed onto the root `NavStack` on
 *   iPhone / narrow Split View, using UIKit's real navigation bar, SF Symbol
 *   bar items, and interactive edge swipe-back.
 * - `IosThreadSplitPane` / `IosEmptySplitPane`: right-hand detail column of the
 *   iPad landscape split layout (`>= 840pt`) with an airy Apple iPadOS header
 *   and collapsible sidebar toggle.
 */

import { Text, View, keyboardFrame, safeAreaInsets } from "nsh";
import type { HeaderItem } from "nsh";
import { t } from "nsh/i18n";
import { activeThreadId } from "../../threads";
import { projectedShell } from "../../daemonProjection";
import {
  backgroundJobs,
  dismissThread,
  draftProjectLabel,
  projectName,
} from "../../appModel";
import { Composer } from "../../composerView";
import { QueuedRuns } from "../../queuedRuns";
import { SubagentDock } from "../../subagentDock";
import { TodoPanel } from "../../todoPanel";
import { Transcript } from "../../transcript";
import { SendFlightLayer } from "../../sendFlightLayer";
import { IosEmptyState, IosHeaderButton, IosPage, c } from "./ui";
import infoIcon from "../../../assets/icons/info.svg";
import messageSquareIcon from "../../../assets/icons/message-square.svg";
import sidebarIcon from "../../../assets/icons/sidebar.svg";
import panelRightIcon from "../../../assets/icons/panel-right.svg";
import terminalIcon from "../../../assets/icons/terminal.svg";

/** Synthetic route id for an unsent new-thread draft on iOS. */
export const IOS_DRAFT_ROUTE = "__draft__";

function IosThreadBody(props: { id: string; showSubtitle?: boolean }) {
  const insets = safeAreaInsets();
  const isDraft = () => props.id === IOS_DRAFT_ROUTE;
  const shell = () => (isDraft() ? null : projectedShell(props.id));

  const subtitle = () => {
    const value = shell();
    if (value === null) return draftProjectLabel();
    const parts: string[] = [projectName(value.project)];
    if (value.branch !== null && value.branch !== "") parts.push(value.branch);
    return parts.join(" · ");
  };

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: c().background, position: "relative" }}>
      {props.showSubtitle !== false && subtitle() !== "" ? (
        <View
          style={{
            paddingHorizontal: 16,
            paddingBottom: 6,
            borderBottomWidth: 0.5,
            borderBottomColor: c().separator,
            backgroundColor: c().background,
            alignItems: "center",
          }}
        >
          <Text style={{ color: c().muted, fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis" }}>
            {subtitle()}
          </Text>
        </View>
      ) : null}

      <If when={isDraft()}>
        <View style={{ flex: 1, minHeight: 0, justifyContent: "center", alignItems: "center", paddingHorizontal: 24, gap: 8 }}>
          <Text style={{ color: c().text, fontSize: 22, fontWeight: "600", textAlign: "center", lineHeight: 28 }}>
            {t("app.headline", { project: draftProjectLabel() })}
          </Text>
        </View>
      </If>

      <If when={!isDraft()}>
        <If when={activeThreadId() === props.id}>
          <Transcript compact />
        </If>
      </If>

      <View
        style={{
          paddingHorizontal: 12,
          paddingTop: 2,
          paddingBottom: Math.max(insets().bottom + 6, keyboardFrame().height > 0 ? keyboardFrame().height + 6 : 10),
        }}
      >
        <If when={!isDraft()}>
          <SubagentDock />
          <TodoPanel />
          <QueuedRuns />
        </If>
        <Composer autoFocus={isDraft()} />
      </View>
      <SendFlightLayer />
    </View>
  );
}

/** iPhone / narrow-window conversation `<NavPage>`. */
export function IosThreadPage(props: {
  id: string;
  onBack?: () => void;
  onDetails: () => void;
  onChanges: () => void;
  onJobs: () => void;
}) {
  const isDraft = () => props.id === IOS_DRAFT_ROUTE;
  const shell = () => (isDraft() ? null : projectedShell(props.id));
  const jobsCount = () => (isDraft() ? 0 : backgroundJobs().length);

  const iosRightItems = (): HeaderItem[] | undefined => {
    if (isDraft()) return undefined;
    const items: HeaderItem[] = [
      { key: "thread-details", symbol: "info.circle", label: t("header.threadDetails"), onPress: props.onDetails },
      { key: "thread-changes", symbol: "doc.text.magnifyingglass", label: t("changes.title"), onPress: props.onChanges },
    ];
    if (jobsCount() > 0) {
      items.push({
        key: "thread-jobs",
        symbol: "terminal",
        badge: `${jobsCount()}`,
        label: t("jobs.toggle", { count: jobsCount() }),
        onPress: props.onJobs,
      });
    }
    return items;
  };

  return (
    <IosPage
      testID="thread-page"
      title={isDraft() ? t("sidebar.newThread") : (shell()?.title ?? t("mobile.thread"))}
      backTitle={t("mobile.threads")}
      backgroundColor={c().background}
      onDismiss={() => {
        if (!isDraft()) dismissThread(props.id);
        props.onBack?.();
      }}
      iosRightItems={iosRightItems()}
      right={
        isDraft() ? undefined : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            {jobsCount() > 0 ? (
              <IosHeaderButton
                testID="thread-jobs"
                label={t("jobs.toggle", { count: jobsCount() })}
                onPress={props.onJobs}
                icon={terminalIcon}
                badge={jobsCount()}
              />
            ) : null}
            <IosHeaderButton
              testID="thread-changes"
              label={t("changes.title")}
              onPress={props.onChanges}
              icon={panelRightIcon}
            />
            <IosHeaderButton
              testID="thread-details"
              label={t("header.threadDetails")}
              onPress={props.onDetails}
              icon={infoIcon}
            />
          </View>
        )
      }
    >
      <IosThreadBody id={props.id} />
    </IosPage>
  );
}

/** iPadOS detail column when a thread or draft is open. */
export function IosThreadSplitPane(props: {
  id: string;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onDetails: () => void;
  onChanges: () => void;
  onJobs: () => void;
}) {
  const insets = safeAreaInsets();
  const isDraft = () => props.id === IOS_DRAFT_ROUTE;
  const shell = () => (isDraft() ? null : projectedShell(props.id));
  const jobsCount = () => (isDraft() ? 0 : backgroundJobs().length);

  const subtitle = () => {
    const value = shell();
    if (value === null) return draftProjectLabel();
    const parts: string[] = [projectName(value.project)];
    if (value.branch !== null && value.branch !== "") parts.push(value.branch);
    return parts.join(" · ");
  };

  return (
    <View testID="tablet-detail-pane" style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: c().background }}>
      <View
        style={{
          paddingTop: insets().top + 4,
          paddingHorizontal: 10,
          paddingBottom: 6,
          minHeight: 52,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          borderBottomWidth: 0.5,
          borderBottomColor: c().separator,
          backgroundColor: c().background,
        }}
      >
        <IosHeaderButton
          testID={props.sidebarCollapsed ? "expand-sidebar" : "collapse-sidebar"}
          label={props.sidebarCollapsed ? t("sidebar.show") : t("sidebar.hide")}
          icon={sidebarIcon}
          onPress={props.onToggleSidebar}
        />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text
            style={{
              color: c().text,
              fontSize: 17,
              fontWeight: "600",
              lineHeight: 22,
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {isDraft() ? t("sidebar.newThread") : (shell()?.title ?? t("mobile.thread"))}
          </Text>
          {subtitle() !== "" ? (
            <Text style={{ color: c().muted, fontSize: 12, lineHeight: 16, numberOfLines: 1, textOverflow: "ellipsis" }}>
              {subtitle()}
            </Text>
          ) : null}
        </View>
        <If when={!isDraft()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 0, flexShrink: 0 }}>
            <If when={jobsCount() > 0}>
              <IosHeaderButton
                testID="thread-jobs"
                label={t("jobs.toggle", { count: jobsCount() })}
                onPress={props.onJobs}
                icon={terminalIcon}
                badge={jobsCount()}
              />
            </If>
            <IosHeaderButton
              testID="thread-changes"
              label={t("changes.title")}
              onPress={props.onChanges}
              icon={panelRightIcon}
            />
            <IosHeaderButton
              testID="thread-details"
              label={t("header.threadDetails")}
              onPress={props.onDetails}
              icon={infoIcon}
            />
          </View>
        </If>
      </View>

      <IosThreadBody id={props.id} showSubtitle={false} />
    </View>
  );
}

/** Calm iPadOS detail placeholder when no thread is selected yet. */
export function IosEmptySplitPane(props: {
  hasMachines: boolean;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onNewThread: () => void;
  onMachines: () => void;
}) {
  const insets = safeAreaInsets();
  return (
    <View testID="tablet-detail-pane" style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: c().background }}>
      <View
        style={{
          paddingTop: insets().top + 4,
          paddingHorizontal: 10,
          minHeight: 48,
          flexDirection: "row",
          alignItems: "center",
        }}
      >
        <IosHeaderButton
          testID={props.sidebarCollapsed ? "expand-sidebar" : "collapse-sidebar"}
          label={props.sidebarCollapsed ? t("sidebar.show") : t("sidebar.hide")}
          icon={sidebarIcon}
          onPress={props.onToggleSidebar}
        />
      </View>
      <IosEmptyState
        testID="tablet-empty-detail"
        icon={messageSquareIcon}
        title={t("mobile.selectThreadTitle")}
        body={t("mobile.selectThreadBody")}
        actionTitle={props.hasMachines ? t("sidebar.newThread") : t("mobile.addMachine")}
        actionPrimary={!props.hasMachines}
        onAction={props.hasMachines ? props.onNewThread : props.onMachines}
      />
    </View>
  );
}
