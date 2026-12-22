/** The header's background-tasks control on its own: a thread in the projection
 * with no live jobs at first, buttons that seed running jobs and settle them, and
 * the control at the top-right of the probe, where the chat header puts it. */
import { mount, signal, Text, View } from "nsh";
import { BackgroundTasks } from "../../src/backgroundTasks";
import { applyEvents, applySnapshot } from "../../src/daemonProjection";
import { setActiveThread } from "../../src/threads";
import { palette } from "../../src/theme";
import type { Job, Snapshot, ThreadEvent, ThreadShell } from "../../src/protocol";

const T0 = 1_700_000_000_000;
let seq = 10;

function threadRow(): ThreadShell {
  return {
    id: "t-jobs",
    projectId: "p-1",
    title: "Jobs",
    agent: "codex",
    workMode: "fullAccess",
    branch: "main",
    worktreePath: null,
    sessionFile: null,
    sessionId: null,
    model: null,
    thinkingLevel: null,
    status: "idle",
    run: null,
    latestMessage: null,
    messageCount: 0,
    createdAtMs: T0 - 60_000,
    updatedAtMs: T0,
    settledAtMs: null,
    unsettledAtMs: null,
    pinnedAtMs: null,
    archivedAtMs: null,
    deletedAtMs: null,
    throughSeq: seq,
  };
}

const snapshot: Snapshot = {
  subscriptionId: "s-shell",
  scope: { kind: "shell", projectId: null },
  storeId: "store-probe",
  throughSeq: seq,
  threads: { items: [threadRow()], nextCursor: null, throughSeq: seq, truncated: false, total: 1 },
  transcript: null,
  queue: null,
  runtime: null,
  runtimes: [],
  usage: null,
  todos: null,
  jobs: [],
  setup: null,
};
applySnapshot(snapshot);
setActiveThread("t-jobs");

function event(job: Job): ThreadEvent {
  seq += 1;
  return { seq, epoch: null, epochSeq: null, threadId: "t-jobs", atMs: T0 + seq, commandId: null, body: { kind: "jobUpsert", job } };
}

function Probe() {
  const live = signal<Job[]>([]);
  const addJob = () => {
    const index = live().length + 1;
    const job: Job = {
      id: `task-${index}`,
      threadId: "t-jobs",
      label: index === 1 ? "npm run dev" : "sleep 30",
      kind: "bash",
      status: "running",
      detail: index === 1 ? "compiling" : null,
      output: index === 1 ? "line one\nline two\n" : "tick-1",
      startedAtMs: T0 + index,
      completedAtMs: null,
      throughSeq: seq + 1,
    };
    live.set([...live(), job]);
    applyEvents([event(job)]);
  };
  const settleJobs = () => {
    for (const job of live()) {
      const done: Job = { ...job, status: "completed", completedAtMs: T0 + seq + 1, detail: null };
      applyEvents([event(done)]);
    }
    live.set([]);
  };
  return (
    <View testID="probe" style={{ flex: 1, backgroundColor: palette.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, height: 48 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View testID="probe-add-job" onPress={addJob} hoverStyle={{ backgroundColor: palette.accent }} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 }}>
            <Text style={{ color: palette.foreground, fontSize: 12 }}>add job</Text>
          </View>
          <View testID="probe-settle-jobs" onPress={settleJobs} hoverStyle={{ backgroundColor: palette.accent }} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 }}>
            <Text style={{ color: palette.foreground, fontSize: 12 }}>settle jobs</Text>
          </View>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <BackgroundTasks />
          <View style={{ width: 28, height: 28 }} />
        </View>
      </View>
    </View>
  );
}

mount(Probe);
