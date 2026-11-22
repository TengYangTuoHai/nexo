/**
 * The window's smallest pieces: marks, buttons and the labels a section is drawn
 * with. Both presenters use them.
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
} from "./appModel";

/** T3 Code's `ProjectMonogram`: a project's two letters on a tile tinted with the
 * colour its name hashes to. Its own SVG squeezes one or two glyphs into the same
 * square with `textLength`; here the size follows the count, which is the same
 * result without a second text engine. */
export const MONO_FONT = "Menlo";

export function ProjectMark(props: { name: string; size: number; testID?: string }) {
  const mark = () => projectMark(props.name);
  const glyphs = () => Array.from(mark().monogram).length;
  return (
    <View
      testID={props.testID}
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
export function WorkingSpinner(props: { size: number; tint: string; testID?: string }) {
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


export function IconGlyph(props: { src: ImageAsset; size?: number; tint?: string }) {
  return (
    <View class="h-8 w-8 shrink-0 items-center justify-center" style={{ width: 32, height: 32, flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
      <Image src={props.src} style={{ width: props.size ?? 17, height: props.size ?? 17, tintColor: props.tint ?? palette.iconMuted }} />
    </View>
  );
}


/** Pi's colorful pixel mark (coral, blue, yellow): pi.dev/logo-auto.svg. */
export function PiMark(props: { size: number; src?: ImageAsset; tint?: string }) {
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


export function IconButton(props: {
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
      <Image src={props.src} style={{ width: 17, height: 17, tintColor: props.tint ?? palette.iconMuted }} />
    </View>
  );
}


export function MenuRow(props: {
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
        <Text style={{ color: palette.iconMuted, fontSize: 17, width: 18 }}>{props.icon}</Text>
      </If>
      <If when={props.iconSrc !== undefined}>
        <View style={{ width: 18, alignItems: "center" }}>
          <PiMark size={16} src={props.iconSrc} tint={props.iconTint} />
        </View>
      </If>
      <Text style={{ color: palette.foreground, fontSize: 15, flex: 1 }}>{props.title}</Text>
      {props.trailing ? <Text style={{ color: palette.mutedForeground, fontSize: 14 }}>{props.trailing}</Text> : null}
    </View>
  );
}


export function SectionHeader(props: { id: string; label: string; count: number; expanded?: boolean; onToggle?: () => void }) {
  return (
    <View
      testID={`sidebar-section-${props.id}`}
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
      <Text style={{ color: palette.secondaryLabel, fontSize: 11, fontWeight: "700", letterSpacing: 0.6 }}>{props.label}</Text>
      <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={{ color: palette.secondaryLabel, fontSize: 11 }}>{props.count}</Text>
        <If when={props.onToggle !== undefined}>
          <Text style={{ color: palette.secondaryLabel, fontSize: 11 }}>{props.expanded ? "⌄" : "›"}</Text>
        </If>
      </View>
    </View>
  );
}

