import { cleanup, Clipboard, computed, createAnimatedValue, createMotion, Easing, effect, Image, keymap, LayoutAnimation, List, mount, Picker, signal, Scroll, Text, View, windowSize } from "nsh";
import type { ImageAsset, JSX, ListRef, PressEvent, ScrollRef, ViewRef } from "nsh";
import { Dialog, HoverCard, Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { currentWindow, isAvailable, Menu, titleBar } from "nsh/desktop";
import type { MenuItem } from "nsh/desktop";
import { Bootstrap } from "nexo/native";
import { DaemonCommands, DaemonFailure } from "./src/daemonCommands";
import { DEFAULT_PROJECT_ID } from "./src/protocol";
import type { Project, PromptImage } from "./src/protocol";
import { startupProblem } from "./src/startupProblem";
import type { StartupProblem } from "./src/startupProblem";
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
  applyTranscriptPage,
  clearProjection,
  projectedMessagePaging,
  projectedThreadPaging,
  applySnapshot,
  isSettled,
  isThreadWorking,
  lastActivityMs,
  projectedQueue,
  projectedQueueRevision,
  projectedMessages,
  projectedSetup,
  projectedShell,
  projectedStreaming,
  projectedThreadIds,
} from "./src/daemonProjection";
import { nextThreadAfterClose, selectProjectScope, sidebarThreads } from "./src/sidebar";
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
import { SidebarProjectPanel } from "./src/sidebarProjectPanel";
import { restoreThemeAppearance, t, withAlpha } from "./src/theme";
import { ModelEffort, ModelPicker, beginModelPicker, focusModel } from "./src/modelPicker";
import {
  PermissionsPopover,
  closePermissionsMenu,
  defaultPermissionMode,
  permissionMode,
  permissionOption,
  permissionsMenu,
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
  type PiModel,
} from "./src/modelCatalog";
import {
  forgetModel,
  forgetThinkingLevel,
  preferredModel,
  preferredThinkingLevel,
  readStoredPreference,
  rememberModel,
  rememberThinkingLevel,
} from "./src/sessionPreference";
import { activeThreadId, setActiveThread, sidebarRunStatus } from "./src/threads";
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
  COLLAPSED_FADE_HEIGHT,
  dayStartMs,
  firstLine,
  foldedPrompt,
  formatPromptTime,
  formatPromptTimestampTooltip,
  formatRunDuration,
  formatWorkingDuration,
  latestCompletedParagraphFirstLine,
  LIVE_ROW_ID,
  processGroupTitle,
  reasoningText,
  showsSteerMarker,
  timelineRows,
} from "./src/timeline";
import type {
  CallRow,
  ProcessActivity,
  ProcessRow,
  ThoughtRow,
  TimelineRow,
  ToolVariant,
  TranscriptRow as TranscriptItem,
  TurnFoldRow,
} from "./src/timeline";
import {
  editQueued,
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
import panelBottomIcon from "./assets/icons/panel-bottom.svg";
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
  connection,
  connectionError,
  startupFailure,
  now,
  draft,
  draftImages,
  draftImageError,
  busy,
  alternateModifier,
  historyIndex,
  queue,
  editingQueueRow,
  queueBusy,
  queueExpanded,
  search,
  draftEnvMode,
  isGitRepo,
  repoRoot,
  repoBranch,
  startFromOrigin,
  workspaceMenuOpen,
  setup,
  sidebarPanel,
  projectScope,
  addProjectEnvironment,
  projectActionBusy,
  projectActionError,
  modelMenuOpen,
  modelControl,
  permissionControl,
  modelControlHover,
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
  workingShelfOpen,
  settledShelfOpen,
  archivedShelfOpen,
  deletingThread,
  hoveredRow,
  runStartedAt,
  copiedRow,
  expandedPrompts,
  expandedTurnFolds,
  collapsedTurnFolds,
  expandedProcessGroups,
  expandedCalls,
  expandedThoughts,
  toggleOpen,
  toggleSidebar,
  toggleDetails,
  projectId,
  projectLabel,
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
  loadingThreads,
  loadingMessages,
  loadMoreThreads,
  loadOlderMessages,
  EDITOR_LINE_HEIGHT,
  MIN_EDITOR_HEIGHT,
  MAX_EDITOR_HEIGHT,
  CONTENT_MAX_WIDTH,
  TRANSCRIPT_IMAGE_SIZE,
  LANE_MIN_INSET,
  BUBBLE_RADIUS,
  BUBBLE_JOINT_RADIUS,
  BUBBLE_PADDING,
  TURN_MAX_WIDTH,
  PROMPT_FONT_SIZE,
  PROMPT_LINE_HEIGHT,
  ROW_GAP,
  ROW_JOINT_GAP,
  TIMELINE_INSET,
  ACTIONS_FLOAT_MIN_LANE,
  ACTIONS_FLOAT_MARGIN,
  ACTIONS_REVEAL_MS,
  collapsedFade,
  COPY_FEEDBACK_MS,
  ROW_PADDING_X,
  ROW_PADDING_Y,
  META_MARGIN_TOP,
  ROW_GAP_NO_META,
  messageForeground,
  WORKING_LINE_HEIGHT,
  WORKING_PADDING_TOP,
  WORKING_PADDING_BOTTOM,
  ESTIMATED_ROW_HEIGHT,
  FOLLOW_END_THRESHOLD,
  WORK_LINE_HEIGHT,
  WORK_GAP,
  ACTIVITY_ICONS,
  DISCLOSURE_GLYPH,
  LIVE_TITLES,
  TOOL_TITLES,
  TOOL_ICONS,
  SHIMMER_BAND,
  SHIMMER_MS,
  SHIMMER_MASK,
  THINK_FONT_SIZE,
  THINK_SUMMARY_LINE_HEIGHT,
  THINK_BODY_FONT_SIZE,
  THINK_BODY_LINE_HEIGHT,
  THINK_DOT_SIZE,
  THINK_DOT_MARGIN,
  THINK_FADE_WIDTH,
  thinkFade,
  THINK_BODY_INDENT,
  THINK_SWEEP_MS,
  THINK_SWEEP_MASK,
  ROW_COLOR_MS,
  GROUP_TITLE_FONT_SIZE,
  GROUP_LEADING_BOX,
  GROUP_BODY_MAX_HEIGHT,
  GROUP_BODY_FADE,
  GROUP_BODY_GAP,
  GROUP_HEADER_OPEN_PADDING,
  PROCESS_FLOW_GAP,
  TURN_FOLD_HEIGHT,
  TURN_FOLD_GAP,
  CARD_INDENT,
  CARD_FONT_SIZE,
  CARD_LINE_HEIGHT,
  TERMINAL_LINE_HEIGHT,
  TERMINAL_OUTPUT_MAX_HEIGHT,
  DIFF_LINE_HEIGHT,
  IO_LINE_HEIGHT,
  SEARCH_LINE_HEIGHT,
  DIFF_MAX_LINES,
  READ_MAX_LINES,
  SEARCH_MAX_LINES,
  laneWidth,
  transcriptWidth,
  laneInset,
  laneWidthOf,
  transcriptDay,
  relativeTime,
  currentShell,
  transcript,
  runningThoughtId,
  visibleRows,
  openThread,
  openModelPicker,
  closeModelPicker,
  openPermissionSelector,
  pickModel,
  pickThinkingLevel,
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
  usePreviousWorktree,
  removeActiveWorktree,
  admitDraftImages,
  pickDraftImages,
  removeDraftImage,
  dispatchPrompt,
  recallPrompt,
  startNewThread,
  stopRun,
  removeQueued,
  beginQueueEdit,
  cancelQueueEdit,
  sendQueuedNow,
  dialogAnswer,
  dialogAnswerFor,
  dialogBusy,
  pendingDialog,
  answerDialog,
  startEnvironments,
  retryStartup,
  copyStartupDetails,
  projectFilterControlView,
  modelControlView,
  permissionControlView,
  transcriptListView,
  setTranscriptList,
  beginSettingsRead,
  settingsReadIsCurrent,
  invalidateSettingsReads,
  setProjectFilterControl,
  setModelControl,
  setPermissionControl,
} from "./src/appModel";

/** T3 Code's `ProjectMonogram`: a project's two letters on a tile tinted with the
 * colour its name hashes to. Its own SVG squeezes one or two glyphs into the same
 * square with `textLength`; here the size follows the count, which is the same
 * result without a second text engine. */
const MONO_FONT = "Menlo";
function ProjectMark(props: { name: string; size: number }) {
  const mark = () => projectMark(props.name);
  const glyphs = () => Array.from(mark().monogram).length;
  return (
    <View
      style={{
        width: props.size,
        height: props.size,
        borderRadius: props.size / 4,
        backgroundColor: mark().tint,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          color: mark().color,
          fontFamily: MONO_FONT,
          fontSize: glyphs() === 1 ? props.size * 0.64 : props.size * 0.5,
          fontWeight: "700",
          letterSpacing: glyphs() === 1 ? 0 : -props.size * 0.04,
        }}
      >
        {mark().monogram}
      </Text>
    </View>
  );
}

/** The arc that turns while something is running: nsh's `spin` loop bound to the
 * image, made where the spinner is drawn, so it turns only while that view exists
 * and stops when it goes. A reader who asked for less motion gets the arc still,
 * which is why the row also says the state in words. */
function WorkingSpinner(props: { size: number; tint: string; testID?: string }) {
  const motion = createMotion();
  void motion.play("spin");
  cleanup(() => motion.stop());
  return (
    <Image
      testID={props.testID}
      src={spinnerIcon}
      style={{ width: props.size, height: props.size, tintColor: props.tint, ...motion.style }}
    />
  );
}

function App() {
  /* NSH 0.5's window model: the main window's ref, taken while the app renders, and
   * the bar asked of it from an effect — the window exists by then, and the request
   * is one the platform may answer with its own height (`barHeight()` reads back). */
  const win = isAvailable ? currentWindow() : null;
  effect(() => {
    win?.set({ titleBar: { style: "hidden", height: BAR_HEIGHT } });
  });

  startEnvironments();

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
    const day = dayStartMs(Date.now());
    if (day !== transcriptDay()) transcriptDay.set(day);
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

  keymap.bind("mod+b", toggleSidebar);
  keymap.bind("mod+n", () => newThreadFromSidebar(), { when: "always" });
  keymap.bind("mod+shift+n", () => newThreadFromSidebar(true), { when: "always" });

  /* A bound keystroke is taken from the input, so ArrowUp/ArrowDown are bound
   * only while a recall can actually happen: an empty draft, or one still
   * holding a recalled prompt. Otherwise the caret keeps moving normally. */
  effect(() => {
    if (sidebarPanel() !== null || renaming() !== null) return;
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
  keymap.bind("mod+enter", () => { if (sidebarPanel() === null && renaming() === null) dispatchPrompt(true); }, { when: "always" });
  /* Esc: a rename in the header is what Esc leaves first; then a queued prompt
   * being edited; then Pi's RPC docs: clear the queue, abort, give the text back. */
  keymap.bind("escape", () => {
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
    if (busy()) stopRun();
  }, { when: "always" });

  /* T3 Code's `thread.steerQueuedMessage` and `thread.editQueuedMessage`. */
  keymap.bind("mod+shift+enter", () => {
    const next = queue()[0];
    if (next !== undefined) sendQueuedNow(next);
  }, { when: "always" });
  keymap.bind("alt+up", () => {
    const rows = queue();
    const latest = rows[rows.length - 1];
    if (latest !== undefined) beginQueueEdit(latest);
  }, { when: "always" });
  /* T3 Code's `composer.mode`: the permission selector's shortcut, taken from the
   * composer's input the way the send keys are. */
  keymap.bind("mod+shift+a", openPermissionSelector, { when: "always" });

  return (
    <View class="flex-1 flex-row bg-background text-foreground" style={{ backgroundColor: t.background }}>
      {/* The sidebar and the chat lane, with the drag between them. nsh's
       * `ResizablePanelGroup` is T3 Code's resizable sidebar: a band over the
       * boundary, invisible until the pointer is on it, and the drag itself run in
       * the core — the boundary moves every frame with no round trip to JS, and only
       * the width the drag ended at comes back, to be kept and persisted. */}
      <ResizablePanelGroup
        axis="horizontal"
        handleClass="w-[2px] bg-transparent group-hover:bg-border group-active:bg-muted-foreground"
        handleAccessibilityLabel="Resize sidebar"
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
          <Sidebar />
        </ResizablePanel>
        <ResizablePanel class="flex-col" style={{ backgroundColor: t.background }}>
        <TopBar />
        <View
          class="flex-1 min-h-0"
          style={{ flex: 1, minHeight: 0, position: "relative" }}
          onLayout={(event) => laneHeight.set(event.bounds.size.height)}
        >
          <If when={transcript().length === 0}>
            <View
              class="w-full flex-1 items-center justify-center"
              style={{ flex: 1, minHeight: 0, paddingHorizontal: LANE_MIN_INSET, alignItems: "center", justifyContent: "center" }}
            >
              <View class="w-full items-center" style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, alignItems: "center" }}>
                <Text style={{ color: t.foreground, fontSize: 30, fontWeight: "400", letterSpacing: -0.75, textAlign: "center", lineHeight: 36 }}>
                  {`What should we build in ${currentShell() ? projectTitle(currentShell()!.project) : projectLabel()}?`}
                </Text>
                <View style={{ paddingTop: 8, paddingBottom: 20 }}>
                  <Text style={{ color: t.mutedForeground, fontSize: 14 }}>or start without a project</Text>
                </View>
                <Composer />
              </View>
            </View>
          </If>
          <If when={transcript().length > 0}>
            <View
              class="w-full flex-1 min-h-0 justify-end"
              style={{ width: "100%", flex: 1, minHeight: 0 }}
            >
              {/* T3 Code's timeline: a virtualized list whose rows carry their own
               * spacing, opening and closing with 16pt of their own. nsh's `List`
               * recycles the rows near the viewport (its `LegendList`), and
               * `maintainVisibleContentPosition` is its `maintainScrollAtEnd`. The
               * list spans the chat area so its scroll bar sits at the area's right
               * edge; the lane is centred by the content's insets. */}
              <If when={activeThreadId() !== null && projectedMessagePaging(activeThreadId()!).cursor !== null}>
                <View testID="load-older-messages" accessibilityLabel="Load older messages" onPress={() => { void loadOlderMessages(); }} style={{ paddingVertical: 10, alignItems: "center" }}>
                  <Text style={{ color: t.mutedForeground, fontSize: 13 }}>{loadingMessages() ? "Loading earlier messages…" : "Load older messages"}</Text>
                </View>
              </If>
              <List
                testID="transcript"
                ref={(node) => { setTranscriptList(node); }}
                each={visibleRows()}
                initialScrollIndex={Math.max(0, visibleRows().length - 1)}
                keyExtractor={(row) => row.id}
                estimatedItemSize={ESTIMATED_ROW_HEIGHT}
                maintainVisibleContentPosition={{ autoscrollToBottomThreshold: FOLLOW_END_THRESHOLD }}
                style={{ flex: 1, minHeight: 0 }}
                onLayout={(event) => {
                  transcriptWidth.set(event.bounds.size.width);
                  laneWidth.set(laneWidthOf(event.bounds.size.width));
                }}
                contentStyle={{ paddingTop: TIMELINE_INSET, paddingBottom: TIMELINE_INSET, paddingHorizontal: laneInset() }}
                footer={() => <WorkingRow />}
              >
                {(item) => <TimelineCell item={item} />}
              </List>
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
              <ThreadDetailsCard />
            </View>
          </If>
        </View>
        <If when={startupFailure() !== null}>
          <View testID="startup-failure" style={{ marginHorizontal: 24, marginBottom: 12, borderRadius: 12, borderWidth: 1, borderColor: withAlpha(t.error, 0.5), backgroundColor: t.errorSurface, padding: 16, gap: 8 }}>
            <Text style={{ color: t.errorForeground, fontSize: 14, fontWeight: "500" }}>{startupFailure()?.title ?? ""}</Text>
            <Text style={{ color: t.errorForeground, fontSize: 13 }}>{startupFailure()?.message ?? ""}</Text>
            <View style={{ flexDirection: "row", gap: 16 }}>
              <View testID="startup-retry" onPress={retryStartup}><Text style={{ color: t.foreground, fontSize: 13 }}>Retry connection</Text></View>
              <View testID="startup-copy-details" onPress={copyStartupDetails}><Text style={{ color: t.foreground, fontSize: 13 }}>Copy details</Text></View>
            </View>
          </View>
        </If>
        <If when={startupFailure() === null && connectionError().length > 0}>
          <View class="mx-6 mb-3 rounded-xl border border-error bg-error-surface px-4 py-3" style={{ marginLeft: 24, marginRight: 24, marginBottom: 12, borderRadius: 12, borderWidth: 1, borderColor: withAlpha(t.error, 0.5), backgroundColor: t.errorSurface, paddingHorizontal: 16, paddingVertical: 12 }}>
            <Text style={{ color: t.errorForeground, fontSize: 13 }}>{connectionError()}</Text>
          </View>
        </If>
        </ResizablePanel>
      </ResizablePanelGroup>
      <If when={sidebarPanel() === "add"}>
        <AddProjectDialog
          environments={() =>
            environmentSessions().map((session) => ({
              id: session.id,
              label: session.id === LOCAL_ENVIRONMENT ? "This Mac" : session.label,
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
            if (daemon === null) return Promise.reject(new Error("This environment is disconnected."));
            return daemon.browseProjects(path);
          }}
          onClose={closeSidebarPanel}
        />
      </If>
      <If when={sidebarPanel() === "filter"}>
        <SidebarProjectPanel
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
      </If>
      <If when={sidebarPanel() === "new"}>
        <NewThreadDialog
          environments={() => environmentSessions().map((session) => ({ id: session.id, label: session.id === LOCAL_ENVIRONMENT ? "This Mac" : session.label, ready: session.status === "live" }))}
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
        />
      </If>
      <If when={modelMenuOpen()}>
        <ModelPicker
          anchor={modelControlView()}
          current={currentShell()?.model ?? null}
          currentLevel={currentShell()?.thinkingLevel ?? null}
          onPickModel={pickModel}
          onPickLevel={pickThinkingLevel}
          onClose={closeModelPicker}
        />
      </If>
      <If when={permissionsMenu() === "composer"}>
        <PermissionsPopover
          anchor={permissionMode() !== defaultPermissionMode ? permissionControl : modelControl}
          onClose={closePermissionsMenu}
        />
      </If>
      <DeleteThreadDialog />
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
      <IconButton src={sidebarIcon} label="Hide sidebar" onPress={toggleSidebar} />
      <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Image src={nexoIcon} style={{ width: 22, height: 22 }} />
        <Text style={{ color: t.foreground, fontSize: 16, fontWeight: "600" }}>Nexo</Text>
      </View>
      <IconButton src={arrowLeftIcon} label="Back" onPress={() => {}} />
      <IconButton src={arrowRightIcon} label="Forward" onPress={() => {}} />
    </View>
  );
}

function Sidebar() {
  const shells = computed(allShells);
  const view = computed(() => sidebarThreads(shells(), projects(), expandedProjectScope(), search(), now(), sidebarEnvironmentLabels(), projectGroupLabels()));
  const pinned = () => view().pinned;
  const working = () => view().working;
  const idle = () => view().active;
  const settled = () => view().settled;
  const settledListed = () => settled().listed;
  const archived = () => view().archived;
  /** A collapsed shelf still shows the thread you are looking at. */
  const routeRow = (shells: ThreadShell[]) => shells.filter((shell) => shell.id === activeThreadId());
  const workingRows = () => (workingShelfOpen() ? working() : routeRow(working()));
  const settledRows = () => (settledShelfOpen() ? settledListed() : routeRow(settledListed()));
  const archivedRows = () => (archivedShelfOpen() ? archived().listed : routeRow(archived().listed));
  const hasShelf = () =>
    working().length > 0 || settled().listed.length > 0 || archived().listed.length > 0;
  /** Open shelves split their share of the sidebar, so three of them cannot leave
   * the thread list with nothing; a closed shelf asks for no rows. */
  const openShelves = () =>
    (workingShelfOpen() && working().length > 0 ? 1 : 0) +
    (settledShelfOpen() && settled().listed.length > 0 ? 1 : 0) +
    (archivedShelfOpen() && archived().listed.length > 0 ? 1 : 0);
  const shelfRowsMax = () => {
    const share = Math.round((sidebarHeight() * 0.45) / Math.max(1, openShelves()));
    return Math.max(SHELF_ROWS_MIN, Math.min(SHELF_ROWS_MAX, share));
  };

  return (
    <View
      class="shrink-0 flex-col border-r border-sidebar-border bg-sidebar"
      style={{ flexGrow: 1, flexShrink: 0, borderRightWidth: 1, borderRightColor: t.sidebarBorder, backgroundColor: t.sidebar }}
      onLayout={(event) => sidebarHeight.set(Math.round(event.bounds.size.height))}
    >
      <View desktop={{ windowDrag: true }} style={{ height: barHeight(), justifyContent: "center" }}>
        <SidebarBrand />
      </View>
      <View class="flex-row items-center gap-2 px-5 pb-4" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingBottom: 16 }}>
        <Image src={searchIcon} style={{ width: 16, height: 16, tintColor: t.iconMuted, flexShrink: 0 }} />
        <Input
          testID="thread-search"
          value={search()}
          onChange={(event) => search.set(event.value)}
          placeholder="Search"
          style={{ flex: 1, height: 34, color: t.foreground, fontSize: 15, backgroundColor: "transparent", padding: 0, borderWidth: 0 }}
        />
        <If when={search().length > 0}>
          <IconButton src={xIcon} label="Clear search" testID="sidebar-clear-search" onPress={() => search.set("")} />
        </If>
        <IconButton src={filterIcon} label="Filter" testID="sidebar-filter" ref={(node) => { setProjectFilterControl(node); }} tint={projectScope().length > 0 ? t.updateForeground : undefined} onPress={() => sidebarPanel() === "filter" ? closeSidebarPanel() : openSidebarPanel("filter")} />
        <IconButton src={folderPlusIcon} label="Add project" testID="sidebar-add-project" disabled={connection() !== "ready" || projectActionBusy()} onPress={() => sidebarPanel() === "add" ? closeSidebarPanel() : openSidebarPanel("add")} />
        <IconButton src={composeIcon} label="New thread" testID="sidebar-new-thread" disabled={!environmentSessions().some((session) => session.status === "live") || projectActionBusy()} onPress={(event) => newThreadFromSidebar(event.modifiers.shift)} />
      </View>
      <If when={projectScope().length > 0}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 22, paddingBottom: 8 }}>
          <Text testID="sidebar-project-scope" style={{ flex: 1, color: t.updateForeground, fontSize: 12, numberOfLines: 1 }}>
            {selectedGroups().map((group) => group.label).join(", ")}
          </Text>
          <View testID="sidebar-clear-scope" accessibilityLabel="Show all projects" onPress={() => projectScope.set([])} style={{ padding: 4 }}>
            <Text style={{ color: t.mutedForeground, fontSize: 13 }}>×</Text>
          </View>
        </View>
      </If>
      <Scroll testID="thread-sidebar" class="flex-1" style={{ flex: 1, minHeight: 0 }}>
        <View class="gap-1 px-3" style={{ gap: 4, paddingHorizontal: 12 }}>
          <If when={pinned().length > 0}>
            <View testID="sidebar-pinned">
              <SectionHeader label="Pinned" count={pinned().length} />
              <Each of={pinned()} key={(shell) => shell.id}>
                {(shell) => <ThreadRow shell={shell} />}
              </Each>
            </View>
          </If>
          <If when={idle().length > 0}>
            <SectionHeader label="Active" count={idle().length} />
            <Each of={idle()} key={(shell) => shell.id}>
              {(shell) => <ThreadRow shell={shell} />}
            </Each>
          </If>
          <If when={environmentSessions().some((session) => projectedThreadPaging(session.id).cursor !== null)}>
            <View testID="load-more-threads" accessibilityLabel="Load more threads" onPress={() => { void loadMoreThreads(); }} style={{ paddingVertical: 12, paddingHorizontal: 10 }}>
              <Text style={{ color: t.mutedForeground, fontSize: 13 }}>{loadingThreads() ? "Loading threads…" : "Load more threads"}</Text>
            </View>
          </If>
          <If when={connection() === "ready" && view().total === 0}>
            <Text style={{ color: t.mutedForeground, fontSize: 13, paddingHorizontal: 10, paddingTop: 14, lineHeight: 20 }}>
              {projectedThreadIds().length === 0 ? "No threads yet. Create a thread or send a prompt." : "No threads match the current filters."}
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
              label="Working"
              count={working().length}
              expanded={workingShelfOpen()}
              onToggle={() => workingShelfOpen.set(!workingShelfOpen())}
            />
            <Scroll testID="sidebar-working-rows" style={{ maxHeight: shelfRowsMax(), minHeight: 0 }}>
              <Each of={workingRows()} key={(shell) => shell.id}>
                {(shell) => <ThreadRow shell={shell} />}
              </Each>
            </Scroll>
          </If>
          <If when={settled().listed.length > 0}>
            <SectionHeader
              label="Settled"
              count={settled().listed.length + settled().olderCount}
              expanded={settledShelfOpen()}
              onToggle={() => settledShelfOpen.set(!settledShelfOpen())}
            />
            <Scroll testID="sidebar-settled-rows" style={{ maxHeight: shelfRowsMax(), minHeight: 0 }}>
              <Each of={settledRows()} key={(shell) => shell.id}>
                {(shell) => <ThreadRow shell={shell} />}
              </Each>
              <If when={settledShelfOpen() && settled().olderCount > 0}>
                <Text style={{ color: t.mutedForeground, fontSize: 12, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 10 }}>
                  {`${settled().olderCount} older settled threads`}
                </Text>
              </If>
            </Scroll>
          </If>
          {/* Archived is a shelf of its own, not a fourth state: an archived row is
              in none of the others, and unarchiving puts it back where it was. */}
          <If when={archived().listed.length > 0}>
            <SectionHeader
              label="Archived"
              count={archived().listed.length + archived().olderCount}
              expanded={archivedShelfOpen()}
              onToggle={() => archivedShelfOpen.set(!archivedShelfOpen())}
            />
            <Scroll testID="sidebar-archived-rows" style={{ maxHeight: shelfRowsMax(), minHeight: 0 }}>
              <Each of={archivedRows()} key={(shell) => shell.id}>
                {(shell) => <ThreadRow shell={shell} />}
              </Each>
              <If when={archivedShelfOpen() && archived().olderCount > 0}>
                <Text style={{ color: t.mutedForeground, fontSize: 12, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 10 }}>
                  {`${archived().olderCount} older archived threads`}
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
            borderTopColor: t.sidebarBorder,
          }}
        >
          <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <IconButton
              src={settingsIcon}
              label="Settings"
              testID="sidebar-settings"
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
 * sit at the right edge: thread details, terminal drawer and right panel, the two
 * panels Nexo has no equivalent of shown disabled.
 * Every signal is read where it is used, never held in a local. */
function TopBar() {
  const editing = () => renamingTitle();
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
          <IconButton src={sidebarIcon} label="Show sidebar" onPress={toggleSidebar} />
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
          tooltip={`New thread in ${(currentShell() ? projectTitle(currentShell()!.project) : projectLabel())}`}
          class="flex-row items-center"
          style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}
        >
          <Image src={nexoIcon} style={{ width: 14, height: 14, flexShrink: 0 }} />
          <Text
            style={{ color: t.mutedForeground, fontSize: 14, fontWeight: "500", maxWidth: 160, numberOfLines: 1 }}
          >
            {(currentShell() ? projectTitle(currentShell()!.project) : projectLabel())}
          </Text>
        </View>
        <Text style={{ color: t.mutedForeground, fontSize: 14, flexShrink: 0 }}>/</Text>
        <View
          testID="thread-title"
          tooltip={currentShell()?.title ?? "New thread"}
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
              style={{ color: t.foreground, fontSize: 14, fontWeight: "500", flexShrink: 1, numberOfLines: 1 }}
            >
              {currentShell()?.title ?? "New thread"}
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
                color: t.foreground,
                fontSize: 14,
                backgroundColor: "transparent",
                borderWidth: 1,
                borderColor: withAlpha(t.primary, 0.5),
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
                style={{ width: 14, height: 14, flexShrink: 0, tintColor: t.mutedForeground }}
              />
            </View>
          </If>
        </View>
      </View>
      {/* T3 Code's `PanelLayoutControls`, at the header's right end: ghost toggles,
       * 28pt square, 16pt icon, 4pt apart. The thread details panel is the one
       * Nexo has; the terminal drawer and the right panel are shown disabled, the
       * way T3 Code shows a panel that is unavailable, rather than left out. */}
      <View
        class="flex-row items-center"
        style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}
      >
        <HeaderToggle
          src={squareMenuIcon}
          label="Thread details"
          pressed={detailsOpen()}
          onPress={toggleDetails}
        />
        <HeaderToggle
          src={panelBottomIcon}
          label="Terminal drawer"
          disabled
          unavailable="Terminal drawer is unavailable"
          onPress={() => {}}
        />
        <HeaderToggle
          src={panelRightIcon}
          label="Right panel"
          disabled
          unavailable="Right panel is unavailable"
          onPress={() => {}}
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
function ThreadDetailsCard() {
  const shell = () => currentShell();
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
    return s.branch ?? repoBranch() ?? "no branch";
  };
  const sessionFile = () => {
    const s = shell();
    if (s === null) return "";
    return s.sessionFile === null ? "no session yet" : (s.sessionFile.split(/[\\/]/).pop() ?? "");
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
        borderColor: t.border,
        backgroundColor: t.glass,
        backdropFilter: "blur(16px) saturate(1.08)",
        boxShadow: [
          { x: 0, y: 14, blur: 32, spread: -18, color: t.shadow },
          { x: 0, y: 1, blur: 0, color: t.glint, inset: true },
        ],
      }}
    >
      <Scroll class="flex-1" style={{ flex: 1, minHeight: 0 }}>
        {/* A scroll view takes the height it is given, not its content's, so the content
         * is measured and the card sized to it — T3 Code measures the card's content the
         * same way, to decide how much of it the room leaves room for. */}
        <View onLayout={(event) => detailsContent.set(event.bounds.size.height)}>
          <If when={shell() === null}>
            <Text style={{ color: t.mutedForeground, fontSize: 13, lineHeight: 20, paddingHorizontal: 14, paddingTop: 12 }}>
              No thread open.
            </Text>
          </If>
          <If when={shell() !== null}>
            {/* T3 Code's Workspace group: the environment, the editor and project
             * scripts there, the checkout and its mode here. */}
            <DetailsGroup separated={false}>
              <DetailsRow icon={nexoIcon} iconSize={14} label={projectTitle(shell()!.project)} />
              <DetailsRow testID="details-checkout" icon={folderIcon} label={checkout()} />
              <DetailsRow icon={folderGit2Icon} label={workspaceMode()} />
            </DetailsGroup>
            {/* T3 Code's Version Control group adds its git actions and the change
             * counts; Nexo reads the branch and stops there rather than showing a
             * row it cannot fill. */}
            <DetailsGroup separated={true}>
              <DetailsRow testID="details-branch" icon={gitBranchIcon} label={branch()} />
            </DetailsGroup>
            {/* Where T3 Code closes with usage and context, Nexo reports the Pi
             * session those numbers would come from. */}
            <DetailsGroup separated={true}>
              <DetailsRow testID="details-model" icon={piMark} tint={null} label={shell()!.model?.name ?? "Choose model"} />
              <DetailsRow icon={activityIcon} label="Status" trailing={shell()!.activityRunStatus ?? shell()!.status} />
              <DetailsRow icon={messageSquareIcon} label="Messages" trailing={`${shell()!.itemCount}`} />
              <DetailsRow icon={clockIcon} label="Last activity" trailing={relativeTime(lastActivityMs(shell()!))} />
              <DetailsRow icon={calendarClockIcon} label="Created" trailing={relativeTime(Date.parse(shell()!.createdAt))} />
              <DetailsRow icon={fileTextIcon} label={sessionFile()} />
            </DetailsGroup>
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
        borderTopColor: t.border,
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
}) {
  const size = props.iconSize ?? 16;
  return (
    <View
      testID={props.testID}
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
          ...(props.tint === null ? {} : { tintColor: props.tint ?? t.iconMuted }),
        }}
      />
      <Text
        style={{
          color: withAlpha(t.foreground, 0.82),
          fontSize: 13,
          fontWeight: "500",
          flexShrink: 1,
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
      <If when={props.trailing !== undefined}>
        <Text style={{ color: t.mutedForeground, fontSize: 12, fontWeight: "500", flexShrink: 0 }}>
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
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  unavailable?: string;
  onPress: () => void;
}) {
  const off = props.disabled === true;
  return (
    <View
      testID={`header-toggle-${props.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
      onPress={props.onPress}
      accessibilityLabel={props.label}
      accessibilityState={{ pressed: props.pressed === true, disabled: off }}
      disabled={off}
      tooltip={off ? (props.unavailable ?? `${props.label} is unavailable`) : props.label}
      hoverStyle={{ backgroundColor: t.accent }}
      style={{
        width: 28,
        height: 28,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 8,
        backgroundColor: props.pressed === true ? t.accent : "transparent",
      }}
    >
      <Image src={props.src} style={{ width: 16, height: 16, tintColor: off ? t.secondaryLabel : t.foreground }} />
    </View>
  );
}

/* The message flow: T3 Code's `MessagesTimeline` rows. A turn carries its own
 * spacing, and the rules that decide what it shows live in `src/timeline.ts`. */

/** T3 Code's `UserTimelineRow`: our own turn, right-aligned in the lane, its bubble
 * 80% of the lane at most, and its timestamp and copy button revealed by the row's
 * hover. The parts of that row waiting on data nexo does not collect — attachments
 * and media, agent and automation attribution, checkpoints to revert to — are left
 * out rather than drawn empty. */
function UserTurn(props: { row: () => TimelineRow }) {
  /* The row is read where it is drawn, never held in a local: `Each` keeps its row
   * by key, and a turn's grouping and marker change while that key stays. */
  const row = () => props.row();
  /** A turn followed by another of ours puts its actions beside it, so the pair
   * stays one block; narrow lanes have no room, and keep them underneath. */
  const floats = () => row().groupedWithNext && laneWidth() >= ACTIONS_FLOAT_MIN_LANE;
  const revealed = () => (hoveredRow() === row().id ? 1 : 0);
  return (
    <View
      testID={`turn-user-${row().id}`}
      style={{
        flexDirection: "column",
        alignItems: "flex-end",
        gap: 4,
        paddingBottom: row().groupedWithNext ? ROW_JOINT_GAP : ROW_GAP,
      }}
      onMouseEnter={() => hoveredRow.set(row().id)}
      onMouseLeave={() => {
        if (hoveredRow() === row().id) hoveredRow.set(null);
      }}
    >
      <If when={showsSteerMarker(row())}>
        <SteerMarker />
      </If>
      <View
        style={{
          position: "relative",
          minWidth: 0,
          maxWidth: TURN_MAX_WIDTH,
          /* A text view measures a list by its markers alone, so a bubble that
           * hugs one draws its items outside itself; such a turn takes the
           * lane's 80% outright, where measure and drawing agree. */
          ...(promptHasList(row().text) ? { width: TURN_MAX_WIDTH } : {}),
          padding: BUBBLE_PADDING,
          backgroundColor: t.messageSurface,
          borderRadius: BUBBLE_RADIUS,
          /* The corner where two of our turns meet takes the joint's 6pt, so the
           * pair reads as one stack of bubbles. */
          borderTopRightRadius: row().groupedWithPrevious ? BUBBLE_JOINT_RADIUS : BUBBLE_RADIUS,
          borderBottomRightRadius: row().groupedWithNext ? BUBBLE_JOINT_RADIUS : BUBBLE_RADIUS,
        }}
      >
        <PromptBody row={row} />
        <If when={row().collapsible}>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
            <PromptFoldToggle row={row} />
          </View>
        </If>
        <If when={floats()}>
          <View
            style={{
              position: "absolute",
              right: "100%",
              top: "50%",
              transform: "translateY(-50%)",
              marginRight: ACTIONS_FLOAT_MARGIN,
              width: "max-content",
              maxWidth: laneWidth() * 0.2 - ACTIONS_FLOAT_MARGIN,
              opacity: revealed(),
              transitionProperty: "opacity",
              transitionDuration: ACTIONS_REVEAL_MS,
            }}
          >
            <TurnActions row={row} />
          </View>
        </If>
      </View>
      <If when={!floats()}>
        <View
          style={{
            width: "100%",
            maxWidth: TURN_MAX_WIDTH,
            flexDirection: "row",
            justifyContent: "flex-end",
            paddingRight: 4,
            opacity: revealed(),
            transitionProperty: "opacity",
            transitionDuration: ACTIONS_REVEAL_MS,
          }}
        >
          <TurnActions row={row} />
        </View>
      </If>
    </View>
  );
}

/** T3 Code's `UserMessageIntentMarker`: a prompt that steered the running turn
 * says so above its bubble, once per run. */
function SteerMarker() {
  return (
    <View
      testID="turn-steer-marker"
      tooltip="Steered the active turn"
      style={{ flexDirection: "row", alignItems: "center", gap: 4, marginRight: 4 }}
    >
      <Image src={redo2Icon} style={{ width: 12, height: 12, tintColor: t.mutedForeground }} />
      <Text style={{ color: t.mutedForeground, fontSize: 12 }}>Steer</Text>
    </View>
  );
}

/** The prompt itself: T3 Code's `UserMessageBody`, the same markdown body as the
 * reply but read with `lineBreaks` and with HTML shown as text, at 14pt on
 * 22.75pt leading — the colour T3 Code's markdown settles to on the message
 * surface. A prompt over 600 characters or 8 lines folds to `max-h-44`, its last
 * 28pt fading out behind a mask. The images the prompt carried sit above its
 * text, in the order they were sent. */
function PromptBody(props: { row: () => TimelineRow }) {
  const folded = () => props.row().collapsible && !expandedPrompts().includes(props.row().id);
  const images = () => props.row().images ?? [];
  return (
    <View style={{ position: "relative" }}>
      <If when={images().length > 0}>
        <View
          testID="turn-images"
          style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingBottom: 8 }}
        >
          <Each of={images()} key="index">
            {(src) => (
              <Image
                src={src()}
                style={{ width: TRANSCRIPT_IMAGE_SIZE, height: TRANSCRIPT_IMAGE_SIZE, borderRadius: 8, backgroundColor: t.muted }}
              />
            )}
          </Each>
        </View>
      </If>
      <MarkdownBody text={folded() ? foldedPrompt(props.row().text) : props.row().text} breaks={true} html={false} />
      <If when={folded()}>
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: COLLAPSED_FADE_HEIGHT,
            backgroundImage: collapsedFade(),
          }}
        />
      </If>
    </View>
  );
}

/** T3 Code's `Show full message` / `Show less`: a ghost-muted `xs` button, 24pt
 * tall, pulled 4pt left of the row's right edge. */
function PromptFoldToggle(props: { row: () => TimelineRow }) {
  const open = () => expandedPrompts().includes(props.row().id);
  return (
    <View
      testID={`turn-fold-${props.row().id}`}
      onPress={() => togglePromptFold(props.row().id)}
      accessibilityLabel={open() ? "Show less" : "Show full message"}
      hoverStyle={{ backgroundColor: t.accent }}
      style={{
        height: 24,
        marginLeft: -4,
        paddingHorizontal: 7,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: t.mutedForeground, fontSize: 12 }}>{open() ? "Show less" : "Show full message"}</Text>
    </View>
  );
}

/** What a turn offers: when it was sent, and its text on the clipboard. T3 Code
 * adds `Edit from here` and a prompt link; nexo has no checkpoints to rewind to and
 * no host to link a prompt to, so neither is faked. */
function TurnActions(props: { row: () => TimelineRow }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <If when={props.row().at}>{(at) => (
        <Text
          testID={`turn-time-${props.row().id}`}
          tooltip={formatPromptTimestampTooltip(at())}
          style={{ color: t.mutedForeground, fontSize: 12, fontVariant: ["tabular-nums"] }}
        >
          {formatPromptTime(at(), transcriptDay())}
        </Text>
      )}</If>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        <CopyPromptButton row={props.row} />
      </View>
    </View>
  );
}

/** T3 Code's `MessageCopyButton`: a 24pt ghost button whose icon turns to a check
 * while the copy is acknowledged. */
function CopyPromptButton(props: { row: () => TimelineRow }) {
  const copied = () => copiedRow() === props.row().id;
  return (
    <View
      testID={`turn-copy-${props.row().id}`}
      onPress={() => copyPrompt(props.row().id, props.row().text)}
      accessibilityLabel="Copy message"
      tooltip={copied() ? "Copied" : "Copy message"}
      hoverStyle={{ backgroundColor: t.accent }}
      style={{
        width: 24,
        height: 24,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 6,
      }}
    >
      <Image
        src={copied() ? checkIcon : copyIcon}
        style={{ width: 12, height: 12, tintColor: copied() ? t.foreground : t.mutedForeground }}
      />
    </View>
  );
}

/** One cell of the transcript list. A cell is reused for another row once it
 * scrolls away, and its JSX was made once — so the cell re-keys its row: `Each`
 * keeps rows by key, so a new id means a fresh turn. What a turn remembers (hover,
 * fold, copy) lives in the signals keyed by row id, never in the cell. */
function TimelineCell(props: { item: () => TranscriptItem }) {
  return (
    <Each of={[props.item()]} key={(row) => row.id}>
      {(row) => {
        /* What a key never turns into — a group, a fold, a user or a reply — is
         * read once here to choose the row's shape. Everything that grows while
         * the reply streams is handed over as `row` itself, so the row keeps its
         * key and reads the latest item where it draws. */
        const item = row();
        if (item.kind === "process") return <StepProcessGroup row={() => row() as ProcessRow} />;
        if (item.kind === "turnFold") return <TurnFoldRowView row={() => row() as TurnFoldRow} />;
        return item.role === "user"
          ? <UserTurn row={() => row() as TimelineRow} />
          : <AssistantTurn row={() => row() as TimelineRow} />;
      }}
    </Each>
  );
}

/** What the working row says: how long this run has been going, or that it is
 * working when this client did not see the start (opening a thread mid-run). */
function workingLabel(): string {
  const started = runStartedAt();
  return started === null ? "Working…" : `Working for ${formatWorkingDuration(now() - started)}`;
}

/** T3 Code's working row: while a run is going, one line under the transcript
 * says how long it has been at it, over a hairline. */
function WorkingRow() {
  return (
    <If when={busy()}>
      <View
        style={{
          width: "100%",
          borderBottomWidth: 1,
          borderBottomColor: t.border,
          paddingTop: WORKING_PADDING_TOP,
          paddingBottom: WORKING_PADDING_BOTTOM,
        }}
      >
        <View
          style={{
            height: WORKING_LINE_HEIGHT,
            flexDirection: "row",
            alignItems: "baseline",
            gap: 8,
            paddingHorizontal: ROW_PADDING_X,
            overflow: "hidden",
          }}
        >
          <LiveLabel label={workingLabel()} testId="working-row" />
        </View>
      </View>
    </If>
  );
}

/** DeepSeek Harness's `ReasoningRow`, row for row: one collapsed 24pt line —
 * think glyph, "Think", a dot, and a one-line preview — opened to the whole
 * thought by a click anywhere on the row. While the block is the streaming tail
 * the preview is the first line of the latest completed paragraph, so it
 * advances a paragraph at a time and is clipped by a fade at the right edge;
 * once settled it is the block's first line, ellipsized. The glyph swaps to a
 * chevron under the pointer, and the whole line shimmers while it runs. */
function ThinkRow(props: { row: () => ThoughtRow; running: boolean }) {
  const row = () => props.row();
  const running = () => props.running;
  const open = () => expandedThoughts().includes(row().id);
  const text = computed(() => reasoningText(row().text));
  /* A block that is only a signature envelope — or nothing — draws no row. */
  const hidden = computed(() => text() !== row().text && text().trim() === "");
  const summary = computed(() => {
    const line = running() ? latestCompletedParagraphFirstLine(text()) : firstLine(text());
    return line.replaceAll("**", "");
  });
  const preview = computed(() => !open() && summary() !== "");
  const hover = signal(false);
  const label = computed(() => (hover() ? t.foreground : t.mutedForeground));

  /* One collapsed line. The bright copy the sweep carries gets the same shape,
   * so its glyphs land exactly over the muted ones. */
  const line = (color: string, dotColor: string, testId: string | undefined) => (
    <View style={{ flexDirection: "row", alignItems: "center", width: "100%", minWidth: 0 }}>
      <Text
        style={{
          color,
          fontSize: THINK_FONT_SIZE,
          lineHeight: WORK_LINE_HEIGHT,
          fontWeight: "400",
          flexShrink: 0,
          transitionProperty: "colors",
          transitionDuration: ROW_COLOR_MS,
        }}
      >
        Think
      </Text>
      <If when={preview()}>
        <View
          style={{
            width: THINK_DOT_SIZE,
            height: THINK_DOT_SIZE,
            borderRadius: 1,
            marginLeft: THINK_DOT_MARGIN,
            marginRight: THINK_DOT_MARGIN,
            flexShrink: 0,
            backgroundColor: dotColor,
          }}
        />
        <View style={{ flex: 1, minWidth: 0, position: "relative" }}>
          <Text
            testID={testId}
            style={{
              color,
              fontSize: THINK_FONT_SIZE,
              lineHeight: THINK_SUMMARY_LINE_HEIGHT,
              numberOfLines: 1,
              textOverflow: running() ? "clip" : "ellipsis",
              transitionProperty: "colors",
              transitionDuration: ROW_COLOR_MS,
            }}
          >
            {summary()}
          </Text>
          {/* DSH's streaming summary is clipped by a 48pt gradient at the right
           * edge, not by an ellipsis: the moving line simply runs out. */}
          <If when={running()}>
            <View
              style={{
                position: "absolute",
                right: 0,
                top: 0,
                bottom: 0,
                width: THINK_FADE_WIDTH,
                backgroundImage: thinkFade(),
              }}
            />
          </If>
        </View>
      </If>
    </View>
  );

  return (
    <If when={!hidden()}>
      <View
        testID={running() ? "thinking-row" : `think-row-${row().id}`}
        accessibilityLabel="Think"
        onPress={() => toggleOpen(expandedThoughts, (ids) => expandedThoughts.set(ids), row().id)}
        onMouseEnter={() => hover.set(true)}
        onMouseLeave={() => {
          if (hover()) hover.set(false);
        }}
        style={{
          width: "100%",
          flexDirection: "column",
          cursor: "pointer",
        }}
      >
        <View
          style={{
            height: WORK_LINE_HEIGHT,
            flexDirection: "row",
            alignItems: "center",
            gap: WORK_GAP,
            overflow: "hidden",
          }}
        >
          <DisclosureLeading
            icon={dshThinkIcon}
            glyph={DISCLOSURE_GLYPH}
            open={open}
            hover={hover}
            color={label()}
          />
          <If when={running()}>
            <ThinkSweep
              base={() => line(label(), t.secondaryLabel, `think-summary-${row().id}`)}
              copy={() => line(t.foreground, t.foreground, undefined)}
            />
          </If>
          <If when={!running()}>
            <View style={{ flex: 1, minWidth: 0 }}>{line(label(), t.secondaryLabel, `think-summary-${row().id}`)}</View>
          </If>
        </View>
        {/* DSH's expanded body: the whole thought in the secondary tier,
         * indented under the title, flowing with the conversation. */}
        <If when={open()}>
          <View style={{ paddingLeft: THINK_BODY_INDENT, paddingTop: 4, paddingBottom: 4, minWidth: 0 }}>
            <Text
              testID={`think-details-${row().id}`}
              style={{ color: messageForeground(), fontSize: THINK_BODY_FONT_SIZE, lineHeight: THINK_BODY_LINE_HEIGHT }}
            >
              {text()}
            </Text>
          </View>
        </If>
      </View>
    </If>
  );
}

/** DSH's `TextShimmer` over the Think row: the same line again, in the
 * full-strength colour, inside a masked band that crosses it in 1.5s. The band
 * moves one way and the copy the other, so the bright glyphs sit exactly over
 * the muted ones while the highlight passes through. */
function ThinkSweep(props: { base: () => JSX.Element; copy: () => JSX.Element }) {
  const slide = createAnimatedValue(0);
  let sweeping = false;
  const sweep = (width: number) => {
    if (sweeping || width <= 0) return;
    sweeping = true;
    void slide.keyframes([-width, width], {
      duration: THINK_SWEEP_MS,
      easing: Easing.linear,
      iterations: "infinite",
    });
  };
  /* A row that stops running unmounts the band; nothing animates off screen. */
  effect(() => () => void slide.stop());
  return (
    /* The flex lives on a plain wrapper: a `position: relative` + `overflow:
     * hidden` box that also carries `flex: 1` lays out empty inside a row, so
     * the sizing and the band sit on separate views. */
    <View style={{ flex: 1, minWidth: 0 }}>
      <View
        style={{ position: "relative", width: "100%", overflow: "hidden" }}
        onLayout={(event) => {
          const width = event.bounds.size.width;
          if (width > 0) sweep(width);
        }}
      >
        {props.base()}
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            right: 0,
            overflow: "hidden",
            maskImage: THINK_SWEEP_MASK,
            transform: [{ translateX: slide }],
          }}
        >
          <View style={{ width: "100%", transform: [{ translateX: slide.mul(-1) }] }}>{props.copy()}</View>
        </View>
      </View>
    </View>
  );
}

/** The 16pt box every disclosure row leads with: the activity glyph, and the
 * chevron that takes its place under the pointer or once the row is open —
 * DeepSeek Harness's `DisclosureRow` leading: both glyphs in one box, trading
 * places over 100ms. */
function DisclosureLeading(props: {
  icon: ImageAsset;
  glyph: number;
  /* Getters, not values: the row that owns this box is not re-rendered when its
   * disclosure state flips, so the crossfade has to read the state itself. */
  open: () => boolean;
  hover: () => boolean;
  color: string;
}) {
  const shown = () => props.open() || props.hover();
  return (
    <View
      style={{
        width: GROUP_LEADING_BOX,
        height: GROUP_LEADING_BOX,
        flexShrink: 0,
        position: "relative",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Image
        src={props.icon}
        style={{
          position: "absolute",
          width: props.glyph,
          height: props.glyph,
          tintColor: props.color,
          opacity: shown() ? 0 : 1,
          transitionProperty: "opacity, colors",
          transitionDuration: ROW_COLOR_MS,
        }}
      />
      <Image
        src={dshChevronIcon}
        style={{
          position: "absolute",
          width: 14,
          height: 14,
          tintColor: props.color,
          opacity: shown() ? 1 : 0,
          rotate: props.open() ? 180 : 0,
          transitionProperty: "opacity, colors",
          transitionDuration: ROW_COLOR_MS,
        }}
      />
    </View>
  );
}

/** DeepSeek Harness's step-process group: one collapsed 24pt line — the activity
 * glyph and a title that says the live activity while the turn runs ("Running
 * commands · ls -la") and the counted kinds once it closes ("Ran commands, Read
 * files"), shimmering while it runs. The body is capped and scrolls inside
 * itself, faded at whichever edge content runs past, and rides to its end as
 * calls land while the turn runs. The group starts folded even while it runs, as
 * DSH's reasoning rows do: the header is the live line, and the rows along with it
 * wait for a click. */
function StepProcessGroup(props: { row: () => ProcessRow }) {
  /* The group grows while its turn runs — members land, the title follows — so
   * everything is read from `row()` where it is drawn. */
  const row = () => props.row();
  let bodyRef: ScrollRef | null = null;
  const open = () => expandedProcessGroups().includes(row().id);
  const hover = signal(false);
  const color = computed(() => (hover() ? t.foreground : t.mutedForeground));
  const activity = computed<ProcessActivity | "thinking">(
    () => (row().running ? row().activity : row().counts[0]?.kind ?? "thinking"),
  );
  const title = computed(() => {
    if (!row().running) return processGroupTitle(row());
    const label = LIVE_TITLES[row().activity];
    return row().detail === "" ? label : `${label} · ${row().detail}`;
  });
  /* A group that only thought is titled by that thought, so its line is not the
   * group's title but the reasoning it holds: it is announced as the Think row it
   * leads to, which also names it in the tests. */
  const thinkingOnly = computed(() => !row().running && row().counts.length === 0);
  /* The body's fades follow its scroll, as DSH's `useProcessScroll` does: a fade
   * only where content runs past the edge. The bottom stop is measured because a
   * mask gradient here takes points, not calc(). */
  const bodyHeight = signal(0);
  const canUp = signal(false);
  const canDown = signal(false);
  const mask = computed(() => {
    if (!canUp() && !canDown()) return undefined;
    const height = bodyHeight();
    const clear = "rgba(0,0,0,0)";
    const solid = "rgb(0,0,0)";
    const top = canUp() ? `${clear} 0, ${solid} ${GROUP_BODY_FADE}` : `${solid} 0`;
    const bottom = canDown()
      ? `${solid} ${Math.max(GROUP_BODY_FADE, height - GROUP_BODY_FADE)}, ${clear} ${height}`
      : `${solid} ${height}`;
    return `linear-gradient(to bottom, ${top}, ${bottom})`;
  });

  const titleLine = (color: string, testId: string | undefined) => (
    /* The Text rides a View: ThinkSweep's base slot lays out a box, not a bare
     * text — the way ThinkRow's line does. */
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text
        testID={testId}
        style={{
          color,
          fontSize: GROUP_TITLE_FONT_SIZE,
          lineHeight: WORK_LINE_HEIGHT,
          numberOfLines: 1,
          textOverflow: "ellipsis",
        }}
      >
        {title()}
      </Text>
    </View>
  );

  return (
    <View
      style={{
        width: "100%",
        flexDirection: "column",
        /* DSH's flow gaps: a running group sits 4pt under the prompt, a closed
         * one 16pt under its turn's fold row — and 4pt under the reply it
         * followed, where the reply is the row above it. */
        marginTop: row().running || row().seat === "reply" ? PROCESS_FLOW_GAP : TURN_FOLD_GAP,
        marginBottom: GROUP_BODY_GAP,
      }}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => {
        if (hover()) hover.set(false);
      }}
    >
      <View
        testID={`process-group-${row().id}`}
        accessibilityLabel={thinkingOnly() ? "Think" : title()}
        onPress={() => {
          /* The fold list keeps the id across the turn's end: a group opened while
           * it ran stays open once it closes. */
          toggleOpen(expandedProcessGroups, (ids) => expandedProcessGroups.set(ids), row().id);
        }}
        style={{
          width: "100%",
          flexDirection: "row",
          alignItems: "center",
          gap: WORK_GAP,
          paddingBottom: open() ? GROUP_HEADER_OPEN_PADDING : 0,
          cursor: "pointer",
        }}
      >
        <DisclosureLeading
          icon={ACTIVITY_ICONS[activity()]}
          glyph={DISCLOSURE_GLYPH}
          open={open}
          hover={hover}
          color={color()}
        />
        <If when={row().running}>
          <ThinkSweep
            base={() => titleLine(color(), `process-title-${row().id}`)}
            copy={() => titleLine(t.foreground, undefined)}
          />
        </If>
        <If when={!row().running}>{titleLine(color(), `process-title-${row().id}`)}</If>
      </View>
      <If when={open()}>
        <Scroll
          testID={`process-body-${row().id}`}
          ref={(node) => {
            bodyRef = node;
          }}
          style={{
            marginTop: 4,
            maxHeight: GROUP_BODY_MAX_HEIGHT,
            gap: GROUP_BODY_GAP,
            maskImage: mask(),
          }}
          onLayout={(event) => bodyHeight.set(event.bounds.size.height)}
          onScroll={(event) => {
            canUp.set(event.offset.y > 1);
            canDown.set(event.offset.y < event.contentSize.height - event.size.height - 1);
          }}
        >
          <Each of={row().items} key={(item) => item.id}>
            {(item) => (
              /* A running body rides to its end as members land, the way DSH's
               * `useProcessScroll` keeps the live tail in sight. */
              <View
                onLayout={() => {
                  if (row().running) bodyRef?.scrollToEnd();
                }}
              >
                <GroupItem item={item} />
              </View>
            )}
          </Each>
        </Scroll>
      </If>
    </View>
  );
}

/** One member of a group body: a thought or a call, each its own disclosure.
 * The list hands over one accessor for both kinds; which it is decides the row. */
function GroupItem(props: { item: () => ThoughtRow | CallRow }) {
  const isThought = computed(() => props.item().kind === "thought");
  return (
    <>
      <If when={isThought()}>
        <ThinkRow
          row={() => props.item() as ThoughtRow}
          running={runningThoughtId() === props.item().id}
        />
      </If>
      <If when={!isThought()}>
        <ToolRowView call={() => props.item() as CallRow} />
      </If>
    </>
  );
}

/** The fold a closed turn puts above its groups — DeepSeek Harness's
 * `TurnProcessNodeView`: "Completed in 12s" over a hairline, 16pt of air above,
 * the duration in the code face, the chevron turning as it opens. */
function TurnFoldRowView(props: { row: () => TurnFoldRow }) {
  const row = () => props.row();
  /* The newest closed turn's fold starts open and a click closes it; the older
   * ones start closed and a click opens them. */
  const open = () =>
    row().openByDefault
      ? !collapsedTurnFolds().includes(row().id)
      : expandedTurnFolds().includes(row().id);
  const hover = signal(false);
  const color = computed(() => (hover() ? t.foreground : t.mutedForeground));
  const completed = () => {
    const duration = row().durationMs;
    return duration === null ? "Completed" : `Completed in ${formatRunDuration(duration)}`;
  };
  return (
    <View
      testID={`turn-fold-${row().turnId}`}
      accessibilityLabel={completed()}
      onPress={() => {
        const list = row().openByDefault ? collapsedTurnFolds : expandedTurnFolds;
        toggleOpen(list, (ids) => list.set(ids), row().id);
      }}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => {
        if (hover()) hover.set(false);
      }}
      style={{
        width: "100%",
        flexDirection: "row",
        alignItems: "center",
        height: TURN_FOLD_HEIGHT,
        borderBottomWidth: 0.5,
        borderBottomColor: t.border,
        marginTop: TURN_FOLD_GAP,
        cursor: "pointer",
      }}
    >
      <Text
        style={{
          color: color(),
          fontSize: GROUP_TITLE_FONT_SIZE,
          lineHeight: WORK_LINE_HEIGHT,
          flexShrink: 0,
          transitionProperty: "colors",
          transitionDuration: ROW_COLOR_MS,
        }}
      >
        {row().durationMs === null ? "Completed" : "Completed in "}
      </Text>
      <If when={row().durationMs}>{(duration) => (
        <Text
          style={{
            color: color(),
            fontFamily: "monospace",
            fontVariant: ["tabular-nums"],
            fontSize: GROUP_TITLE_FONT_SIZE,
            lineHeight: WORK_LINE_HEIGHT,
            flexShrink: 0,
          }}
        >
          {formatRunDuration(duration())}
        </Text>
      )}</If>
      <Image
        src={dshChevronIcon}
        style={{
          width: 14,
          height: 14,
          marginLeft: 4,
          flexShrink: 0,
          tintColor: color(),
          rotate: open() ? 180 : 0,
          transitionProperty: "colors",
          transitionDuration: ROW_COLOR_MS,
        }}
      />
    </View>
  );
}

/** DeepSeek Harness's `ToolRow`: a 24pt line — glyph, the tool's title, a dot,
 * and what the call was on (the command's description, the path, the pattern),
 * shimmering while it runs and red when it failed, where the first line of what
 * the tool printed takes the summary slot. The `+N -M` of an edit waits at the
 * line's end, coloured only once the row is open or under the pointer. A click
 * opens the call's card. */
function ToolRowView(props: { call: () => CallRow }) {
  const call = () => props.call();
  const open = () => expandedCalls().includes(call().id);
  const hover = signal(false);
  const color = computed(() => (hover() ? t.foreground : t.mutedForeground));
  const summary = computed(() => {
    const output = call().output;
    return call().failed && output !== undefined ? firstLine(output) : call().label;
  });
  const diff = call().diff;
  const statColor = () => (open() || hover() ? undefined : color());

  /* DSH's `DisclosureRow` shimmers the whole header — title, dot, and summary
   * together — while the call runs, and the summary alone turns red when it
   * failed. */
  const headerGroup = (testId: string | undefined) => (
    <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" }}>
      <Text
        style={{
          color: color(),
          fontSize: THINK_FONT_SIZE,
          lineHeight: WORK_LINE_HEIGHT,
          flexShrink: 0,
          transitionProperty: "colors",
          transitionDuration: ROW_COLOR_MS,
        }}
      >
        {TOOL_TITLES[call().variant]}
      </Text>
      <If when={summary() !== ""}>
        <View
          style={{
            width: THINK_DOT_SIZE,
            height: THINK_DOT_SIZE,
            borderRadius: 1,
            marginLeft: THINK_DOT_MARGIN,
            marginRight: THINK_DOT_MARGIN,
            flexShrink: 0,
            backgroundColor: t.mutedForeground,
          }}
        />
        <Text
          testID={testId}
          style={{
            color: call().failed ? t.error : color(),
            fontSize: THINK_FONT_SIZE,
            lineHeight: WORK_LINE_HEIGHT,
            flex: 1,
            minWidth: 0,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {summary()}
        </Text>
      </If>
    </View>
  );
  const headerCopy = () => (
    <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" }}>
      <Text
        style={{
          color: t.foreground,
          fontSize: THINK_FONT_SIZE,
          lineHeight: WORK_LINE_HEIGHT,
          flexShrink: 0,
        }}
      >
        {TOOL_TITLES[call().variant]}
      </Text>
      <If when={summary() !== ""}>
        <View
          style={{
            width: THINK_DOT_SIZE,
            height: THINK_DOT_SIZE,
            borderRadius: 1,
            marginLeft: THINK_DOT_MARGIN,
            marginRight: THINK_DOT_MARGIN,
            flexShrink: 0,
            backgroundColor: t.mutedForeground,
          }}
        />
        <Text
          style={{
            color: call().failed ? t.error : t.foreground,
            fontSize: THINK_FONT_SIZE,
            lineHeight: WORK_LINE_HEIGHT,
            flex: 1,
            minWidth: 0,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {summary()}
        </Text>
      </If>
    </View>
  );

  return (
    <View
      testID={`tool-row-${call().id}`}
      accessibilityLabel={TOOL_TITLES[call().variant]}
      onPress={() => toggleOpen(expandedCalls, (ids) => expandedCalls.set(ids), call().id)}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => {
        if (hover()) hover.set(false);
      }}
      style={{ width: "100%", flexDirection: "column", cursor: "pointer" }}
    >
      <View
        style={{
          height: WORK_LINE_HEIGHT,
          flexDirection: "row",
          alignItems: "center",
          overflow: "hidden",
        }}
      >
        <DisclosureLeading
          icon={TOOL_ICONS[call().variant]}
          glyph={14}
          open={open}
          hover={hover}
          color={color()}
        />
        <If when={call().running}>
          <ThinkSweep base={() => headerGroup(`tool-summary-${call().id}`)} copy={headerCopy} />
        </If>
        <If when={!call().running}>{headerGroup(`tool-summary-${call().id}`)}</If>
        <If when={diff !== undefined && diff.added + diff.removed > 0}>
          <View style={{ flexDirection: "row", marginLeft: 10, flexShrink: 0 }}>
            <Text
              testID={`tool-diffstat-${call().id}`}
              style={{
                color: statColor() ?? t.success,
                fontFamily: "monospace",
                fontSize: 11,
                lineHeight: WORK_LINE_HEIGHT,
              }}
            >
              +{diff!.added}
            </Text>
            <Text
              style={{
                color: statColor() ?? t.error,
                fontFamily: "monospace",
                fontSize: 11,
                lineHeight: WORK_LINE_HEIGHT,
                marginLeft: 4,
              }}
            >
              -{diff!.removed}
            </Text>
          </View>
        </If>
      </View>
      <If when={open()}>
        <ToolCard call={call} />
      </If>
    </View>
  );
}

/** The card a tool row opens to — DeepSeek Harness's chat card for the variant:
 * the terminal for a command, the diff for an edit or write, the read window,
 * the search results, and the plain IN/OUT of any other tool. Pi reports less
 * than DSH's result metadata does, so the read and search cards show what the
 * tool printed, line for line, rather than a parsed structure. */
function ToolCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  if (call().variant === "bash" && call().command !== undefined) return <TerminalCard call={call} />;
  if ((call().variant === "edit" || call().variant === "write") && call().diff !== undefined) {
    return <DiffCard call={call} />;
  }
  if (call().variant === "read" && call().path !== undefined) return <ReadCard call={call} />;
  if (call().variant === "search" && call().pattern !== undefined) return <SearchCard call={call} />;
  return <IoCard call={call} />;
}

/** The rounded code-block surface every card sits on: 4pt in from the row's
 * left edge, `--dsw-alias-markdown-code-block` over a 16pt radius. */
function cardSurface() {
  return {
    marginLeft: CARD_INDENT,
    marginRight: 0,
    marginTop: 4,
    marginBottom: 4,
    backgroundColor: t.codeBackground,
    borderRadius: 16,
    overflow: "hidden" as const,
  };
}

/** The terminal card: the command over a `$` in the 30pt gutter, a failure
 * pill at its end, and the output scrolling under a hairline, capped at 224pt. */
function TerminalCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  return (
    <View
      testID={`tool-card-${call().id}`}
      style={{
        ...cardSurface(),
        borderWidth: 0.5,
        borderColor: t.border,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 12,
          paddingTop: 9,
          paddingBottom: 9,
          paddingLeft: 30,
          paddingRight: 14,
          borderBottomWidth: 0.5,
          borderBottomColor: t.border,
        }}
      >
        <Text
          style={{
            position: "absolute",
            left: 12,
            top: 9,
            color: t.mutedForeground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: TERMINAL_LINE_HEIGHT,
          }}
        >
          $
        </Text>
        <Text
          style={{
            color: t.foreground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: TERMINAL_LINE_HEIGHT,
            flex: 1,
            minWidth: 0,
          }}
        >
          {call().command}
        </Text>
        <If when={call().failed}>
          <Text
            style={{
              color: t.error,
              backgroundColor: t.codeHeader,
              borderRadius: 999,
              paddingHorizontal: 8,
              fontSize: 12,
              lineHeight: TERMINAL_LINE_HEIGHT,
              flexShrink: 0,
            }}
          >
            Failed
          </Text>
        </If>
      </View>
      <Scroll style={{ maxHeight: TERMINAL_OUTPUT_MAX_HEIGHT, padding: 12, paddingLeft: 30 }}>
        <Text
          style={{
            color: call().output === undefined ? t.mutedForeground : t.foreground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: TERMINAL_LINE_HEIGHT,
          }}
        >
          {call().output ?? "No output"}
        </Text>
      </Scroll>
    </View>
  );
}

/** The diff card: the path in the toolbar, then the touched lines — removals
 * and adds tinted and ruled at the left, three lines of context around each
 * hunk — head and tail kept, the middle behind "… N more lines". */
function DiffCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  const diff = call().diff!;
  const expanded = signal(false);
  const shown = computed(() => {
    const lines = diff.lines;
    if (expanded() || lines.length <= DIFF_MAX_LINES) return { lines, hidden: 0 };
    const head = Math.ceil(DIFF_MAX_LINES / 2);
    const tail = DIFF_MAX_LINES - head;
    return {
      lines: [
        ...lines.slice(0, head),
        { kind: "gap" as const, text: "" },
        ...lines.slice(lines.length - tail),
      ],
      hidden: lines.length - DIFF_MAX_LINES,
    };
  });
  return (
    <View testID={`tool-card-${call().id}`} style={cardSurface()}>
      <If when={call().path !== undefined}>
        <Text
          style={{
            color: t.mutedForeground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: 18,
            paddingVertical: 8,
            paddingLeft: 22,
            paddingRight: 18,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {call().path}
        </Text>
      </If>
      <Each of={shown().lines}>
        {(line) => {
          const kind = line().kind;
          const tint = kind === "add" ? t.success : kind === "remove" ? t.error : undefined;
          return (
            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                minHeight: DIFF_LINE_HEIGHT,
                paddingLeft: kind === "context" || kind === "gap" ? 22 : 19,
                paddingRight: 22,
                borderLeftWidth: tint === undefined ? 0 : 3,
                borderLeftColor: tint ?? "rgba(0,0,0,0)",
                backgroundColor:
                  kind === "add" ? t.diffAdditionSurface : kind === "remove" ? t.diffDeletionSurface : "rgba(0,0,0,0)",
              }}
            >
              <Text
                style={{
                  color:
                    kind === "add"
                      ? t.success
                      : kind === "remove"
                        ? t.error
                        : kind === "gap"
                          ? t.mutedForeground
                          : t.foreground,
                  fontFamily: "monospace",
                  fontSize: CARD_FONT_SIZE,
                  lineHeight: DIFF_LINE_HEIGHT,
                }}
              >
                {kind === "add" ? "+ " : kind === "remove" ? "- " : kind === "gap" ? "⋯" : "  "}
                {line().text}
              </Text>
            </View>
          );
        }}
      </Each>
      <If when={shown().hidden > 0}>
        <View onPress={() => expanded.set(true)} style={{ paddingVertical: 2, paddingLeft: 22, cursor: "pointer" }}>
          <Text
            style={{
              color: t.mutedForeground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: DIFF_LINE_HEIGHT,
            }}
          >
            … {shown().hidden} more lines
          </Text>
        </View>
      </If>
    </View>
  );
}

/** The read card: the path and the window note in the toolbar, then the lines
 * under their own numbers in the gutter, head and tail kept past eight. */
function ReadCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  const offset = call().offset ?? 1;
  const expanded = signal(false);
  const lines = computed(() => (call().output ?? "").split("\n"));
  const shown = computed(() => {
    const all = lines();
    if (expanded() || all.length <= READ_MAX_LINES) return { lines: all, hidden: 0, gapAt: -1 };
    const head = Math.ceil(READ_MAX_LINES / 2);
    const tail = READ_MAX_LINES - head;
    return {
      lines: [...all.slice(0, head), "", ...all.slice(all.length - tail)],
      hidden: all.length - READ_MAX_LINES,
      gapAt: head,
    };
  });
  const lastNumber = () => {
    const all = lines();
    return offset + all.length - 1;
  };
  /* The gutter is as wide as the widest number, three digits at least — DSH's
   * `--dsl-read-gutter`. A point width stands in for the `ch` unit. */
  const gutterWidth = () => Math.max(3, String(lastNumber()).length) * 7;
  return (
    <View testID={`tool-card-${call().id}`} style={cardSurface()}>
      <View style={{ flexDirection: "row", gap: 12, paddingVertical: 8, paddingLeft: 22, paddingRight: 18 }}>
        <Text
          style={{
            color: t.mutedForeground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: 18,
            flex: 1,
            minWidth: 0,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {call().path}
        </Text>
        <If when={shown().hidden > 0}>
          <Text
            style={{
              color: t.mutedForeground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: 18,
              flexShrink: 0,
            }}
          >
            Showing {READ_MAX_LINES} of {lines().length} lines
          </Text>
        </If>
      </View>
      <Each of={shown().lines}>
        {(line) => (
          <View style={{ flexDirection: "row", minHeight: CARD_LINE_HEIGHT, paddingVertical: 0, paddingLeft: 22, paddingRight: 22 }}>
            <Text
              style={{
                color: t.mutedForeground,
                fontFamily: "monospace",
                fontSize: CARD_FONT_SIZE,
                lineHeight: CARD_LINE_HEIGHT,
                width: gutterWidth(),
                marginRight: 12,
                textAlign: "right",
                flexShrink: 0,
              }}
            >
              {shown().gapAt >= 0 && shown().lines.indexOf(line()) === shown().gapAt
                ? "⋯"
                : String(offset + lines().indexOf(line()))}
            </Text>
            <Text
              style={{
                color: t.foreground,
                fontFamily: "monospace",
                fontSize: CARD_FONT_SIZE,
                lineHeight: CARD_LINE_HEIGHT,
                flex: 1,
                minWidth: 0,
              }}
            >
              {line()}
            </Text>
          </View>
        )}
      </Each>
      <If when={shown().hidden > 0}>
        <View
          onPress={() => expanded.set(true)}
          style={{ paddingVertical: 2, paddingLeft: 22 + gutterWidth() + 12, cursor: "pointer" }}
        >
          <Text
            style={{
              color: t.mutedForeground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: CARD_LINE_HEIGHT,
            }}
          >
            … {shown().hidden} more lines
          </Text>
        </View>
      </If>
    </View>
  );
}

/** The search card: the pattern and the count over the banner tint, then the
 * results in the code face, head and tail kept past eight. */
function SearchCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  const expanded = signal(false);
  const lines = computed(() => {
    const output = call().output;
    return output === undefined || output === "" ? [] : output.split("\n");
  });
  const shown = computed(() => {
    const all = lines();
    if (expanded() || all.length <= SEARCH_MAX_LINES) return { lines: all, hidden: 0 };
    const head = Math.ceil(SEARCH_MAX_LINES / 2);
    const tail = SEARCH_MAX_LINES - head;
    return {
      lines: [...all.slice(0, head), "⋯", ...all.slice(all.length - tail)],
      hidden: all.length - SEARCH_MAX_LINES,
    };
  });
  return (
    <View testID={`tool-card-${call().id}`} style={cardSurface()}>
      <View
        style={{
          flexDirection: "row",
          gap: 12,
          paddingVertical: 9,
          paddingHorizontal: 14,
          backgroundColor: t.codeHeader,
        }}
      >
        <Text
          style={{
            color: t.foreground,
            fontSize: THINK_FONT_SIZE,
            lineHeight: THINK_SUMMARY_LINE_HEIGHT,
            flex: 1,
            minWidth: 0,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {call().pattern} · {lines().length} {lines().length === 1 ? "line" : "lines"}
        </Text>
      </View>
      <Each of={shown().lines}>
        {(line) => (
          <Text
            style={{
              color: t.foreground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: SEARCH_LINE_HEIGHT,
              paddingLeft: 14,
              paddingRight: 14,
            }}
          >
            {line()}
          </Text>
        )}
      </Each>
      <If when={shown().hidden > 0}>
        <View onPress={() => expanded.set(true)} style={{ paddingVertical: 2, paddingLeft: 14, cursor: "pointer" }}>
          <Text
            style={{
              color: t.mutedForeground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: SEARCH_LINE_HEIGHT,
            }}
          >
            … {shown().hidden} more lines
          </Text>
        </View>
      </If>
    </View>
  );
}

/** The generic card: the arguments as IN, what the tool printed as OUT, each in
 * its own scroll, over a hairline — DeepSeek Harness's `ioCard`. */
function IoCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  return (
    <View
      testID={`tool-card-${call().id}`}
      style={{
        ...cardSurface(),
        borderWidth: 0.5,
        borderColor: t.border,
        flexDirection: "column",
      }}
    >
      <If when={call().input !== ""}>
        <View style={{ flexDirection: "row", gap: 14, padding: 12, alignItems: "flex-start" }}>
          <Text
            style={{
              color: t.mutedForeground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: IO_LINE_HEIGHT,
              flexShrink: 0,
            }}
          >
            IN
          </Text>
          <Scroll style={{ flex: 1, minWidth: 0, maxHeight: 150 }}>
            <Text
              style={{
                color: t.foreground,
                fontFamily: "monospace",
                fontSize: CARD_FONT_SIZE,
                lineHeight: IO_LINE_HEIGHT,
              }}
            >
              {call().input}
            </Text>
          </Scroll>
        </View>
        <View style={{ height: 0.5, backgroundColor: t.border }} />
      </If>
      <View style={{ flexDirection: "row", gap: 14, padding: 12, alignItems: "flex-start" }}>
        <Text
          style={{
            color: t.mutedForeground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: IO_LINE_HEIGHT,
            flexShrink: 0,
          }}
        >
          OUT
        </Text>
        <Scroll style={{ flex: 1, minWidth: 0, maxHeight: 150 }}>
          <Text
            style={{
              color: call().failed ? t.error : t.foreground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: IO_LINE_HEIGHT,
            }}
          >
            {call().output ?? (call().running ? "Running…" : "No output")}
          </Text>
        </Scroll>
      </View>
    </View>
  );
}

/** A line of a run that is still going: T3 Code's `live-activity-focus` — the same
 * text, in the full-strength colour, swept across the muted line by a band 4.5rem
 * wide. The band rides a copy of the line that is moved aside and moved back, so
 * the bright text stays exactly over the muted one. */
function LiveLabel(props: { label: string; testId: string }) {
  const slide = createAnimatedValue(0);
  let sweeping = false;
  /* The band starts clear of the line and ends past it, so the sweep is one
   * crossing of it, over and over. A line that changes length mid-run — the
   * working timer — keeps the sweep it started with. */
  const sweep = (width: number) => {
    if (sweeping || width <= 0) return;
    sweeping = true;
    void slide.keyframes([0, width + SHIMMER_BAND], {
      duration: SHIMMER_MS,
      easing: Easing.linear,
      iterations: "infinite",
    });
  };
  /* A row that goes away stops its sweep; nothing animates off screen. */
  effect(() => () => void slide.stop());
  return (
    <View
      style={{ position: "relative", flexShrink: 1, minWidth: 0, overflow: "hidden" }}
      onLayout={(event) => {
        const width = event.bounds.size.width;
        if (width > 0) sweep(width);
      }}
    >
      <Text
        testID={props.testId}
        style={{
          color: t.secondaryLabel,
          fontSize: PROMPT_FONT_SIZE,
          lineHeight: PROMPT_LINE_HEIGHT,
          numberOfLines: 1,
          textOverflow: "ellipsis",
        }}
      >
        {props.label}
      </Text>
      <View
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          left: -SHIMMER_BAND,
          right: -SHIMMER_BAND,
          maskImage: SHIMMER_MASK,
          transform: [{ translateX: slide }],
        }}
      >
        <View
          style={{
            /* The overlay starts a band clear of the line, so the copy starts a
             * band back into it: the two lands exactly over the muted line. */
            marginLeft: SHIMMER_BAND,
            transform: [{ translateX: slide.mul(-1) }],
          }}
        >
          <Text
            style={{
              color: messageForeground(),
              fontSize: PROMPT_FONT_SIZE,
              lineHeight: PROMPT_LINE_HEIGHT,
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {props.label}
          </Text>
        </View>
      </View>
    </View>
  );
}

/** An assistant turn: T3 Code's markdown prose on the canvas — no bubble, no width
 * cap, the same 14pt / 22.75pt as a prompt, `px-1 py-0.5` inside the row. A reply
 * still streaming carries no meta line; a finished one shows `(empty response)`,
 * and only the reply that ended a response carries its actions — the row keeps
 * its shorter bottom spacing (`pb-2`) when it carries none (`pb-4` when it does),
 * as T3 Code's timeline row does. */
function AssistantTurn(props: { row: () => TimelineRow }) {
  const row = () => props.row();
  return (
    <View
      style={{ width: "100%", paddingBottom: row().showsMeta ? ROW_GAP : ROW_GAP_NO_META }}
      onMouseEnter={() => hoveredRow.set(row().id)}
      onMouseLeave={() => {
        if (hoveredRow() === row().id) hoveredRow.set(null);
      }}
    >
      <View style={{ paddingHorizontal: ROW_PADDING_X, paddingVertical: ROW_PADDING_Y }}>
        {row().text === "" && !row().live ? (
          <Text
            testID={`assistant-text-${row().id}`}
            style={{ color: messageForeground(), fontSize: PROMPT_FONT_SIZE, lineHeight: PROMPT_LINE_HEIGHT }}
          >
            (empty response)
          </Text>
        ) : (
          <MarkdownBody
            text={row().text}
            testID={`assistant-text-${row().id}`}
            streaming={row().live}
          />
        )}
        <If when={row().showsMeta}>
          <AssistantMeta row={row} />
        </If>
      </View>
    </View>
  );
}

/** The line under a finished reply: copy, then when it landed. T3 Code keeps it
 * invisible until the pointer is over the row, and it is the row's hover that
 * reveals it, not the line's own. */
function AssistantMeta(props: { row: () => TimelineRow }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        marginTop: META_MARGIN_TOP,
        opacity: hoveredRow() === props.row().id ? 1 : 0,
        transitionProperty: "opacity",
        transitionDuration: ACTIONS_REVEAL_MS,
      }}
    >
      <CopyPromptButton row={props.row} />
      <If when={props.row().at}>{(at) => (
        <Text
          testID={`turn-time-${props.row().id}`}
          tooltip={formatPromptTimestampTooltip(at())}
          style={{ color: t.mutedForeground, fontSize: 12, fontVariant: ["tabular-nums"] }}
        >
          {formatPromptTime(at(), transcriptDay())}
        </Text>
      )}</If>
    </View>
  );
}

/** Open or fold one long prompt; the fold is per row, as T3 Code's is. */
function togglePromptFold(id: string) {
  const open = expandedPrompts();
  expandedPrompts.set(open.includes(id) ? open.filter((row) => row !== id) : [...open, id]);
}

function copyPrompt(id: string, text: string) {
  void Clipboard.writeText(text).then(() => {
    copiedRow.set(id);
    setTimeout(() => {
      if (copiedRow() === id) copiedRow.set(null);
    }, COPY_FEEDBACK_MS);
  });
}

/* T3 Code's `QueuedRunsControl`: queued prompts wear their sent form with a
 * dashed edge, and each row can be sent now, edited, or removed. Pi's queue is
 * two lists, so steering rows read "this turn" and follow-up rows "after it".
 * Every signal is read where it is used, never held in a local: a component's
 * body runs once, and only these expressions re-run. */
function QueuedRuns() {
  return (
    <If when={queue().length > 0 || editingQueueRow() !== null}>
      <View
        testID="queued-runs"
        class="w-full flex-col items-end"
        style={{
          width: "100%",
          flexDirection: "column",
          alignItems: "flex-end",
          gap: 12,
          paddingTop: 12,
        }}
      >
        <Each of={visibleQueueRows(queue(), queueExpanded())} key={(row) => `${row.kind}-${row.index}`}>
          {(row) => <QueuedRunRow row={row()} />}
        </Each>
        {/* The row being rewritten left Pi's queue, but T3 Code keeps showing it
         * until the edit is saved or cancelled, so its Cancel stays reachable. */}
        <If when={editingQueueRow() !== null}>
          <QueuedRunRow row={editingQueueRow()!} />
        </If>
        <If when={queue().length > QUEUE_VISIBLE_ROWS}>
          <View
            onPress={() => queueExpanded.set(!queueExpanded())}
            class="flex-row items-center"
            style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4, paddingBottom: 4 }}
          >
            <Text style={{ color: t.mutedForeground, fontSize: 12 }}>
              {queueExpanded() ? "Show fewer" : `Show all ${queue().length} queued`}
            </Text>
          </View>
        </If>
      </View>
    </If>
  );
}

function isEditingQueueRow(row: QueuedPrompt): boolean {
  const editing = editingQueueRow();
  return editing !== null && editing.kind === row.kind && editing.index === row.index;
}

function QueuedRunRow(props: { row: QueuedPrompt }) {
  return (
    <View
      testID={`queued-row-${props.row.kind}-${props.row.index}`}
      class="flex-col items-end"
      style={{ flexDirection: "column", alignItems: "flex-end", gap: 4, maxWidth: "80%" }}
    >
      <View
        class="w-full flex-col"
        style={{
          width: "100%",
          flexDirection: "column",
          borderWidth: 1,
          borderStyle: "dashed",
          borderColor: isEditingQueueRow(props.row) ? withAlpha(t.primary, 0.6) : withAlpha(t.mutedForeground, 0.4),
          borderRadius: 16,
          paddingHorizontal: 12,
          paddingVertical: 8,
        }}
      >
        <Text
          style={{
            color: isEditingQueueRow(props.row) ? t.foreground : t.mutedForeground,
            fontSize: 14,
            lineHeight: 20,
          }}
        >
          {props.row.text}
        </Text>
      </View>
      <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 2, paddingRight: 4 }}>
        <Text style={{ color: t.secondaryLabel, fontSize: 11, paddingHorizontal: 4 }}>
          {props.row.kind === "steering" ? "This turn" : "After it"}
        </Text>
        <If when={isEditingQueueRow(props.row)}>
          <Text style={{ color: t.mutedForeground, fontSize: 12, paddingHorizontal: 4 }}>Editing in the composer</Text>
          <QueueAction label="Cancel" onPress={cancelQueueEdit} />
        </If>
        <If when={!isEditingQueueRow(props.row)}>
          <QueueAction icon={arrowUpIcon} label="Send now" onPress={() => sendQueuedNow(props.row)} disabled={() => queueBusy()} />
          <QueueAction
            icon={pencilIcon}
            accessibilityLabel="Edit queued message"
            onPress={() => beginQueueEdit(props.row)}
            disabled={() => queueBusy() || editingQueueRow() !== null}
          />
          <QueueAction icon={xIcon} accessibilityLabel="Remove from queue" onPress={() => removeQueued(props.row)} disabled={() => queueBusy()} />
        </If>
      </View>
    </View>
  );
}

/** A row action of T3 Code's queue: `size="xs"` ghost, or `icon-xs` without a label. */
function QueueAction(props: {
  icon?: ImageAsset;
  label?: string;
  accessibilityLabel?: string;
  onPress: () => void;
  /** Read where it is used: a component's body runs once, so a value held here
   * would never dim or brighten again. */
  disabled?: () => boolean;
}) {
  const tint = () => (props.disabled?.() === true ? t.secondaryLabel : t.mutedForeground);
  return (
    <View
      onPress={props.onPress}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      class="flex-row items-center"
      hoverStyle={{ backgroundColor: t.accent }}
      style={{
        height: 24,
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: props.label === undefined ? 5 : 7,
        borderRadius: 6,
      }}
    >
      <If when={props.icon !== undefined}>
        <Image src={props.icon!} style={{ width: 12, height: 12, tintColor: tint() }} />
      </If>
      <If when={props.label !== undefined}>
        <Text style={{ color: tint(), fontSize: 12 }}>{props.label}</Text>
      </If>
    </View>
  );
}

/** One image the draft holds: its preview, and the button that takes it out. T3
 * Code's attachment chip, at the 56pt a thumbnail needs to be worth looking at. */
function DraftImage(props: { image: () => ComposerImage }) {
  const hovered = signal(false);
  return (
    <View
      testID={`draft-image-${props.image().id}`}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      style={{ position: "relative", width: 56, height: 56 }}
    >
      <Image
        src={props.image().preview}
        style={{ width: 56, height: 56, borderRadius: 10, backgroundColor: t.muted }}
      />
      <View
        testID={`draft-image-remove-${props.image().id}`}
        accessibilityLabel="Remove image"
        onPress={() => removeDraftImage(props.image().id)}
        /* A chip over an image keeps a dark fill in both appearances: it sits on
         * the picture, not on a themed surface. */
        hoverStyle={{ backgroundColor: "rgba(0,0,0,0.88)" }}
        style={{
          position: "absolute",
          top: 3,
          right: 3,
          width: 18,
          height: 18,
          borderRadius: 9,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "rgba(0,0,0,0.62)",
          opacity: hovered() ? 1 : 0,
          transitionProperty: "opacity",
          transitionDuration: 120,
        }}
      >
        <Image src={xIcon} style={{ width: 9, height: 9, tintColor: "#ededee" }} />
      </View>
    </View>
  );
}

function Composer() {
  const ready = () => connection() === "ready";
  const running = () => busy();
  const hasDraft = () => draft().trim() !== "";
  /* What the draft says about itself: a paste it refused, or a prompt over Pi's
   * limit. One line, because either one is the reason a send would be lost. */
  const notice = () => draftImageError() ?? tooLong();
  /* T3 Code: Stop while the composer holds text stays a send button, so a steer
   * is one click away; only an empty composer shows the red stop. */
  const showStop = () => running() && !hasDraft();
  const mode = () => resolveDispatchMode({ running: running(), alternateModifier: alternateModifier() });
  const tooLong = () => promptLengthError(draft());

  return (
    <View class="w-full" style={{ width: "100%" }}>
      <If when={pendingDialog() !== null}>
        <RuntimeDialogCard question={pendingDialog()!} />
      </If>
      <If when={setupCardVisible()}>
        <WorktreeSetupCard />
      </If>
      <View
        testID="composer-card"
        class="w-full flex-col overflow-hidden"
        style={{
          width: "100%",
          borderRadius: 16,
          borderWidth: 1,
          borderColor: t.border,
          backgroundColor: t.card,
          backdropFilter: "blur(16px) saturate(1.08)",
          boxShadow: [
            { x: 0, y: 14, blur: 32, spread: -18, color: t.shadow },
            { x: 0, y: 1, blur: 0, color: t.glint, inset: true },
          ],
        }}
      >
        <View class="w-full" style={{ width: "100%", paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 }}>
          <If when={draftImages().length > 0}>
            <View
              testID="composer-images"
              style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingBottom: 10 }}
            >
              <Each of={draftImages()} key={(image) => image.id}>
                {(image) => <DraftImage image={image} />}
              </Each>
            </View>
          </If>
          <Input
            testID="composer-input"
            readonly={projectActionBusy() || permissionsMenu() === "composer"}
            value={draft()}
            onChange={(event) => {
              draft.set(event.value);
              historyIndex.set(null);
            }}
            onPaste={(event) => admitDraftImages(event.files)}
            onSubmit={() => dispatchPrompt(false)}
            placeholder="Ask anything. @ files, $ skills, / commands"
            multiline
            submitBehavior="submit"
            autoFocus
            style={{
              width: "100%",
              minHeight: MIN_EDITOR_HEIGHT,
              maxHeight: MAX_EDITOR_HEIGHT,
              padding: 4,
              color: t.foreground,
              placeholderColor: t.placeholder,
              caretColor: t.primary,
              fontSize: 14,
              lineHeight: EDITOR_LINE_HEIGHT,
              backgroundColor: "transparent",
              borderWidth: 0,
            }}
          />
          <If when={notice() !== null}>
            <Text testID="composer-notice" style={{ color: t.error, fontSize: 12, paddingHorizontal: 12, paddingBottom: 8 }}>{notice()}</Text>
          </If>
        </View>

        <View class="flex-row items-center w-full" style={{ flexDirection: "row", alignItems: "center", width: "100%", paddingHorizontal: 8, paddingBottom: 8 }}>
          <View
            testID="composer-attach"
            onPress={pickDraftImages}
            accessibilityLabel="Attach images"
            class="items-center justify-center"
            hoverStyle={{ backgroundColor: t.accent }}
            activeStyle={{ backgroundColor: t.accent }}
            style={{ width: 28, height: 28, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 8, marginRight: 8 }}
          >
            <Image src={paperclipIcon} style={{ width: 16, height: 16, tintColor: t.mutedForeground, transform: "translateY(1px)" }} />
          </View>

          <If when={!ready()}>
            <Text style={{ color: connection() === "disconnected" ? t.error : t.mutedForeground, fontSize: 12, marginRight: 8 }}>
              {connection() === "disconnected" ? "Environment unavailable" : "Connecting to Nexo…"}
            </Text>
          </If>

          <View class="flex-1 flex-row items-center justify-end" style={{ flexDirection: "row", alignItems: "center", flex: 1, minWidth: 0, justifyContent: "flex-end", gap: 2 }}>
            <ComposerControl
              testID="model-control"
              ref={(node) => {
                setModelControl(node);
              }}
              onPress={openModelPicker}
              onHoverChange={(hovered) => modelControlHover.set(hovered)}
              label={currentShell()?.model?.name ?? "Choose model"}
              suffix={
                <ModelEffort
                  level={currentShell()?.thinkingLevel ?? null}
                  bright={modelMenuOpen() || modelControlHover()}
                />
              }
              icon={<PiMark size={16} />}
              maxWidth={224}
            />
            {/* T3 Code shows this chip only while the thread's mode differs from
             * the default: the presence of the chip is the signal that this thread
             * is not running Full access. It opens the same selector the picker's
             * footer does. */}
            <If when={permissionMode() !== defaultPermissionMode}>
              <ComposerControl
                testID="permissions-control"
                ref={(node) => {
                  setPermissionControl(node);
                }}
                accessibilityLabel={`Permissions: ${permissionOption(permissionMode()).label}`}
                onPress={openPermissionSelector}
                label={permissionOption(permissionMode()).label}
                icon={
                  <Image
                    src={permissionOption(permissionMode()).icon}
                    style={{ width: 12, height: 12, tintColor: t.mutedForeground }}
                  />
                }
                small
              />
            </If>
          </View>

          <If when={showStop()}>
            <View
              testID="composer-stop"
              onPress={stopRun}
              accessibilityLabel="Stop generation"
              class="items-center justify-center"
              hoverStyle={{ backgroundColor: t.error }}
              style={{
                width: 32,
                height: 32,
                flexShrink: 0,
                marginLeft: 8,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 16,
                backgroundColor: t.error,
                boxShadow: [
                  { x: 0, y: 1, blur: 2, color: withAlpha(t.error, 0.24) },
                  { x: 0, y: 1, blur: 0, color: t.glint, inset: true },
                ],
              }}
            >
              <Image src={stopIcon} style={{ width: 12, height: 12, tintColor: t.primaryForeground }} />
            </View>
          </If>
          <If when={!showStop()}>
            <View
              testID="composer-send"
              disabled={projectActionBusy()}
              onPress={() => dispatchPrompt(alternateModifier())}
              onPressDown={(event) => alternateModifier.set(event.modifiers.platform || event.modifiers.control)}
              onPressUp={() => alternateModifier.set(false)}
              accessibilityLabel={running() ? (mode() === "queue" ? "Queue message" : "Steer message") : "Submit message"}
              class="items-center justify-center"
              hoverStyle={{ backgroundColor: ready() && hasDraft() ? withAlpha(t.primary, 0.9) : t.muted, transform: "scale(1.05)" }}
              style={{
                width: 32,
                height: 32,
                flexShrink: 0,
                marginLeft: 8,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 16,
                backgroundColor: ready() && hasDraft() ? t.primary : t.muted,
                transitionProperty: "background-color, transform",
                transitionDuration: 150,
                boxShadow: [
                  { x: 0, y: 1, blur: 2, color: ready() && hasDraft() ? withAlpha(t.primary, 0.24) : "transparent" },
                  { x: 0, y: 1, blur: 0, color: t.glint, inset: true },
                ],
              }}
            >
              <Image
                src={running() ? (mode() === "queue" ? listPlusIcon : cornerUpRightIcon) : arrowUpIcon}
                style={{ width: running() ? 16 : 14, height: running() ? 16 : 14, tintColor: ready() && hasDraft() ? t.primaryForeground : t.mutedForeground }}
              />
            </View>
          </If>
        </View>
      </View>

      {/* T3 Code's context strip: the workspace the next turn runs in, then the
          project and the branch it is on. */}
      <View
        class="flex-row items-center w-full"
        style={{ flexDirection: "row", alignItems: "center", width: "100%", paddingHorizontal: 8, paddingTop: 8, gap: 8 }}
      >
        <WorkspaceControl />
        <Text style={{ color: t.secondaryLabel, fontSize: 12 }}>
          {projectDirectory().split(/[\\/]/).pop() || "Workspace"}
        </Text>
        <If when={currentShell() !== null && (currentShell()!.branch !== null || currentShell()!.worktreePath !== null)}>
          <Text style={{ color: t.mutedForeground, fontSize: 12 }}>
            {`· ${currentShell()!.branch ?? formatWorktreePathForDisplay(currentShell()!.worktreePath!)}`}
          </Text>
        </If>
      </View>
      <If when={workspaceMenuOpen()}>
        <WorkspaceMenu />
      </If>
    </View>
  );
}

/**
 * T3 Code's workspace control: what the next turn runs in. A thread already in a
 * checkout is locked to it, so the row goes quiet text rather than a menu.
 *
 * Every value is read where it is used: a component's body runs once, so a value
 * held in a local there would never change again.
 */
function WorkspaceControl() {
  const worktreePath = () => currentShell()?.worktreePath ?? null;
  const preparing = () => {
    const snapshot = setup();
    return snapshot !== null && snapshot.phase === "running";
  };
  const effective = () =>
    resolveEffectiveEnvMode({
      worktreePath: worktreePath(),
      draftEnvMode: draftEnvMode(),
      preparingWorktree: preparing(),
    });
  const label = () =>
    worktreePath() !== null
      ? resolveLockedWorkspaceLabel(worktreePath(), effective())
      : effective() === "worktree"
        ? resolveEnvModeLabel("worktree")
        : resolveCurrentWorkspaceLabel(null);
  const interactive = () => isGitRepo() && worktreePath() === null;
  const tint = () => (worktreePath() !== null ? t.secondaryLabel : t.mutedForeground);
  return (
    <View
      onPress={() => {
        if (!interactive()) return;
        workspaceMenuOpen.set(!workspaceMenuOpen());
      }}
      accessibilityLabel="Choose workspace"
      hoverStyle={{ backgroundColor: interactive() ? t.accent : "transparent" }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 6,
        paddingVertical: 4,
        borderRadius: 6,
        flexShrink: 0,
      }}
    >
      <Image
        src={worktreePath() !== null ? folderGitIcon : effective() === "worktree" ? folderGit2Icon : folderIcon}
        style={{ width: 12, height: 12, tintColor: tint(), flexShrink: 0 }}
      />
      <Text style={{ color: tint(), fontSize: 12 }}>{label()}</Text>
    </View>
  );
}

/** The workspace menu: T3 Code's `Workspace` group, plus where a checkout starts from. */
function WorkspaceMenu() {
  const shells = allShells();
  const shell = currentShell();
  const current = shell?.worktreePath ?? null;
  const previous = resolvePreviousWorktreeSeed(shells, current);
  const chosen = () => (draftEnvMode() === "worktree" ? "✓" : undefined);
  const localChosen = () => (draftEnvMode() === "local" ? "✓" : undefined);
  return (
    <View
      class="absolute z-20 rounded-2xl border border-border bg-card p-2"
      style={{ position: "absolute", left: 8, bottom: 34, zIndex: 20, width: 300, borderRadius: 16, borderWidth: 1, borderColor: t.border, backgroundColor: t.card, padding: 8 }}
    >
      <Text style={{ color: t.secondaryLabel, fontSize: 11, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6 }}>WORKSPACE</Text>
      <MenuRow
        iconSrc={folderIcon}
        iconTint={t.mutedForeground}
        title={resolveCurrentWorkspaceLabel(null)}
        trailing={localChosen()}
        onPress={() => {
          draftEnvMode.set("local");
          workspaceMenuOpen.set(false);
        }}
      />
      <MenuRow
        iconSrc={folderGit2Icon}
        iconTint={t.mutedForeground}
        title={resolveEnvModeLabel("worktree")}
        trailing={chosen()}
        onPress={() => {
          draftEnvMode.set("worktree");
          workspaceMenuOpen.set(false);
        }}
      />
      <If when={previous !== null}>
        <MenuRow
          iconSrc={folderGitIcon}
          iconTint={t.mutedForeground}
          title={resolvePreviousWorktreeLabel(previous!)}
          onPress={() => {
            workspaceMenuOpen.set(false);
            usePreviousWorktree();
          }}
        />
      </If>
      <View style={{ height: 1, backgroundColor: t.border, marginVertical: 8 }} />
      <MenuRow
        icon="↻"
        title="Start from the remote tip"
        trailing={startFromOrigin() ? "on" : "off"}
        onPress={() => startFromOrigin.set(!startFromOrigin())}
      />
      <If when={current !== null}>
        <MenuRow
          icon={"✕"}
          title={`Remove ${formatWorktreePathForDisplay(current!)}`}
          onPress={() => {
            workspaceMenuOpen.set(false);
            removeActiveWorktree();
          }}
        />
      </If>
    </View>
  );
}

/**
 * A finished card is a record of what happened, not a fixture above the composer:
 * it leaves once read, a failure lingering longer. Timed off the app's own tick
 * rather than a timer, so it cannot outlive the window that showed it. It belongs
 * to the thread that started it, so it does not follow that thread's composer.
 */
function setupCardVisible(): boolean {
  const snapshot = setup();
  if (snapshot === null || snapshot.threadId !== activeThreadId()) return false;
  if (snapshot.phase === "running") return true;
  const endedAt = snapshot.endedAtMs ?? snapshot.startedAtMs;
  return endedAt + (snapshot.phase === "done" ? 6_000 : 15_000) > now();
}

/**
 * T3 Code's setup card: the stages of a worktree being created, with the whole
 * snapshot the native layer publishes rather than a tally of steps.
 */
/** So a card whose snapshot has already been cleared still renders empty rows
 * rather than reading through a null. */
const EMPTY_SETUP: SetupSnapshot = {
  threadId: "",
  phase: "done",
  startedAtMs: 0,
  endedAtMs: 0,
  branch: null,
  baseRef: null,
  worktreePath: null,
  stages: [],
  error: null,
  sequence: 0,
};

/* Pi's own question, drawn from the runtime row.
 *
 * Pi blocks the turn until something answers: a `confirm` wants yes or no, a
 * `select` one of its options, an `input` or `editor` some text. Nothing here
 * decides anything — the answer goes to the daemon, which writes it to the process
 * that asked and clears the row. The card is therefore only ever as current as the
 * row: a question answered in another window, or resolved by Pi's own timeout,
 * disappears from here with it.
 *
 * Pi's deadline is shown rather than raced. When it passes, Pi decides on its own
 * and the daemon refuses a late answer, so the card says what is about to happen.
 */
function RuntimeDialogCard(props: { question: PendingRuntimeRequest }) {
  const question = () => props.question;
  /* Read where used: the body runs once, and the question changes per ask. */
  const typed = () =>
    dialogAnswerFor() === question().id ? dialogAnswer() : (question().prefill ?? "");
  const setTyped = (value: string) => {
    dialogAnswerFor.set(question().id);
    dialogAnswer.set(value);
  };
  const leftMs = () => {
    const expiresAt = question().expiresAt;
    if (expiresAt === null) return Number.NaN;
    const expires = Date.parse(expiresAt);
    return Number.isFinite(expires) ? expires - now() : Number.NaN;
  };
  const needsText = () => question().kind === "input" || question().kind === "editor";
  return (
    <View
      testID="runtime-dialog"
      class="w-full flex-col rounded-2xl border"
      style={{
        width: "100%",
        marginBottom: 10,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: withAlpha(t.primary, 0.35),
        backgroundColor: t.card,
        paddingHorizontal: 14,
        paddingTop: 10,
        paddingBottom: 10,
      }}
    >
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: t.foreground, fontSize: 13, fontWeight: "500" }}>
          {question().title ?? "Pi is asking"}
        </Text>
        <If when={Number.isFinite(leftMs())}>
          <Text style={{ color: t.secondaryLabel, fontSize: 12 }}>{`answering itself in ${Math.max(0, Math.ceil(leftMs() / 1000))}s`}</Text>
        </If>
      </View>
      <If when={question().message !== null}>
        <Text style={{ color: t.mutedForeground, fontSize: 13, lineHeight: 19, paddingTop: 4 }}>{question().message}</Text>
      </If>
      <If when={needsText()}>
        <Input
          testID="runtime-dialog-answer"
          value={typed()}
          onChange={(event) => setTyped(event.value)}
          onSubmit={() => answerDialog({ value: typed() })}
          placeholder={question().placeholder ?? ""}
          multiline={question().kind === "editor"}
          submitBehavior="submit"
          style={{
            width: "100%",
            minHeight: question().kind === "editor" ? 72 : 30,
            marginTop: 8,
            marginBottom: 4,
            color: t.foreground,
            caretColor: t.primary,
            fontSize: 14,
            lineHeight: 20,
            backgroundColor: "transparent",
            borderWidth: 0,
            padding: 0,
          }}
        />
      </If>
      <View class="flex-col" style={{ paddingTop: 6, gap: 4 }}>
        <Each of={question().options} key={(option) => option}>
          {(option) => (
            <DialogAction
              label={option()}
              primary
              disabled={() => dialogBusy()}
              onPress={() => answerDialog({ value: option() })}
            />
          )}
        </Each>
      </View>
      <View class="flex-row items-center justify-end" style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6, paddingTop: 8 }}>
        <DialogAction label="Cancel" disabled={() => dialogBusy()} onPress={() => answerDialog({ cancelled: true })} />
        <If when={question().kind === "confirm"}>
          <DialogAction label="Confirm" primary disabled={() => dialogBusy()} onPress={() => answerDialog({ confirmed: true })} />
        </If>
        <If when={needsText()}>
          <DialogAction label="Answer" primary disabled={() => dialogBusy()} onPress={() => answerDialog({ value: typed() })} />
        </If>
      </View>
    </View>
  );
}

/** One answer to a question: a ghost, or the filled one for the answer the
 * question is really asking for. `destructive` fills it in the colour this app
 * already uses for something that went wrong, so an ending reads as the damage it
 * does rather than as a routine confirmation. */
function DialogAction(props: {
  label: string;
  primary?: boolean;
  destructive?: boolean;
  disabled: () => boolean;
  onPress: () => void;
  /** Defaults to the runtime dialog's own, which is what most of these answer. */
  testID?: string;
}) {
  const off = () => props.disabled();
  const fill = () => (props.destructive ? t.destructive : t.primary);
  return (
    <View
      testID={props.testID ?? `runtime-dialog-${props.label.toLowerCase()}`}
      onPress={props.onPress}
      accessibilityLabel={props.label}
      class="flex-row items-center"
      hoverStyle={{ backgroundColor: props.primary ? (props.destructive ? withAlpha(t.destructive, 0.9) : withAlpha(t.primary, 0.9)) : t.accent }}
      style={{
        height: 28,
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 10,
        borderRadius: 8,
        backgroundColor: props.primary && !off() ? fill() : "transparent",
        borderWidth: props.primary ? 0 : 1,
        borderColor: t.border,
      }}
    >
      <Text style={{ color: off() ? t.secondaryLabel : props.primary ? t.primaryForeground : t.mutedForeground, fontSize: 13 }}>
        {props.label}
      </Text>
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
        backdropStyle={{ backgroundColor: t.scrim }}
        onOpenChange={(event) => { if (!event.open) deletingThread.set(null); }}
        style={{ position: "absolute", top: Math.max(80, windowSize().height * 0.22), alignSelf: "center", width: 430, maxWidth: "92%", borderRadius: 16, borderWidth: 1, borderColor: t.border, backgroundColor: t.popover, padding: 18, gap: 9 }}
      >
        <Text testID="delete-thread-title" style={{ color: t.foreground, fontSize: 15, lineHeight: 21 }}>
          {`Delete "${shell()?.title ?? ""}"?`}
        </Text>
        <Text testID="delete-thread-detail" style={{ color: t.mutedForeground, fontSize: 13, lineHeight: 19 }}>
          This ends the thread and clears its whole conversation. There is no undo.
        </Text>
        <If when={shell()?.worktreePath !== null && shell()?.worktreePath !== undefined}>
          <Text style={{ color: t.secondaryLabel, fontSize: 12, lineHeight: 18 }}>
            Its checkout stays on disk; remove it from the workspace when you want it gone.
          </Text>
        </If>
        <View class="flex-row items-center justify-end" style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6, paddingTop: 6 }}>
          <DialogAction testID="delete-thread-cancel" label="Cancel" disabled={() => false} onPress={() => deletingThread.set(null)} />
          <DialogAction
            testID="delete-thread-delete"
            label="Delete"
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

function WorktreeSetupCard() {
  /* Read where used: the body runs once, and the snapshot changes per stage. */
  const row = () => setup() ?? EMPTY_SETUP;
  const headerColor = () => (row().phase === "failed" ? t.error : t.mutedForeground);
  const elapsed = () => `${Math.max(0, Math.round(((row().endedAtMs ?? now()) - row().startedAtMs) / 1000))}s`;
  return (
    <View
      testID="worktree-setup"
      class="w-full flex-col rounded-2xl border border-border bg-card"
      style={{
        width: "100%",
        marginBottom: 10,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: t.border,
        backgroundColor: t.card,
        paddingHorizontal: 14,
        paddingTop: 10,
        paddingBottom: 12,
      }}
    >
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: headerColor(), fontSize: 13 }}>{setupHeaderLabel(row())}</Text>
        <Text style={{ color: t.secondaryLabel, fontSize: 12 }}>{elapsed()}</Text>
      </View>
      <If when={row().branch !== null}>
        <Text style={{ color: t.secondaryLabel, fontSize: 12, paddingTop: 2 }}>
          {`${row().branch}${row().baseRef !== null ? ` ← ${row().baseRef}` : ""}`}
        </Text>
      </If>
      <View class="flex-col" style={{ paddingTop: 8, gap: 4 }}>
        <Each of={row().stages} key={(stage) => stage.id}>
          {(stage) => <SetupStageRow stage={stage} />}
        </Each>
      </View>
      <If when={row().error !== null}>
        <Text style={{ color: t.error, fontSize: 12, paddingTop: 6 }}>{row().error}</Text>
      </If>
      <If when={row().phase !== "running" && row().worktreePath !== null}>
        <Text style={{ color: t.secondaryLabel, fontSize: 12, paddingTop: 6 }}>
          {formatWorktreePathForDisplay(row().worktreePath!)}
        </Text>
      </If>
    </View>
  );
}

function SetupStageRow(props: { stage: () => SetupStage }) {
  const stage = () => props.stage();
  const glyph = () => {
    switch (stage().status) {
      case "done":
        return "✓";
      case "failed":
        return "✕";
      case "warning":
        return "!";
      case "skipped":
        return "–";
      case "pending":
        return "○";
      case "running":
        return "";
    }
  };
  const color = () =>
    stage().status === "failed"
      ? t.error
      : stage().status === "warning"
        ? t.warning
        : stage().status === "pending"
          ? t.secondaryLabel
          : t.mutedForeground;
  return (
    <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <If when={stage().status === "running"}>
        <WorkingSpinner size={12} tint={t.update} />
      </If>
      <If when={stage().status !== "running"}>
        <Text style={{ color: color(), fontSize: 12, width: 12, textAlign: "center" }}>{glyph()}</Text>
      </If>
      <Text style={{ color: color(), fontSize: 12 }}>{setupStageLabel(stage().id)}</Text>
      <If when={stage().detail !== null}>
        <Text style={{ color: t.secondaryLabel, fontSize: 11, numberOfLines: 1 }}>{stage().detail}</Text>
      </If>
    </View>
  );
}

/** A footer control of T3 Code's composer: `ComposerControl`, sm and xs. */
function ComposerControl(props: {
  label: string;
  icon: JSX.Element;
  onPress: () => void;
  /** T3 Code's `triggerSuffix`: what the control shows after its label. */
  suffix?: JSX.Element;
  /** The pointer entering and leaving the control, for a suffix that follows it. */
  onHoverChange?: (hovered: boolean) => void;
  small?: boolean;
  maxWidth?: number;
  /** The view, for a popover that is placed against it. */
  ref?: (node: ViewRef) => void;
  testID?: string;
  /** What the control is called when its own label is not enough: the permissions
   * chip reads as `Permissions: Supervised`, not just "Supervised". */
  accessibilityLabel?: string;
}) {
  const height = 28;
  const hover = props.onHoverChange;
  return (
    <View
      ref={props.ref}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onPress={props.onPress}
      onMouseEnter={hover === undefined ? undefined : () => hover(true)}
      onMouseLeave={hover === undefined ? undefined : () => hover(false)}
      class="flex-row items-center justify-center"
      hoverStyle={{ backgroundColor: t.accent }}
      activeStyle={{ backgroundColor: t.accent }}
      style={{
        height,
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        paddingHorizontal: props.small ? 7 : 8,
        borderRadius: 8,
      }}
    >
      {props.icon}
      <Text
        style={{
          color: props.small ? t.mutedForeground : withAlpha(t.foreground, 0.8),
          fontSize: props.small ? 12 : 14,
          maxWidth: props.maxWidth ?? 224,
          overflow: "hidden",
          textOverflow: "ellipsis",
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
      {props.suffix ?? null}
    </View>
  );
}

function MenuRow(props: {
  icon?: string;
  iconSrc?: ImageAsset;
  /** Set for a monochrome asset; the Pi mark keeps its own colours. */
  iconTint?: string;
  title: string;
  trailing?: string;
  onPress: () => void;
}) {
  return (
    <View onPress={props.onPress} class="flex-row items-center gap-3 rounded-xl px-3 py-3 active:bg-accent" style={{ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 12 }}>
      <If when={props.iconSrc === undefined}>
        <Text style={{ color: t.iconMuted, fontSize: 17, width: 18 }}>{props.icon}</Text>
      </If>
      <If when={props.iconSrc !== undefined}>
        <View style={{ width: 18, alignItems: "center" }}>
          <PiMark size={16} src={props.iconSrc} tint={props.iconTint} />
        </View>
      </If>
      <Text style={{ color: t.foreground, fontSize: 15, flex: 1 }}>{props.title}</Text>
      {props.trailing ? <Text style={{ color: t.mutedForeground, fontSize: 14 }}>{props.trailing}</Text> : null}
    </View>
  );
}

function SectionHeader(props: { label: string; count: number; expanded?: boolean; onToggle?: () => void }) {
  return (
    <View
      testID={`sidebar-section-${props.label.toLowerCase()}`}
      onPress={props.onToggle}
      class="flex-row items-center justify-between active:bg-accent"
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 10,
        paddingTop: 14,
        paddingBottom: 6,
        borderRadius: 8,
      }}
    >
      <Text style={{ color: t.secondaryLabel, fontSize: 11, fontWeight: "700", letterSpacing: 0.6 }}>{props.label}</Text>
      <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={{ color: t.secondaryLabel, fontSize: 11 }}>{props.count}</Text>
        <If when={props.onToggle !== undefined}>
          <Text style={{ color: t.secondaryLabel, fontSize: 11 }}>{props.expanded ? "⌄" : "›"}</Text>
        </If>
      </View>
    </View>
  );
}

/** The row's surface and reveal, as T3 Code's `SidebarThreadRow` has them in its
 * card shape: `sidebar-row-hover` and `sidebar-row-active` are white at 8% and 11%
 * over black, its `secondary-label` is what the project, the branch and the time are
 * written in, and a revealed control fades in over 120ms. */
const ROW_REVEAL_MS = 120;

/** T3 Code's `text-foreground/75`: a settled row's title, unlit until the pointer
 * comes to it (`group-hover:` in the row). */

/** A run in flight, in the blue this app already gives it (`WorkingRow`), and the
 * indigo T3 Code gives a thread blocked on the person. */

/** T3 Code's card row (`SidebarThreadRow`, variant `card`): the project and the
 * row's state on the top line, the title under it, the branch or the run's status
 * last.
 *
 * The pointer does what it does in T3 Code: it lifts the surface, brings a settled
 * row's title back to full strength, turns a pin into unpin, and takes the time's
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
  /** The run it has in flight, which leads the row instead of its time: T3 Code's
   * `topStatus`. Null when there is nothing going on. */
  const run = () => sidebarRunStatus(shell(), now());
  const runTint = () => {
    const tone = run()?.tone;
    if (tone === "working") return t.update;
    if (tone === "input") return t.updateForeground;
    return t.sidebarMutedForeground;
  };
  /** The mark beside the label of a run that is not working: a question when it is
   * blocked on the person, a clock while it waits. The working arc is the spinner. */
  const runIcon = () => (run()?.tone === "input" ? messageSquareIcon : clockIcon);
  /** One local write at a time, the same gate the row's menu is built with. */
  const canAct = () => environmentReady(shell().environmentId) && !pendingThreadActions().includes(shell().id);
  /** The row's own action holds the keyboard focus. The pointer gives it the slot by
   * hovering the row; a keyboard gives it the slot by reaching it, and the time has
   * to leave for it then too, or the two are drawn over each other. */
  const actionFocused = signal(false);
  const row = (
    <View
      testID={`sidebar-thread-${shell().id}`}
      accessibilityLabel={shell().title}
      onPress={() => { if (!editing()) openThread(shell().id); }}
      onContextMenu={(event) => openSidebarThreadMenu(shell().id, event.pagePosition)}
      class="group"
      style={{
        flexDirection: "column",
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 8,
        backgroundColor: selected() ? t.sidebarRowActive : "transparent",
        cursor: "pointer",
      }}
      /* The row on screen keeps its surface under the pointer; a hovered row does
       * not, so the two states stay apart. */
      hoverStyle={{ backgroundColor: selected() ? t.sidebarRowActive : t.sidebarRowHover }}
      focusVisibleStyle={{ boxShadow: [{ x: 0, y: 0, blur: 0, spread: 2, color: withAlpha(t.primary, 0.75), inset: true }] }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 20 }}>
        <ProjectMark name={projectName(shell().project)} size={14} />
        {/* T3 Code keeps the pin left of the status slot: the time gives its place
         * to a wider control under the pointer, and nothing before it moves. */}
        <If when={shell().pinnedAt !== null}>
          <View
            testID={`sidebar-thread-pin-${shell().id}`}
            accessibilityLabel="Unpin thread"
            tooltip="Unpin thread"
            disabled={!canAct()}
            onPress={() => changeThreadState(shell().id, "unpin")}
            class="group"
            style={{ position: "relative", width: 14, height: 14, alignItems: "center", justifyContent: "center", cursor: "pointer" }}
          >
            <Image
              src={pinIcon}
              class="group-hover:opacity-0"
              style={{ width: 12, height: 12, tintColor: t.updateForeground, transitionProperty: "opacity", transitionDuration: ROW_REVEAL_MS }}
            />
            <Image
              src={pinOffIcon}
              class="opacity-0 group-hover:opacity-100"
              style={{ position: "absolute", width: 12, height: 12, tintColor: t.updateForeground, transitionProperty: "opacity", transitionDuration: ROW_REVEAL_MS }}
            />
          </View>
        </If>
        <Text style={{ flex: 1, minWidth: 0, color: t.sidebarMutedForeground, fontSize: 12, numberOfLines: 1 }}>
          {projectName(shell().project)}
        </Text>
        <View style={{ position: "relative", height: 20, flexDirection: "row", alignItems: "center", justifyContent: "flex-end" }}>
          {/* The time, or the run it has in flight: T3 Code gives the row's state
           * this slot and the time only when there is nothing to report. */}
          <If when={run() === null}>
            <Text
              class="group-hover:opacity-0 group-focus-visible:opacity-0"
              style={{
                color: t.sidebarMutedForeground,
                fontSize: 12,
                transitionProperty: "opacity",
                transitionDuration: ROW_REVEAL_MS,
                ...(actionFocused() ? { opacity: 0 } : {}),
              }}
            >
              {relativeTime(lastActivityMs(shell()))}
            </Text>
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
                transitionDuration: ROW_REVEAL_MS,
                ...(actionFocused() ? { opacity: 0 } : {}),
              }}
            >
              <If when={run()?.tone === "working"}>
                <WorkingSpinner size={12} tint={t.update} />
              </If>
              <If when={run()?.tone !== "working"}>
                <Image src={runIcon()} style={{ width: 12, height: 12, tintColor: runTint() }} />
              </If>
              <Text style={{ color: runTint(), fontSize: 12, fontWeight: "500" }}>{run()?.label}</Text>
              <If when={run()?.startedAtMs !== null && run()?.tone !== "input"}>
                <Text style={{ color: t.sidebarMutedForeground, fontSize: 12 }}>
                  {formatWorkingDuration(now() - (run()?.startedAtMs ?? now()))}
                </Text>
              </If>
            </View>
          </If>
          <If when={!archived()}>
            <View
              testID={`sidebar-thread-action-${shell().id}`}
              accessibilityLabel={settled() ? "Un-settle thread" : "Settle thread"}
              tooltip={settled() ? "Un-settle thread" : "Settle thread"}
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
                transitionDuration: ROW_REVEAL_MS,
              }}
            >
              <Image
                src={settled() ? undoIcon : checkIcon}
                style={{ width: 13, height: 13, tintColor: t.mutedForeground }}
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
        <Text style={{ flex: 1, minWidth: 0, color: t.sidebarMutedForeground, fontSize: 12, numberOfLines: 1 }}>
          {shell().branch ?? shell().status}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
          {/* A local write in flight, not the run: the run is already the row's
           * top line, and one row does not need to say "busy" twice. */}
          <If when={pendingThreadActions().includes(shell().id)}>
            <WorkingSpinner testID={`sidebar-thread-busy-${shell().id}`} size={12} tint={t.update} />
          </If>
          <If when={shell().environmentId !== LOCAL_ENVIRONMENT}>
            <Image testID={`sidebar-thread-environment-${shell().id}`} src={serverIcon} accessibilityLabel={`On ${environmentLabel(shell().environmentId)}`}
              tooltip={environmentLabel(shell().environmentId)} style={{ width: 14, height: 14, tintColor: t.sidebarMutedForeground }} />
          </If>
          <PiMark size={13} />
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
    borderColor: t.border,
    backgroundColor: t.card,
    boxShadow: [
      { x: 0, y: 10, blur: 24, spread: -12, color: t.shadow },
      { x: 0, y: 1, blur: 0, color: t.glint, inset: true as const },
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
      <Text style={{ color: t.sidebarForeground, fontSize: 12, fontWeight: "500", lineHeight: 16, numberOfLines: 2 }}>
        {shell().title}
      </Text>
      <View style={{ flexDirection: "column", gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <ProjectMark name={projectName(shell().project)} size={12} />
          <Text style={{ flex: 1, minWidth: 0, color: t.sidebarMutedForeground, fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
            {projectName(shell().project)}
          </Text>
        </View>
        <View testID={`sidebar-thread-card-environment-${shell().id}`} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Image src={shell().environmentId === LOCAL_ENVIRONMENT ? monitorIcon : serverIcon} style={{ width: 12, height: 12, tintColor: t.sidebarMutedForeground }} />
          <Text style={{ flex: 1, minWidth: 0, color: t.sidebarMutedForeground, fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
            {environmentLabel(shell().environmentId)}
          </Text>
        </View>
        <If when={shell().branch !== null}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Image src={gitBranchIcon} style={{ width: 12, height: 12, tintColor: t.sidebarMutedForeground }} />
            <Text style={{ flex: 1, minWidth: 0, color: t.sidebarMutedForeground, fontSize: 12, numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
              {shell().branch ?? ""}
            </Text>
          </View>
        </If>
        <If when={model() !== null}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <PiMark size={12} />
            <Text style={{ flex: 1, minWidth: 0, color: t.sidebarMutedForeground, fontSize: 12, numberOfLines: 1 }}>
              {`${model() ?? ""}${shell().thinkingLevel === null ? "" : ` · ${thinkingLevelLabel(shell().thinkingLevel ?? "")}`}`}
            </Text>
          </View>
        </If>
      </View>
    </View>
  );
}

function IconGlyph(props: { src: ImageAsset; size?: number; tint?: string }) {
  return (
    <View class="h-8 w-8 shrink-0 items-center justify-center" style={{ width: 32, height: 32, flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
      <Image src={props.src} style={{ width: props.size ?? 17, height: props.size ?? 17, tintColor: props.tint ?? t.iconMuted }} />
    </View>
  );
}

/** Pi's colorful pixel mark (coral, blue, yellow): pi.dev/logo-auto.svg. */
function PiMark(props: { size: number; src?: ImageAsset; tint?: string }) {
  return (
    <Image
      src={props.src ?? piMark}
      style={{
        width: props.size,
        height: props.size,
        flexShrink: 0,
        /* The Pi mark carries its own colours; a monochrome icon asset has to be
         * told what colour to be, or its black stroke vanishes on a dark sheet. */
        ...(props.tint === undefined ? {} : { tintColor: props.tint }),
      }}
    />
  );
}

function IconButton(props: {
  src: ImageAsset;
  label: string;
  tint?: string;
  onPress: (event: PressEvent) => void;
  testID?: string;
  disabled?: boolean;
  /** The view, for a popover that is placed against it. */
  ref?: (node: ViewRef) => void;
}) {
  return (
    <View ref={props.ref} testID={props.testID} onPress={props.onPress} disabled={props.disabled} tooltip={props.label} accessibilityLabel={props.label} class="h-8 w-8 shrink-0 items-center justify-center rounded-lg active:bg-accent" style={{ width: 32, height: 32, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 8, opacity: props.disabled ? 0.4 : 1 }}>
      <Image src={props.src} style={{ width: 17, height: 17, tintColor: props.tint ?? t.iconMuted }} />
    </View>
  );
}

/* The window opens in the appearance the last one was left in. Reading it is one
 * storage read, and mounting after it is what keeps a light window from painting
 * itself dark for a frame; until it lands, `nsh.json` `"appearance"` is `system`,
 * which is what a launch with nothing kept should follow. */
void restoreThemeAppearance().finally(() => mount(App));
