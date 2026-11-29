/** Each session keeps its own composer box: switching threads never carries one
 * session's draft into another, and a draft keeps its own box across the same
 * trip. Opened from `tests/composer-sessions.test.tsx`. */
import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import {
  changeComposerDraft,
  dismissThread,
  draft,
  draftImages,
  openThread,
  projects,
  scopeProject,
  startNewThread,
} from "../../src/appModel";
import { activeThreadId } from "../../src/threads";
import { applySnapshot, clearProjection } from "../../src/daemonProjection";
import { commandsForEnvironment, environmentSession, startEnvironment, stopEnvironment } from "../../src/environments";
import type { Snapshot, TranscriptPage } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const project = scopeProject({ id: "composer-sessions-project", label: "Draft project", path: "/tmp" }, "local");

function page(threadId: string): TranscriptPage {
  return { threadId, messages: [], nextCursor: null, throughSeq: 1, truncated: false, totalMessages: 0, calls: [] };
}

function snapshot(threadId: string): Snapshot {
  return {
    ...fixture, scope: { kind: "thread", threadId }, throughSeq: 1,
    threads: {
      ...fixture.threads,
      items: [{ ...fixture.threads.items[0]!, id: threadId, title: threadId, run: null }],
    },
    transcript: page(threadId), queue: null, setup: null, jobs: [], runtime: null,
  };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function withEnvironment(check: (threadA: string, threadB: string) => Promise<void>): Promise<void> {
  await startEnvironment("local");
  const daemon = commandsForEnvironment("local");
  assert(daemon !== null, environmentSession("local")?.error || "Expected the isolated daemon");
  const threadA = `sessions-a-${Date.now()}`;
  const threadB = `sessions-b-${Date.now()}`;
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

async function checkThreadsKeepTheirBox() {
  await withEnvironment(async (threadA, threadB) => {
    openThread(threadA);
    changeComposerDraft("a's words");
    draftImages.set([{ id: "a-image", file: new File(["A"], "a.png", { type: "image/png" }), preview: "blob:a-image" }]);
    openThread(threadB);
    assert(draft() === "" && draftImages().length === 0, "Opening another thread should show its own box");
    openThread(threadA);
    assert(draft() === "a's words", "Returning to a thread should bring its box back");
    assert(draftImages().map((image) => image.id).join() === "a-image", "A thread's images travel with its box");
  });
}

async function checkTheDraftKeepsItsBox() {
  await withEnvironment(async (threadA) => {
    startNewThread(project.id);
    changeComposerDraft("draft words");
    openThread(threadA);
    assert(draft() === "", "The draft's box should not follow the thread in");
    startNewThread(project.id);
    assert(draft() === "draft words", "A draft keeps its own box across the trip");
  });
}

async function checkSameThreadKeepsTheBox() {
  await withEnvironment(async (threadA) => {
    openThread(threadA);
    changeComposerDraft("keep me");
    openThread(threadA);
    assert(draft() === "keep me", "Opening the same thread should not rewrite its box");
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
      <Button onPress={() => run(checkThreadsKeepTheirBox)}><Text>Check threads keep their box</Text></Button>
      <Button onPress={() => run(checkTheDraftKeepsItsBox)}><Text>Check the draft keeps its box</Text></Button>
      <Button onPress={() => run(checkSameThreadKeepsTheBox)}><Text>Check the same thread keeps its box</Text></Button>
      <Text testID="result">{result()}</Text>
    </View>
  );
}

mount(Probe);
