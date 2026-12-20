/**
 * The phone's conversation: one thread's (or new draft's) message area with its
 * queued runs and composer, plus the details/actions sheet.
 *
 * The composer sits at the bottom above the keyboard, where the system puts it.
 */

import { View, Text, safeAreaInsets, keyboardFrame, signal } from "nsh";
import type { HeaderItem } from "nsh";
import { AlertDialog } from "nsh/base";
import { t } from "nsh/i18n";
import { activeThreadId } from "../threads";
import { isSettled, projectedShell, projectedUsage } from "../daemonProjection";
import {
  backgroundJobs,
  changeThreadState,
  confirmDeleteThread,
  dismissThread,
  draftProjectLabel,
  environmentLabel,
  forkThread,
  openThread,
  projectName,
  runThreadCommand,
  settle,
  threadLoading,
} from "../appModel";
import { thinkingLevelLabel } from "../modelCatalog";
import { Composer } from "../composerView";
import { QueuedRuns } from "../queuedRuns";
import { Transcript } from "../transcript";
import { WorkspaceChangesPanel } from "../workspaceChangesPanel";
import { ProjectScriptsPanel } from "../projectScriptsPanel";
import {
  ButtonText,
  ChoiceRow,
  Form,
  HeaderButton,
  InfoRow,
  LinkRow,
  Page,
  Rule,
  Section,
  SheetScreen,
  c,
} from "./components";
import infoIcon from "../../assets/icons/info.svg";
import panelRightIcon from "../../assets/icons/panel-right.svg";
import terminalIcon from "../../assets/icons/terminal.svg";

/** The synthetic route name used for a new unsent draft thread in the mobile stack. */
export const DRAFT_ROUTE = "__draft__";

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return `${tokens}`;
}

export function ThreadPage(props: {
  id: string;
  onBack: () => void;
  onDetails: () => void;
  onChanges: () => void;
  onJobs: () => void;
}) {
  const insets = safeAreaInsets();
  const isDraft = () => props.id === DRAFT_ROUTE;
  const shell = () => (isDraft() ? null : projectedShell(props.id));
  const jobsCount = () => (isDraft() ? 0 : backgroundJobs().length);

  const subtitle = () => {
    const value = shell();
    if (value === null) return draftProjectLabel();
    const parts: string[] = [projectName(value.project)];
    if (value.branch !== null && value.branch !== "") parts.push(value.branch);
    return parts.join(" · ");
  };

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
        title: `${jobsCount()}`,
        label: t("jobs.toggle", { count: jobsCount() }),
        onPress: props.onJobs,
      });
    }
    return items;
  };

  return (
    <Page
      testID="thread-page"
      title={isDraft() ? t("sidebar.newThread") : (shell()?.title ?? t("mobile.thread"))}
      subtitle={subtitle()}
      backTitle={t("mobile.threads")}
      onBack={() => {
        if (!isDraft()) dismissThread(props.id);
        props.onBack();
      }}
      onDismiss={() => {
        if (!isDraft()) dismissThread(props.id);
        props.onBack();
      }}
      iosRightItems={iosRightItems()}
      right={
        isDraft() ? undefined : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            {jobsCount() > 0 ? (
              <HeaderButton
                testID="thread-jobs"
                label={t("jobs.toggle", { count: jobsCount() })}
                onPress={props.onJobs}
                icon={terminalIcon}
                badge={jobsCount()}
              />
            ) : null}
            <HeaderButton
              testID="thread-changes"
              label={t("changes.title")}
              onPress={props.onChanges}
              icon={panelRightIcon}
            />
            <HeaderButton
              testID="thread-details"
              label={t("header.threadDetails")}
              onPress={props.onDetails}
              icon={infoIcon}
            />
          </View>
        )
      }
      rightSymbol={isDraft() ? undefined : "info.circle"}
    >
      <View style={{ flex: 1, minHeight: 0 }}>
        {isDraft() ? (
          <View style={{ flex: 1, minHeight: 0, justifyContent: "center", alignItems: "center", paddingHorizontal: 24, gap: 8 }}>
            <Text style={{ color: c().text, fontSize: 22, fontWeight: "600", textAlign: "center", lineHeight: 28 }}>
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
            paddingHorizontal: 10,
            paddingTop: 2,
            paddingBottom: Math.max(insets().bottom, keyboardFrame().height > 0 ? keyboardFrame().height + 6 : 10),
          }}
        >
          {!isDraft() ? <QueuedRuns /> : null}
          <Composer autoFocus={isDraft()} />
        </View>
      </View>
    </Page>
  );
}

/** The thread details & actions sheet: metadata, usage, workspace tools (diff,
 * git delivery, project scripts, background tasks) and thread actions (rename,
 * pin, settle, archive, fork, delete). */
export function ThreadDetailsSheet(props: {
  id: string;
  initialPanel?: "changes" | "scripts" | null;
  onOpenJobs: () => void;
  close: () => void;
}) {
  const panel = signal<"changes" | "scripts" | null>(props.initialPanel ?? null);
  const shell = () => projectedShell(props.id);
  const usage = () => (props.id === "" || threadLoading() ? null : projectedUsage(props.id));

  const contextLabel = () => {
    const report = usage();
    const used = report?.contextUsed ?? null;
    const size = report?.contextSize ?? null;
    if (used !== null && size !== null) return `${formatTokens(used)} / ${formatTokens(size)}`;
    if (used !== null) return formatTokens(used);
    if (size !== null) return t("usage.of", { size: formatTokens(size) });
    return t("usage.notReported");
  };

  const tokenLabel = () => {
    const report = usage();
    if (report === null) return t("usage.notReported");
    const parts: string[] = [];
    if (report.inputTokens !== null && report.inputTokens !== undefined)
      parts.push(t("usage.input", { tokens: formatTokens(report.inputTokens) }));
    if (report.outputTokens !== null && report.outputTokens !== undefined)
      parts.push(t("usage.output", { tokens: formatTokens(report.outputTokens) }));
    if (report.cacheReadTokens !== null && report.cacheReadTokens !== undefined && report.cacheReadTokens > 0)
      parts.push(t("usage.cached", { tokens: formatTokens(report.cacheReadTokens) }));
    return parts.length === 0 ? t("usage.notReported") : parts.join(" · ");
  };

  const renameThread = async () => {
    const value = shell();
    if (value === null) return;
    const result = await AlertDialog.show({
      title: t("threadMenu.rename"),
      input: {
        defaultValue: value.title,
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
    if (result.action === "save" && next !== "" && next !== value.title) {
      runThreadCommand(value.id, "threads.rename", (daemon) => daemon.renameThread(value.id, next));
    }
  };

  const deleteThread = async () => {
    const value = shell();
    if (value === null) return;
    const result = await AlertDialog.show({
      title: t("dialogs.deleteThread.title", { title: value.title }),
      description: t("dialogs.deleteThread.body"),
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t("common.delete"), role: "destructive", id: "delete" },
      ],
    });
    if (result.action === "delete") {
      props.close();
      confirmDeleteThread(value.id);
    }
  };

  const sheetTitle = () => {
    if (panel() === "changes") return t("changes.title");
    if (panel() === "scripts") return t("scripts.title");
    return t("header.threadDetails");
  };

  const goBack = () => {
    if (props.initialPanel !== undefined && props.initialPanel !== null && panel() === props.initialPanel) {
      props.close();
      return;
    }
    panel.set(null);
  };

  const hasSubpage = () => panel() !== null;
  const subpageCanGoBack = () => hasSubpage() && props.initialPanel !== panel();

  return (
    <SheetScreen
      testID="thread-details-sheet"
      title={sheetTitle()}
      left={subpageCanGoBack() ? <ButtonText title={t("mobile.back")} action={goBack} testID="details-back" /> : null}
      right={(close) => <ButtonText title={t("mobile.done")} action={close} />}
      close={props.close}
      onBack={subpageCanGoBack() ? goBack : undefined}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      {panel() === "changes" ? (
        <WorkspaceChangesPanel threadId={props.id} />
      ) : panel() === "scripts" ? (
        <ProjectScriptsPanel threadId={props.id} />
      ) : (
        <Form>
          <Section title={t("mobile.details.tools")}>
            <LinkRow
              testID="mobile-workspace-changes"
              title={t("changes.title")}
              action={() => panel.set("changes")}
            />
            <Rule />
            <LinkRow
              testID="mobile-project-scripts"
              title={t("scripts.title")}
              action={() => panel.set("scripts")}
            />
            {backgroundJobs().length > 0 ? (
              <View>
                <Rule />
                <LinkRow
                  testID="mobile-background-jobs"
                  title={t("jobs.title")}
                  value={`${backgroundJobs().length}`}
                  action={props.onOpenJobs}
                />
              </View>
            ) : null}
          </Section>

          {shell() !== null ? (
            <Section title={t("mobile.details.info")}>
              <InfoRow title={t("mobile.details.project")} value={projectName(shell()!.project)} />
              <Rule />
              <InfoRow title={t("mobile.details.environment")} value={environmentLabel(shell()!.environmentId)} />
              <Rule />
              <InfoRow title={t("mobile.details.branch")} value={shell()!.branch ?? "—"} mono />
              {shell()!.worktreePath !== null ? (
                <View>
                  <Rule />
                  <InfoRow title={t("mobile.details.worktree")} value={shell()!.worktreePath ?? ""} mono />
                </View>
              ) : null}
              <Rule />
              <InfoRow title={t("mobile.details.model")} value={shell()!.model?.name ?? "—"} />
              <Rule />
              <InfoRow
                title={t("mobile.details.thinking")}
                value={shell()!.thinkingLevel ? thinkingLevelLabel(shell()!.thinkingLevel!) : "—"}
              />
              {shell()!.sessionId !== null ? (
                <View>
                  <Rule />
                  <InfoRow title={t("mobile.details.session")} value={shell()!.sessionId ?? "—"} mono />
                </View>
              ) : null}
            </Section>
          ) : null}

          {usage() !== null ? (
            <Section title={t("mobile.details.usage")}>
              <InfoRow title={t("usage.context")} value={contextLabel()} />
              <Rule />
              <InfoRow title={t("usage.tokens")} value={tokenLabel()} />
            </Section>
          ) : null}

          {shell() !== null ? (
            <Section title={t("mobile.details.actions")}>
              <ChoiceRow
                testID="mobile-thread-rename"
                title={t("threadMenu.rename")}
                onPress={() => void renameThread()}
              />
              <Rule />
              <ChoiceRow
                testID="mobile-thread-pin"
                title={shell()!.pinnedAt !== null ? t("threadMenu.unpin") : t("threadMenu.pin")}
                onPress={() => changeThreadState(shell()!.id, shell()!.pinnedAt !== null ? "unpin" : "pin")}
              />
              <Rule />
              <ChoiceRow
                testID="mobile-thread-settle"
                title={isSettled(shell()!) ? t("threadMenu.unsettle") : t("threadMenu.settle")}
                onPress={() => settle(shell()!.id, !isSettled(shell()!))}
              />
              <Rule />
              <ChoiceRow
                testID="mobile-thread-archive"
                title={shell()!.archivedAt !== null ? t("threadMenu.unarchive") : t("threadMenu.archive")}
                onPress={() => changeThreadState(shell()!.id, shell()!.archivedAt !== null ? "unarchive" : "archive")}
              />
              <Rule />
              <ChoiceRow
                testID="mobile-thread-fork"
                title={t("threadMenu.fork")}
                onPress={() => {
                  props.close();
                  forkThread(shell()!.id);
                }}
              />
              <Rule />
              <ChoiceRow
                testID="mobile-thread-delete"
                title={t("threadMenu.delete")}
                danger
                onPress={() => void deleteThread()}
              />
            </Section>
          ) : null}
        </Form>
      )}
    </SheetScreen>
  );
}

/** Opens a thread the list named, from the shell. Kept here so a deep link and a
 * row press take one path. */
export function openFromShell(id: string) {
  openThread(id);
}
