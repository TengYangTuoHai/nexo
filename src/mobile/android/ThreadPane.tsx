/**
 * Android Material 3 conversation pane.
 *
 * Used both as a pushed page on phones (with a back arrow) and as the right
 * detail pane on tablets (with a toggle button to expand the thread list when
 * collapsed).
 */

import { Text, View, keyboardFrame, safeAreaInsets } from "nsh";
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
import { m3 } from "../../theme";
import { M3EmptyState, M3IconButton, M3TopAppBar } from "./ui";
import gitBranchIcon from "../../../assets/icons/git-branch.svg";
import infoIcon from "../../../assets/icons/info.svg";
import messageSquareIcon from "../../../assets/icons/message-square.svg";
import sidebarIcon from "../../../assets/icons/sidebar.svg";
import terminalIcon from "../../../assets/icons/terminal.svg";

/** Synthetic route id for an unsent new-thread draft. */
export const ANDROID_DRAFT_ROUTE = "__draft__";

export function AndroidThreadPane(props: {
  id: string;
  tablet?: boolean;
  sidebarCollapsed?: boolean;
  onExpandSidebar?: () => void;
  onBack?: () => void;
  onDetails: () => void;
  onChanges: () => void;
  onJobs: () => void;
}) {
  const insets = safeAreaInsets();
  const isDraft = () => props.id === ANDROID_DRAFT_ROUTE;
  const shell = () => (isDraft() ? null : projectedShell(props.id));
  const jobsCount = () => (isDraft() ? 0 : backgroundJobs().length);

  const subtitle = () => {
    const value = shell();
    if (value === null) return draftProjectLabel();
    const parts: string[] = [projectName(value.project)];
    if (value.branch !== null && value.branch !== "") parts.push(value.branch);
    return parts.join(" · ");
  };

  const handleBack = () => {
    if (!isDraft()) dismissThread(props.id);
    props.onBack?.();
  };

  return (
    <View testID="thread-page" style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}>
      <M3TopAppBar
        testID="thread-page-header"
        title={isDraft() ? t("sidebar.newThread") : (shell()?.title ?? t("mobile.thread"))}
        subtitle={subtitle()}
        divider
        leading={
          props.tablet && props.sidebarCollapsed && props.onExpandSidebar !== undefined ? (
            <M3IconButton
              testID="expand-sidebar"
              label={t("mobile.toggleThreadList")}
              icon={sidebarIcon}
              onPress={props.onExpandSidebar}
            />
          ) : undefined
        }
        onBack={!props.tablet && props.onBack !== undefined ? handleBack : undefined}
        actions={
          isDraft() ? undefined : (
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              {jobsCount() > 0 ? (
                <M3IconButton
                  testID="thread-jobs"
                  label={t("jobs.toggle", { count: jobsCount() })}
                  icon={terminalIcon}
                  badge={jobsCount()}
                  onPress={props.onJobs}
                />
              ) : null}
              <M3IconButton
                testID="thread-changes"
                label={t("changes.title")}
                icon={gitBranchIcon}
                onPress={props.onChanges}
              />
              <M3IconButton
                testID="thread-details"
                label={t("header.threadDetails")}
                icon={infoIcon}
                onPress={props.onDetails}
              />
            </View>
          )
        }
      />

      <View style={{ flex: 1, minHeight: 0, position: "relative" }}>
        {isDraft() ? (
          <View style={{ flex: 1, minHeight: 0, justifyContent: "center", alignItems: "center", paddingHorizontal: 28, gap: 8 }}>
            <Text
              style={{
                color: m3.onSurface,
                fontSize: 22,
                fontWeight: "500",
                textAlign: "center",
                lineHeight: 28,
              }}
            >
              {t("app.headline", { project: draftProjectLabel() })}
            </Text>
          </View>
        ) : (
          <If when={activeThreadId() === props.id}>
            <Transcript compact />
          </If>
        )}
        <View
          style={{
            paddingHorizontal: 12,
            paddingTop: 4,
            paddingBottom: Math.max(insets().bottom + 14, keyboardFrame().height > 0 ? keyboardFrame().height + 8 : 16),
          }}
        >
          {!isDraft() ? <SubagentDock /> : null}
          {!isDraft() ? <TodoPanel /> : null}
          {!isDraft() ? <QueuedRuns /> : null}
          <Composer autoFocus={isDraft()} />
        </View>
        <SendFlightLayer />
      </View>
    </View>
  );
}

/** Calm Material 3 placeholder shown in the tablet right pane when no thread is open. */
export function AndroidTabletEmptyDetail(props: {
  sidebarCollapsed: boolean;
  hasMachines: boolean;
  onExpandSidebar: () => void;
  onNewThread: () => void;
  onMachines: () => void;
}) {
  return (
    <View testID="tablet-empty-detail" style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}>
      <M3TopAppBar
        title=""
        leading={
          props.sidebarCollapsed ? (
            <M3IconButton
              testID="expand-sidebar"
              label={t("mobile.toggleThreadList")}
              icon={sidebarIcon}
              onPress={props.onExpandSidebar}
            />
          ) : undefined
        }
      />
      <M3EmptyState
        icon={messageSquareIcon}
        title={t("mobile.selectThreadTitle")}
        body={t("mobile.selectThreadBody")}
        actionTitle={props.hasMachines ? t("sidebar.newThread") : t("mobile.addMachine")}
        actionVariant={props.hasMachines ? "tonal" : "filled"}
        onAction={props.hasMachines ? props.onNewThread : props.onMachines}
      />
    </View>
  );
}
