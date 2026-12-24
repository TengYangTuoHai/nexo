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
  UrlScheme,
  View,
  cleanup,
  effect,
  keyboardFrame,
  lifecycle,
  localeSettings,
  signal,
  windowSize,
} from "nsh";
import { NavPage, NavStack, createNavStack } from "nsh/base";
import { setLocale } from "nsh/i18n";
import { activeThreadId, dismissWatchedDoneMark, setActiveThread } from "../../threads";
import { projectedShell } from "../../daemonProjection";
import { completionToken } from "../../composerCompletion";
import { stopAllEnvironments } from "../../environments";
import { mobileHasLiveMachine } from "../connected";
import { appLanguage } from "../../i18n";
import { AppNotifications } from "../../notifications";
import { parsePairLink } from "../../pairLink";
import { availableWorkModes, WorkModeConfirmation } from "../../permissions";
import { preferredAgent, preferredModel } from "../../sessionPreference";
import {
  activeEnvironmentId,
  agentPresetChoice,
  closeModelPicker,
  composerCompletionHidden,
  composerCompletionKey,
  composerThinkingLevel,
  currentShell,
  draft,
  modelMenuOpen,
  noteCompletionWord,
  now,
  pickAgentPreset,
  pickModel,
  pickThinkingLevel,
  pickWorkMode,
  prefetchModelCatalog,
  projectRepositories,
  refreshCommands,
  refreshWorkModes,
  startEnvironments,
  threadWorkMode,
} from "../../appModel";
import { beginUpdateCheck, resumeAndroidUpdate } from "../../updater";
import { MOTION, duration } from "../../motion";
import { m3 } from "../../theme";
import { AndroidThreadsPane } from "./ThreadsPane";
import { ANDROID_DRAFT_ROUTE, AndroidTabletEmptyDetail, AndroidThreadPane } from "./ThreadPane";
import { AndroidLanguagePage, AndroidSettingsPage } from "./SettingsPages";
import { UsageDialog, openUsage, usageOpen } from "../../usageDialog";
import {
  AndroidHttpMachinePage,
  AndroidMachineFormPage,
  AndroidMachinesPage,
  AndroidPairHostPage,
  AndroidPairScanPage,
  AndroidPickJumpPage,
  androidChooseMachineKey,
  androidSelectedMachineKeyId,
  beginAndroidHttpDetail,
  beginAndroidMachineEdit,
  beginAndroidMachines,
  beginAndroidPair,
  beginAndroidPairLink,
} from "./MachinesPages";
import {
  AndroidAddKeyPage,
  AndroidKeyDetailPage,
  AndroidKeysPage,
  beginAndroidNewKey,
  openAndroidKeyDetail,
} from "./KeysPages";
import {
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

  startEnvironments();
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

  const ticker = setInterval(() => {
    now.set(Date.now());
  }, 1000);
  cleanup(() => {
    clearInterval(ticker);
    projectRepositories.dispose();
    void stopAllEnvironments();
  });

  effect(() => {
    localeSettings();
    const chosen = appLanguage();
    setLocale(chosen === "system" ? null : chosen);
  });

  effect(() => {
    if (activeThreadId() === null && !draftOpen()) return;
    void prefetchModelCatalog();
  });

  effect(() => {
    if (modelMenuOpen()) Keyboard.dismiss();
  });

  effect(() => {
    if (activeThreadId() === null && !draftOpen()) return;
    refreshWorkModes();
  });

  effect(() => {
    if (lifecycle() !== "active") return;
    const id = activeThreadId();
    dismissWatchedDoneMark(id === null ? null : projectedShell(id), true);
  });

  effect(() => {
    const token = completionToken(draft());
    const word = token === null ? "" : `${token.kind}:${token.query}`;
    const key = `${activeThreadId() ?? ""}:${word}`;
    if (key !== composerCompletionKey()) {
      composerCompletionKey.set(key);
      composerCompletionHidden.set(false);
    }
    noteCompletionWord(token === null ? null : token.kind);
    if (token !== null && token.kind !== "file") refreshCommands();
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

  const openMachinesDirect = () => {
    beginAndroidMachines();
    push("machines");
  };

  /* A scanned or tapped `nexo://pair` link opens the pairing form; the person
   * still presses Pair, so the link only fills fields. */
  const openPairLink = (url: string) => {
    const link = parsePairLink(url);
    if (link === null) return;
    beginAndroidMachines();
    beginAndroidPairLink(link);
    if (stack.routes().includes("machines")) {
      popTo("machines");
    } else {
      push("machines");
    }
    push("machines:pair");
  };

  effect(() => {
    // A launch link is handed over while the listener registers; defer the form
    // writes to their own run.
    const stop = UrlScheme.on("open", ({ url }) => queueMicrotask(() => openPairLink(url)));
    return stop;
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

  const leaveConversation = () => {
    if (draftOpen()) draftOpen.set(false);
    if (activeThreadId() !== null) setActiveThread(null);
    closeModelPicker();
    sheet.set("");
  };

  const openChanges = () => {
    const id = activeThreadId();
    if (id !== null) push(`${CHANGES_PREFIX}${id}`);
  };

  const openScripts = () => {
    const id = activeThreadId();
    if (id !== null) push(`${SCRIPTS_PREFIX}${id}`);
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
                  onOpenDraft={() => draftOpen.set(true)}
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
            onOpenDraft={() => draftOpen.set(true)}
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
            beginAndroidMachines();
            push("machines");
          }}
          onOpenLanguage={() => push("settings:language")}
          onOpenUsage={() => openUsage()}
        />
      );
    }

    if (route === "settings:language") {
      return <AndroidLanguagePage onBack={pop} />;
    }

    if (route === "machines") {
      return (
        <AndroidMachinesPage
          onBack={pop}
          onAddSsh={() => {
            beginAndroidMachineEdit(null);
            push("machines:edit");
          }}
          onEditSsh={(row) => {
            beginAndroidMachineEdit(row);
            push("machines:edit");
          }}
          onOpenHttp={(target) => {
            beginAndroidHttpDetail(target);
            push("machines:http");
          }}
          onPair={(found) => {
            beginAndroidPair(found);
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
            beginAndroidPairLink(link);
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
            current: androidSelectedMachineKeyId(),
            onPick: (id) => {
              androidChooseMachineKey(id);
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
            androidChooseMachineKey(id);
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
          hasThread={currentShell() !== null}
          current={currentShell()?.model ?? preferredModel(activeEnvironmentId())}
          currentLevel={composerThinkingLevel()}
          onPickModel={pickModel}
          onPickLevel={pickThinkingLevel}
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
