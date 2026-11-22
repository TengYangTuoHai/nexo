/**
 * The window's model: what the app knows and what it can do, with no rendering in
 * it. The desktop shell (`App.tsx`) and the phone shell (`src/mobile/`) draw the
 * same state, so it lives here rather than in either one.
 */

import { cleanup, Clipboard, computed, createAnimatedValue, createMotion, Easing, effect, Image, keymap, LayoutAnimation, List, localeSettings, mount, Picker, signal, Scroll, Text, View, windowSize } from "nsh";
import type { ImageAsset, JSX, ListRef, PressEvent, ScrollRef, ViewRef } from "nsh";
import { Dialog, HoverCard, Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { currentWindow, isAvailable, Menu, titleBar } from "nsh/desktop";
import type { MenuItem } from "nsh/desktop";
import { Bootstrap } from "nexo/native";
import { localDaemon } from "./platform";
import { DaemonCommands, DaemonFailure, submissionFailureDetails } from "./daemonCommands";
import type { HarnessCredential, SubmitInput } from "./daemonCommands";
import { SubmissionDraft } from "./composerSubmission";
import { formatTerminalContexts, promptWithTerminalContext, TERMINAL_CONTEXT_LIMIT } from "./terminalContext";
import type { TerminalContext } from "./terminalContext";
import { ThreadSubscription } from "./threadSubscription";
import { DEFAULT_PROJECT_ID } from "./protocol";
import type { AgentKind, Project, PromptImage, SubmissionAccepted } from "./protocol";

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
import { AGENT_CHOICES, agentMark } from "./agents";
import {
  availableAgentPresets,
  beginAgentPresetsRead,
  clearAgentPresets,
  failAgentPresets,
  closeAgentPresetsMenu,
  defaultAgentPreset,
  noteAgentPresets,
  selectedAgentPreset,
  type AgentPresetChoice,
} from "./agentPresets";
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
  defaultWorkModeFor,
  modeLabel,
  noteWorkModes,
  permissionsMenu,
  workModeOption,
  workModeCatalogAgent,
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
  clearCatalogFetching,
  clearThinkingLevels,
  catalogModels,
  catalogModelName,
  catalogProblem,
  declaredLevels,
  modelTriggerName,
  noteAvailableModels,
  noteCachedModels,
  noteThinkingLevels,
  setCatalogFetching,
  thinkingLevelLabel,
  type CatalogModel,
} from "./modelCatalog";
import { readStoredFavorites } from "./modelFavorites";
import {
  forgetModel,
  forgetThinkingLevel,
  preferredAgent,
  preferredModel,
  preferredThinkingLevel,
  preferredWorkMode,
  readStoredPreference,
  rememberAgent,
  rememberModel,
  rememberThinkingLevel,
  rememberWorkMode,
} from "./sessionPreference";
import { activeThreadId, hasRunInFlight, liveBackgroundJobs, setActiveThread, sidebarRunStatus } from "./threads";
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

/** The app draws its own title bar, so the system's bar goes away; the window
 * controls stay in the area `titleBar()` reports. T3 Code's `--workspace-topbar-
 * height` is 52pt, and its sidebar header and chat header share it. macOS answers
 * a request above 44pt with its regular chrome — 66pt tall, 40pt for a shorter
 * one — so 52 is not a height this window can have; the bars take what AppKit
 * actually gives them, from one constant, which keeps them on the same line. */
export const BAR_HEIGHT = 66;
/** The bar's height at the platform's actual value, which the window's request for
 * a bar of `BAR_HEIGHT` can round. */
export const barHeight = () => titleBar().height || BAR_HEIGHT;
/** T3 Code's `--workspace-gutter` at `sm` and up: 1.25rem, the header's padding. */
export const GUTTER = 20;
/** T3 Code's `--thread-details-panel-width`: 17.5rem. */
export const DETAILS_WIDTH = 280;

/* The environments. Each one runs its own daemon, so there is one socket and one
 * shell subscription per environment, and a row says which daemon owns it. The
 * daemon owns the Pi processes: a thread's process starts where its row says it
 * runs, and the GUI never talks to Pi itself. */
export const bootstrap = new Bootstrap();
/** The state directory this window's local daemon uses, for failure details. */
export const stateDirectory = signal("");
/** The environment the next new thread starts in when it has no project. T3 Code's
 * composer "Run on"; opening a thread points it at that thread's environment. */
export const draftEnvironment = signal<EnvironmentId>(localDaemon ? LOCAL_ENVIRONMENT : "");
/** A thread a notification asked for before the window could show it. A press can
 * open the app, and the thread's daemon takes a moment to answer; this is the one
 * thing kept across that gap. */
export const requestedThread = signal<{ environmentId: EnvironmentId; threadId: string } | null>(null);
/** The environment whose rows this window is looking at. A thread's environment
 * wins; with no thread, the draft's does. */
export const activeEnvironmentId = computed<EnvironmentId>(() => {
  const id = activeThreadId();
  if (id !== null) {
    const shell = projectedShell(id);
    if (shell !== null) return shell.environmentId;
  }
  return draftEnvironment();
});
/** The directory that environment's daemon works in. A local daemon reports the
 * checkout it was started in; a remote one reports its own home. */
export const homeDirectory = computed(() => environmentSession(activeEnvironmentId())?.workingDirectory ?? "");
/** The selected environment's connection, mapped to what the UI says. `live` is
 * the only state where a prompt can go out for that environment. */
export const connection = computed(() => {
  const session = environmentSession(activeEnvironmentId());
  if (session === undefined || session === null) return "disconnected";
  if (session.status === "live") return "ready";
  if (session.status === "down") return "disconnected";
  return "starting";
});
/** One command failure, shown until the next action clears it. It is the window's
 * own error, unlike an environment's connection error, which belongs to the row. */
export const connectionError = signal("");
/** A native startup failure is independent of command errors. Opening settings
 * must not overwrite its cause, and only a new startup attempt clears it. */
export const startupFailure = signal<StartupProblem | null>(null);
/** Ticks so the working-exit grace and the row timestamps stay current. */
export const now = signal(Date.now());
export const draft = signal("");
const terminalDrafts = signal(new Map<string, readonly TerminalContext[]>());
const emptyTerminalDraft: readonly TerminalContext[] = [];
const terminalDraftKey = (environment: EnvironmentId, id: string) => JSON.stringify([environment, id]);
const activeTerminalDraftKey = computed(() => {
  const shell = currentShell();
  return shell === null ? null : terminalDraftKey(shell.environmentId, shell.id);
});
export const draftTerminalContexts = computed(() => {
  const key = activeTerminalDraftKey();
  return key === null ? emptyTerminalDraft : terminalDrafts().get(key) ?? emptyTerminalDraft;
});
export const draftTerminalContextText = computed(() => formatTerminalContexts(draftTerminalContexts()));
export const focusComposerRequest = signal(0);
let nextTerminalContext = 0;

function setTerminalDraft(key: string, contexts: readonly TerminalContext[]): void {
  const drafts = new Map(terminalDrafts());
  if (contexts.length > 0) drafts.set(key, contexts);
  else drafts.delete(key);
  terminalDrafts.set(drafts);
}

export function addDraftTerminalContext(key: string, terminalId: string, label: string, text: string): void {
  if (key !== activeTerminalDraftKey() || !text) return;
  const contexts = draftTerminalContexts();
  if (!contexts.some((context) => context.terminalId === terminalId && context.text === text)) {
    if (contexts.length >= TERMINAL_CONTEXT_LIMIT) {
      connectionError.set(t("terminal.contextLimit", { limit: TERMINAL_CONTEXT_LIMIT }));
      return;
    }
    ++composerRevision;
    setTerminalDraft(key, [...contexts, { id: String(++nextTerminalContext), terminalId, label, text }]);
  }
  focusComposerRequest.set(focusComposerRequest() + 1);
}

export function removeDraftTerminalContext(id: string): void {
  const key = activeTerminalDraftKey();
  if (key === null) return;
  ++composerRevision;
  setTerminalDraft(key, draftTerminalContexts().filter((context) => context.id !== id));
}

/** Images pasted or picked into the draft. They travel with its text: a send takes
 * both, and an image that cannot go says why in `draftImageError` instead of
 * disappearing. */
export const draftImages = signal<ComposerImage[]>([]);
/** Input/navigation revisions protect a submission's snapshot from later editing. */
let composerView = 0;
let composerRevision = 0;
/** The current input still explicitly asks for initial options after a known
 * undispatched failure. The next attempt reads the current selection afresh. */
let composerNeedsInitialSelection = false;
type SubmissionIdentity = Pick<SubmissionAccepted, "threadId" | "runId" | "messageId">;
type ComposerAttempt = {
  input: SubmissionDraft<ComposerImage>;
  environment: EnvironmentId;
  originThread: string | null;
  daemon: DaemonCommands;
  payload: SubmitInput;
  accepted: SubmissionIdentity | null;
  token: object;
  project: Promise<string | null>;
  contexts: readonly TerminalContext[];
};
const submissionTransport = signal<{ token: object; view: number; accepted: SubmissionIdentity | null } | null>(null);

export function changeComposerDraft(value: string): void {
  ++composerRevision;
  draft.set(value);
}

function leaveSubmissionComposer(): void {
  ++composerView;
  composerNeedsInitialSelection = false;
  submissionTransport.set(null);
}

/** Only the transport gap is local. Once the daemon's run arrives it decides
 * whether the composer is preparing, running or ready for another turn. */
export const submissionTransportPending = computed(() => {
  const guard = submissionTransport();
  if (guard === null || guard.view !== composerView) return false;
  return guard.accepted === null
    || projectedShell(guard.accepted.threadId)?.latestRunId !== guard.accepted.runId;
});
export const submissionPreparation = computed(() => {
  const status = currentShell()?.activityRunStatus;
  return status === "preparing" || status === "starting" ? status : null;
});
export const submissionLocked = computed(() => submissionTransportPending() || submissionPreparation() !== null);
export function threadSubmissionPreparing(id: string): boolean {
  const status = projectedShell(id)?.activityRunStatus;
  return status === "preparing" || status === "starting"
    || (activeThreadId() === id && submissionTransportPending());
}
/** The last image a paste refused, and why. Cleared by the next paste or removal. */
export const draftImageError = signal<string | null>(null);
/** Names one draft image. The ids only have to tell one from another while the
 * draft holds them; the daemon mints nothing for an attachment. */
export let nextDraftImageId = 0;
/** Whether the thread on screen has a run going. Read from the daemon's row — the
 * run's status is what says so, including the `queued` stretch between a send and
 * Pi's `agent_start` — so there is no second, optimistic copy of it here. */
export const busy = computed(() => {
  const id = activeThreadId();
  const shell = id === null ? null : projectedShell(id);
  return shell !== null && isThreadWorking(shell, now());
});
/** Whether a turn is in flight, without the exit grace `busy` keeps for the shelves.
 *
 * What the composer offers is decided here: steering is the one way to say something
 * into a turn, and Pi holds a steer until the run it was aimed at reaches its next
 * step. A turn that already ended has no next step, so a prompt offered as a steer
 * into it would wait in Pi's queue instead of running. */
export const runInFlight = computed(() => {
  const id = activeThreadId();
  const shell = id === null ? null : projectedShell(id);
  return shell !== null && hasRunInFlight(shell);
});
/** ⌘/Ctrl held on the primary button, which flips steer and queue as T3 Code's does. */
export const alternateModifier = signal(false);
/** Which recalled prompt the draft holds (null: the draft is the user's own). */
export const historyIndex = signal<number | null>(null);
/** The thread on screen's queue, as the daemon mirrors it. Pi reports both queues
 * in full, so the newest one is the whole answer; the ids it carries are what
 * "Send now" addresses a row by. */
export const queue = computed(() => {
  const id = activeThreadId();
  return id === null ? [] : projectedQueue(id);
});
/** The prompts Pi holds for the running turn: already the user's words, so the
 * transcript draws them where they were said. */
export const pendingSteers = computed(() => pendingSteerRows(queue()));
/** The queue card's rows: the prompts that wait for the whole turn, which is what
 * keeps them out of the transcript until they run. */
export const queuedFollowUps = computed(() => followUpRows(queue()));
/** A queued prompt whose text is sitting in the composer to be rewritten. */
export const editingQueueRow = signal<QueuedPrompt | null>(null);
/** A queue change is in flight. The daemon answers a replacement with the queue it
 * ended up holding, so this only stops two edits being sent at once; the mirror
 * itself is the daemon's, not something this window waits to agree with. */
export const queueBusy = signal(false);
/** T3 Code collapses a long queue to two rows until you open it. */
export const queueExpanded = signal(false);
export const search = signal("");
/** Where the next thread runs, as T3 Code's composer choice: the project's own
 * checkout, or a new managed worktree. A thread already in a worktree is locked. */
export const draftEnvMode = signal<EnvMode>("local");
export const isGitRepo = signal(false);
export const repoRoot = signal("");
export const repoBranch = signal<string | null>(null);
export const knownBranches = signal<string[]>([]);
/** Start a new checkout from the base branch's remote tip, T3 Code's default. The
 * choice is this window's; it travels to the daemon as `startFromOrigin`. */
export const startFromOrigin = signal(true);
export const workspaceMenuOpen = signal(false);
/** The worktree setup the thread on screen has in flight, from its row. `null` is
 * the daemon's answer that the thread never asked for a checkout. */
export const setup = computed(() => {
  const id = activeThreadId();
  return id === null ? null : projectedSetup(id);
});
/** Which of the sidebar's project pickers this window has open: the scope panel
 * against the filter control, or one of the two centered palettes. */
export type SidebarPicker = "filter" | "add" | "new";
export const sidebarPanel = signal<SidebarPicker | null>(null);
export const projectScope = signal<string[]>([]);
/** The environment a project is being added to. The dialog's own choice; adding a
 * project never moves the app to another environment. */
export const addProjectEnvironment = signal<EnvironmentId>(LOCAL_ENVIRONMENT);
export const projectActionBusy = signal(false);
export const projectActionError = signal("");
export let projectFilterControl: ViewRef | null = null;
export function setProjectFilterControl(node: ViewRef | null): void {
  projectFilterControl = node;
}
/** The view the shell last drew for it; popovers anchor to it. */
export function projectFilterControlView(): ViewRef | null {
  return projectFilterControl;
}

/** The model picker, open or not. T3 Code's popover is placed against the
 * composer's own control, which hands over its view as its ref. The ref is a
 * plain variable, not a signal: it arrives during layout, and setting a signal
 * then would re-render the view that carries it. */
export const modelMenuOpen = signal(false);
export let modelControl: ViewRef | null = null;
export function setModelControl(node: ViewRef | null): void {
  modelControl = node;
}
/** The view the shell last drew for it; popovers anchor to it. */
export function modelControlView(): ViewRef | null {
  return modelControl;
}

/** The composer's permission chip, which its selector is placed against while it
 * is on screen (T3 Code's `ComposerFooterModeControls`). */
export let permissionControl: ViewRef | null = null;
export function setPermissionControl(node: ViewRef | null): void {
  permissionControl = node;
}
/** The view the shell last drew for it; popovers anchor to it. */
export function permissionControlView(): ViewRef | null {
  return permissionControl;
}

/** Whether the pointer is over the model control. T3 Code brightens the trigger's
 * effort word with the trigger itself (`group-hover/model-trigger:text-foreground`),
 * and nsh's native hover style reaches one view, not its children, so the trigger
 * reports the pointer and the word follows it. */
export const modelControlHover = signal(false);
/** Whether the settings dialog is open. What the dialog *shows* lives with it
 * (`src/settingsDialog.tsx`): a dialog's content is its own reactive root, so a
 * value handed to it as a prop would be the one it opened with. */
export const settingsOpen = signal(false);
export let transcriptList: ListRef | null = null;
export function setTranscriptList(node: ListRef | null): void {
  transcriptList = node;
}
/** The view the shell last drew for it; popovers anchor to it. */
export function transcriptListView(): ListRef | null {
  return transcriptList;
}

export const sidebarOpen = signal(true);
/** The width the user drags the sidebar to, and the widest this window can give it:
 * T3 Code's `sidebarWidth` and `resolveThreadSidebarMaximumWidth`, read again as the
 * window is resized. The panel keeps wanting this width while a narrow window makes
 * it shrink, and takes it back when there is room — T3 Code's clamped CSS variable
 * does the same. */
export const sidebarWidth = signal(resolveInitialSidebarWidth(null, windowSize().width));
/** T3 Code's `brandWidth`: what the sidebar's brand row needs to stay whole, read
 * off the probe the root draws. Zero until the first layout. */
export const sidebarBrandWidth = signal(0);
/** An open shelf's rows scroll inside this box, so a long shelf cannot take the
 * thread list's room: the shelves share 45% of the sidebar, one shelf at most this. */
export const SHELF_ROWS_MIN = 120;
export const SHELF_ROWS_MAX = 320;
/** T3 Code's `sidebarMinimumWidth` and `sidebarMaximumWidth`: the floor is 13rem or
 * the brand row, whichever is wider, and the ceiling is what the window leaves the
 * chat lane over that floor. */
export const sidebarMinWidth = computed(() => resolveSidebarMinimumWidth(sidebarBrandWidth()));
export const sidebarMaxWidth = computed(() => resolveSidebarMaximumWidth(windowSize().width, sidebarMinWidth()));
/* The width a previous window left behind, once per launch: reading it is a step
 * off the render path, and a window that opens before it lands only ever starts at
 * the default. */

void readStoredSidebarWidth().then((stored) => {
  if (stored === null) return;
  sidebarWidth.set(resolveInitialSidebarWidth(stored, windowSize().width));
});
/* The model and level a previous window picked last, read once per launch beside
 * the sidebar's width: a session that starts before it lands uses Pi's defaults. */
void readStoredPreference();
void readStoredFavorites();
/** T3 Code's thread details panel, opened from the header's panel controls. */
export const detailsOpen = signal(false);
/** A title edit belongs to one row and surface; sidebar edits never change the route. */
export const renaming = signal<{ id: string; title: string; surface: "header" | "sidebar" } | null>(null);
export const pendingThreadActions = signal<string[]>([]);
/** T3 Code reveals the title's chevron only while the pointer is over the title. */
export const titleHover = signal(false);
/** The sidebar's own height: the open shelves' shared scroll budget is a share of it. */
export const sidebarHeight = signal(0);
/** T3 keeps Working and Settled as bottom shelves, collapsed until you open them. */
export const workingShelfOpen = signal(false);
export const settledShelfOpen = signal(false);
export const archivedShelfOpen = signal(false);
/** The thread whose deletion this window is asking about, by its id: the dialog
 * reads the row from the projection rather than holding a copy of it, so what it
 * names is what the sidebar shows at the moment the question is asked. */
export const deletingThread = signal<string | null>(null);
/** The transcript row under the pointer: T3 Code reveals a turn's timestamp and
 * copy button on the row's hover, and hides them again once it has left. */
export const hoveredRow = signal<string | null>(null);
/** When the run the working row reports on started, from the thread's row. Null
 * when the row has no run in progress, which is what "Working…" without a duration
 * means. */
export const runStartedAt = computed(() => {
  const shell = currentShell();
  const at = shell === null ? null : shell.activityRunStartedAt;
  return at === null ? null : Date.parse(at);
});
/** The turn whose prompt was just copied; its button keeps the check a moment. */
export const copiedRow = signal<string | null>(null);
/** Long prompts fold to T3 Code's `max-h-44`; these ids are the ones opened again. */
export const expandedPrompts = signal<string[]>([]);
/** Which closed turns have their step process opened again, keyed by the fold
 * row's id. DeepSeek Harness keeps this per Turn in its UI-state store; a turn
 * that is still running is always open and never listed here. */
export const expandedTurnFolds = signal<string[]>([]);
/** And the other way: the newest closed turn's fold starts open — DSH's
 * `next-input` timing — until the next prompt closes it, or a click does. These
 * are the ones a person closed by hand before that happened. */
export const collapsedTurnFolds = signal<string[]>([]);
/** Which step-process group shows its rows. DSH keeps this per group in the
 * component; here it is keyed by id, so it survives a cell being reused. */
export const expandedProcessGroups = signal<string[]>([]);
/** Which tool call's card is open, and which message's thinking is. T3 Code
 * keeps both per row in its UI-state store; here they are keyed by id. */
export const expandedCalls = signal<string[]>([]);
export const expandedThoughts = signal<string[]>([]);

/** Open or fold one of those: the same rule for a group, a call's output and a
 * message's thinking. */
export function toggleOpen(list: () => string[], write: (ids: string[]) => void, id: string): void {
  const open = list();
  write(open.includes(id) ? open.filter((item) => item !== id) : [...open, id]);
}

/** Slide the sidebar in and out, animating the frames the next commit moves. */
export function toggleSidebar() {
  LayoutAnimation.configureNext({
    duration: 260,
    update: { type: "easeInEaseOut" },
    create: { type: "easeOut", property: "opacity" },
    delete: { type: "easeIn", property: "opacity" },
  });
  sidebarOpen.set(!sidebarOpen());
}

/** The same slide for the details panel. */
export function toggleDetails() {
  LayoutAnimation.configureNext({
    duration: 260,
    update: { type: "easeInEaseOut" },
    create: { type: "easeOut", property: "opacity" },
    delete: { type: "easeIn", property: "opacity" },
  });
  detailsOpen.set(!detailsOpen());
}

export const projectId = signal<string | null>(null);
export const projectLabel = signal<string | null>(null);
/** What the headline calls the place a prompt goes when no project is open. */
export const draftProjectLabel = () => projectLabel() ?? t("app.thisFolder");
/** A project plus the environment whose daemon owns it. The protocol row has no
 * environment of its own; this window knows which connection it came from. */
export type ScopedProject = Project & { environmentId: EnvironmentId; daemonId: string };
export function scopeProject(project: Project, environmentId: EnvironmentId): ScopedProject {
  return { ...project, id: scopedProjectId(environmentId, project.id), daemonId: project.id, environmentId };
}
export const projects = signal<Record<string, ScopedProject>>({});
export const projectRepositories = new ProjectRepositories();
export const projectGroups = computed(() => groupProjects(Object.values(projects()), (id) => projectRepositories.key(id)));
export const projectGroupByMember = computed(() => {
  const byMember = new Map<string, ReturnType<typeof projectGroups>[number]>();
  for (const group of projectGroups()) for (const member of group.members) byMember.set(member.id, group);
  return byMember;
});
export const projectGroupLabels = computed(() => {
  const labels: Record<string, string> = {};
  for (const [id, group] of projectGroupByMember()) labels[id] = group.label;
  return labels;
});
export const selectedGroups = computed(() => selectedProjectGroups(projectGroups(), projectScope()));
export const expandedProjectScope = computed(() => expandProjectScope(projectGroups(), projectScope()));
export const projectName = (id: string) => projectGroupByMember().get(id)?.label ?? projects()[id]?.label ?? (id === projectId() ? draftProjectLabel() : id);
export const environmentLabel = (id: EnvironmentId) => id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : (environmentSession(id)?.label ?? id);
export const sidebarEnvironmentLabels = computed(() => Object.fromEntries(environmentSessions().map((session) => [session.id, session.id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : session.label])));
export const projectTitle = (id: string) => {
  const project = projects()[id];
  if (project === undefined) return id === projectId() ? draftProjectLabel() : id;
  return project.environmentId === LOCAL_ENVIRONMENT
    ? project.label
    : `${project.label} · ${project.environmentId}`;
};
/** The environment that owns a project, `null` while its row has not arrived. */
export const projectEnvironment = (id: string | null | undefined): EnvironmentId | null =>
  id === null || id === undefined ? null : (projects()[id]?.environmentId ?? null);
/** The commands for a thread, chosen by the daemon that owns its row. */
export function commandsForThread(id: string | null): DaemonCommands | null {
  if (id === null) return null;
  const shell = projectedShell(id);
  return shell === null ? null : commandsForEnvironment(shell.environmentId);
}
/** The commands for a project, chosen by the daemon that listed it. */
export function commandsForProject(id: string | null): DaemonCommands | null {
  const environment = projectEnvironment(id);
  return environment === null ? null : commandsForEnvironment(environment);
}
/** The commands that create a thread with no project: the draft's environment. */
export function draftCommands(): DaemonCommands | null {
  return commandsForEnvironment(draftEnvironment());
}
export const projectDirectory = () => {
  const shell = currentShell();
  const target = projects()[shell?.project ?? projectId() ?? ""];
  return target?.path ?? homeDirectory();
};
export const workspaceDirectory = () => currentShell()?.worktreePath ?? projectDirectory();
/** One implicit registration per environment: each daemon names its own checkout,
 * and two environments must not share the promise that registers them. */
export const registrations = new Map<EnvironmentId, Promise<string>>();
export const projectGenerations = new Map<EnvironmentId, number>();
export async function currentProject(daemon: DaemonCommands, environmentId: EnvironmentId): Promise<string | null> {
  const selected = currentShell();
  if (selected !== null && selected.environmentId === environmentId) return projects()[selected.project]?.daemonId ?? null;
  if (projectId() !== null && projectEnvironment(projectId()) === environmentId) return projects()[projectId()!]?.daemonId ?? null;
  const existing = registrations.get(environmentId);
  if (existing !== undefined) return existing;
  const session = environmentSession(environmentId);
  /* Another machine's working directory is its home, not a checkout the user
   * chose. It is the draft's starting point, not an implicit project. */
  if (session?.implicitProject !== true || session.workingDirectory === "") return null;
  const directory = session.workingDirectory;
  const view = composerView;
  const pending = daemon.registerProject({ path: directory }).then(project => {
    if (registrations.get(environmentId) === pending) {
      const scoped = scopeProject(project, environmentId);
      if (composerView === view) {
        projectId.set(scoped.id);
        projectLabel.set(project.label);
      }
      projects.set({ ...projects(), [scoped.id]: scoped });
    }
    return project.id;
  });
  registrations.set(environmentId, pending);
  try { return await pending; }
  finally { if (registrations.get(environmentId) === pending) registrations.delete(environmentId); }
}
/** Reads one environment's projects and merges them into the shared list. Rows of
 * that environment that the daemon no longer lists are dropped; other
 * environments' rows are untouched. */
export async function refreshProjects(environmentId: EnvironmentId): Promise<void> {
  const daemon = commandsForEnvironment(environmentId);
  if (daemon === null) return;
  const generation = (projectGenerations.get(environmentId) ?? 0) + 1;
  projectGenerations.set(environmentId, generation);
  await currentProject(daemon, environmentId);
  if (projectGenerations.get(environmentId) !== generation || commandsForEnvironment(environmentId) !== daemon) return;
  const known = await daemon.listProjects();
  if (projectGenerations.get(environmentId) !== generation || commandsForEnvironment(environmentId) !== daemon) return;
  const next: Record<string, ScopedProject> = {};
  for (const [id, project] of Object.entries(projects())) {
    if (project.environmentId !== environmentId) next[id] = project;
  }
  for (const project of known.projects) {
    const scoped = scopeProject(project, environmentId);
    next[scoped.id] = scoped;
  }
  projects.set(next);
  projectRepositories.refresh(environmentId, daemon, Object.values(next).filter((project) => project.environmentId === environmentId));
  if (activeEnvironmentId() === environmentId) probeWorkspace();
}

/** Opening a picker refreshes project metadata, including folders another window added. */
export function openSidebarPanel(mode: SidebarPicker): void {
  if (projectActionBusy()) return;
  closeModelPicker();
  settingsOpen.set(false);
  sidebarPanel.set(null);
  projectActionError.set("");
  if (mode === "add") addProjectEnvironment.set(activeEnvironmentId());
  sidebarPanel.set(mode);
  for (const session of environmentSessions()) {
    if (session.status !== "live") continue;
    void refreshProjects(session.id).catch((error: unknown) => reportFailure("projects.list", error));
  }
}

export function closeSidebarPanel(): void {
  sidebarPanel.set(null);
}

/** The scope panel answers with the projects the sidebar lists; a plain choice
 * closes it, a Shift one keeps it open to add another. */
export function selectSidebarProject(id: string | null, multiple: boolean): void {
  if (projectActionBusy()) return;
  const next = selectProjectScope(selectedGroups().map((group) => group.id), id, multiple);
  const byId = new Map(projectGroups().map((group) => [group.id, group]));
  projectScope.set(next.flatMap((key) => { const group = byId.get(key); return group ? [group.representative.id] : []; }));
  if (!multiple) closeSidebarPanel();
}

export function newThreadFromSidebar(useCurrent = false): void {
  if (projectActionBusy()) return;
  if (useCurrent) {
    const target = projects()[currentShell()?.project ?? projectId() ?? ""] ?? Object.values(projects())[0];
    if (target) { startNewThread(target.id); return; }
  }
  openSidebarPanel("new");
}

/** Opens a composer for a thread that does not exist yet.
 *
 * Choosing a project is not creating a thread: a row that is never written in
 * leaves an empty "New thread" behind in the sidebar, a session file in Pi's store
 * and a harness session on its host. So the choice only says where the prompt would
 * run — the project's environment and checkout — and the first prompt is what
 * creates the thread (`threads.submit`). The agent and model the last pick left are
 * shown by the composer, and the model picker changes them until then. */
export function startNewThread(targetProjectId?: string): void {
  if (projectActionBusy()) return;
  const target = projects()[targetProjectId ?? currentShell()?.project ?? projectId() ?? ""];
  if (!target) {
    openSidebarPanel(Object.keys(projects()).length === 0 ? "add" : "new");
    return;
  }
  if (commandsForEnvironment(target.environmentId) === null) return;
  leaveSubmissionComposer();
  cancelTitleMenu();
  renaming.set(null);
  connectionError.set("");
  closeModelPicker();
  clearThinkingLevels();
  editingQueueRow.set(null);
  queueExpanded.set(false);
  /* The thread that was on screen stops being read: its rows are the projection's,
   * and a draft subscribes to nothing until its first prompt makes a thread. */
  threadSubscription.close();
  setActiveThread(null);
  projectId.set(target.id);
  projectLabel.set(target.label);
  draftEnvironment.set(target.environmentId);
  draft.set("");
  dropDraftImages(draftImages());
  historyIndex.set(null);
  draftEnvMode.set("local");
  draftSessionId.set(null);
  draftAgentPreset.set(null);
  clearAgentPresets();
  sessionPanel.set(false);
  if (projectScope().length > 0 && !expandedProjectScope().includes(target.id)) projectScope.set([target.id]);
  search.set("");
  closeSidebarPanel();
}

/** Opens the project a register call returned: its latest unsettled thread if it
 * has one, otherwise a new thread in it. The same step for every environment. */
export async function revealProject(daemon: DaemonCommands, project: ScopedProject): Promise<void> {
  projects.set({ ...projects(), [project.id]: project });
  projectRepositories.refresh(project.environmentId, daemon, Object.values(projects()).filter((entry) => entry.environmentId === project.environmentId));
  // Keep a deliberate scope, but reveal the project that was just opened.
  if (projectScope().length > 0) projectScope.set([project.id]);
  search.set("");
  const latest = allShells()
    .filter((shell) => shell.project === project.id && !isSettled(shell))
    .sort((left, right) => lastActivityMs(right) - lastActivityMs(left))[0];
  if (latest) {
    closeSidebarPanel();
    openThread(latest.id);
    return;
  }
  /* Registering succeeded; a thread that could not start is a thread failure, not
   * an "add project" failure, and must not keep the add dialog open over a project
   * the daemon already has. */
  startNewThread(project.id);
}

/** Registers one path on one environment's daemon. The dialog names the
 * environment because the same path may mean different checkouts on two machines. */
export async function registerSidebarProject(environmentId: EnvironmentId, path: string): Promise<void> {
  const daemon = commandsForEnvironment(environmentId);
  if (daemon === null || projectActionBusy()) return;
  projectActionBusy.set(true);
  projectActionError.set("");
  try {
    const project = await daemon.registerProject({ path });
    if (commandsForEnvironment(environmentId) !== daemon) return;
    closeSidebarPanel();
    await revealProject(daemon, scopeProject(project, environmentId));
  } catch (error: unknown) {
    if (commandsForEnvironment(environmentId) === daemon) {
      projectActionError.set(error instanceof Error ? error.message : String(error));
    }
  } finally {
    projectActionBusy.set(false);
  }
}

export const loadingThreads = signal(false);
export const loadingMessages = signal(false);
export async function loadMoreThreads(): Promise<void> {
  if (loadingThreads()) return;
  const work: Array<Promise<void>> = [];
  for (const session of environmentSessions()) {
    if (session.status !== "live" || session.commands === null) continue;
    const page = projectedThreadPaging(session.id);
    if (page.cursor === null) continue;
    const daemon = session.commands;
    work.push(
      daemon
        .listThreads({ cursor: page.cursor, ...(page.projectId ? { projectId: page.projectId } : {}) })
        .then((answer) => applyThreadPage(answer, page.cursor!, page.generation, session.id))
        .catch((error: unknown) => reportFailure("threads.list", error)),
    );
  }
  if (work.length === 0) return;
  loadingThreads.set(true);
  try { await Promise.all(work); }
  finally { loadingThreads.set(false); }
}
export async function loadOlderMessages(): Promise<void> {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (!daemon || !id || loadingMessages()) return;
  const page = projectedMessagePaging(id);
  if (!page.cursor) return;
  loadingMessages.set(true);
  try { applyTranscriptPage(await daemon.listMessages(id, { cursor: page.cursor }), page.cursor, page.generation); }
  catch (error) { reportFailure("threads.messages", error); }
  finally { loadingMessages.set(false); }
}
/* The editor's box, from T3 Code's `max-h-52 min-h-[calc(2lh+8px)] leading-relaxed`
 * at its 14px prompt size: 4px of padding either side, two lines at rest. */
export const EDITOR_LINE_HEIGHT = 22.75;
export const MIN_EDITOR_HEIGHT = 2 * EDITOR_LINE_HEIGHT + 8;
export const MAX_EDITOR_HEIGHT = 208;
/* T3 Code's `--chat-content-max-width`: 46rem of transcript and composer. */
export const CONTENT_MAX_WIDTH = 736;
/** How big a prompt's images are drawn in the bubble: big enough to recognise what
 * was sent, small enough that several fit on one line of a 46rem lane. */
export const TRANSCRIPT_IMAGE_SIZE = 120;
/** T3 Code's `px-6`: the lane keeps this much off the chat area's edges when it has
 * to narrow. The transcript list spans the whole chat area — so its scroll bar sits
 * at the main area's right edge — and the lane is centred inside it by these insets. */
export const LANE_MIN_INSET = 24;

/* T3 Code's user turn (`TimelineUserMessageRow.tsx`): the bubble is
 * `--message-surface` — neutral-950 at 92% with white — with a 16pt radius
 * (`rounded-2xl`), 12pt of padding (`p-3`), and 6pt corners (`rounded-md`) on the
 * sides two of our own turns meet. Its text is `text-sm leading-relaxed` at 90% of
 * the foreground, the colour `--contrast-message-foreground` settles to. */
export const BUBBLE_RADIUS = 16;
export const BUBBLE_JOINT_RADIUS = 6;
export const BUBBLE_PADDING = 12;
/** The bubble and the actions under it take 80% of the lane (`max-w-[80%]`). */
export const TURN_MAX_WIDTH = "80%" as const;
export const PROMPT_FONT_SIZE = 14;
export const PROMPT_LINE_HEIGHT = 22.75;
/** A row carries its own spacing: T3 Code's `pb-4`, or `pb-1` between two turns
 * that group; the timeline itself opens and closes with 16pt (`h-4`). */
export const ROW_GAP = 16;
export const ROW_JOINT_GAP = 4;
export const TIMELINE_INSET = 16;
/** T3 Code puts a grouped turn's actions beside the bubble, not under it, once its
 * `@container` reaches 37rem; they take 20% of it less the 8pt that holds them off
 * the bubble (`me-2`, `max-w-[calc(20cqw-0.5rem)]`). */
export const ACTIONS_FLOAT_MIN_LANE = 592;
export const ACTIONS_FLOAT_MARGIN = 8;
/** T3 Code's `ACTIONS_REVEAL_CLASS_NAME`: the actions fade in over 200ms. */
export const ACTIONS_REVEAL_MS = 200;
/** The fold's fade, T3 Code's `COLLAPSED_USER_MESSAGE_FADE_HEIGHT_REM`: its last
 * 1.75rem fades into the bubble's own surface, saying the text goes on. T3 Code
 * masks the text out; nsh paints the surface back over it, which on a flat bubble
 * is the same picture. */
export const collapsedFade = () =>
  `linear-gradient(to bottom, ${withAlpha(palette.messageSurface, 0)}, ${palette.messageSurface})`;
/** How long a copy button keeps its check (T3 Code's `ANCHORED_COPY_TOAST_TIMEOUT_MS`). */
export const COPY_FEEDBACK_MS = 1000;
/** T3 Code's assistant row is markdown on the canvas, `px-1 py-0.5`: 4pt of side
 * padding, 2pt above and below, no bubble and no width cap. */
export const ROW_PADDING_X = 4;
export const ROW_PADDING_Y = 2;
/** Its meta line sits 6pt under the prose (`mt-1.5`). */
export const META_MARGIN_TOP = 6;
/** A row's own bottom spacing: `pb-4`, or `pb-2` when it carries no meta line. */
export const ROW_GAP_NO_META = 8;
/** A turn's own text, `--contrast-message-foreground` at 90% of the foreground. */
export const messageForeground = () => withAlpha(palette.foreground, 0.9);

/** T3 Code's working row: a 24pt line (`h-6`) over a hairline of `--border`,
 * `pt-1 pb-2`, its label 14pt muted with tabular figures. */
export const WORKING_LINE_HEIGHT = 24;
export const WORKING_PADDING_TOP = 4;
export const WORKING_PADDING_BOTTOM = 8;

/** nsh's `List` recycles rows near the viewport, like T3 Code's `LegendList`;
 * this is the height it assumes for a row it has not measured yet. */
export const ESTIMATED_ROW_HEIGHT = 140;
/** T3 Code's `maintainScrollAtEnd`, as nsh's `autoscrollToBottomThreshold`: a
 * transcript at the end of its content — or within this many points of it —
 * stays there as a reply streams in; scrolled up, it holds what is on screen. */
export const FOLLOW_END_THRESHOLD = 120;
/** The disclosure row's line box: a 24pt row (`WORK_LINE_HEIGHT`) with a 16pt
 * leading box and 6pt of gap — T3 Code's `WorkLogLine` measure, kept as the
 * DeepSeek Harness row's own line height. */
export const WORK_LINE_HEIGHT = 24;
export const WORK_GAP = 6;

/** DeepSeek Harness's label tiers — `--dsw-alias-label-tertiary` for a process
 * row, `--dsw-alias-label-secondary` under the pointer, its shimmer for the sweep
 * — are the palette's muted foreground, foreground and foreground; its
 * `--dsw-alias-border-l2` hairlines are `palette.border`. */

/** The glyph a step-process group leads with, per activity — DSH's
 * `PROCESS_ICONS`. */
export const ACTIVITY_ICONS: Record<ProcessActivity | "thinking", ImageAsset> = {
  thinking: dshThinkIcon,
  read: dshBrowseIcon,
  search: dshSearchIcon,
  write: dshEditIcon,
  edit: dshEditIcon,
  commands: dshApiIcon,
  tools: dshSparkleIcon,
};
/** The one size every disclosure row draws its glyph at, inside `GROUP_LEADING_BOX`:
 * thinking, a tool and the chevron alike, so the ink of one row stands as far from
 * its text as another's and a stack of rows reads as one column. */
export const DISCLOSURE_GLYPH = 14;
/** The live title, DSH's `message.stepProcess.*`, in the language the app shows.
 * Read while drawing, never held: a table made at import keeps the language it was
 * made in. */
export const liveTitle = (activity: ProcessActivity | "thinking") => t(`transcript.live.${activity}`);
/** A tool row's title, DSH's `tool.title.*`. */
export const toolTitle = (variant: ToolVariant) => t(`transcript.tool.${variant}`);
export const TOOL_ICONS: Record<ToolVariant, ImageAsset> = {
  read: dshBrowseIcon,
  search: dshSearchIcon,
  bash: dshApiIcon,
  write: dshEditIcon,
  edit: dshEditIcon,
  others: dshSparkleIcon,
};
/** T3 Code's live shimmer (`live-activity-focus`): a 4.5rem band, the label's own
 * text in the full-strength colour, swept across the muted line in 2.2s. */
export const SHIMMER_BAND = 72;
export const SHIMMER_MS = 2200;
export const SHIMMER_MASK =
  "linear-gradient(to right," +
  " rgba(0,0,0,0) 0," +
  " rgba(0,0,0,0.12) 10.8," +
  " rgba(0,0,0,0.55) 25.2," +
  " rgba(0,0,0,1) 36," +
  " rgba(0,0,0,0.55) 46.8," +
  " rgba(0,0,0,0.12) 61.2," +
  " rgba(0,0,0,0) 72," +
  " rgba(0,0,0,0) 100%)";

/* DeepSeek Harness's ReasoningRow metrics: a 24pt collapsed line (WORK_LINE_HEIGHT)
 * with a 14pt glyph in a 16pt box (`DISCLOSURE_GLYPH` in `GROUP_LEADING_BOX`), 13pt
 * secondary text, a 2pt dot between title and summary, a 48pt fade at a streaming
 * summary's right edge, a 1.5s highlight sweep, and the opened body indented under
 * the title (leading 16 + gap 6 + row padding 2). */
export const THINK_FONT_SIZE = 13;
export const THINK_SUMMARY_LINE_HEIGHT = 20;
export const THINK_BODY_FONT_SIZE = 13;
export const THINK_BODY_LINE_HEIGHT = 20;
export const THINK_DOT_SIZE = 2;
export const THINK_DOT_MARGIN = 8;
export const THINK_FADE_WIDTH = 48;
/** The fade a streaming summary ends in: the canvas, transparent to solid. */
export const thinkFade = () => `linear-gradient(to right, ${withAlpha(palette.background, 0)}, ${palette.background})`;
export const THINK_BODY_INDENT = 24;
export const THINK_SWEEP_MS = 1500;
export const THINK_SWEEP_MASK =
  "linear-gradient(105deg, rgba(0,0,0,0) 0%, rgba(0,0,0,1) 40%, rgba(0,0,0,1) 60%, rgba(0,0,0,0) 100%)";
export const ROW_COLOR_MS = 100;

/* DeepSeek Harness's step-process group: a 14pt title over the 24pt row height
 * (`--dsh-content-font-size`), a body capped at 400pt (`min(400px, 50vh)`) with
 * 24pt fades at its scrolled edges and 4pt between member rows, the header 8pt
 * off the body once open, and a closed turn's fold: a 33pt row over a hairline
 * with 16pt of air above it. */
export const GROUP_TITLE_FONT_SIZE = 14;
export const GROUP_LEADING_BOX = 16;
export const GROUP_BODY_MAX_HEIGHT = 400;
export const GROUP_BODY_FADE = 24;
export const GROUP_BODY_GAP = 4;
export const GROUP_HEADER_OPEN_PADDING = 8;
/** DSH's flow gap: a running group sits this far under the prompt, and a group
 * that follows prose sits this far under the reply. */
export const PROCESS_FLOW_GAP = 4;
export const TURN_FOLD_HEIGHT = 33;
export const TURN_FOLD_GAP = 16;
/* The cards read the palette: `--dsw-alias-markdown-code-block` and its banner
 * are the code surfaces, its label tiers the foreground and muted foreground, and
 * its diff tints the diff surfaces. */

export const CARD_INDENT = 4;
export const CARD_FONT_SIZE = 11;
export const CARD_LINE_HEIGHT = 19;
export const TERMINAL_LINE_HEIGHT = 18;
export const TERMINAL_OUTPUT_MAX_HEIGHT = 224;
export const DIFF_LINE_HEIGHT = 19;
export const IO_LINE_HEIGHT = 16;
export const SEARCH_LINE_HEIGHT = 22;
/* DSH's chat caps: a diff keeps nine lines (5+4), a read and a search eight
 * (4+4); the terminal is capped by its 224pt scroll instead. */
export const DIFF_MAX_LINES = 9;
export const READ_MAX_LINES = 8;
export const SEARCH_MAX_LINES = 8;

/** The transcript lane's width, which decides where a grouped turn's actions sit. */
export const laneWidth = signal(CONTENT_MAX_WIDTH);
/** The transcript list's viewport width, which places the lane inside the chat area. */
export const transcriptWidth = signal(CONTENT_MAX_WIDTH + LANE_MIN_INSET * 2);

/** How far the lane sits from the chat area's edges: `LANE_MIN_INSET`, widening to
 * centre a lane narrower than `CONTENT_MAX_WIDTH`. */
export function laneInset(): number {
  return Math.max(LANE_MIN_INSET, (transcriptWidth() - CONTENT_MAX_WIDTH) / 2);
}

/** The lane's width in a transcript viewport of `width`: the inset leaves it either
 * side of the centre. */
export function laneWidthOf(width: number): number {
  return Math.min(CONTENT_MAX_WIDTH, width - LANE_MIN_INSET * 2);
}
/** The start of the current day. A turn's stamp is day-aware, so it changes when the
 * day does — not on every tick of the clock that keeps the sidebar's relative times
 * current, which would re-render every row's stamp once a second. */
export const transcriptDay = signal(dayStartMs(Date.now()));

export function relativeTime(atMs: number): string {
  const minutes = Math.max(0, Math.round((now() - atMs) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** The thread on screen, as the daemon's row says it. `null` before the daemon
 * has answered, and for a thread the daemon does not have. */
export function currentShell(): ThreadShell | null {
  const id = activeThreadId();
  return id === null ? null : projectedShell(id);
}

/** The conversation on screen: the thread's stored messages. The reply still
 * being written is not one of them — the projection keeps it apart, so
 * `transcriptRows` adds it as a row of its own. */
export function transcript(): ChatMessage[] {
  const id = activeThreadId();
  return id === null ? [] : projectedMessages(id);
}

/** The reply still being written, as the daemon's row says it: the text streamed
 * so far, the thought it is inside, and the calls it has asked for. `null` when
 * nothing is being written. This is the only place the live row's parts are read,
 * which is what keeps the app from holding a second copy of a run's progress. */
export const liveRow = computed(() => {
  const id = activeThreadId();
  return id === null ? null : projectedStreaming(id);
});

/** The one Think row still moving: the last thinking block of the row being
 * written, and only while thinking is what the stream is inside. The projection
 * says so by whether that row ends in a thinking block, so there is no separate
 * "is it thinking" flag to keep in step with the stream. */
export const runningThoughtId = computed(() => {
  const live = liveRow();
  if (live === null || live.thought === null) return null;
  for (let index = live.parts.length - 1; index >= 0; index -= 1) {
    const part = live.parts[index]!;
    if (part.kind !== "thinking") continue;
    return part.text.trim() === "" ? null : `thought:${live.id}:${index}`;
  }
  return null;
});

/** The transcript as the list shows it: the thread's messages and the live reply,
 * grouped DeepSeek Harness's way — thinking and tool calls join a step-process
 * group, prose stands outside it, and a closed turn's groups sit behind a fold.
 * A turn that is still running titles its groups live and gets no fold; the run
 * state is read from the shell rather than from `busy()`, which follows the clock:
 * a scan of the transcript must not be paid for once a second. */
export const transcriptRows = computed(() => {
  const shell = currentShell();
  const turnOpen = shell !== null && shell.activityRunStatus !== null;
  const live = liveRow();
  return timelineRows(
    transcript(),
    live === null
      ? null
      : { id: live.id, text: live.text, parts: live.parts, thoughts: live.thoughts, calls: live.calls },
    turnOpen,
    pendingSteers(),
  );
});

/** A closed turn's groups sit behind its fold: they are in the list only while
 * the fold is open — by default for the newest closed turn, by click for the
 * older ones. The running turn's groups always show. */
export const visibleRows = computed(() => {
  const rows = transcriptRows();
  const opened = expandedTurnFolds();
  const closed = collapsedTurnFolds();
  const openTurns = new Set(
    rows
      .filter(
        (row) =>
          row.kind === "turnFold" &&
          (row.openByDefault ? !closed.includes(row.id) : opened.includes(row.id)),
      )
      .map((row) => (row.kind === "turnFold" ? row.turnId : "")),
  );
  return rows.filter(
    (row) => row.kind !== "process" || row.openTurn || row.running || openTurns.has(row.turnId),
  );
});

/* One thread on screen. The daemon owns the process and the transcript, so
 * opening a thread is a subscription: the snapshot it answers with is the
 * transcript, and the process is started where the thread's row says it runs.
 * There is nothing here to switch, resume or re-read by hand. */

/** The subscription id of the thread on screen. One at a time: a window shows one
 * thread, and a second thread subscription would replay a transcript nobody reads. */
export const THREAD_SUBSCRIPTION = "s-thread";
/** The subscription that carries every thread row: the sidebar's whole view. */
export const SHELL_SUBSCRIPTION = "s-shell";

/** The window's one thread subscription. Its owner is remembered where it opens,
 * not read back from the row of the thread that is leaving: a thread created a
 * moment ago has no row yet, and a deleted one has none any more. */
const threadSubscription = new ThreadSubscription(THREAD_SUBSCRIPTION);

export function openThread(id: string, environmentId?: EnvironmentId) {
  // A newly created id can arrive in its response before the shell subscription.
  // Its thread snapshot supplies the row, just as it supplies the transcript, so
  // the caller that created it passes the environment its response came from.
  const leaving = activeThreadId();
  const environment = projectedShell(id)?.environmentId ?? environmentId ?? null;
  if (leaving !== id || environment !== activeEnvironmentId()) leaveSubmissionComposer();
  if (environment !== null) draftEnvironment.set(environment);
  const daemon = environment === null ? null : commandsForEnvironment(environment);
  setActiveThread(id);
  // The person is looking at the thread, so its banner has nothing left to say.
  if (environment !== null) dismissThreadNotification(environment, id);
  cancelTitleMenu();
  renaming.set(null);
  connectionError.set("");
  /* A model picker belongs to the thread it was opened against: its thinking
   * levels are that thread's model's, and its anchor is the thread that is leaving. */
  closeModelPicker();
  clearThinkingLevels();
  clearAgentPresets();
  editingQueueRow.set(null);
  queueExpanded.set(false);

  /* Already reading this thread on this daemon. A missing owner means the
   * subscription was dropped by its environment, and opening it again restores it. */
  if (leaving === id && (daemon === null || threadSubscription.heldBy(daemon))) return;
  probeWorkspace();
  /* The old thread stops being read before the new one starts: the daemon drops a
   * subscription's cursor when it unsubscribes, and two live thread subscriptions
   * would both be handed transcripts. With no daemon to open on, the old one still
   * has to end: nothing would ever close it. */
  threadSubscription.close();
  if (daemon === null) return;
  void threadSubscription
    .open(daemon, { kind: "thread", threadId: id })
    .then(() => {
      if (activeThreadId() === id && commandsForEnvironment(environment!) === daemon) {
        transcriptList?.scrollToEnd({ animated: false });
      }
    })
    .catch((error: unknown) => {
      connectionError.set(error instanceof Error ? error.message : String(error));
    });
}

/* The model picker. The catalog is the agent's and the choice is the thread's:
 * the composer warms the catalog as soon as it has a daemon to ask, and a pick is
 * a command the daemon carries out on that thread's session. */

/** What the composer's model picker would read on this screen. A thread asks its
 * own agent; a draft asks every agent because its pick is what creates the
 * thread. */
type ModelCatalogScope = {
  key: string;
  daemon: DaemonCommands;
  agent: AgentKind | null;
  threadId: string | null;
  workspace: string;
};

const modelCatalogScope = computed<ModelCatalogScope | null>(() => {
  const id = activeThreadId();
  if (id !== null) {
    const shell = currentShell();
    if (shell === null) return null;
    const daemon = commandsForEnvironment(shell.environmentId);
    if (daemon === null) return null;
    return {
      key: `thread:${shell.environmentId}:${id}:${shell.agent}`,
      daemon,
      agent: shell.agent,
      threadId: id,
      workspace: projectDirectory(),
    };
  }
  const environment = draftEnvironment();
  const daemon = commandsForEnvironment(environment);
  if (daemon === null) return null;
  return {
    key: `draft:${environment}:${projectId() ?? ""}:${projectDirectory()}`,
    daemon,
    agent: null,
    threadId: null,
    workspace: projectDirectory(),
  };
});

/** The catalogs already read for the scope on screen, and the reads still in
 * flight. Keeping these per agent means a draft can warm its remembered agent
 * without making the other four contend with the prompt that creates its thread,
 * while the picker still fills the rest when it is opened. */
let catalogScopeKey: string | null = null;
let catalogScopeDaemon: DaemonCommands | null = null;
let catalogScopeGeneration = 0;
const catalogLoaded = new Set<AgentKind>();
const catalogInFlight = new Map<AgentKind, Promise<boolean>>();
const catalogCachesRead = new Set<AgentKind>();
let catalogLevelsLoaded = false;
let catalogLevelsInFlight: Promise<boolean> | null = null;

function catalogScopeIsCurrent(scope: ModelCatalogScope, generation: number): boolean {
  return generation === catalogScopeGeneration && modelCatalogScope()?.key === scope.key;
}

function enterCatalogScope(scope: ModelCatalogScope): number {
  if (catalogScopeKey !== scope.key || catalogScopeDaemon !== scope.daemon) {
    catalogScopeKey = scope.key;
    catalogScopeDaemon = scope.daemon;
    ++catalogScopeGeneration;
    catalogLoaded.clear();
    catalogInFlight.clear();
    catalogCachesRead.clear();
    catalogLevelsLoaded = false;
    catalogLevelsInFlight = null;
    /* The rows stay as a head start; only their loading state belongs to the old
     * screen. */
    clearCatalogFetching();
  }
  return catalogScopeGeneration;
}

function leaveCatalogScope(): void {
  if (catalogScopeKey === null) return;
  catalogScopeKey = null;
  catalogScopeDaemon = null;
  ++catalogScopeGeneration;
  catalogLoaded.clear();
  catalogInFlight.clear();
  catalogCachesRead.clear();
  catalogLevelsLoaded = false;
  catalogLevelsInFlight = null;
  clearCatalogFetching();
}

/** Reads one agent's live catalog, joining a read already in flight for the same
 * scope. A catalog answered once per scope is not asked again; a failure leaves it
 * eligible for the next attempt. */
function loadCatalogAgent(
  scope: ModelCatalogScope,
  generation: number,
  agent: AgentKind,
): Promise<boolean> {
  const pending = catalogInFlight.get(agent);
  if (pending !== undefined) return pending;
  if (catalogLoaded.has(agent)) return Promise.resolve(true);

  setCatalogFetching(agent, true);
  const request = scope.threadId === null
    ? scope.daemon.catalog(agent, scope.workspace)
    : scope.daemon.availableModels(scope.threadId);
  let loading: Promise<boolean>;
  loading = request
    .then((answer) => {
      if (!catalogScopeIsCurrent(scope, generation)) return false;
      noteAvailableModels(agent, answer.data);
      if (agent === "dsh") {
        if (scope.threadId === null) noteDraftCompositions(answer.data);
      }
      focusModel(scope.threadId === null ? preferredModel() : currentShell()?.model ?? null);
      /* An agent that answered with a problem is not cached as read: the next
       * picker open retries it, while a successful empty list is an answer. */
      if (catalogProblem(agent) !== null) return false;
      catalogLoaded.add(agent);
      return true;
    })
    .catch((error: unknown) => {
      if (catalogScopeIsCurrent(scope, generation)) {
        setCatalogFetching(agent, false);
        if (agent === "dsh") {
          failAgentPresets(error instanceof Error ? error.message : String(error));
        }
        reportFailure("pi.availableModels", error);
      }
      return false;
    })
    .finally(() => {
      if (catalogInFlight.get(agent) === loading) catalogInFlight.delete(agent);
    });
  catalogInFlight.set(agent, loading);
  return loading;
}

function loadThreadThinkingLevels(
  scope: ModelCatalogScope,
  generation: number,
): Promise<boolean> {
  if (catalogLevelsLoaded) return Promise.resolve(true);
  if (catalogLevelsInFlight !== null) return catalogLevelsInFlight;
  const threadId = scope.threadId;
  if (threadId === null) return Promise.resolve(false);
  let loading: Promise<boolean>;
  loading = scope.daemon
    .availableThinkingLevels(threadId)
    .then((answer) => {
      if (!catalogScopeIsCurrent(scope, generation)) return false;
      noteThinkingLevels(answer.data);
      catalogLevelsLoaded = true;
      return true;
    })
    .catch((error: unknown) => {
      if (catalogScopeIsCurrent(scope, generation)) {
        reportFailure("pi.availableThinkingLevels", error);
      }
      return false;
    })
    .finally(() => {
      if (catalogLevelsInFlight === loading) catalogLevelsInFlight = null;
    });
  catalogLevelsInFlight = loading;
  return catalogLevelsInFlight;
}

/** The cache is a head start, not an answer: it fills the rail while the live read
 * is on its way and never empties rows the daemon already kept. */
function readDraftCatalogCaches(scope: ModelCatalogScope, generation: number): void {
  for (const choice of AGENT_CHOICES) {
    if (catalogCachesRead.has(choice.id)) continue;
    catalogCachesRead.add(choice.id);
    void scope.daemon
      .cachedCatalog(choice.id)
      .then((answer) => {
        if (!catalogScopeIsCurrent(scope, generation) || catalogLoaded.has(choice.id)) return;
        noteCachedModels(choice.id, answer.data);
        if (choice.id === "dsh") noteCachedCompositions(answer.data);
        focusModel(preferredModel());
      })
      /* A cache that cannot answer is not a failure to report: the live read is
       * the one whose refusal the picker shows. */
      .catch(() => {});
  }
}

function warmThreadCatalog(scope: ModelCatalogScope, generation: number): Promise<void> {
  const agent = scope.agent;
  if (agent === null) return Promise.resolve();
  return Promise.all([
    loadCatalogAgent(scope, generation, agent),
    loadThreadThinkingLevels(scope, generation),
  ]).then(() => undefined);
}

function warmDraftAgent(scope: ModelCatalogScope, generation: number): Promise<void> {
  readDraftCatalogCaches(scope, generation);
  return loadCatalogAgent(scope, generation, preferredAgent()).then(() => undefined);
}

function warmDraftAgents(scope: ModelCatalogScope, generation: number): Promise<void> {
  readDraftCatalogCaches(scope, generation);
  return Promise.all(
    AGENT_CHOICES.map((choice) => loadCatalogAgent(scope, generation, choice.id)),
  ).then(() => undefined);
}

/** Reads what the composer will need before the picker opens. A thread's own
 * agent is warmed with its session's levels. A draft reads every agent's cache and
 * the remembered agent's live catalog: the other live reads wait for the picker,
 * so choosing a project never competes with the prompt that creates its thread. */
export function prefetchModelCatalog(): Promise<void> {
  const scope = modelCatalogScope();
  if (scope === null) {
    leaveCatalogScope();
    return Promise.resolve();
  }
  const generation = enterCatalogScope(scope);
  return scope.threadId === null
    ? warmDraftAgent(scope, generation)
    : warmThreadCatalog(scope, generation);
}

/** Opening the picker asks for every agent's live catalog on a draft. A scope
 * that was already warmed only fills the agents it had not read yet. */
export function prefetchModelCatalogForPicker(): Promise<void> {
  const scope = modelCatalogScope();
  if (scope === null) {
    leaveCatalogScope();
    return Promise.resolve();
  }
  const generation = enterCatalogScope(scope);
  return scope.threadId === null
    ? warmDraftAgents(scope, generation)
    : warmThreadCatalog(scope, generation);
}

/** Opens the picker against the composer's control, or closes it again.
 *
 * The catalog is already being read by `prefetchModelCatalog` from the moment the
 * composer has a daemon. Opening joins that read rather than starting another, so
 * the popover has rows to draw or is already waiting on the same answer. A draft
 * opens on its preferred agent; the other agents are read for the rail's switches.
 * The answers arrive as promises, so opening never waits on a subprocess on the
 * thread that draws it. */
export function openModelPicker() {
  if (submissionLocked()) return;
  if (modelMenuOpen()) {
    closeModelPicker();
    return;
  }
  const id = activeThreadId();
  const daemon = id === null ? draftCommands() : commandsForThread(id);
  if (daemon === null) {
    connectionError.set(t("composer.noThreadForModel"));
    return;
  }
  closePermissionsMenu();
  /* A thread's agent is the thread's. A draft's is the one its first prompt would
   * run, so the picker's rows and its footer agree with what submission sends. */
  const threadAgent = id === null ? preferredAgent() : (currentShell()?.agent ?? "pi");
  const draftAgent = id === null ? preferredAgent() : threadAgent;
  const current = id === null ? preferredModel() : (currentShell()?.model ?? null);
  beginModelPicker(current, threadAgent);
  modelMenuOpen.set(true);
  /* A thread's compositions are its session's answer. A draft's arrive with its
   * routes: the harness answers both in one read of the host, so this only marks
   * the footer as waiting and lets the catalog below settle it. */
  if (draftAgent === "dsh") {
    clearAgentPresets();
    beginAgentPresetsRead();
    if (id !== null) {
      void daemon
        .availableAgentPresets(id)
        .then((answer) => noteAgentPresets(answer.data))
        .catch((error: unknown) => {
          failAgentPresets(error instanceof Error ? error.message : String(error));
          reportFailure("pi.availableAgentPresets", error);
        });
    }
  }
  if (id !== null) {
    refreshWorkModes();
  }
  void prefetchModelCatalogForPicker();
}

/** Folds a harness draft's compositions out of the catalog answer that carried
 * them. A host that could not be asked says so in both halves at once, which is
 * the same reason the model list shows. */
function noteDraftCompositions(data: unknown): void {
  const answer = (typeof data === "object" && data !== null ? data : {}) as {
    presets?: unknown;
    problem?: unknown;
  };
  if (answer.presets !== undefined && answer.presets !== null) {
    noteAgentPresets(answer.presets);
    return;
  }
  failAgentPresets(typeof answer.problem === "string" ? answer.problem : "");
}

/** The same fold for what a cache-only read carried. A cache that kept nothing is
 * silence, not an answer: the footer keeps waiting for the live read instead of
 * being told the host has no compositions. */
function noteCachedCompositions(data: unknown): void {
  const answer = (typeof data === "object" && data !== null ? data : {}) as { presets?: unknown };
  const presets = answer.presets;
  if (typeof presets !== "object" || presets === null) return;
  const rows = (presets as { presets?: unknown }).presets;
  if (!Array.isArray(rows) || rows.length === 0) return;
  noteAgentPresets(presets);
}

/** Closes the model picker and whatever its footer opened, so a selector cannot
 * outlive the popover it was placed in. */
export function closeModelPicker(): void {
  modelMenuOpen.set(false);
  closePermissionsMenu();
  closeAgentPresetsMenu();
}

/** The person is writing a prompt in the composer's input.
 *
 * A popover over the composer closes on a press outside it, but a native text
 * field takes that press itself: a tap on the input reaches it as the input's
 * focus, and the text that follows as its `onChange`, never as a press the popover
 * hears. So writing is what ends the choice — the picker left open over the prompt
 * goes, with the selector its footer may have opened and the selector the
 * composer's own chip opens, and so does the workspace menu. */
export function writingInComposer(): void {
  closeModelPicker();
  workspaceMenuOpen.set(false);
}

/** What this thread may do without asking, as its row says. A draft has no live
 * answer, so it shows the mode its first submission would carry. */
export function threadWorkMode(): PermissionMode {
  const agent = currentShell()?.agent ?? preferredAgent();
  return currentShell()?.workMode ?? preferredWorkMode(agent) ?? defaultWorkModeFor(agent);
}

/** Asks the thread's agent which modes it offers, and keeps the answer for the
 * control. The ids are the agent's: Pi answers with this app's three words, a
 * harness host with its own presets. */
export function refreshWorkModes(): void {
  const id = activeThreadId();
  const shell = currentShell();
  const agent = shell?.agent ?? preferredAgent();
  if (id === null && workModeCatalogAgent() === agent && availableWorkModes().length > 0) return;
  const environment = shell?.environmentId ?? draftEnvironment();
  const daemon = id === null ? commandsForEnvironment(environment) : commandsForThread(id);
  if (daemon === null) return;
  void daemon
    .availableWorkModes(id, id === null ? agent : undefined)
    .then((answer) => noteWorkModes(answer.data, agent))
    .catch((error: unknown) => reportFailure("pi.availableWorkModes", error));
}

/** Writes the mode where both the row and the running agent follow it. */
export function pickWorkMode(mode: PermissionMode): void {
  if (submissionLocked()) return;
  const id = activeThreadId();
  if (id === null) {
    /* A draft has no row to write; its first prompt carries this preference. */
    rememberWorkMode(preferredAgent(), mode);
    return;
  }
  const daemon = commandsForThread(id);
  if (daemon === null) return;
  const agent = currentShell()?.agent;
  void daemon
    .setWorkMode(id, mode)
    .then(() => {
      if (agent !== undefined) rememberWorkMode(agent, mode);
      refreshWorkModes();
    })
    .catch((error: unknown) => reportFailure("threads.setWorkMode", error));
}

/** T3 Code's `composer.mode`: opens the permission selector, or closes it again.
 * While the picker is open its footer owns the trigger, so the key opens that
 * selector rather than a second one against the composer. Otherwise it opens
 * against the control at the right edge of the context strip under the composer. */
export function openPermissionSelector(): void {
  if (submissionLocked()) return;
  if (permissionsMenu() !== null) {
    closePermissionsMenu();
    return;
  }
  if (sidebarPanel() !== null || settingsOpen()) return;
  refreshWorkModes();
  if (modelMenuOpen()) {
    permissionsMenu.set("picker");
    return;
  }
  permissionsMenu.set("composer");
}

/** Points this thread's session at one of Pi's models. The daemon re-reads the
 * session afterwards, so the row follows Pi's answer rather than a guess here. */
export function pickModel(model: CatalogModel) {
  if (submissionLocked()) return;
  const id = activeThreadId();
  if (id === null) {
    /* No thread yet: this pick is what the first prompt creates it with, so it is
     * remembered rather than written anywhere — there is nowhere yet to write. */
    rememberAgent(model.agent);
    rememberModel(model);
    clearThinkingLevels();
    dropLevelThisRouteLacks(model);
    /* A harness draft can start on a conversation its host already holds and be
     * composed from one of its presets; a Pi draft has neither, so what an earlier
     * pick left is dropped. The compositions are not asked for again: this pick was
     * made on rows the picker's own catalog answer carried them with. */
    if (model.agent === "dsh") {
      loadHostSessions(draftEnvironment());
    } else {
      draftSessionId.set(null);
      draftAgentPreset.set(null);
      clearAgentPresets();
    }
    return;
  }
  const daemon = commandsForThread(id);
  if (daemon === null) return;
  /* Thinking levels belong to the model, so the column cannot keep the old
   * model's, and the level the agent settles on after the switch is its answer to
   * report, not the one the thread had. */
  clearThinkingLevels();
  void daemon
    .setModel(id, model.provider, model.id)
    .then(() => {
      /* The agent accepted the model, so it is what the sessions after this one
       * start from rather than a choice this thread alone remembers. */
      rememberModel(model);
    })
    .then(() => daemon.availableThinkingLevels(id))
    .then((answer) => noteThinkingLevels(answer.data))
    .catch((error: unknown) => reportFailure("pi.setModel", error));
}

/** Sets the session's thinking level. Pi answers with success alone, so the level
 * the row mirrors comes back from the daemon's re-read of the session. */
export function pickThinkingLevel(level: string) {
  if (submissionLocked()) return;
  const id = activeThreadId();
  if (id === null) {
    /* A draft has no session to tell: the level it picks is the one its first
     * prompt puts on the session the prompt creates. */
    rememberThinkingLevel(level);
    return;
  }
  const daemon = commandsForThread(id);
  if (daemon === null) return;
  void daemon
    .setThinkingLevel(id, level)
    .then(() => {
      /* The level is the user's choice for the sessions that follow too, not
       * only this thread's. */
      rememberThinkingLevel(level);
    })
    .then(() => daemon.refreshState(id))
    .catch((error: unknown) => reportFailure("pi.setThinkingLevel", error));
}

/** Drops a remembered level the route a draft now runs does not declare.
 *
 * The levels belong to the model, so a pick on a route can leave the remembered
 * one behind: the first prompt would be refused for it, and forgetting it there
 * would look like the choice was lost. A route the agent said nothing about keeps
 * it: only its session can say, and that is where the level is tried. */
function dropLevelThisRouteLacks(model: CatalogModel): void {
  const levels = declaredLevels(model);
  const level = preferredThinkingLevel();
  if (levels === null || level === null) return;
  if (!levels.includes(level)) forgetThinkingLevel();
}

/** Friendly metadata enriches the route's label without mutating the live session. */
export function composerModelName(): string {
  const shell = currentShell();
  const model = shell?.model ?? (activeThreadId() === null ? preferredModel() : null);
  if (model === null) return t("model.choose");
  const agent = shell?.agent ?? preferredAgent();
  return catalogModelName(agent, model) ?? t("model.choose");
}

/** The same name for the closed composer trigger, without the route suffix the
 * agent appends. A route such as "SuperGPT · Macmini" would widen the trigger's
 * hover surface without naming another model; the picker still shows it. */
export function composerModelTriggerName(): string {
  return modelTriggerName(composerModelName());
}

/** The thread's own thinking level, or the remembered choice for a draft. */
export function composerThinkingLevel(): string | null {
  const shell = currentShell();
  if (shell !== null) return shell.thinkingLevel;
  return activeThreadId() === null ? preferredThinkingLevel() : null;
}

/* The settings dialog. One setting lives here: which Pi the daemon starts. It is
 * the daemon's row, read when the dialog opens and written back through a command,
 * so two windows cannot end up running two different builds of Pi. */

/** Opens the dialog from the sidebar's control, or closes it again.
 *
 * The read happens on open rather than at startup: the answer is a couple of `stat`
 * calls the daemon makes, not something worth doing before the transcript is on
 * screen, and a panel that opened with a stale path would show a program the daemon
 * had stopped using. */
export function openSettings() {
  if (settingsOpen()) {
    settingsOpen.set(false);
    return;
  }
  closePermissionsMenu();
  settingsOpen.set(true);
}

let settingsReadGeneration = 0;

/** Starts one read of Pi's program for settings, and returns its generation: a
 * response is shown only while it is still the newest read. */
export function beginSettingsRead(): number {
  return ++settingsReadGeneration;
}

/** Whether a response belongs to the newest settings read. */
export function settingsReadIsCurrent(generation: number): boolean {
  return generation === settingsReadGeneration;
}

/** Makes every response in flight stale, as closing the page does. */
export function invalidateSettingsReads(): void {
  ++settingsReadGeneration;
}

/** Names the Pi in the field, or clears the setting when the field is empty.
 *
 * The panel stays open on a refusal and shows the daemon's words: a rejected path is
 * something to fix and retry, and closing would throw away both the draft and the
 * reason. On success the panel redraws from the answer, which is the daemon saying
 * what it would exec now — not what this window typed into it. */
export function savePiProgram() {
  const environmentId = settingsEnvironmentId();
  const daemon = commandsForEnvironment(environmentId);
  if (daemon === null || !environmentReady(environmentId) || piSaving()) return;
  const generation = settingsReadGeneration;
  const named = piDraft().trim();
  notePiSaving(true);
  notePiRefusal(null);
  void daemon
    .setPiProgram(named === "" ? null : named)
    .then((program) => {
      if (generation === settingsReadGeneration) notePiProgram(program);
    })
    .catch((error: unknown) => {
      if (generation !== settingsReadGeneration) return;
      notePiRefusal(
        error instanceof DaemonFailure
          ? error.message
          : t("errors.methodFailed", { method: "environment.setPiProgram", detail: error instanceof Error ? error.message : String(error) }),
      );
    })
    .finally(() => {
      if (generation === settingsReadGeneration) notePiSaving(false);
    });
}

/* The header's thread actions, T3 Code's `ChatHeader` menu: a single click on the
 * title opens it, a double click renames, and a right click on the breadcrumb
 * opens it at the pointer. The click is delayed past the rename interval so a
 * double click never leaves a menu open behind the input. */
export const TITLE_MENU_OPEN_DELAY_MS = 500;
export let titleMenuTimer: ReturnType<typeof setTimeout> | null = null;

export function cancelTitleMenu() {
  if (titleMenuTimer === null) return;
  clearTimeout(titleMenuTimer);
  titleMenuTimer = null;
}

/** The actions Nexo can actually take on the thread on screen. */
export function threadMenuItems(): MenuItem[] {
  const shell = currentShell();
  if (shell === null) return [];
  const branch = shell.branch;
  return [
    { label: t("threadMenu.rename"), onSelect: startRename },
    isSettled(shell)
      ? { label: t("threadMenu.unsettle"), onSelect: () => settle(shell.id, false) }
      : { label: t("threadMenu.settle"), onSelect: () => settle(shell.id, true) },
    { type: "separator" },
    {
      label: t("threadMenu.copyPath"),
      onSelect: () => void Clipboard.writeText(shell.worktreePath ?? projects()[shell.project]?.path ?? ""),
    },
    ...(branch === null
      ? []
      : [{ label: t("threadMenu.copyBranch"), onSelect: () => void Clipboard.writeText(branch) }]),
  ];
}

export function openThreadMenu(at: { x: number; y: number }) {
  const items = threadMenuItems();
  if (items.length === 0) return;
  void Menu.popup(items, at);
}

export function scheduleTitleMenu(at: { x: number; y: number }) {
  cancelTitleMenu();
  titleMenuTimer = setTimeout(() => {
    titleMenuTimer = null;
    openThreadMenu(at);
  }, TITLE_MENU_OPEN_DELAY_MS);
}

/** The pointer's row owns the menu, even when another conversation is on screen. */
export function openSidebarThreadMenu(id: string, at: { x: number; y: number }): void {
  const shell = projectedShell(id);
  if (shell === null) return;
  cancelTitleMenu();
  const items = sidebarThreadMenu({
    shell, project: projects()[shell.project], scope: expandedProjectScope(),
    canMutate: environmentReady(shell.environmentId) && !pendingThreadActions().includes(id) && !threadSubmissionPreparing(id),
    working: isThreadWorking(shell, now()),
    onAction: (action) => runSidebarThreadAction(id, action),
  });
  void Menu.popup(items, at).catch((error: unknown) => reportFailure("thread menu", error));
}

export function runSidebarThreadAction(id: string, action: SidebarThreadAction): void {
  // A native menu may outlive a projection update or reconnection.
  const shell = projectedShell(id);
  if (shell === null) return;
  const project = projects()[shell.project];
  let copied: string | null = null;
  switch (action) {
    case "filter-by-project":
      if (project) projectScope.set(expandedProjectScope().includes(project.id) ? [] : [project.id]);
      return;
    case "copy-path": copied = shell.worktreePath ?? project?.path ?? null; break;
    case "copy-branch": copied = shell.branch; break;
    case "copy-thread-id": copied = id; break;
    case "rename": startRename(id, "sidebar"); return;
    case "fork": forkThread(id); return;
    case "delete": askDeleteThread(id); return;
    case "settle": {
      const wasCurrent = activeThreadId() === id;
      const next = wasCurrent
        ? nextThreadAfterClose(sidebarThreads(allShells(), projects(), expandedProjectScope(), search(), now(), sidebarEnvironmentLabels(), projectGroupLabels()), id)
        : null;
      runThreadCommand(id, "threads.settle", async (daemon) => {
        await daemon.settleThread(id);
        if (!wasCurrent || commandsForThread(id) !== daemon || activeThreadId() !== id) return;
        if (next !== null) openThread(next);
        else startNewThread(shell.project);
      });
      return;
    }
    default: changeThreadState(id, action); return;
  }
  if (copied !== null) {
    void Clipboard.writeText(copied).catch((error: unknown) => reportFailure("copy", error));
  }
}

/** Asks before deleting. The row is read again when the answer comes, because a
 * native menu can outlive the thread it was opened on. */
export function askDeleteThread(id: string): void {
  if (commandsForThread(id) === null || pendingThreadActions().includes(id) || threadSubmissionPreparing(id)) return;
  if (projectedShell(id) === null) return;
  deletingThread.set(id);
}

/** Ends a thread.
 *
 * Deleting takes the row out of every list the daemon answers, so a window left
 * looking at it would be showing a conversation with nothing to send it to: the
 * next row in the sidebar takes the screen, and an empty sidebar starts a new
 * thread the way settling out of the last one does. */
export function confirmDeleteThread(id: string): void {
  deletingThread.set(null);
  const wasCurrent = activeThreadId() === id;
  const next = wasCurrent
    ? nextThreadAfterClose(sidebarThreads(allShells(), projects(), expandedProjectScope(), search(), now(), sidebarEnvironmentLabels(), projectGroupLabels()), id)
    : null;
  const project = projectedShell(id)?.project ?? DEFAULT_PROJECT_ID;
  const environment = projectedShell(id)?.environmentId;
  runThreadCommand(id, "threads.delete", async (daemon) => {
    await daemon.deleteThread(id);
    if (environment !== undefined) setTerminalDraft(terminalDraftKey(environment, id), []);
    if (!wasCurrent || commandsForThread(id) !== daemon || activeThreadId() !== id) return;
    if (next !== null) openThread(next);
    else startNewThread(project);
  });
}

/** The title being renamed, only while it is the header of the thread on screen. */
export function renamingTitle(): string | null {
  const edit = renaming();
  return edit !== null && edit.surface === "header" && edit.id === activeThreadId() ? edit.title : null;
}

export function startRename(id = activeThreadId(), surface: "header" | "sidebar" = "header") {
  if (id === null || commandsForThread(id) === null || pendingThreadActions().includes(id) || threadSubmissionPreparing(id)) return;
  const shell = projectedShell(id);
  if (shell === null) return;
  renaming.set({ id: shell.id, title: shell.title, surface });
}

export function commitRename(expectedId = renaming()?.id) {
  const edit = renaming();
  const daemon = commandsForThread(edit?.id ?? expectedId ?? null);
  if (edit === null || edit.id !== expectedId || daemon === null) return;
  renaming.set(null);
  const title = edit.title.trim();
  if (title === "" || title === projectedShell(edit.id)?.title) return;
  runThreadCommand(edit.id, "threads.rename", (current) => current.renameThread(edit.id, title));
}

/** A row has at most one local write in flight, including inline title edits. */
export function runThreadCommand(id: string, method: string, action: (daemon: DaemonCommands) => Promise<unknown>): void {
  const daemon = commandsForThread(id);
  if (daemon === null || pendingThreadActions().includes(id) || threadSubmissionPreparing(id)) return;
  pendingThreadActions.set([...pendingThreadActions(), id]);
  void action(daemon).catch((error: unknown) => {
    if (commandsForThread(id) === daemon) reportFailure(method, error);
  }).finally(() => pendingThreadActions.set(pendingThreadActions().filter((pending) => pending !== id)));
}

/** Publish no optimistic state: every shelf follows the daemon's committed row. */
export function changeThreadState(
  id: string,
  action: "pin" | "unpin" | "settle" | "unsettle" | "archive" | "unarchive",
): void {
  const method = action === "pin" || action === "unpin" ? "threads.pin" : `threads.${action}`;
  runThreadCommand(id, method, (daemon) => {
    if (action === "pin" || action === "unpin") return daemon.pinThread(id, action === "pin");
    if (action === "archive") return daemon.archiveThread(id);
    if (action === "unarchive") return daemon.unarchiveThread(id);
    return action === "settle" ? daemon.settleThread(id) : daemon.unsettleThread(id);
  });
}

export function settle(threadId: string, toSettled: boolean) {
  changeThreadState(threadId, toSettled ? "settle" : "unsettle");
}

export function cancelRename() {
  renaming.set(null);
}

/** Every thread's row, for the workspace choices that span threads. */
export function allShells(): ThreadShell[] {
  const shells: ThreadShell[] = [];
  for (const id of projectedThreadIds()) {
    const shell = projectedShell(id);
    if (shell !== null) shells.push(shell);
  }
  return shells;
}

/** Re-reads the selected thread's workspace: repository, branch and branches.
 *
 * The daemon answers, so this is a promise and never blocks the thread that draws
 * the window — it runs when the connection comes up and when the workspace menu is
 * opened. A failure says the repository is not there rather than leaving the menu
 * showing a branch that was read before the checkout moved. */
export let workspaceProbeGeneration = 0;
export function probeWorkspace() {
  const generation = ++workspaceProbeGeneration;
  const environmentId = activeEnvironmentId();
  const daemon = commandsForEnvironment(environmentId);
  const directory = workspaceDirectory();
  isGitRepo.set(false);
  repoRoot.set("");
  repoBranch.set(null);
  knownBranches.set([]);
  if (daemon === null || directory === "") {
    isGitRepo.set(false);
    return;
  }
  void daemon
    .probeWorkspace(directory)
    .then((probe) => {
      if (generation !== workspaceProbeGeneration || daemon !== commandsForEnvironment(environmentId)) return;
      isGitRepo.set(probe.isGitRepo);
      repoRoot.set(probe.repoRoot === "" ? directory : probe.repoRoot);
      repoBranch.set(probe.branch);
      return daemon.branches(probe.repoRoot === "" ? directory : probe.repoRoot);
    })
    .then((answer) => {
      if (answer && generation === workspaceProbeGeneration && daemon === commandsForEnvironment(environmentId)) knownBranches.set(answer.branches);
    })
    .catch(() => {
      if (generation === workspaceProbeGeneration && daemon === commandsForEnvironment(environmentId)) isGitRepo.set(false);
    });
}

/** T3 Code's reuse choice: work in a checkout another thread already made.
 *
 * The daemon checks the path against the repository's own list of checkouts and
 * reads the branch off it, so the row cannot end up naming a directory the thread
 * has no claim on. The thread's process follows the row: the daemon stops the one
 * rooted in the checkout being left and starts one in the new one. */
export function usePreviousWorktree() {
  const id = activeThreadId();
  const shell = currentShell();
  const daemon = commandsForThread(id);
  if (id === null || shell === null || daemon === null || threadSubmissionPreparing(id)) return;
  const seed = resolvePreviousWorktreeSeed(allShells(), shell.worktreePath);
  if (seed === null) return;
  void daemon
    .attachWorktree(id, repoRoot(), seed.worktreePath)
    .then(() => probeWorkspace())
    .catch((error: unknown) => reportFailure("workspace.attachWorktree", error));
}

/** Removes the active thread's checkout.
 *
 * Which thread may delete it is the daemon's question to answer — it has every
 * row — so the local orphan check is gone and a `CONFLICT` is read from the
 * refusal, which names the thread still on the checkout. */
export function removeActiveWorktree() {
  const id = activeThreadId();
  const shell = currentShell();
  const daemon = commandsForThread(id);
  if (id === null || shell === null || shell.worktreePath === null || daemon === null || threadSubmissionPreparing(id)) return;
  void daemon
    .removeWorktree(id, repoRoot(), shell.worktreePath)
    .then(() => probeWorkspace())
    .catch((error: unknown) => reportFailure("workspace.removeWorktree", error));
}

export function shorten(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 32 ? `${clean.slice(0, 32)}…` : clean || t("sidebar.newThread");
}

/* What a failed command means for the window. The daemon's message is written for
 * a person, so it is shown rather than replaced; the two cases where the code
 * changes what the app does are named here rather than at every call site. */
export function reportFailure(method: string, error: unknown): void {
  if (error instanceof DaemonFailure) {
    /* A thread with no process has nothing to abort and no queue to clear. That is
     * an answer, not a fault to show, and Esc is the key that hits it most often. */
    if (error.code === "RUNTIME_GONE" && (method === "pi.abort" || method === "pi.clearQueue")) {
      return;
    }
    connectionError.set(error.message);
    return;
  }
  const detail = error instanceof Error ? error.message : String(error);
  connectionError.set(t("errors.methodFailed", { method, detail }));
}

/** Takes the images a paste or the picker brought. Files that are not images are
 * left to the input, so a paste of text and a picture still puts its text in. */
export function admitDraftImages(files: readonly File[]) {
  if (files.length === 0) return;
  const intake = addPastedImages(draftImages(), files, () => `image-${++nextDraftImageId}`);
  ++composerRevision;
  draftImages.set(intake.images);
  draftImageError.set(intake.error);
}

/** Opens the system's image picker: the paperclip's own way in, beside a paste. */
export function pickDraftImages() {
  void Picker.pickImages({ multiple: true, limit: MAX_DRAFT_IMAGES })
    .then((picked) => admitDraftImages(picked.map((entry) => entry.file)))
    .catch((error: unknown) => {
      draftImageError.set(error instanceof Error ? error.message : String(error));
    });
}

/** Removes one image from the draft, giving back the preview it held. */
export function removeDraftImage(id: string) {
  const image = draftImages().find((entry) => entry.id === id);
  if (image === undefined) return;
  ++composerRevision;
  releaseImages([image]);
  draftImages.set(draftImages().filter((entry) => entry !== image));
  draftImageError.set(null);
}

/** Lets the draft go of the images it is done with: they were sent, or the draft
 * they were in was replaced. One pasted since the send stays. */
export function dropDraftImages(dropped: readonly ComposerImage[]) {
  if (dropped.length === 0) return;
  const ids = new Set(dropped.map((image) => image.id));
  releaseImages(dropped);
  draftImages.set(draftImages().filter((image) => !ids.has(image.id)));
  draftImageError.set(null);
}

/** Sends the draft, choosing how as T3 Code's composer does: a new turn while
 * idle, steering into the running one, or a queue for after it (⌘/Ctrl held). */
export function dispatchPrompt(alternateModifier = false, text = draft()) {
  const prompt = text.trim();
  const contexts = draftTerminalContexts();
  if ((!prompt && contexts.length === 0) || connection() !== "ready" || projectActionBusy() || submissionLocked()) return;

  /* Return while a command word is still being typed completes the top row instead
   * of sending: `/permission` alone is not a line anyone means to run bare. The
   * second Return, after the space, sends it with its arguments. */
  const query = commandQuery(text);
  if (query !== null) {
    const rows = filterCommands(query);
    if (rows.length > 0) {
      changeComposerDraft(completedDraft(rows[0].name));
      historyIndex.set(null);
      return;
    }
  }

  const tooLong = promptLengthError(promptWithTerminalContext(text, draftTerminalContextText()));
  if (tooLong !== null) {
    connectionError.set(tooLong);
    return;
  }

  void dispatchPromptWithImages(prompt, alternateModifier, contexts);
}

/** Reads the draft's images and sends them with its text.
 *
 * The read is the only part that waits: the bytes go out base64, beside the text,
 * in the one command that carries both, so a prompt is never sent in halves. */
async function dispatchPromptWithImages(prompt: string, alternateModifier: boolean, contexts: readonly TerminalContext[]) {
  if (submissionLocked()) return;
  // Resolve the route and options before reading files or awaiting registration.
  const mode = resolveDispatchMode({ running: runInFlight(), alternateModifier });
  const attempt = beginComposerSubmission(prompt, draftImages(), undefined, contexts);
  if (attempt === null) return;
  try {
    const attached = await promptImages(attempt.input.snapshot.images);
    if (mode === "send" || attempt.originThread === null) {
      await submitComposerAttempt(attempt, attached);
    } else {
      const id = attempt.originThread;
      const method = mode === "steer" ? "pi.steer" : "pi.followUp";
      try {
        if (mode === "steer") await attempt.daemon.steer(id, attempt.payload.text, attached);
        else await attempt.daemon.followUp(id, attempt.payload.text, attached);
        clearAcceptedInput(attempt);
      } catch (error: unknown) { reportFailure(method, error); }
    }
  } catch (error: unknown) {
    if (attempt.input.owns(composerView)) {
      connectionError.set(t("errors.pastedImages", { error: error instanceof Error ? error.message : String(error) }));
    }
  } finally { finishComposerAttempt(attempt); }
}

function composerInput() {
  return { view: composerView, revision: composerRevision, text: draft(), images: draftImages() };
}

/** Only a request attempt is local. Messages, runs and their phase belong to the daemon. */
function beginComposerSubmission(prompt: string, images: readonly ComposerImage[], existingId?: string,
  contexts: readonly TerminalContext[] = emptyTerminalDraft): ComposerAttempt | null {
  if (submissionLocked()) return null;
  const id = existingId ?? activeThreadId();
  const shell = id === null ? null : projectedShell(id);
  if (id !== null && (shell === null || threadSubmissionPreparing(id))) return null;
  const environment = shell?.environmentId ?? draftEnvironment();
  const daemon = id === null ? commandsForEnvironment(environment) : commandsForThread(id);
  if (daemon === null) return null;
  const snapshot = composerInput();
  const wantsWorktree = id === null && draftEnvMode() === "worktree" && isGitRepo();
  const selectedModel = preferredModel();
  const selectedWorkMode = id === null ? preferredWorkMode(preferredAgent()) : null;
  const retryInitialSelection = composerNeedsInitialSelection && id === activeThreadId() && shell?.agent === preferredAgent();
  const initialSession = id === null || sessionNeedsPreference(id) || retryInitialSelection ? {
    model: selectedModel === null ? null : { provider: selectedModel.provider, id: selectedModel.id, name: selectedModel.name },
    thinkingLevel: preferredThinkingLevel(),
  } : undefined;
  const input = new SubmissionDraft({ ...snapshot, images,
    revision: snapshot.text.trim() === prompt ? snapshot.revision : -1 }, initialSession !== undefined);
  const sessionId = draftSessionId();
  const preset = draftAgentPreset();
  const payload: SubmitInput = id === null ? {
    title: shorten(prompt), agent: preferredAgent(), text: prompt,
    ...(wantsWorktree ? {} : { workspace: projectDirectory() }),
    ...(sessionId === null ? {} : { sessionId }),
    ...(preset === null ? {} : { agentPreset: preset }),
    ...(selectedWorkMode === null ? {} : { initialWorkMode: selectedWorkMode }),
  } : { threadId: id, text: promptWithTerminalContext(prompt, formatTerminalContexts(contexts)) };
  if (initialSession) payload.initialSession = initialSession;
  if (wantsWorktree) payload.worktree = {
    workspace: repoRoot(), branch: branchNameFromPrompt(prompt, knownBranches()),
    baseRef: repoBranch() ?? "HEAD", startFromOrigin: startFromOrigin(),
  };
  const attempt: ComposerAttempt = { input, environment, originThread: id, daemon, payload,
    accepted: null, token: {}, contexts,
    project: id === null ? currentProject(daemon, environment) : Promise.resolve(null) };
  // A file read can fail before the registration promise is awaited.
  void attempt.project.catch(() => undefined);
  submissionTransport.set({ token: attempt.token, view: composerView, accepted: null });
  workspaceMenuOpen.set(false);
  closeModelPicker();
  closePermissionsMenu();
  sessionPanel.set(false);
  return attempt;
}

function clearAcceptedInput(attempt: ComposerAttempt): boolean {
  const plan = attempt.input.accept(composerInput());
  if (attempt.originThread !== null && attempt.contexts.length > 0) {
    const key = terminalDraftKey(attempt.environment, attempt.originThread);
    const sent = new Set(attempt.contexts.map(({ id }) => id));
    setTerminalDraft(key, (terminalDrafts().get(key) ?? []).filter((context) => !sent.has(context.id)));
  }
  if (plan === null) return false;
  if (plan.clearText) draft.set("");
  const removed = new Set(plan.removeImages.map((image) => image.id));
  // The attempt retains the previews until its outcome is known, for failure recovery.
  draftImages.set(draftImages().filter((image) => !removed.has(image.id)));
  historyIndex.set(null);
  draftImageError.set(null);
  return true;
}

function acceptedComposerSubmission(attempt: ComposerAttempt, accepted: SubmissionIdentity): void {
  if (attempt.accepted !== null) return;
  attempt.accepted = accepted;
  if (!clearAcceptedInput(attempt)) return;
  connectionError.set("");
  if (attempt.originThread === null) {
    openThread(accepted.threadId, attempt.environment);
    attempt.input.moveTo(composerView);
  }
  submissionTransport.set({ token: attempt.token, view: composerView, accepted });
}

async function submitComposerAttempt(attempt: ComposerAttempt, images: readonly PromptImage[]): Promise<void> {
  try {
    if (attempt.originThread === null) {
      const projectId = await attempt.project;
      if (projectId === null) {
        if (attempt.input.owns(composerView)) {
          addProjectEnvironment.set(attempt.environment);
          openSidebarPanel("add");
        }
        return;
      }
      attempt.payload.projectId = projectId;
    }
    const answer = await attempt.daemon.submit({ ...attempt.payload, images },
      (accepted) => acceptedComposerSubmission(attempt, accepted));
    // The accepted frame may have been lost. A final/reconciled response is sufficient.
    acceptedComposerSubmission(attempt, answer);
    if (attempt.input.owns(composerView)) {
      composerNeedsInitialSelection = false;
      if (attempt.payload.worktree) draftEnvMode.set("local");
      if (answer.disposition === "handled") probeWorkspace();
      transcriptList?.scrollToEnd({ animated: false });
    }
    if (attempt.originThread !== null && projectedShell(answer.threadId)?.title === t("sidebar.newThread")) {
      void attempt.daemon.renameThread(answer.threadId, shorten(attempt.payload.text))
        .catch((error: unknown) => reportFailure("threads.rename", error));
    }
  } catch (error: unknown) {
    const details = submissionFailureDetails(error);
    if (details) acceptedComposerSubmission(attempt, details);
    if (details && attempt.input.retryRequiresInitialSession(composerView, details)) {
      composerNeedsInitialSelection = true;
    } else if (attempt.input.owns(composerView)
        && (details?.promptDispatched === true || details?.outcomeUnknown || (error instanceof DaemonFailure && error.outcomeUnknown))) {
      composerNeedsInitialSelection = false;
    }
    if (details?.promptDispatched === false && !details.outcomeUnknown && attempt.input.canRestore(composerInput())) {
      draft.set(attempt.input.snapshot.text);
      draftImages.set([...attempt.input.snapshot.images]);
      if (attempt.originThread !== null && attempt.contexts.length > 0) {
        setTerminalDraft(terminalDraftKey(attempt.environment, attempt.originThread), attempt.contexts);
      }
    }
    if (attempt.input.owns(composerView)) reportFailure("threads.submit", error);
  }
}

function finishComposerAttempt(attempt: ComposerAttempt): void {
  const held = new Set(draftImages().map((image) => image.id));
  releaseImages(attempt.input.snapshot.images.filter((image) => !held.has(image.id)));
  if (submissionTransport()?.token === attempt.token && attempt.accepted === null) submissionTransport.set(null);
}

/** A new turn, for either agent and either an existing thread or a draft. */
export function sendMessage(prompt: string, images: readonly PromptImage[] = [], existingId?: string): void {
  const attempt = beginComposerSubmission(prompt, [], existingId);
  if (attempt !== null) void submitComposerAttempt(attempt, images).finally(() => finishComposerAttempt(attempt));
}

/** Whether the user dismissed the `/` list for the draft they are typing. It comes
 * back the next time the command word changes, which is what makes Esc a "not now"
 * rather than "never". */
export const composerCommandsHidden = signal(false);
export const composerCommandsKey = signal("");

/** The thread whose command catalog the composer last asked for. A `/` list is the
 * agent's, so switching threads has to ask again rather than show the old one. */
export let commandsFetchedFor: string | null = null;

/** The commands the current draft is choosing between, or `null` when the draft is
 * not typing a command word. */
export function slashRows(): ReturnType<typeof filterCommands> | null {
  const query = commandQuery(draft());
  return query === null ? null : filterCommands(query);
}

/** Asks the thread's agent what commands it has, once per thread. */
export function refreshCommands(): void {
  const id = activeThreadId();
  if (id === null || commandsFetchedFor === id) return;
  const daemon = commandsForThread(id);
  if (daemon === null) return;
  commandsFetchedFor = id;
  clearCommands();
  void daemon
    .availableCommands(id)
    .then((answer) => noteCommands(answer.data))
    .catch((error: unknown) => reportFailure("pi.availableCommands", error));
}

/** What the harness host needs to authenticate, and which of those it has. The
 * values are never read back; each field is a write waiting to happen. */
export const harnessCredentials = signal<HarnessCredential[]>([]);
export const harnessCredentialsProblem = signal<string | null>(null);
export const harnessCredentialsBusy = signal(false);
export const harnessCredentialDrafts = signal<Record<string, string>>({});
export let harnessCredentialsGeneration = 0;

export function credentialDraft(reference: string): string {
  return harnessCredentialDrafts()[reference] ?? "";
}

export function noteCredentialDraft(reference: string, value: string): void {
  harnessCredentialDrafts.set({ ...harnessCredentialDrafts(), [reference]: value });
}

/** Asks the selected environment's harness what it needs. The host may have to boot,
 * so this is a page-open cost, not a render one. */
export function loadHarnessCredentials(): void {
  const daemon = commandsForEnvironment(settingsEnvironmentId());
  if (daemon === null) return;
  const generation = ++harnessCredentialsGeneration;
  harnessCredentialsBusy.set(true);
  harnessCredentialsProblem.set(null);
  void daemon
    .harnessCredentials()
    .then((answer) => {
      if (generation !== harnessCredentialsGeneration) return;
      harnessCredentials.set(answer.credentials);
      harnessCredentialsProblem.set(answer.problem);
    })
    .catch((error: unknown) => {
      if (generation !== harnessCredentialsGeneration) return;
      harnessCredentials.set([]);
      harnessCredentialsProblem.set(error instanceof Error ? error.message : String(error));
    })
    .finally(() => {
      if (generation === harnessCredentialsGeneration) harnessCredentialsBusy.set(false);
    });
}

/** Writes one key to the host and re-reads what it says it has. */
export function saveHarnessCredential(reference: string): void {
  const daemon = commandsForEnvironment(settingsEnvironmentId());
  const value = credentialDraft(reference).trim();
  if (daemon === null || value === "" || harnessCredentialsBusy()) return;
  harnessCredentialsBusy.set(true);
  harnessCredentialsProblem.set(null);
  void daemon
    .setHarnessCredential(reference, value)
    .then(() => {
      noteCredentialDraft(reference, "");
    })
    .then(() => loadHarnessCredentials())
    .catch((error: unknown) => {
      harnessCredentialsProblem.set(error instanceof Error ? error.message : String(error));
      harnessCredentialsBusy.set(false);
    });
}

export function clearHarnessCredential(reference: string): void {
  const daemon = commandsForEnvironment(settingsEnvironmentId());
  if (daemon === null || harnessCredentialsBusy()) return;
  harnessCredentialsBusy.set(true);
  harnessCredentialsProblem.set(null);
  void daemon
    .clearHarnessCredential(reference)
    .then(() => loadHarnessCredentials())
    .catch((error: unknown) => {
      harnessCredentialsProblem.set(error instanceof Error ? error.message : String(error));
      harnessCredentialsBusy.set(false);
    });
}

/** The conversations the harness host already holds, newest first, and why it
 * could not be asked when it could not. */
export type HostSession = { sessionId: string; title: string; cwd: string; updatedAtMs: number | null };
export const hostSessions = signal<HostSession[]>([]);
export const hostSessionsProblem = signal<string | null>(null);
export let hostSessionsGeneration = 0;

/** Asks the environment's harness host what it already has. Best effort: a machine
 * with no harness answers with none, and the draft offers "Start fresh" anyway. */
export function loadHostSessions(environmentId: EnvironmentId): void {
  const daemon = commandsForEnvironment(environmentId);
  if (daemon === null) return;
  const generation = ++hostSessionsGeneration;
  hostSessionsProblem.set(null);
  void daemon
    .availableSessions()
    .then((answer) => {
      if (generation !== hostSessionsGeneration) return;
      hostSessions.set(answer.sessions);
      hostSessionsProblem.set(answer.problem);
    })
    .catch((error: unknown) => {
      if (generation !== hostSessionsGeneration) return;
      hostSessions.set([]);
      hostSessionsProblem.set(error instanceof Error ? error.message : String(error));
    });
}

/** The conversation a harness draft would continue, or null for a new one.
 *
 * A harness thread can start on a conversation its host already holds, and that
 * choice belongs to the draft it is about: Pi's sessions are resumed by the
 * daemon's own row, so a Pi draft has nothing to choose and ignores this. */
export const draftSessionId = signal<string | null>(null);
/** Whether the conversation picker is open over the draft composer. */
export const sessionPanel = signal(false);
/** The composition a harness draft would be built with, when the person picked one.
 * `null` means the host's default, which is what a session naming none gets. */
export const draftAgentPreset = signal<string | null>(null);

/** What the picker's footer draws for the thread on screen, or `null` when the
 * thread is not a harness one.
 *
 * A draft has a composition to choose — it is a creation-time decision — and the
 * thread it becomes carries it. A session that has started its first turn keeps
 * what it was composed with, so past that point the control only reports it. */
export function agentPresetChoice(): AgentPresetChoice | null {
  const id = activeThreadId();
  const agent = id === null ? preferredAgent() : (projectedShell(id)?.agent ?? "pi");
  if (agent !== "dsh") return null;
  const options = availableAgentPresets();
  if (id === null) {
    return { current: draftAgentPreset() ?? defaultAgentPreset(), options, editable: true };
  }
  return { current: selectedAgentPreset(), options, editable: projectedMessages(id).length === 0 };
}

/** Keeps the composition a draft would be built with, or asks the session to
 * recompose. The host is the one that decides whether a change still takes. */
export function pickAgentPreset(preset: string): void {
  if (submissionLocked()) return;
  const id = activeThreadId();
  if (id === null) {
    draftAgentPreset.set(preset);
    return;
  }
  const daemon = commandsForThread(id);
  if (daemon === null) return;
  void daemon
    .setAgentPreset(id, preset)
    .then(() => daemon.availableAgentPresets(id))
    .then((answer) => noteAgentPresets(answer.data))
    .catch((error: unknown) => reportFailure("pi.setAgentPreset", error));
}

/** Opens the conversation picker: a new conversation, or one the host holds. The
 * list is asked for on the press, so a draft that never opens it never starts a
 * harness host to answer. */
export function openDraftSessions(): void {
  if (submissionLocked()) return;
  loadHostSessions(draftEnvironment());
  sessionPanel.set(true);
}

/** Keeps the conversation the first prompt would continue. */
export function chooseDraftSession(sessionId: string | null): void {
  if (submissionLocked()) return;
  draftSessionId.set(sessionId);
  sessionPanel.set(false);
}

/** Branches a thread's conversation into a new thread and opens it.
 *
 * The daemon makes the row and starts it on the branch the agent returned, so this
 * only has to subscribe the new thread: a fork is another way to continue the same
 * work, in the same checkout, with the same agent. */
export function forkThread(id: string): void {
  const shell = projectedShell(id);
  const daemon = commandsForThread(id);
  if (shell === null || daemon === null || threadSubmissionPreparing(id)) return;
  const environment = shell.environmentId;
  pendingThreadActions.set([...pendingThreadActions(), id]);
  void daemon
    .forkSession(id)
    .then((answer) => {
      if (commandsForEnvironment(environment) !== daemon) return;
      openThread(answer.threadId, environment);
    })
    .catch((error: unknown) => reportFailure("pi.forkSession", error))
    .finally(() => {
      pendingThreadActions.set(pendingThreadActions().filter((entry) => entry !== id));
    });
}

/** Which background job's log is open, and the logs read so far. One at a time, and
 * read when opened: a log is not part of the row a subscription carries. */
export const expandedJob = signal<string | null>(null);
export const jobLogs = signal<Record<string, string>>({});
export const jobLogBusy = signal(false);

/** Opens one job's log, reading it the first time. */
export function toggleJobLog(jobId: string): void {
  if (expandedJob() === jobId) {
    expandedJob.set(null);
    return;
  }
  expandedJob.set(jobId);
  if (jobLogs()[jobId] !== undefined) return;
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
  jobLogBusy.set(true);
  void daemon
    .jobOutput(id, jobId)
    .then((answer) => {
      jobLogs.set({ ...jobLogs(), [jobId]: answer.output ?? "" });
    })
    .catch((error: unknown) => reportFailure("pi.jobOutput", error))
    .finally(() => jobLogBusy.set(false));
}

/** The background work the thread on screen is running now, newest first: the
 * jobs still doing something. A settled job is history, not work in progress, so
 * it does not get a card above the composer — see `liveBackgroundJobs`. */
export function backgroundJobs(): ReturnType<typeof projectedJobs> {
  const id = activeThreadId();
  return id === null ? [] : liveBackgroundJobs(projectedJobs(id));
}

/** The last line a job printed, for the one-line status strip: what it is doing
 * now is the tail, not the head. */
export function lastLine(output: string | null): string {
  if (output === null || output === undefined) return "";
  const lines = output.trimEnd().split("\n");
  const last = (lines[lines.length - 1] ?? "").trim();
  if (last === "") return "";
  const clipped = last.length > 60 ? `${last.slice(0, 60)}…` : last;
  return ` · ${clipped}`;
}

/** Stops one background job. The list follows the agent, so this only asks. */
export function killBackgroundJob(jobId: string): void {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
  void daemon
    .killJob(id, jobId)
    .catch((error: unknown) => reportFailure("pi.killJob", error));
}

/** Whether this thread's session still has to be put on the remembered choice.
 *
 * The row mirrors what Pi reports, so the comparison is the whole question: a session
 * already running the model and level the person picked needs no write, and writing
 * one anyway would keep the first prompt of a thread the sidebar just made waiting on
 * three round trips that change nothing. A thread with a turn behind it is past the
 * point where the preference decides anything, and one Pi has not answered about has
 * no row to compare with. */
export function sessionNeedsPreference(threadId: string): boolean {
  const shell = projectedShell(threadId);
  if (shell !== null && (shell.itemCount > 0 || shell.latestRunId !== null)) return false;
  if (projectedMessages(threadId).length > 0 || projectedStreaming(threadId) !== null) return false;
  /* A thread of another agent has no use for this preference: its model names one
   * agent's route, and that is the only agent that could accept it. */
  if (shell !== null && shell.agent !== preferredAgent()) return false;
  if (shell === null) return true;
  const model = preferredModel();
  if (model !== null) {
    const running = shell.model;
    if (running === null || running.provider !== model.provider || running.id !== model.id) return true;
  }
  const level = preferredThinkingLevel();
  return level !== null && shell.thinkingLevel !== level;
}

/** ArrowUp/ArrowDown through the prompts already sent. */
export function recallPrompt(direction: "backward" | "forward") {
  const id = activeThreadId();
  const entries = promptHistoryEntries(id === null ? [] : projectedMessages(id));
  const step = stepPromptHistory({
    direction,
    entries,
    index: historyIndex(),
    current: draft(),
  });
  if (step === null) return;
  historyIndex.set(step.index);
  changeComposerDraft(step.prompt);
}

/** Esc on a running thread: stop the turn, and give back what was never read.
 *
 * An abort leaves Pi's queued prompts for the next turn, so they are cleared first
 * and put back in the composer — the daemon hands their text back, which is the
 * only place it can be had from. A thread with no process refuses both, and that is
 * the same as having nothing to stop. */
export function stopRun() {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null || threadSubmissionPreparing(id)) return;
  // The person asked for this, so the completion it produces is not announced.
  quietThreadNotification(id);
  void daemon
    .clearQueue(id)
    .then((answer) => {
      if (answer.cleared.length > 0 && draft().trim() === "") draft.set(answer.cleared.join("\n\n"));
      editingQueueRow.set(null);
    })
    .catch((error: unknown) => reportFailure("pi.clearQueue", error))
    .then(() => daemon.abort(id))
    .catch((error: unknown) => reportFailure("pi.abort", error));
}

/* Pi has no RPC for one queued message, so a queue change is still a whole
 * replacement, and the daemon does the clear-and-re-send in order. What is no
 * longer the client's problem is the waiting: the daemon answers with the queue it
 * ended up holding, so there is no mirror to watch for agreement and no two-phase
 * rewrite to time out. `queueBusy` only keeps two edits from being sent at once.
 *
 * The revision the replacement is guarded by is the one the projection read, which
 * is what lets another window change the same queue: a stale edit is refused with
 * the queue that won, rather than applied over it. */

/** Asks the daemon for a new queue. False when another change is still in flight. */
export function rewriteQueue(
  next: { steering: string[]; followUp: string[] },
  after: (() => void) | null = null,
): boolean {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null || queueBusy() || threadSubmissionPreparing(id)) return false;
  queueBusy.set(true);
  void daemon
    .replaceQueue(id, next.steering, next.followUp, projectedQueueRevision(id))
    .then(() => {
      if (after !== null) after();
    })
    .catch((error: unknown) => reportFailure("threads.replaceQueue", error))
    .then(() => queueBusy.set(false));
  return true;
}

/** T3 Code's "Remove from queue": the prompt is gone, the run keeps going. */
export function removeQueued(row: QueuedPrompt) {
  rewriteQueue(withoutQueued(queue(), row));
}

/** T3 Code's "Edit queued message": out of the queue and into the composer.
 *
 * The text leaves the composer's owner only once the daemon has taken it out of
 * Pi's queue; a refusal leaves both where they were. */
export function beginQueueEdit(row: QueuedPrompt) {
  if (queueBusy() || editingQueueRow() !== null) return;
  const removed = editQueued(queue(), row);
  if (!rewriteQueue(removed.rewrite, () => {
    editingQueueRow.set(row);
    /* Pi's queue holds text, so the images a draft was holding are not the edited
     * row's: the composer starts this edit with the row alone. */
    dropDraftImages(draftImages());
    changeComposerDraft(removed.text);
    historyIndex.set(null);
  })) {
    return;
  }
}

/** Cancel the edit: the text goes back into the queue it came from. */
export function cancelQueueEdit() {
  const row = editingQueueRow();
  if (row === null) return;
  const text = draft().trim();
  if (!rewriteQueue(requeueAfterEdit(queue(), row, text === "" ? row.text : text))) return;
  editingQueueRow.set(null);
  changeComposerDraft("");
  dropDraftImages(draftImages());
}

/** T3 Code's "Send now": pull the row out of the queue and deliver it into the
 * running turn, or start a turn with it once the run has settled.
 *
 * While a run is going the daemon does this in one command: it knows the queue
 * item's id, and it re-sends the rest with the intent each one keeps, so the row
 * that leaves is marked as promoted rather than as the queue it came from. */
export function sendQueuedNow(row: QueuedPrompt) {
  if (queueBusy() || submissionLocked()) return;
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
  if (runInFlight()) {
    queueBusy.set(true);
    void daemon
      .queueSteer(id, row.id)
      .catch((error: unknown) => reportFailure("pi.queueSteer", error))
      .then(() => queueBusy.set(false));
    return;
  }
  const promoted = promoteQueued(queue(), row);
  /* A queued prompt is text: Pi's queue holds what it will say, and the images it
   * came with went with the turn that queued it. */
  rewriteQueue(promoted.rewrite, () => sendMessage(promoted.text, [], id));
}

/** The text typed into Pi's `input` / `editor` question, and the question it was
 * typed for. The id is what says whether the text still applies: a new question
 * starts with nothing typed, and an answer already sent is not kept around to be
 * sent again. */
export const dialogAnswer = signal("");
export const dialogAnswerFor = signal<string | null>(null);
/** An answer is on its way to the daemon. The question leaves the row when the
 * daemon takes it, so this only covers the stretch before that. */
export const dialogBusy = signal(false);

/** The question the thread on screen is blocked on, `null` when it is not blocked.
 * The runtime row owns it, so there is nothing here to clear: answering it, Pi
 * resolving its own timeout, and the process dying all take it away. */
export const pendingDialog = computed(() => currentShell()?.pendingRuntimeRequest ?? null);

/** Answers the question Pi is blocked on, and lets the runtime row say it is gone.
 *
 * The daemon refuses an answer for a question it no longer holds — another window
 * got there first, or Pi's own timeout passed and it decided alone. Both are
 * answers rather than faults, and the daemon's words say which; the card goes away
 * either way, because the row says the question is gone. */
export function answerDialog(answer: { cancelled?: boolean; confirmed?: boolean; value?: string }) {
  const id = activeThreadId();
  const question = pendingDialog();
  const daemon = commandsForThread(id);
  if (id === null || question === null || daemon === null || dialogBusy()) return;
  dialogBusy.set(true);
  dialogAnswerFor.set(question.id);
  void daemon
    .answerDialog(id, question.id, answer)
    .catch((error: unknown) => reportFailure("pi.answerDialog", error))
    .then(() => dialogBusy.set(false));
}

/** Drops the rows of one environment after its store changed or it went away. The
 * other environments keep their projects and threads: they are different daemons. */
export function forgetEnvironmentState(environmentId: EnvironmentId): void {
  if (activeEnvironmentId() === environmentId) leaveSubmissionComposer();
  ++workspaceProbeGeneration;
  const remainingScope = selectedGroups().flatMap((group) => {
    const survivor = group.members.find((member) => member.environmentId !== environmentId);
    return survivor ? [survivor.id] : [];
  });
  const next: Record<string, ScopedProject> = {};
  for (const [id, project] of Object.entries(projects())) {
    if (project.environmentId !== environmentId) next[id] = project;
  }
  projects.set(next);
  projectRepositories.clear(environmentId);
  if (projectEnvironment(projectId()) === null) projectId.set(null);
  if (draftEnvironment() === environmentId && environmentSession(environmentId) === null) {
    draftEnvironment.set(LOCAL_ENVIRONMENT);
  }
  const thread = activeThreadId();
  if (thread !== null && projectedShell(thread) === null) {
    /* The thread that was on screen went with the environment's store, so its
     * subscription has nothing left to read. Closing it here is what lets the
     * snapshot that follows open a thread instead of being refused as a duplicate. */
    threadSubscription.close();
    setActiveThread(null);
    projectScope.set([]);
    closeSidebarPanel();
  } else if (projectScope().some((id) => projects()[id] === undefined)) {
    projectScope.set(remainingScope);
  }
}

/* The environments' one start path.
 *
 * Each daemon is found or started by its own ticket source: the local bootstrap or
 * the SSH forward. Starting one must not wait for another, so all of them run in
 * parallel and each failure belongs to its own environment. One shell subscription
 * per daemon carries that environment's rows; the thread on screen gets its own
 * subscription on the daemon that owns it. Nothing here polls: the daemon pushes
 * whole entities, and the projection replaces its rows as they arrive. */
export function startEnvironments(): void {
  const paths = JSON.parse(bootstrap.paths()) as { stateDir?: string };
  stateDirectory.set(paths.stateDir ?? "");
  setEnvironmentHooks({
    onSnapshot: (environmentId) => {
      /* A notification pressed before this window connected names the thread to
       * show; once its daemon has answered, the row is there to open. */
      const requested = requestedThread();
      if (requested !== null && requested.environmentId === environmentId) {
        requestedThread.set(null);
        if (projectedShell(requested.threadId) !== null) openThread(requested.threadId, environmentId);
      }
      /* The first row of any environment decides which thread a window with none
       * open shows: the top of the list, the thread most recently worth reading. */
      /* A desktop window opens on a thread; a phone opens on the list, where
         every thread's state is visible before one is chosen. */
      if (localDaemon && activeThreadId() === null && submissionTransport() === null) {
        const first = projectedThreadIds()[0];
        if (first !== undefined) openThread(first);
      }
      void refreshProjects(environmentId).catch((error: unknown) => reportFailure("projects.list", error));
    },
    onState: (environmentId, state, detail) => {
      if (environmentId === LOCAL_ENVIRONMENT) {
        if (state === "down") {
          startupFailure.set(startupProblem({ message: detail }, stateDirectory()));
          return;
        }
        if (state === "live") startupFailure.set(null);
      }
      if (state === "live") {
        // A device with no environment of its own starts its next thread on the
        // first machine that answers.
        if (draftEnvironment() === "" || environmentSession(draftEnvironment()) === null) {
          draftEnvironment.set(environmentId);
        }
        void refreshProjects(environmentId).catch((error: unknown) => reportFailure("projects.list", error));
        if (environmentId === activeEnvironmentId()) {
          connectionError.set("");
          probeWorkspace();
        }
      }
    },
    onStoreChanged: (environmentId) => {
      forgetEnvironmentState(environmentId);
    },
    onResync: (environmentId, reason) => {
      if (environmentId === activeEnvironmentId()) {
        connectionError.set(t("errors.snapshotRequested", { reason }));
      }
    },
  });
  startThreadNotifications(openNotifiedThread);
  void startAllEnvironments();
}

/** A press on a thread's banner: show that thread.
 *
 * A notification outlives the window that showed it, so its press can arrive
 * before any daemon has answered. The request waits in `requestedThread` and the
 * first snapshot of that environment opens it instead. */
export function openNotifiedThread(environmentId: EnvironmentId, threadId: string): void {
  if (commandsForEnvironment(environmentId) === null) {
    requestedThread.set({ environmentId, threadId });
    return;
  }
  openThread(threadId, environmentId);
}

/** Tries the environment on screen again. Its rows and its socket are its own, so
 * the other environments keep working while this one comes back. */
export function retryStartup(): void {
  /* The banner is the local daemon's failure, so its Retry is the local daemon's;
   * with no local failure it retries the environment on screen. */
  const environmentId = startupFailure() !== null && localDaemon ? LOCAL_ENVIRONMENT : activeEnvironmentId();
  if (environmentId === LOCAL_ENVIRONMENT) startupFailure.set(null);
  void startEnvironment(environmentId);
}

/** The environment's own connection words, or this window's last command failure. */
export const environmentErrorText = computed(() => {
  const session = environmentSession(activeEnvironmentId());
  return connectionError() !== "" ? connectionError() : (session?.error ?? "");
});

export function copyStartupDetails(): void {
  void Clipboard.writeText(startupFailure()?.details ?? environmentErrorText());
}
