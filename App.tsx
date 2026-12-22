import { cleanup, Clipboard, computed, createAnimatedValue, createMotion, Easing, effect, Image, keymap, LayoutAnimation, lifecycle, localeSettings, mount, Picker, signal, Scroll, Text, View, windowSize } from "nsh";
import type { ImageAsset, JSX, ListRef, PressEvent, ScrollEvent, ScrollRef, ViewRef } from "nsh";
import { Dialog, HoverCard, Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { currentWindow, isAvailable, Menu, titleBar } from "nsh/desktop";
import type { MenuItem } from "nsh/desktop";
import { Bootstrap } from "nexo/native";
import { DaemonCommands, DaemonFailure } from "./src/daemonCommands";
import { DEFAULT_PROJECT_ID } from "./src/protocol";
import type { AgentKind, Project, PromptImage } from "./src/protocol";

import { startupProblem } from "./src/startupProblem";
import type { StartupProblem } from "./src/startupProblem";
import { beginUpdateCheck } from "./src/updater";
import {
  LOCAL_ENVIRONMENT,
  commandsForEnvironment,
  environmentReady,
  environmentSession,
  environmentSessions,
  retryEnvironment,
  setEnvironmentHooks,
  startAllEnvironments,
  startEnvironment,
  stopAllEnvironments,
} from "./src/environments";
import {
  applyEvents,
  applyThreadPage,
  clearProjection,
  applySnapshot,
  isSettled,
  isThreadWorking,
  lastActivityMs,
  projectedQueue,
  projectedQueueRevision,
  projectedJobs,
  projectedUsage,
  projectedMessages,
  projectedSetup,
  projectedShell,
  projectedStreaming,
  projectedThreadIds,
} from "./src/daemonProjection";
import { formatWorkingDuration, nextThreadAfterClose, selectProjectScope, sidebarThreads } from "./src/sidebar";
import { sidebarThreadMenu } from "./src/sidebarThreadMenu";
import { projectMark } from "./src/projectIdentity";
import { scopedProjectId } from "./src/environmentIdentity";
import { expandProjectScope, groupProjects, selectedProjectGroups } from "./src/projectGrouping";
import { ProjectRepositories } from "./src/projectRepositories";
import {
  readStoredSidebarWidth,
  resolveInitialSidebarWidth,
  resolveSidebarMaximumWidth,
  resolveSidebarMinimumWidth,
  storeSidebarWidth,
} from "./src/sidebarWidth";
import type { SidebarThreadAction } from "./src/sidebarThreadMenu";
import { SidebarThreadRename } from "./src/sidebarThreadRename";
import { AddProjectDialog } from "./src/addProjectDialog";
import { NewThreadDialog } from "./src/newThreadDialog";
import { agentMark } from "./src/agents";
import { completionToken } from "./src/composerCompletion";
import { SidebarProjectPanel } from "./src/sidebarProjectPanel";
import { ClosingPresence } from "./src/ui/presence";
import { TerminalPanel } from "./src/terminalPanel";
import type { TerminalShortcuts } from "./src/terminalPanel";
import {
  keepTerminalPanelWidth,
  restoreTerminalPanelWidth,
  TERMINAL_PANEL_MIN_WIDTH,
  terminalPanelOpen,
  terminalPanelWidth,
  toggleTerminalPanel,
} from "./src/terminalPanelState";
import { setLocale, t } from "nsh/i18n";
import { restoreThemeAppearance, palette, withAlpha } from "./src/theme";
import { MOTION, duration } from "./src/motion";
import { apple, mobile } from "./src/platform";
import { MobileShell } from "./src/mobile/Shell";
import { appLanguage, restoreAppLanguage } from "./src/i18n";
import { restoreAppTextScale } from "./src/textScale";
import { ModelEffort, ModelPicker, beginModelPicker, focusModel } from "./src/modelPicker";
import {
  availableWorkModes,
  closePermissionsMenu,
  defaultPermissionMode,
  modeLabel,
  noteWorkModes,
  permissionsMenu,
  WorkModeConfirmation,
  workModeOption,
  type PermissionMode,
} from "./src/permissions";
import { MarkdownBody, promptHasList } from "./src/markdownView";
import {
  beginSettings,
  notePiDraft,
  notePiProgram,
  notePiRefusal,
  notePiSaving,
  beginPiRead,
  piDraft,
  piSaving,
  settingsEnvironmentId,
  SettingsDialog,
} from "./src/settingsDialog";
import {
  clearThinkingLevels,
  noteAvailableModels,
  noteThinkingLevels,
  setCatalogFetching,
  thinkingLevelLabel,
} from "./src/modelCatalog";
import {
  forgetModel,
  forgetThinkingLevel,
  preferredAgent,
  preferredModel,
  preferredThinkingLevel,
  readStoredPreference,
  rememberAgent,
  rememberModel,
  rememberThinkingLevel,
} from "./src/sessionPreference";
import { activeThreadId, dismissDoneMark, dismissWatchedDoneMark, doneMarkVisible, hasRunInFlight, restoreDoneMarks, setActiveThread, sidebarRunStatus } from "./src/threads";
import { dockMenuItems } from "./src/dockMenu";
import {
  dismissThreadNotification,
  quietThreadNotification,
  startThreadNotifications,
} from "./src/threadNotifications";
import type {
  ChatMessage,
  EnvironmentId,
  PendingRuntimeRequest,
  PromptIntent,
  ThreadShell,
  ToolCallRow,
} from "./src/threads";
import {
  MAX_PROMPT_CHARS,
  promptHistoryEntries,
  promptLengthError,
  resolveDispatchMode,
  stepPromptHistory,
} from "./src/composer";
import {
  addPastedImages,
  MAX_DRAFT_IMAGES,
  promptImages,
  releaseImages,
} from "./src/promptImages";
import type { ComposerImage } from "./src/promptImages";
import {
  editQueued,
  followUpRows,
  pendingSteerRows,
  promoteQueued,
  QUEUE_VISIBLE_ROWS,
  requeueAfterEdit,
  withoutQueued,
  visibleQueueRows,
} from "./src/composerQueue";
import type { QueuedPrompt } from "./src/composerQueue";
import {
  branchNameFromPrompt,
  formatWorktreePathForDisplay,
  resolveCurrentWorkspaceLabel,
  resolveEffectiveEnvMode,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
  resolvePreviousWorktreeLabel,
  resolvePreviousWorktreeSeed,
  setupBlocksSend,
  setupHeaderLabel,
  setupStageLabel,
} from "./src/workspace";
import type { EnvMode, SetupSnapshot, SetupStage } from "./src/workspace";
import piMark from "./assets/pi-mark.svg";
import nexoIcon from "./assets/nexo-icon.png";
import folderGit2Icon from "./assets/icons/folder-git-2.svg";
import folderGitIcon from "./assets/icons/folder-git.svg";
import folderIcon from "./assets/icons/folder.svg";
import activityIcon from "./assets/icons/activity.svg";
import arrowUpIcon from "./assets/icons/arrow-up.svg";
import arrowLeftIcon from "./assets/icons/arrow-left.svg";
import arrowRightIcon from "./assets/icons/arrow-right.svg";
import calendarClockIcon from "./assets/icons/calendar-clock.svg";
import chartIcon from "./assets/icons/chart.svg";
import chevronDownIcon from "./assets/icons/chevron-down.svg";
import checkIcon from "./assets/icons/check.svg";
import clockIcon from "./assets/icons/clock.svg";
import composeIcon from "./assets/icons/compose.svg";
import copyIcon from "./assets/icons/copy.svg";
import cornerUpRightIcon from "./assets/icons/corner-up-right.svg";
import filterIcon from "./assets/icons/filter.svg";
import fileTextIcon from "./assets/icons/file-text.svg";
import folderPlusIcon from "./assets/icons/folder-plus.svg";
import gitBranchIcon from "./assets/icons/git-branch.svg";
import listPlusIcon from "./assets/icons/list-plus.svg";
import messageSquareIcon from "./assets/icons/message-square.svg";
import paperclipIcon from "./assets/icons/paperclip.svg";
import panelRightIcon from "./assets/icons/panel-right.svg";
import pencilIcon from "./assets/icons/pencil.svg";
import pinIcon from "./assets/icons/pin.svg";
import pinOffIcon from "./assets/icons/pin-off.svg";
import undoIcon from "./assets/icons/undo-2.svg";
import redo2Icon from "./assets/icons/redo-2.svg";
import dshThinkIcon from "./assets/icons/dsh-think.svg";
import dshBrowseIcon from "./assets/icons/dsh-browse.svg";
import dshSearchIcon from "./assets/icons/dsh-search.svg";
import dshEditIcon from "./assets/icons/dsh-edit.svg";
import dshApiIcon from "./assets/icons/dsh-api.svg";
import dshSparkleIcon from "./assets/icons/dsh-sparkle.svg";
import dshChevronIcon from "./assets/icons/dsh-chevron-down.svg";
import refreshIcon from "./assets/icons/refresh.svg";
import searchIcon from "./assets/icons/search.svg";
import serverIcon from "./assets/icons/server.svg";
import monitorIcon from "./assets/icons/monitor.svg";
import settingsIcon from "./assets/icons/settings.svg";
import sidebarIcon from "./assets/icons/sidebar.svg";
import spinnerIcon from "./assets/icons/spinner.svg";
import squareMenuIcon from "./assets/icons/square-menu.svg";
import stopIcon from "./assets/icons/stop.svg";
import xIcon from "./assets/icons/x.svg";
import {
  BAR_HEIGHT,
  barHeight,
  GUTTER,
  DETAILS_WIDTH,
  activeEnvironmentId,
  addDraftTerminalContext,
  connection,
  connectionError,
  startupFailure,
  now,
  draft,
  busy,
  runInFlight,
  historyIndex,
  queue,
  queuedFollowUps,
  editingQueueRow,
  search,
  draftEnvMode,
  repoRoot,
  repoBranch,
  sidebarPanel,
  projectScope,
  addProjectEnvironment,
  projectActionBusy,
  projectActionError,
  projectFilterControl,
  modelMenuOpen,
  modelControl,
  settingsOpen,
  sidebarOpen,
  sidebarWidth,
  sidebarBrandWidth,
  SHELF_ROWS_MIN,
  SHELF_ROWS_MAX,
  sidebarMinWidth,
  sidebarMaxWidth,
  detailsOpen,
  renaming,
  pendingThreadActions,
  titleHover,
  sidebarHeight,
  workingShelfUserClosed,
  settledShelfOpen,
  archivedShelfOpen,
  deletingThread,
  deletingProject,
  projectDeleting,
  projectDeleteError,
  askDeleteProject,
  confirmDeleteProject,
  isImplicitProject,
  settingsProjects,
  toggleSidebar,
  toggleDetails,
  projectId,
  draftProjectLabel,
  sidebarDraftText,
  sidebarDraftProjectLabel,
  openDraftThread,
  projects,
  projectRepositories,
  projectGroups,
  projectGroupLabels,
  selectedGroups,
  expandedProjectScope,
  projectName,
  environmentLabel,
  sidebarEnvironmentLabels,
  projectTitle,
  projectDirectory,
  openSidebarPanel,
  closeSidebarPanel,
  selectSidebarProject,
  newThreadFromSidebar,
  registerSidebarProject,
  loadMoreThreadsNearEnd,
  CONTENT_MAX_WIDTH,
  LANE_MIN_INSET,
  relativeTime,
  currentShell,
  transcript,
  canLoadOlderMessages,
  liveRow,
  pendingSubmissionEcho,
  threadLoading,
  openThread,
  closeModelPicker,
  prefetchModelCatalog,
  threadWorkMode,
  refreshWorkModes,
  pickWorkMode,
  openPermissionSelector,
  pickModel,
  pickThinkingLevel,
  composerThinkingLevel,
  openSettings,
  savePiProgram,
  cancelTitleMenu,
  openThreadMenu,
  scheduleTitleMenu,
  openSidebarThreadMenu,
  runSidebarThreadAction,
  confirmDeleteThread,
  renamingTitle,
  startRename,
  commitRename,
  changeThreadState,
  settle,
  cancelRename,
  allShells,
  dispatchPrompt,
  composerCompletionHidden,
  composerCompletionKey,
  composerRows,
  refreshCommands,
  noteCompletionWord,
  recallPrompt,
  startNewThread,
  agentPresetChoice,
  pickAgentPreset,
  stopRun,
  beginQueueEdit,
  cancelQueueEdit,
  sendQueuedNow,
  pendingDialog,
  answerDialog,
  startEnvironments,
  retryStartup,
  copyStartupDetails,
  projectFilterControlView,
  modelControlView,
  setProjectFilterControl,
  setModelControl,
  beginSettingsRead,
  settingsReadIsCurrent,
  invalidateSettingsReads,
} from "./src/appModel";
import {
  ProjectMark,
  WorkingSpinner,
  IconGlyph,
  PiMark,
  IconButton,
  SectionHeader,
  tip,
} from "./src/ui";
import { QueuedRuns } from "./src/queuedRuns";
import { BackgroundTasks } from "./src/backgroundTasks";
import { Transcript } from "./src/transcript";
import { Composer } from "./src/composerView";
import { DialogAction } from "./src/ui";
import { WorkspaceChangesPanel } from "./src/workspaceChangesPanel";
import { ProjectScriptsPanel } from "./src/projectScriptsPanel";
import { MessageSearchPanel } from "./src/messageSearchPanel";
import terminalIcon from "./assets/icons/terminal.svg";
/* One window model, two presenters: the desktop's sidebar and panels, or the
 * phone's navigation stack. */
function App() {
  if (mobile) return <MobileShell />;
  return <DesktopShell />;
}

const terminalThreadKey = computed(() => {
  const shell = currentShell();
  return shell === null ? null : JSON.stringify([shell.environmentId, shell.id]);
});
function DesktopShell() {
  const workspacePanel = signal<"changes" | "scripts" | null>(null);
  const messageSearchOpen = signal(false);
  const terminalShortcuts = signal<TerminalShortcuts | null>(null);
  const showTranscript = computed(() =>
    threadLoading() || pendingSubmissionEcho() !== null || liveRow() !== null
    || canLoadOlderMessages() || transcript().length > 0);
  const terminalOpen = () => workspacePanel() === null && terminalPanelOpen(terminalThreadKey());
  const toggleTerminal = () => {
    const key = terminalThreadKey();
    if (key === null) return;
    if (workspacePanel() === null || !terminalPanelOpen(key)) toggleTerminalPanel(key);
    workspacePanel.set(null);
  };
  const openWorkspacePanel = (panel: "changes" | "scripts") => {
    const key = terminalThreadKey();
    if (key !== null && terminalPanelOpen(key)) toggleTerminalPanel(key);
    workspacePanel.set(panel);
  };
  const closeWorkspacePanel = () => workspacePanel.set(null);
  const openProjectScripts = () => {
    detailsOpen.set(false);
    openWorkspacePanel("scripts");
  };
  const changesWidth = () => Math.max(248, Math.min(540, (windowSize().width - (sidebarOpen() ? sidebarWidth() : 0)) * 0.47));
  /* NSH 0.5's window model: the main window's ref, taken while the app renders, and
   * the bar asked of it from an effect — the window exists by then, and the request
   * is one the platform may answer with its own height (`barHeight()` reads back). */
  const win = isAvailable ? currentWindow() : null;
  effect(() => {
    win?.set({ titleBar: { style: "hidden", height: BAR_HEIGHT } });
  });
  /* The Dock menu stays reachable while the window is out of the way. The
   * labels follow the app's language, like the window's own. */
  effect(() => {
    if (!isAvailable) return;
    Menu.setDockMenu(dockMenuItems(
      { newThread: t("sidebar.newThread"), settings: t("settings.title") },
      {
        newThread: () => newThreadFromSidebar(),
        openSettings: () => {
          if (!settingsOpen()) openSettings();
        },
      },
    ));
    return () => Menu.setDockMenu(null);
  });

  startEnvironments();
  void restoreTerminalPanelWidth();
  /* The app updates itself beside everything else: once per launch, off the
   * render path, and quiet — a release it finds is downloaded and waits for the
   * quit, whatever else this window is doing. */
  beginUpdateCheck();

  /* The platform reports the user's languages once the window is up, which
   * replaces whatever language the surface asked for while starting: the window's
   * own choice is put back on that report, and again on any later one, while
   * following the system keeps handing the window to it. */
  effect(() => {
    localeSettings();
    const chosen = appLanguage();
    setLocale(chosen === "system" ? null : chosen);
  });

  /* The composer's model control should have rows before it is pressed. A
   * thread's own agent is read as soon as its shell arrives; a draft reads every
   * agent's cache and the remembered agent's live catalog, because the pick is
   * what chooses the thread's agent. */
  effect(() => {
    void prefetchModelCatalog();
  });

  /* The work-mode chip labels itself from the agent's catalog, not from the id on
   * the row, so the catalog is read as soon as the composer names an agent. It
   * costs one command per thread and live process and starts nothing: without a
   * live agent the daemon answers with the presets that agent is known to ship. */
  effect(() => {
    refreshWorkModes();
  });

  /* The thread on screen in an active window has been read: a run that ends
   * while the person is looking at it leaves no Done mark, and bringing the
   * window back to that thread reads a completion they missed while away. */
  effect(() => {
    if (lifecycle() !== "active") return;
    const id = activeThreadId();
    dismissWatchedDoneMark(id === null ? null : projectedShell(id), true);
  });

  /* The composer's completion list: the agent's catalog is asked for when a word
   * starts naming a command (again for each open, and when the thread's process
   * appears or restarts), the checkout's paths the first time it names one, and
   * hidden-again is forgotten as the word changes. */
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

  /* Opening settings starts on the environment whose thread is on screen. Choosing
   * another environment inside the page re-reads that daemon without moving the
   * window: this effect only runs when the dialog opens or closes. */
  effect(() => {
    if (!settingsOpen()) return;
    beginSettings(activeEnvironmentId());
  });

  // The overlay has its own reactive root. Re-read when an open panel reconnects,
  // and discard a response from an earlier open or connection generation.
  effect(() => {
    const opened = settingsOpen();
    const environmentId = settingsEnvironmentId();
    const ready = environmentSession(environmentId)?.status === "live";
    const generation = beginSettingsRead();
    const daemon = commandsForEnvironment(environmentId);
    if (!opened || !ready || daemon === null) return;
    beginPiRead();
    void daemon.piProgram()
      .then((program) => {
        if (settingsReadIsCurrent(generation)) notePiProgram(program);
      })
      .catch((error: unknown) => {
        if (settingsReadIsCurrent(generation))
          notePiRefusal(error instanceof Error ? error.message : String(error));
      });
  });

  const ticker = setInterval(() => {
    now.set(Date.now());
  }, 1000);
  cleanup(() => {
    invalidateSettingsReads();
    clearInterval(ticker);
    projectRepositories.dispose();
    /* Each daemon outlives the window — another window may have it open — so this
     * closes our sockets and nothing else. The SSH forwards, by contrast, are this
     * process's, so their children are closed here rather than left behind. */
    void stopAllEnvironments();
  });

  /* The composer's global keys belong to the composer, not to a modal, menu or
   * palette drawn over it. Their bindings say `when: "always"` so they can outrank
   * the composer's own input; reading the overlays here keeps ArrowUp, a send
   * shortcut or a queue action from changing the hidden draft while a settings
   * field, the model picker, a permission menu, a dialog or search has the focus. */
  const composerShortcutBlocked = () =>
    terminalShortcuts() !== null
    || sidebarPanel() !== null
    || renaming() !== null
    || settingsOpen()
    || modelMenuOpen()
    || permissionsMenu() !== null
    || pendingDialog() !== null
    || messageSearchOpen();

  keymap.bind("mod+b", toggleSidebar);
  keymap.bind("mod+j", toggleTerminal, { when: "always" });
  keymap.bind("mod+alt+b", toggleTerminal, { when: "always" });
  keymap.bind("mod+n", () => {
    const actions = terminalShortcuts();
    if (actions === null) newThreadFromSidebar();
    else actions.newTab();
  }, { when: "always" });
  if (!apple) {
    // On Windows and Linux Ctrl+letter is the terminal's own input (Ctrl+D is
    // EOF, Ctrl+N history, Ctrl+W delete-word, Ctrl+J newline); shortcuts
    // that stay usable while a terminal has focus use Ctrl+Shift instead.
    keymap.bind("mod+shift+t", () => {
      const actions = terminalShortcuts();
      if (actions !== null) actions.newTab();
    }, { when: "always" });
  }
  keymap.bind("mod+shift+n", () => newThreadFromSidebar(true), { when: "always" });
  keymap.bind("mod+shift+f", () => messageSearchOpen.set(true), { when: "always" });
  effect(() => {
    const actions = terminalShortcuts();
    if (actions === null) return;
    return keymap.bind({
      [apple ? "mod+d" : "mod+shift+d"]: () => actions.split("horizontal"),
      [apple ? "mod+shift+d" : "mod+shift+alt+d"]: () => actions.split("vertical"),
      [apple ? "mod+w" : "mod+shift+w"]: actions.closePane,
    }, { when: "always", forFocus: true });
  });

  /* A bound keystroke is taken from the input, so ArrowUp/ArrowDown are bound
   * only while a recall can actually happen: an empty draft, or one still
   * holding a recalled prompt. Otherwise the caret keeps moving normally. */
  effect(() => {
    if (composerShortcutBlocked()) return;
    const id = activeThreadId();
    const entries = promptHistoryEntries(id === null ? [] : projectedMessages(id));
    if (entries.length === 0) return;
    const recalled = historyIndex() !== null;
    if (!recalled && draft().trim() !== "") return;
    const removeUp = keymap.bind("up", () => recallPrompt("backward"), { when: "always" });
    if (!recalled) return removeUp;
    const removeDown = keymap.bind("down", () => recallPrompt("forward"), { when: "always" });
    return () => {
      removeUp();
      removeDown();
    };
  });

  /* ⌘/Ctrl+Return is T3 Code's `composer.sendAlternate`: the other dispatch.
   * `when: "always"` because the composer's input takes Return itself. */
  keymap.bind("mod+enter", () => {
    if (!composerShortcutBlocked()) dispatchPrompt(true);
  }, { when: "always" });
  /* Esc: a rename in the header is what Esc leaves first; then a queued prompt
   * being edited; then Pi's RPC docs: clear the queue, abort, give the text back. */
  function escapeComposer() {
    if (composerCompletionHidden() === false && composerRows() !== null) {
      // Leaving the list is what Esc means while it is open; the draft stays, so
      // the user can keep typing the word they were writing.
      composerCompletionHidden.set(true);
      return;
    }
    if (sidebarPanel() !== null) {
      if (sidebarPanel() === "add" && projectActionBusy()) return;
      closeSidebarPanel();
      return;
    }
    if (renaming() !== null) {
      cancelRename();
      return;
    }
    if (permissionsMenu() !== null) {
      closePermissionsMenu();
      return;
    }
    if (modelMenuOpen()) {
      closeModelPicker();
      return;
    }
    if (settingsOpen()) {
      settingsOpen.set(false);
      return;
    }
    if (editingQueueRow() !== null) {
      cancelQueueEdit();
      return;
    }
    /* A question Pi asked is the first thing Esc leaves: the run is waiting on it,
     * so there is nothing else to interrupt. Esc is Pi's own "cancelled". */
    if (pendingDialog() !== null) {
      answerDialog({ cancelled: true });
      return;
    }
    if (runInFlight()) stopRun();
  }
  effect(() => {
    if (terminalShortcuts() !== null) return;
    return keymap.bind("escape", escapeComposer, { when: "always" });
  });

  /* T3 Code's `thread.steerQueuedMessage` and `thread.editQueuedMessage`. */
  /* Both shortcuts address the card's rows. A steering prompt is not one of them:
   * it is already in the transcript, and pulling it out of Pi's queue is what Esc
   * does, which hands its words back to the composer along with the rest. */
  keymap.bind("mod+shift+enter", () => {
    if (composerShortcutBlocked()) return;
    const next = queuedFollowUps()[0];
    if (next !== undefined) sendQueuedNow(next);
  }, { when: "always" });
  keymap.bind("alt+up", () => {
    if (composerShortcutBlocked()) return;
    const rows = queuedFollowUps();
    const latest = rows[rows.length - 1];
    if (latest !== undefined) beginQueueEdit(latest);
  }, { when: "always" });
  /* T3 Code's `composer.mode`: the permission selector's shortcut, taken from the
   * composer's input the way the send keys are. */
  keymap.bind("mod+shift+a", openPermissionSelector, { when: "always" });

  return (
    <View class="flex-1 flex-row bg-background text-foreground" style={{ backgroundColor: palette.background }}>
      {/* The sidebar and the chat lane, with the drag between them. nsh's
       * `ResizablePanelGroup` is T3 Code's resizable sidebar: a band over the
       * boundary, invisible until the pointer is on it, and the drag itself run in
       * the core — the boundary moves every frame with no round trip to JS, and only
       * the width the drag ended at comes back, to be kept and persisted. */}
      <ResizablePanelGroup
        axis="horizontal"
        handleClass="w-[2px] bg-transparent group-hover:bg-border group-active:bg-muted-foreground"
        handleAccessibilityLabel={t("sidebar.resize")}
      >
        <ResizablePanel
          testID="sidebar-panel"
          size={sidebarWidth()}
          minSize={sidebarMinWidth()}
          maxSize={sidebarMaxWidth()}
          visible={sidebarOpen()}
          onResize={(event) => {
            sidebarWidth.set(event.size);
            storeSidebarWidth(event.size);
          }}
        >
          <Sidebar openMessageSearch={() => messageSearchOpen.set(true)} />
        </ResizablePanel>
        <ResizablePanel minSize={terminalOpen() ? 380 : 100} style={{ flexDirection: "row", backgroundColor: palette.background }}>
        <View testID="chat-column" style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <TopBar
          changesOpen={workspacePanel() === "changes"}
          toggleChanges={() => workspacePanel() === "changes" ? closeWorkspacePanel() : openWorkspacePanel("changes")}
        />
        {/* Typing while the transcript or an overlay here holds the keyboard
         * goes to the composer's input (its first input), not the view. */}
        <View
          captureKeys="text"
          class="flex-1 min-h-0"
          style={{ flex: 1, minWidth: 0, minHeight: 0, position: "relative" }}
          onLayout={(event) => laneHeight.set(event.bounds.size.height)}
        >
          <If when={!showTranscript()}>
            <View
              class="w-full flex-1 items-center justify-center"
              style={{ flex: 1, minHeight: 0, paddingHorizontal: LANE_MIN_INSET, alignItems: "center", justifyContent: "center" }}
            >
              <View class="w-full items-center" style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, alignItems: "center" }}>
                <Text style={{ color: palette.foreground, fontSize: 30, fontWeight: "400", letterSpacing: -0.75, textAlign: "center", lineHeight: 36 }}>
                  {t("app.headline", { project: currentShell() ? projectTitle(currentShell()!.project) : draftProjectLabel() })}
                </Text>
                <View style={{ paddingTop: 8, paddingBottom: 20 }}>
                  <Text style={{ color: palette.mutedForeground, fontSize: 14 }}>{t("app.orStartWithoutProject")}</Text>
                </View>
                <Composer />
              </View>
            </View>
          </If>
          <If when={showTranscript()}>
            <View
              class="w-full flex-1 min-h-0 justify-end"
              style={{ width: "100%", flex: 1, minHeight: 0 }}
            >
              <Transcript />
              <View style={{ width: "100%", alignItems: "center", paddingHorizontal: LANE_MIN_INSET }}>
                <View style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH }}>
                  <QueuedRuns />
                  <Composer />
                </View>
              </View>
            </View>
          </If>
          {/* T3 Code's details card, in the mode its canvas picks when the chat lane is
           * too narrow to sit beside one: a card floating over the canvas, 12pt in from
           * its top and right edge, as tall as its content and capped by the canvas. */}
          <If when={detailsOpen()}>
            <View
              style={{
                position: "absolute",
                top: DETAILS_CARD_GAP,
                right: DETAILS_CARD_GAP,
                width: DETAILS_WIDTH,
                height: detailsHeight(),
                zIndex: 10,
              }}
            >
              <ThreadDetailsCard openScripts={openProjectScripts} />
            </View>
          </If>
        </View>
        <If when={startupFailure() !== null}>
          <View testID="startup-failure" style={{ marginHorizontal: 24, marginBottom: 12, borderRadius: 12, borderWidth: 1, borderColor: withAlpha(palette.error, 0.5), backgroundColor: palette.errorSurface, padding: 16, gap: 8 }}>
            <Text style={{ color: palette.errorForeground, fontSize: 14, fontWeight: "500" }}>{startupFailure()?.title ?? ""}</Text>
            <Text style={{ color: palette.errorForeground, fontSize: 13 }}>{startupFailure()?.message ?? ""}</Text>
            <View style={{ flexDirection: "row", gap: 16 }}>
              <View testID="startup-retry" onPress={retryStartup}><Text style={{ color: palette.foreground, fontSize: 13 }}>{t("app.retryConnection")}</Text></View>
              <View testID="startup-copy-details" onPress={copyStartupDetails}><Text style={{ color: palette.foreground, fontSize: 13 }}>{t("common.copyDetails")}</Text></View>
            </View>
          </View>
        </If>
        <If when={startupFailure() === null && connectionError().length > 0}>
          <View class="mx-6 mb-3 rounded-xl border border-error bg-error-surface px-4 py-3" style={{ marginLeft: 24, marginRight: 24, marginBottom: 12, borderRadius: 12, borderWidth: 1, borderColor: withAlpha(palette.error, 0.5), backgroundColor: palette.errorSurface, paddingHorizontal: 16, paddingVertical: 12 }}>
            <Text style={{ color: palette.errorForeground, fontSize: 13 }}>{connectionError()}</Text>
          </View>
        </If>
        </View>
        <If when={workspacePanel() !== null && currentShell() !== null}>
          <View style={{ width: changesWidth(), flexShrink: 0, borderLeftWidth: 1, borderLeftColor: palette.border }}>
            <If when={workspacePanel() === "changes"}>
              <WorkspaceChangesPanel threadId={activeThreadId()} close={closeWorkspacePanel} headerHeight={barHeight()} />
            </If>
            <If when={workspacePanel() === "scripts"}>
              <ProjectScriptsPanel threadId={activeThreadId()} close={closeWorkspacePanel} headerHeight={barHeight()} />
            </If>
          </View>
        </If>
        </ResizablePanel>
        <ResizablePanel
          testID="right-panel"
          class="flex-col"
          size={terminalPanelWidth()}
          minSize={TERMINAL_PANEL_MIN_WIDTH}
          maxSize={Math.max(TERMINAL_PANEL_MIN_WIDTH, windowSize().width - (sidebarOpen() ? sidebarWidth() : 0) - 380)}
          fixed
          visible={terminalOpen()}
          onResize={(event) => keepTerminalPanelWidth(event.size)}
        >
          <Each of={terminalOpen() && terminalThreadKey() !== null ? [terminalThreadKey()!] : []} key={(key) => key}>
            {(key) => {
              const shell = currentShell()!;
              return <TerminalPanel
                threadId={shell.id}
                environmentId={shell.environmentId}
                threadKey={key()}
                toolbarHeight={barHeight()}
                close={toggleTerminal}
                onKeyboardFocus={(actions) => terminalShortcuts.set(actions)}
                onAddContext={(session, selected) =>
                  addDraftTerminalContext(key(), session.id, t("terminal.label", { number: session.number }), selected)}
              />;
            }}
          </Each>
        </ResizablePanel>
      </ResizablePanelGroup>
      <If when={messageSearchOpen()}>
        <Dialog testID="message-search-dialog" animation="none" onOpenChange={(event) => { if (!event.open) messageSearchOpen.set(false); }}
          backdropStyle={{ backgroundColor: palette.scrim }}
          style={{ position: "absolute", top: 52, alignSelf: "center", width: 650, maxWidth: "94%", height: 590, maxHeight: "85%", overflow: "hidden", borderRadius: 12, borderWidth: 1, borderColor: palette.border }}>
          <MessageSearchPanel close={() => messageSearchOpen.set(false)} autofocus />
        </Dialog>
      </If>
      <If when={sidebarPanel() === "add"}>
        <AddProjectDialog
          environments={() =>
            environmentSessions().map((session) => ({
              id: session.id,
              label: session.id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : session.label,
              ready: session.status === "live",
            }))
          }
          environment={() => addProjectEnvironment()}
          onPickEnvironment={(id) => addProjectEnvironment.set(id)}
          busy={() => projectActionBusy()}
          error={() => projectActionError()}
          onAdd={(path) => {
            void registerSidebarProject(addProjectEnvironment(), path);
          }}
          onBrowse={(environment, path) => {
            const daemon = commandsForEnvironment(environment);
            if (daemon === null) return Promise.reject(new Error(t("environment.isDisconnected")));
            return daemon.browseProjects(path);
          }}
          onClose={closeSidebarPanel}
        />
      </If>
      <ClosingPresence when={() => sidebarPanel() === "filter"}>
        {(closing) => (
          <SidebarProjectPanel
            closing={closing}
            anchor={projectFilterControlView()}
            groups={() => projectGroups()}
            environmentLabel={environmentLabel}
            scope={() => selectedGroups().map((group) => group.id)}
            busy={() => projectActionBusy()}
            error={() => projectActionError()}
            onSelect={selectSidebarProject}
            onAddProject={() => openSidebarPanel("add")}
            onClose={closeSidebarPanel}
          />
        )}
      </ClosingPresence>
      <If when={sidebarPanel() === "new"}>
        <NewThreadDialog
          environments={() => environmentSessions().map((session) => ({ id: session.id, label: session.id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : session.label, ready: session.status === "live" }))}
          groups={() => projectGroups()}
          currentProjectId={() => currentShell()?.project ?? projectId()}
          busy={() => projectActionBusy()}
          error={() => projectActionError()}
          onChoose={(id) => startNewThread(id)}
          onClose={closeSidebarPanel}
        />
      </If>
      <If when={settingsOpen()}>
        <SettingsDialog
          startupProblem={() => startupFailure()}
          onCopyDetails={copyStartupDetails}
          onSave={savePiProgram}
          onClear={() => {
            notePiDraft("");
            savePiProgram();
          }}
          onClose={() => settingsOpen.set(false)}
          projects={settingsProjects}
          implicit={isImplicitProject}
          projectsBusy={() => projectDeleting()}
          projectDeleteError={() => projectDeleteError()}
          onRemoveProject={askDeleteProject}
        />
      </If>
      <ClosingPresence when={() => modelMenuOpen()}>
        {(closing) => (
          <ModelPicker
            closing={closing}
            anchor={modelControlView()}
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
            onClose={closeModelPicker}
          />
        )}
      </ClosingPresence>
      <DeleteThreadDialog />
      <DeleteProjectDialog />
      <WorkModeConfirmation />
    </View>
  );
}

/** The sidebar's brand row: the toggle, the mark and its name, and the history
 * buttons. T3 Code measures this row to set the sidebar's floor
 * (`SidebarBrandWidthProbe` → `resolveThreadSidebarMinimumWidth`); nexo measures the
 * one row it has, by letting it take its content's width inside the bar and reading
 * that back, so nothing is drawn twice and no control gets a second copy. */
function SidebarBrand() {
  return (
    <View
      class="flex-row items-center gap-4"
      style={{
        alignSelf: "flex-start",
        flexDirection: "row",
        alignItems: "center",
        gap: 13,
        paddingLeft: titleBar().left + 8,
        paddingRight: 20,
      }}
      onLayout={(event) => sidebarBrandWidth.set(event.bounds.size.width)}
    >
      <IconButton src={sidebarIcon} label={t("sidebar.hide")} onPress={toggleSidebar} />
      <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Image src={nexoIcon} style={{ width: 22, height: 22 }} />
        <Text style={{ color: palette.foreground, fontSize: 16, fontWeight: "600" }}>Nexo</Text>
      </View>
      <IconButton src={arrowLeftIcon} label={t("sidebar.back")} onPress={() => {}} />
      <IconButton src={arrowRightIcon} label={t("sidebar.forward")} onPress={() => {}} />
    </View>
  );
}

function Sidebar(props: { openMessageSearch: () => void }) {
  const shells = computed(allShells);
  const view = computed(() => sidebarThreads(shells(), projects(), expandedProjectScope(), search(), now(), sidebarEnvironmentLabels(), projectGroupLabels()));
  const pinned = () => view().pinned;
  const working = () => view().working;
  const idle = () => view().active;
  const settled = () => view().settled;
  const settledListed = () => settled().listed;
  const archived = () => view().archived;
  /* The top groups open by default and remember the person's own folds, as the
   * Working, Settled and Archived shelves do. */
  const pinnedShelfOpen = signal(true);
  const activeShelfOpen = signal(true);
  /** A collapsed shelf still shows the thread you are looking at. */
  const routeRow = (shells: ThreadShell[]) => shells.filter((shell) => shell.id === activeThreadId());
  const pinnedRows = () => (pinnedShelfOpen() ? pinned() : routeRow(pinned()));
  const activeRows = () => (activeShelfOpen() ? idle() : routeRow(idle()));
  /** The Working shelf opens itself while it has tasks; a close the person made by
   * hand here is final. Settled and Archived stay collapsed until you open them. */
  const workingOpen = () => !workingShelfUserClosed() && working().length > 0;
  const workingRows = () => (workingOpen() ? working() : routeRow(working()));
  const settledRows = () => (settledShelfOpen() ? settledListed() : routeRow(settledListed()));
  const archivedRows = () => (archivedShelfOpen() ? archived().listed : routeRow(archived().listed));
  const hasShelf = () =>
    working().length > 0 || settled().listed.length > 0 || archived().listed.length > 0;
  /** Open shelves split their share of the sidebar, so three of them cannot leave
   * the thread list with nothing; a closed shelf asks for no rows. */
  const openShelves = () =>
    (workingOpen() ? 1 : 0) +
    (settledShelfOpen() && settled().listed.length > 0 ? 1 : 0) +
    (archivedShelfOpen() && archived().listed.length > 0 ? 1 : 0);
  const shelfRowsMax = () => {
    const share = Math.round((sidebarHeight() * 0.45) / Math.max(1, openShelves()));
    return Math.max(SHELF_ROWS_MIN, Math.min(SHELF_ROWS_MAX, share));
  };
  const loadMoreOnScroll = (event: ScrollEvent) => {
    loadMoreThreadsNearEnd(event.contentSize.height - event.size.height - event.offset.y);
  };

  return (
    <View
      class="shrink-0 flex-col border-r border-sidebar-border bg-sidebar"
      style={{ flexGrow: 1, flexShrink: 0, borderRightWidth: 1, borderRightColor: palette.sidebarBorder, backgroundColor: palette.sidebar }}
      onLayout={(event) => sidebarHeight.set(Math.round(event.bounds.size.height))}
    >
      <View desktop={{ windowDrag: true }} style={{ height: barHeight(), justifyContent: "center" }}>
        <SidebarBrand />
      </View>
      <View class="flex-row items-center gap-2 px-5 pb-4" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingBottom: 16 }}>
        <IconButton src={searchIcon} label={t("messageSearch.title")} testID="open-message-search" onPress={props.openMessageSearch} />
        <Input
          testID="thread-search"
          value={search()}
          onChange={(event) => search.set(event.value)}
          placeholder={t("sidebar.search")}
          style={{ flex: 1, height: 34, color: palette.foreground, fontSize: 15, backgroundColor: "transparent", padding: 0, borderWidth: 0 }}
        />
        <If when={search().length > 0}>
          <IconButton src={xIcon} label={t("sidebar.clearSearch")} testID="sidebar-clear-search" onPress={() => search.set("")} />
        </If>
        <IconButton src={filterIcon} label={t("sidebar.filter")} testID="sidebar-filter" ref={(node) => { setProjectFilterControl(node); }} tint={projectScope().length > 0 ? palette.updateForeground : undefined} expanded={sidebarPanel() === "filter"} onPress={() => sidebarPanel() === "filter" ? closeSidebarPanel() : openSidebarPanel("filter")} />
        <IconButton src={folderPlusIcon} label={t("sidebar.addProject")} testID="sidebar-add-project" disabled={connection() !== "ready" || projectActionBusy()} expanded={sidebarPanel() === "add"} onPress={() => sidebarPanel() === "add" ? closeSidebarPanel() : openSidebarPanel("add")} />
        <IconButton src={composeIcon} label={t("sidebar.newThread")} testID="sidebar-new-thread" disabled={!environmentSessions().some((session) => session.status === "live") || projectActionBusy()} expanded={sidebarPanel() === "new"} onPress={(event) => newThreadFromSidebar(event.modifiers.shift)} />
      </View>
      <If when={projectScope().length > 0}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 22, paddingBottom: 8 }}>
          <Text testID="sidebar-project-scope" style={{ flex: 1, color: palette.updateForeground, fontSize: 12, numberOfLines: 1 }}>
            {selectedGroups().map((group) => group.label).join(", ")}
          </Text>
          <View testID="sidebar-clear-scope" accessibilityLabel={t("sidebar.showAllProjects")} onPress={() => projectScope.set([])} style={{ padding: 4 }}>
            <Text style={{ color: palette.mutedForeground, fontSize: 13 }}>×</Text>
          </View>
        </View>
      </If>
      <Scroll testID="thread-sidebar" smoothWheel class="flex-1" style={{ flex: 1, minHeight: 0 }} onScroll={loadMoreOnScroll}>
        <View class="gap-1 px-3" style={{ gap: 4, paddingHorizontal: 12 }}>
          <If when={sidebarDraftText().length > 0}>
            <SidebarDraftRow />
          </If>
          <If when={pinned().length > 0}>
            <View testID="sidebar-pinned">
              <SectionHeader
                id="pinned"
                label={t("sidebar.pinned")}
                count={pinned().length}
                expanded={pinnedShelfOpen()}
                onToggle={() => pinnedShelfOpen.set(!pinnedShelfOpen())}
              />
              <ThreadRowGroup shells={pinnedRows} />
            </View>
          </If>
          <If when={idle().length > 0}>
            <SectionHeader
              id="active"
              label={t("sidebar.active")}
              count={idle().length}
              expanded={activeShelfOpen()}
              onToggle={() => activeShelfOpen.set(!activeShelfOpen())}
            />
            <ThreadRowGroup shells={activeRows} />
          </If>
          <If when={connection() === "ready" && view().total === 0}>
            <Text style={{ color: palette.mutedForeground, fontSize: 13, paddingHorizontal: 10, paddingTop: 14, lineHeight: 20 }}>
              {projectedThreadIds().length === 0 ? t("sidebar.empty") : t("sidebar.noMatching")}
            </Text>
          </If>
        </View>
      </Scroll>
      {/* The shelves dock under the list instead of scrolling with it: a shelf is
          never carried off by the Active rows, and an open shelf scrolls its own
          rows inside `shelfRowsMax()`. T3 Code keeps them in the list's single
          scroll; docking is the deliberate difference here. */}
      <If when={hasShelf()}>
        <View testID="sidebar-shelves" class="gap-1 px-3" style={{ gap: 4, paddingHorizontal: 12, flexShrink: 0 }}>
          <If when={working().length > 0}>
            <SectionHeader
              id="working"
              label={t("sidebar.working")}
              count={working().length}
              expanded={workingOpen()}
              onToggle={() => workingShelfUserClosed.set(workingOpen())}
            />
            <Scroll testID="sidebar-working-rows" style={{ maxHeight: shelfRowsMax(), minHeight: 0 }} onScroll={loadMoreOnScroll}>
              <ThreadRowGroup shells={workingRows} />
            </Scroll>
          </If>
          <If when={settled().listed.length > 0}>
            <SectionHeader
              id="settled"
              label={t("sidebar.settled")}
              count={settled().listed.length + settled().olderCount}
              expanded={settledShelfOpen()}
              onToggle={() => settledShelfOpen.set(!settledShelfOpen())}
            />
            <Scroll testID="sidebar-settled-rows" style={{ maxHeight: shelfRowsMax(), minHeight: 0 }} onScroll={loadMoreOnScroll}>
              <ThreadRowGroup shells={settledRows} />
              <If when={settledShelfOpen() && settled().olderCount > 0}>
                <Text style={{ color: palette.mutedForeground, fontSize: 12, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 10 }}>
                  {settled().olderCount === 1
                    ? t("sidebar.olderSettled.one", { count: settled().olderCount })
                    : t("sidebar.olderSettled.many", { count: settled().olderCount })}
                </Text>
              </If>
            </Scroll>
          </If>
          {/* Archived is a shelf of its own, not a fourth state: an archived row is
              in none of the others, and unarchiving puts it back where it was. */}
          <If when={archived().listed.length > 0}>
            <SectionHeader
              id="archived"
              label={t("sidebar.archived")}
              count={archived().listed.length + archived().olderCount}
              expanded={archivedShelfOpen()}
              onToggle={() => archivedShelfOpen.set(!archivedShelfOpen())}
            />
            <Scroll testID="sidebar-archived-rows" style={{ maxHeight: shelfRowsMax(), minHeight: 0 }} onScroll={loadMoreOnScroll}>
              <ThreadRowGroup shells={archivedRows} />
              <If when={archivedShelfOpen() && archived().olderCount > 0}>
                <Text style={{ color: palette.mutedForeground, fontSize: 12, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 10 }}>
                  {archived().olderCount === 1
                    ? t("sidebar.olderArchived.one", { count: archived().olderCount })
                    : t("sidebar.olderArchived.many", { count: archived().olderCount })}
                </Text>
              </If>
            </Scroll>
          </If>
        </View>
      </If>
      <View class="px-5 pb-5" style={{ paddingHorizontal: 20, paddingBottom: 18 }}>
        <View
          class="flex-row items-center justify-between"
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingTop: 10,
            paddingBottom: 4,
            borderTopWidth: 1,
            borderTopColor: palette.sidebarBorder,
          }}
        >
          <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <IconButton
              src={settingsIcon}
              label={t("sidebar.settings")}
              testID="sidebar-settings"
              expanded={settingsOpen()}
              onPress={openSettings}
            />
            <IconGlyph src={gitBranchIcon} />
            <IconGlyph src={chartIcon} />
          </View>
          <IconGlyph src={refreshIcon} />
        </View>
      </View>
    </View>
  );
}

/* T3 Code's `ChatHeader`, the chat column's whole header: the thread's breadcrumb
 * and nothing else. The project item starts a thread in that project, the title
 * opens the thread's menu, a double click renames it in place, and a right click
 * anywhere on the breadcrumb opens the menu at the pointer. T3 Code's panel controls
 * sit at the right edge: thread details and workspace changes.
 * Every signal is read where it is used, never held in a local. */
function TopBar(props: { changesOpen: boolean; toggleChanges: () => void }) {
  const editing = () => renamingTitle();
  const project = () => {
    const shell = currentShell();
    return shell === null ? draftProjectLabel() : projectName(shell.project);
  };
  return (
    <View
      desktop={{ windowDrag: true }}
      class="flex-row items-center"
      style={{
        height: barHeight(),
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: sidebarOpen() ? GUTTER : titleBar().left + 8,
        paddingRight: GUTTER,
      }}
    >
      <If when={!sidebarOpen()}>
        <View style={{ paddingRight: 12 }}>
          <IconButton src={sidebarIcon} label={t("sidebar.show")} onPress={toggleSidebar} />
        </View>
      </If>
      <View
        onContextMenu={(event) => {
          cancelTitleMenu();
          openThreadMenu(event.pagePosition);
        }}
        class="flex-row items-center flex-1 min-w-0"
        style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1, minWidth: 0 }}
      >
        <View
          testID="header-project"
          onPress={() => startNewThread()}
          tooltip={tip(t("header.newThreadIn", { project: project() }))}
          class="flex-row items-center"
          style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}
        >
          <ProjectMark
            testID="header-project-mark"
            name={project()}
            size={14}
          />
          <Text
            style={{ color: palette.mutedForeground, fontSize: 14, fontWeight: "500", maxWidth: 160, numberOfLines: 1 }}
          >
            {project()}
          </Text>
        </View>
        <Text style={{ color: palette.mutedForeground, fontSize: 14, flexShrink: 0 }}>/</Text>
        <View
          testID="thread-title"
          tooltip={tip(currentShell()?.title ?? t("sidebar.newThread"))}
          onPress={(event) => {
            /* A draft has no thread to act on: only a thread has a menu. */
            if (currentShell() === null) return;
            /* A double click renames; a single one opens the menu, but only once
             * the rename interval has passed without a second click. */
            if (event.clickCount >= 2) {
              cancelTitleMenu();
              startRename();
              return;
            }
            scheduleTitleMenu(event.pagePosition);
          }}
          onMouseEnter={() => titleHover.set(true)}
          onMouseLeave={() => titleHover.set(false)}
          class="flex-row items-center flex-1"
          style={{ flexDirection: "row", alignItems: "center", gap: 4, flex: 1, minWidth: 40 }}
        >
          <If when={editing() === null}>
            <Text
              style={{ color: palette.foreground, fontSize: 14, fontWeight: "500", flexShrink: 1, numberOfLines: 1 }}
            >
              {currentShell()?.title ?? t("sidebar.newThread")}
            </Text>
          </If>
          <If when={editing() !== null}>
            <Input
              testID="rename-input"
              value={editing() ?? ""}
              onChange={(event) => {
                const edit = renaming();
                if (edit !== null) renaming.set({ ...edit, title: event.value });
              }}
              onSubmit={() => commitRename()}
              onBlur={() => commitRename()}
              submitBehavior="submit"
              autoFocus
              style={{
                flex: 1,
                minWidth: 0,
                height: 24,
                padding: 2,
                color: palette.foreground,
                fontSize: 14,
                backgroundColor: "transparent",
                borderWidth: 1,
                borderColor: withAlpha(palette.primary, 0.5),
                borderRadius: 4,
              }}
            />
          </If>
          <If when={editing() === null && titleHover() && currentShell() !== null}>
            {/* T3 Code's chevron opens the menu at once, skipping the rename delay. */}
            <View
              testID="thread-title-menu"
              onPress={(event) => {
                cancelTitleMenu();
                openThreadMenu(event.pagePosition);
              }}
              style={{ width: 16, height: 16, flexShrink: 0, alignItems: "center", justifyContent: "center" }}
            >
              <Image
                src={chevronDownIcon}
                style={{ width: 14, height: 14, flexShrink: 0, tintColor: palette.mutedForeground }}
              />
            </View>
          </If>
        </View>
      </View>
      {/* T3 Code's `PanelLayoutControls`, at the header's right end. */}
      <View
        class="flex-row items-center"
        style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}
      >
        <BackgroundTasks />
        <HeaderToggle
          id="thread-details"
          src={squareMenuIcon}
          label={t("header.threadDetails")}
          pressed={detailsOpen()}
          onPress={toggleDetails}
        />
        <HeaderToggle
          id="right-panel"
          src={panelRightIcon}
          label={t("changes.title")}
          disabled={currentShell() === null}
          pressed={props.changesOpen && currentShell() !== null}
          onPress={props.toggleChanges}
        />
      </View>
    </View>
  );
}

/* T3 Code's thread details card: what the thread on screen is. T3 Code's own card
 * carries the environment, the editor, project scripts, the branch, its git actions,
 * servers, automations, lineage and usage; Nexo shows the rows it has data for, in
 * the same three groups and the same row anatomy — a 16pt icon, a 13pt label, a
 * muted value at the trailing edge — and floats over the canvas in the composer
 * card's own glass. The frame that holds it to the canvas's right edge is the
 * caller's. */
/** A token count the way a meter reads it: whole thousands above 1k. */
function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return `${tokens}`;
}

function ThreadDetailsCard(props: { openScripts: () => void }) {
  const shell = () => currentShell();
  /* What this thread has spent, once its agent has said. Pi reports nothing, so
   * the rows simply are not there. */
  const usage = () => {
    const s = shell();
    return s === null || threadLoading() ? null : projectedUsage(s.id);
  };
  const contextLabel = () => {
    const report = usage();
    const used = report?.contextUsed ?? null;
    const size = report?.contextSize ?? null;
    if (used !== null && size !== null) return `${formatTokens(used)} / ${formatTokens(size)}`;
    if (used !== null) return formatTokens(used);
    if (size !== null) return t("usage.of", { size: formatTokens(size) });
    return t("usage.notReported");
  };
  const tokenLabel = () => {
    const report = usage();
    if (report === null) return t("usage.notReported");
    const parts: string[] = [];
    if (report.inputTokens !== null && report.inputTokens !== undefined)
      parts.push(t("usage.input", { tokens: formatTokens(report.inputTokens) }));
    if (report.outputTokens !== null && report.outputTokens !== undefined)
      parts.push(t("usage.output", { tokens: formatTokens(report.outputTokens) }));
    if (report.cacheReadTokens !== null && report.cacheReadTokens !== undefined && report.cacheReadTokens > 0)
      parts.push(t("usage.cached", { tokens: formatTokens(report.cacheReadTokens) }));
    return parts.length === 0 ? t("usage.notReported") : parts.join(" · ");
  };
  const checkout = () => {
    const s = shell();
    if (s === null) return "";
    return formatWorktreePathForDisplay(s.worktreePath ?? (repoRoot() || projectDirectory()));
  };
  const workspaceMode = () => {
    const s = shell();
    if (s === null) return "";
    return resolveLockedWorkspaceLabel(s.worktreePath, resolveEffectiveEnvMode({
      worktreePath: s.worktreePath,
      draftEnvMode: draftEnvMode(),
    }));
  };
  const branch = () => {
    const s = shell();
    if (s === null) return "";
    return s.branch ?? repoBranch() ?? t("header.noBranch");
  };
  const sessionFile = () => {
    const s = shell();
    if (s === null) return "";
    return s.sessionFile === null ? t("header.noSession") : (s.sessionFile.split(/[\\/]/).pop() ?? "");
  };
  return (
    <View
      testID="thread-details-card"
      class="flex-col overflow-hidden"
      style={{
        flex: 1,
        minHeight: 0,
        flexDirection: "column",
        borderRadius: 16,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.glass,
        backdropFilter: "blur(16px) saturate(1.08)",
        boxShadow: [
          { x: 0, y: 14, blur: 32, spread: -18, color: palette.shadow },
          { x: 0, y: 1, blur: 0, color: palette.glint, inset: true },
        ],
      }}
    >
      <Scroll smoothWheel class="flex-1" style={{ flex: 1, minHeight: 0 }}>
        {/* A scroll view takes the height it is given, not its content's, so the content
         * is measured and the card sized to it — T3 Code measures the card's content the
         * same way, to decide how much of it the room leaves room for. */}
        <View onLayout={(event) => detailsContent.set(event.bounds.size.height)}>
          <If when={shell() === null}>
            <Text style={{ color: palette.mutedForeground, fontSize: 13, lineHeight: 20, paddingHorizontal: 14, paddingTop: 12 }}>
              {t("app.noThreadOpen")}
            </Text>
          </If>
          <If when={shell() !== null}>
            <DetailsGroup separated={false}>
              <DetailsRow icon={nexoIcon} iconSize={14} label={projectTitle(shell()!.project)} />
              <DetailsRow testID="details-checkout" icon={folderIcon} label={checkout()} />
              <DetailsRow icon={folderGit2Icon} label={workspaceMode()} />
              <DetailsRow testID="details-project-scripts" icon={terminalIcon} label={t("scripts.title")} onPress={props.openScripts} />
            </DetailsGroup>
            <DetailsGroup separated={true}>
              <DetailsRow testID="details-branch" icon={gitBranchIcon} label={branch()} />
            </DetailsGroup>
            {/* Where T3 Code closes with usage and context, Nexo reports the Pi
             * session those numbers would come from. */}
            <DetailsGroup separated={true}>
              <DetailsRow testID="details-model" icon={piMark} tint={null} label={shell()!.model?.name ?? t("model.choose")} />
              <DetailsRow icon={activityIcon} label={t("header.status")} trailing={shell()!.activityRunStatus ?? shell()!.status} />
              <DetailsRow icon={messageSquareIcon} label={t("header.messages")} trailing={`${shell()!.itemCount}`} />
              <DetailsRow icon={clockIcon} label={t("header.lastActivity")} trailing={relativeTime(lastActivityMs(shell()!))} />
              <DetailsRow icon={calendarClockIcon} label={t("header.created")} trailing={relativeTime(Date.parse(shell()!.createdAt))} />
              <DetailsRow icon={fileTextIcon} label={sessionFile()} />
            </DetailsGroup>
            {/* Where T3 Code closes with usage and context: the numbers this
             * thread's agent reported, and nothing when it reports none. */}
            <If when={usage() !== null}>
              <DetailsGroup separated={true}>
                <DetailsRow testID="details-context" icon={chartIcon} label={t("usage.context")} trailing={contextLabel()} />
                <DetailsRow testID="details-tokens" icon={activityIcon} label={t("usage.tokens")} trailing={tokenLabel()} />
              </DetailsGroup>
            </If>
          </If>
        </View>
      </Scroll>
    </View>
  );
}

/* Where the card goes: T3 Code's `THREAD_DETAILS_CARD_GAP` (12pt from the canvas
 * edges) and a card as tall as its content, capped by the canvas height less the two
 * gaps. Both are measured: the canvas because the cap follows a resize, the content
 * because a scroll view reports no height of its own. */
const DETAILS_CARD_GAP = 12;
const laneHeight = signal(0);
const detailsContent = signal(0);
const detailsHeight = () =>
  Math.min(detailsContent() + 2, Math.max(0, laneHeight() - DETAILS_CARD_GAP * 2));

/* T3 Code's `ThreadDetailsSection`: rows grouped in the card, its heading hidden as
 * T3 Code's panel hides them, and a rule only between groups that have rows. */
function DetailsGroup(props: { separated: boolean; children?: JSX.Element }) {
  return (
    <View
      class="flex-col"
      style={{
        flexDirection: "column",
        paddingHorizontal: 8,
        paddingTop: 8,
        paddingBottom: 10,
        borderTopWidth: props.separated ? 1 : 0,
        borderTopColor: palette.border,
      }}
    >
      {props.children}
    </View>
  );
}

/* T3 Code's panel row: 32pt tall, a 16pt icon in the muted foreground, a 13pt medium
 * label at 80% of the foreground, and a muted value at the trailing edge. These rows
 * report state instead of opening something, so they take no press and show no
 * chevron. */
function DetailsRow(props: {
  testID?: string;
  icon: ImageAsset;
  /** `null` keeps the asset's own colours; a monochrome asset is told what to be. */
  tint?: string | null;
  iconSize?: number;
  label: string;
  trailing?: string;
  onPress?: () => void;
}) {
  const size = props.iconSize ?? 16;
  return (
    <View
      testID={props.testID}
      onPress={props.onPress}
      focusable={props.onPress !== undefined}
      role={props.onPress === undefined ? undefined : "button"}
      hoverStyle={props.onPress === undefined ? undefined : { backgroundColor: palette.accent }}
      class="flex-row items-center"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        height: 32,
        paddingHorizontal: 10,
        borderRadius: 8,
      }}
    >
      <Image
        src={props.icon}
        style={{
          width: size,
          height: size,
          flexShrink: 0,
          ...(props.tint === null ? {} : { tintColor: props.tint ?? palette.iconMuted }),
        }}
      />
      <Text
        style={{
          color: withAlpha(palette.foreground, 0.82),
          fontSize: 13,
          fontWeight: "500",
          flexShrink: 1,
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
      <If when={props.trailing !== undefined}>
        <Text style={{ color: palette.mutedForeground, fontSize: 12, fontWeight: "500", flexShrink: 0 }}>
          {props.trailing}
        </Text>
      </If>
    </View>
  );
}

/* T3 Code's `Toggle variant="ghost" size="sm"`: 28pt square, 16pt icon at 80% of
 * the foreground, `--accent` (white at 4%) on hover and while pressed. A panel that
 * does not exist yet is disabled and says so in its tooltip. */
function HeaderToggle(props: {
  src: ImageAsset;
  /** What the toggle is, kept out of its words: a test finds it by this, whatever
   * language the UI shows. */
  id: string;
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  unavailable?: string;
  onPress: () => void;
}) {
  const off = () => props.disabled === true;
  return (
    <View
      testID={`header-toggle-${props.id}`}
      onPress={props.onPress}
      accessibilityLabel={props.label}
      accessibilityState={{ pressed: props.pressed === true, disabled: off() }}
      disabled={off()}
      tooltip={tip(off() ? (props.unavailable ?? t("header.unavailable", { label: props.label })) : props.label)}
      hoverStyle={{ backgroundColor: palette.accent }}
      style={{
        width: 28,
        height: 28,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 8,
        backgroundColor: props.pressed === true ? palette.accent : "transparent",
      }}
    >
      <Image src={props.src} style={{ width: 16, height: 16, tintColor: off() ? palette.secondaryLabel : palette.foreground }} />
    </View>
  );
}

/** The one action in this app that cannot be taken back, asked in words first.
 *
 * The daemon keeps a deleted thread's row so the log that names it stays readable,
 * but nothing can be asked of the thread again — so the dialog says what goes (the
 * conversation) and what does not (the checkout, which has its own control and its
 * own rule about the last thread on a path). The row is read from the projection
 * rather than remembered, so the title it names is the one on screen. */
function DeleteThreadDialog() {
  const shell = () => {
    const id = deletingThread();
    return id === null ? null : projectedShell(id);
  };
  return (
    <If when={shell() !== null}>
      <Dialog
        testID="delete-thread-dialog"
        animation="none"
        backdropTestID="delete-thread-backdrop"
        backdropStyle={{ backgroundColor: palette.scrim }}
        onOpenChange={(event) => { if (!event.open) deletingThread.set(null); }}
        style={{ position: "absolute", top: Math.max(80, windowSize().height * 0.22), alignSelf: "center", width: 430, maxWidth: "92%", borderRadius: 16, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.popover, padding: 18, gap: 9 }}
      >
        <Text testID="delete-thread-title" style={{ color: palette.foreground, fontSize: 15, lineHeight: 21 }}>
          {t("dialogs.deleteThread.title", { title: shell()?.title ?? "" })}
        </Text>
        <Text testID="delete-thread-detail" style={{ color: palette.mutedForeground, fontSize: 13, lineHeight: 19 }}>
          {t("dialogs.deleteThread.body")}
        </Text>
        <If when={shell()?.worktreePath !== null && shell()?.worktreePath !== undefined}>
          <Text style={{ color: palette.secondaryLabel, fontSize: 12, lineHeight: 18 }}>
            {t("dialogs.deleteThread.checkout")}
          </Text>
        </If>
        <View class="flex-row items-center justify-end" style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6, paddingTop: 6 }}>
          <DialogAction testID="delete-thread-cancel" label={t("common.cancel")} disabled={() => false} onPress={() => deletingThread.set(null)} />
          <DialogAction
            testID="delete-thread-delete"
            label={t("common.delete")}
            primary
            destructive
            disabled={() => false}
            onPress={() => {
              const id = deletingThread();
              if (id !== null) confirmDeleteThread(id);
            }}
          />
        </View>
      </Dialog>
    </If>
  );
}

/** The project deletion's own ask, like the thread's: the daemon keeps the log
 * that names the threads, and the files the project names are not its to touch,
 * so the dialog says what goes (the project and its threads) and what does not.
 * The row is read from the projection rather than remembered. */
function DeleteProjectDialog() {
  const project = () => {
    const id = deletingProject();
    return id === null ? null : (projects()[id] ?? null);
  };
  return (
    <If when={project() !== null}>
      <Dialog
        testID="delete-project-dialog"
        animation="none"
        backdropTestID="delete-project-backdrop"
        backdropStyle={{ backgroundColor: palette.scrim }}
        onOpenChange={(event) => { if (!event.open) deletingProject.set(null); }}
        style={{ position: "absolute", top: Math.max(80, windowSize().height * 0.22), alignSelf: "center", width: 430, maxWidth: "92%", borderRadius: 16, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.popover, padding: 18, gap: 9 }}
      >
        <Text testID="delete-project-title" style={{ color: palette.foreground, fontSize: 15, lineHeight: 21 }}>
          {t("dialogs.deleteProject.title", { title: project()?.label ?? "" })}
        </Text>
        <Text testID="delete-project-detail" style={{ color: palette.mutedForeground, fontSize: 13, lineHeight: 19 }}>
          {t("dialogs.deleteProject.body")}
        </Text>
        <Text testID="delete-project-path" style={{ color: palette.secondaryLabel, fontSize: 12, lineHeight: 18 }}>
          {project()?.path ?? ""}
        </Text>
        <View class="flex-row items-center justify-end" style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6, paddingTop: 6 }}>
          <DialogAction testID="delete-project-cancel" label={t("common.cancel")} disabled={() => false} onPress={() => deletingProject.set(null)} />
          <DialogAction
            testID="delete-project-delete"
            label={t("common.remove")}
            primary
            destructive
            disabled={() => false}
            onPress={() => {
              const id = deletingProject();
              if (id !== null) confirmDeleteProject(id);
            }}
          />
        </View>
      </Dialog>
    </If>
  );
}

/** The row's surface and reveal, as T3 Code's `SidebarThreadRow` has them in its
 * card shape: `sidebar-row-hover` and `sidebar-row-active` are white at 8% and 11%
 * over black, its `secondary-label` is what the project, the branch and the time are
 * written in, and a revealed control fades in at the app's pointer tempo. */

/** T3 Code's `text-foreground/75`: a settled row's title, unlit until the pointer
 * comes to it (`group-hover:` in the row). */

/** A run in flight, in the blue this app gives it, and the indigo T3 Code gives
 * a thread blocked on the person. */

/** The in-progress new-thread draft pinned at the top of the sidebar while
 * another thread is open. Pressing it returns to the draft without discarding
 * its project or text. */
function SidebarDraftRow() {
  const project = () => sidebarDraftProjectLabel();
  const text = () => sidebarDraftText();
  return (
    <View style={{ paddingBottom: 8, marginBottom: 4, borderBottomWidth: 1, borderBottomColor: palette.sidebarBorder }}>
      <View
        testID="sidebar-draft-row"
        role="button"
        focusable={true}
        accessibilityLabel={`${t("sidebar.newThread")}: ${text()}`}
        onPress={openDraftThread}
        style={{
          flexDirection: "column",
          borderRadius: 6,
          paddingHorizontal: 10,
          paddingVertical: 10,
          backgroundColor: withAlpha(palette.warning, 0.08),
          transitionProperty: "backgroundColor",
          transitionDuration: duration(MOTION.instant),
          cursor: "pointer",
        }}
        hoverStyle={{ backgroundColor: withAlpha(palette.warning, 0.13) }}
        focusVisibleStyle={{ boxShadow: [{ x: 0, y: 0, blur: 0, spread: 2, color: withAlpha(palette.primary, 0.75), inset: true }] }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 20 }}>
          <Image src={composeIcon} style={{ width: 14, height: 14, flexShrink: 0, tintColor: palette.warning }} />
          <ProjectMark name={project()} size={14} />
          <Text
            testID="sidebar-draft-project"
            style={{ flex: 1, minWidth: 0, color: palette.sidebarMutedForeground, fontSize: 12, numberOfLines: 1 }}
          >
            {project()}
          </Text>
        </View>
        <View style={{ paddingTop: 2 }}>
          <Text
            testID="sidebar-draft-text"
            style={{ color: palette.sidebarForeground, fontSize: 14, fontWeight: "500", numberOfLines: 1 }}
          >
            {text()}
          </Text>
        </View>
      </View>
    </View>
  );
}

/* The space between two thread rows: the list's own 4pt step, repeated by every
 * group so a row's rounded surface keeps an edge to read against. */
const ROW_GAP = 4;

/** One group of thread rows, a gap apart. A row's surface is the row's own box, so
 * the space between two of them belongs to the group: without it, the row on screen
 * and the row under the pointer meet at their rounded edges and read as one block
 * instead of two rows. The Active rows, the pinned shelf and every docking shelf
 * draw through here, so the rhythm is one value, not each container's own. */
function ThreadRowGroup(props: { shells: () => ThreadShell[] }) {
  return (
    <View style={{ gap: ROW_GAP }}>
      <Each of={props.shells()} key={(shell) => shell.id}>
        {(shell) => <ThreadRow shell={shell} />}
      </Each>
    </View>
  );
}

/** T3 Code's card row (`SidebarThreadRow`, variant `card`): the project and the
 * row's state on the top line, the title under it, the branch or the run's status
 * last.
 *
 * The pointer does what it does in T3 Code: it lifts the surface, brings a settled
 * row's title back to full strength, turns a pin into unpin, and takes the state's
 * place with the row's own action — settle, or un-settle on the Settled shelf — so
 * a run can be put away from the row itself rather than only from the menu. The
 * `group-hover:` classes do all of it natively: the pointer draws again without a
 * re-render per row. */
function ThreadRow(props: { shell: () => ThreadShell }) {
  const shell = () => props.shell();
  const selected = () => shell().id === activeThreadId();
  const editing = () => renaming()?.surface === "sidebar" && renaming()?.id === shell().id;
  /** A settled row recedes and the pointer lifts it back, as T3 Code's does. */
  const settled = () => isSettled(shell());
  /** Where the row shows, not what its last run ended as: an archived row is put
   * away on purpose, so it keeps its time and leaves unarchive to the menu. */
  const archived = () => shell().archivedAt !== null;
  /** The run it has in flight, which holds the row's top-right slot: T3 Code's
   * `topStatus`. Null when there is nothing going on. */
  const run = () => sidebarRunStatus(shell(), now());
  /** A run that ended as completed, whose mark the person has not dismissed: it
   * holds the row's top-right slot. */
  const done = () => doneMarkVisible(shell());
  const runTint = () => {
    const tone = run()?.tone;
    if (tone === "working") return palette.update;
    if (tone === "input") return palette.updateForeground;
    return palette.sidebarMutedForeground;
  };
  /** The mark beside the label of a run that is not working: a question when it is
   * blocked on the person, a clock while it waits. The working arc is the spinner. */
  const runIcon = () => (run()?.tone === "input" ? messageSquareIcon : clockIcon);
  /** One local write at a time, the same gate the row's menu is built with. */
  const offline = () => !environmentReady(shell().environmentId);
  const envStatus = () => environmentSession(shell().environmentId)?.status ?? "down";
  const offlineLabel = () =>
    envStatus() === "reconnecting" || envStatus() === "connecting"
      ? t("environment.reconnecting")
      : t("environment.disconnected");
  const canAct = () => environmentReady(shell().environmentId) && !pendingThreadActions().includes(shell().id);
  /** The row's time, always before the agent's mark: a run in flight shows how
   * long it has been going, otherwise when the thread was last touched. */
  const activityLabel = () => {
    const current = run();
    if (current !== null && current.tone !== "input" && current.startedAtMs !== null) {
      return formatWorkingDuration(now() - current.startedAtMs);
    }
    return relativeTime(lastActivityMs(shell()));
  };
  /** The row's own action holds the keyboard focus. The pointer gives it the slot by
   * hovering the row; a keyboard gives it the slot by reaching it, and the state has
   * to leave for it then too, or the two are drawn over each other. */
  const actionFocused = signal(false);
  const row = (
    <View
      testID={`sidebar-thread-${shell().id}`}
      accessibilityLabel={shell().title}
      onPress={() => { if (!editing()) { dismissDoneMark(shell()); openThread(shell().id); } }}
      onContextMenu={(event) => openSidebarThreadMenu(shell().id, event.pagePosition)}
      class="group"
      style={{
        flexDirection: "column",
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 8,
        backgroundColor: selected() ? palette.sidebarRowActive : "transparent",
        opacity: offline() ? 0.58 : 1,
        transitionProperty: "opacity",
        transitionDuration: duration(MOTION.fast),
        cursor: "pointer",
      }}
      /* The row on screen keeps its surface under the pointer; a hovered row does
       * not, so the two states stay apart. */
      hoverStyle={{ backgroundColor: selected() ? palette.sidebarRowActive : palette.sidebarRowHover }}
      focusVisibleStyle={{ boxShadow: [{ x: 0, y: 0, blur: 0, spread: 2, color: withAlpha(palette.primary, 0.75), inset: true }] }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 20 }}>
        <ProjectMark name={projectName(shell().project)} size={14} />
        {/* T3 Code keeps the pin left of the status slot: the state gives its place
         * to a wider control under the pointer, and nothing before it moves. */}
        <If when={shell().pinnedAt !== null}>
          <View
            testID={`sidebar-thread-pin-${shell().id}`}
            accessibilityLabel={t("threadMenu.unpin")}
            tooltip={tip(t("threadMenu.unpin"))}
            disabled={!canAct()}
            onPress={() => changeThreadState(shell().id, "unpin")}
            class="group"
            style={{ position: "relative", width: 14, height: 14, alignItems: "center", justifyContent: "center", cursor: "pointer" }}
          >
            <Image
              src={pinIcon}
              class="group-hover:opacity-0"
              style={{ width: 12, height: 12, tintColor: palette.updateForeground, transitionProperty: "opacity", transitionDuration: duration(MOTION.instant) }}
            />
            <Image
              src={pinOffIcon}
              class="opacity-0 group-hover:opacity-100"
              style={{ position: "absolute", width: 12, height: 12, tintColor: palette.updateForeground, transitionProperty: "opacity", transitionDuration: duration(MOTION.instant) }}
            />
          </View>
        </If>
        <Text style={{ flex: 1, minWidth: 0, color: palette.sidebarMutedForeground, fontSize: 12, numberOfLines: 1 }}>
          {projectName(shell().project)}
        </Text>
        <View style={{ position: "relative", height: 20, flexDirection: "row", alignItems: "center", justifyContent: "flex-end" }}>
          {/* The mark a completed run leaves, or the run in flight: the row's
           * state holds this slot as a word, while its time sits beside the
           * agent's mark. */}
          <If when={run() === null && done()}>
            <View
              testID={`sidebar-thread-done-${shell().id}`}
              class="group-hover:opacity-0 group-focus-visible:opacity-0"
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 3,
                transitionProperty: "opacity",
                transitionDuration: duration(MOTION.instant),
                ...(actionFocused() ? { opacity: 0 } : {}),
              }}
            >
              <Image src={checkIcon} style={{ width: 11, height: 11, tintColor: palette.success }} />
              <Text style={{ color: palette.success, fontSize: 11, fontWeight: "600" }}>{t("sidebar.done")}</Text>
            </View>
          </If>
          <If when={run() !== null}>
            <View
              testID={`sidebar-thread-run-${shell().id}`}
              class="group-hover:opacity-0 group-focus-visible:opacity-0"
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                transitionProperty: "opacity",
                transitionDuration: duration(MOTION.instant),
                ...(actionFocused() ? { opacity: 0 } : {}),
              }}
            >
              <If when={run()?.tone === "working"}>
                <WorkingSpinner size={12} tint={palette.update} />
              </If>
              <If when={run()?.tone !== "working"}>
                <Image src={runIcon()} style={{ width: 12, height: 12, tintColor: runTint() }} />
              </If>
              <Text style={{ color: runTint(), fontSize: 12, fontWeight: "500" }}>{run() === null ? "" : t(`transcript.run.${run()!.label}`)}</Text>
            </View>
          </If>
          <If when={!archived() && !offline()}>
            <View
              testID={`sidebar-thread-action-${shell().id}`}
              accessibilityLabel={settled() ? t("threadMenu.unsettle") : t("threadMenu.settle")}
              tooltip={tip(settled() ? t("threadMenu.unsettle") : t("threadMenu.settle"))}
              disabled={!canAct()}
              onPress={() => runSidebarThreadAction(shell().id, settled() ? "unsettle" : "settle")}
              onFocus={() => actionFocused.set(true)}
              onBlur={() => actionFocused.set(false)}
              class="opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 focus-visible:opacity-100"
              style={{
                position: "absolute",
                right: -4,
                top: 0,
                bottom: 0,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                paddingHorizontal: 4,
                borderRadius: 4,
                cursor: "pointer",
                transitionProperty: "opacity",
                transitionDuration: duration(MOTION.instant),
              }}
            >
              <Image
                src={settled() ? undoIcon : checkIcon}
                style={{ width: 13, height: 13, tintColor: palette.mutedForeground }}
              />
            </View>
          </If>
        </View>
      </View>
      <View style={{ paddingTop: 2 }}>
        <If when={!editing()}>
          <Text
            testID={`sidebar-thread-title-${shell().id}`}
            /* The colour is a class, not a style: a style would win over the
             * `group-hover:` that lifts it back. */
            class={settled() ? "text-sidebar-muted-foreground group-hover:text-sidebar-foreground" : "text-sidebar-foreground"}
            style={{ fontSize: 14, fontWeight: "500", numberOfLines: 1 }}
          >
            {shell().title}
          </Text>
        </If>
        <If when={editing()}>
          <SidebarThreadRename
            value={() => renaming()?.title ?? shell().title}
            onChange={(title) => {
              const edit = renaming();
              if (edit?.surface === "sidebar" && edit.id === shell().id) renaming.set({ ...edit, title });
            }}
            onCommit={() => commitRename(shell().id)}
            onCancel={cancelRename}
          />
        </If>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flex: 1, minWidth: 0 }}>
          <If when={shell().environmentId !== LOCAL_ENVIRONMENT}>
            <Image testID={`sidebar-thread-environment-${shell().id}`} src={serverIcon} accessibilityLabel={t("sidebar.onEnvironment", { environment: environmentLabel(shell().environmentId) })}
              tooltip={tip(environmentLabel(shell().environmentId))} style={{ width: 12, height: 12, flexShrink: 0, tintColor: palette.sidebarMutedForeground }} />
          </If>
          <Text
            testID={`sidebar-thread-device-${shell().id}`}
            style={{ flexShrink: 1, minWidth: 0, color: palette.sidebarMutedForeground, fontSize: 12, numberOfLines: 1 }}
          >
            {environmentLabel(shell().environmentId)}
          </Text>
          <If when={offline()}>
            <View
              testID={`sidebar-thread-offline-${shell().id}`}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}
            >
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: envStatus() === "reconnecting" || envStatus() === "connecting" ? palette.warning : palette.error,
                }}
              />
              <Text
                style={{
                  color: envStatus() === "reconnecting" || envStatus() === "connecting" ? palette.warning : palette.errorForeground,
                  fontSize: 11,
                  numberOfLines: 1,
                }}
              >
                {offlineLabel()}
              </Text>
            </View>
          </If>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
          {/* A local write in flight, not the run: the run is already the row's
           * top line, and one row does not need to say "busy" twice. */}
          <If when={pendingThreadActions().includes(shell().id)}>
            <WorkingSpinner testID={`sidebar-thread-busy-${shell().id}`} size={12} tint={palette.update} />
          </If>
          <Text
            testID={`sidebar-thread-time-${shell().id}`}
            style={{ color: palette.sidebarMutedForeground, fontSize: 12, numberOfLines: 1 }}
          >
            {activityLabel()}
          </Text>
          <PiMark size={13} {...agentMark(shell().agent)} />
        </View>
      </View>
    </View>
  );
  /* T3 Code opens the same card beside the row (`SidebarThreadTooltip`,
   * `side="right"`): the row's three lines cannot carry the whole title, the branch
   * and the model, and the lane to its right has room for them. The row stays the
   * card's trigger, so the pointer resting anywhere on it — a control included —
   * opens the card, and its own press and menu are unchanged. */
  return (
    <HoverCard
      placement="right"
      align="start"
      offset={6}
      /* A row being renamed has its input where the card would go, and the card's
       * own Escape would close it instead of leaving the edit. */
      open={editing() ? false : null}
      popupStyle={hoverCard()}
      trigger={row}
    >
      <ThreadHoverCard shell={props.shell} />
    </HoverCard>
  );
}

/** T3 Code's `ThreadHoverCardPopup` with `variant="glass"`: a small sheet, one step
 * above the row it belongs to, that reads as a card over the lane, not as part of
 * the sidebar. */
function hoverCard() {
  return {
    width: 244,
    flexDirection: "column" as const,
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: palette.border,
    backgroundColor: palette.card,
    boxShadow: [
      { x: 0, y: 10, blur: 24, spread: -12, color: palette.shadow },
      { x: 0, y: 1, blur: 0, color: palette.glint, inset: true as const },
    ],
  };
}

/** T3 Code's `SidebarThreadTooltip`: what the row cannot say in its three lines —
 * the whole title, the project, the branch and the model the thread answers with.
 * Rows only: nothing here takes a press, so the card never competes with the row's
 * own actions. */
function ThreadHoverCard(props: { shell: () => ThreadShell }) {
  const shell = () => props.shell();
  /** The model as the composer names it, with the thinking level it answers at:
   * T3 Code's `modelLabel`, which its card shows with the provider's mark. */
  const model = () => shell().model?.name ?? null;
  return (
    <View testID={`sidebar-thread-card-${shell().id}`} style={{ flexDirection: "column", gap: 6 }}>
      <Text style={{ color: palette.sidebarForeground, fontSize: 12, fontWeight: "500", lineHeight: 16, numberOfLines: 2 }}>
        {shell().title}
      </Text>
      <View style={{ flexDirection: "column", gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <ProjectMark name={projectName(shell().project)} size={12} />
          <Text style={{ flex: 1, minWidth: 0, color: palette.sidebarMutedForeground, fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
            {projectName(shell().project)}
          </Text>
        </View>
        <View testID={`sidebar-thread-card-environment-${shell().id}`} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Image src={shell().environmentId === LOCAL_ENVIRONMENT ? monitorIcon : serverIcon} style={{ width: 12, height: 12, tintColor: palette.sidebarMutedForeground }} />
          <Text style={{ flex: 1, minWidth: 0, color: palette.sidebarMutedForeground, fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
            {environmentLabel(shell().environmentId)}
          </Text>
        </View>
        <If when={shell().branch !== null}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Image src={gitBranchIcon} style={{ width: 12, height: 12, tintColor: palette.sidebarMutedForeground }} />
            <Text style={{ flex: 1, minWidth: 0, color: palette.sidebarMutedForeground, fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
              {shell().branch ?? ""}
            </Text>
          </View>
        </If>
        <If when={model() !== null}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <PiMark size={12} {...agentMark(shell().agent)} />
            <Text style={{ flex: 1, minWidth: 0, color: palette.sidebarMutedForeground, fontSize: 12, numberOfLines: 1 }}>
              {`${model() ?? ""}${shell().thinkingLevel === null ? "" : ` · ${thinkingLevelLabel(shell().thinkingLevel ?? "")}`}`}
            </Text>
          </View>
        </If>
      </View>
    </View>
  );
}


/* The window opens in the appearance, language and done-mark dismissals the
 * last one was left in. Reading them is one storage read each, and mounting
 * after it is what keeps a light window from painting itself dark for a frame;
 * until they land, `nsh.json` `"appearance"` and the system's language are what
 * a launch with nothing kept should follow. */
void Promise.all([restoreThemeAppearance(), restoreAppLanguage(), restoreAppTextScale(), restoreDoneMarks()]).finally(() => mount(App));
