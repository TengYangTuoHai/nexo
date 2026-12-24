/** Focused Android Material 3 probe covering phone thread header alignment,
 * tablet collapsible two-pane layout, model picker sheet, thread details sheet,
 * and workspace changes page without touching a live daemon. */

import { LayoutAnimation, mount, signal, View, windowSize } from "nsh";
import { NavPage, NavStack, createNavStack } from "nsh/base";
import { applySnapshot } from "../../src/daemonProjection";
import { noteEnvironmentSessionForTest } from "../../src/environments";
import type { Snapshot } from "../../src/protocol";
import { PROTOCOL_FIXTURES } from "../../src/protocolFixtures";
import { activeThreadId, setActiveThread } from "../../src/threads";
import { noteAvailableModels, noteThinkingLevels, type CatalogModel } from "../../src/modelCatalog";
import { noteWorkModes, availableWorkModes } from "../../src/permissions";
import {
  closeModelPicker,
  composerThinkingLevel,
  currentShell,
  modelMenuOpen,
  projects,
  scopeProject,
  threadWorkMode,
} from "../../src/appModel";
import { MOTION, duration } from "../../src/motion";
import { m3, restoreThemeAppearance } from "../../src/theme";
import { AndroidThreadsPane } from "../../src/mobile/android/ThreadsPane";
import { AndroidThreadPane } from "../../src/mobile/android/ThreadPane";
import { AndroidModelPickerSheet } from "../../src/mobile/android/ModelPickerSheet";
import { AndroidThreadDetailsSheet } from "../../src/mobile/android/Sheets";
import { AndroidWorkspaceChangesPage } from "../../src/mobile/android/WorkspacePages";
import { TABLET_MIN_WIDTH } from "../../src/mobile/android/ui";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const ENV_ID = "http:probe";
const THREAD_ID = "thread-mobile-probe";
const project = scopeProject({ id: "proj-1", label: "nexo-nsh", path: "/Volumes/T7-1T/dev/code/nexo-nsh" }, ENV_ID);

const MODELS: CatalogModel[] = [
  { agent: "claude", provider: "anthropic", id: "claude-opus-4-6", name: "Claude Opus 4.6", levels: ["low", "medium", "high"] },
  { agent: "claude", provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", levels: ["low", "medium", "high"] },
  { agent: "claude", provider: "anthropic", id: "claude-haiku-4-5", name: "Claude Haiku 4.5", levels: ["low", "medium"] },
];

noteEnvironmentSessionForTest(ENV_ID, "live", { label: "Studio Mac" });

projects.set({ [project.id]: project });

const template = fixture.threads.items[0]!;
applySnapshot(
  {
    ...fixture,
    subscriptionId: "s-mobile-probe",
    scope: { kind: "thread", threadId: THREAD_ID },
    throughSeq: 10,
    threads: {
      items: [
        {
          ...template,
          id: THREAD_ID,
          projectId: project.daemonId,
          title: "统一 Android Material 3 设计语言",
          agent: "claude",
          model: { provider: "anthropic", id: "claude-opus-4-6", name: "Claude Opus 4.6" },
          thinkingLevel: "high",
          workMode: "acceptEdits",
          branch: "main",
          worktreePath: null,
          sessionId: "sess-probe-1",
          run: null,
        },
      ],
      nextCursor: null,
      throughSeq: 10,
      total: 1,
      truncated: false,
    },
    queue: null,
    usage: {
      threadId: THREAD_ID,
      throughSeq: 10,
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

setActiveThread(THREAD_ID);
noteAvailableModels("claude", { models: MODELS });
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

const selectedModel = signal<CatalogModel>(MODELS[0]);
const selectedLevel = signal<string | null>("high");
const selectedMode = signal("acceptEdits");
const detailsOpen = signal(false);
const sidebarOpen = signal(true);

void restoreThemeAppearance();

function Probe() {
  const stack = createNavStack<string>(["root", THREAD_ID]);
  const isTablet = () => windowSize().width >= TABLET_MIN_WIDTH;
  const sidebarWidth = () => Math.min(360, Math.max(300, Math.round(windowSize().width * 0.34)));

  const toggleSidebar = () => {
    LayoutAnimation.configureNext({
      duration: duration(MOTION.base),
      update: { type: "easeInEaseOut" },
      create: { type: "easeOut", property: "opacity" },
      delete: { type: "easeIn", property: "opacity" },
    });
    sidebarOpen.set(!sidebarOpen());
  };

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}>
      {isTablet() ? (
        <View testID="tablet-split-layout" style={{ flex: 1, minHeight: 0, flexDirection: "row", backgroundColor: m3.surface }}>
          {sidebarOpen() ? (
            <View
              testID="tablet-sidebar-pane"
              style={{
                width: sidebarWidth(),
                flexShrink: 0,
                minHeight: 0,
                borderRightWidth: 1,
                borderRightColor: m3.outlineVariant,
                backgroundColor: m3.surfaceContainerLow,
              }}
            >
              <AndroidThreadsPane
                tablet
                onCollapseSidebar={toggleSidebar}
                onNewThread={() => {}}
                onOpenDraft={() => {}}
                onSearchMessages={() => {}}
                onFilterProjects={() => {}}
                onSettings={() => {}}
                onMachines={() => {}}
              />
            </View>
          ) : null}
          <View testID="tablet-detail-pane" style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <AndroidThreadPane
              id={THREAD_ID}
              tablet
              sidebarCollapsed={!sidebarOpen()}
              onExpandSidebar={toggleSidebar}
              onDetails={() => detailsOpen.set(true)}
              onChanges={() => {}}
              onJobs={() => {}}
            />
          </View>
        </View>
      ) : (
        <NavStack state={stack} style={{ flex: 1 }}>
          {(route) =>
            route === "root" ? (
              <NavPage testID="probe-root" title="Root" headerVisible={false} style={{ flex: 1 }} />
            ) : route === "changes" ? (
              <AndroidWorkspaceChangesPage threadId={THREAD_ID} onBack={() => stack.pop()} />
            ) : (
              <NavPage testID="probe-thread" title="Thread" headerVisible={false} style={{ flex: 1 }}>
                <AndroidThreadPane
                  id={route}
                  onBack={() => stack.setRoutes(["root"])}
                  onDetails={() => detailsOpen.set(true)}
                  onChanges={() => stack.push("changes")}
                  onJobs={() => {}}
                />
              </NavPage>
            )
          }
        </NavStack>
      )}

      {modelMenuOpen() ? (
        <AndroidModelPickerSheet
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
        <AndroidThreadDetailsSheet
          id={THREAD_ID}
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
