/**
 * The composer: the draft, its images, the queue and the controls under it.
 */

import { cleanup, Clipboard, computed, createAnimatedValue, createMotion, Easing, effect, Image, keymap, LayoutAnimation, List, localeSettings, mount, Picker, signal, Scroll, Text, View, windowSize } from "nsh";
import type { ImageAsset, JSX, ListRef, PressEvent, ScrollRef, ViewRef } from "nsh";
import { Dialog, HoverCard, Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { currentWindow, isAvailable, Menu, titleBar } from "nsh/desktop";
import type { MenuItem } from "nsh/desktop";
import { Bootstrap } from "nexo/native";
import { DaemonCommands, DaemonFailure } from "./daemonCommands";
import type { HarnessCredential } from "./daemonCommands";
import { DEFAULT_PROJECT_ID } from "./protocol";
import type { AgentKind, AskQuestion, Project, PromptImage } from "./protocol";
import { promptWithTerminalContext } from "./terminalContext";
import { tokenRateLabel } from "./timeline";

import { startupProblem } from "./startupProblem";
import type { StartupProblem } from "./startupProblem";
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
} from "./environments";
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
  projectedJobs,
  projectedReportedOutput,
  projectedUsage,
  projectedMessages,
  projectedSetup,
  projectedShell,
  projectedStreaming,
  projectedThreadIds,
} from "./daemonProjection";
import { nextThreadAfterClose, selectProjectScope, sidebarThreads } from "./sidebar";
import { sidebarThreadMenu } from "./sidebarThreadMenu";
import { projectMark } from "./projectIdentity";
import { scopedProjectId } from "./environmentIdentity";
import { expandProjectScope, groupProjects, selectedProjectGroups } from "./projectGrouping";
import { ProjectRepositories } from "./projectRepositories";
import {
  readStoredSidebarWidth,
  resolveInitialSidebarWidth,
  resolveSidebarMaximumWidth,
  resolveSidebarMinimumWidth,
  storeSidebarWidth,
} from "./sidebarWidth";
import type { SidebarThreadAction } from "./sidebarThreadMenu";
import { SidebarThreadRename } from "./sidebarThreadRename";
import { AddProjectDialog } from "./addProjectDialog";
import { NewThreadDialog } from "./newThreadDialog";
import { agentMark } from "./agents";
import { completedDraft, completionToken } from "./composerCompletion";
import { cacheHitPercent, compactTokens, contextPercent, endStream, observeStream, pauseStream, streamedTokens, streamOutput, totalTokens } from "./composerStats";
import type { CompletionRow } from "./composerCompletion";
import { SidebarProjectPanel } from "./sidebarProjectPanel";
import { setLocale, t } from "nsh/i18n";
import { android, ios, mobile, pointerHover } from "./platform";
import { iosTheme, m3, restoreThemeAppearance, palette, withAlpha } from "./theme";
import { EASE, MOTION, duration } from "./motion";
import { appLanguage, restoreAppLanguage } from "./i18n";
import { ModelEffort, ModelPicker, beginModelPicker, focusModel } from "./modelPicker";
import {
  PermissionsMenuItems,
  PERMISSIONS_MENU_WIDTH,
  availableWorkModes,
  modeLabel,
  noteWorkModes,
  permissionsMenu,
  workModeOption,
  type PermissionMode,
} from "./permissions";
import { MarkdownBody, promptHasList } from "./markdownView";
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
} from "./settingsDialog";
import {
  clearThinkingLevels,
  noteAvailableModels,
  noteThinkingLevels,
  setCatalogFetching,
  thinkingLevelLabel,
} from "./modelCatalog";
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
} from "./sessionPreference";
import { activeThreadId, hasRunInFlight, setActiveThread, sidebarRunStatus } from "./threads";
import {
  dismissThreadNotification,
  quietThreadNotification,
  startThreadNotifications,
} from "./threadNotifications";
import type {
  ChatMessage,
  EnvironmentId,
  PendingRuntimeRequest,
  PromptIntent,
  ThreadShell,
  ToolCallRow,
} from "./threads";
import {
  MAX_PROMPT_CHARS,
  promptHistoryEntries,
  promptLengthError,
  resolveComposerAction,
  stepPromptHistory,
} from "./composer";
import {
  addPastedImages,
  MAX_DRAFT_IMAGES,
  promptImages,
  releaseImages,
} from "./promptImages";
import type { ComposerImage } from "./promptImages";
import type { ComposerFile } from "./promptFiles";
import { FileCard } from "./fileCard";
import {
  editQueued,
  followUpRows,
  pendingSteerRows,
  promoteQueued,
  QUEUE_VISIBLE_ROWS,
  requeueAfterEdit,
  withoutQueued,
  visibleQueueRows,
} from "./composerQueue";
import type { QueuedPrompt } from "./composerQueue";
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
} from "./workspace";
import type { EnvMode, SetupSnapshot, SetupStage } from "./workspace";
import piMark from "../assets/pi-mark.svg";
import nexoIcon from "../assets/nexo-icon.png";
import folderGit2Icon from "../assets/icons/folder-git-2.svg";
import folderGitIcon from "../assets/icons/folder-git.svg";
import folderIcon from "../assets/icons/folder.svg";
import activityIcon from "../assets/icons/activity.svg";
import arrowUpIcon from "../assets/icons/arrow-up.svg";
import arrowLeftIcon from "../assets/icons/arrow-left.svg";
import circleAlertIcon from "../assets/icons/circle-alert.svg";
import circleIcon from "../assets/icons/circle.svg";
import databaseIcon from "../assets/icons/database.svg";
import gaugeIcon from "../assets/icons/gauge.svg";
import minusIcon from "../assets/icons/minus.svg";
import arrowRightIcon from "../assets/icons/arrow-right.svg";
import calendarClockIcon from "../assets/icons/calendar-clock.svg";
import chartIcon from "../assets/icons/chart.svg";
import chevronDownIcon from "../assets/icons/chevron-down.svg";
import checkIcon from "../assets/icons/check.svg";
import clockIcon from "../assets/icons/clock.svg";
import composeIcon from "../assets/icons/compose.svg";
import copyIcon from "../assets/icons/copy.svg";
import cornerUpRightIcon from "../assets/icons/corner-up-right.svg";
import filterIcon from "../assets/icons/filter.svg";
import fileTextIcon from "../assets/icons/file-text.svg";
import folderPlusIcon from "../assets/icons/folder-plus.svg";
import gitBranchIcon from "../assets/icons/git-branch.svg";
import listPlusIcon from "../assets/icons/list-plus.svg";
import messageSquareIcon from "../assets/icons/message-square.svg";
import paperclipIcon from "../assets/icons/paperclip.svg";
import panelBottomIcon from "../assets/icons/panel-bottom.svg";
import panelRightIcon from "../assets/icons/panel-right.svg";
import pencilIcon from "../assets/icons/pencil.svg";
import pinIcon from "../assets/icons/pin.svg";
import pinOffIcon from "../assets/icons/pin-off.svg";
import undoIcon from "../assets/icons/undo-2.svg";
import redo2Icon from "../assets/icons/redo-2.svg";
import dshThinkIcon from "../assets/icons/dsh-think.svg";
import dshBrowseIcon from "../assets/icons/dsh-browse.svg";
import dshSearchIcon from "../assets/icons/dsh-search.svg";
import dshEditIcon from "../assets/icons/dsh-edit.svg";
import dshApiIcon from "../assets/icons/dsh-api.svg";
import dshSparkleIcon from "../assets/icons/dsh-sparkle.svg";
import dshChevronIcon from "../assets/icons/dsh-chevron-down.svg";
import refreshIcon from "../assets/icons/refresh.svg";
import searchIcon from "../assets/icons/search.svg";
import serverIcon from "../assets/icons/server.svg";
import monitorIcon from "../assets/icons/monitor.svg";
import settingsIcon from "../assets/icons/settings.svg";
import sidebarIcon from "../assets/icons/sidebar.svg";
import spinnerIcon from "../assets/icons/spinner.svg";
import squareMenuIcon from "../assets/icons/square-menu.svg";
import stopIcon from "../assets/icons/stop.svg";
import xIcon from "../assets/icons/x.svg";

import {
  setModelControl,
  EDITOR_LINE_HEIGHT,
  MAX_EDITOR_HEIGHT,
  MIN_EDITOR_HEIGHT,
  admitDraftImages,
  admitDraftFiles,
  allShells,
  alternateModifier,
  answerDialog,
  composerCompletionHidden,
  composerRows,
  connection,
  currentShell,
  dialogAnswer,
  dialogAnswerFor,
  dialogAskAnswers,
  dialogBusy,
  setDialogAskAnswer,
  dispatchPrompt,
  changeComposerDraft,
  composerModelName,
  submissionLocked,
  submissionPreparation,
  admitDroppedAttachments,
  draft,
  draftEnvMode,
  draftImageError,
  draftImages,
  draftFileError,
  draftFiles,
  draftTerminalContexts,
  draftTerminalContextText,
  writingInComposer,
  historyIndex,
  focusComposerRequest,
  isGitRepo,
  liveRow,
  composerThinkingLevel,
  modelControlHover,
  modelMenuOpen,
  now,
  openModelPicker,
  pendingDialog,
  pickDraftAttachments,
  projectActionBusy,
  pickWorkMode,
  refreshWorkModes,
  removeActiveWorktree,
  removeDraftImage,
  removeDraftFile,
  removeDraftTerminalContext,
  runInFlight,
  setup,
  startFromOrigin,
  stopRun,
  threadLoading,
  threadWorkMode,
  usePreviousWorktree,
  workspaceMenuOpen,
  activeEnvironmentId,
} from "./appModel";
import type { DialogAskDraft } from "./appModel";
import { DialogAction, Icon, Menu as PopupMenu, MenuItem as PopupMenuItem, MenuSeparator as PopupMenuSeparator, PiMark, WorkingSpinner, tip } from "./ui";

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

/** T3 Code caps an approval's detail at `max-h-40` and scrolls the rest, so the
 * question can never push its answers out of the composer. */
const RUNTIME_DIALOG_MESSAGE_MAX_HEIGHT = 160;
/** One question of an `ask` is shown at a time and the rest scroll inside this
 * bound, so a question with many described options still leaves the composer in
 * view rather than growing to the window's height. */
const RUNTIME_DIALOG_ASK_MAX_HEIGHT = 320;
/** The width from which a phone's or tablet's context strip has room to hold
 * the workspace, the centred readings and the permissions on one line, as the
 * desktop strip does. Below it (a portrait phone) the readings take a centred
 * line directly under the card, above that strip. */
const INLINE_STATS_MIN_WIDTH = 640;

/* The compact composer: with nothing attached and a draft that fits one line, a
 * phone or tablet draws the composer as one pill-height row instead of the card.
 * The row is the card's footer with the input laid over its middle: the attach
 * control, the agent's logo and the action keep their places and their views, so
 * growing past one line moves nothing and takes no focus away. */
const COMPACT_HEIGHT = ios ? 44 : 48;
const COMPACT_INSET = 4;
const COMPACT_GAP = 2;
const COMPACT_ATTACH = ios ? 44 : 40;
const COMPACT_MODEL = ios ? 44 : 40;
/** Android's compact picker is the full 40pt agent circle itself, unlike iOS's
 * 34pt circle inside a 44pt hit target, so its right side takes a small inset
 * from the action beside it. */
const COMPACT_MODEL_TRAILING = android ? 4 : 0;
const COMPACT_SEND = ios ? 44 : 40;
/** One line of the compact input's text, and so the input's own height there. */
const COMPACT_LINE_HEIGHT = ios ? 22 : EDITOR_LINE_HEIGHT;
/** Where the input's band starts and ends in the compact row: after the attach
 * control, and before the model's logo and the action. */
const COMPACT_INPUT_LEFT = COMPACT_INSET + COMPACT_ATTACH + COMPACT_GAP;
const COMPACT_INPUT_RIGHT =
  COMPACT_INSET + COMPACT_MODEL + COMPACT_MODEL_TRAILING + COMPACT_GAP + COMPACT_SEND + COMPACT_GAP;
/** A draft longer than this cannot fit one line at any phone's width, so it is
 * expanded without measuring it. */
const COMPACT_MEASURE_MAX_CHARS = 400;
/** The context ring's hole, cut out of its conic fill: the gradient's channels
 * are coverage, not paint. The stroke spans the outer 92% to 68% of the radius,
 * wide enough to read at the ring's 12pt size. */
const CONTEXT_RING_MASK = "radial-gradient(closest-side, transparent 68%, black 92%)";

/** One image the draft holds: its preview, and the button that takes it out. T3
 * Code's attachment chip, at the 56pt a thumbnail needs to be worth looking at. */
export function DraftImage(props: { image: () => ComposerImage }) {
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
        style={{ width: 56, height: 56, borderRadius: 10, backgroundColor: palette.muted }}
      />
      <View
        testID={`draft-image-remove-${props.image().id}`}
        accessibilityLabel={t("transcript.removeImage")}
        onPress={() => removeDraftImage(props.image().id)}
        /* A chip over an image keeps a dark fill in both appearances: it sits on
         * the picture, not on a themed surface — which is what `nsh.json` says by
         * giving `media-overlay` the same value in both. */
        hoverStyle={{ backgroundColor: palette.mediaOverlayHover }}
        style={{
          position: "absolute",
          top: 3,
          right: 3,
          width: 18,
          height: 18,
          borderRadius: 9,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: palette.mediaOverlay,
          opacity: !pointerHover || hovered() ? 1 : 0,
          transitionProperty: "opacity",
          transitionDuration: duration(MOTION.instant),
        }}
      >
        <Icon src={xIcon} size={9} tint={palette.mediaOverlayForeground} />
      </View>
    </View>
  );
}

export function DraftFile(props: { file: () => ComposerFile }) {
  return (
    <FileCard
      file={{ name: props.file().name, size: props.file().size, mimeType: props.file().type }}
      testID={`draft-file-${props.file().id}`}
      onRemove={() => removeDraftFile(props.file().id)}
    />
  );
}


/** One row of the completion list. The word it completes is read back from the
 * draft when the row is pressed: the list only exists while that word is being
 * typed, and the draft is what says where it starts. */
export function CompletionRowView(props: { row: () => CompletionRow }) {
  return (
    <View
      testID={`composer-${props.row().kind}-${props.row().id}`}
      accessibilityLabel={props.row().label}
      onPress={() => {
        const token = completionToken(draft());
        if (token === null) return;
        changeComposerDraft(completedDraft(draft(), token, props.row()));
        historyIndex.set(null);
      }}
      hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.06) }}
      style={{
        flexDirection: "row",
        alignItems: "baseline",
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 8,
      }}
    >
      <Text style={{ color: palette.foreground, fontSize: 13, fontFamily: "monospace" }}>
        {props.row().label}
      </Text>
      <If when={props.row().detail !== ""}>
        <Text
          style={{
            color: palette.mutedForeground,
            fontSize: 12,
            flex: 1,
            minWidth: 0,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.row().detail}
        </Text>
      </If>
    </View>
  );
}

/* DSH's composer readings: how fast the thread's agent generates, how much of
 * the prompt its provider served from cache, and how full the context is. They
 * sit below the composer card, centred: on the context strip's own line between
 * the workspace and the permissions wherever that strip has room for all three
 * (a desktop, a tablet, a phone in landscape), and on a line of their own under
 * the card on a portrait phone, whose strip has no room for them beside those two.
 * The reading is the thread's, not the composer draft's, so it belongs under the
 * input on every platform rather than in a banner above it.
 *
 * The speed is one slot: while a turn runs its responses' streamed estimate stays
 * there across tool steps, and once the turn ends the agent's reported sum takes
 * over where the agent reports one. Agents without per-response timing keep the
 * turn's estimate rather than letting the reading disappear when the stream ends.
 * The live one is timed over the streaming stretches of the run and counted from
 * its characters, so the reading marks it as an estimate; the settled one is the
 * agent's own numbers. A thread whose agent reports neither simply has no stats. */
function ComposerStats() {
  /* The window follows the turn: its first frame opens it, every frame grows it,
   * a tool gap pauses the clock without dropping the reading, and the run's end
   * closes it only so the next run opens a fresh window. It lives in the module
   * that measures, so the reading below only reports what it found.
   *
   * Leaving the thread ends its window — its clock stops where the screen left
   * it — while the reading the window showed stays on that thread for the next
   * visit. Another thread's stream has a window of its own and cannot replace it. */
  let followedThread: string | null = null;
  effect(() => {
    const threadId = activeThreadId();
    if (followedThread !== threadId) {
      if (followedThread !== null) endStream(followedThread, Date.now());
      followedThread = threadId;
    }
    if (threadId === null || threadLoading()) return;
    const live = liveRow();
    const inFlight = runInFlight();
    if (live === null) {
      if (inFlight) pauseStream(threadId, Date.now());
      else endStream(threadId, Date.now());
      return;
    }
    observeStream(threadId, live.runId, live.id, streamedTokens(live.parts), Date.now());
  });
  const estimatedRate = () => {
    const threadId = activeThreadId();
    if (threadId === null || threadLoading()) return null;
    /* Read the clock where the reading is used: the reading resamples at most
     * once a second, so the stats re-render on the tick, not on every delta. */
    const output = streamOutput(threadId, now());
    if (output === null) return null;
    const label = tokenRateLabel(output.tokens, output.elapsedMs);
    if (label === null) return null;
    return {
      kind: "live" as const,
      current: output.current,
      label: t("composer.liveRate", { rate: label }),
      tokens: Math.round(output.tokens),
      seconds: (output.elapsedMs / 1000).toFixed(1),
    };
  };
  const settledRate = () => {
    const threadId = activeThreadId();
    if (threadId === null || threadLoading()) return null;
    const reported = projectedReportedOutput(threadId);
    const label = tokenRateLabel(reported.tokens, reported.durationMs);
    if (label === null) return null;
    return {
      kind: "settled" as const,
      label,
      tokens: reported.tokens,
      seconds: (reported.durationMs / 1000).toFixed(1),
    };
  };
  const usageReport = () => {
    const threadId = activeThreadId();
    return threadId === null || threadLoading() ? null : projectedUsage(threadId);
  };
  const cacheHit = () => cacheHitPercent(usageReport());
  const tokenTotal = () => {
    const total = totalTokens(usageReport());
    return total === null ? null : t("composer.totalTokens", { tokens: compactTokens(total) });
  };
  const context = () => contextPercent(usageReport());
  /* While a turn runs, its own estimate holds the slot across response steps; a
   * reading carried over from the previous run waits until the new one speaks, so
   * a turn that reports timing keeps the reported sum in that brief warm-up. After
   * the turn the reported sum takes over where there is one, and the frozen
   * estimate stays where there is none. */
  const speed = () => {
    if (!runInFlight()) return settledRate() ?? estimatedRate();
    const estimate = estimatedRate();
    return estimate !== null && estimate.current ? estimate : settledRate() ?? estimate;
  };
  /* A draft has no task to read, so no reading is rendered rather than keeping
   * placeholder slots. The same rule hides a thread whose agent has not reported
   * any reading yet. ComposerStats itself stays mounted so the stream effect
   * still follows the turn as it changes. */
  const hasReading = () =>
    speed() !== null || tokenTotal() !== null || cacheHit() !== null || context() !== null;
  return (
    <If when={hasReading()}>
      <View
        testID="composer-stats"
        class="flex-row items-center justify-center"
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "center",
          columnGap: 12,
          rowGap: 2,
        }}
      >
        <If when={speed()}>
          {(reading) => (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
              <Icon src={gaugeIcon} size={13} tint={statsTint()} />
              <StatsReading
                testID={reading().kind === "live" ? "composer-stats-live" : "composer-stats-rate"}
                label={reading().label}
                tooltip={
                  reading().kind === "live"
                    ? t("composer.liveRateTooltip", { tokens: reading().tokens, seconds: reading().seconds })
                    : t("transcript.tokenRateTooltip", { tokens: reading().tokens, seconds: reading().seconds })
                }
              />
            </View>
          )}
        </If>
        <If when={tokenTotal() !== null || cacheHit() !== null}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <Icon src={databaseIcon} size={13} tint={statsTint()} />
            <If when={tokenTotal()}>{(label) => (
              <StatsReading testID="composer-stats-tokens" label={label()} />
            )}</If>
            <If when={tokenTotal() !== null && cacheHit() !== null}>
              <Text style={{ color: withAlpha(statsTint(), 0.5), fontSize: 12, lineHeight: 24, marginHorizontal: 2 }}>
                ·
              </Text>
            </If>
            <If when={cacheHit()}>{(percent) => (
              <StatsReading
                testID="composer-stats-cache"
                label={t("composer.cacheHit", { percent: percent() })}
              />
            )}</If>
          </View>
        </If>
        <If when={context() !== null}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <ContextRing percent={context() ?? 0} />
            <StatsReading
              testID="composer-stats-context"
              label={t("composer.contextPercent", { percent: context() ?? 0 })}
            />
          </View>
        </If>
      </View>
    </If>
  );
}

/** The shared muted tone of the composer's statistics line, per platform. */
function statsTint(): string {
  return ios ? iosTheme.secondaryLabel : android ? m3.onSurfaceVariant : palette.mutedForeground;
}

/** The context window's share as a small ring, its unfilled part a muted track. */
function ContextRing(props: { percent: number }) {
  const tint = statsTint();
  const filled = Math.max(0, Math.min(100, props.percent));
  return (
    <View
      testID="composer-stats-context-ring"
      style={{
        width: 12,
        height: 12,
        borderRadius: 6,
        flexShrink: 0,
        backgroundImage: `conic-gradient(${tint} ${filled}%, ${withAlpha(tint, 0.22)} 0%)`,
        maskImage: CONTEXT_RING_MASK,
      }}
    />
  );
}

/** One reading in the composer's statistics, set in T3 Code's notice size at the
 * text's own regular weight, in the stats line's muted tone so the icons and
 * words read as one quiet row. */
function StatsReading(props: { testID: string; label: string; tooltip?: string }) {
  return (
    <View
      testID={props.testID}
      class="flex-row items-center"
      tooltip={tip(props.tooltip)}
      style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}
    >
      <Text
        style={{
          color: statsTint(),
          fontSize: 12,
          lineHeight: ios ? 18 : 24,
          fontVariant: ["tabular-nums"],
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

/** Whether the composer holds anything a send would carry: text, or a terminal
 * context that rides with it. The action control and the dispatch path must agree,
 * so both ask this. */
function composerHasDraft(): boolean {
  return draft().trim() !== "" || draftTerminalContexts().length > 0;
}

/** The composer's one action control.
 *
 * Send, its steer and queue variants, the wait for a submission the daemon has
 * accepted, and a live run's Stop are all this control. It keeps its slot and its
 * silhouette while only the glyph, fill and accessible name change, so handing a
 * prompt to the daemon cannot make the footer's right edge jump: T3 Code's single
 * round action, not a send button that disappears beside a separate progress row
 * and a Stop that arrives later. */
/** The composer's action control. `compact` drops the footer's own spacing: the
 * compact row's gap already separates it from the model's logo. */
function ComposerActionButton(props: { compact?: boolean }) {
  const action = () => resolveComposerAction({
    locked: submissionLocked(),
    preparation: submissionPreparation(),
    running: runInFlight(),
    hasDraft: composerHasDraft(),
    alternateModifier: alternateModifier(),
  });
  const submitting = () => action().phase === "submitting";
  const stopping = () => action().phase === "stop";
  const canSend = () => connection() === "ready" && composerHasDraft();
  const disabled = () => submitting() || (action().phase === "send" && projectActionBusy());
  /* The words are the existing interface language for each state: the two send
   * variants, Stop, and the three waits a submission can be in. `Preparing…` and
   * `Starting agent…` stay the app's own terms; the control's label and tooltip
   * are where they still appear once the progress row is gone. */
  const label = () => {
    const current = action();
    if (current.phase === "submitting") {
      return current.preparation === "preparing"
        ? t("composer.preparing")
        : current.preparation === "starting" ? t("composer.starting") : t("composer.submitting");
    }
    if (current.phase === "stop") return t("transcript.stop");
    return current.mode === "queue"
      ? t("transcript.queueMessage")
      : current.mode === "steer" ? t("transcript.steerMessage") : t("transcript.submitMessage");
  };
  /* The test id names the state for a test, not a second control: the node is the
   * same one throughout. `composer-send` and `composer-stop` keep the meanings the
   * app's tests already give them; the wait has its own id because neither of those
   * two is true while the daemon has the prompt. */
  const testID = () => submitting()
    ? "composer-submitting"
    : stopping() ? "composer-stop" : "composer-send";
  const glyph = () => {
    const current = action();
    if (current.phase === "stop") return stopIcon;
    if (current.phase === "send" && current.mode !== "send") {
      return current.mode === "queue" ? listPlusIcon : cornerUpRightIcon;
    }
    return arrowUpIcon;
  };
  const glyphSize = () => {
    const current = action();
    if (current.phase === "stop") return android ? 14 : ios ? 13 : 12;
    if (current.phase === "submitting") return android ? 18 : ios ? 16 : 14;
    return android ? 18 : current.mode === "send" ? 14 : 16;
  };
  const glyphTint = () => {
    const current = action();
    if (current.phase === "submitting") {
      return android ? m3.onSurfaceVariant : ios ? iosTheme.secondaryLabel : palette.mutedForeground;
    }
    if (current.phase === "stop") {
      return android ? m3.onError : ios ? palette.onData : palette.primaryForeground;
    }
    if (!canSend()) {
      return android ? m3.onSurfaceVariant : ios ? iosTheme.tertiaryLabel : palette.mutedForeground;
    }
    return android ? m3.onPrimary : ios ? palette.onData : palette.primaryForeground;
  };
  const surface = () => {
    const current = action();
    if (current.phase === "stop") return android ? m3.error : palette.error;
    const filled = canSend();
    if (android) return filled ? m3.primary : m3.surfaceContainerHighest;
    return filled ? palette.primary : palette.muted;
  };
  const hoverSurface = () => {
    if (stopping()) return withAlpha(palette.error, 0.9);
    return canSend() ? withAlpha(palette.primary, 0.9) : palette.muted;
  };
  const shadow = () => stopping()
    ? withAlpha(palette.error, 0.24)
    : canSend() ? withAlpha(palette.primary, 0.24) : "transparent";
  const press = () => {
    const current = action();
    if (current.phase === "stop") stopRun();
    else if (current.phase === "send") dispatchPrompt(alternateModifier());
  };
  return (
    <View
      testID={testID()}
      role="button"
      disabled={disabled()}
      onPress={press}
      onPressDown={(event) => {
        if (action().phase === "send") {
          alternateModifier.set(event.modifiers.platform || event.modifiers.control);
        }
      }}
      onPressUp={() => alternateModifier.set(false)}
      accessibilityLabel={label()}
      accessibilityState={{ busy: submitting() }}
      tooltip={tip(label())}
      class="items-center justify-center"
      android={android ? { ripple: { color: m3.ripple } } : undefined}
      hoverStyle={{ backgroundColor: hoverSurface(), transform: "scale(1.05)" }}
      activeStyle={ios ? { opacity: 0.65 } : undefined}
      style={
        android
          ? {
              width: 40,
              height: 40,
              flexShrink: 0,
              marginLeft: props.compact === true ? 0 : 8,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 20,
              backgroundColor: surface(),
              transitionProperty: "background-color, transform, opacity",
              transitionDuration: duration(MOTION.instant),
              transitionTimingFunction: EASE.settle,
            }
          : ios
            ? {
                width: 44,
                height: 44,
                flexShrink: 0,
                marginLeft: props.compact === true ? 0 : 2,
                alignItems: "center",
                justifyContent: "center",
              }
            : {
                width: 32,
                height: 32,
                flexShrink: 0,
                marginLeft: props.compact === true ? 0 : 8,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 16,
                backgroundColor: surface(),
                transitionProperty: "background-color, transform, opacity",
                transitionDuration: duration(MOTION.instant),
                transitionTimingFunction: EASE.settle,
                boxShadow: [
                  { x: 0, y: 1, blur: 2, color: shadow() },
                  { x: 0, y: 1, blur: 0, color: palette.glint, inset: true },
                ],
              }
      }
    >
      {ios ? (
        <View
          style={{
            width: 34,
            height: 34,
            borderRadius: 17,
            backgroundColor: stopping() ? iosTheme.destructive : canSend() ? iosTheme.accent : iosTheme.fill,
            alignItems: "center",
            justifyContent: "center",
            transitionProperty: "background-color",
            transitionDuration: duration(MOTION.instant),
            transitionTimingFunction: EASE.settle,
          }}
        >
          <If when={submitting()}>
            <WorkingSpinner size={16} tint={glyphTint()} />
          </If>
          <If when={!submitting()}>
            <Icon src={glyph()} size={glyphSize()} tint={glyphTint()} />
          </If>
        </View>
      ) : (
        <If when={submitting()}>
          <WorkingSpinner size={glyphSize()} tint={glyphTint()} />
        </If>
      )}
      {!ios ? (
        <If when={!submitting()}>
          <Icon src={glyph()} size={glyphSize()} tint={glyphTint()} />
        </If>
      ) : null}
    </View>
  );
}

/** The compact row's model control: the agent's own mark, opening the picker the
 * full control opens. The one-line row has no room for the model's name, so the
 * name and its thinking level live in the accessible name and the tooltip. */
function ComposerModelLogo() {
  const agent = () => currentShell()?.agent ?? preferredAgent(activeEnvironmentId());
  const label = () => {
    const level = composerThinkingLevel();
    return level === null ? composerModelName() : `${composerModelName()}, ${thinkingLevelLabel(level)}`;
  };
  return (
    <View
      testID="model-control"
      accessibilityLabel={label()}
      accessibilityState={{ hasPopup: true, expanded: modelMenuOpen() }}
      disabled={submissionLocked()}
      onPress={openModelPicker}
      tooltip={tip(label())}
      hoverStyle={{ backgroundColor: palette.accent }}
      style={{
        width: COMPACT_MODEL + COMPACT_MODEL_TRAILING,
        height: COMPACT_MODEL,
        paddingRight: COMPACT_MODEL_TRAILING,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: COMPACT_MODEL / 2,
      }}
    >
      {/* The action's own circle: the model picker's background in a circle the
       * size of the send button, the agent's mark inside it. */}
      <View
        testID="model-logo"
        style={{
          width: ios ? 34 : COMPACT_MODEL,
          height: ios ? 34 : COMPACT_MODEL,
          borderRadius: (ios ? 34 : COMPACT_MODEL) / 2,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: android ? m3.surfaceContainerHighest : iosTheme.fill,
        }}
      >
        <PiMark size={18} {...agentMark(agent())} />
      </View>
    </View>
  );
}

export function Composer(props: { autoFocus?: boolean }) {
  let input: ViewRef | null = null;
  let lastFocusRequest = focusComposerRequest();
  effect(() => {
    const request = focusComposerRequest();
    if (request === lastFocusRequest) return;
    lastFocusRequest = request;
    input?.focus();
  });
  const droppingFiles = signal(false);
  const ready = () => connection() === "ready";
  /* What the draft says about itself: a paste it refused, or a prompt over Pi's
   * limit. One line, because either one is the reason a send would be lost. */
  const notice = () => draftImageError() ?? draftFileError() ?? tooLong();
  const workModeAgent = () => currentShell()?.agent ?? preferredAgent(activeEnvironmentId());
  const tooLong = () => promptLengthError(promptWithTerminalContext(draft(), draftTerminalContextText()));
  const inlineStats = () => !mobile || windowSize().width >= INLINE_STATS_MIN_WIDTH;
  /* The compact row's question is whether the draft wraps at the width the input
   * has there. An invisible copy of the draft is laid out at exactly that width —
   * never at whatever width the current layout gives the input — so the answer
   * cannot change because the answer changed the layout. */
  const composerWidth = signal(0);
  const draftFitHeight = signal(Number.POSITIVE_INFINITY);
  /* An input method's composition must not be interrupted by the row's own
   * re-layout: a phone's dictation arrives as composing text, and morphing the
   * row under it ends the dictation. The row keeps the layout it had when the
   * composition started, and takes the new one when the composition ends. */
  let pinnedCompact: boolean | null = null;
  const composing = signal(false);
  const measuringDraft = () =>
    mobile && draft() !== "" && draft().length <= COMPACT_MEASURE_MAX_CHARS && !draft().includes("\n");
  const measureWidth = () =>
    Math.max(0, composerWidth() - COMPACT_INPUT_LEFT - COMPACT_INPUT_RIGHT - 8);
  /* One pill-height row while nothing is attached and the draft fits one line;
   * anything else is the card, exactly as it was. The offline row and the draft's
   * notice are the card's own, so they keep it too. */
  const desiredCompact = () => {
    if (!mobile || !ready()) return false;
    if (draftImages().length > 0 || draftFiles().length > 0 || draftTerminalContexts().length > 0) return false;
    if (notice() !== null) return false;
    if (draft() === "") return true;
    if (!measuringDraft()) return false;
    return draftFitHeight() <= (ios ? 22 : EDITOR_LINE_HEIGHT) + 1;
  };
  const compactComposer = () => (composing() ? pinnedCompact ?? false : desiredCompact());

  return (
    <View
      class="w-full"
      style={{ width: "100%", position: "relative" }}
      onLayout={(event) => composerWidth.set(event.bounds.size.width)}
    >
      {/* The draft measuring itself at the compact width (see `compactComposer`):
       * invisible, out of the way of presses, and out of the accessibility tree. */}
      <If when={measuringDraft() && measureWidth() > 0}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: measureWidth(),
            opacity: 0,
            pointerEvents: "none",
          }}
        >
          <Text
            testID="composer-draft-fit"
            style={{ fontSize: ios ? 16 : 14, lineHeight: ios ? 22 : EDITOR_LINE_HEIGHT }}
            onLayout={(event) => draftFitHeight.set(event.bounds.size.height)}
          >
            {draft()}
          </Text>
        </View>
      </If>
      <If when={pendingDialog() !== null}>
        <RuntimeDialogCard question={pendingDialog()!} />
      </If>
      <If when={setupCardVisible()}>
        <WorktreeSetupCard />
      </If>
      {/* The completion list sits on the composer's own card, where T3 Code puts
       * its command menu: the rows the typed word offers — the agent's commands
       * after `/`, its skills after `$`, the checkout's paths after `@`. A pick
       * completes the word; it does not send the line. */}
      <If
        when={
          !composerCompletionHidden() &&
          activeThreadId() !== null &&
          (composerRows()?.length ?? 0) > 0
        }
      >
        <View
          testID="composer-completion"
          class="flex-col overflow-hidden"
          style={{
            marginBottom: 8,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: palette.border,
            backgroundColor: palette.popover,
            overflow: "hidden",
          }}
        >
          <Scroll scrollsToTop={false} style={{ maxHeight: 220 }}>
            <Each of={composerRows() ?? []} key={(row) => `${row.kind}:${row.id}`}>
              {(row) => <CompletionRowView row={row} />}
            </Each>
          </Scroll>
        </View>
      </If>
      {/* What the draft refuses sits above the card, as T3 Code's composer banners
       * do: the notice is about the whole draft, not the input row, so it stays
       * out of the editor and the toolbar's way. */}
      <If when={notice() !== null}>
        <View
          testID="composer-notice"
          role="alert"
          class="w-full flex-row"
          style={{
            width: "100%",
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 8,
            marginBottom: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: withAlpha(palette.error, 0.32),
            backgroundColor: palette.errorSurface,
          }}
        >
          <Icon src={circleAlertIcon} size={14} tint={palette.errorForeground} style={{ marginTop: 1, flexShrink: 0 }} />
          <Text style={{ flex: 1, minWidth: 0, color: palette.errorForeground, fontSize: 12, lineHeight: 17 }}>
            {notice()}
          </Text>
        </View>
      </If>
      <View
        testID="composer-card"
        class="w-full flex-col overflow-hidden"
        onFileDragEnter={(event) => {
          if (event.uris.length > 0 || event.mimeTypes.length > 0) droppingFiles.set(true);
        }}
        onFileDragLeave={() => droppingFiles.set(false)}
        onFileDrop={(event) => {
          droppingFiles.set(false);
          void admitDroppedAttachments(event);
        }}
        style={
          android
            ? {
                width: "100%",
                zIndex: 1,
                position: "relative",
                borderRadius: compactComposer() ? 999 : 24,
                borderWidth: droppingFiles() ? 2 : 0,
                borderColor: droppingFiles() ? m3.primary : "transparent",
                backgroundColor: m3.surfaceContainerHigh,
              }
            : ios
              ? {
                  width: "100%",
                  zIndex: 1,
                  position: "relative",
                  borderRadius: compactComposer() ? 999 : 24,
                  borderWidth: droppingFiles() ? 1.5 : 0.5,
                  borderColor: droppingFiles() ? iosTheme.accent : iosTheme.composerBorder,
                  backgroundColor: iosTheme.composerBg,
                }
              : {
                  width: "100%",
                  zIndex: 1,
                  position: "relative",
                  borderRadius: compactComposer() ? 999 : 16,
                  borderWidth: 1,
                  borderColor: droppingFiles() ? palette.primary : palette.border,
                  backgroundColor: palette.card,
                  backdropFilter: "blur(16px) saturate(1.08)",
                  boxShadow: [
                    { x: 0, y: 14, blur: 32, spread: -18, color: palette.shadow },
                    { x: 0, y: 1, blur: 0, color: palette.glint, inset: true },
                  ],
                }
        }
      >
        <If when={!ready()}>
          <View
            testID="composer-offline-status"
            style={{
              width: "100%",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 14,
              paddingVertical: ios ? 2 : 8,
              borderBottomWidth: ios ? 0.5 : 1,
              borderBottomColor: ios ? iosTheme.separator : palette.border,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  flexShrink: 0,
                  backgroundColor:
                    connection() === "disconnected"
                      ? palette.error
                      : environmentSession(activeEnvironmentId())?.status === "reconnecting"
                        ? palette.warning
                        : palette.secondaryLabel,
                }}
              />
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  numberOfLines: 1,
                  color:
                    connection() === "disconnected"
                      ? palette.errorForeground
                      : environmentSession(activeEnvironmentId())?.status === "reconnecting"
                        ? palette.warning
                        : palette.mutedForeground,
                  fontSize: 12,
                }}
              >
                {connection() === "disconnected"
                  ? t("environment.unavailable")
                  : environmentSession(activeEnvironmentId())?.status === "reconnecting"
                    ? t("environment.reconnecting")
                    : t("environment.connectingToNexo")}
              </Text>
            </View>
            <If
              when={
                (environmentSession(activeEnvironmentId())?.status ?? "down") === "reconnecting" ||
                (environmentSession(activeEnvironmentId())?.status ?? "down") === "down"
              }
            >
              <View
                testID="composer-reconnect"
                accessibilityLabel={t("environment.reconnectNow")}
                onPress={() => {
                  void retryEnvironment(activeEnvironmentId());
                }}
                hoverStyle={{ backgroundColor: palette.accent }}
                style={{
                  flexShrink: 0,
                  minHeight: ios ? 44 : undefined,
                  justifyContent: "center",
                  paddingHorizontal: ios ? 12 : 8,
                  paddingVertical: ios ? 0 : 3,
                  borderRadius: ios ? 8 : 6,
                  cursor: "pointer",
                }}
              >
                <Text style={{ color: ios ? iosTheme.accent : palette.foreground, fontSize: ios ? 13 : 12, fontWeight: ios ? "600" : "500" }}>
                  {t("environment.reconnectNow")}
                </Text>
              </View>
            </If>
          </View>
        </If>
        <View
          style={
            compactComposer()
              ? {
                  width: "100%",
                  height: COMPACT_HEIGHT,
                  justifyContent: "center",
                }
              : {
                  width: "100%",
                  paddingTop: ios ? 10 : 14,
                  paddingBottom: ios ? 4 : 8,
                }
          }
        >
          <If when={draftTerminalContexts().length > 0}>
            <View testID="composer-terminal-contexts" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingBottom: 8, paddingHorizontal: ios ? 14 : 16 }}>
              <Each of={draftTerminalContexts()} key={(context) => context.id}>
                {(context) => (
                  <View
                    tooltip={tip(context().text.slice(0, 600))}
                    style={{ flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 6,
                      paddingLeft: 8, paddingRight: 4, backgroundColor: palette.accent }}
                  >
                    <Text style={{ fontSize: 12, color: palette.foreground }}>{context().label}</Text>
                    <View
                      testID={`terminal-context-remove-${context().id}`}
                      accessibilityLabel={t("terminal.removeContext")}
                      onPress={() => removeDraftTerminalContext(context().id)}
                      style={{ alignItems: "center", justifyContent: "center", width: ios ? 44 : 25, height: ios ? 44 : 26 }}
                    >
                      <Icon src={xIcon} size={11} tint={palette.mutedForeground} />
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </If>
          <If when={draftImages().length > 0}>
            <View
              testID="composer-images"
              style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingBottom: 10, paddingHorizontal: ios ? 14 : 16 }}
            >
              <Each of={draftImages()} key={(image) => image.id}>
                {(image) => <DraftImage image={image} />}
              </Each>
            </View>
          </If>
          <If when={draftFiles().length > 0}>
            <View
              testID="composer-files"
              style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingBottom: 10, paddingHorizontal: ios ? 14 : 16 }}
            >
              <Each of={draftFiles()} key={(file) => file.id}>
                {(file) => <DraftFile file={file} />}
              </Each>
            </View>
          </If>
          <Input
            testID="composer-input"
            ref={(node) => { input = node; }}
            readonly={projectActionBusy() || permissionsMenu() === "composer"}
            value={draft()}
            onChange={(event) => {
              changeComposerDraft(event.value);
              historyIndex.set(null);
              writingInComposer();
            }}
            onPaste={(event) => {
              admitDraftImages(event.files);
              admitDraftFiles(event.files);
              if (event.uris.length > 0) void admitDroppedAttachments({ uris: event.uris });
            }}
            onSubmit={() => dispatchPrompt(false)}
            /* The text field is a native view that takes its own presses, so a tap
             * on it is the input's focus, never a press a popover over it hears. */
            onFocus={writingInComposer}
            onCompositionChange={(event) => {
              if (event.composing) {
                /* The layout the row has now is the one the composition keeps. */
                if (pinnedCompact === null) pinnedCompact = desiredCompact();
                composing.set(true);
              } else if (composing()) {
                pinnedCompact = null;
                composing.set(false);
              }
            }}
            placeholder={t("composer.askAnything")}
            multiline
            submitBehavior="submit"
            autoFocus={props.autoFocus ?? true}
            style={{
              width: "100%",
              /* A compact field is its one line and the row centers that line
               * vertically. NSH Android draws multiline text from the field's top
               * even with `textAlignVertical`, so a pill-height field would put the
               * glyphs above the pill's centre. */
              minHeight: compactComposer() ? COMPACT_LINE_HEIGHT : ios ? 36 : MIN_EDITOR_HEIGHT,
              maxHeight: compactComposer() ? COMPACT_LINE_HEIGHT : MAX_EDITOR_HEIGHT,
              paddingTop: compactComposer() ? 0 : ios ? 2 : 4,
              paddingBottom: compactComposer() ? 0 : ios ? 2 : 4,
              paddingLeft: compactComposer() ? COMPACT_INPUT_LEFT : (ios ? 14 : 16) + (ios ? 2 : 4),
              paddingRight: compactComposer() ? COMPACT_INPUT_RIGHT : (ios ? 14 : 16) + (ios ? 2 : 4),
              color: ios ? iosTheme.label : palette.foreground,
              placeholderColor: ios ? iosTheme.tertiaryLabel : palette.placeholder,
              caretColor: ios ? iosTheme.accent : palette.primary,
              fontSize: ios ? 16 : 14,
              lineHeight: ios ? 22 : EDITOR_LINE_HEIGHT,
              backgroundColor: "transparent",
              borderWidth: 0,
            }}
          />
        </View>

        <View
          class="flex-row items-center w-full"
          style={{
            flexDirection: "row",
            alignItems: "center",
            width: "100%",
            ...(compactComposer()
              ? {
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: 0,
                  height: COMPACT_HEIGHT,
                  paddingHorizontal: COMPACT_INSET,
                  gap: COMPACT_GAP,
                  zIndex: 1,
                  /* The row is laid over the input's own row there: its buttons
                   * take the presses, the space between them belongs to the input. */
                  pointerEvents: "box-none",
                }
              : {
                  paddingHorizontal: ios ? 8 : android ? 10 : 8,
                  paddingBottom: ios ? 6 : android ? 10 : 8,
                }),
          }}
        >
          <View
            testID="composer-attach"
            onPress={pickDraftAttachments}
            accessibilityLabel={t("composer.attachFiles")}
            class="items-center justify-center"
            android={android ? { ripple: { color: m3.ripple, borderless: true } } : undefined}
            hoverStyle={{ backgroundColor: palette.accent }}
            activeStyle={ios ? { opacity: 0.5 } : android ? undefined : { backgroundColor: palette.accent }}
            style={{
              width: ios ? 44 : android ? 40 : 28,
              height: ios ? 44 : android ? 40 : 28,
              flexShrink: 0,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: android ? 20 : ios ? 22 : 8,
              marginRight: compactComposer() ? 0 : ios ? 2 : 8,
            }}
          >
            {ios ? (
              <View
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 17,
                  backgroundColor: iosTheme.fill,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon src={paperclipIcon} size={17} tint={iosTheme.secondaryLabel} />
              </View>
            ) : (
              <Icon src={paperclipIcon} size={android ? 20 : 16} tint={android ? m3.onSurfaceVariant : palette.mutedForeground} style={{ transform: "translateY(1px)" }} />
            )}
          </View>

          <View class="flex-1 flex-row items-center justify-end" style={{ flexDirection: "row", alignItems: "center", flex: 1, minWidth: 0, justifyContent: "flex-end", gap: 2 }}>
            {/* The picker anchors to this wrapper rather than to whichever
             * control is in it, so the compact row and the card hand the picker
             * the same view and switching between them moves nothing. */}
            <View
              ref={(node) => {
                setModelControl(node);
              }}
              style={{ flexShrink: compactComposer() ? 0 : 1, minWidth: 0, alignItems: "center", justifyContent: "center" }}
            >
              {compactComposer() ? (
                <ComposerModelLogo />
              ) : (
                <ComposerControl
                  testID="model-control"
                  expanded={modelMenuOpen()}
                  onPress={openModelPicker}
                  onHoverChange={(hovered) => modelControlHover.set(hovered)}
                  label={composerModelName()}
                  disabled={submissionLocked()}
                  suffix={
                    <ModelEffort
                      level={composerThinkingLevel()}
                      bright={modelMenuOpen() || modelControlHover()}
                    />
                  }
                  icon={<PiMark size={16} {...agentMark(currentShell()?.agent ?? preferredAgent(activeEnvironmentId()))} />}
                />
              )}
            </View>
          </View>

          <ComposerActionButton compact={compactComposer()} />
        </View>
      </View>

      {/* A portrait phone's context strip has no room for the readings beside the
          workspace and the permissions, so there they take the line directly
          under the card; a tablet and a desktop put them in the strip itself. */}
      {mobile && !inlineStats() ? (
        <View
          testID="composer-stats-row"
          style={{
            width: "100%",
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: ios ? 6 : 8,
            paddingTop: ios ? 2 : 6,
          }}
        >
          <ComposerStats />
        </View>
      ) : null}

      {/* T3 Code's context strip: the workspace and branch on the left, the
          stats centred between them, and permissions at the right edge. The two
          sides share the free space in equal columns so the readings sit on the
          strip's own centre; a column narrower than its words (a portrait
          tablet's strip) ellipsizes the workspace label rather than pushing the
          readings off that centre. */}
      <View
        testID="composer-context"
        class="flex-row items-center w-full"
        style={{
          flexDirection: "row",
          flexWrap: mobile ? "wrap" : "nowrap",
          alignItems: "center",
          width: "100%",
          paddingHorizontal: ios ? 6 : 8,
          /* The row sits half of its 4pt bottom padding lower than a symmetric
           * split would put it: those 2pt move from below the row to above it,
           * so the strip keeps its height and the words sit nearer the bottom. */
          paddingTop: ios ? 2 : 6,
          paddingBottom: ios ? 0 : 2,
          gap: ios ? 6 : 8,
          rowGap: mobile ? 4 : undefined,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: ios ? 6 : 8,
            flexGrow: inlineStats() ? 1 : 0,
            flexBasis: inlineStats() ? 0 : "auto",
            flexShrink: 1,
            minWidth: 0,
          }}
        >
          <WorkspaceControl />
          <If when={currentShell() !== null && (currentShell()!.branch !== null || currentShell()!.worktreePath !== null)}>
            <Text style={{ color: palette.mutedForeground, fontSize: 12, flexShrink: 1, minWidth: 0, numberOfLines: 1, textOverflow: "ellipsis" }}>
              {currentShell()!.branch ?? formatWorktreePathForDisplay(currentShell()!.worktreePath!)}
            </Text>
          </If>
        </View>
        {inlineStats() ? (
          <View style={{ flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
            <ComposerStats />
          </View>
        ) : null}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "flex-end",
            flexGrow: inlineStats() ? 1 : 0,
            flexBasis: inlineStats() ? 0 : "auto",
            flexShrink: 1,
            minWidth: 0,
            marginLeft: mobile && !inlineStats() ? "auto" : undefined,
          }}
        >
        <PopupMenu
          open={permissionsMenu() === "composer"}
          onOpenChange={(event) => {
            if (event.open) {
              permissionsMenu.set("composer");
              if (availableWorkModes().length === 0) refreshWorkModes(true);
            } else if (permissionsMenu() === "composer") {
              permissionsMenu.set(null);
            }
          }}
          placement="top"
          align="end"
          offset={8}
          margin={16}
          style={{ width: PERMISSIONS_MENU_WIDTH, maxWidth: "100%" }}
          trigger={
            <View
              testID="permissions-control"
              accessibilityLabel={t("permissions.prefix", { label: modeLabel(workModeOption(threadWorkMode(), workModeAgent())) })}
              disabled={submissionLocked()}
              android={android ? { ripple: { color: m3.ripple } } : undefined}
              hoverStyle={{ backgroundColor: palette.accent }}
              style={{
                height: ios ? 34 : android ? 34 : 28,
                flexShrink: 0,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                paddingHorizontal: ios ? 10 : android ? 10 : 7,
                borderRadius: ios || android ? 999 : 8,
                backgroundColor: ios ? iosTheme.fill : "transparent",
              }}
            >
              <Icon
                src={workModeOption(threadWorkMode(), workModeAgent()).icon}
                size={12}
                tint={palette.mutedForeground}
                style={{ flexShrink: 0 }}
              />
              <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>
                {modeLabel(workModeOption(threadWorkMode(), workModeAgent()))}
              </Text>
            </View>
          }
        >
          <PermissionsMenuItems
            testID="permissions-menu"
            mode={threadWorkMode}
            options={availableWorkModes()}
            onPick={(mode) => {
              pickWorkMode(mode);
              permissionsMenu.set(null);
            }}
            onRetry={() => refreshWorkModes(true)}
          />
        </PopupMenu>
        </View>
      </View>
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
export function WorkspaceControl() {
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
  const interactive = () => isGitRepo() && worktreePath() === null && !submissionLocked();
  const tint = () => (worktreePath() !== null ? palette.secondaryLabel : palette.mutedForeground);
  const current = () => currentShell()?.worktreePath ?? null;
  const previous = () => resolvePreviousWorktreeSeed(allShells(), current());
  const chosen = () => draftEnvMode() === "worktree";
  const localChosen = () => draftEnvMode() === "local";
  return (
    <PopupMenu
      open={workspaceMenuOpen()}
      onOpenChange={(event) => {
        if (event.open && !interactive()) return;
        workspaceMenuOpen.set(event.open);
      }}
      placement="top"
      align="start"
      offset={6}
      margin={12}
      style={{ width: 300, maxWidth: "100%" }}
      trigger={
        <View
          accessibilityLabel={t("workspace.choose")}
          hoverStyle={{ backgroundColor: interactive() ? palette.accent : "transparent" }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            minHeight: ios ? 44 : undefined,
            gap: 6,
            paddingHorizontal: ios ? 10 : 6,
            paddingVertical: ios ? 0 : 4,
            borderRadius: ios ? 8 : 6,
            flexShrink: 1,
            minWidth: 0,
          }}
        >
          <Icon
            src={worktreePath() !== null ? folderGitIcon : effective() === "worktree" ? folderGit2Icon : folderIcon}
            size={12}
            tint={tint()}
            style={{ flexShrink: 0 }}
          />
          <Text style={{ color: tint(), fontSize: 12, flexShrink: 1, minWidth: 0, numberOfLines: 1, textOverflow: "ellipsis" }}>{label()}</Text>
        </View>
      }
    >
      <View testID="workspace-menu" style={{ gap: 2 }}>
        <Text style={{ color: palette.secondaryLabel, fontSize: 11, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6 }}>{t("workspace.header")}</Text>
        <PopupMenuItem
          icon={folderIcon}
          iconTint={palette.mutedForeground}
          role="menuitemradio"
          checked={localChosen()}
          label={resolveCurrentWorkspaceLabel(null)}
          onSelect={() => draftEnvMode.set("local")}
        />
        <PopupMenuItem
          icon={folderGit2Icon}
          iconTint={palette.mutedForeground}
          role="menuitemradio"
          checked={chosen()}
          label={resolveEnvModeLabel("worktree")}
          onSelect={() => draftEnvMode.set("worktree")}
        />
        <If when={previous() !== null}>
          <PopupMenuItem
            icon={folderGitIcon}
            iconTint={palette.mutedForeground}
            label={resolvePreviousWorktreeLabel(previous()!)}
            onSelect={() => usePreviousWorktree()}
          />
        </If>
        <PopupMenuSeparator />
        <PopupMenuItem
          icon={refreshIcon}
          iconTint={palette.mutedForeground}
          label={t("workspace.startFromRemoteTip")}
          trailing={startFromOrigin() ? t("workspace.on") : t("workspace.off")}
          accessibilityDescription={startFromOrigin() ? t("workspace.on") : t("workspace.off")}
          closeOnSelect={false}
          onSelect={() => startFromOrigin.set(!startFromOrigin())}
        />
        <If when={current() !== null}>
          <PopupMenuItem
            icon={xIcon}
            iconTint={palette.mutedForeground}
            label={t("workspace.remove", { path: formatWorktreePathForDisplay(current()!) })}
            onSelect={() => removeActiveWorktree()}
          />
        </If>
      </View>
    </PopupMenu>
  );
}


/**
 * A finished card is a record of what happened, not a fixture above the composer:
 * it leaves once read, a failure lingering longer. Timed off the app's own tick
 * rather than a timer, so it cannot outlive the window that showed it. It belongs
 * to the thread that started it, so it does not follow that thread's composer.
 */
export function setupCardVisible(): boolean {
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
export function RuntimeDialogCard(props: { question: PendingRuntimeRequest }) {
  const question = () => props.question;
  /* Which question of an `ask` is on screen. Stored with the dialog id so a
   * different dialog starts again at the first question. */
  const askStep = signal<{ dialogId: string; index: number }>({ dialogId: "", index: 0 });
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
  /* The last option is the one answering the question as asked — an approval's
   * `Allow once` — and the filled button, so the actions read right to left: the
   * answer, the alternatives, then the way out. */
  const answers = () => [...question().options].reverse();
  /* The multi-question `ask`: one question at a time, in the card's order, each
   * answered by its id. A draft belongs to one dialog and question, so a new
   * question starts blank rather than keeping the last answer; a text question
   * falls back to its prefill, and a single select keeps the first option as its
   * default so it always has an answer. A multi-select starts with nothing chosen
   * so the person picks what they mean; typed text is the free-form "other"
   * answer and wins over a chosen label until an option is picked again. The step
   * belongs to the dialog's id, so a new dialog opens on its first question and
   * going back keeps what was answered. */
  const askKey = (id: string) => `${question().id}:${id}`;
  const askDraft = (q: AskQuestion): DialogAskDraft => {
    const stored = dialogAskAnswers()[askKey(q.id)];
    if (stored !== undefined) return stored;
    if (q.kind === "text") return { choices: [], text: q.prefill ?? "" };
    if (q.multiSelect) return { choices: [], text: "" };
    const first = q.options[0]?.label ?? "";
    return { choices: first === "" ? [] : [first], text: "" };
  };
  const setAskDraft = (q: AskQuestion, draft: DialogAskDraft) => {
    setDialogAskAnswer(askKey(q.id), draft);
  };
  const askAnswer = (q: AskQuestion): string => {
    const draft = askDraft(q);
    if (q.kind === "text") return draft.text;
    if (draft.text.trim() !== "") return draft.text;
    return draft.choices.join(", ");
  };
  const askOptionChosen = (q: AskQuestion, label: string) => {
    const draft = askDraft(q);
    return draft.text.trim() === "" && draft.choices.includes(label);
  };
  const chooseAskOption = (q: AskQuestion, label: string) => {
    const draft = askDraft(q);
    if (q.multiSelect) {
      const choices = draft.choices.includes(label)
        ? draft.choices.filter((choice) => choice !== label)
        : [...draft.choices, label];
      setAskDraft(q, { choices, text: "" });
    } else {
      setAskDraft(q, { choices: [label], text: "" });
    }
  };
  const setAskText = (q: AskQuestion, text: string) => {
    const draft = askDraft(q);
    setAskDraft(q, { choices: draft.choices, text });
  };
  const optionDetails = (q: AskQuestion) =>
    q.options.some((option) => option.description !== null);
  const askQuestions = () => question().questions;
  const askIndex = () => {
    const step = askStep();
    const wanted = step.dialogId === question().id ? step.index : 0;
    return Math.min(Math.max(wanted, 0), Math.max(0, askQuestions().length - 1));
  };
  const setAskIndex = (index: number) => {
    askStep.set({ dialogId: question().id, index });
  };
  const askCurrent = () => askQuestions().slice(askIndex(), askIndex() + 1);
  const lastAskQuestion = () => askIndex() >= askQuestions().length - 1;
  const submitAsk = () => {
    const collected = askQuestions().map((q) => ({ id: q.id, answer: askAnswer(q) }));
    answerDialog({ answers: collected });
  };
  const advanceAsk = () => {
    if (lastAskQuestion()) submitAsk();
    else setAskIndex(askIndex() + 1);
  };
  return (
    <View
      testID="runtime-dialog"
      class="w-full flex-col"
      style={{
        width: "100%",
        marginBottom: 10,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.card,
        paddingHorizontal: 14,
        paddingTop: 12,
        paddingBottom: 12,
      }}
    >
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: palette.foreground, fontSize: 13, fontWeight: "500" }}>
          {question().title ?? t("transcript.piAsking")}
        </Text>
        <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <If when={question().kind === "ask" && askQuestions().length > 1}>
            <Text testID="runtime-dialog-ask-progress" style={{ color: palette.secondaryLabel, fontSize: 12 }}>
              {t("transcript.questionProgress", { current: askIndex() + 1, total: askQuestions().length })}
            </Text>
          </If>
          <If when={Number.isFinite(leftMs())}>
            <Text style={{ color: palette.secondaryLabel, fontSize: 12 }}>{t("transcript.answeringIn", { seconds: Math.max(0, Math.ceil(leftMs() / 1000)) })}</Text>
          </If>
        </View>
      </View>
      <If when={question().message !== null}>
        <Scroll
          testID="runtime-dialog-message"
          scrollsToTop={false}
          style={{
            width: "100%",
            maxHeight: RUNTIME_DIALOG_MESSAGE_MAX_HEIGHT,
            marginTop: 4,
          }}
        >
          <Text style={{ color: palette.mutedForeground, fontSize: 13, lineHeight: 19 }}>
            {question().message}
          </Text>
        </Scroll>
      </If>
      <If when={question().kind === "ask"}>
        <Scroll
          testID="runtime-dialog-ask"
          scrollsToTop={false}
          style={{ width: "100%", maxHeight: RUNTIME_DIALOG_ASK_MAX_HEIGHT, marginTop: 4 }}
        >
          <View class="w-full flex-col" style={{ gap: 10 }}>
            <Each of={askCurrent()} key={(q) => q.id}>
              {(q) => (
                <View class="w-full flex-col" style={{ gap: 4 }}>
                  <If when={q().header !== null}>
                    <Text style={{ color: palette.mutedForeground, fontSize: 11, fontWeight: "600" }}>{q().header}</Text>
                  </If>
                  <Text style={{ color: palette.foreground, fontSize: 13, fontWeight: "500" }}>{q().prompt}</Text>
                  <If when={q().description !== null}>
                    <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{q().description}</Text>
                  </If>
                  <If when={q().multiSelect}>
                    <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{t("transcript.selectMore")}</Text>
                  </If>
                  <If when={q().kind === "select"}>
                    <If when={optionDetails(q())}>
                      <View class="w-full flex-col" style={{ gap: 6 }}>
                        <Each of={q().options} key={(option) => option.label}>
                          {(option) => (
                            <View class="flex-col" style={{ gap: 2 }}>
                              <View class="flex-row" style={{ flexDirection: "row", flexWrap: "wrap" }}>
                                <DialogAction
                                  testID={`runtime-dialog-ask-${q().id}-${option().label}`}
                                  label={option().label}
                                  primary={askOptionChosen(q(), option().label)}
                                  disabled={() => dialogBusy()}
                                  onPress={() => chooseAskOption(q(), option().label)}
                                />
                              </View>
                              <If when={option().description !== null}>
                                <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17 }}>{option().description}</Text>
                              </If>
                            </View>
                          )}
                      </Each>
          </View>
                  </If>
                  <If when={!optionDetails(q())}>
                    <View class="flex-row items-center" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Each of={q().options} key={(option) => option.label}>
                        {(option) => (
                          <DialogAction
                            testID={`runtime-dialog-ask-${q().id}-${option().label}`}
                            label={option().label}
                            primary={askOptionChosen(q(), option().label)}
                            disabled={() => dialogBusy()}
                            onPress={() => chooseAskOption(q(), option().label)}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                  <If when={q().freeform}>
                    <View style={{ minHeight: 34, flexDirection: "row", alignItems: "center", paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.muted }}>
                      <Input
                        testID={`runtime-dialog-ask-${q().id}-other`}
                        value={askDraft(q()).text}
                        onChange={(event) => setAskText(q(), event.value)}
                        onSubmit={advanceAsk}
                        placeholder={q().placeholder ?? t("transcript.otherAnswer")}
                        submitBehavior="submit"
                        style={{ flex: 1, minWidth: 0, minHeight: 30, color: palette.foreground, caretColor: palette.primary, fontSize: 13, lineHeight: 19, backgroundColor: "transparent", borderWidth: 0, padding: 0 }}
                      />
                    </View>
                  </If>
                </If>
                <If when={q().kind === "text"}>
                  <View style={{ minHeight: 34, flexDirection: "row", alignItems: "center", paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.muted }}>
                    <Input
                      testID={`runtime-dialog-ask-${q().id}`}
                      value={askDraft(q()).text}
                      onChange={(event) => setAskText(q(), event.value)}
                      onSubmit={advanceAsk}
                      placeholder={q().placeholder ?? ""}
                      submitBehavior="submit"
                      style={{ flex: 1, minWidth: 0, minHeight: 30, color: palette.foreground, caretColor: palette.primary, fontSize: 13, lineHeight: 19, backgroundColor: "transparent", borderWidth: 0, padding: 0 }}
                    />
                  </View>
                </If>
              </View>
            )}
            </Each>
          </View>
        </Scroll>
      </If>
      <If when={needsText()}>
        <View
          style={{
            minHeight: 34,
            flexDirection: "row",
            alignItems: "center",
            marginTop: 8,
            paddingHorizontal: 10,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: palette.border,
            backgroundColor: palette.muted,
          }}
        >
          <Input
            testID="runtime-dialog-answer"
            value={typed()}
            onChange={(event) => setTyped(event.value)}
            onSubmit={() => answerDialog({ value: typed() })}
            placeholder={question().placeholder ?? ""}
            multiline={question().kind === "editor"}
            submitBehavior="submit"
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: question().kind === "editor" ? 72 : 30,
              color: palette.foreground,
              caretColor: palette.primary,
              fontSize: 13,
              lineHeight: 19,
              backgroundColor: "transparent",
              borderWidth: 0,
              padding: 0,
            }}
          />
        </View>
      </If>
      <View class="flex-row items-center justify-end" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8, paddingTop: 10 }}>
        <DialogAction label={t("common.cancel")} disabled={() => dialogBusy()} onPress={() => answerDialog({ cancelled: true })} />
        <Each of={answers()} key={(option) => option}>
          {(option, index) => (
            <DialogAction
              label={option()}
              primary={index() === answers().length - 1}
              disabled={() => dialogBusy()}
              onPress={() => answerDialog({ value: option() })}
            />
          )}
        </Each>
        <If when={question().kind === "confirm"}>
          <DialogAction label={t("common.confirm")} primary disabled={() => dialogBusy()} onPress={() => answerDialog({ confirmed: true })} />
        </If>
        <If when={needsText()}>
          <DialogAction label={t("transcript.answer")} primary disabled={() => dialogBusy()} onPress={() => answerDialog({ value: typed() })} />
        </If>
        <If when={question().kind === "ask"}>
          <If when={askIndex() > 0}>
            <DialogAction testID="runtime-dialog-ask-back" label={t("transcript.previous")} disabled={() => dialogBusy()} onPress={() => setAskIndex(askIndex() - 1)} />
          </If>
          <If when={!lastAskQuestion()}>
            <DialogAction testID="runtime-dialog-ask-next" label={t("transcript.next")} primary disabled={() => dialogBusy()} onPress={() => setAskIndex(askIndex() + 1)} />
          </If>
          <If when={lastAskQuestion()}>
            <DialogAction label={t("transcript.answer")} primary disabled={() => dialogBusy()} onPress={submitAsk} />
          </If>
        </If>
      </View>
    </View>
  );
}


export function WorktreeSetupCard() {
  /* Read where used: the body runs once, and the snapshot changes per stage. */
  const row = () => setup() ?? EMPTY_SETUP;
  const headerColor = () => (row().phase === "failed" ? palette.error : palette.mutedForeground);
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
        borderColor: palette.border,
        backgroundColor: palette.card,
        paddingHorizontal: 14,
        paddingTop: 10,
        paddingBottom: 12,
      }}
    >
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: headerColor(), fontSize: 13 }}>{setupHeaderLabel(row())}</Text>
        <Text style={{ color: palette.secondaryLabel, fontSize: 12 }}>{elapsed()}</Text>
      </View>
      <If when={row().branch !== null}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3, paddingTop: 2 }}>
          <Text style={{ color: palette.secondaryLabel, fontSize: 12 }}>{row().branch ?? ""}</Text>
          <If when={row().baseRef !== null}>
            <Icon src={arrowLeftIcon} size={10} tint={palette.secondaryLabel} />
            <Text style={{ color: palette.secondaryLabel, fontSize: 12 }}>{row().baseRef ?? ""}</Text>
          </If>
        </View>
      </If>
      <View class="flex-col" style={{ paddingTop: 8, gap: 4 }}>
        <Each of={row().stages} key={(stage) => stage.id}>
          {(stage) => <SetupStageRow stage={stage} />}
        </Each>
      </View>
      <If when={row().error !== null}>
        <Text style={{ color: palette.error, fontSize: 12, paddingTop: 6 }}>{row().error}</Text>
      </If>
      <If when={row().phase !== "running" && row().worktreePath !== null}>
        <Text style={{ color: palette.secondaryLabel, fontSize: 12, paddingTop: 6 }}>
          {formatWorktreePathForDisplay(row().worktreePath!)}
        </Text>
      </If>
    </View>
  );
}


export function SetupStageRow(props: { stage: () => SetupStage }) {
  const stage = () => props.stage();
  const glyph = () => {
    switch (stage().status) {
      case "done":
        return checkIcon;
      case "failed":
        return xIcon;
      case "warning":
        return circleAlertIcon;
      case "skipped":
        return minusIcon;
      case "pending":
        return circleIcon;
      case "running":
        return null;
    }
  };
  const color = () =>
    stage().status === "failed"
      ? palette.error
      : stage().status === "warning"
        ? palette.warning
        : stage().status === "pending"
          ? palette.secondaryLabel
          : palette.mutedForeground;
  return (
    <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <If when={stage().status === "running"}>
        <WorkingSpinner size={12} tint={palette.update} />
      </If>
      <If when={stage().status !== "running" && glyph() !== null}>
        <Icon src={glyph()!} size={12} tint={color()} />
      </If>
      <Text style={{ color: color(), fontSize: 12 }}>{setupStageLabel(stage().id)}</Text>
      <If when={stage().detail !== null}>
        <Text style={{ color: palette.secondaryLabel, fontSize: 11, numberOfLines: 1 }}>{stage().detail}</Text>
      </If>
    </View>
  );
}


/** A footer control of T3 Code's composer: `ComposerControl`, sm and xs. */
export function ComposerControl(props: {
  label: string;
  disabled?: boolean;
  /** Whether the popup it opens is shown. */
  expanded?: boolean;
  icon: JSX.Element;
  onPress: () => void;
  /** T3 Code's `triggerSuffix`: what the control shows after its label. */
  suffix?: JSX.Element;
  /** The pointer entering and leaving the control, for a suffix that follows it. */
  onHoverChange?: (hovered: boolean) => void;
  small?: boolean;
  /** The view, for a popover that is placed against it. */
  ref?: (node: ViewRef) => void;
  testID?: string;
  /** What the control is called when its own label is not enough: the permissions
   * chip reads as `Permissions: Supervised`, not just "Supervised". */
  accessibilityLabel?: string;
}) {
  const height = ios ? 36 : android ? 38 : 28;
  const hover = props.onHoverChange;
  return (
    <View
      ref={props.ref}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityState={{
        hasPopup: true,
        ...(props.expanded === undefined ? {} : { expanded: props.expanded }),
      }}
      disabled={props.disabled}
      onPress={props.onPress}
      onMouseEnter={hover === undefined ? undefined : () => hover(true)}
      onMouseLeave={hover === undefined ? undefined : () => hover(false)}
      class="flex-row items-center justify-center"
      android={android ? { ripple: { color: m3.ripple } } : undefined}
      hoverStyle={{ backgroundColor: palette.accent }}
      activeStyle={ios ? { opacity: 0.6 } : android ? undefined : { backgroundColor: palette.accent }}
      style={{
        height,
        flexShrink: 1,
        minWidth: 0,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        paddingHorizontal: ios || android ? 12 : props.small ? 7 : 8,
        borderRadius: ios || android ? 999 : 8,
        backgroundColor: ios && !props.small ? iosTheme.fill : android && !props.small ? m3.surfaceContainerHighest : "transparent",
      }}
    >
      {props.icon}
      <Text
        style={{
          color: props.small ? palette.mutedForeground : withAlpha(palette.foreground, 0.8),
          fontSize: props.small ? 12 : 14,
          flexShrink: 1,
          minWidth: 0,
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
