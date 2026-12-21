/** Async queue and submission results belong to the session that started them.
 * A deferred daemon lets each check move to another thread while a command is in
 * flight, then assert the result landed in the origin session's saved draft or
 * was delivered for that thread without touching the composer on screen. */
import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import {
  beginQueueEdit,
  changeComposerDraft,
  dismissThread,
  dispatchPrompt,
  draft,
  editingQueueRow,
  openThread,
  projects,
  scopeProject,
  sendQueuedNow,
  stopRun,
} from "../../src/appModel";
import { applySnapshot, clearProjection } from "../../src/daemonProjection";
import type { SubmitAnswer } from "../../src/daemonCommands";
import { commandsForEnvironment, environmentSession, startEnvironment, stopEnvironment } from "../../src/environments";
import type { Queue, Snapshot, SubmissionAccepted, TranscriptPage } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";
import { activeThreadId } from "../../src/threads";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const project = scopeProject({ id: "ownership-project", label: "Ownership project", path: "/tmp" }, "local");

function page(threadId: string): TranscriptPage {
  return { threadId, messages: [], nextCursor: null, throughSeq: 1, truncated: false, totalMessages: 0, calls: [] };
}

function snapshot(threadId: string, queue: Queue | null = null): Snapshot {
  return {
    ...fixture,
    scope: { kind: "thread", threadId },
    throughSeq: 1,
    threads: {
      ...fixture.threads,
      items: [{ ...fixture.threads.items[0]!, id: threadId, title: threadId, run: null }],
    },
    transcript: page(threadId),
    queue,
    setup: null,
    jobs: [],
    runtime: null,
  };
}

function queued(threadId: string): Queue {
  return {
    threadId,
    steering: [],
    followUp: [{ id: "q-1", text: "Queued on the origin thread", promptText: "Queued on the origin thread", files: [] }],
    throughSeq: 1,
  };
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((success) => { resolve = success; });
  return { promise, resolve };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function until(predicate: () => boolean): Promise<void> {
  for (let count = 0; count < 300 && !predicate(); count++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert(predicate(), "Expected the pending operation to advance");
}

async function withEnvironment(check: (threadA: string, threadB: string) => Promise<void>): Promise<void> {
  await startEnvironment("local");
  const daemon = commandsForEnvironment("local");
  assert(daemon !== null, environmentSession("local")?.error || "Expected the isolated daemon");
  daemon.subscribe = async () => {};
  daemon.unsubscribe = () => {};
  const threadA = `ownership-a-${Date.now()}`;
  const threadB = `ownership-b-${Date.now()}`;
  try {
    projects.set({ [project.id]: project });
    applySnapshot(snapshot(threadA));
    applySnapshot(snapshot(threadB));
    await check(threadA, threadB);
  } finally {
    if (activeThreadId() !== null) dismissThread(activeThreadId()!);
    await stopEnvironment("local");
    clearProjection();
  }
}

async function checkQueueEditLandsInOriginSession() {
  await withEnvironment(async (threadA, threadB) => {
    applySnapshot(snapshot(threadA, queued(threadA)));
    const daemon = commandsForEnvironment("local")!;
    const pending = deferred<{ threadId: string; queue: { steering: string[]; followUp: string[] }; resent: number }>();
    daemon.replaceQueue = () => pending.promise;
    openThread(threadA);
    const row = { id: "q-1", kind: "followUp" as const, index: 0, text: "Queued on the origin thread", promptText: "Queued on the origin thread", files: [] };
    beginQueueEdit(row);
    openThread(threadB);
    changeComposerDraft("B's own draft");
    pending.resolve({ threadId: threadA, queue: { steering: [], followUp: [] }, resent: 0 });
    await until(() => editingQueueRow() === null);
    assert(draft() === "B's own draft", "The edit result must not overwrite the thread on screen");
    openThread(threadA);
    assert(draft() === "Queued on the origin thread", "The edited queue row belongs in the origin thread's draft");
    assert(editingQueueRow()?.id === "q-1", "The origin thread remembers it is editing its queue row");
    openThread(threadB);
  });
}

async function checkStopRunRestoresIntoOriginSession() {
  await withEnvironment(async (threadA, threadB) => {
    applySnapshot(snapshot(threadA, queued(threadA)));
    const daemon = commandsForEnvironment("local")!;
    const cleared = deferred<{ threadId: string; cleared: string[] }>();
    daemon.clearQueue = () => cleared.promise;
    daemon.abort = async () => ({ threadId: threadA, aborted: true });
    openThread(threadA);
    stopRun();
    openThread(threadB);
    changeComposerDraft("B stays untouched");
    cleared.resolve({ threadId: threadA, cleared: ["Queued on the origin thread"] });
    await until(() => draft() === "B stays untouched");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert(draft() === "B stays untouched", "Clearing the run must not write into another thread");
    openThread(threadA);
    assert(draft() === "Queued on the origin thread", "The cleared prompts return to the thread they belonged to");
    openThread(threadB);
  });
}

async function checkSentDraftIsNotRestoredAfterSwitch() {
  await withEnvironment(async (threadA, threadB) => {
    const daemon = commandsForEnvironment("local")!;
    const pending = deferred<SubmitAnswer>();
    let accepted: ((value: SubmissionAccepted) => void) | undefined;
    daemon.submit = (_input, onAccepted) => {
      accepted = onAccepted;
      return pending.promise;
    };
    openThread(threadA);
    changeComposerDraft("Sent from the origin thread");
    dispatchPrompt();
    await until(() => accepted !== undefined);
    openThread(threadB);
    const identity = { requestId: "req-1", commandId: "cmd-1", threadId: threadA, runId: "run-1", messageId: "msg-1" };
    accepted!(identity);
    pending.resolve({ threadId: threadA, disposition: null, runId: "run-1", messageId: "msg-1" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    openThread(threadA);
    assert(draft() === "", "Returning to the thread must not reload the prompt that was already sent");
    openThread(threadB);
  });
}

function Probe() {
  const result = signal("");
  const run = (check: () => Promise<void>) => {
    result.set("Checking");
    void check().then(() => result.set("Passed"), (error: Error) => result.set(error.message));
  };
  return (
    <View>
      <Button onPress={() => run(checkQueueEditLandsInOriginSession)}><Text>Check queue edit ownership</Text></Button>
      <Button onPress={() => run(checkStopRunRestoresIntoOriginSession)}><Text>Check stop run ownership</Text></Button>
      <Button onPress={() => run(checkSentDraftIsNotRestoredAfterSwitch)}><Text>Check sent draft not restored</Text></Button>
      <Text testID="result">{result()}</Text>
    </View>
  );
}

mount(Probe);
