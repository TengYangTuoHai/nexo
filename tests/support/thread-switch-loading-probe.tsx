/** Two conversations already read, then a switch back to the first while its
 * fresh snapshot is held back: the cached transcript must not show in place of
 * the read. Opened from `tests/thread-loading-ui.test.tsx`. */
import { cleanup, effect, mount, signal, Text, View } from "nsh";
import { dismissThread, openThread, projects, scopeProject } from "../../src/appModel";
import { applySnapshot, clearProjection } from "../../src/daemonProjection";
import { commandsForEnvironment, environmentSession, startEnvironment, stopEnvironment } from "../../src/environments";
import type { Snapshot } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";
import { palette } from "../../src/theme";
import { activeThreadId } from "../../src/threads";
import { Transcript } from "../../src/transcript";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const project = scopeProject({ id: "thread-switch-project", label: "Switch project", path: "/tmp" }, "local");
const FIRST = "first-thread";
const SECOND = "second-thread";

function shellSnapshot(): Snapshot {
  const row = fixture.threads.items[0]!;
  const rowOf = (id: string) => ({ ...row, id, title: id, run: null, messageCount: 1 });
  return {
    ...fixture,
    subscriptionId: "s-shell-probe",
    scope: { kind: "shell", projectId: null },
    throughSeq: 20,
    threads: {
      items: [rowOf(FIRST), rowOf(SECOND)],
      nextCursor: null,
      throughSeq: 20,
      total: 2,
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

function threadSnapshot(
  id: string,
  throughSeq: number,
  messages: readonly { id: string; text: string }[],
): Snapshot {
  const row = fixture.threads.items[0]!;
  const template = fixture.transcript!.messages[0]!;
  return {
    ...fixture,
    subscriptionId: `s-thread-${id}-${throughSeq}`,
    scope: { kind: "thread", threadId: id },
    throughSeq,
    threads: {
      items: [{ ...row, id, title: id, run: null, messageCount: messages.length }],
      nextCursor: null,
      throughSeq,
      total: 1,
      truncated: false,
    },
    transcript: {
      threadId: id,
      messages: messages.map((message) => ({
        ...template,
        threadId: id,
        id: message.id,
        content: message.text,
        throughSeq,
      })),
      calls: [],
      nextCursor: null,
      throughSeq,
      truncated: false,
      totalMessages: messages.length,
    },
    queue: null,
    usage: null,
    jobs: [],
    runtime: null,
    setup: null,
  };
}

function Probe() {
  const failure = signal("");
  let launched = false;
  effect(() => {
    if (launched) return;
    launched = true;
    void (async () => {
      try {
        await startEnvironment("local");
        const daemon = commandsForEnvironment("local");
        if (daemon === null) throw new Error(environmentSession("local")?.error || "Expected the isolated daemon");
        /* Every read is held open until the probe applies its snapshot. */
        daemon.subscribe = () => new Promise<void>(() => {});
        daemon.unsubscribe = () => {};
        projects.set({ [project.id]: project });
        applySnapshot(shellSnapshot());
        openThread(FIRST);
        applySnapshot(threadSnapshot(FIRST, 21, [{ id: "first-cached", text: "Cached first" }]));
        openThread(SECOND);
        applySnapshot(threadSnapshot(SECOND, 22, [{ id: "second-loaded", text: "Loaded second" }]));
      } catch (error) {
        failure.set(error instanceof Error ? error.message : String(error));
      }
    })();
  });
  cleanup(() => {
    if (activeThreadId() !== null) dismissThread(activeThreadId()!);
    void stopEnvironment("local");
    clearProjection();
  });
  return (
    <View testID="probe" style={{ flex: 1, minHeight: 0, backgroundColor: palette.background }}>
      <If when={failure() !== ""}>
        <Text style={{ color: palette.error, fontSize: 13 }}>{failure()}</Text>
      </If>
      <View
        testID="probe-switch-back"
        onPress={() => openThread(FIRST)}
        hoverStyle={{ backgroundColor: palette.accent }}
        style={{ paddingHorizontal: 8, paddingVertical: 4 }}
      >
        <Text>switch back</Text>
      </View>
      <View
        testID="probe-arrive-fresh"
        onPress={() => applySnapshot(threadSnapshot(FIRST, 23, [
          { id: "first-cached", text: "Cached first" },
          { id: "first-fresh", text: "Fresh first" },
        ]))}
        hoverStyle={{ backgroundColor: palette.accent }}
        style={{ paddingHorizontal: 8, paddingVertical: 4 }}
      >
        <Text>arrive fresh</Text>
      </View>
      <Transcript />
    </View>
  );
}

mount(Probe);
