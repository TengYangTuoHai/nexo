/** The composer's work-mode catalog is asked once per thread and live process
 * generation, not once per projection event. Opened from
 * `tests/workmode-refresh.test.tsx`. */
import { effect, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { availableWorkModes as catalogModes, workModeCatalogAgent } from "../../src/permissions";
import {
  dismissThread,
  openThread,
  projects,
  refreshWorkModes,
  scopeProject,
} from "../../src/appModel";
import { activeThreadId } from "../../src/threads";
import { applyEvent, applySnapshot, clearProjection } from "../../src/daemonProjection";
import { commandsForEnvironment, environmentSession, startEnvironment, stopEnvironment } from "../../src/environments";
import type { Runtime, Snapshot, ThreadEvent, TranscriptPage } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const project = scopeProject({ id: "workmode-refresh-project", label: "Work mode project", path: "/tmp" }, "local");

function snapshot(threadId: string): Snapshot {
  const transcript: TranscriptPage = {
    threadId, messages: [], nextCursor: null, throughSeq: 1, truncated: false, totalMessages: 0, calls: [],
  };
  return {
    ...fixture, scope: { kind: "thread", threadId }, throughSeq: 1,
    threads: {
      ...fixture.threads,
      items: [{ ...fixture.threads.items[0]!, id: threadId, title: threadId, run: null }],
    },
    transcript, queue: null, setup: null, jobs: [], runtime: null,
  };
}

function runtime(threadId: string, state: Runtime["state"], epoch: string | null, seq: number): Runtime {
  return {
    id: `${threadId}-rt`, threadId, state, epoch,
    startedAtMs: state === "running" ? 1_700_000_000_000 : null,
    lastError: null, dialog: null, throughSeq: seq,
  };
}

function revisionEvent(threadId: string, seq: number): ThreadEvent {
  return {
    threadId, seq, atMs: seq, epoch: "epoch-stream", epochSeq: seq, commandId: null,
    body: { kind: "jobRemove", jobId: "none" },
  };
}

function runtimeEvent(threadId: string, state: Runtime["state"], epoch: string | null, seq: number): ThreadEvent {
  return {
    threadId, seq, atMs: seq, epoch: null, epochSeq: null, commandId: null,
    body: { kind: "runtimeUpsert", runtime: runtime(threadId, state, epoch, seq) },
  };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function until(predicate: () => boolean, message: string): Promise<void> {
  for (let count = 0; count < 300 && !predicate(); count++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert(predicate(), message);
}

async function checkRefresh() {
  await startEnvironment("local");
  const daemon = commandsForEnvironment("local");
  assert(daemon !== null, environmentSession("local")?.error || "Expected the isolated daemon");
  /* Let the draft's own catalog read settle before counting, so only the live
   * thread's asks below are measured. */
  await until(
    () => workModeCatalogAgent() !== null && catalogModes().length > 0,
    "Expected the draft work-mode catalog to load",
  );
  const subscribe = daemon.subscribe;
  const unsubscribe = daemon.unsubscribe;
  const originalAvailable = daemon.availableWorkModes;
  daemon.subscribe = async () => {};
  daemon.unsubscribe = () => {};
  let asked = 0;
  /* Read through a function so TypeScript does not narrow `asked` across async
   * `daemon.availableWorkModes` calls after an `assert`. */
  const askCount = () => asked;
  let failOnce = false;
  let modes: Array<{ id: string; name: string; description: string }> = [
    { id: "standard", name: "Standard", description: "asks first" },
  ];
  daemon.availableWorkModes = async () => {
    asked += 1;
    if (failOnce) {
      failOnce = false;
      throw new Error("offline once");
    }
    return { data: { modes } };
  };
  const threadId = `workmode-refresh-${Date.now()}`;
  try {
    projects.set({ [project.id]: project });
    applySnapshot(snapshot(threadId));
    openThread(threadId);
    await until(() => asked === 1, `expected one ask after opening the thread, got ${asked}`);
    assert(activeThreadId() === threadId, "The thread should be open");

    /* A running turn's projection events must not re-ask the catalog. */
    for (let at = 0; at < 200; at++) applyEvent(revisionEvent(threadId, 100 + at));
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert(askCount() === 1, `expected one ask for streaming events, got ${askCount()}`);

    /* A live process changes the answer, so it is asked once per generation. */
    applyEvent(runtimeEvent(threadId, "running", "epoch-1", 400));
    await until(() => asked === 2, `expected an ask when the runtime appears, got ${asked}`);
    applyEvent(runtimeEvent(threadId, "waiting", "epoch-1", 401));
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert(askCount() === 2, `expected no ask within one process generation, got ${askCount()}`);
    applyEvent(runtimeEvent(threadId, "running", "epoch-2", 402));
    await until(() => asked === 3, `expected an ask when the process restarts, got ${asked}`);

    /* An explicitly opened selector asks again for the same generation. */
    refreshWorkModes(true);
    await until(() => asked === 4, `expected a forced ask, got ${asked}`);

    /* A failed ask is forgotten, so the next trigger retries. */
    failOnce = true;
    refreshWorkModes(true);
    await until(() => asked === 5, `expected the failing ask, got ${asked}`);
    await new Promise((resolve) => setTimeout(resolve, 30));
    modes = [{ id: "read-only", name: "Read only", description: "never asks" }];
    applyEvent(revisionEvent(threadId, 500));
    await until(
      () => asked === 6 && catalogModes().some((option) => option.mode === "read-only"),
      `expected a retry after failure, asked ${asked}`,
    );
  } finally {
    if (activeThreadId() !== null) dismissThread(activeThreadId()!);
    daemon.availableWorkModes = originalAvailable;
    daemon.subscribe = subscribe;
    daemon.unsubscribe = unsubscribe;
    await stopEnvironment("local");
    clearProjection();
  }
}

function Probe() {
  /* Mirrors App.tsx's work-mode effect so projection events drive the ask. */
  effect(() => {
    refreshWorkModes();
  });
  const result = signal("");
  const run = () => {
    result.set("Checking");
    void checkRefresh().then(() => result.set("Passed"), (error: Error) => result.set(error.message));
  };
  return (
    <View>
      <Button onPress={run}><Text>Check work mode refresh</Text></Button>
      <Text testID="result">{result()}</Text>
    </View>
  );
}

mount(Probe);
