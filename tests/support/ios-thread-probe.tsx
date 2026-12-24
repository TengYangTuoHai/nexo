/** Focused iOS / iPadOS probe exercising the real `IosShell` visual stack:
 * - Apple UIKit colors (`iosTheme`) and borderless `insetGrouped` cards
 * - native `headerLargeTitle` + borderless iOS search pill inside `<List>`
 * - redesigned iOS-native composer + model picker sheet + details sheet
 * - all session states + 30 settled threads (no truncation cap) + remote host + agent icons
 * - responsive iPhone single-pane NavStack vs iPad >= 840pt two-pane split
 */

import { View, effect, mount, signal, windowSize } from "nsh";
import { NavStack, createNavStack } from "nsh/base";
import { t } from "nsh/i18n";
import { applySnapshot } from "../../src/daemonProjection";
import { noteEnvironmentSessionForTest } from "../../src/environments";
import type { Runtime, Snapshot } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";
import { activeThreadId, setActiveThread } from "../../src/threads";
import { noteAvailableModels, noteThinkingLevels, type CatalogModel } from "../../src/modelCatalog";
import { availableWorkModes, noteWorkModes } from "../../src/permissions";
import {
  closeModelPicker,
  composerThinkingLevel,
  currentShell,
  modelMenuOpen,
  projects,
  scopeProject,
  threadWorkMode,
} from "../../src/appModel";
import { restoreThemeAppearance } from "../../src/theme";
import { IosThreadsBody, IosThreadsSidebar, buildIosThreadsHeader } from "../../src/mobile/ios/ThreadsPane";
import { IosEmptySplitPane, IosThreadPage, IosThreadSplitPane } from "../../src/mobile/ios/ThreadPane";
import { IosModelPickerSheet } from "../../src/mobile/ios/ModelPickerSheet";
import { IosProjectFilterSheet, IosThreadDetailsSheet } from "../../src/mobile/ios/Sheets";
import { IosWorkspaceChangesPage } from "../../src/mobile/ios/WorkspacePages";
import { IosLanguagePage, IosSettingsPage } from "../../src/mobile/ios/SettingsPages";
import { IosMachineFormPage, IosMachinesPage, beginIosMachineEdit, beginIosMachines } from "../../src/mobile/ios/MachinesPages";
import { IosPage, c, hapticSelection } from "../../src/mobile/ios/ui";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const ENV_ID = "Studio Mac";
const WORKING_ID = "thread-ios-working";
const WAITING_ID = "thread-ios-waiting";
const INPUT_ID = "thread-ios-input";
const IDLE_ID = "thread-ios-idle";
const SETTLED_COUNT = 30;
const WIDE_BREAKPOINT = 840;

const projectA = scopeProject({ id: "proj-1", label: "nexo-nsh", path: "/Volumes/T7-1T/dev/code/nexo-nsh" }, ENV_ID);
const projectB = scopeProject({ id: "proj-2", label: "t3-code", path: "/Volumes/T7-1T/dev/code/t3-code" }, ENV_ID);

const MODELS: CatalogModel[] = [
  { agent: "claude", provider: "anthropic", id: "claude-opus-4-6", name: "Claude Opus 4.6", levels: ["low", "medium", "high"] },
  { agent: "claude", provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", levels: ["low", "medium", "high"] },
  { agent: "claude", provider: "anthropic", id: "claude-haiku-4-5", name: "Claude Haiku 4.5", levels: ["low", "medium"] },
  { agent: "codex", provider: "openai", id: "gpt-5.4", name: "GPT-5.4", levels: ["low", "medium", "high"] },
];

noteEnvironmentSessionForTest(ENV_ID, "live", { label: ENV_ID });

projects.set({
  [projectA.id]: projectA,
  [projectB.id]: projectB,
});

const template = fixture.threads.items[0]!;
const nowMs = Date.now();

const settledItems = Array.from({ length: SETTLED_COUNT }, (_, idx) => {
  const num = idx + 1;
  return {
    ...template,
    id: `thread-ios-settled-${num}`,
    projectId: idx % 2 === 0 ? projectA.daemonId : projectB.daemonId,
    title: `Settled task #${num}`,
    agent: (idx % 3 === 0 ? "claude" : idx % 3 === 1 ? "codex" : "pi") as "claude" | "codex" | "pi",
    model: { provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    thinkingLevel: "medium",
    workMode: "default",
    branch: "main",
    worktreePath: null,
    status: "idle" as const,
    settledAtMs: nowMs - (idx + 2) * 3_600_000,
    unsettledAtMs: null,
    pinnedAtMs: null,
    archivedAtMs: null,
    deletedAtMs: null,
    createdAtMs: nowMs - (idx + 4) * 3_600_000,
    updatedAtMs: nowMs - (idx + 2) * 3_600_000,
    run: null,
  };
});

const allItems = [
  {
    ...template,
    id: WORKING_ID,
    projectId: projectA.daemonId,
    title: "Unify iOS native HIG shell",
    agent: "claude" as const,
    model: { provider: "anthropic", id: "claude-opus-4-6", name: "Claude Opus 4.6" },
    thinkingLevel: "high",
    workMode: "acceptEdits",
    branch: "feat/ios-hig",
    worktreePath: null,
    status: "running" as const,
    settledAtMs: null,
    unsettledAtMs: null,
    pinnedAtMs: nowMs - 60_000,
    archivedAtMs: null,
    deletedAtMs: null,
    createdAtMs: nowMs - 300_000,
    updatedAtMs: nowMs - 10_000,
    run: {
      id: "run-working",
      threadId: WORKING_ID,
      status: "running" as const,
      requestedAtMs: nowMs - 45_000,
      startedAtMs: nowMs - 42_000,
      completedAtMs: null,
      outcomeUnknown: false,
    },
  },
  {
    ...template,
    id: WAITING_ID,
    projectId: projectB.daemonId,
    title: "Audit split-view viewport transitions",
    agent: "codex" as const,
    model: { provider: "openai", id: "gpt-5.4", name: "GPT-5.4" },
    thinkingLevel: "medium",
    workMode: "default",
    branch: "main",
    worktreePath: null,
    status: "waiting" as const,
    settledAtMs: null,
    unsettledAtMs: null,
    pinnedAtMs: null,
    archivedAtMs: null,
    deletedAtMs: null,
    createdAtMs: nowMs - 600_000,
    updatedAtMs: nowMs - 120_000,
    run: {
      id: "run-waiting",
      threadId: WAITING_ID,
      status: "waiting" as const,
      requestedAtMs: nowMs - 125_000,
      startedAtMs: nowMs - 120_000,
      completedAtMs: null,
      outcomeUnknown: false,
    },
  },
  {
    ...template,
    id: INPUT_ID,
    projectId: projectA.daemonId,
    title: "Confirm deployment approval",
    agent: "pi" as const,
    model: { provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    thinkingLevel: "low",
    workMode: "default",
    branch: "release",
    worktreePath: null,
    status: "waiting" as const,
    settledAtMs: null,
    unsettledAtMs: null,
    pinnedAtMs: null,
    archivedAtMs: null,
    deletedAtMs: null,
    createdAtMs: nowMs - 900_000,
    updatedAtMs: nowMs - 180_000,
    run: {
      id: "run-waiting-input",
      threadId: INPUT_ID,
      status: "waiting" as const,
      requestedAtMs: nowMs - 180_000,
      startedAtMs: nowMs - 179_000,
      completedAtMs: null,
      outcomeUnknown: false,
    },
  },
  {
    ...template,
    id: IDLE_ID,
    projectId: projectA.daemonId,
    title: "Plan the sidebar hover",
    agent: "claude" as const,
    model: { provider: "anthropic", id: "claude-opus-4-6", name: "Claude Opus 4.6" },
    thinkingLevel: "high",
    workMode: "acceptEdits",
    branch: "main",
    worktreePath: null,
    sessionId: "sess-ios-probe",
    status: "idle" as const,
    settledAtMs: null,
    unsettledAtMs: null,
    pinnedAtMs: null,
    archivedAtMs: null,
    deletedAtMs: null,
    createdAtMs: nowMs - 1_200_000,
    updatedAtMs: nowMs - 600_000,
    run: null,
  },
  ...settledItems,
];

const inputRuntime: Runtime = {
  id: "runtime-input",
  threadId: INPUT_ID,
  state: "waiting",
  epoch: "1",
  startedAtMs: nowMs - 179_000,
  lastError: null,
  dialog: {
    id: "dialog-input",
    kind: "confirm",
    title: "Deploy release?",
    message: "Approve the deployment?",
    placeholder: null,
    prefill: null,
    options: [],
    questions: [],
    timeoutMs: null,
    askedAtMs: nowMs - 10_000,
  },
  throughSeq: 40,
};

applySnapshot(
  {
    ...fixture,
    subscriptionId: "s-ios-probe-shell",
    scope: { kind: "shell", projectId: null },
    throughSeq: 40,
    threads: {
      items: allItems,
      nextCursor: null,
      throughSeq: 40,
      total: allItems.length,
      truncated: false,
    },
    transcript: null,
    queue: null,
    usage: null,
    jobs: [],
    runtime: null,
    runtimes: [inputRuntime],
    setup: null,
  },
  ENV_ID,
);

applySnapshot(
  {
    ...fixture,
    subscriptionId: "s-ios-probe-thread",
    scope: { kind: "thread", threadId: IDLE_ID },
    throughSeq: 40,
    threads: {
      items: [allItems[3]!],
      nextCursor: null,
      throughSeq: 40,
      total: 1,
      truncated: false,
    },
    queue: null,
    usage: {
      threadId: IDLE_ID,
      throughSeq: 40,
      contextUsed: 42_000,
      contextSize: 200_000,
      inputTokens: 18_500,
      outputTokens: 6_200,
      cacheReadTokens: 12_000,
      cacheWriteTokens: null,
    },
    jobs: [],
    runtime: null,
    setup: null,
  },
  ENV_ID,
);

noteAvailableModels("claude", { models: MODELS.filter((m) => m.agent === "claude") });
noteAvailableModels("codex", { models: MODELS.filter((m) => m.agent === "codex") });
noteThinkingLevels({ levels: ["low", "medium", "high"] });
noteWorkModes(
  {
    modes: [
      { id: "default", name: "Default", description: "Ask before running commands and edits." },
      { id: "acceptEdits", name: "Accept edits", description: "Auto-approve file edits." },
      { id: "bypassPermissions", name: "Bypass", description: "Run without asking." },
    ],
  },
  "claude",
);

const selectedModel = signal<CatalogModel>(MODELS[0]!);
const selectedLevel = signal<string | null>("high");
const selectedMode = signal("acceptEdits");
const detailsOpen = signal(false);
const filterOpen = signal(false);

void restoreThemeAppearance();

function Probe() {
  const stack = createNavStack<string>(["root"]);
  const measuredWidth = signal<number | null>(null);
  const sidebarCollapsed = signal(false);
  const wide = () => (measuredWidth() ?? windowSize().width) >= WIDE_BREAKPOINT;

  effect(() => {
    const open = activeThreadId();
    const isWide = wide();
    const routes = stack.routes();

    if (isWide) {
      if (routes.length === 2 && routes[0] === "root" && routes[1]!.startsWith("thread:")) {
        stack.setRoutes(["root"]);
      }
      return;
    }

    const onlyRootOrThread =
      routes.length === 1
        ? routes[0] === "root"
        : routes.length === 2 && routes[0] === "root" && routes[1]!.startsWith("thread:");
    if (!onlyRootOrThread) return;

    if (open !== null) {
      const target = `thread:${open}`;
      if (routes.length !== 2 || routes[1] !== target) {
        stack.setRoutes(["root", target]);
      }
    } else if (routes.length === 2) {
      stack.setRoutes(["root"]);
    }
  });

  return (
    <View
      onLayout={(event) => {
        const width = event.bounds.size.width;
        if (width > 0 && measuredWidth() !== width) measuredWidth.set(width);
      }}
      style={{ flex: 1, minHeight: 0, backgroundColor: c().groupedSurface }}
    >
      <NavStack state={stack} style={{ flex: 1 }}>
        {(route) => {
          if (route === "root") {
            const header = () =>
              buildIosThreadsHeader({
                onNewThread: () => {},
                onFilterProjects: () => filterOpen.set(true),
                onSettings: () => stack.push("settings"),
                onMachines: () => {
                  beginIosMachines();
                  stack.push("machines");
                },
              });

            return (
              <IosPage
                testID="threads-page"
                title={t("mobile.threads")}
                large={!wide()}
                headerVisible={!wide()}
                backTitle={t("mobile.threads")}
                backgroundColor={c().groupedSurface}
                iosLeftItems={wide() ? undefined : header().iosLeftItems}
                iosRightItems={wide() ? undefined : header().iosRightItems}
                left={wide() ? undefined : header().left}
                right={wide() ? undefined : header().right}
              >
                <View style={{ flex: 1, minHeight: 0, backgroundColor: c().groupedSurface }}>
                  <If when={!wide()}>
                    <IosThreadsBody
                      onOpenDraft={() => {}}
                      onSearchMessages={() => {}}
                      onMachines={() => {
                        beginIosMachines();
                        stack.push("machines");
                      }}
                    />
                  </If>
                  <If when={wide()}>
                    <View
                      testID="tablet-split-layout"
                      style={{ flex: 1, minHeight: 0, flexDirection: "row", backgroundColor: c().groupedSurface }}
                    >
                      <If when={!sidebarCollapsed()}>
                        <IosThreadsSidebar
                          onNewThread={() => {}}
                          onOpenDraft={() => {}}
                          onSearchMessages={() => {}}
                          onFilterProjects={() => filterOpen.set(true)}
                          onSettings={() => stack.push("settings")}
                          onMachines={() => {
                            beginIosMachines();
                            stack.push("machines");
                          }}
                        />
                      </If>
                      <If when={activeThreadId() !== null}>
                        <IosThreadSplitPane
                          id={activeThreadId() ?? IDLE_ID}
                          sidebarCollapsed={sidebarCollapsed()}
                          onToggleSidebar={() => {
                            hapticSelection();
                            sidebarCollapsed.set(!sidebarCollapsed());
                          }}
                          onDetails={() => detailsOpen.set(true)}
                          onChanges={() => stack.push("changes")}
                          onJobs={() => {}}
                        />
                      </If>
                      <If when={activeThreadId() === null}>
                        <IosEmptySplitPane
                          hasMachines={true}
                          sidebarCollapsed={sidebarCollapsed()}
                          onToggleSidebar={() => {
                            hapticSelection();
                            sidebarCollapsed.set(!sidebarCollapsed());
                          }}
                          onNewThread={() => {}}
                          onMachines={() => {}}
                        />
                      </If>
                    </View>
                  </If>
                </View>
              </IosPage>
            );
          }
          if (route.startsWith("thread:")) {
            const id = route.slice("thread:".length);
            return (
              <IosThreadPage
                id={id}
                onBack={() => setActiveThread(null)}
                onDetails={() => detailsOpen.set(true)}
                onChanges={() => stack.push("changes")}
                onJobs={() => {}}
              />
            );
          }
          if (route === "changes") {
            return <IosWorkspaceChangesPage threadId={activeThreadId() ?? IDLE_ID} />;
          }
          if (route === "settings") {
            return (
              <IosSettingsPage
                onOpenMachines={() => {
                  beginIosMachines();
                  stack.push("machines");
                }}
                onOpenLanguage={() => stack.push("settings:language")}
                onOpenUsage={() => {}}
              />
            );
          }
          if (route === "settings:language") {
            return <IosLanguagePage onBack={() => stack.pop()} />;
          }
          if (route === "machines") {
            return (
              <IosMachinesPage
                onAddSsh={() => {
                  beginIosMachineEdit(null);
                  stack.push("machines:edit");
                }}
                onEditSsh={() => {}}
                onOpenHttp={() => {}}
                onPair={() => {}}
                onOpenKeys={() => {}}
              />
            );
          }
          if (route === "machines:edit") {
            return (
              <IosMachineFormPage
                onSaved={() => stack.pop()}
                onPickKey={() => {}}
                onPickJump={() => {}}
              />
            );
          }
          return <View style={{ flex: 1, backgroundColor: c().groupedSurface }} />;
        }}
      </NavStack>

      {filterOpen() ? <IosProjectFilterSheet close={() => filterOpen.set(false)} /> : null}

      {modelMenuOpen() ? (
        <IosModelPickerSheet
          agent={currentShell()?.agent ?? "claude"}
          hasThread={activeThreadId() !== null}
          current={selectedModel()}
          currentLevel={selectedLevel() ?? composerThinkingLevel()}
          onPickModel={(model) => selectedModel.set(model)}
          onPickLevel={(level) => selectedLevel.set(level)}
          agentPreset={() => null}
          onPickAgentPreset={() => {}}
          workMode={() => selectedMode() || threadWorkMode()}
          workOptions={availableWorkModes()}
          onPickWorkMode={(mode) => selectedMode.set(mode)}
          onClose={closeModelPicker}
        />
      ) : null}

      {detailsOpen() ? (
        <IosThreadDetailsSheet
          id={activeThreadId() ?? IDLE_ID}
          onOpenChanges={() => stack.push("changes")}
          onOpenScripts={() => {}}
          onOpenJobs={() => {}}
          close={() => detailsOpen.set(false)}
        />
      ) : null}
    </View>
  );
}

mount(Probe);
