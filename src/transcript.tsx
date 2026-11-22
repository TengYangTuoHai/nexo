/**
 * The transcript: one row of a thread as the window draws it. The rows themselves
 * are `src/timeline.ts`'s; this module only draws what it decides.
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
import type { AgentKind, Project, PromptImage } from "./protocol";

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
import {
  clearCommands,
  commandQuery,
  completedDraft,
  availableCommands,
  filterCommands,
  noteCommands,
} from "./composerCommands";
import { SidebarProjectPanel } from "./sidebarProjectPanel";
import { setLocale, t } from "nsh/i18n";
import { restoreThemeAppearance, palette, withAlpha } from "./theme";
import { appLanguage, restoreAppLanguage } from "./i18n";
import { ModelEffort, ModelPicker, beginModelPicker, focusModel } from "./modelPicker";
import {
  PermissionsPopover,
  availableWorkModes,
  closePermissionsMenu,
  defaultPermissionMode,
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
  resolveDispatchMode,
  stepPromptHistory,
} from "./composer";
import {
  addPastedImages,
  MAX_DRAFT_IMAGES,
  promptImages,
  releaseImages,
} from "./promptImages";
import type { ComposerImage } from "./promptImages";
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
  tokenRateLabel,
} from "./timeline";
import type {
  CallRow,
  ProcessActivity,
  ProcessRow,
  ThoughtRow,
  TimelineRow,
  ToolVariant,
  TranscriptRow as TranscriptItem,
  TurnFoldRow,
} from "./timeline";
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
  ACTIONS_FLOAT_MARGIN,
  ACTIONS_FLOAT_MIN_LANE,
  ACTIONS_REVEAL_MS,
  ACTIVITY_ICONS,
  BUBBLE_JOINT_RADIUS,
  BUBBLE_PADDING,
  BUBBLE_RADIUS,
  CARD_FONT_SIZE,
  CARD_INDENT,
  CARD_LINE_HEIGHT,
  COPY_FEEDBACK_MS,
  DIFF_LINE_HEIGHT,
  DIFF_MAX_LINES,
  DISCLOSURE_GLYPH,
  GROUP_BODY_FADE,
  GROUP_BODY_GAP,
  GROUP_BODY_MAX_HEIGHT,
  GROUP_HEADER_OPEN_PADDING,
  GROUP_LEADING_BOX,
  GROUP_TITLE_FONT_SIZE,
  IO_LINE_HEIGHT,
  META_MARGIN_TOP,
  PROCESS_FLOW_GAP,
  PROMPT_FONT_SIZE,
  PROMPT_LINE_HEIGHT,
  READ_MAX_LINES,
  ROW_COLOR_MS,
  ROW_GAP,
  ROW_GAP_NO_META,
  ROW_JOINT_GAP,
  ROW_PADDING_X,
  ROW_PADDING_Y,
  SEARCH_LINE_HEIGHT,
  SEARCH_MAX_LINES,
  SHIMMER_BAND,
  SHIMMER_MASK,
  SHIMMER_MS,
  TERMINAL_LINE_HEIGHT,
  TERMINAL_OUTPUT_MAX_HEIGHT,
  THINK_BODY_FONT_SIZE,
  THINK_BODY_INDENT,
  THINK_BODY_LINE_HEIGHT,
  THINK_BODY_MAX_HEIGHT,
  THINK_DOT_MARGIN,
  THINK_DOT_SIZE,
  THINK_FADE_WIDTH,
  THINK_FONT_SIZE,
  THINK_SUMMARY_LINE_HEIGHT,
  THINK_SWEEP_MASK,
  THINK_SWEEP_MS,
  TOOL_ICONS,
  TRANSCRIPT_IMAGE_SIZE,
  TURN_FOLD_GAP,
  TURN_FOLD_HEIGHT,
  TURN_MAX_WIDTH,
  WORKING_LINE_HEIGHT,
  WORKING_PADDING_BOTTOM,
  WORKING_PADDING_TOP,
  WORK_GAP,
  WORK_LINE_HEIGHT,
  beginQueueEdit,
  busy,
  cancelQueueEdit,
  collapsedFade,
  copiedRow,
  editingQueueRow,
  expandedCalls,
  expandedProcessGroups,
  expandedPrompts,
  expandedThoughts,
  expandedTurnFolds,
  hoveredRow,
  laneWidth,
  liveTitle,
  messageForeground,
  now,
  queueBusy,
  queueExpanded,
  queuedFollowUps,
  removeQueued,
  runStartedAt,
  runningThoughtId,
  sendQueuedNow,
  thinkFade,
  toggleOpen,
  toolTitle,
  transcriptDay,
} from "./appModel";

/** T3 Code's `UserTimelineRow`: our own turn, right-aligned in the lane, its bubble
 * 80% of the lane at most, and its timestamp and copy button revealed by the row's
 * hover. The parts of that row waiting on data nexo does not collect — attachments
 * and media, agent and automation attribution, checkpoints to revert to — are left
 * out rather than drawn empty. */
export function UserTurn(props: { row: () => TimelineRow }) {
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
          backgroundColor: palette.messageSurface,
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
export function SteerMarker() {
  return (
    <View
      testID="turn-steer-marker"
      tooltip={t("transcript.steered")}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, marginRight: 4 }}
    >
      <Image src={redo2Icon} style={{ width: 12, height: 12, tintColor: palette.mutedForeground }} />
      <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>Steer</Text>
    </View>
  );
}


/** The prompt itself: T3 Code's `UserMessageBody`, the same markdown body as the
 * reply but read with `lineBreaks` and with HTML shown as text, at 14pt on
 * 22.75pt leading — the colour T3 Code's markdown settles to on the message
 * surface. A prompt over 600 characters or 8 lines folds to `max-h-44`, its last
 * 28pt fading out behind a mask. The images the prompt carried sit above its
 * text, in the order they were sent. */
export function PromptBody(props: { row: () => TimelineRow }) {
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
                style={{ width: TRANSCRIPT_IMAGE_SIZE, height: TRANSCRIPT_IMAGE_SIZE, borderRadius: 8, backgroundColor: palette.muted }}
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
export function PromptFoldToggle(props: { row: () => TimelineRow }) {
  const open = () => expandedPrompts().includes(props.row().id);
  return (
    <View
      testID={`turn-fold-${props.row().id}`}
      onPress={() => togglePromptFold(props.row().id)}
      accessibilityLabel={open() ? t("transcript.showLess") : t("transcript.showFull")}
      hoverStyle={{ backgroundColor: palette.accent }}
      style={{
        height: 24,
        marginLeft: -4,
        paddingHorizontal: 7,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{open() ? t("transcript.showLess") : t("transcript.showFull")}</Text>
    </View>
  );
}


/** What a turn offers: when it was sent, and its text on the clipboard. T3 Code
 * adds `Edit from here` and a prompt link; nexo has no checkpoints to rewind to and
 * no host to link a prompt to, so neither is faked. */
export function TurnActions(props: { row: () => TimelineRow }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <If when={props.row().at}>{(at) => (
        <Text
          testID={`turn-time-${props.row().id}`}
          tooltip={formatPromptTimestampTooltip(at())}
          style={{ color: palette.mutedForeground, fontSize: 12, fontVariant: ["tabular-nums"] }}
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
export function CopyPromptButton(props: { row: () => TimelineRow }) {
  const copied = () => copiedRow() === props.row().id;
  return (
    <View
      testID={`turn-copy-${props.row().id}`}
      onPress={() => copyPrompt(props.row().id, props.row().text)}
      accessibilityLabel={t("transcript.copyMessage")}
      tooltip={copied() ? t("transcript.copied") : t("transcript.copyMessage")}
      hoverStyle={{ backgroundColor: palette.accent }}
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
        style={{ width: 12, height: 12, tintColor: copied() ? palette.foreground : palette.mutedForeground }}
      />
    </View>
  );
}


/** One cell of the transcript list. A cell is reused for another row once it
 * scrolls away, and its JSX was made once — so the cell re-keys its row: `Each`
 * keeps rows by key, so a new id means a fresh turn. What a turn remembers (hover,
 * fold, copy) lives in the signals keyed by row id, never in the cell. */
export function TimelineCell(props: { item: () => TranscriptItem }) {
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
export function workingLabel(): string {
  const started = runStartedAt();
  return started === null
    ? t("transcript.working")
    : t("transcript.workingFor", { duration: formatWorkingDuration(now() - started) });
}


/** T3 Code's working row: while a run is going, one line under the transcript
 * says how long it has been at it, over a hairline. */
export function WorkingRow() {
  return (
    <If when={busy()}>
      <View
        style={{
          width: "100%",
          borderBottomWidth: 1,
          borderBottomColor: palette.border,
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
export function ThinkRow(props: { row: () => ThoughtRow; running: boolean }) {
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
  const label = computed(() => (hover() ? palette.foreground : palette.mutedForeground));
  let bodyRef: ScrollRef | null = null;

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
        {t("transcript.think")}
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
        accessibilityLabel={t("transcript.think")}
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
              base={() => line(label(), palette.secondaryLabel, `think-summary-${row().id}`)}
              copy={() => line(palette.foreground, palette.foreground, undefined)}
            />
          </If>
          <If when={!running()}>
            <View style={{ flex: 1, minWidth: 0 }}>{line(label(), palette.secondaryLabel, `think-summary-${row().id}`)}</View>
          </If>
        </View>
        {/* DSH's expanded body: the whole thought in the secondary tier,
         * indented under the title, capped at T3 Code's reasoning height and
         * scrolled inside itself. */}
        <If when={open()}>
          <Scroll
            testID={`think-scroll-${row().id}`}
            scrollsToTop={false}
            ref={(node) => {
              bodyRef = node;
            }}
            style={{
              maxHeight: THINK_BODY_MAX_HEIGHT,
              paddingLeft: THINK_BODY_INDENT,
              paddingTop: 4,
              paddingBottom: 4,
              minWidth: 0,
            }}
          >
            <Text
              testID={`think-details-${row().id}`}
              style={{ color: messageForeground(), fontSize: THINK_BODY_FONT_SIZE, lineHeight: THINK_BODY_LINE_HEIGHT }}
              onLayout={() => {
                if (running()) bodyRef?.scrollToEnd();
              }}
            >
              {text()}
            </Text>
          </Scroll>
        </If>
        <If when={open()}>
          <Text
            testID={`think-collapse-${row().id}`}
            style={{
              marginLeft: THINK_BODY_INDENT,
              marginTop: 2,
              color: palette.mutedForeground,
              fontSize: 12,
              lineHeight: 18,
            }}
          >
            {t("transcript.showLess")}
          </Text>
        </If>
      </View>
    </If>
  );
}


/** DSH's `TextShimmer` over the Think row: the same line again, in the
 * full-strength colour, inside a masked band that crosses it in 1.5s. The band
 * moves one way and the copy the other, so the bright glyphs sit exactly over
 * the muted ones while the highlight passes through. */
export function ThinkSweep(props: { base: () => JSX.Element; copy: () => JSX.Element }) {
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
export function DisclosureLeading(props: {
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
export function StepProcessGroup(props: { row: () => ProcessRow }) {
  /* The group grows while its turn runs — members land, the title follows — so
   * everything is read from `row()` where it is drawn. */
  const row = () => props.row();
  /* T3 Code renders one work entry directly and only summarizes a group of two
   * or more. A lone command then reads as the command it was, not "Ran command". */
  const single = computed(() => (row().items.length === 1 ? row().items[0]! : null));
  const flow = () => ({
    width: "100%" as const,
    flexDirection: "column" as const,
    /* DSH's flow gaps: a running group sits 4pt under the prompt, a closed
     * one 16pt under its turn's fold row — and 4pt under the reply it
     * followed, where the reply is the row above it. */
    marginTop: row().running || row().seat === "reply" ? PROCESS_FLOW_GAP : TURN_FOLD_GAP,
    marginBottom: GROUP_BODY_GAP,
  });
  let bodyRef: ScrollRef | null = null;
  const open = () => expandedProcessGroups().includes(row().id);
  const hover = signal(false);
  const color = computed(() => (hover() ? palette.foreground : palette.mutedForeground));
  const activity = computed<ProcessActivity | "thinking">(
    () => (row().running ? row().activity : row().counts[0]?.kind ?? "thinking"),
  );
  const title = computed(() => {
    if (!row().running) return processGroupTitle(row());
    const label = liveTitle(row().activity);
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
    <>
      <If when={single() !== null}>
        <View style={flow()}>
            <GroupItem item={() => single()!} labelOnly />
        </View>
      </If>
      <If when={single() === null}>
        <View
          style={flow()}
          onMouseEnter={() => hover.set(true)}
          onMouseLeave={() => {
            if (hover()) hover.set(false);
          }}
        >
          <View
            testID={`process-group-${row().id}`}
            accessibilityLabel={thinkingOnly() ? t("transcript.think") : title()}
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
                copy={() => titleLine(palette.foreground, undefined)}
              />
            </If>
            <If when={!row().running}>{titleLine(color(), `process-title-${row().id}`)}</If>
          </View>
          <If when={open()}>
            <Scroll
              testID={`process-body-${row().id}`}
              scrollsToTop={false}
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
      </If>
    </>
  );
}


/** One member of a group body: a thought or a call, each its own disclosure.
 * The list hands over one accessor for both kinds; which it is decides the row. */
export function GroupItem(props: { item: () => ThoughtRow | CallRow; labelOnly?: boolean }) {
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
        <ToolRowView call={() => props.item() as CallRow} labelOnly={props.labelOnly} />
      </If>
    </>
  );
}


/** The fold a closed turn puts above its groups — DeepSeek Harness's
 * `TurnProcessNodeView`: "Completed in 12s" over a hairline, 16pt of air above,
 * the duration in the code face, the chevron turning as it opens. */
export function TurnFoldRowView(props: { row: () => TurnFoldRow }) {
  const row = () => props.row();
  const open = () => expandedTurnFolds().includes(row().id);
  const hover = signal(false);
  const color = computed(() => (hover() ? palette.foreground : palette.mutedForeground));
  const completed = () => {
    const duration = row().durationMs;
    if (duration === null) return t("transcript.completed");
    return [t("transcript.completedInPrefix"), formatRunDuration(duration), t("transcript.completedInSuffix")]
      .filter((part) => part !== "")
      .join(" ");
  };
  return (
    <View
      testID={`turn-fold-${row().turnId}`}
      accessibilityLabel={completed()}
      onPress={() => {
        toggleOpen(expandedTurnFolds, (ids) => expandedTurnFolds.set(ids), row().id);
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
        gap: 4,
        borderBottomWidth: 0.5,
        borderBottomColor: palette.border,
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
        {row().durationMs === null ? t("transcript.completed") : t("transcript.completedInPrefix")}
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
      <If when={row().durationMs}>{() => (
        <Text
          style={{
            color: color(),
            fontSize: GROUP_TITLE_FONT_SIZE,
            lineHeight: WORK_LINE_HEIGHT,
            flexShrink: 0,
          }}
        >
          {t("transcript.completedInSuffix")}
        </Text>
      )}</If>
      <Image
        src={dshChevronIcon}
        style={{
          width: 14,
          height: 14,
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
export function ToolRowView(props: { call: () => CallRow; labelOnly?: boolean }) {
  const call = () => props.call();
  const open = () => expandedCalls().includes(call().id);
  const hover = signal(false);
  const color = computed(() => (hover() ? palette.foreground : palette.mutedForeground));
  const summary = computed(() => {
    const output = call().output;
    return call().failed && output !== undefined ? firstLine(output) : call().label;
  });
  const diff = call().diff;
  const statColor = () => (open() || hover() ? undefined : color());
  const labelOnly = () => props.labelOnly === true;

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
        {toolTitle(call().variant)}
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
            backgroundColor: palette.mutedForeground,
          }}
        />
        <Text
          testID={testId}
          style={{
            color: call().failed ? palette.error : color(),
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
          color: palette.foreground,
          fontSize: THINK_FONT_SIZE,
          lineHeight: WORK_LINE_HEIGHT,
          flexShrink: 0,
        }}
      >
        {toolTitle(call().variant)}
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
            backgroundColor: palette.mutedForeground,
          }}
        />
        <Text
          style={{
            color: call().failed ? palette.error : palette.foreground,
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
  const singleHeader = (testId: string | undefined, headerColor: string) => (
    <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" }}>
      <Text
        testID={testId}
        style={{
          color: call().failed ? palette.error : headerColor,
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
    </View>
  );

  return (
    <View
      testID={`tool-row-${call().id}`}
      accessibilityLabel={toolTitle(call().variant)}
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
          <ThinkSweep
            base={() =>
              labelOnly()
                ? singleHeader(`tool-summary-${call().id}`, color())
                : headerGroup(`tool-summary-${call().id}`)
            }
            copy={() =>
              labelOnly() ? singleHeader(undefined, palette.foreground) : headerCopy()
            }
          />
        </If>
        <If when={!call().running}>
          {labelOnly()
            ? singleHeader(`tool-summary-${call().id}`, color())
            : headerGroup(`tool-summary-${call().id}`)}
        </If>
        <If when={diff !== undefined && diff.added + diff.removed > 0}>
          <View style={{ flexDirection: "row", marginLeft: 10, flexShrink: 0 }}>
            <Text
              testID={`tool-diffstat-${call().id}`}
              style={{
                color: statColor() ?? palette.success,
                fontFamily: "monospace",
                fontSize: 11,
                lineHeight: WORK_LINE_HEIGHT,
              }}
            >
              +{diff!.added}
            </Text>
            <Text
              style={{
                color: statColor() ?? palette.error,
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
export function ToolCard(props: { call: () => CallRow }) {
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
export function cardSurface() {
  return {
    marginLeft: CARD_INDENT,
    marginRight: 0,
    marginTop: 4,
    marginBottom: 4,
    backgroundColor: palette.codeBackground,
    borderRadius: 16,
    overflow: "hidden" as const,
  };
}


/** The terminal card: the command over a `$` in the 30pt gutter, a failure
 * pill at its end, and the output scrolling under a hairline, capped at 224pt. */
export function TerminalCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  return (
    <View
      testID={`tool-card-${call().id}`}
      style={{
        ...cardSurface(),
        borderWidth: 0.5,
        borderColor: palette.border,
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
          borderBottomColor: palette.border,
        }}
      >
        <Text
          style={{
            position: "absolute",
            left: 12,
            top: 9,
            color: palette.mutedForeground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: TERMINAL_LINE_HEIGHT,
          }}
        >
          $
        </Text>
        <Text
          style={{
            color: palette.foreground,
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
              color: palette.error,
              backgroundColor: palette.codeHeader,
              borderRadius: 999,
              paddingHorizontal: 8,
              fontSize: 12,
              lineHeight: TERMINAL_LINE_HEIGHT,
              flexShrink: 0,
            }}
          >
            {t("transcript.failed")}
          </Text>
        </If>
      </View>
      <Scroll scrollsToTop={false} style={{ maxHeight: TERMINAL_OUTPUT_MAX_HEIGHT, padding: 12, paddingLeft: 30 }}>
        <Text
          style={{
            color: call().output === undefined ? palette.mutedForeground : palette.foreground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: TERMINAL_LINE_HEIGHT,
          }}
        >
          {call().output ?? t("transcript.noOutput")}
        </Text>
      </Scroll>
    </View>
  );
}


/** The diff card: the path in the toolbar, then the touched lines — removals
 * and adds tinted and ruled at the left, three lines of context around each
 * hunk — head and tail kept, the middle behind "… N more lines". */
export function DiffCard(props: { call: () => CallRow }) {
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
            color: palette.mutedForeground,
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
          const tint = kind === "add" ? palette.success : kind === "remove" ? palette.error : undefined;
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
                  kind === "add" ? palette.diffAdditionSurface : kind === "remove" ? palette.diffDeletionSurface : "rgba(0,0,0,0)",
              }}
            >
              <Text
                style={{
                  color:
                    kind === "add"
                      ? palette.success
                      : kind === "remove"
                        ? palette.error
                        : kind === "gap"
                          ? palette.mutedForeground
                          : palette.foreground,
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
              color: palette.mutedForeground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: DIFF_LINE_HEIGHT,
            }}
          >
            {shown().hidden === 1 ? t("transcript.moreLines.one", { count: shown().hidden }) : t("transcript.moreLines.many", { count: shown().hidden })}
          </Text>
        </View>
      </If>
    </View>
  );
}


/** The read card: the path and the window note in the toolbar, then the lines
 * under their own numbers in the gutter, head and tail kept past eight. */
export function ReadCard(props: { call: () => CallRow }) {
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
            color: palette.mutedForeground,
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
              color: palette.mutedForeground,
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
                color: palette.mutedForeground,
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
                color: palette.foreground,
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
              color: palette.mutedForeground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: CARD_LINE_HEIGHT,
            }}
          >
            {shown().hidden === 1 ? t("transcript.moreLines.one", { count: shown().hidden }) : t("transcript.moreLines.many", { count: shown().hidden })}
          </Text>
        </View>
      </If>
    </View>
  );
}


/** The search card: the pattern and the count over the banner tint, then the
 * results in the code face, head and tail kept past eight. */
export function SearchCard(props: { call: () => CallRow }) {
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
          backgroundColor: palette.codeHeader,
        }}
      >
        <Text
          style={{
            color: palette.foreground,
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
              color: palette.foreground,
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
              color: palette.mutedForeground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: SEARCH_LINE_HEIGHT,
            }}
          >
            {shown().hidden === 1 ? t("transcript.moreLines.one", { count: shown().hidden }) : t("transcript.moreLines.many", { count: shown().hidden })}
          </Text>
        </View>
      </If>
    </View>
  );
}


/** The generic card: the arguments as IN, what the tool printed as OUT, each in
 * its own scroll, over a hairline — DeepSeek Harness's `ioCard`. */
export function IoCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  return (
    <View
      testID={`tool-card-${call().id}`}
      style={{
        ...cardSurface(),
        borderWidth: 0.5,
        borderColor: palette.border,
        flexDirection: "column",
      }}
    >
      <If when={call().input !== ""}>
        <View style={{ flexDirection: "row", gap: 14, padding: 12, alignItems: "flex-start" }}>
          <Text
            style={{
              color: palette.mutedForeground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: IO_LINE_HEIGHT,
              flexShrink: 0,
            }}
          >
            IN
          </Text>
          <Scroll scrollsToTop={false} style={{ flex: 1, minWidth: 0, maxHeight: 150 }}>
            <Text
              style={{
                color: palette.foreground,
                fontFamily: "monospace",
                fontSize: CARD_FONT_SIZE,
                lineHeight: IO_LINE_HEIGHT,
              }}
            >
              {call().input}
            </Text>
          </Scroll>
        </View>
        <View style={{ height: 0.5, backgroundColor: palette.border }} />
      </If>
      <View style={{ flexDirection: "row", gap: 14, padding: 12, alignItems: "flex-start" }}>
        <Text
          style={{
            color: palette.mutedForeground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: IO_LINE_HEIGHT,
            flexShrink: 0,
          }}
        >
          OUT
        </Text>
        <Scroll scrollsToTop={false} style={{ flex: 1, minWidth: 0, maxHeight: 150 }}>
          <Text
            style={{
              color: call().failed ? palette.error : palette.foreground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: IO_LINE_HEIGHT,
            }}
          >
            {call().output ?? (call().running ? t("transcript.running") : t("transcript.noOutput"))}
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
export function LiveLabel(props: { label: string; testId: string }) {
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
          color: palette.secondaryLabel,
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
export function AssistantTurn(props: { row: () => TimelineRow }) {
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
        {/* If keeps this branch while tokens arrive and the message settles.
         * A dynamic ternary would recreate TextView on every row update. */}
        <If when={row().text !== "" || row().live} else={
          <Text
            testID={`assistant-text-${row().id}`}
            style={{ color: messageForeground(), fontSize: PROMPT_FONT_SIZE, lineHeight: PROMPT_LINE_HEIGHT }}
          >
            {t("transcript.emptyResponse")}
          </Text>
        }>
          <MarkdownBody
            text={row().text}
            testID={`assistant-text-${row().live ? LIVE_ROW_ID : row().id}`}
            streaming={row().live}
          />
        </If>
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
export function AssistantMeta(props: { row: () => TimelineRow }) {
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
      <If when={tokenRateLabel(props.row().outputTokens, props.row().durationMs)}>
        {(rate) => (
          <Text
            testID={`turn-rate-${props.row().id}`}
            tooltip={t("transcript.tokenRateTooltip", {
              tokens: props.row().outputTokens ?? 0,
              seconds: ((props.row().durationMs ?? 0) / 1000).toFixed(1),
            })}
            style={{ color: palette.mutedForeground, fontSize: 12, fontVariant: ["tabular-nums"] }}
          >
            {rate()}
          </Text>
        )}
      </If>
      <If when={props.row().at}>{(at) => (
        <Text
          testID={`turn-time-${props.row().id}`}
          tooltip={formatPromptTimestampTooltip(at())}
          style={{ color: palette.mutedForeground, fontSize: 12, fontVariant: ["tabular-nums"] }}
        >
          {formatPromptTime(at(), transcriptDay())}
        </Text>
      )}</If>
    </View>
  );
}


/** Open or fold one long prompt; the fold is per row, as T3 Code's is. */
export function togglePromptFold(id: string) {
  const open = expandedPrompts();
  expandedPrompts.set(open.includes(id) ? open.filter((row) => row !== id) : [...open, id]);
}


export function copyPrompt(id: string, text: string) {
  void Clipboard.writeText(text).then(() => {
    copiedRow.set(id);
    setTimeout(() => {
      if (copiedRow() === id) copiedRow.set(null);
    }, COPY_FEEDBACK_MS);
  });
}


/* T3 Code's `QueuedRunsControl`: queued prompts wear their sent form with a
 * dashed edge, and each row can be sent now, edited, or removed. What the card
 * holds is `queuedFollowUps` — the prompts that wait for the whole turn, since a
 * steering prompt is already a row of the transcript.
 * Every signal is read where it is used, never held in a local: a component's
 * body runs once, and only these expressions re-run. */
export function QueuedRuns() {
  const rows = () => queuedFollowUps();
  return (
    <If when={rows().length > 0 || editingQueueRow() !== null}>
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
        <Each of={visibleQueueRows(rows(), queueExpanded())} key={(row) => `${row.kind}-${row.index}`}>
          {(row) => <QueuedRunRow row={row()} />}
        </Each>
        {/* The row being rewritten left Pi's queue, but T3 Code keeps showing it
         * until the edit is saved or cancelled, so its Cancel stays reachable. */}
        <If when={editingQueueRow() !== null}>
          <QueuedRunRow row={editingQueueRow()!} />
        </If>
        <If when={rows().length > QUEUE_VISIBLE_ROWS}>
          <View
            onPress={() => queueExpanded.set(!queueExpanded())}
            class="flex-row items-center"
            style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4, paddingBottom: 4 }}
          >
            <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>
              {queueExpanded() ? t("transcript.showLess") : t("transcript.showAllQueued", { count: rows().length })}
            </Text>
          </View>
        </If>
      </View>
    </If>
  );
}


export function isEditingQueueRow(row: QueuedPrompt): boolean {
  const editing = editingQueueRow();
  return editing !== null && editing.kind === row.kind && editing.index === row.index;
}


export function QueuedRunRow(props: { row: QueuedPrompt }) {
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
          borderColor: isEditingQueueRow(props.row) ? withAlpha(palette.primary, 0.6) : withAlpha(palette.mutedForeground, 0.4),
          borderRadius: 16,
          paddingHorizontal: 12,
          paddingVertical: 8,
        }}
      >
        <Text
          style={{
            color: isEditingQueueRow(props.row) ? palette.foreground : palette.mutedForeground,
            fontSize: 14,
            lineHeight: 20,
          }}
        >
          {props.row.text}
        </Text>
      </View>
      <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 2, paddingRight: 4 }}>
        <Text style={{ color: palette.secondaryLabel, fontSize: 11, paddingHorizontal: 4 }}>
          {props.row.kind === "steering" ? t("transcript.thisTurn") : t("transcript.afterIt")}
        </Text>
        <If when={isEditingQueueRow(props.row)}>
          <Text style={{ color: palette.mutedForeground, fontSize: 12, paddingHorizontal: 4 }}>{t("transcript.editingInComposer")}</Text>
          <QueueAction label={t("common.cancel")} onPress={cancelQueueEdit} />
        </If>
        <If when={!isEditingQueueRow(props.row)}>
          <QueueAction icon={arrowUpIcon} label={t("transcript.sendNow")} onPress={() => sendQueuedNow(props.row)} disabled={() => queueBusy()} />
          <QueueAction
            icon={pencilIcon}
            accessibilityLabel={t("transcript.editQueued")}
            onPress={() => beginQueueEdit(props.row)}
            disabled={() => queueBusy() || editingQueueRow() !== null}
          />
          <QueueAction icon={xIcon} accessibilityLabel={t("transcript.removeFromQueue")} onPress={() => removeQueued(props.row)} disabled={() => queueBusy()} />
        </If>
      </View>
    </View>
  );
}


/** A row action of T3 Code's queue: `size="xs"` ghost, or `icon-xs` without a label. */
export function QueueAction(props: {
  icon?: ImageAsset;
  label?: string;
  accessibilityLabel?: string;
  onPress: () => void;
  /** Read where it is used: a component's body runs once, so a value held here
   * would never dim or brighten again. */
  disabled?: () => boolean;
}) {
  const tint = () => (props.disabled?.() === true ? palette.secondaryLabel : palette.mutedForeground);
  return (
    <View
      onPress={props.onPress}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      class="flex-row items-center"
      hoverStyle={{ backgroundColor: palette.accent }}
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

