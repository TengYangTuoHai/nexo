/** Native iOS `pageSheet` contextual modals: Project Filter, Background Jobs,
 * and Thread Details. */

import { Scroll, Text, View } from "nsh";
import { AlertDialog, Button, Input } from "nsh/base";
import { t } from "nsh/i18n";
import { canForkConversation } from "../../agentKinds";
import type { Job } from "../../protocol";
import { compactTokens } from "../../composerStats";
import { isSettled, projectedShell, projectedUsage } from "../../daemonProjection";
import { archiveActionAllowed, isThreadWorking } from "../../threads";
import {
  backgroundJobs,
  changeThreadState,
  confirmDeleteThread,
  environmentLabel,
  expandedJob,
  forkThread,
  jobInputs,
  jobLogBusy,
  jobLogs,
  killBackgroundJob,
  now,
  projectName,
  projectScope,
  runThreadCommand,
  sendJobInput,
  setJobInput,
  settle,
  threadLoading,
  toggleJobLog,
} from "../../appModel";
import { mobileProjectGroups, mobileSelectedGroups } from "../connected";
import { thinkingLevelLabel } from "../../modelCatalog";
import { palette } from "../../theme";
import { WorkingSpinner } from "../../ui";
import {
  IosButton,
  IosChoiceRow,
  IosForm,
  IosInfoRow,
  IosLabel,
  IosLinkRow,
  IosRule,
  IosSection,
  IosSheet,
  c,
} from "./ui";

export function IosProjectFilterSheet(props: { close: () => void }) {
  const chosenIds = () => mobileSelectedGroups().map((group) => group.id);
  return (
    <IosSheet
      testID="project-filter-sheet"
      title={t("dialogs.projectPanel.filter")}
      close={props.close}
      detents={["medium", "large"]}
      defaultDetent="medium"
    >
      <IosForm>
        <IosSection>
          <IosChoiceRow
            testID="project-filter-all"
            title={t("dialogs.projectPanel.all")}
            selected={chosenIds().length === 0}
            onPress={() => {
              projectScope.set([]);
              props.close();
            }}
          />
          <Each of={mobileProjectGroups()} key={(group) => group.id}>
            {(group) => (
              <View>
                <IosRule />
                <IosChoiceRow
                  testID={`project-filter-${group().id}`}
                  title={group().label}
                  detail={environmentLabel(group().representative.environmentId)}
                  selected={chosenIds().includes(group().id)}
                  onPress={() => {
                    projectScope.set([group().representative.id]);
                    props.close();
                  }}
                />
              </View>
            )}
          </Each>
        </IosSection>
      </IosForm>
    </IosSheet>
  );
}

export function IosBackgroundJobsSheet(props: { close: () => void }) {
  const jobs = () => backgroundJobs();
  return (
    <IosSheet
      testID="background-jobs-sheet"
      title={t("jobs.title")}
      close={props.close}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      <IosForm>
        <IosSection title={t("jobs.toggle", { count: jobs().length })}>
          {jobs().length === 0 ? (
            <View style={{ padding: 16 }}>
              <IosLabel size={14} tone="muted">
                {t("jobs.nothing")}
              </IosLabel>
            </View>
          ) : (
            <Each of={jobs()} key={(job) => job.id}>
              {(job, index) => (
                <View>
                  {index() === 0 ? null : <IosRule />}
                  <IosJobRow job={job} />
                </View>
              )}
            </Each>
          )}
        </IosSection>
      </IosForm>
    </IosSheet>
  );
}

function IosJobRow(props: { job: () => Job }) {
  const open = () => expandedJob() === props.job().id;
  const output = () =>
    (jobLogs()[props.job().id] ?? (jobLogBusy() ? t("jobs.reading") : "")).trim() ||
    (props.job().output ?? "").trim() ||
    t("jobs.nothing");

  return (
    <View testID={`background-job-${props.job().id}`}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10 }}>
        <WorkingSpinner
          size={14}
          tint={props.job().status === "running" ? palette.update : c().muted}
        />
        <Button
          testID={`background-job-toggle-${props.job().id}`}
          accessibilityLabel={props.job().label}
          onPress={() => toggleJobLog(props.job().id)}
          activeStyle={{ opacity: 0.5 }}
          style={{ flex: 1, minWidth: 0, minHeight: 44, justifyContent: "center", gap: 2 }}
        >
          <IosLabel size={15} weight={500} lines={1}>
            {props.job().label}
          </IosLabel>
          <IosLabel size={12} tone="muted" lines={1}>
            {`${props.job().status}${props.job().detail === null ? "" : ` · ${props.job().detail}`}`}
          </IosLabel>
        </Button>
        {props.job().status === "running" || props.job().status === "stopping" ? (
          <Button
            testID={`background-job-kill-${props.job().id}`}
            accessibilityLabel={t("jobs.stopLabel", { label: props.job().label })}
            onPress={() => killBackgroundJob(props.job().id)}
            activeStyle={{ opacity: 0.5 }}
            style={{
              minHeight: 44,
              minWidth: 44,
              paddingHorizontal: 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: c().border,
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <Text style={{ color: c().failed, fontSize: 13, fontWeight: "600" }}>
              {t("jobs.stop")}
            </Text>
          </Button>
        ) : null}
      </View>
      {open() ? (
        <View
          testID={`background-job-log-${props.job().id}`}
          style={{
            borderTopWidth: 1,
            borderTopColor: c().separator,
            backgroundColor: palette.codeBackground,
          }}
        >
          <Scroll scrollsToTop={false} style={{ maxHeight: 200, paddingHorizontal: 14, paddingVertical: 10 }}>
            <Text style={{ color: c().text, fontSize: 12, lineHeight: 18, fontFamily: "ui-monospace" }}>
              {output()}
            </Text>
          </Scroll>
          {props.job().status === "running" ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingBottom: 10 }}>
              <Input
                testID={`background-job-input-${props.job().id}`}
                value={jobInputs()[props.job().id] ?? ""}
                autoCorrect={false}
                onChange={(event) => setJobInput(props.job().id, event.value)}
                onSubmit={() => {
                  sendJobInput(props.job().id, jobInputs()[props.job().id] ?? "");
                  setJobInput(props.job().id, "");
                }}
                placeholder={t("jobs.inputPlaceholder")}
                submitBehavior="submit"
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 44,
                  paddingHorizontal: 12,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: c().border,
                  backgroundColor: c().card,
                  color: c().text,
                  fontSize: 14,
                }}
              />
              <IosButton
                testID={`background-job-input-send-${props.job().id}`}
                title={t("jobs.send")}
                primary
                action={() => {
                  sendJobInput(props.job().id, jobInputs()[props.job().id] ?? "");
                  setJobInput(props.job().id, "");
                }}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Thread details & actions sheet: workspace tools (push full-screen NavStack
 * pages for changes & scripts), metadata, usage, and thread actions. */
export function IosThreadDetailsSheet(props: {
  id: string;
  onOpenChanges: () => void;
  onOpenScripts: () => void;
  onOpenJobs: () => void;
  close: () => void;
}) {
  const shell = () => projectedShell(props.id);
  const usage = () => (props.id === "" || threadLoading() ? null : projectedUsage(props.id));

  const contextLabel = () => {
    const report = usage();
    const used = report?.contextUsed ?? null;
    const size = report?.contextSize ?? null;
    if (used !== null && size !== null) return `${compactTokens(used)} / ${compactTokens(size)}`;
    if (used !== null) return compactTokens(used);
    if (size !== null) return t("usage.of", { size: compactTokens(size) });
    return t("usage.notReported");
  };

  const tokenLabel = () => {
    const report = usage();
    if (report === null) return t("usage.notReported");
    const parts: string[] = [];
    if (report.inputTokens !== null && report.inputTokens !== undefined)
      parts.push(t("usage.input", { tokens: compactTokens(report.inputTokens) }));
    if (report.outputTokens !== null && report.outputTokens !== undefined)
      parts.push(t("usage.output", { tokens: compactTokens(report.outputTokens) }));
    if (report.cacheReadTokens !== null && report.cacheReadTokens !== undefined && report.cacheReadTokens > 0)
      parts.push(t("usage.cached", { tokens: compactTokens(report.cacheReadTokens) }));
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

  return (
    <IosSheet
      testID="thread-details-sheet"
      title={t("header.threadDetails")}
      close={props.close}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      <IosForm>
        <IosSection title={t("mobile.details.tools")}>
          <IosLinkRow
            testID="mobile-workspace-changes"
            title={t("changes.title")}
            action={() => {
              props.close();
              props.onOpenChanges();
            }}
          />
          <IosRule />
          <IosLinkRow
            testID="mobile-project-scripts"
            title={t("scripts.title")}
            action={() => {
              props.close();
              props.onOpenScripts();
            }}
          />
          {backgroundJobs().length > 0 ? (
            <View>
              <IosRule />
              <IosLinkRow
                testID="mobile-background-jobs"
                title={t("jobs.title")}
                value={`${backgroundJobs().length}`}
                action={() => {
                  props.close();
                  props.onOpenJobs();
                }}
              />
            </View>
          ) : null}
        </IosSection>

        {shell() !== null ? (
          <IosSection title={t("mobile.details.info")}>
            <IosInfoRow title={t("mobile.details.project")} value={projectName(shell()!.project)} />
            <IosRule />
            <IosInfoRow title={t("mobile.details.environment")} value={environmentLabel(shell()!.environmentId)} />
            <IosRule />
            <IosInfoRow title={t("mobile.details.branch")} value={shell()!.branch ?? "—"} mono />
            {shell()!.worktreePath !== null ? (
              <View>
                <IosRule />
                <IosInfoRow title={t("mobile.details.worktree")} value={shell()!.worktreePath ?? ""} mono />
              </View>
            ) : null}
            <IosRule />
            <IosInfoRow title={t("mobile.details.model")} value={shell()!.model?.name ?? "—"} />
            <IosRule />
            <IosInfoRow
              title={t("mobile.details.thinking")}
              value={shell()!.thinkingLevel ? thinkingLevelLabel(shell()!.thinkingLevel!) : "—"}
            />
            {shell()!.sessionId !== null ? (
              <View>
                <IosRule />
                <IosInfoRow title={t("mobile.details.session")} value={shell()!.sessionId ?? "—"} mono />
              </View>
            ) : null}
          </IosSection>
        ) : null}

        {usage() !== null ? (
          <IosSection title={t("mobile.details.usage")}>
            <IosInfoRow title={t("usage.context")} value={contextLabel()} />
            <IosRule />
            <IosInfoRow title={t("usage.tokens")} value={tokenLabel()} />
          </IosSection>
        ) : null}

        {shell() !== null ? (
          <IosSection title={t("mobile.details.actions")}>
            <IosChoiceRow
              testID="mobile-thread-rename"
              title={t("threadMenu.rename")}
              onPress={() => void renameThread()}
            />
            <IosRule />
            <IosChoiceRow
              testID="mobile-thread-pin"
              title={shell()!.pinnedAt !== null ? t("threadMenu.unpin") : t("threadMenu.pin")}
              onPress={() => changeThreadState(shell()!.id, shell()!.pinnedAt !== null ? "unpin" : "pin")}
            />
            <IosRule />
            <IosChoiceRow
              testID="mobile-thread-settle"
              title={isSettled(shell()!) ? t("threadMenu.unsettle") : t("threadMenu.settle")}
              onPress={() => settle(shell()!.id, !isSettled(shell()!))}
            />
            <IosRule />
            <IosChoiceRow
              testID="mobile-thread-archive"
              title={shell()!.archivedAt !== null ? t("threadMenu.unarchive") : t("threadMenu.archive")}
              disabled={!archiveActionAllowed(shell()!, isThreadWorking(shell()!, now()))}
              onPress={() => {
                const current = shell();
                if (current === null || !archiveActionAllowed(current, isThreadWorking(current, now()))) return;
                changeThreadState(current.id, current.archivedAt !== null ? "unarchive" : "archive");
              }}
            />
            {canForkConversation(shell()!.agent) ? (
              <View>
                <IosRule />
                <IosChoiceRow
                  testID="mobile-thread-fork"
                  title={t("threadMenu.fork")}
                  onPress={() => {
                    props.close();
                    forkThread(shell()!.id);
                  }}
                />
              </View>
            ) : null}
            <IosRule />
            <IosChoiceRow
              testID="mobile-thread-delete"
              title={t("threadMenu.delete")}
              danger
              onPress={() => void deleteThread()}
            />
          </IosSection>
        ) : null}
      </IosForm>
    </IosSheet>
  );
}
