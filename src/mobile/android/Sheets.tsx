/**
 * Android Material 3 Project Filter, Background Jobs, Draft Session, and Thread
 * Details contextual bottom sheets.
 */

import { Scroll, Text, View, signal } from "nsh";
import { AlertDialog, Button, Input } from "nsh/base";
import { t } from "nsh/i18n";
import type { HostSession } from "../../appModel";
import type { Job } from "../../protocol";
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
  projectGroups,
  projectName,
  projectScope,
  runThreadCommand,
  selectSidebarProject,
  selectedGroups,
  sendJobInput,
  setJobInput,
  settle,
  threadLoading,
  toggleJobLog,
} from "../../appModel";
import { thinkingLevelLabel } from "../../modelCatalog";
import { m3, palette, withAlpha } from "../../theme";
import { Icon, WorkingSpinner } from "../../ui";
import {
  M3Banner,
  M3Button,
  M3ChoiceItem,
  M3Divider,
  M3InfoRow,
  M3ListItem,
  M3ScrollForm,
  M3SearchBar,
  M3Section,
  M3Sheet,
  M3Text,
  m3Ripple,
} from "./ui";
import gitBranchIcon from "../../../assets/icons/git-branch.svg";
import terminalIcon from "../../../assets/icons/terminal.svg";
import wrenchIcon from "../../../assets/icons/wrench.svg";

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return `${tokens}`;
}

export function AndroidProjectFilterSheet(props: { close: () => void }) {
  const chosenIds = () => selectedGroups().map((group) => group.id);
  return (
    <M3Sheet
      testID="project-filter-sheet"
      title={t("dialogs.projectPanel.filter")}
      close={props.close}
      detents={["medium", "large"]}
      defaultDetent="medium"
    >
      <M3ScrollForm>
        <M3Section>
          <M3ChoiceItem
            testID="project-filter-all"
            headline={t("dialogs.projectPanel.all")}
            selected={projectScope().length === 0}
            onPress={() => {
              projectScope.set([]);
              props.close();
            }}
          />
          <Each of={projectGroups()} key={(group) => group.id}>
            {(group) => (
              <View>
                <M3Divider />
                <M3ChoiceItem
                  testID={`project-filter-${group().id}`}
                  headline={group().label}
                  supportingText={environmentLabel(group().representative.environmentId)}
                  selected={chosenIds().includes(group().id)}
                  onPress={() => {
                    selectSidebarProject(group().id, false);
                    props.close();
                  }}
                />
              </View>
            )}
          </Each>
        </M3Section>
      </M3ScrollForm>
    </M3Sheet>
  );
}

export function AndroidBackgroundJobsSheet(props: { close: () => void }) {
  const jobs = () => backgroundJobs();
  return (
    <M3Sheet
      testID="background-jobs-sheet"
      title={t("jobs.title")}
      close={props.close}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      <M3ScrollForm>
        <M3Section title={t("jobs.toggle", { count: jobs().length })}>
          {jobs().length === 0 ? (
            <View style={{ padding: 16 }}>
              <M3Text color={m3.onSurfaceVariant}>{t("jobs.nothing")}</M3Text>
            </View>
          ) : (
            <Each of={jobs()} key={(job) => job.id}>
              {(job, index) => (
                <View>
                  {index() === 0 ? null : <M3Divider />}
                  <AndroidJobRow job={job} />
                </View>
              )}
            </Each>
          )}
        </M3Section>
      </M3ScrollForm>
    </M3Sheet>
  );
}

function AndroidJobRow(props: { job: () => Job }) {
  const open = () => expandedJob() === props.job().id;
  const output = () =>
    (jobLogs()[props.job().id] ?? (jobLogBusy() ? t("jobs.reading") : "")).trim() ||
    (props.job().output ?? "").trim() ||
    t("jobs.nothing");

  return (
    <View testID={`background-job-${props.job().id}`}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12 }}>
        <WorkingSpinner size={16} tint={props.job().status === "running" ? m3.primary : m3.onSurfaceVariant} />
        <Button
          testID={`background-job-toggle-${props.job().id}`}
          accessibilityLabel={props.job().label}
          onPress={() => toggleJobLog(props.job().id)}
          android={{ ripple: m3Ripple(false) }}
          style={{ flex: 1, minWidth: 0, gap: 2, paddingVertical: 4 }}
        >
          <M3Text size={15} weight="500" lines={1}>{props.job().label}</M3Text>
          <M3Text size={12} color={m3.onSurfaceVariant} lines={1}>
            {`${props.job().status}${props.job().detail === null ? "" : ` · ${props.job().detail}`}`}
          </M3Text>
        </Button>
        {props.job().status === "running" || props.job().status === "stopping" ? (
          <M3Button
            testID={`background-job-kill-${props.job().id}`}
            title={t("jobs.stop")}
            variant="danger"
            compact
            onPress={() => killBackgroundJob(props.job().id)}
          />
        ) : null}
      </View>
      {open() ? (
        <View
          testID={`background-job-log-${props.job().id}`}
          style={{
            borderTopWidth: 1,
            borderTopColor: m3.outlineVariant,
            backgroundColor: m3.surfaceContainerLowest,
          }}
        >
          <Scroll scrollsToTop={false} style={{ maxHeight: 200, paddingHorizontal: 16, paddingVertical: 12 }}>
            <Text style={{ color: m3.onSurface, fontSize: 12, lineHeight: 18, fontFamily: "ui-monospace" }}>
              {output()}
            </Text>
          </Scroll>
          {props.job().status === "running" ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
              <Input
                testID={`background-job-input-${props.job().id}`}
                value={jobInputs()[props.job().id] ?? ""}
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
                  minHeight: 40,
                  paddingHorizontal: 12,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: m3.outline,
                  backgroundColor: m3.surface,
                  color: m3.onSurface,
                  placeholderColor: withAlpha(m3.onSurfaceVariant, 0.7),
                  fontSize: 14,
                }}
              />
              <M3Button
                testID={`background-job-input-send-${props.job().id}`}
                title={t("jobs.send")}
                variant="filled"
                compact
                onPress={() => {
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

export function AndroidDraftSessionSheet(props: {
  sessions: () => HostSession[];
  problem: () => string | null;
  current: () => string | null;
  onChoose: (sessionId: string | null) => void;
  onClose: () => void;
}) {
  const query = signal("");
  const filtered = () => {
    const q = query().trim().toLowerCase();
    const list = props.sessions();
    if (q === "") return list;
    return list.filter(
      (session) =>
        session.title.toLowerCase().includes(q) ||
        session.cwd.toLowerCase().includes(q) ||
        session.sessionId.toLowerCase().includes(q),
    );
  };

  return (
    <M3Sheet
      testID="draft-session-dialog"
      title={t("sessions.startOn")}
      close={props.onClose}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      <View style={{ flex: 1, minHeight: 0 }}>
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <M3SearchBar
            testID="draft-session-search"
            value={query()}
            onChange={(value) => query.set(value)}
            placeholder={t("sessions.placeholder")}
          />
        </View>
        <M3ScrollForm>
          {props.problem() !== null ? <M3Banner tone="error" message={props.problem() ?? ""} /> : null}
          <M3Section title={t("sessions.group")}>
            <M3ChoiceItem
              testID="draft-session-fresh"
              headline={t("sessions.fresh")}
              supportingText={t("sessions.freshSubtitle")}
              selected={props.current() === null}
              onPress={() => {
                props.onChoose(null);
                props.onClose();
              }}
            />
            <Each of={filtered()} key={(session) => session.sessionId}>
              {(session) => (
                <View>
                  <M3Divider />
                  <M3ChoiceItem
                    testID={`draft-session-${session().sessionId}`}
                    headline={session().title}
                    supportingText={session().cwd}
                    selected={props.current() === session().sessionId}
                    onPress={() => {
                      props.onChoose(session().sessionId);
                      props.onClose();
                    }}
                  />
                </View>
              )}
            </Each>
          </M3Section>
        </M3ScrollForm>
      </View>
    </M3Sheet>
  );
}

/** Thread details, usage, workspace shortcuts (pushing full pages) and thread actions. */
export function AndroidThreadDetailsSheet(props: {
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

  return (
    <M3Sheet
      testID="thread-details-sheet"
      title={t("header.threadDetails")}
      close={props.close}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      <M3ScrollForm>
        <M3Section title={t("mobile.details.tools")}>
          <M3ListItem
            testID="mobile-workspace-changes"
            headline={t("changes.title")}
            leading={<Icon src={gitBranchIcon} size={20} tint={m3.onSurfaceVariant} />}
            onPress={() => {
              props.close();
              props.onOpenChanges();
            }}
          />
          <M3Divider />
          <M3ListItem
            testID="mobile-project-scripts"
            headline={t("scripts.title")}
            leading={<Icon src={wrenchIcon} size={20} tint={m3.onSurfaceVariant} />}
            onPress={() => {
              props.close();
              props.onOpenScripts();
            }}
          />
          {backgroundJobs().length > 0 ? (
            <View>
              <M3Divider />
              <M3ListItem
                testID="mobile-background-jobs"
                headline={t("jobs.title")}
                leading={<Icon src={terminalIcon} size={20} tint={m3.onSurfaceVariant} />}
                trailing={
                  <M3Text color={m3.primary} weight="600">
                    {`${backgroundJobs().length}`}
                  </M3Text>
                }
                onPress={() => {
                  props.close();
                  props.onOpenJobs();
                }}
              />
            </View>
          ) : null}
        </M3Section>

        {shell() !== null ? (
          <M3Section title={t("mobile.details.info")}>
            <M3InfoRow label={t("mobile.details.project")} value={projectName(shell()!.project)} />
            <M3Divider />
            <M3InfoRow label={t("mobile.details.environment")} value={environmentLabel(shell()!.environmentId)} />
            <M3Divider />
            <M3InfoRow label={t("mobile.details.branch")} value={shell()!.branch ?? "—"} mono />
            {shell()!.worktreePath !== null ? (
              <View>
                <M3Divider />
                <M3InfoRow label={t("mobile.details.worktree")} value={shell()!.worktreePath ?? ""} mono />
              </View>
            ) : null}
            <M3Divider />
            <M3InfoRow label={t("mobile.details.model")} value={shell()!.model?.name ?? "—"} />
            <M3Divider />
            <M3InfoRow
              label={t("mobile.details.thinking")}
              value={shell()!.thinkingLevel ? thinkingLevelLabel(shell()!.thinkingLevel!) : "—"}
            />
            {shell()!.sessionId !== null ? (
              <View>
                <M3Divider />
                <M3InfoRow label={t("mobile.details.session")} value={shell()!.sessionId ?? "—"} mono />
              </View>
            ) : null}
          </M3Section>
        ) : null}

        {usage() !== null ? (
          <M3Section title={t("mobile.details.usage")}>
            <M3InfoRow label={t("usage.context")} value={contextLabel()} />
            <M3Divider />
            <M3InfoRow label={t("usage.tokens")} value={tokenLabel()} />
          </M3Section>
        ) : null}

        {shell() !== null ? (
          <M3Section title={t("mobile.details.actions")}>
            <M3ListItem
              testID="mobile-thread-rename"
              headline={t("threadMenu.rename")}
              onPress={() => void renameThread()}
            />
            <M3Divider />
            <M3ListItem
              testID="mobile-thread-pin"
              headline={shell()!.pinnedAt !== null ? t("threadMenu.unpin") : t("threadMenu.pin")}
              onPress={() => changeThreadState(shell()!.id, shell()!.pinnedAt !== null ? "unpin" : "pin")}
            />
            <M3Divider />
            <M3ListItem
              testID="mobile-thread-settle"
              headline={isSettled(shell()!) ? t("threadMenu.unsettle") : t("threadMenu.settle")}
              onPress={() => settle(shell()!.id, !isSettled(shell()!))}
            />
            <M3Divider />
            <M3ListItem
              testID="mobile-thread-archive"
              headline={shell()!.archivedAt !== null ? t("threadMenu.unarchive") : t("threadMenu.archive")}
              disabled={!archiveActionAllowed(shell()!, isThreadWorking(shell()!, now()))}
              onPress={() => {
                const current = shell();
                if (current === null || !archiveActionAllowed(current, isThreadWorking(current, now()))) return;
                changeThreadState(current.id, current.archivedAt !== null ? "unarchive" : "archive");
              }}
            />
            <M3Divider />
            <M3ListItem
              testID="mobile-thread-fork"
              headline={t("threadMenu.fork")}
              onPress={() => {
                props.close();
                forkThread(shell()!.id);
              }}
            />
            <M3Divider />
            <M3ListItem
              testID="mobile-thread-delete"
              headline={t("threadMenu.delete")}
              danger
              onPress={() => void deleteThread()}
            />
          </M3Section>
        ) : null}
      </M3ScrollForm>
    </M3Sheet>
  );
}
