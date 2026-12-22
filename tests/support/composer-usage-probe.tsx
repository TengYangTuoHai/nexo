/** A synthetic thread with token, cache and context readings, so the composer's
 * stats and context ring can be reviewed without a real agent: on a desktop over
 * the isolated daemon, and on a phone, which has no local daemon to start, over
 * the projection alone. Opened from `tests/composer-stats-ui.test.tsx`. */
import { cleanup, effect, mount, signal, Text, View } from "nsh";
import { dismissThread, openThread, projects, scopeProject } from "../../src/appModel";
import { Composer } from "../../src/composerView";
import { applySnapshot, clearProjection } from "../../src/daemonProjection";
import { commandsForEnvironment, environmentSession, startEnvironment, stopEnvironment } from "../../src/environments";
import { localDaemon } from "../../src/platform";
import type { Snapshot } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";
import { activeThreadId } from "../../src/threads";
import { palette, restoreThemeAppearance } from "../../src/theme";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const THREAD = "composer-usage-thread";
const project = scopeProject({ id: "composer-usage-project", label: "Usage probe", path: "/repo/usage-probe" }, "local");
const template = fixture.threads.items[0]!;

function shellSnapshot(): Snapshot {
  return {
    ...fixture,
    subscriptionId: "s-composer-usage-shell",
    scope: { kind: "shell", projectId: null },
    throughSeq: 20,
    threads: {
      items: [{
        ...template,
        id: THREAD,
        projectId: project.daemonId,
        title: "Context usage",
        branch: "main",
        worktreePath: null,
        run: null,
        messageCount: 1,
      }],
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
  const shell = shellSnapshot();
  const reply = fixture.transcript!.messages[1]!;
  return {
    ...shell,
    subscriptionId: "s-composer-usage-thread",
    scope: { kind: "thread", threadId: THREAD },
    throughSeq: 21,
    threads: { ...shell.threads, throughSeq: 21 },
    transcript: {
      threadId: THREAD,
      messages: [{
        ...reply,
        threadId: THREAD,
        id: "usage-reply",
        runId: "run-usage",
        content: "A measured reply.",
        outputTokens: 30,
        durationMs: 3000,
        throughSeq: 20,
        streaming: false,
      }],
      calls: [],
      nextCursor: null,
      throughSeq: 21,
      truncated: false,
      totalMessages: 1,
    },
    usage: {
      threadId: THREAD,
      throughSeq: 21,
      contextUsed: 78_000,
      contextSize: 200_000,
      inputTokens: 9_000,
      outputTokens: 500,
      cacheReadTokens: 1_000,
      cacheWriteTokens: 0,
    },
  };
}

const failure = signal("");
let launched = false;
void restoreThemeAppearance();

function Probe() {
  effect(() => {
    if (launched) return;
    launched = true;
    void (async () => {
      /* A phone has no local daemon (`localDaemon` is the desktop's): the
       * projection below is the whole source of the readings there. */
      if (localDaemon) {
        await startEnvironment("local");
        const daemon = commandsForEnvironment("local");
        if (daemon === null) throw new Error(environmentSession("local")?.error ?? "Expected the isolated daemon");
        /* The probe owns the projection; no live snapshot may replace it. */
        daemon.subscribe = () => new Promise<void>(() => {});
        daemon.unsubscribe = () => {};
      }
      projects.set({ [project.id]: project });
      applySnapshot(shellSnapshot());
      openThread(THREAD);
      applySnapshot(threadSnapshot());
    })().catch((error: unknown) => {
      failure.set(error instanceof Error ? error.message : String(error));
    });
  });
  cleanup(() => {
    if (activeThreadId() !== null) dismissThread(activeThreadId()!);
    void stopEnvironment("local");
    clearProjection();
  });
  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: palette.background }}>
      <If when={failure() !== ""}>
        <Text testID="probe-error" style={{ color: palette.errorForeground, fontSize: 13 }}>{failure()}</Text>
      </If>
      <View style={{ flex: 1, minHeight: 0 }} />
      <View style={{ paddingHorizontal: 24, paddingBottom: 16 }}>
        <Composer autoFocus={false} />
      </View>
    </View>
  );
}

mount(Probe);
