/** A conversation whose snapshot is held back for a few seconds, so the loading
 * placeholder can be read and screenshotted before the transcript arrives. Opened
 * from `tests/thread-loading-ui.test.tsx`. */
import { cleanup, effect, mount, signal, Text, View } from "nsh";
import { dismissThread, openThread, projects, scopeProject } from "../../src/appModel";
import { applySnapshot, clearProjection } from "../../src/daemonProjection";
import { commandsForEnvironment, environmentSession, startEnvironment, stopEnvironment } from "../../src/environments";
import type { Snapshot, TranscriptPage } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";
import { palette } from "../../src/theme";
import { activeThreadId } from "../../src/threads";
import { Transcript } from "../../src/transcript";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const project = scopeProject({ id: "thread-loading-project", label: "Loading project", path: "/tmp" }, "local");
const THREAD = "loading-thread";
const REPLY = "The conversation arrived";

function shellSnapshot(): Snapshot {
  const row = fixture.threads.items[0]!;
  return {
    ...fixture,
    subscriptionId: "s-shell-probe",
    scope: { kind: "shell", projectId: null },
    throughSeq: 20,
    threads: {
      items: [{ ...row, id: THREAD, title: THREAD, run: null, messageCount: 1 }],
      nextCursor: null,
      throughSeq: 20,
      total: 1,
      truncated: false,
    },
    transcript: null,
    queue: null,
    usage: null,
    jobs: [],
    runtime: null,
    setup: null,
  };
}

function threadSnapshot(): Snapshot {
  const row = fixture.threads.items[0]!;
  const template = fixture.transcript!.messages[0]!;
  const transcript: TranscriptPage = {
    threadId: THREAD,
    messages: [{ ...template, threadId: THREAD, id: "loaded-message", content: REPLY, throughSeq: 21 }],
    calls: [],
    nextCursor: null,
    throughSeq: 21,
    truncated: false,
    totalMessages: 1,
  };
  return {
    ...fixture,
    subscriptionId: "s-thread-probe",
    scope: { kind: "thread", threadId: THREAD },
    throughSeq: 21,
    threads: {
      items: [{ ...row, id: THREAD, title: THREAD, run: null, messageCount: 1 }],
      nextCursor: null,
      throughSeq: 21,
      total: 1,
      truncated: false,
    },
    transcript,
    queue: null,
    usage: null,
    jobs: [],
    runtime: null,
    setup: null,
  };
}

function Probe() {
  const failure = signal("");
  let timer: ReturnType<typeof setTimeout> | null = null;
  let launched = false;
  effect(() => {
    if (launched) return;
    launched = true;
    void (async () => {
      try {
        await startEnvironment("local");
        const daemon = commandsForEnvironment("local");
        if (daemon === null) throw new Error(environmentSession("local")?.error || "Expected the isolated daemon");
        /* The read is held open: the loading state ends when the snapshot lands. */
        daemon.subscribe = () => new Promise<void>(() => {});
        daemon.unsubscribe = () => {};
        projects.set({ [project.id]: project });
        applySnapshot(shellSnapshot());
        openThread(THREAD);
        timer = setTimeout(() => applySnapshot(threadSnapshot()), 4000);
      } catch (error) {
        failure.set(error instanceof Error ? error.message : String(error));
      }
    })();
  });
  cleanup(() => {
    if (timer !== null) clearTimeout(timer);
    if (activeThreadId() !== null) dismissThread(activeThreadId()!);
    void stopEnvironment("local");
    clearProjection();
  });
  return (
    <View testID="probe" style={{ flex: 1, minHeight: 0, backgroundColor: palette.background }}>
      <If when={failure() !== ""}>
        <Text style={{ color: palette.error, fontSize: 13 }}>{failure()}</Text>
      </If>
      <Transcript />
    </View>
  );
}

mount(Probe);
