/** Focused mobile probe for Android thread header alignment, model picker sheet,
 * and thread details sheet without touching a live daemon. */

import { mount, signal, View } from "nsh";
import { NavStack, createNavStack } from "nsh/base";
import { applySnapshot } from "../../src/daemonProjection";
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
import { ThreadDetailsSheet, ThreadPage } from "../../src/mobile/ThreadPage";
import { ModelPickerSheet } from "../../src/mobile/ModelPickerSheet";
import { c } from "../../src/mobile/components";
import { restoreThemeAppearance } from "../../src/theme";

const fixture = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;
const ENV_ID = "http:probe";
const THREAD_ID = "thread-mobile-probe";
const project = scopeProject({ id: "proj-1", label: "nexo-nsh", path: "/Volumes/T7-1T/dev/code/nexo-nsh" }, ENV_ID);

const MODELS: CatalogModel[] = [
  { agent: "claude", provider: "anthropic", id: "claude-opus-4-6", name: "Claude Opus 4.6", levels: ["low", "medium", "high"] },
  { agent: "claude", provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", levels: ["low", "medium", "high"] },
  { agent: "claude", provider: "anthropic", id: "claude-haiku-4-5", name: "Claude Haiku 4.5", levels: ["low", "medium"] },
];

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
          title: "帮我适配安卓标题栏和模型选择",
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

void restoreThemeAppearance();

function Probe() {
  const stack = createNavStack<string>(["root", THREAD_ID]);
  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: c().background }}>
      <NavStack state={stack} style={{ flex: 1 }}>
        {(route) =>
          route === "root" ? (
            <View testID="probe-root" style={{ flex: 1 }} />
          ) : (
            <ThreadPage
              id={route}
              onBack={() => stack.setRoutes(["root"])}
              onDetails={() => detailsOpen.set(true)}
              onChanges={() => detailsOpen.set(true)}
              onJobs={() => {}}
            />
          )
        }
      </NavStack>

      {modelMenuOpen() ? (
        <ModelPickerSheet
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
        <ThreadDetailsSheet
          id={THREAD_ID}
          onOpenJobs={() => {}}
          close={() => detailsOpen.set(false)}
        />
      ) : null}
    </View>
  );
}

mount(Probe);
