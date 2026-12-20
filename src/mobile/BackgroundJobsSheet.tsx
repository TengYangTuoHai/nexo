/**
 * Mobile sheet for inspecting, writing stdin to, and stopping live background
 * tasks on the active thread.
 */

import { Scroll, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { t } from "nsh/i18n";
import type { Job } from "../protocol";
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
} from "../appModel";
import { palette } from "../theme";
import { WorkingSpinner } from "../ui";
import { ButtonText, Form, Label, Rule, Section, SheetScreen, c } from "./components";

export function BackgroundJobsSheet(props: { close: () => void }) {
  const jobs = () => backgroundJobs();
  return (
    <SheetScreen
      testID="background-jobs-sheet"
      title={t("jobs.title")}
      right={(close) => <ButtonText title={t("mobile.done")} action={close} />}
      close={props.close}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      <Form>
        <Section title={t("jobs.toggle", { count: jobs().length })}>
          {jobs().length === 0 ? (
            <View style={{ padding: 16 }}>
              <Label size={14} tone="muted">
                {t("jobs.nothing")}
              </Label>
            </View>
          ) : (
            <Each of={jobs()} key={(job) => job.id}>
              {(job, index) => (
                <View>
                  {index() === 0 ? null : <Rule />}
                  <MobileJobRow job={job} />
                </View>
              )}
            </Each>
          )}
        </Section>
      </Form>
    </SheetScreen>
  );
}

function MobileJobRow(props: { job: () => Job }) {
  const open = () => expandedJob() === props.job().id;
  const output = () =>
    (jobLogs()[props.job().id] ?? (jobLogBusy() ? t("jobs.reading") : "")).trim() ||
    (props.job().output ?? "").trim() ||
    t("jobs.nothing");

  return (
    <View testID={`background-job-${props.job().id}`}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12 }}>
        <WorkingSpinner
          size={14}
          tint={props.job().status === "running" ? palette.update : c().muted}
        />
        <Button
          testID={`background-job-toggle-${props.job().id}`}
          accessibilityLabel={props.job().label}
          onPress={() => toggleJobLog(props.job().id)}
          activeStyle={{ opacity: 0.5 }}
          style={{ flex: 1, minWidth: 0, gap: 2 }}
        >
          <Label size={15} weight={500} lines={1}>{props.job().label}</Label>
          <Label size={12} tone="muted" lines={1}>
            {`${props.job().status}${props.job().detail === null ? "" : ` · ${props.job().detail}`}`}
          </Label>
        </Button>
        {props.job().status === "running" || props.job().status === "stopping" ? (
          <Button
            testID={`background-job-kill-${props.job().id}`}
            accessibilityLabel={t("jobs.stopLabel", { label: props.job().label })}
            onPress={() => killBackgroundJob(props.job().id)}
            activeStyle={{ opacity: 0.5 }}
            style={{
              minHeight: 34,
              paddingHorizontal: 12,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: c().border,
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <Text style={{ color: c().failed, fontSize: 13, fontWeight: "500" }}>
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
                  minHeight: 36,
                  paddingHorizontal: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: c().border,
                  backgroundColor: c().card,
                  color: c().text,
                  fontSize: 13,
                }}
              />
              <Button
                testID={`background-job-input-send-${props.job().id}`}
                accessibilityLabel={t("jobs.send")}
                onPress={() => {
                  sendJobInput(props.job().id, jobInputs()[props.job().id] ?? "");
                  setJobInput(props.job().id, "");
                }}
                activeStyle={{ opacity: 0.5 }}
                style={{
                  minHeight: 36,
                  paddingHorizontal: 12,
                  borderRadius: 8,
                  backgroundColor: c().accent,
                  justifyContent: "center",
                  alignItems: "center",
                }}
              >
                <Text style={{ color: palette.onData, fontSize: 13, fontWeight: "600" }}>
                  {t("jobs.send")}
                </Text>
              </Button>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
