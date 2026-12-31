/**
 * Android Material Design 3 shell.
 *
 * Adapts cleanly between phones (single-pane navigation stack) and tablets /
 * unfolded foldables (collapsible left thread list + right detail pane). Multi-
 * step destinations (Settings, Machines, SSH keys, Workspace changes, Project
 * scripts, Message search) are real pages on the native NavStack with
 * predictive back, while quick pickers stay Material 3 modal bottom sheets.
 */

import {
  Keyboard,
  LayoutAnimation,
  View,
  effect,
  keyboardFrame,
  lifecycle,
  signal,
  windowSize,
} from "nsh";
import { NavPage, NavStack, createNavStack } from "nsh/base";
import { activeThreadId } from "../../threads";
import { mobileHasLiveMachine } from "../connected";
import { AppNotifications } from "../../notifications";
import { availableWorkModes, WorkModeConfirmation } from "../../permissions";
import { preferredAgent, preferredModel } from "../../sessionPreference";
import { enabledAgentKinds } from "../../agentSettings";
import {
  activeEnvironmentId,
  agentPresetChoice,
  closeModelPicker,
  composerThinkingLevel,
  currentShell,
  ensureCatalogAgent,
  modelMenuOpen,
  openDraftThread,
  pickAgentPreset,
  pickModel,
  pickThinkingLevel,
  pickWorkMode,
  refreshWorkModes,
  threadWorkMode,
} from "../../appModel";
import { beginUpdateCheck, resumeAndroidUpdate } from "../../updater";
import { MOTION, duration } from "../../motion";
import { m3 } from "../../theme";
import {
  beginHttpDetail,
  beginMachineEdit,
  beginMachines,
  beginPair,
  beginPairLink,
  chooseMachineKey,
  selectedMachineKeyId,
} from "../shared/machinesModel";
import { attachMobileShellLifecycle } from "../shared/shellLifecycle";
import { AndroidThreadsPane } from "./ThreadsPane";
import { ANDROID_DRAFT_ROUTE, AndroidTabletEmptyDetail, AndroidThreadPane } from "./ThreadPane";
import { AndroidSettingsPage } from "./SettingsPages";
import { UsageDialog, openUsage, usageOpen } from "../../usageDialog";
import {
  AndroidHttpMachinePage,
  AndroidMachineFormPage,
  AndroidMachinesPage,
  AndroidPairHostPage,
  AndroidPairScanPage,
  AndroidPickJumpPage,
} from "./MachinesPages";
import {
  AndroidAddKeyPage,
  AndroidKeyDetailPage,
  AndroidKeysPage,
  beginAndroidNewKey,
  openAndroidKeyDetail,
} from "./KeysPages";
import {
  AndroidFilePreviewPage,
  AndroidMessageSearchPage,
  AndroidProjectScriptsPage,
  AndroidWorkspaceChangesPage,
} from "./WorkspacePages";
import { AndroidModelPickerSheet } from "./ModelPickerSheet";
import { AndroidNewThreadSheet } from "./NewThreadSheet";
import {
  AndroidBackgroundJobsSheet,
  AndroidProjectFilterSheet,
  AndroidThreadDetailsSheet,
} from "./Sheets";
import { TABLET_MIN_WIDTH } from "./ui";

type SheetName = "new" | "details" | "jobs" | "filter" | "";

const MAIN = "main";
const THREAD_PREFIX = "thread:";
const CHANGES_PREFIX = "changes:";
const SCRIPTS_PREFIX = "scripts:";
const FILE_PREVIEW_ROUTE = "file-preview";

function isConversationStack(routes: readonly string[]): boolean {
  return routes.length === 0 || routes.every((route) => route === MAIN || route.startsWith(THREAD_PREFIX));
}

export function AndroidShell() {
  const stack = createNavStack<string>([MAIN]);
  const sheet = signal<SheetName>("");
  const draftOpen = signal(false);
  const sidebarOpen = signal(true);

  const measuredWidth = signal<number | null>(null);
  const effectiveWidth = () => {
    const measured = measuredWidth();
    if (measured !== null && measured > 0) return measured;
    return windowSize().width;
  };
  const isTablet = () => effectiveWidth() >= TABLET_MIN_WIDTH;
  const sidebarWidth = () => Math.min(360, Math.max(300, Math.round(effectiveWidth() * 0.34)));

  beginUpdateCheck();

  /* Android brings the soft keyboard back with the window for the field that
   * still held the focus when the app left. If the keyboard was already put
   * away before leaving, give the focus up too, so returning does not raise it
   * again; a keyboard that was up is the system's to show again. */
  let keyboardWasUp = false;
  effect(() => {
    if (lifecycle() === "active") {
      keyboardWasUp = keyboardFrame().height > 0;
      return;
    }
    if (!keyboardWasUp) Keyboard.dismiss();
  });

  effect(() => {
    if (lifecycle() !== "active") return;
    resumeAndroidUpdate();
  });

  /* Synchronise active thread / draft with the navigation stack on phones, and
   * fold back to the two-pane main surface when expanding to tablet width. */
  effect(() => {
    const open = activeThreadId();
    const draftActive = draftOpen();
    const expanded = isTablet();
    const routes = stack.routes();

    if (open !== null && draftActive) {
      draftOpen.set(false);
    }

    if (!isConversationStack(routes)) return;

    if (expanded) {
      if (routes.length > 1) stack.setRoutes([MAIN]);
      return;
    }

    const top = routes.length === 0 ? null : routes[routes.length - 1];
    if (open !== null) {
      const target = `${THREAD_PREFIX}${open}`;
      if (top !== target) stack.setRoutes([MAIN, target]);
      return;
    }
    if (draftActive) {
      const target = `${THREAD_PREFIX}${ANDROID_DRAFT_ROUTE}`;
      if (top !== target) stack.setRoutes([MAIN, target]);
      return;
    }
    if (routes.length > 1) stack.setRoutes([MAIN]);
  });

  const push = (route: string) => {
    Keyboard.dismiss();
    stack.push(route);
  };

  const pop = () => {
    Keyboard.dismiss();
    stack.pop();
  };

  const popTo = (target: string) => {
    Keyboard.dismiss();
    const routes = stack.routes();
    const idx = routes.lastIndexOf(target);
    if (idx >= 0) {
      stack.setRoutes(routes.slice(0, idx + 1));
    } else {
      stack.pop();
    }
  };

  const { openMachinesDirect, leaveConversation, openChanges, openScripts } = attachMobileShellLifecycle({
    draftOpen,
    closeSheet: () => sheet.set(""),
    hasRoute: (route) => stack.routes().includes(route),
    push,
    popTo,
    changesPrefix: CHANGES_PREFIX,
    scriptsPrefix: SCRIPTS_PREFIX,
    filePreviewRoute: FILE_PREVIEW_ROUTE,
  });

  const toggleSidebar = () => {
    LayoutAnimation.configureNext({
      duration: duration(MOTION.base),
      update: { type: "easeInEaseOut" },
      create: { type: "easeOut", property: "opacity" },
      delete: { type: "easeIn", property: "opacity" },
    });
    sidebarOpen.set(!sidebarOpen());
  };

  const renderMain = () => (
    <NavPage
      testID="android-main-page"
      title="Nexo"
      headerVisible={false}
      statusBar={{ foreground: "auto" }}
      style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}
    >
      <View style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}>
        <If when={isTablet()}>
          <View testID="tablet-split-layout" style={{ flex: 1, minHeight: 0, flexDirection: "row", backgroundColor: m3.surface }}>
            <If when={sidebarOpen()}>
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
                  onNewThread={() => sheet.set("new")}
                  onOpenDraft={() => {
                    openDraftThread();
                    draftOpen.set(true);
                  }}
                  onSearchMessages={() => push("search")}
                  onFilterProjects={() => sheet.set("filter")}
                  onSettings={() => push("settings")}
                  onMachines={openMachinesDirect}
                />
              </View>
            </If>

            <View testID="tablet-detail-pane" style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: m3.surface }}>
              <If when={activeThreadId() !== null || draftOpen()}>
                <AndroidThreadPane
                  id={activeThreadId() ?? ANDROID_DRAFT_ROUTE}
                  tablet
                  sidebarCollapsed={!sidebarOpen()}
                  onExpandSidebar={toggleSidebar}
                  onDetails={() => sheet.set("details")}
                  onChanges={openChanges}
                  onJobs={() => sheet.set("jobs")}
                />
              </If>
              <If when={activeThreadId() === null && !draftOpen()}>
                <AndroidTabletEmptyDetail
                  sidebarCollapsed={!sidebarOpen()}
                  hasMachines={mobileHasLiveMachine()}
                  onExpandSidebar={toggleSidebar}
                  onNewThread={() => sheet.set("new")}
                  onMachines={openMachinesDirect}
                />
              </If>
            </View>
          </View>
        </If>
        <If when={!isTablet()}>
          <AndroidThreadsPane
            onNewThread={() => sheet.set("new")}
            onOpenDraft={() => {
              openDraftThread();
              draftOpen.set(true);
            }}
            onSearchMessages={() => push("search")}
            onFilterProjects={() => sheet.set("filter")}
            onSettings={() => push("settings")}
            onMachines={openMachinesDirect}
          />
        </If>
      </View>
    </NavPage>
  );

  const renderRoute = (route: string) => {
    if (route === MAIN) return renderMain();

    if (route.startsWith(THREAD_PREFIX)) {
      const id = route.slice(THREAD_PREFIX.length);
      return (
        <NavPage
          testID="thread-nav-page"
          title={id}
          headerVisible={false}
          statusBar={{ foreground: "auto" }}
          onDismiss={leaveConversation}
          style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}
        >
          <AndroidThreadPane
            id={id}
            onBack={leaveConversation}
            onDetails={() => sheet.set("details")}
            onChanges={openChanges}
            onJobs={() => sheet.set("jobs")}
          />
        </NavPage>
      );
    }

    if (route === "settings") {
      return (
        <AndroidSettingsPage
          onBack={pop}
          onOpenMachines={() => {
            beginMachines();
            push("machines");
          }}
          onOpenUsage={() => openUsage()}
        />
      );
    }

    if (route === "machines") {
      return (
        <AndroidMachinesPage
          onBack={pop}
          onAddSsh={() => {
            beginMachineEdit(null);
            push("machines:edit");
          }}
          onEditSsh={(row) => {
            beginMachineEdit(row);
            push("machines:edit");
          }}
          onOpenHttp={(target) => {
            beginHttpDetail(target);
            push("machines:http");
          }}
          onPair={(found) => {
            beginPair(found);
            push("machines:pair");
          }}
          onOpenKeys={() => push("keys")}
        />
      );
    }

    if (route === "machines:edit") {
      return (
        <AndroidMachineFormPage
          onBack={pop}
          onSaved={() => popTo("machines")}
          onPickKey={() => push("machines:pick-key")}
          onPickJump={() => push("machines:pick-jump")}
        />
      );
    }

    if (route === "machines:http") {
      return <AndroidHttpMachinePage onBack={pop} onRemoved={() => popTo("machines")} />;
    }

    if (route === "machines:pair") {
      return (
        <AndroidPairHostPage
          onBack={pop}
          onPaired={() => popTo("machines")}
          onScan={() => push("machines:scan")}
        />
      );
    }
    if (route === "machines:scan") {
      return (
        <AndroidPairScanPage
          onScanned={(link) => {
            beginPairLink(link);
            popTo("machines:pair");
          }}
          onBack={pop}
        />
      );
    }

    if (route === "machines:pick-jump") {
      return <AndroidPickJumpPage onBack={pop} />;
    }

    if (route === "machines:pick-key") {
      return (
        <AndroidKeysPage
          pick={{
            current: selectedMachineKeyId(),
            onPick: (id) => {
              chooseMachineKey(id);
              pop();
            },
          }}
          onBack={pop}
          onOpenDetail={(id) => {
            openAndroidKeyDetail(id);
            push("keys:detail");
          }}
          onAdd={() => {
            beginAndroidNewKey();
            push("keys:add-for-machine");
          }}
        />
      );
    }

    if (route === "keys") {
      return (
        <AndroidKeysPage
          onBack={pop}
          onOpenDetail={(id) => {
            openAndroidKeyDetail(id);
            push("keys:detail");
          }}
          onAdd={() => {
            beginAndroidNewKey();
            push("keys:add");
          }}
        />
      );
    }

    if (route === "keys:detail") {
      return <AndroidKeyDetailPage onBack={pop} onRemoved={() => popTo("keys")} />;
    }

    if (route === "keys:add") {
      return <AndroidAddKeyPage onBack={pop} onSaved={() => popTo("keys")} />;
    }

    if (route === "keys:add-for-machine") {
      return (
        <AndroidAddKeyPage
          onBack={pop}
          onSaved={(id) => {
            chooseMachineKey(id);
            popTo("machines:edit");
          }}
        />
      );
    }

    if (route === "search") {
      return <AndroidMessageSearchPage onBack={pop} />;
    }

    if (route.startsWith(CHANGES_PREFIX)) {
      return <AndroidWorkspaceChangesPage threadId={route.slice(CHANGES_PREFIX.length)} onBack={pop} />;
    }

    if (route.startsWith(SCRIPTS_PREFIX)) {
      return <AndroidProjectScriptsPage threadId={route.slice(SCRIPTS_PREFIX.length)} onBack={pop} />;
    }

    if (route === FILE_PREVIEW_ROUTE) {
      return <AndroidFilePreviewPage onBack={pop} />;
    }

    return renderMain();
  };

  return (
    <View
      onLayout={(event) => {
        if (event.bounds.size.width > 0) measuredWidth.set(event.bounds.size.width);
      }}
      style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}
    >
      <NavStack state={stack} style={{ flex: 1 }}>
        {renderRoute}
      </NavStack>

      {sheet() === "filter" ? <AndroidProjectFilterSheet close={() => sheet.set("")} /> : null}

      {sheet() === "new" ? (
        <AndroidNewThreadSheet
          close={() => sheet.set("")}
          onDraftStarted={() => {
            sheet.set("");
            draftOpen.set(true);
          }}
        />
      ) : null}

      {sheet() === "details" ? (
        <AndroidThreadDetailsSheet
          id={activeThreadId() ?? ""}
          onOpenChanges={openChanges}
          onOpenScripts={openScripts}
          onOpenJobs={() => sheet.set("jobs")}
          close={() => sheet.set("")}
        />
      ) : null}

      {sheet() === "jobs" ? <AndroidBackgroundJobsSheet close={() => sheet.set("")} /> : null}

      {modelMenuOpen() ? (
        <AndroidModelPickerSheet
          agent={currentShell()?.agent ?? preferredAgent(activeEnvironmentId())}
          enabledAgents={() => enabledAgentKinds(activeEnvironmentId())}
          hasThread={currentShell() !== null}
          current={currentShell()?.model ?? preferredModel(activeEnvironmentId())}
          currentLevel={composerThinkingLevel()}
          onPickModel={pickModel}
          onPickLevel={pickThinkingLevel}
          onInspectAgent={(agent) => void ensureCatalogAgent(agent)}
          agentPreset={agentPresetChoice}
          onPickAgentPreset={pickAgentPreset}
          workMode={threadWorkMode}
          workOptions={availableWorkModes()}
          onPickWorkMode={pickWorkMode}
          onRetryWorkModes={() => refreshWorkModes(true)}
          onClose={closeModelPicker}
        />
      ) : null}

      <WorkModeConfirmation />
      <AppNotifications />
      <If when={usageOpen()}>
        <UsageDialog />
      </If>
    </View>
  );
}
