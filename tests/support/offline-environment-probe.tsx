/** A remote thread whose environment is offline: first with no cached messages
 * (showing the offline notice and reconnect action), then with cached messages
 * (staying readable while the composer stays read-only with a reconnect action). */
import { mount, signal, Text, View } from "nsh";
import { openThread, projects, scopeProject } from "../../src/appModel";
import { Composer } from "../../src/composerView";
import { applySnapshot } from "../../src/daemonProjection";
import type { Snapshot, TranscriptPage } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";
import { palette } from "../../src/theme";
import { Transcript } from "../../src/transcript";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const ENV = "build-box";
const THREAD = "offline-remote-thread";
const CACHED_REPLY = "Cached reply from before the disconnect";
const project = scopeProject({ id: "offline-project", label: "Build App", path: "/srv/app" }, ENV);

function shellSnapshot(): Snapshot {
  const row = fixture.threads.items[0]!;
  return {
    ...fixture,
    subscriptionId: "s-offline-shell",
    scope: { kind: "shell", projectId: null },
    throughSeq: 10,
    threads: {
      items: [{ ...row, id: THREAD, title: "Deploy staging cluster", projectId: project.daemonId, run: null, messageCount: 1 }],
      nextCursor: null,
      throughSeq: 10,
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

function cachedThreadSnapshot(): Snapshot {
  const row = fixture.threads.items[0]!;
  const template = fixture.transcript!.messages[0]!;
  const transcript: TranscriptPage = {
    threadId: THREAD,
    messages: [{ ...template, threadId: THREAD, id: "cached-msg", content: CACHED_REPLY, throughSeq: 11 }],
    calls: [],
    nextCursor: null,
    throughSeq: 11,
    truncated: false,
    totalMessages: 1,
  };
  return {
    ...shellSnapshot(),
    subscriptionId: "s-offline-thread",
    scope: { kind: "thread", threadId: THREAD },
    throughSeq: 11,
    transcript,
  };
}

projects.set({ [project.id]: project });
applySnapshot(shellSnapshot(), ENV);
openThread(THREAD, ENV);

function Probe() {
  const loaded = signal(false);
  return (
    <View style={{ flex: 1, backgroundColor: palette.background }}>
      <View
        testID="load-cached-messages"
        onPress={() => {
          applySnapshot(cachedThreadSnapshot(), ENV);
          loaded.set(true);
        }}
        style={{ paddingHorizontal: 12, paddingVertical: 6 }}
      >
        <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>
          {loaded() ? "cached" : "empty"}
        </Text>
      </View>
      <Transcript />
      <View style={{ paddingHorizontal: 24, paddingBottom: 16 }}>
        <Composer autoFocus={false} />
      </View>
    </View>
  );
}

mount(Probe);
