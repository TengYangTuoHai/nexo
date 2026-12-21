/**
 * The window's model: what the app knows and what it can do, with no rendering in
 * it. The desktop shell (`App.tsx`) and the phone shell (`src/mobile/`) draw the
 * same state, so it lives here rather than in either one.
 */

import { cleanup, Clipboard, computed, createAnimatedValue, createMotion, Easing, effect, Image, Keyboard, keymap, LayoutAnimation, List, localeSettings, mount, Picker, signal, Scroll, Text, View, windowSize } from "nsh";
import type { JSX, PressEvent, ScrollRef, ViewRef } from "nsh";
import { Dialog, HoverCard, Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { currentWindow, isAvailable, Menu, titleBar } from "nsh/desktop";
import type { MenuItem } from "nsh/desktop";
import { Bootstrap } from "nexo/native";
import { readFile, stat } from "fs/promises";
import { localDaemon, mobile } from "./platform";
import { DaemonCommands, DaemonFailure, submissionFailureDetails } from "./daemonCommands";
import type { SubmitInput } from "./daemonCommands";
import { SubmissionDraft } from "./composerSubmission";
import type { SubmissionRemoval } from "./composerSubmission";
import { formatTerminalContexts, promptWithTerminalContext, TERMINAL_CONTEXT_LIMIT } from "./terminalContext";
import type { TerminalContext } from "./terminalContext";
import { ThreadSubscription } from "./threadSubscription";
import { DEFAULT_PROJECT_ID } from "./protocol";
import type { AgentKind, Project, PromptFile, PromptImage, StoredFile, SubmissionAccepted } from "./protocol";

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
  applyTranscriptPage,
  applyThreadPage,
  clearProjection,
  projectedThreadPaging,
  projectedThreadSnapshotEpoch,
  applySnapshot,
  isSettled,
  isThreadWorking,
  lastActivityMs,
  projectedQueue,
  projectedQueueRevision,
  projectedJobs,
  projectedUsage,
  projectedMessages,
  projectedMessagePaging,
  projectedHasMessage,
  projectedSetup,
  projectedRuntime,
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
  completionRows,
  completionToken,
  completedDraft,
  filesFor,
  noteCommands,
  noteFiles,
  type CheckoutPath,
  type CompletionKind,
  type CompletionRow,
  type CompletionToken,
} from "./composerCompletion";
import { SidebarProjectPanel } from "./sidebarProjectPanel";
import { clearTranscriptDisclosure } from "./transcriptState";
import { setLocale, t } from "nsh/i18n";
import { randomUUID } from "crypto";
import { restoreThemeAppearance, palette, withAlpha } from "./theme";
import { MOTION, duration } from "./motion";
import { appLanguage, restoreAppLanguage } from "./i18n";
import { ModelEffort, ModelPicker, beginModelPicker, focusModel } from "./modelPicker";
import {
  availableWorkModes,
  beginWorkModesRead,
  closePermissionsMenu,
  defaultWorkModeFor,
  failWorkModesRead,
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
  resetCatalogs,
  setCatalogFetching,
  thinkingLevelLabel,
  thinkingLevelsEpoch,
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
import { activeThreadId, hasDefaultThreadTitle, hasRunInFlight, liveBackgroundJobs, setActiveThread, sidebarRunStatus } from "./threads";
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
  imageSource,
  MAX_DRAFT_IMAGES,
  promptImages,
  releaseImages,
} from "./promptImages";
import type { ComposerImage } from "./promptImages";
import {
  addPastedFiles,
  MAX_DRAFT_FILES,
  MAX_DRAFT_FILE_BYTES,
  MAX_DRAFT_ATTACHMENT_BYTES,
  promptFiles,
} from "./promptFiles";
import type { ComposerFile } from "./promptFiles";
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
import type { QueuedPrompt, QueueRewrite } from "./composerQueue";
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
/** The composer's box, kept per session: its text, images, files, paste notice,
 * the recall it came from, the queue row being edited, and the terminal
 * contexts attached to it. The composer shows the current session's box through
 * these globals; the store holds every other session's box, so a switch away and
 * back never carries one session's draft into another. */
type ComposerDraftState = {
  text: string;
  images: ComposerImage[];
  files: ComposerFile[];
  imageError: string | null;
  fileError: string | null;
  historyIndex: number | null;
  editingQueueRow: QueuedPrompt | null;
  terminalContexts: readonly TerminalContext[];
};
const DRAFT_KEY = "draft";
const composerDrafts = signal(new Map<string, ComposerDraftState>());
const terminalDraftKey = (environment: EnvironmentId, id: string) => JSON.stringify([environment, id]);
const emptyTerminalDraft: readonly TerminalContext[] = [];

function emptyComposerDraft(): ComposerDraftState {
  return { text: "", images: [], files: [], imageError: null, fileError: null, historyIndex: null, editingQueueRow: null, terminalContexts: [] };
}

/** One session's store key: its environment and id, or the threadless draft's
 * own slot. A thread whose row has not arrived has no key yet and holds no saved
 * box — the same rule the terminal contexts follow. */
function composerSessionKey(threadId: string | null): string {
  if (threadId === null) return DRAFT_KEY;
  const shell = projectedShell(threadId);
  return shell === null ? `thread:${threadId}` : terminalDraftKey(shell.environmentId, threadId);
}

/** Writes the live box into the store under the session leaving the composer. */
function saveComposerDraft(key: string): void {
  const drafts = new Map(composerDrafts());
  const record: ComposerDraftState = {
    text: draft(),
    images: [...draftImages()],
    files: [...draftFiles()],
    imageError: draftImageError(),
    fileError: draftFileError(),
    historyIndex: historyIndex(),
    editingQueueRow: editingQueueRow(),
    terminalContexts: drafts.get(key)?.terminalContexts ?? [],
  };
  if (isEmptyComposerDraft(record)) drafts.delete(key);
  else drafts.set(key, record);
  composerDrafts.set(drafts);
}

/** Reads the current session's saved box back into the live signals. A session
 * with no saved box opens empty — what the fixed reset gave a new thread. */
function loadComposerDraft(): void {
  const id = activeThreadId();
  const drafts = composerDrafts();
  const key = composerSessionKey(id);
  const record = id === null
    ? drafts.get(DRAFT_KEY)
    : (drafts.get(key) ?? drafts.get(`thread:${id}`));
  const next = record ?? emptyComposerDraft();
  draft.set(next.text);
  draftImages.set([...next.images]);
  draftFiles.set([...next.files]);
  draftImageError.set(next.imageError);
  draftFileError.set(next.fileError);
  historyIndex.set(next.historyIndex);
  editingQueueRow.set(next.editingQueueRow);
}

function isEmptyComposerDraft(record: ComposerDraftState): boolean {
  return record.text === "" && record.images.length === 0 && record.files.length === 0
    && record.imageError === null && record.fileError === null && record.historyIndex === null
    && record.editingQueueRow === null && record.terminalContexts.length === 0;
}

/** Updates one session's saved box without loading it into the live signals.
 * Used by a reply or queue callback that belongs to a session the person has
 * since left, so it lands in that session rather than the one on screen. */
function updateStoredComposerDraft(key: string, update: (record: ComposerDraftState) => void): void {
  const drafts = new Map(composerDrafts());
  const current = drafts.get(key) ?? emptyComposerDraft();
  const next: ComposerDraftState = {
    ...current,
    images: [...current.images],
    files: [...current.files],
    terminalContexts: [...current.terminalContexts],
  };
  update(next);
  if (isEmptyComposerDraft(next)) drafts.delete(key);
  else drafts.set(key, next);
  composerDrafts.set(drafts);
}

/** Whether the composer is still showing the session and view an async action
 * started from. A different thread, draft or view owns the live signals now. */
function composerStillOwns(threadId: string | null, view: number): boolean {
  return activeThreadId() === threadId && composerView() === view;
}

/** Single-line preview of the threadless new-session draft while another thread
 * is shown. Empty when the draft itself is open or nothing has been typed. */
export const sidebarDraftText = computed(() => {
  if (activeThreadId() === null) return "";
  return (composerDrafts().get(DRAFT_KEY)?.text ?? "").trim().replace(/\s+/g, " ");
});

const activeTerminalDraftKey = computed(() => {
  const shell = currentShell();
  return shell === null ? null : terminalDraftKey(shell.environmentId, shell.id);
});
export const draftTerminalContexts = computed(() => {
  const key = activeTerminalDraftKey();
  if (key === null) return emptyTerminalDraft;
  return composerDrafts().get(key)?.terminalContexts ?? emptyTerminalDraft;
});
export const draftTerminalContextText = computed(() => formatTerminalContexts(draftTerminalContexts()));
export const focusComposerRequest = signal(0);
/** Bumped when a prompt is sent: the transcript jumps to its end so the sent row
 * is in view whatever the reader had scrolled to. A request rather than a flag,
 * so every send is seen, and one send's jump is not repeated on a later mount. */
export const transcriptFollowRequest = signal(0);
let nextTerminalContext = 0;

function setTerminalDraft(key: string | null, contexts: readonly TerminalContext[]): void {
  if (key === null) return;
  const drafts = new Map(composerDrafts());
  const prior = drafts.get(key);
  const record: ComposerDraftState = prior === undefined ? emptyComposerDraft() : { ...prior };
  record.terminalContexts = contexts;
  if (isEmptyComposerDraft(record)) drafts.delete(key);
  else drafts.set(key, record);
  composerDrafts.set(drafts);
}

export function addDraftTerminalContext(key: string | null, terminalId: string, label: string, text: string): void {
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
/** Files pasted or picked into the draft. They travel with its text and images. */
export const draftFiles = signal<ComposerFile[]>([]);
/** Input/navigation revisions protect a submission's snapshot from later editing. */
const composerView = signal(0);
let composerRevision = 0;
/** The current input still explicitly asks for initial options after a known
 * undispatched failure. The next attempt reads the current selection afresh. */
let composerNeedsInitialSelection = false;
type SubmissionIdentity = Pick<SubmissionAccepted, "threadId" | "runId" | "messageId">;
type ComposerAttempt = {
  input: SubmissionDraft<ComposerImage, ComposerFile>;
  environment: EnvironmentId;
  originThread: string | null;
  daemon: DaemonCommands;
  payload: SubmitInput;
  accepted: SubmissionIdentity | null;
  token: string;
  project: Promise<string | null>;
  contexts: readonly TerminalContext[];
};
const submissionTransport = signal<{
  token: string;
  view: number;
  accepted: SubmissionIdentity | null;
  input?: ComposerAttempt["input"];
  originThread: string | null;
  environment: EnvironmentId;
} | null>(null);

type SubmissionEcho = {
  id: string;
  token: string;
  view: number;
  environment: EnvironmentId;
  threadId: string | null;
  runId: string | null;
  text: string;
  images: readonly string[];
  files: readonly { name: string; mimeType: string; size: number }[];
  at: number;
  acceptedMessageId: string | null;
};

const submissionEchoes = signal<SubmissionEcho[]>([]);

function echoIsOnScreen(echo: SubmissionEcho): boolean {
  return echo.environment === activeEnvironmentId()
    && echo.threadId === activeThreadId()
    && (echo.threadId !== null || echo.view === composerView());
}

function echoIsProjected(echo: SubmissionEcho): boolean {
  return echo.threadId !== null && echo.acceptedMessageId !== null
    && projectedHasMessage(echo.threadId, echo.acceptedMessageId);
}

export const pendingSubmissionEcho = computed(() => {
  const echoes = submissionEchoes();
  for (let index = echoes.length - 1; index >= 0; index--) {
    const echo = echoes[index]!;
    if (echoIsOnScreen(echo) && !echoIsProjected(echo)) return echo;
  }
  return null;
});

/** The thread read this window is waiting on: which thread, the request that
 * opened it so a superseded open cannot clear a newer read, and the snapshot
 * epoch that read started from. */
const readingThread = signal<{ id: string; request: number; epoch: number } | null>(null);
let threadReadRequest = 0;

/** Whether the thread on screen is still waiting for its own snapshot. A fresh
 * read gates the thread's whole snapshot state: a thread read earlier keeps its
 * cached transcript, queue, jobs and usage in the projection, but showing that
 * stale copy while the new snapshot is in flight would put old and new content
 * on screen at different times. It waits instead, and everything lands together. */
export const threadLoading = computed(() => {
  const id = activeThreadId();
  const read = readingThread();
  if (id === null || read === null || read.id !== id) return false;
  /* The prompt just sent is already on screen as its echo: it stays visible
   * while the new thread's own snapshot is read. */
  const echo = pendingSubmissionEcho();
  if (echo !== null && echo.threadId === id) return false;
  return projectedThreadSnapshotEpoch(id) === read.epoch;
});

/** Starts tracking one thread subscription's read, and returns the request that
 * owns it. */
function beginThreadRead(id: string): number {
  const request = ++threadReadRequest;
  readingThread.set({ id, request, epoch: projectedThreadSnapshotEpoch(id) });
  return request;
}

/** Ends the read on screen, whether it finished, failed or was replaced. */
function endThreadRead(): void {
  ++threadReadRequest;
  readingThread.set(null);
}

export function changeComposerDraft(value: string): void {
  ++composerRevision;
  draft.set(value);
}

function leaveSubmissionComposer(): void {
  const echoes = submissionEchoes();
  const retained = echoes.filter((echo) => echo.acceptedMessageId === null || !echoIsOnScreen(echo));
  if (retained.length !== echoes.length) submissionEchoes.set(retained);
  const guard = submissionTransport();
  const removal = guard?.input?.removalFor(composerInput());
  if (removal && guard !== null) {
    const key = guard.originThread === null
      ? DRAFT_KEY
      : terminalDraftKey(guard.environment, guard.originThread);
    removeSubmittedInput(removal, key);
  }
  composerView.update((view) => view + 1);
  composerNeedsInitialSelection = false;
  submissionTransport.set(null);
  messagePageRequest.set(null);
}

/** Only the transport gap is local. Once the daemon's run arrives it decides
 * whether the composer is preparing, running or ready for another turn. */
export const submissionTransportPending = computed(() => {
  const guard = submissionTransport();
  if (guard === null || guard.view !== composerView()) return false;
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
/** The last file a paste refused, and why. */
export const draftFileError = signal<string | null>(null);
/** Names one draft image. The ids only have to tell one from another while the
 * draft holds them; the daemon mints nothing for an attachment. */
export let nextDraftImageId = 0;
export let nextDraftFileId = 0;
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
  return id === null || threadLoading() ? [] : projectedQueue(id);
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
  return id === null || threadLoading() ? null : projectedSetup(id);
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

/** Whether the pointer is over the model control. T3 Code brightens the trigger's
 * effort word with the trigger itself (`group-hover/model-trigger:text-foreground`),
 * and nsh's native hover style reaches one view, not its children, so the trigger
 * reports the pointer and the word follows it. */
export const modelControlHover = signal(false);
/** Whether the settings dialog is open. What the dialog *shows* lives with it
 * (`src/settingsDialog.tsx`): a dialog's content is its own reactive root, so a
 * value handed to it as a prop would be the one it opened with. */
export const settingsOpen = signal(false);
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
void readStoredPreference(LOCAL_ENVIRONMENT);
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
/** T3 keeps the shelves bottom-anchored. The Working shelf opens itself while it has
 * tasks; Settled and Archived stay collapsed until you open them. The user's own close
 * of the Working shelf is final for this launch: a task landing must not reopen it. */
export const workingShelfUserClosed = signal(false);
export const settledShelfOpen = signal(false);
export const archivedShelfOpen = signal(false);
/** The thread whose deletion this window is asking about, by its id: the dialog
 * reads the row from the projection rather than holding a copy of it, so what it
 * names is what the sidebar shows at the moment the question is asked. */
export const deletingThread = signal<string | null>(null);
/** Slide the sidebar in and out, animating the frames the next commit moves. */
export function toggleSidebar() {
  LayoutAnimation.configureNext({
    duration: duration(MOTION.base),
    update: { type: "easeInEaseOut" },
    create: { type: "easeOut", property: "opacity" },
    delete: { type: "easeIn", property: "opacity" },
  });
  sidebarOpen.set(!sidebarOpen());
}

/** The same slide for the details panel. */
export function toggleDetails() {
  LayoutAnimation.configureNext({
    duration: duration(MOTION.base),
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
/** The projects the settings page lists, in a stable order: environments in the
 * session order, then by label within one. */
export const settingsProjects = computed(() => {
  const environmentOrder = new Map(environmentSessions().map((session, index) => [session.id, index]));
  return Object.values(projects()).sort((a, b) => {
    const left = environmentOrder.get(a.environmentId) ?? 0;
    const right = environmentOrder.get(b.environmentId) ?? 0;
    if (left !== right) return left - right;
    return a.label.localeCompare(b.label);
  });
});
export const selectedGroups = computed(() => selectedProjectGroups(projectGroups(), projectScope()));
export const expandedProjectScope = computed(() => expandProjectScope(projectGroups(), projectScope()));
export const projectName = (id: string) => projectGroupByMember().get(id)?.label ?? projects()[id]?.label ?? (id === projectId() ? draftProjectLabel() : id);
/** The project name shown on the sidebar's new-thread draft row. */
export const sidebarDraftProjectLabel = computed(() => {
  const id = projectId();
  return id === null ? draftProjectLabel() : projectName(id);
});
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
/** The projects the window registered itself — the local daemon's working
 * directory — which is not a project the user chose: it is the window's own
 * checkout, and removing it would make the window forget what it runs in. */
const implicitProjectIds = new Set<string>();
/** Whether the window registered this project itself rather than the user
 * choosing it. */
export function isImplicitProject(id: string): boolean {
  return implicitProjectIds.has(id);
}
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
  const view = composerView();
  const pending = daemon.registerProject({ path: directory }).then(project => {
    if (registrations.get(environmentId) === pending) {
      const scoped = scopeProject(project, environmentId);
      implicitProjectIds.add(scoped.id);
      if (composerView() === view) {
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
/** The state a threadless draft starts from: the draft's own box is restored,
 * the picker and the shelves close, and nothing reads a thread that is not on
 * screen. */
function resetDraft(): void {
  saveComposerDraft(composerSessionKey(activeThreadId()));
  leaveSubmissionComposer();
  cancelTitleMenu();
  renaming.set(null);
  connectionError.set("");
  closeModelPicker();
  clearThinkingLevels();
  queueExpanded.set(false);
  clearTranscriptDisclosure();
  /* The thread that was on screen stops being read: its rows are the projection's,
   * and a draft subscribes to nothing until its first prompt makes a thread. */
  threadSubscription.close();
  setActiveThread(null);
  loadComposerDraft();
  draftEnvMode.set("local");
  draftSessionId.set(null);
  draftAgentPreset.set(null);
  clearAgentPresets();
  sessionPanel.set(false);
  search.set("");
}

/** Opens a draft that belongs to no project: the same reset as a new thread,
 * with nothing set on it. */
export function startDraftThread(): void {
  if (projectActionBusy()) return;
  resetDraft();
  projectId.set(null);
  projectLabel.set(null);
  closeSidebarPanel();
}

/** Returns to the in-progress threadless draft without discarding its project,
 * environment mode or saved composer input. */
export function openDraftThread(): void {
  if (projectActionBusy()) return;
  if (activeThreadId() === null) {
    focusComposerRequest.set(focusComposerRequest() + 1);
    return;
  }
  saveComposerDraft(composerSessionKey(activeThreadId()));
  leaveSubmissionComposer();
  cancelTitleMenu();
  renaming.set(null);
  connectionError.set("");
  closeModelPicker();
  clearThinkingLevels();
  queueExpanded.set(false);
  clearTranscriptDisclosure();
  threadSubscription.close();
  endThreadRead();
  const environment = projectEnvironment(projectId());
  if (environment !== null) draftEnvironment.set(environment);
  setActiveThread(null);
  loadComposerDraft();
  focusComposerRequest.set(focusComposerRequest() + 1);
}

export function startNewThread(targetProjectId?: string): void {
  if (projectActionBusy()) return;
  const target = projects()[targetProjectId ?? currentShell()?.project ?? projectId() ?? ""];
  if (!target) {
    openSidebarPanel(Object.keys(projects()).length === 0 ? "add" : "new");
    return;
  }
  if (commandsForEnvironment(target.environmentId) === null) return;
  resetDraft();
  projectId.set(target.id);
  projectLabel.set(target.label);
  draftEnvironment.set(target.environmentId);
  if (projectScope().length > 0 && !expandedProjectScope().includes(target.id)) projectScope.set([target.id]);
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
export const canLoadMoreThreads = computed(() =>
  environmentSessions().some((session) =>
    session.status === "live" && projectedThreadPaging(session.id).cursor !== null));
/** How close to a thread list's end a scroll must get before the next page loads. */
const THREAD_LIST_LOAD_AHEAD = 160;
export function loadMoreThreadsNearEnd(remaining: number): void {
  if (remaining <= THREAD_LIST_LOAD_AHEAD && canLoadMoreThreads()) void loadMoreThreads();
}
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

const messagePageRequest = signal<{ threadId: string; generation: number } | null>(null);
export const canLoadOlderMessages = computed(() => {
  const id = activeThreadId();
  return id !== null && projectedMessagePaging(id).cursor !== null;
});
export const loadingOlderMessages = computed(() => {
  const request = messagePageRequest();
  return request !== null && request.threadId === activeThreadId()
    && request.generation === projectedMessagePaging(request.threadId).generation;
});

export async function loadOlderMessages(captureAnchor?: () => Promise<(() => void) | undefined>): Promise<void> {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null || loadingOlderMessages()) return;
  const { cursor, generation } = projectedMessagePaging(id);
  if (cursor === null) return;
  const request = { threadId: id, generation };
  messagePageRequest.set(request);
  const isCurrent = () => messagePageRequest() === request && activeThreadId() === id
    && commandsForThread(id) === daemon && projectedMessagePaging(id).generation === generation;
  try {
    const page = await daemon.listMessages(id, { cursor });
    if (!isCurrent() || page.threadId !== id) return;
    const restoreAnchor = await captureAnchor?.();
    if (isCurrent() && applyTranscriptPage(page, cursor, generation)) restoreAnchor?.();
  } catch (error: unknown) {
    if (isCurrent()) reportFailure("threads.messages", error);
  } finally {
    if (messagePageRequest() === request) messagePageRequest.set(null);
  }
}
/* The editor's box, from T3 Code's `max-h-52 min-h-[calc(2lh+8px)] leading-relaxed`
 * at its 14px prompt size: 4px of padding either side, two lines at rest. */
export const EDITOR_LINE_HEIGHT = 22.75;
export const MIN_EDITOR_HEIGHT = 2 * EDITOR_LINE_HEIGHT + 8;
export const MAX_EDITOR_HEIGHT = 208;
/* T3 Code's `--chat-content-max-width`: 46rem of conversation and composer. */
export const CONTENT_MAX_WIDTH = 736;
/** T3 Code's `px-6`: the lane keeps this much off the chat area's edges when it has
 * to narrow. */
export const LANE_MIN_INSET = 24;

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

/** The conversation on screen: the thread's stored messages. */
export function transcript(): ChatMessage[] {
  const id = activeThreadId();
  return id === null || threadLoading() ? [] : projectedMessages(id);
}

/** The reply still being written, kept apart from the stored rows until it
 * settles under the same id. */
export const liveRow = computed(() => {
  const id = activeThreadId();
  return id === null || threadLoading() ? null : projectedStreaming(id);
});

/** The one Think row still moving: the last thinking block of the live row,
 * and only while the stream is inside thinking. */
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

/** When the run the working row reports on started. */
export const runStartedAt = computed(() => {
  const shell = currentShell();
  const at = shell === null ? null : shell.activityRunStartedAt;
  return at === null ? null : Date.parse(at);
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
  const previousEnvironment = activeEnvironmentId();
  if (leaving !== id || environment !== previousEnvironment) {
    saveComposerDraft(composerSessionKey(leaving));
    leaveSubmissionComposer();
  }
  if (environment !== null) draftEnvironment.set(environment);
  const daemon = environment === null ? null : commandsForEnvironment(environment);
  setActiveThread(id);
  if (leaving !== id || environment !== previousEnvironment) loadComposerDraft();
  // The person is looking at the thread, so its banner has nothing left to say.
  if (environment !== null) dismissThreadNotification(environment, id);
  if (leaving !== id) clearTranscriptDisclosure();
  cancelTitleMenu();
  renaming.set(null);
  connectionError.set("");
  /* A model picker belongs to the thread it was opened against: its thinking
   * levels are that thread's model's, and its anchor is the thread that is leaving. */
  closeModelPicker();
  clearThinkingLevels();
  clearAgentPresets();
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
  endThreadRead();
  if (daemon === null) return;
  const request = beginThreadRead(id);
  void threadSubscription
    .open(daemon, { kind: "thread", threadId: id })
    .then(() => {
      if (readingThread()?.request === request) readingThread.set(null);
    })
    .catch((error: unknown) => {
      if (readingThread()?.request === request) readingThread.set(null);
      if (request === threadReadRequest) connectionError.set(error instanceof Error ? error.message : String(error));
    });
}

export function dismissThread(id: string): void {
  if (activeThreadId() !== id) return;
  saveComposerDraft(composerSessionKey(activeThreadId()));
  leaveSubmissionComposer();
  threadSubscription.close();
  endThreadRead();
  setActiveThread(null);
  loadComposerDraft();
  clearTranscriptDisclosure();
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
  /** The machine the rows would be that machine's agents' answer. */
  environment: EnvironmentId;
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
      environment: shell.environmentId,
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
    environment,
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
/** The machine whose answers the rows are. It survives leaving the scope: a composer
 * that comes back on another machine has to know whose rows it is still showing, and
 * between the two there may be a moment with no scope at all — the machine is still
 * connecting, or it is down. */
let catalogEnvironment: EnvironmentId | null = null;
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
  /* An agent is configured on a machine, so a switch from one machine to another is
   * not the same screen reading a little later: it is a different set of agents,
   * with other models installed. The rows of the machine that was on screen, and
   * its agents' problems, are not a head start there. */
  const otherMachine = catalogEnvironment !== null && catalogEnvironment !== scope.environment;
  if (catalogScopeKey !== scope.key || catalogScopeDaemon !== scope.daemon) {
    catalogScopeKey = scope.key;
    catalogScopeDaemon = scope.daemon;
    catalogEnvironment = scope.environment;
    ++catalogScopeGeneration;
    catalogLoaded.clear();
    catalogInFlight.clear();
    catalogCachesRead.clear();
    catalogLevelsLoaded = false;
    catalogLevelsInFlight = null;
    /* The rows stay as a head start within one machine; only their loading state
     * belongs to the old screen. Another machine's rows go. */
    if (otherMachine) resetCatalogs();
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
      syncRememberedModel(scope.environment, agent);
      focusModel(scope.threadId === null ? preferredModel(scope.environment) : currentShell()?.model ?? null);
      /* An agent that answered with a problem is not cached as read: the next
       * picker open retries it, while a successful empty list is an answer. */
      if (catalogProblem(agent) !== null) return false;
      catalogLoaded.add(agent);
      return true;
    })
    .catch((error: unknown) => {
      if (catalogScopeIsCurrent(scope, generation)) {
        setCatalogFetching(agent, false);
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

/** The remembered copy stays in step with the catalog's row: the closed
 * trigger shows the row by then, and a remembered copy that still carried an
 * older name would flip for a frame on the catalog's way. */
function syncRememberedModel(environment: EnvironmentId, agent: AgentKind): void {
  const stored = preferredModel(environment);
  if (stored === null || stored.agent !== agent) return;
  const row = catalogModels(agent).find(
    (entry) => entry.provider === stored.provider && entry.id === stored.id,
  );
  if (row === undefined || row.name === stored.name) return;
  rememberModel(environment, { ...stored, name: row.name, levels: row.levels });
}

function loadThreadThinkingLevels(
  scope: ModelCatalogScope,
  generation: number,
): Promise<boolean> {
  if (catalogLevelsLoaded) return Promise.resolve(true);
  if (catalogLevelsInFlight !== null) return catalogLevelsInFlight;
  const threadId = scope.threadId;
  if (threadId === null) return Promise.resolve(false);
  const epoch = thinkingLevelsEpoch();
  let loading: Promise<boolean>;
  loading = scope.daemon
    .availableThinkingLevels(threadId)
    .then((answer) => {
      if (!catalogScopeIsCurrent(scope, generation)) return false;
      /* The model may have been switched while this read was in flight; its
       * levels belong to the model that is no longer selected. */
      if (epoch !== thinkingLevelsEpoch()) return false;
      noteThinkingLevels(answer.data, epoch);
      /* A route with no model yet (a thread between creation and its session's
       * first answer) or a catalog that could not be read is not "this route has
       * no levels": the next read retries once the shell carries its model. */
      const problem =
        typeof answer.data === "object" && answer.data !== null
          ? (answer.data as { problem?: unknown }).problem
          : undefined;
      if (typeof problem === "string") return false;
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
        syncRememberedModel(scope.environment, choice.id);
        focusModel(preferredModel(scope.environment));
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
  return loadCatalogAgent(scope, generation, preferredAgent(scope.environment)).then(() => undefined);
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

/** Orders answers for the picker's composition list: a late answer for a scope
 * that has changed must not replace the roster on screen. */
let agentPresetsRequest = 0;

/** Asks the host for the compositions this composer can choose. A thread's answer
 * also names the preset its session was composed with; a draft has none yet.
 *
 * This is a read of its own, not a side effect of the model catalog: the catalog
 * is cached per scope, while the roster is dropped and asked again whenever the
 * picker opens, so hanging it off a catalog load that may be skipped left the
 * work-mode control loading forever. */
function refreshAgentPresets(): void {
  const id = activeThreadId();
  const shell = id === null ? null : currentShell();
  const environment = shell?.environmentId ?? draftEnvironment();
  const agent = shell?.agent ?? preferredAgent(environment);
  if (agent !== "dsh") {
    ++agentPresetsRequest;
    return;
  }
  beginAgentPresetsRead();
  const daemon = commandsForEnvironment(environment);
  if (daemon === null) {
    ++agentPresetsRequest;
    return;
  }
  const request = ++agentPresetsRequest;
  const current = () =>
    activeThreadId() === id &&
    (id === null
      ? draftEnvironment() === environment && preferredAgent(environment) === "dsh"
      : currentShell()?.agent === "dsh" && currentShell()?.environmentId === environment);
  void daemon
    .availableAgentPresets(id ?? undefined)
    .then((answer) => {
      if (request !== agentPresetsRequest || !current()) return;
      noteAgentPresets(answer.data);
    })
    .catch((error: unknown) => {
      if (request !== agentPresetsRequest || !current()) return;
      failAgentPresets(error instanceof Error ? error.message : String(error));
      reportFailure("pi.availableAgentPresets", error);
    });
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
  /* The picker is the composer's own control: a draft is the state it exists
   * for — its pick is what the first prompt creates the thread with — so it
   * opens even while its environment is still starting and the catalog is on
   * its way. Only a known-down environment refuses the press, and then the
   * banner names that environment's problem — the composer already says
   * connecting/unavailable next to the control. */
  if (daemon === null) {
    const environment = id === null ? draftEnvironment() : (currentShell()?.environmentId ?? "");
    const session = environment === "" ? null : environmentSession(environment);
    if (session !== null && session.status === "down") {
      connectionError.set(session.error || t("environment.unavailable"));
      return;
    }
  }
  closePermissionsMenu();
  /* A thread's agent is the thread's. A draft's is the one its first prompt would
   * run, so the picker's rows and its footer agree with what submission sends. */
  const threadAgent = id === null ? preferredAgent(activeEnvironmentId()) : (currentShell()?.agent ?? "pi");
  const draftAgent = id === null ? preferredAgent(activeEnvironmentId()) : threadAgent;
  const current = id === null ? preferredModel(activeEnvironmentId()) : (currentShell()?.model ?? null);
  beginModelPicker(current, threadAgent);
  modelMenuOpen.set(true);
  /* The compositions are their own host read: a cached model catalog, or a model
   * catalog that failed, must not leave the footer waiting for an answer it will
   * never get. A thread asks for its session's roster; a draft asks the host for
   * the roster it would compose from. */
  if (draftAgent === "dsh") {
    clearAgentPresets();
    refreshAgentPresets();
  }
  if (id !== null) {
    refreshWorkModes(true);
  }
  void prefetchModelCatalogForPicker();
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
  const agent = currentShell()?.agent ?? preferredAgent(activeEnvironmentId());
  return currentShell()?.workMode ?? preferredWorkMode(agent) ?? defaultWorkModeFor(agent);
}

/** The thread and process generation the work-mode catalog was last asked for.
 * A thread's modes come from its live process when it has one and from the
 * agent's shipped list before that, so the process generation is part of the
 * key: the ask happens again once a process appears, restarts or retires. */
let workModesFetchedFor: string | null = null;

/** Orders work-mode answers, so one that arrives after a newer ask or for a
 * thread no longer on screen is dropped instead of overwriting the catalog. */
let workModesRequest = 0;

/** Asks the thread's agent which modes it offers, and keeps the answer for the
 * control. The ids are the agent's: Pi answers with this app's three words, a
 * harness host with its own presets.
 *
 * The App's effect re-runs with every projection revision (a running turn
 * produces many), so the same thread and process is asked once. `force` asks
 * again for an explicitly opened selector, and a failed ask is forgotten so
 * the next trigger retries. */
export function refreshWorkModes(force = false): void {
  const id = activeThreadId();
  const shell = currentShell();
  const environment = shell?.environmentId ?? draftEnvironment();
  const agent = shell?.agent ?? preferredAgent(environment);
  if (id === null && workModeCatalogAgent() === agent && availableWorkModes().length > 0) return;
  const daemon = id === null ? commandsForEnvironment(environment) : commandsForThread(id);
  if (daemon === null) return;
  const key = id === null
    ? `draft:${environment}:${agent}`
    : `thread:${id}:${commandRuntimeKey(id)}`;
  if (!force && workModesFetchedFor === key) return;
  workModesFetchedFor = key;
  const request = ++workModesRequest;
  const current = () => activeThreadId() === id
    && (id !== null || draftEnvironment() === environment);
  beginWorkModesRead();
  void daemon
    .availableWorkModes(id, id === null ? agent : undefined)
    .then((answer) => {
      if (request !== workModesRequest || !current()) return;
      noteWorkModes(answer.data, agent);
    })
    .catch((error: unknown) => {
      if (request !== workModesRequest || !current()) return;
      if (workModesFetchedFor === key) workModesFetchedFor = null;
      failWorkModesRead(error instanceof Error ? error.message : String(error));
      reportFailure("pi.availableWorkModes", error);
    });
}

/** Writes the mode where both the row and the running agent follow it. */
export function pickWorkMode(mode: PermissionMode): void {
  if (submissionLocked()) return;
  const id = activeThreadId();
  if (id === null) {
    /* A draft has no row to write; its first prompt carries this preference. */
    rememberWorkMode(preferredAgent(draftEnvironment()), mode);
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
  refreshWorkModes(true);
  if (modelMenuOpen()) {
    permissionsMenu.set("picker");
    return;
  }
  permissionsMenu.set("composer");
}

/** The last model pick sent for each thread, so a reply that resolves after a
 * newer pick on the same thread does not overwrite the newer preference. */
let modelPickSequence = 0;
const threadModelPicks = new Map<string, number>();

/** Points this thread's session at one of Pi's models. The daemon re-reads the
 * session afterwards, so the row follows Pi's answer rather than a guess here. */
export function pickModel(model: CatalogModel) {
  if (submissionLocked()) return;
  const id = activeThreadId();
  if (id === null) {
    /* No thread yet: this pick is what the first prompt creates it with, so it is
     * remembered rather than written anywhere — there is nowhere yet to write. */
    const environment = draftEnvironment();
    rememberAgent(model.agent);
    rememberModel(environment, model);
    clearThinkingLevels();
    dropLevelThisRouteLacks(environment, model);
    /* A harness draft can start on a conversation its host already holds and be
     * composed from one of its presets; a Pi draft has neither, so what an earlier
     * pick left is dropped. A harness pick also asks the host for its compositions:
     * the picker may have opened on a Pi draft, before any harness roster existed. */
    if (model.agent === "dsh") {
      loadHostSessions(draftEnvironment());
      refreshAgentPresets();
    } else {
      draftSessionId.set(null);
      draftAgentPreset.set(null);
      clearAgentPresets();
    }
    return;
  }
  const daemon = commandsForThread(id);
  if (daemon === null) return;
  /* The machine this pick is for is the thread's, not whichever machine is on
   * screen when the reply arrives. */
  const environment = currentShell()?.environmentId ?? activeEnvironmentId();
  const pick = ++modelPickSequence;
  threadModelPicks.set(id, pick);
  /* Thinking levels belong to the model, so the column cannot keep the old
   * model's, and the level the agent settles on after the switch is its answer to
   * report, not the one the thread had. */
  clearThinkingLevels();
  const epoch = thinkingLevelsEpoch();
  void daemon
    .setModel(id, model.provider, model.id)
    .then(() => {
      /* The agent accepted the model, so it is what the sessions that follow on
       * this machine start from rather than a choice this thread alone remembers.
       * A later pick on this thread has already replaced it if this reply is late. */
      if (threadModelPicks.get(id) === pick) rememberModel(environment, model);
      if (epoch !== thinkingLevelsEpoch()) return null;
      return daemon.availableThinkingLevels(id);
    })
    .then((answer) => {
      if (answer !== null && answer !== undefined) noteThinkingLevels(answer.data, epoch);
    })
    .catch((error: unknown) => {
      if (activeThreadId() === id && threadModelPicks.get(id) === pick) {
        reportFailure("pi.setModel", error);
      }
    });
}

/** Sets the session's thinking level. Pi answers with success alone, so the level
 * the row mirrors comes back from the daemon's re-read of the session. */
export function pickThinkingLevel(level: string) {
  if (submissionLocked()) return;
  const id = activeThreadId();
  if (id === null) {
    /* A draft has no session to tell: the level it picks is the one its first
     * prompt puts on the session the prompt creates. */
    rememberThinkingLevel(draftEnvironment(), level);
    return;
  }
  const daemon = commandsForThread(id);
  if (daemon === null) return;
  const environment = currentShell()?.environmentId ?? activeEnvironmentId();
  void daemon
    .setThinkingLevel(id, level)
    .then(() => {
      /* The level is the user's choice for the sessions that follow on this
       * machine too, not only this thread's. */
      rememberThinkingLevel(environment, level);
    })
    .then(() => daemon.refreshState(id))
    .catch((error: unknown) => {
      if (activeThreadId() === id) reportFailure("pi.setThinkingLevel", error);
    });
}

/** Drops a remembered level the route a draft now runs does not declare.
 *
 * The levels belong to the model, so a pick on a route can leave the remembered
 * one behind: the first prompt would be refused for it, and forgetting it there
 * would look like the choice was lost. A route the agent said nothing about keeps
 * it: only its session can say, and that is where the level is tried. */
function dropLevelThisRouteLacks(environment: EnvironmentId, model: CatalogModel): void {
  const levels = declaredLevels(model);
  const level = preferredThinkingLevel(environment);
  if (levels === null || level === null) return;
  if (!levels.includes(level)) forgetThinkingLevel(environment);
}

/** Friendly metadata enriches the route's label without mutating the live session. */
export function composerModelName(): string {
  const shell = currentShell();
  const model = shell?.model ?? preferredModel(activeEnvironmentId());
  if (model === null) return t("model.choose");
  const agent = shell?.agent ?? preferredAgent(activeEnvironmentId());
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
  return activeThreadId() === null ? preferredThinkingLevel(activeEnvironmentId()) : null;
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

/* ------------------------------------------------------- project deletion ---- */

/** The project the window is asking about, by its scoped id. */
export const deletingProject = signal<string | null>(null);
/** The project whose deletion is in flight, like a thread's. */
export const projectDeleting = signal<string | null>(null);
/** The daemon's refusal for a project deletion, shown next to the row. */
export const projectDeleteError = signal("");

/** Asks before deleting. The row is read again when the answer comes, because a
 * native menu can outlive the row it was opened on. */
export function askDeleteProject(id: string): void {
  if (projects()[id] === undefined) return;
  if (commandsForProject(id) === null) return;
  if (projectDeleting() !== null) return;
  deletingProject.set(id);
}

/** The thread that should take the screen after the rows of one project go: the
 * row after the active one, then the rest of the list, skipping the project. */
function nextThreadOutsideProject(projectId: string): string | null {
  const view = sidebarThreads(
    allShells(),
    projects(),
    expandedProjectScope(),
    search(),
    now(),
    sidebarEnvironmentLabels(),
    projectGroupLabels(),
  );
  const ordered = [...view.pinned, ...view.active, ...view.working];
  const index = ordered.findIndex((shell) => shell.id === activeThreadId());
  if (index < 0) return null;
  for (let offset = 1; offset <= ordered.length; offset++) {
    const candidate = ordered[(index + offset) % ordered.length];
    if (candidate && candidate.project !== projectId) return candidate.id;
  }
  return null;
}

/** Removes one project and every thread that runs in it.
 *
 * Deleting takes the project's rows out of every list the daemon answers, so a
 * window left looking at one shows a conversation with nothing to send it to:
 * the next row outside the project takes the screen, and an empty sidebar starts
 * a projectless draft the way clearing the last thread does. */
export function confirmDeleteProject(id: string): void {
  deletingProject.set(null);
  const project = projects()[id];
  const daemon = project === undefined ? null : commandsForProject(id);
  if (project === undefined || daemon === null || projectDeleting() !== null) return;
  const environment = project.environmentId;
  const activeId = activeThreadId();
  const wasCurrent = activeId !== null && projectedShell(activeId)?.project === id;
  const draftWasDeleted = projectId() === id;
  const next = wasCurrent ? nextThreadOutsideProject(id) : null;
  projectDeleting.set(id);
  projectDeleteError.set("");
  void (async () => {
    try {
      await daemon.deleteProject(project.daemonId);
    } catch (error: unknown) {
      if (commandsForEnvironment(environment) === daemon) {
        projectDeleteError.set(error instanceof Error ? error.message : String(error));
      }
      projectDeleting.set(null);
      return;
    }
    if (commandsForEnvironment(environment) === daemon) {
      try { await refreshProjects(environment); } catch (error: unknown) { reportFailure("projects.list", error); }
    }
    implicitProjectIds.delete(id);
    if (draftWasDeleted) {
      projectId.set(null);
      projectLabel.set(null);
    }
    if (projectScope().includes(id)) projectScope.set(projectScope().filter((key) => key !== id));
    projectDeleting.set(null);
    if (wasCurrent && activeThreadId() === activeId) {
      if (next !== null) openThread(next);
      else startDraftThread();
    }
  })();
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

/** Takes the files a paste or the picker brought. Images stay with the image
 * intake, which owns their previews and formats. */
export function admitDraftFiles(files: readonly File[]) {
  if (files.length === 0) return;
  const intake = addPastedFiles(draftFiles(), files, () => `file-${++nextDraftFileId}`);
  ++composerRevision;
  draftFiles.set(intake.files);
  draftFileError.set(intake.error);
}

/** A dropped or pasted-from-the-file-manager file arrives as a `file:` URL on
 * the desktops. The drop or paste grants that path to the app, so `fs` reads it
 * without a broader grant; the web delivers read `File`s instead. */
const DROPPED_FILE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  json: "application/json",
  md: "text/markdown",
  txt: "text/plain",
};

function droppedFileType(name: string, mime: string): string {
  if (mime !== "") return mime;
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "";
  return DROPPED_FILE_TYPES[name.slice(dot + 1).toLowerCase()] ?? "";
}

function filePathFromUri(uri: string): string | null {
  if (!uri.startsWith("file:")) return null;
  try {
    const path = decodeURIComponent(new URL(uri).pathname);
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
  } catch {
    return null;
  }
}

export type DroppedAttachments = {
  uris: readonly string[];
  mimeTypes?: readonly string[];
  files?: readonly { file: File | null; type: string; status: "read" | "tooLarge" }[];
};

/** Takes the files a drag from the file manager dropped on the composer (or a
 * paste of copied files, which offers the same URLs): images keep their own
 * intake and everything else becomes a file card. */
export async function admitDroppedAttachments(dropped: DroppedAttachments): Promise<void> {
  const files: File[] = [];
  let error: string | null = null;
  for (const entry of dropped.files ?? []) {
    if (entry.status === "tooLarge") {
      error = t("errors.fileTooLarge");
    } else if (entry.file !== null) {
      files.push(entry.file);
    }
  }
  for (let index = 0; index < dropped.uris.length; index += 1) {
    const path = filePathFromUri(dropped.uris[index]);
    if (path === null) continue;
    try {
      const info = await stat(path);
      if (!info.isFile()) continue;
      if (info.size > MAX_DRAFT_FILE_BYTES) {
        error = t("errors.fileTooLarge");
        continue;
      }
      const name = path.split(/[\\/]/).filter((part) => part !== "").pop() ?? "file";
      const bytes = await readFile(path);
      files.push(new File([bytes], name, { type: droppedFileType(name, dropped.mimeTypes?.[index] ?? "") }));
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
  }
  if (files.length > 0) {
    admitDraftImages(files);
    admitDraftFiles(files);
  }
  if (error !== null) draftFileError.set(error);
}

/** The paperclip's way in for every file kind: images keep their own intake,
 * everything else becomes a file card. */
export function pickDraftAttachments() {
  void Picker.pickFiles({ multiple: true, limit: MAX_DRAFT_FILES + MAX_DRAFT_IMAGES, maxSize: MAX_DRAFT_FILE_BYTES })
    .then((picked) => {
      const files = picked
        .map((entry) => entry.file)
        .filter((file): file is File => file !== null);
      admitDraftImages(files);
      admitDraftFiles(files);
      if (picked.some((entry) => entry.status === "tooLarge")) {
        draftFileError.set(t("errors.fileTooLarge"));
      }
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      draftImageError.set(message);
      draftFileError.set(message);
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

export function removeDraftFile(id: string) {
  const file = draftFiles().find((entry) => entry.id === id);
  if (file === undefined) return;
  ++composerRevision;
  draftFiles.set(draftFiles().filter((entry) => entry !== file));
  draftFileError.set(null);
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

export function dropDraftFiles(dropped: readonly ComposerFile[]) {
  if (dropped.length === 0) return;
  const ids = new Set(dropped.map((file) => file.id));
  draftFiles.set(draftFiles().filter((file) => !ids.has(file.id)));
  draftFileError.set(null);
}

/** Sends the draft, choosing how as T3 Code's composer does: a new turn while
 * idle, steering into the running one, or a queue for after it (⌘/Ctrl held). */
export function dispatchPrompt(alternateModifier = false, text = draft()) {
  const prompt = text.trim();
  const contexts = draftTerminalContexts();
  if ((!prompt && contexts.length === 0) || connection() !== "ready" || projectActionBusy() || submissionLocked()) return;
  const attachmentBytes = draftImages().reduce((total, image) => total + image.file.size, 0)
    + draftFiles().reduce((total, file) => total + file.size, 0);
  if (attachmentBytes > MAX_DRAFT_ATTACHMENT_BYTES) {
    connectionError.set(t("errors.attachmentsTotal"));
    return;
  }

  /* Return while a word is still being completed takes the top row instead of
   * sending: `/permission` alone is not a line anyone means to run bare, and `@src/`
   * is not a path. The second Return, after the space, sends the line with its
   * arguments. */
  const token = completionToken(text);
  if (token !== null) {
    const rows = composerCompletionRows(token);
    if (rows.length > 0) {
      changeComposerDraft(completedDraft(text, token, rows[0]));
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

/** Reads the draft's images and files and sends them with its text.
 *
 * The read is the only part that waits: the bytes go out base64, beside the text,
 * in the one command that carries both, so a prompt is never sent in halves. */
async function dispatchPromptWithImages(prompt: string, alternateModifier: boolean, contexts: readonly TerminalContext[]) {
  if (submissionLocked()) return;
  // Resolve the route and options before reading files or awaiting registration.
  const mode = resolveDispatchMode({ running: runInFlight(), alternateModifier });
  const attempt = beginComposerSubmission(prompt, draftImages(), draftFiles(), undefined, contexts);
  if (attempt === null) return;
  /* On a phone the composer is what raises the software keyboard. Once a prompt
   * has become a submission attempt, put the keyboard away so the reply has the
   * screen; a rejected draft never reaches this point and keeps the keyboard up. */
  if (mobile) Keyboard.dismiss();
  try {
    const attached = await promptImages(attempt.input.snapshot.images);
    const snapshotFiles = attempt.input.snapshot.files ?? [];
    const attachedFiles = await promptFiles(snapshotFiles);
    if (mode === "send" && (attempt.originThread !== null || attempt.input.owns(composerView()))) {
      submissionEchoes.update((echoes) => [...echoes, {
        id: `local-submission:${attempt.token}`,
        token: attempt.token,
        view: attempt.input.snapshot.view,
        environment: attempt.environment,
        threadId: attempt.originThread,
        runId: null,
        text: prompt,
        images: attached.map(imageSource),
        files: snapshotFiles.map((file) => ({
          name: file.name,
          mimeType: file.type,
          size: file.size,
        })),
        at: Date.now(),
        acceptedMessageId: null,
      }]);
    }
    if (mode === "send" || attempt.originThread === null) {
      await submitComposerAttempt(attempt, attached, attachedFiles);
    } else {
      const id = attempt.originThread;
      const method = mode === "steer" ? "pi.steer" : "pi.followUp";
      try {
        if (mode === "steer") await attempt.daemon.steer(id, attempt.payload.text, attached, attachedFiles);
        else await attempt.daemon.followUp(id, attempt.payload.text, attached, attachedFiles);
        clearAcceptedInput(attempt);
      } catch (error: unknown) {
        if (attempt.input.owns(composerView())) reportFailure(method, error);
      }
    }
  } catch (error: unknown) {
    if (attempt.input.owns(composerView())) {
      connectionError.set(t("errors.pastedAttachments", { error: error instanceof Error ? error.message : String(error) }));
    }
  } finally { finishComposerAttempt(attempt); }
}

function composerInput() {
  return {
    view: composerView(),
    revision: composerRevision,
    text: draft(),
    images: draftImages(),
    files: draftFiles(),
  };
}

/** Only a request attempt is local. Messages, runs and their phase belong to the daemon. */
function beginComposerSubmission(prompt: string, images: readonly ComposerImage[], files: readonly ComposerFile[],
  existingId?: string,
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
  const selectedModel = preferredModel(environment);
  const selectedWorkMode = id === null ? preferredWorkMode(preferredAgent(environment)) : null;
  const retryInitialSelection = composerNeedsInitialSelection && id === activeThreadId() && shell?.agent === preferredAgent(environment);
  const initialSession = id === null || sessionNeedsPreference(id) || retryInitialSelection ? {
    model: selectedModel === null ? null : { provider: selectedModel.provider, id: selectedModel.id, name: selectedModel.name },
    thinkingLevel: preferredThinkingLevel(environment),
  } : undefined;
  const input = new SubmissionDraft({ ...snapshot, images, files,
    revision: snapshot.text.trim() === prompt ? snapshot.revision : -1 }, initialSession !== undefined);
  const sessionId = draftSessionId();
  const preset = draftAgentPreset();
  const payload: SubmitInput = id === null ? {
    title: shorten(prompt), agent: preferredAgent(environment), text: prompt,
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
    accepted: null, token: randomUUID(), contexts,
    project: id === null ? currentProject(daemon, environment) : Promise.resolve(null) };
  // A file read can fail before the registration promise is awaited.
  void attempt.project.catch(() => undefined);
  submissionTransport.set({ token: attempt.token, view: snapshot.view, accepted: null, input, originThread: id, environment });
  transcriptFollowRequest.set(transcriptFollowRequest() + 1);
  workspaceMenuOpen.set(false);
  closeModelPicker();
  closePermissionsMenu();
  sessionPanel.set(false);
  return attempt;
}

function removeSubmittedInput(
  plan: SubmissionRemoval<ComposerImage, ComposerFile>,
  storedKey: string,
): void {
  if (plan.clearText) draft.set("");
  const removed = new Set(plan.removeImages.map((image) => image.id));
  const removedFiles = new Set(plan.removeFiles.map((file) => file.id));
  // The attempt retains the previews until its outcome is known, for failure recovery.
  draftImages.set(draftImages().filter((image) => !removed.has(image.id)));
  draftFiles.set(draftFiles().filter((file) => !removedFiles.has(file.id)));
  historyIndex.set(null);
  draftImageError.set(null);
  draftFileError.set(null);
  /* The sent input is gone from the saved box too, whether the person left this
   * session before the admission arrived or is still on it: returning to the
   * session must not reload the prompt and attachments that were already sent. */
  updateStoredComposerDraft(storedKey, (record) => {
    if (plan.clearText) record.text = "";
    record.images = record.images.filter((image) => !removed.has(image.id));
    record.files = record.files.filter((file) => !removedFiles.has(file.id));
    record.historyIndex = null;
    record.imageError = null;
    record.fileError = null;
  });
}

function clearAcceptedInput(attempt: ComposerAttempt): boolean {
  const plan = attempt.input.accept(composerInput());
  if (attempt.originThread !== null && attempt.contexts.length > 0) {
    const key = terminalDraftKey(attempt.environment, attempt.originThread);
    const sent = new Set(attempt.contexts.map(({ id }) => id));
    setTerminalDraft(key, (composerDrafts().get(key)?.terminalContexts ?? []).filter((context) => !sent.has(context.id)));
  }
  if (plan === null) return false;
  const key = attempt.originThread === null
    ? DRAFT_KEY
    : terminalDraftKey(attempt.environment, attempt.originThread);
  removeSubmittedInput(plan, key);
  return true;
}

function acceptedComposerSubmission(attempt: ComposerAttempt, accepted: SubmissionIdentity): void {
  if (attempt.accepted !== null) return;
  attempt.accepted = accepted;
  submissionEchoes.update((echoes) => echoes.map((echo) => echo.token === attempt.token
    ? { ...echo, threadId: accepted.threadId, runId: accepted.runId, acceptedMessageId: accepted.messageId }
    : echo));
  if (!clearAcceptedInput(attempt)) return;
  connectionError.set("");
  if (attempt.originThread === null) {
    openThread(accepted.threadId, attempt.environment);
    attempt.input.moveTo(composerView());
  }
  submissionTransport.set({
    token: attempt.token,
    view: composerView(),
    accepted,
    originThread: attempt.originThread,
    environment: attempt.environment,
  });
}

async function submitComposerAttempt(
  attempt: ComposerAttempt,
  images: readonly PromptImage[],
  files: readonly PromptFile[] = [],
  storedFiles: readonly StoredFile[] = [],
): Promise<void> {
  try {
    if (attempt.originThread === null) {
      const projectId = await attempt.project;
      if (projectId === null) {
        if (attempt.input.owns(composerView())) {
          addProjectEnvironment.set(attempt.environment);
          openSidebarPanel("add");
        }
        return;
      }
      attempt.payload.projectId = projectId;
    }
    const answer = await attempt.daemon.submit({ ...attempt.payload, images, files, storedFiles },
      (accepted) => acceptedComposerSubmission(attempt, accepted), attempt.token);
    // The accepted frame may have been lost. A final/reconciled response is sufficient.
    acceptedComposerSubmission(attempt, answer);
    if (attempt.input.owns(composerView())) {
      composerNeedsInitialSelection = false;
      if (attempt.payload.worktree) draftEnvMode.set("local");
      if (answer.disposition === "handled") probeWorkspace();
    }
    const submitted = projectedShell(answer.threadId);
    if (attempt.originThread !== null && submitted !== null && hasDefaultThreadTitle(submitted.title)) {
      void attempt.daemon.renameThread(answer.threadId, shorten(attempt.payload.text))
        .catch((error: unknown) => reportFailure("threads.rename", error));
    }
  } catch (error: unknown) {
    const details = submissionFailureDetails(error);
    if (details) acceptedComposerSubmission(attempt, details);
    if (details && attempt.input.retryRequiresInitialSession(composerView(), details)) {
      composerNeedsInitialSelection = true;
    } else if (attempt.input.owns(composerView())
        && (details?.promptDispatched === true || details?.outcomeUnknown || (error instanceof DaemonFailure && error.outcomeUnknown))) {
      composerNeedsInitialSelection = false;
    }
    if (details?.promptDispatched === false && !details.outcomeUnknown && attempt.input.canRestore(composerInput())) {
      draft.set(attempt.input.snapshot.text);
      draftImages.set([...attempt.input.snapshot.images]);
      draftFiles.set([...(attempt.input.snapshot.files ?? [])]);
      if (attempt.originThread !== null && attempt.contexts.length > 0) {
        setTerminalDraft(terminalDraftKey(attempt.environment, attempt.originThread), attempt.contexts);
      }
    } else if (
      details?.promptDispatched === false
      && !details.outcomeUnknown
      && attempt.originThread !== null
      && activeThreadId() !== attempt.originThread
    ) {
      /* A known-undispatched failure for a thread the person has left: put the
       * snapshot back in that thread's saved box, which leaving had emptied. */
      const key = terminalDraftKey(attempt.environment, attempt.originThread);
      updateStoredComposerDraft(key, (record) => {
        if (record.text !== "" || record.images.length > 0 || record.files.length > 0) return;
        record.text = attempt.input.snapshot.text;
        record.images = [...attempt.input.snapshot.images];
        record.files = [...(attempt.input.snapshot.files ?? [])];
      });
    }
    if (attempt.input.owns(composerView())) reportFailure("threads.submit", error);
  }
}

function finishComposerAttempt(attempt: ComposerAttempt): void {
  const held = new Set(draftImages().map((image) => image.id));
  for (const draft of composerDrafts().values()) {
    for (const image of draft.images) held.add(image.id);
  }
  releaseImages(attempt.input.snapshot.images.filter((image) => !held.has(image.id)));
  if (submissionTransport()?.token === attempt.token && attempt.accepted === null) submissionTransport.set(null);
  submissionEchoes.update((echoes) => echoes.filter((echo) => echo.token !== attempt.token
    || (attempt.accepted !== null && echoIsOnScreen(echo) && !echoIsProjected(echo))));
}

/** A new turn, for either agent and either an existing thread or a draft. */
export function sendMessage(
  prompt: string,
  images: readonly PromptImage[] = [],
  existingId?: string,
  storedFiles: readonly StoredFile[] = [],
): void {
  const attempt = beginComposerSubmission(prompt, [], [], existingId);
  if (attempt !== null) {
    void submitComposerAttempt(attempt, images, [], storedFiles).finally(() => finishComposerAttempt(attempt));
  }
}

/** Sends one prompt to a thread this window is not showing. Used when a "Send
 * now" for another thread completes after the person moved on: the command
 * still belongs to that thread, and must not read, clear or own the composer on
 * screen. The detached draft owns no view, so no acceptance clears anything. */
function sendDetachedMessage(threadId: string, prompt: string, storedFiles: readonly StoredFile[] = []): void {
  const shell = projectedShell(threadId);
  const daemon = commandsForThread(threadId);
  if (shell === null || daemon === null || threadSubmissionPreparing(threadId)) return;
  const environment = shell.environmentId;
  const selectedModel = preferredModel(environment);
  const initialSession = sessionNeedsPreference(threadId)
    ? {
        model: selectedModel === null ? null : { provider: selectedModel.provider, id: selectedModel.id, name: selectedModel.name },
        thinkingLevel: preferredThinkingLevel(environment),
      }
    : undefined;
  const input = new SubmissionDraft<ComposerImage, ComposerFile>(
    { view: -1, revision: -1, text: "", images: [], files: [] },
    false,
  );
  const payload: SubmitInput = {
    threadId,
    text: prompt,
    ...(initialSession === undefined ? {} : { initialSession }),
  };
  const attempt: ComposerAttempt = {
    input,
    environment,
    originThread: threadId,
    daemon,
    payload,
    accepted: null,
    token: randomUUID(),
    project: Promise.resolve(null),
    contexts: [],
  };
  void submitComposerAttempt(attempt, [], [], storedFiles).finally(() => finishComposerAttempt(attempt));
}

/** Whether the user dismissed the completion list for the draft they are typing. It
 * comes back the next time the word changes, which is what makes Esc a "not now"
 * rather than "never". */
export const composerCompletionHidden = signal(false);
export const composerCompletionKey = signal("");

/** The thread and process generation whose command catalog the composer last
 * asked for. A `/` list is the agent's, so switching threads has to ask again
 * rather than show the old one; and because a thread with no live process answers
 * empty, the process generation is part of the key so the ask happens again once
 * one is up and after a restart. */
export let commandsFetchedFor: string | null = null;

/** Orders command-catalog answers, so one that arrives after a newer ask, or for
 * a thread no longer on screen, is dropped instead of overwriting the rows. */
let commandsRequest = 0;

/** The command word whose list is open; a new word re-reads the catalog so a push
 * the agent made since the last open is picked up. */
let commandsWord: CompletionKind | null = null;

/** The checkout whose paths the open `@` list has asked for, so typing inside one
 * word does not spawn Git per keystroke. It is forgotten when the word stops being
 * a path: the next `@` reads the checkout again rather than offering what a turn
 * has since changed. */
let filesAskedFor: string | null = null;

/** The rows the word being typed is choosing between, or `null` when the draft is
 * not typing one. */
export function composerRows(): CompletionRow[] | null {
  const token = completionToken(draft());
  return token === null ? null : composerCompletionRows(token);
}

function composerCompletionRows(token: CompletionToken): CompletionRow[] {
  return completionRows(token, token.kind === "file" ? checkoutFilesForActiveThread() : null);
}

/** The checkout a thread runs in: its own worktree, else its project's. The list
 * belongs to the checkout, not the thread — two threads in one worktree read the
 * same paths. */
function threadCheckout(id: string): string | null {
  const shell = projectedShell(id);
  if (shell === null) return null;
  return shell.worktreePath ?? projects()[shell.project]?.path ?? null;
}

function checkoutFilesForActiveThread(): readonly CheckoutPath[] | null {
  const id = activeThreadId();
  const checkout = id === null ? null : threadCheckout(id);
  return checkout === null ? null : filesFor(checkout);
}

/** The process a thread's command catalog belongs to: its live generation, or
 * the runtime's state while there is none. Opening and closing a dialog changes
 * the row to `waiting` and back without replacing the process, so both live
 * states share one key. */
function commandRuntimeKey(id: string): string {
  const runtime = projectedRuntime(id);
  if (runtime === null) return "absent";
  if (runtime.state === "running" || runtime.state === "waiting") {
    return `live:${runtime.epoch ?? ""}`;
  }
  return runtime.state;
}

/** Asks the thread's agent what commands it has.
 *
 * The key includes the live process, so the catalog is asked for again when the
 * process appears, dies or restarts. `force` asks again for the same process,
 * which is what a reopened list does: Pi and omp push catalog updates rather than
 * answering for them, and the daemon's cache may already hold a newer list. A
 * failed ask is forgotten so the next word or keystroke retries. */
export function refreshCommands(force = false): void {
  const id = activeThreadId();
  if (id === null) {
    commandsFetchedFor = null;
    commandsRequest += 1;
    return;
  }
  const daemon = commandsForThread(id);
  if (daemon === null) return;
  const key = `${id}:${commandRuntimeKey(id)}`;
  if (!force && commandsFetchedFor === key) return;
  const sameCatalog = commandsFetchedFor === key;
  commandsFetchedFor = key;
  if (!sameCatalog) clearCommands();
  const request = ++commandsRequest;
  void daemon
    .availableCommands(id)
    .then((answer) => {
      if (request !== commandsRequest || activeThreadId() !== id) return;
      noteCommands(answer.data);
    })
    .catch((error: unknown) => {
      if (request !== commandsRequest || activeThreadId() !== id) return;
      if (commandsFetchedFor === key) commandsFetchedFor = null;
      reportFailure("pi.availableCommands", error);
    });
}

/** Reads the `@` list's paths the first time the word being typed becomes a path,
 * and forgets the open when it is no longer one.
 *
 * The read spawns Git, so it is a read per open rather than per keystroke: a list
 * that is already being filtered stays as it is, and the next `@` starts from
 * what the checkout holds then. */
export function noteCompletionWord(kind: CompletionKind | null): void {
  if (kind === "command" || kind === "skill") {
    if (commandsWord !== kind) {
      commandsWord = kind;
      refreshCommands(true);
    }
  } else {
    commandsWord = null;
  }
  if (kind !== "file") {
    filesAskedFor = null;
    return;
  }
  const id = activeThreadId();
  const checkout = id === null ? null : threadCheckout(id);
  const daemon = id === null ? null : commandsForThread(id);
  if (id === null || checkout === null || daemon === null || filesAskedFor === checkout) return;
  filesAskedFor = checkout;
  void daemon
    .workspaceFiles(id)
    .then((answer) => noteFiles(checkout, answer.files))
    .catch((error: unknown) => reportFailure("workspace.files", error));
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
  const agent = id === null ? preferredAgent(activeEnvironmentId()) : (projectedShell(id)?.agent ?? "pi");
  if (agent !== "dsh") return null;
  const options = availableAgentPresets();
  if (id === null) {
    return { current: draftAgentPreset() ?? defaultAgentPreset(), options, editable: true };
  }
  return { current: selectedAgentPreset(), options, editable: !threadLoading() && projectedMessages(id).length === 0 };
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
/** What a person typed into a running job's stdin, keyed by job id. */
export const jobInputs = signal<Record<string, string>>({});
export function setJobInput(jobId: string, value: string): void {
  jobInputs.set({ ...jobInputs(), [jobId]: value });
}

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
 * it does not appear in the header's background-tasks control — see
 * `liveBackgroundJobs`. */
export function backgroundJobs(): ReturnType<typeof projectedJobs> {
  const id = activeThreadId();
  return id === null || threadLoading() ? [] : liveBackgroundJobs(projectedJobs(id));
}

/** Answers a background job that is waiting on stdin. The job keeps running
 * after the write, so it stays in the list until the agent says it ended. */
export function sendJobInput(jobId: string, input: string, close = false): void {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
  void daemon
    .jobInput(id, jobId, input, close)
    .catch((error: unknown) => reportFailure("pi.jobInput", error));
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
  if (shell === null) return true;
  const environment = shell.environmentId;
  /* A thread of another agent has no use for this machine's preference: its model
   * names one agent's route, and that is the only agent that could accept it. */
  if (shell.agent !== preferredAgent(environment)) return false;
  const model = preferredModel(environment);
  if (model !== null) {
    const running = shell.model;
    if (running === null || running.provider !== model.provider || running.id !== model.id) return true;
  }
  const level = preferredThinkingLevel(environment);
  return level !== null && shell.thinkingLevel !== level;
}

/** ArrowUp/ArrowDown through the prompts already sent. */
export function recallPrompt(direction: "backward" | "forward") {
  const id = activeThreadId();
  const entries = promptHistoryEntries(id === null || threadLoading() ? [] : projectedMessages(id));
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
  const key = composerSessionKey(id);
  // The person asked for this, so the completion it produces is not announced.
  quietThreadNotification(id);
  void daemon
    .clearQueue(id)
    .then((answer) => {
      /* The cleared prompts belong to `id`. If the person opened another thread
       * while the daemon was clearing, put them in `id`'s saved box instead of
       * the composer on screen. */
      if (answer.cleared.length > 0) {
        if (activeThreadId() === id) {
          if (draft().trim() === "") draft.set(answer.cleared.join("\n\n"));
        } else {
          updateStoredComposerDraft(key, (record) => {
            if (record.text.trim() === "") record.text = answer.cleared.join("\n\n");
          });
        }
      }
      if (activeThreadId() === id) editingQueueRow.set(null);
      else updateStoredComposerDraft(key, (record) => { record.editingQueueRow = null; });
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

/** The session and composer view a queue rewrite was started from. */
export type QueueOwner = { threadId: string; view: number; key: string };

/** Asks the daemon for a new queue. False when another change is still in flight.
 * `after` receives the session the rewrite belonged to, so it can check whether
 * that session still owns the composer or write to its saved box instead. */
export function rewriteQueue(
  next: QueueRewrite,
  after: ((owner: QueueOwner) => void) | null = null,
): boolean {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null || queueBusy() || threadSubmissionPreparing(id)) return false;
  const owner: QueueOwner = { threadId: id, view: composerView(), key: composerSessionKey(id) };
  queueBusy.set(true);
  void daemon
    .replaceQueue(id, next.steering, next.followUp, projectedQueueRevision(id))
    .then(() => {
      if (after !== null) after(owner);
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
  if (!rewriteQueue(removed.rewrite, (owner) => {
    if (!composerStillOwns(owner.threadId, owner.view)) {
      /* The person left the thread while the daemon rewrote its queue: the edit
       * goes into that thread's saved box, not the composer on screen. */
      updateStoredComposerDraft(owner.key, (record) => {
        releaseImages(record.images);
        record.images = [];
        record.files = [];
        record.text = removed.text;
        record.imageError = null;
        record.fileError = null;
        record.historyIndex = null;
        record.editingQueueRow = row;
      });
      return;
    }
    editingQueueRow.set(row);
    /* Pi's queue holds text, so the images a draft was holding are not the edited
     * row's: the composer starts this edit with the row alone. */
    dropDraftImages(draftImages());
    dropDraftFiles(draftFiles());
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
  dropDraftFiles(draftFiles());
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
    transcriptFollowRequest.set(transcriptFollowRequest() + 1);
    void daemon
      .queueSteer(id, row.id)
      .catch((error: unknown) => reportFailure("pi.queueSteer", error))
      .then(() => queueBusy.set(false));
    return;
  }
  const promoted = promoteQueued(queue(), row);
  /* A queued prompt is text: Pi's queue holds what it will say, and the images it
   * came with went with the turn that queued it. */
  rewriteQueue(promoted.rewrite, (owner) => {
    if (composerStillOwns(owner.threadId, owner.view)) {
      sendMessage(promoted.text, [], owner.threadId, row.files);
    } else {
      sendDetachedMessage(owner.threadId, promoted.text, row.files);
    }
  });
}

/** The text typed into Pi's `input` / `editor` question, and the question it was
 * typed for. The id is what says whether the text still applies: a new question
 * starts with nothing typed, and an answer already sent is not kept around to be
 * sent again. */
export const dialogAnswer = signal("");
export const dialogAnswerFor = signal<string | null>(null);
/** One question's draft in an `ask` card: the chosen option labels — several
 * when the question is multi-select — and the text typed in its other/text
 * field. The card owns this state. */
export type DialogAskDraft = { choices: string[]; text: string };
/** Drafts in an `ask`, keyed by the dialog and the question's own id so a new
 * question starts blank rather than keeping an old answer. */
export const dialogAskAnswers = signal<Record<string, DialogAskDraft>>({});
export function setDialogAskAnswer(id: string, draft: DialogAskDraft): void {
  dialogAskAnswers.set({ ...dialogAskAnswers(), [id]: draft });
}
/** An answer is on its way to the daemon. The question leaves the row when the
 * daemon takes it, so this only covers the stretch before that. */
export const dialogBusy = signal(false);

/** The question the thread on screen is blocked on, `null` when it is not blocked.
 * The runtime row owns it, so there is nothing here to clear: answering it, Pi
 * resolving its own timeout, and the process dying all take it away. */
export const pendingDialog = computed(() =>
  threadLoading() ? null : currentShell()?.pendingRuntimeRequest ?? null);

/** Answers the question Pi is blocked on, and lets the runtime row say it is gone.
 *
 * The daemon refuses an answer for a question it no longer holds — another window
 * got there first, or Pi's own timeout passed and it decided alone. Both are
 * answers rather than faults, and the daemon's words say which; the card goes away
 * either way, because the row says the question is gone. */
export function answerDialog(answer: { cancelled?: boolean; confirmed?: boolean; value?: string; answers?: { id: string; answer: string }[] }) {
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
  saveComposerDraft(composerSessionKey(activeThreadId()));
  if (activeEnvironmentId() === environmentId) leaveSubmissionComposer();
  submissionEchoes.update((echoes) => echoes.filter((echo) => echo.environment !== environmentId));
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
    endThreadRead();
    setActiveThread(null);
    loadComposerDraft();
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
  effect(() => {
    const echoes = submissionEchoes();
    const pending = echoes.filter((echo) => !echoIsProjected(echo));
    if (pending.length !== echoes.length) submissionEchoes.set(pending);
  });
  setEnvironmentHooks({
    onUpdate: (environmentId, events) => {
      const echoes = submissionEchoes();
      if (echoes.length === 0) return;
      const published = new Set(events.flatMap((event) =>
        event.commandId !== null && event.body.kind === "messageUpsert" && event.body.message.role === "user"
          ? [event.commandId] : []));
      if (published.size === 0) return;
      const pending = echoes.filter((echo) => echo.environment !== environmentId || !published.has(echo.token));
      if (pending.length !== echoes.length) submissionEchoes.set(pending);
    },
    onSnapshot: (environmentId, snapshot) => {
      /* A notification pressed before this window connected names the thread to
       * show; once its daemon has answered, open it. A shell page is paginated,
       * so an older thread may not be on the first page — its thread snapshot
       * supplies the row — while a complete list that lacks it means the thread
       * is gone and opening it would only ask for nothing. */
      const requested = requestedThread();
      if (requested !== null && requested.environmentId === environmentId) {
        requestedThread.set(null);
        const listed = projectedShell(requested.threadId) !== null;
        const morePages = snapshot.threads.nextCursor !== null || snapshot.threads.truncated;
        if (listed || morePages) openThread(requested.threadId, environmentId);
      }
      /* A launch opens on the draft lane, not on a thread the daemon lists:
       * choosing a project is not choosing a conversation, and the first row of
       * the list is not the person's last. The draft's composer is there and its
       * first prompt writes the row; a window that wants an existing thread takes
       * it from the sidebar. The phone already opens on the list, so neither is
       * told which thread to open here. */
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
        const current = activeThreadId();
        if (current !== null && projectedShell(current)?.environmentId === environmentId) {
          openThread(current, environmentId);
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
