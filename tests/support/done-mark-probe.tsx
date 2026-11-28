/** A window whose only job is to read the stored done-mark dismissals once and
 * say what they decided: `done-mark-ui.test.tsx` seeds the storage and checks the
 * answer, so the read a launch makes is covered without a daemon. */
import { mount, signal, Text, View } from "nsh";
import { dismissDoneMark, doneMarkVisible, restoreDoneMarks } from "../../src/threads";
import type { ThreadShell } from "../../src/threads";

/** A completed session whose mark has nowhere else to come from. */
const SHELL: ThreadShell = {
  environmentId: "local",
  id: "t-probe",
  title: "Probe",
  agent: "pi",
  workMode: "fullAccess",
  project: "probe",
  branch: null,
  worktreePath: null,
  sessionFile: null,
  sessionId: null,
  model: null,
  thinkingLevel: null,
  status: "completed",
  activityRunStatus: null,
  activityRunStartedAt: null,
  latestRunId: "run-probe",
  latestRunRequestedAt: null,
  latestRunStartedAt: null,
  latestRunCompletedAt: "2026-11-20T08:00:00.000Z",
  runEndedAt: null,
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  latestUserAuthoredMessageAt: null,
  itemCount: 0,
  settledOverride: null,
  settledAt: null,
  unsettledAt: null,
  pinnedAt: null,
  archivedAt: null,
  createdAt: "2026-11-20T07:00:00.000Z",
  updatedAt: "2026-11-20T08:00:00.000Z",
};

function Probe() {
  const shown = signal("reading");
  void restoreDoneMarks().then(() => {
    shown.set(doneMarkVisible(SHELL) ? "visible" : "hidden");
  });
  return (
    <View testID="probe">
      <Text testID="probe-state">{shown()}</Text>
      <View
        testID="probe-dismiss"
        onPress={() => {
          dismissDoneMark(SHELL);
          shown.set(doneMarkVisible(SHELL) ? "visible" : "hidden");
        }}
      >
        <Text>dismiss</Text>
      </View>
    </View>
  );
}

mount(Probe);
