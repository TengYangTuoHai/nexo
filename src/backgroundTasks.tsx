/**
 * The background work the thread on screen is running: what the agent started
 * that outlives the call which started it.
 *
 * The control sits at the right end of the chat header and appears only while
 * there is something to show, with a badge counting the live jobs. Pressing it
 * opens the panel under it: each job's status line, its Stop button and, when
 * opened, its log and stdin input. A job the host has settled is history and
 * keeps no row here — `backgroundJobs` decides that.
 */

import { Overlay, Scroll, Text, View, cleanup, linkedSignal, signal } from "nsh";
import type { ViewRef } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { palette, withAlpha } from "./theme";
import { ClosingPresence } from "./ui/presence";
import { Icon, WorkingSpinner, tip } from "./ui";
import { popupSurface } from "./ui/popover";
import { activeThreadId } from "./threads";
import type { Job } from "./protocol";
import {
  backgroundJobs,
  expandedJob,
  jobInputs,
  jobLogBusy,
  jobLogs,
  killBackgroundJob,
  sendJobInput,
  setJobInput,
  toggleJobLog,
} from "./appModel";
import terminalIcon from "../assets/icons/terminal.svg";

/** The panel's width and height bounds, in T3 Code's popup proportions: wide
 * enough for a job line and its last output, short enough to leave the
 * conversation in view beside it. */
const PANEL_WIDTH = 380;
const PANEL_MAX_HEIGHT = 420;
const LOG_MAX_HEIGHT = 180;

/** The last line a job printed, for the one-line status row: what it is doing
 * now is the tail, not the head. */
function lastLine(output: string | null): string {
  if (output === null || output === undefined) return "";
  const lines = output.trimEnd().split("\n");
  const last = (lines[lines.length - 1] ?? "").trim();
  if (last === "") return "";
  const clipped = last.length > 60 ? `${last.slice(0, 60)}…` : last;
  return ` · ${clipped}`;
}

/** The header control: hidden with no live jobs, otherwise a compact button with
 * the count badge and the panel it opens. */
export function BackgroundTasks() {
  return (
    <If when={backgroundJobs().length > 0}>
      <BackgroundTasksControl />
    </If>
  );
}

let closeActiveBackgroundTasks: (() => void) | null = null;
const backgroundTasksPanelOpen = signal(false);

/** Whether the header background-tasks popover is currently open. */
export function isBackgroundTasksOpen(): boolean {
  return backgroundTasksPanelOpen();
}

/** Closes the header background-tasks popover if open. */
export function closeBackgroundTasks(): void {
  closeActiveBackgroundTasks?.();
}

/** The control while there is work to show. Its open state is tied to the thread
 * on screen: moving to another thread closes it, and a thread with no work left
 * unmounts it, so work that appears later starts closed. */
function BackgroundTasksControl() {
  const open = linkedSignal(() => {
    activeThreadId();
    backgroundTasksPanelOpen.set(false);
    return false;
  });
  const setOpen = (next: boolean) => {
    open.set(next);
    backgroundTasksPanelOpen.set(next);
  };
  closeActiveBackgroundTasks = () => setOpen(false);
  cleanup(() => {
    backgroundTasksPanelOpen.set(false);
    closeActiveBackgroundTasks = null;
  });
  const anchor = signal<ViewRef | null>(null);
  const jobs = () => backgroundJobs();
  const label = () => t("jobs.toggle", { count: jobs().length });
  return (
    <View style={{ flexShrink: 0, flexDirection: "row", alignItems: "center" }}>
      <View
        ref={(node) => {
          anchor.set(node);
        }}
        testID="background-jobs"
        role="button"
        accessibilityLabel={label()}
        accessibilityState={{ hasPopup: true, expanded: open() }}
        tooltip={tip(label())}
        onPress={() => setOpen(!open())}
        hoverStyle={{ backgroundColor: palette.accent }}
        style={{
          width: 28,
          height: 28,
          flexShrink: 0,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 8,
          backgroundColor: open() ? palette.accent : "transparent",
        }}
      >
        <Icon src={terminalIcon} size={16} tint={palette.foreground} />
        <View
          testID="background-jobs-count"
          style={{
            position: "absolute",
            top: -2,
            right: -2,
            minWidth: 14,
            height: 14,
            paddingHorizontal: 3,
            borderRadius: 7,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: palette.primary,
          }}
        >
          <Text style={{ color: palette.primaryForeground, fontSize: 9, fontWeight: "600", fontVariant: ["tabular-nums"], lineHeight: 12 }}>
            {`${jobs().length}`}
          </Text>
        </View>
      </View>
      <ClosingPresence when={() => open()}>
        {(closing) => (
          <Overlay
            anchor={anchor()}
            placement="bottom"
            align="end"
            offset={8}
            margin={16}
            closing={closing()}
            onPressOutside={() => setOpen(false)}
            onCancel={() => open.set(false)}
            testID="background-jobs-panel"
            style={[
              popupSurface(),
              {
                width: PANEL_WIDTH,
                maxWidth: "100%",
                overflow: "hidden",
                padding: 8,
                gap: 6,
                opacity: closing() ? 0 : 1,
                transform: closing() ? "scale(0.98)" : "scale(1)",
              },
            ]}
          >
            <BackgroundJobsPanel jobs={jobs} />
          </Overlay>
        )}
      </ClosingPresence>
    </View>
  );
}

/** The panel body: the title and count over the scrollable list of live jobs. */
function BackgroundJobsPanel(props: { jobs: () => Job[] }) {
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4, height: 28 }}>
        <Text style={{ color: palette.foreground, fontSize: 12, fontWeight: "600", flex: 1, minWidth: 0 }}>
          {t("jobs.title")}
        </Text>
        <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{`${props.jobs().length}`}</Text>
      </View>
      <Scroll scrollsToTop={false} style={{ maxHeight: PANEL_MAX_HEIGHT }}>
        <View style={{ flexDirection: "column", gap: 6 }}>
          <Each of={props.jobs()} key={(job) => job.id}>
            {(job) => <BackgroundJobRow job={job} />}
          </Each>
        </View>
      </Scroll>
    </>
  );
}

/** One live job: its label and status line, the Stop it offers while it runs,
 * and the log and stdin input the status line opens. */
function BackgroundJobRow(props: { job: () => Job }) {
  return (
    <View
      testID={`background-job-${props.job().id}`}
      style={{
        width: "100%",
        flexDirection: "column",
        borderRadius: 10,
        borderWidth: 1,
        borderColor: withAlpha(palette.border, 0.7),
        backgroundColor: withAlpha(palette.muted, 0.45),
        overflow: "hidden",
      }}
    >
      <View
        style={{
          width: "100%",
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 6,
        }}
      >
        <WorkingSpinner
          testID={`background-job-spinner-${props.job().id}`}
          size={10}
          tint={props.job().status === "running" ? palette.update : palette.mutedForeground}
        />
        <Text
          style={{
            color: palette.foreground,
            fontSize: 12,
            flexShrink: 1,
            minWidth: 0,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.job().label}
        </Text>
        {/* The line opens the log: a job is a status line until someone wants to
         * read what it printed. */}
        <View
          testID={`background-job-toggle-${props.job().id}`}
          onPress={() => toggleJobLog(props.job().id)}
          hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.05) }}
          style={{ flex: 1, minWidth: 0, borderRadius: 6, paddingHorizontal: 4, paddingVertical: 2 }}
        >
          <Text
            testID={`background-job-line-${props.job().id}`}
            style={{ color: palette.mutedForeground, fontSize: 11, minWidth: 0, numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {`${props.job().status}${props.job().detail === null ? "" : ` · ${props.job().detail}`}${lastLine(props.job().output)}`}
          </Text>
        </View>
        <If when={props.job().status === "running" || props.job().status === "stopping"}>
          <View
            testID={`background-job-kill-${props.job().id}`}
            accessibilityLabel={t("jobs.stopLabel", { label: props.job().label })}
            onPress={() => killBackgroundJob(props.job().id)}
            hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.08) }}
            style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}
          >
            <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{t("jobs.stop")}</Text>
          </View>
        </If>
      </View>
      <If when={expandedJob() === props.job().id}>
        <View
          testID={`background-job-log-${props.job().id}`}
          style={{
            borderTopWidth: 1,
            borderTopColor: withAlpha(palette.border, 0.5),
            backgroundColor: withAlpha(palette.background, 0.6),
          }}
        >
          <Scroll scrollsToTop={false} style={{ maxHeight: LOG_MAX_HEIGHT, paddingHorizontal: 10, paddingVertical: 8 }}>
            <Text
              style={{
                color: palette.foreground,
                fontSize: 11,
                lineHeight: 16,
                fontFamily: "monospace",
              }}
            >
              {(jobLogs()[props.job().id] ?? (jobLogBusy() ? t("jobs.reading") : "")).trim() ||
                (props.job().output ?? "").trim() ||
                t("jobs.nothing")}
            </Text>
          </Scroll>
          <If when={props.job().status === "running"}>
            <View
              testID={`background-job-input-row-${props.job().id}`}
              style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingBottom: 8 }}
            >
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
                style={{ flex: 1, minWidth: 0, minHeight: 30, color: palette.foreground, caretColor: palette.primary, fontSize: 12, lineHeight: 18, backgroundColor: "transparent", borderWidth: 0, padding: 0 }}
              />
              <View
                testID={`background-job-input-send-${props.job().id}`}
                onPress={() => {
                  sendJobInput(props.job().id, jobInputs()[props.job().id] ?? "");
                  setJobInput(props.job().id, "");
                }}
                style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, backgroundColor: palette.primary }}
              >
                <Text style={{ color: palette.background, fontSize: 11 }}>{t("jobs.send")}</Text>
              </View>
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
