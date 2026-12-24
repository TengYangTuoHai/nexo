/** Focused mobile probe verifying that tasks and projects from disconnected,
 * connecting, or reconnecting hosts are hidden on both iOS and Android, and
 * appear only once their host session transitions to `live`. */

import { Text, View, mount } from "nsh";
import { Button, NavStack, createNavStack } from "nsh/base";
import { t } from "nsh/i18n";
import { applySnapshot } from "../../src/daemonProjection";
import { noteEnvironmentSessionForTest } from "../../src/environments";
import { android } from "../../src/platform";
import type { Snapshot } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";
import { projects, scopeProject } from "../../src/appModel";
import { restoreThemeAppearance } from "../../src/theme";
import { AndroidThreadsPane } from "../../src/mobile/android/ThreadsPane";
import { IosThreadsBody, buildIosThreadsHeader } from "../../src/mobile/ios/ThreadsPane";
import { IosPage, c } from "../../src/mobile/ios/ui";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const template = fixture.threads.items[0]!;
const nowMs = Date.now();

const ENV_LIVE = "studio-mac";
const ENV_REMOTE = "build-box";
const LIVE_THREAD_ID = "thread-live";
const REMOTE_THREAD_ID = "thread-remote";

const liveProject = scopeProject({ id: "proj-live", label: "nexo-nsh", path: "/work/nexo-nsh" }, ENV_LIVE);
const remoteProject = scopeProject({ id: "proj-remote", label: "build-srv", path: "/srv/build" }, ENV_REMOTE);

noteEnvironmentSessionForTest(ENV_LIVE, "live", { label: "Studio Mac" });
noteEnvironmentSessionForTest(ENV_REMOTE, "down", { label: "Build Box", error: "Connection refused" });

projects.set({
  [liveProject.id]: liveProject,
  [remoteProject.id]: remoteProject,
});

applySnapshot(
  {
    ...fixture,
    subscriptionId: "s-probe-live",
    scope: { kind: "shell", projectId: null },
    throughSeq: 10,
    threads: {
      items: [
        {
          ...template,
          id: LIVE_THREAD_ID,
          projectId: liveProject.daemonId,
          title: "Live host task",
          agent: "claude",
          status: "idle",
          settledAtMs: null,
          unsettledAtMs: null,
          pinnedAtMs: null,
          archivedAtMs: null,
          deletedAtMs: null,
          createdAtMs: nowMs - 120_000,
          updatedAtMs: nowMs - 60_000,
          run: null,
        },
      ],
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
    runtimes: [],
    setup: null,
  },
  ENV_LIVE,
);

applySnapshot(
  {
    ...fixture,
    subscriptionId: "s-probe-remote",
    scope: { kind: "shell", projectId: null },
    throughSeq: 10,
    threads: {
      items: [
        {
          ...template,
          id: REMOTE_THREAD_ID,
          projectId: remoteProject.daemonId,
          title: "Disconnected host task",
          agent: "codex",
          status: "idle",
          settledAtMs: null,
          unsettledAtMs: null,
          pinnedAtMs: null,
          archivedAtMs: null,
          deletedAtMs: null,
          createdAtMs: nowMs - 100_000,
          updatedAtMs: nowMs - 30_000,
          run: null,
        },
      ],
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
    runtimes: [],
    setup: null,
  },
  ENV_REMOTE,
);

void restoreThemeAppearance();

function ControlBar() {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 8 }}>
      <Button
        testID="set-remote-connecting"
        accessibilityLabel="set-remote-connecting"
        onPress={() => noteEnvironmentSessionForTest(ENV_REMOTE, "connecting")}
        style={{ paddingHorizontal: 8, paddingVertical: 4 }}
      >
        <Text style={{ fontSize: 11 }}>connecting</Text>
      </Button>
      <Button
        testID="set-remote-reconnecting"
        accessibilityLabel="set-remote-reconnecting"
        onPress={() => noteEnvironmentSessionForTest(ENV_REMOTE, "reconnecting")}
        style={{ paddingHorizontal: 8, paddingVertical: 4 }}
      >
        <Text style={{ fontSize: 11 }}>reconnecting</Text>
      </Button>
      <Button
        testID="set-remote-live"
        accessibilityLabel="set-remote-live"
        onPress={() => noteEnvironmentSessionForTest(ENV_REMOTE, "live")}
        style={{ paddingHorizontal: 8, paddingVertical: 4 }}
      >
        <Text style={{ fontSize: 11 }}>live</Text>
      </Button>
      <Button
        testID="set-remote-down"
        accessibilityLabel="set-remote-down"
        onPress={() => noteEnvironmentSessionForTest(ENV_REMOTE, "down", { error: "Connection refused" })}
        style={{ paddingHorizontal: 8, paddingVertical: 4 }}
      >
        <Text style={{ fontSize: 11 }}>down</Text>
      </Button>
      <Button
        testID="set-all-down"
        accessibilityLabel="set-all-down"
        onPress={() => {
          noteEnvironmentSessionForTest(ENV_LIVE, "down", { error: "Offline" });
          noteEnvironmentSessionForTest(ENV_REMOTE, "down", { error: "Connection refused" });
        }}
        style={{ paddingHorizontal: 8, paddingVertical: 4 }}
      >
        <Text style={{ fontSize: 11 }}>all-down</Text>
      </Button>
    </View>
  );
}

function Probe() {
  const stack = createNavStack<string>(["root"]);

  if (android) {
    return (
      <View style={{ flex: 1, minHeight: 0 }}>
        <View style={{ flex: 1, minHeight: 0 }}>
          <AndroidThreadsPane
            onNewThread={() => {}}
            onOpenDraft={() => {}}
            onSearchMessages={() => {}}
            onFilterProjects={() => {}}
            onSettings={() => {}}
            onMachines={() => {}}
          />
        </View>
        <ControlBar />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: c().groupedSurface }}>
      <View style={{ flex: 1, minHeight: 0 }}>
        <NavStack state={stack} style={{ flex: 1 }}>
          {() => {
            const header = () =>
              buildIosThreadsHeader({
                onNewThread: () => {},
                onFilterProjects: () => {},
                onSettings: () => {},
                onMachines: () => {},
              });
            return (
              <IosPage
                testID="threads-page"
                title={t("mobile.threads")}
                large
                backgroundColor={c().groupedSurface}
                iosLeftItems={header().iosLeftItems}
                iosRightItems={header().iosRightItems}
                left={header().left}
                right={header().right}
              >
                <IosThreadsBody
                  onOpenDraft={() => {}}
                  onSearchMessages={() => {}}
                  onMachines={() => {}}
                />
              </IosPage>
            );
          }}
        </NavStack>
      </View>
      <ControlBar />
    </View>
  );
}

mount(Probe);
