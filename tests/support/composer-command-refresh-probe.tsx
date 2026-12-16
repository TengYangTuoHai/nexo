/** The composer's command catalog is re-read when its process appears or restarts,
 * when the list opens again, and after a failed ask. Opened from
 * `tests/composer-command-refresh.test.tsx`. */
import { effect, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { availableCommands, completionToken } from "../../src/composerCompletion";
import {
  changeComposerDraft,
  dismissThread,
  draft,
  noteCompletionWord,
  openThread,
  projects,
  refreshCommands,
  scopeProject,
} from "../../src/appModel";
import { activeThreadId } from "../../src/threads";
import { applyEvent, applySnapshot, clearProjection } from "../../src/daemonProjection";
import { commandsForEnvironment, environmentSession, startEnvironment, stopEnvironment } from "../../src/environments";
import type { Runtime, Snapshot, TranscriptPage } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const project = scopeProject({ id: "completion-refresh-project", label: "Completion project", path: "/tmp" }, "local");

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

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function until(predicate: () => boolean): Promise<void> {
  for (let count = 0; count < 300 && !predicate(); count++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert(predicate(), "Expected the completion state to settle");
}

async function checkRefresh() {
  await startEnvironment("local");
  const daemon = commandsForEnvironment("local");
  assert(daemon !== null, environmentSession("local")?.error || "Expected the isolated daemon");
  const original = daemon.availableCommands;
  const subscribe = daemon.subscribe;
  const unsubscribe = daemon.unsubscribe;
  daemon.subscribe = async () => {};
  daemon.unsubscribe = () => {};
  let asked = 0;
  let catalog: string[] = [];
  let failOnce = false;
  daemon.availableCommands = async (id: string) => {
    asked += 1;
    if (failOnce) {
      failOnce = false;
      throw new Error("offline once");
    }
    return {
      threadId: id,
      data: { commands: catalog.map((name) => ({ name, description: "", source: null })) },
    };
  };
  const threadId = `completion-refresh-${Date.now()}`;
  try {
    projects.set({ [project.id]: project });
    applySnapshot(snapshot(threadId));
    openThread(threadId);
    changeComposerDraft("/");
    await until(() => asked === 1);
    assert(availableCommands().length === 0, "A thread with no live process should offer no commands");

    catalog = ["compact"];
    applyEvent({
      threadId, seq: 50, atMs: 50, epoch: null, epochSeq: null, commandId: null,
      body: { kind: "runtimeUpsert", runtime: runtime(threadId, "running", "epoch-1", 50) },
    });
    await until(() => asked === 2 && availableCommands().some((command) => command.name === "compact"));
    assert(activeThreadId() === threadId, "The thread should stay open");

    catalog = ["compact", "review"];
    changeComposerDraft("");
    changeComposerDraft("/re");
    await until(() => asked === 3 && availableCommands().some((command) => command.name === "review"));

    catalog = ["compact"];
    applyEvent({
      threadId, seq: 51, atMs: 51, epoch: null, epochSeq: null, commandId: null,
      body: { kind: "runtimeUpsert", runtime: runtime(threadId, "running", "epoch-2", 51) },
    });
    await until(() => asked === 4 && !availableCommands().some((command) => command.name === "review"));

    failOnce = true;
    changeComposerDraft("");
    changeComposerDraft("/c");
    await until(() => asked === 5);
    await new Promise((resolve) => setTimeout(resolve, 30));
    changeComposerDraft("/co");
    await until(() => asked === 6 && availableCommands().some((command) => command.name === "compact"));
  } finally {
    if (activeThreadId() !== null) dismissThread(activeThreadId()!);
    daemon.availableCommands = original;
    daemon.subscribe = subscribe;
    daemon.unsubscribe = unsubscribe;
    changeComposerDraft("");
    await stopEnvironment("local");
    clearProjection();
  }
}

function Probe() {
  /* Mirrors App.tsx's completion effect so runtime events re-ask the catalog. */
  effect(() => {
    const token = completionToken(draft());
    noteCompletionWord(token === null ? null : token.kind);
    if (token !== null && token.kind !== "file") refreshCommands();
  });
  const result = signal("");
  const run = () => {
    result.set("Checking");
    void checkRefresh().then(() => result.set("Passed"), (error: Error) => result.set(error.message));
  };
  return (
    <View>
      <Button onPress={run}><Text>Check command refresh</Text></Button>
      <Text testID="result">{result()}</Text>
    </View>
  );
}

mount(Probe);
