/**
 * The window's model: what the app knows and what it can do, with no rendering in
 * it. The desktop shell (`App.tsx`) and the phone shell (`src/mobile/`) draw the
 * same state, so it lives here rather than in either one.
 */

import { batch, Clipboard, computed, effect, Keyboard, signal, untracked } from "nsh";
import { Menu } from "nsh/desktop";
import type { MenuItem } from "nsh/desktop";
import { Bootstrap } from "nexo/native";
import { localDaemon, mobile } from "./platform";
import { DaemonCommands, DaemonFailure, submissionFailureDetails } from "./daemonCommands";
import type { SubmitInput } from "./daemonCommands";
import { SubmissionDraft } from "./composerSubmission";
import type { SubmissionRemoval } from "./composerSubmission";
import { formatTerminalContexts, promptWithTerminalContext } from "./terminalContext";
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
  setEnvironmentHooks,
  startAllEnvironments,
  startEnvironment,
} from "./environments";
import {
  applyTranscriptPage,
  applyThreadPage,
  projectedThreadPaging,
  projectedThreadSnapshotEpoch,
  isSettled,
  isThreadWorking,
  lastActivityMs,
  projectedQueue,
  projectedQueueRevision,
  projectedJobs,
  projectedMessages,
  projectedMessagePaging,
  projectedHasMessage,
  projectedSetup,
  projectedRuntime,
  projectedShell,
  projectedStreaming,
} from "./daemonProjection";
import { nextThreadAfterClose, selectProjectScope, sidebarThreads } from "./sidebar";
import { sidebarThreadMenu } from "./sidebarThreadMenu";
import { scopedProjectId } from "./environmentIdentity";
import { expandProjectScope, groupProjects, selectedProjectGroups } from "./projectGrouping";
import { ProjectRepositories } from "./projectRepositories";
import type { SidebarThreadAction } from "./sidebarThreadMenu";
import {
  clearAgentSettings,
  enabledAgentKinds,
  isAgentEnabled,
  noteAgentSettings,
} from "./agentSettings";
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
import { clearTranscriptDisclosure } from "./transcriptState";
import { captureComposerOrigin, composerOriginSnapshot, sendFlight } from "./sendFlight";
import { t } from "nsh/i18n";
import { randomUUID } from "crypto";
import { beginModelPicker, focusModel } from "./modelPicker";
import {
  availableWorkModes,
  beginWorkModesRead,
  closePermissionsMenu,
  defaultWorkModeFor,
  failWorkModesRead,
  noteWorkModes,
  permissionsMenu,
  type PermissionMode,
} from "./permissions";
import {
  clearAgentCatalog,
  clearCatalogFetching,
  clearThinkingLevels,
  catalogModels,
  catalogModelName,
  catalogProblem,
  declaredLevels,
  noteAvailableModels,
  noteCachedModels,
  noteThinkingLevels,
  resetCatalogs,
  setCatalogFetching,
  thinkingLevelsEpoch,
  type CatalogModel,
} from "./modelCatalog";
import { readStoredFavorites } from "./modelFavorites";
import {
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
import { activeThreadId, hasDefaultThreadTitle, hasRunInFlight, setActiveThread } from "./threads";
import {
  dismissThreadNotification,
  quietThreadNotification,
  startThreadNotifications,
} from "./threadNotifications";
import type {
  ChatMessage,
  EnvironmentId,
  ThreadShell,
} from "./threads";
import {
  promptHistoryEntries,
  promptLengthError,
  resolveDispatchMode,
  stepPromptHistory,
} from "./composer";
import {
  imageSource,
  promptImages,
  releaseImages,
} from "./promptImages";
import type { ComposerImage } from "./promptImages";
import {
  MAX_DRAFT_ATTACHMENT_BYTES,
  promptFiles,
} from "./promptFiles";
import type { ComposerFile } from "./promptFiles";
import {
  editQueued,
  followUpRows,
  pendingSteerRows,
  promoteQueued,
  requeueAfterEdit,
  withoutQueued,
} from "./composerQueue";
import type { QueuedPrompt, QueueRewrite } from "./composerQueue";
import { branchNameFromPrompt, resolvePreviousWorktreeSeed } from "./workspace";
import type { EnvMode } from "./workspace";
import { allShells, now } from "./model/clock";
import { commandsForThread, connectionError, reportFailure } from "./model/errors";
import { settingsOpen } from "./model/settings";
import {
  composerDrafts,
  composerSessionKey,
  composerStillOwns,
  composerView,
  currentComposerRevision,
  DRAFT_KEY,
  draft,
  draftFiles,
  draftFileError,
  draftImageError,
  draftImages,
  draftTerminalContexts,
  draftTerminalContextText,
  editingQueueRow,
  emptyTerminalDraft,
  focusComposerRequest,
  historyIndex,
  loadComposerDraft,
  saveComposerDraft,
  setTerminalDraft,
  terminalDraftKey,
  transcriptFollowRequest,
  updateStoredComposerDraft,
  changeComposerDraft,
} from "./model/composerDrafts";
import { dropDraftFiles, dropDraftImages } from "./model/attachments";
import { backgroundJobsFor } from "./model/backgroundJobs";
import { pendingDialogFor, submitDialogAnswer } from "./model/dialogs";

export { allShells, hasLiveTiming, now, relativeTime, startClockTicker } from "./model/clock";
export {
  activeShelfOpen,
  archivedShelfOpen,
  BAR_HEIGHT,
  barHeight,
  CONTENT_MAX_WIDTH,
  DETAILS_WIDTH,
  detailsOpen,
  EDITOR_LINE_HEIGHT,
  GUTTER,
  LANE_MIN_INSET,
  MAX_EDITOR_HEIGHT,
  MIN_EDITOR_HEIGHT,
  modelControl,
  modelControlHover,
  modelControlView,
  pinnedShelfOpen,
  projectFilterControl,
  projectFilterControlView,
  setModelControl,
  setProjectFilterControl,
  settledShelfOpen,
  SHELF_ROWS_MAX,
  SHELF_ROWS_MIN,
  sidebarBrandWidth,
  sidebarHeight,
  sidebarMaxWidth,
  sidebarMinWidth,
  sidebarOpen,
  sidebarWidth,
  titleHover,
  toggleDetails,
  toggleSidebar,
  workingShelfUserClosed,
} from "./model/desktopChrome";
export { commandsForThread, connectionError, reportFailure } from "./model/errors";
export {
  beginSettingsRead,
  clearAgentBinaryPath,
  invalidateSettingsReads,
  openSettings,
  refreshSettingsAgents,
  saveAgentBinaryPath,
  settingsOpen,
  settingsReadIsCurrent,
  toggleAgentEnabled,
} from "./model/settings";
import { setOnAgentSettingsMutated } from "./model/settings";
export {
  addDraftTerminalContext,
  changeComposerDraft,
  draft,
  draftFileError,
  draftFiles,
  draftImageError,
  draftImages,
  draftTerminalContexts,
  draftTerminalContextText,
  composerNotice,
  editingQueueRow,
  focusComposerRequest,
  historyIndex,
  nextDraftFileId,
  nextDraftImageId,
  removeDraftTerminalContext,
  sidebarDraftText,
  transcriptFollowRequest,
} from "./model/composerDrafts";
export {
  admitDraftFiles,
  admitDraftImages,
  admitDroppedAttachments,
  dropDraftFiles,
  dropDraftImages,
  pickDraftAttachments,
  pickDraftImages,
  removeDraftFile,
  removeDraftImage,
} from "./model/attachments";
export type { DroppedAttachments } from "./model/attachments";
export {
  expandedJob,
  jobInputs,
  jobLogBusy,
  jobLogs,
  killBackgroundJob,
  sendJobInput,
  setJobInput,
  toggleJobLog,
} from "./model/backgroundJobs";
export {
  dialogAnswer,
  dialogAnswerFor,
  dialogAskAnswers,
  dialogBusy,
  setDialogAskAnswer,
} from "./model/dialogs";
export type { DialogAskDraft } from "./model/dialogs";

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
/** A native startup failure is independent of command errors. Opening settings
 * must not overwrite its cause, and only a new startup attempt clears it. */
export const startupFailure = signal<StartupProblem | null>(null);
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
  return status === "preparing" || status === "starting" || status === "queued" ? status : null;
});
export const submissionLocked = computed(() => submissionTransportPending() || submissionPreparation() !== null);
export function threadSubmissionPreparing(id: string): boolean {
  const status = projectedShell(id)?.activityRunStatus;
  return status === "preparing" || status === "starting" || status === "queued"
    || (activeThreadId() === id && submissionTransportPending());
}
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
/** The model picker, open or not. */
export const modelMenuOpen = signal(false);
/* The model and level a previous window picked last, read once per launch: a
 * session that starts before it lands uses Pi's defaults. */
void readStoredPreference(LOCAL_ENVIRONMENT);
void readStoredFavorites();
/** A title edit belongs to one row and surface; sidebar edits never change the route. */
export const renaming = signal<{ id: string; title: string; surface: "header" | "sidebar" } | null>(null);
export const pendingThreadActions = signal<string[]>([]);
/** The thread whose deletion this window is asking about, by its id: the dialog
 * reads the row from the projection rather than holding a copy of it, so what it
 * names is what the sidebar shows at the moment the question is asked. */
export const deletingThread = signal<string | null>(null);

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
  sendFlight.land();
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
  draftAgentPreset.set(null);
  clearAgentPresets();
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
  sendFlight.land();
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
    sendFlight.landForThreadSwitch(id);
  }
  if (environment !== null) draftEnvironment.set(environment);
  const daemon = environment === null ? null : commandsForEnvironment(environment);
  setActiveThread(id);
  if (leaving !== id || environment !== previousEnvironment) loadComposerDraft();
  // The person is looking at the thread, so its banner has nothing left to say.
  if (environment !== null) dismissThreadNotification(environment, id);

  /* Already reading this thread on this daemon. Check before tearing down
   * thinking levels, inline rename, or open pickers so clicking the active
   * thread or surviving a background reconnect does not destroy live UI state. */
  if (
    leaving === id &&
    environment === previousEnvironment &&
    (daemon === null || threadSubscription.heldBy(daemon))
  ) {
    return;
  }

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
  sendFlight.land();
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
  /** Incremented whenever an environment connects, reconnects, or replaces its
   * store so a quick drop-and-reconnect never reuses a stale scope generation. */
  connectionEpoch: number;
};

const catalogConnectionEpoch = signal<Record<EnvironmentId, number>>({});

function bumpCatalogConnectionEpoch(environmentId: EnvironmentId): void {
  catalogConnectionEpoch.update((current) => ({
    ...current,
    [environmentId]: (current[environmentId] ?? 0) + 1,
  }));
}

function sameCatalogScope(
  previous: ModelCatalogScope | null,
  next: ModelCatalogScope | null,
): boolean {
  if (previous === next) return true;
  if (previous === null || next === null) return false;
  return (
    previous.key === next.key &&
    previous.daemon === next.daemon &&
    previous.environment === next.environment &&
    previous.agent === next.agent &&
    previous.threadId === next.threadId &&
    previous.workspace === next.workspace &&
    previous.connectionEpoch === next.connectionEpoch
  );
}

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
      connectionEpoch: catalogConnectionEpoch()[shell.environmentId] ?? 0,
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
    connectionEpoch: catalogConnectionEpoch()[environment] ?? 0,
  };
}, { equals: sameCatalogScope });

/** The catalogs already read for the scope on screen, and the reads still in
 * flight. Keeping these per agent means a draft can warm its remembered agent
 * without making the other four contend with the prompt that creates its thread,
 * while the picker still fills the rest when it is opened. */
let catalogScopeKey: string | null = null;
let catalogScopeDaemon: DaemonCommands | null = null;
let catalogScopeConnectionEpoch = -1;
/** The machine whose answers the rows are. It survives leaving the scope: a composer
 * that comes back on another machine has to know whose rows it is still showing, and
 * between the two there may be a moment with no scope at all — the machine is still
 * connecting, or it is down. */
let catalogEnvironment: EnvironmentId | null = null;
let catalogScopeGeneration = 0;
const catalogLoaded = new Set<AgentKind>();
/** Agents already probed automatically in this scope, so a background effect
 * never spins into a retry storm when an agent reports a problem or empty list;
 * opening the picker or choosing its rail explicitly retries any unloaded agent. */
const catalogPrefetched = new Set<AgentKind>();
const catalogInFlight = new Map<AgentKind, Promise<boolean>>();
const catalogCachesRead = new Set<AgentKind>();
let catalogLevelsLoaded = false;
let catalogLevelsPrefetched = false;
let catalogLevelsInFlight: Promise<boolean> | null = null;

function catalogScopeIsCurrent(scope: ModelCatalogScope, generation: number): boolean {
  const current = untracked(modelCatalogScope);
  return (
    generation === catalogScopeGeneration &&
    current !== null &&
    current.key === scope.key &&
    current.daemon === scope.daemon &&
    current.connectionEpoch === scope.connectionEpoch
  );
}

function enterCatalogScope(scope: ModelCatalogScope): number {
  /* An agent is configured on a machine, so a switch from one machine to another is
   * not the same screen reading a little later: it is a different set of agents,
   * with other models installed. The rows of the machine that was on screen, and
   * its agents' problems, are not a head start there. */
  const otherMachine = catalogEnvironment !== null && catalogEnvironment !== scope.environment;
  if (
    catalogScopeKey !== scope.key ||
    catalogScopeDaemon !== scope.daemon ||
    catalogScopeConnectionEpoch !== scope.connectionEpoch
  ) {
    catalogScopeKey = scope.key;
    catalogScopeDaemon = scope.daemon;
    catalogScopeConnectionEpoch = scope.connectionEpoch;
    catalogEnvironment = scope.environment;
    ++catalogScopeGeneration;
    catalogLoaded.clear();
    catalogPrefetched.clear();
    catalogInFlight.clear();
    catalogCachesRead.clear();
    catalogLevelsLoaded = false;
    catalogLevelsPrefetched = false;
    catalogLevelsInFlight = null;
    /* The rows stay as a head start within one machine; only their loading state
     * belongs to the old screen. Another machine's rows go. */
    if (otherMachine) resetCatalogs();
    clearCatalogFetching();
  }
  return catalogScopeGeneration;
}

export function leaveCatalogScope(): void {
  if (catalogScopeKey === null) return;
  catalogScopeKey = null;
  catalogScopeDaemon = null;
  catalogScopeConnectionEpoch = -1;
  ++catalogScopeGeneration;
  catalogLoaded.clear();
  catalogPrefetched.clear();
  catalogInFlight.clear();
  catalogCachesRead.clear();
  catalogLevelsLoaded = false;
  catalogLevelsPrefetched = false;
  catalogLevelsInFlight = null;
  clearCatalogFetching();
}

/** Per-agent invalidation epoch so `invalidateAgentCatalog` discards any
 * in-flight probe against an old binary path or enabled state. */
const catalogAgentEpoch = new Map<AgentKind, number>();

/** Reads one agent's live catalog, joining a read already in flight for the same
 * scope. A non-empty catalog answered once per scope is not asked again; a
 * failure or empty answer leaves it eligible for an explicit picker open or
 * rail switch without looping automatic background prefetches. */
function loadCatalogAgent(
  scope: ModelCatalogScope,
  generation: number,
  agent: AgentKind,
  explicit = false,
): Promise<boolean> {
  const pending = catalogInFlight.get(agent);
  if (pending !== undefined) return pending;
  if (catalogLoaded.has(agent)) return Promise.resolve(true);
  if (!explicit && catalogPrefetched.has(agent)) return Promise.resolve(false);
  catalogPrefetched.add(agent);

  const agentEpoch = catalogAgentEpoch.get(agent) ?? 0;
  setCatalogFetching(agent, true);
  const request = scope.threadId === null
    ? scope.daemon.catalog(agent, scope.workspace)
    : scope.daemon.availableModels(scope.threadId);
  let loading: Promise<boolean>;
  loading = request
    .then((answer) => {
      if (!catalogScopeIsCurrent(scope, generation) || (catalogAgentEpoch.get(agent) ?? 0) !== agentEpoch) {
        return false;
      }
      noteAvailableModels(agent, answer.data);
      syncRememberedModel(scope.environment, agent);
      focusModel(scope.threadId === null ? preferredModel(scope.environment) : currentShell()?.model ?? null);
      /* An agent that answered with a problem — or transiently returned no
       * models — is not marked loaded so the next picker open or rail switch
       * retries it instead of keeping an empty list for the rest of the scope. */
      if (catalogProblem(agent) !== null || catalogModels(agent).length === 0) return false;
      catalogLoaded.add(agent);
      return true;
    })
    .catch((error: unknown) => {
      if (catalogScopeIsCurrent(scope, generation) && (catalogAgentEpoch.get(agent) ?? 0) === agentEpoch) {
        setCatalogFetching(agent, false);
        reportFailure("pi.availableModels", error);
      }
      return false;
    })
    .finally(() => {
      if (catalogInFlight.get(agent) === loading) {
        catalogInFlight.delete(agent);
        if (generation === catalogScopeGeneration && (catalogAgentEpoch.get(agent) ?? 0) === agentEpoch) {
          setCatalogFetching(agent, false);
        }
      }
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
  explicit = false,
): Promise<boolean> {
  if (catalogLevelsLoaded) return Promise.resolve(true);
  if (catalogLevelsInFlight !== null) return catalogLevelsInFlight;
  if (!explicit && catalogLevelsPrefetched) return Promise.resolve(false);
  catalogLevelsPrefetched = true;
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

/** Reads the daemon's multi-agent settings snapshot so pickers and draft
 * preferences know which agents are enabled on `environmentId`. Older daemons
 * without `environment.agents` are ignored so every agent stays available. */
export function refreshAgentSettings(environmentId: EnvironmentId): Promise<void> {
  const daemon = commandsForEnvironment(environmentId);
  if (daemon === null || !environmentReady(environmentId)) return Promise.resolve();
  if (!daemon.supportsAgentSettings()) return Promise.resolve();
  return daemon
    .agentSettings()
    .then((snapshot) => {
      noteAgentSettings(environmentId, snapshot);
    })
    .catch(() => {
      /* Older remote daemons without `environment.agents` keep all agents enabled. */
    });
}

/** Drops one agent's cached model catalog after its enabled flag or binary path
 * changed in Settings so the next picker open probes the updated executable. */
export function invalidateAgentCatalog(environmentId: EnvironmentId, agent: AgentKind): void {
  if (catalogEnvironment !== environmentId) return;
  catalogAgentEpoch.set(agent, (catalogAgentEpoch.get(agent) ?? 0) + 1);
  catalogLoaded.delete(agent);
  catalogPrefetched.delete(agent);
  catalogInFlight.delete(agent);
  catalogCachesRead.delete(agent);
  clearAgentCatalog(agent);
}

/** The cache is a head start, not an answer: it fills the rail while the live read
 * is on its way and never empties rows the daemon already kept. */
function readAgentCatalogCache(
  scope: ModelCatalogScope,
  generation: number,
  agent: AgentKind,
): void {
  if (catalogCachesRead.has(agent) || catalogLoaded.has(agent)) return;
  catalogCachesRead.add(agent);
  void scope.daemon
    .cachedCatalog(agent)
    .then((answer) => {
      if (!catalogScopeIsCurrent(scope, generation) || catalogLoaded.has(agent)) return;
      noteCachedModels(agent, answer.data);
      syncRememberedModel(scope.environment, agent);
      focusModel(scope.threadId === null ? preferredModel(scope.environment) : currentShell()?.model ?? null);
    })
    /* A cache that cannot answer is not a failure to report: the live read is
     * the one whose refusal the picker shows. */
    .catch(() => {});
}

function readDraftCatalogCaches(scope: ModelCatalogScope, generation: number): void {
  for (const agent of enabledAgentKinds(scope.environment)) {
    readAgentCatalogCache(scope, generation, agent);
  }
}

function warmThreadCatalog(
  scope: ModelCatalogScope,
  generation: number,
  explicit = false,
): Promise<void> {
  const agent = scope.agent;
  if (agent === null) return Promise.resolve();
  readAgentCatalogCache(scope, generation, agent);
  return Promise.all([
    loadCatalogAgent(scope, generation, agent, explicit),
    loadThreadThinkingLevels(scope, generation, explicit),
  ]).then(() => undefined);
}

function warmDraftAgent(
  scope: ModelCatalogScope,
  generation: number,
  explicit = false,
): Promise<void> {
  readDraftCatalogCaches(scope, generation);
  const agent = preferredAgent(scope.environment);
  if (!isAgentEnabled(scope.environment, agent)) return Promise.resolve();
  return loadCatalogAgent(scope, generation, agent, explicit).then(() => undefined);
}

function warmDraftAgents(
  scope: ModelCatalogScope,
  generation: number,
  explicit = false,
): Promise<void> {
  readDraftCatalogCaches(scope, generation);
  return Promise.all(
    enabledAgentKinds(scope.environment).map((agent) => loadCatalogAgent(scope, generation, agent, explicit)),
  ).then(() => undefined);
}

let catalogObserveSeq = 0;

/** Tracks the reactive inputs that decide which catalog scope is on screen and
 * schedules the prefetch in a microtask so signal writes (`fetching`, `catalogs`)
 * never execute synchronously inside a reactive `effect`. */
export function observeModelCatalog(active = true): void {
  const seq = ++catalogObserveSeq;
  if (!active) {
    queueMicrotask(() => {
      if (seq === catalogObserveSeq) leaveCatalogScope();
    });
    return;
  }
  const scope = modelCatalogScope();
  if (scope !== null && scope.threadId === null) {
    enabledAgentKinds(scope.environment);
    preferredAgent(scope.environment);
  }
  queueMicrotask(() => {
    if (seq === catalogObserveSeq) void prefetchModelCatalog();
  });
}

/** Reads what the composer will need before the picker opens. A thread's own
 * agent is warmed with its session's levels. A draft reads every agent's cache and
 * the remembered agent's live catalog: the other live reads wait for the picker,
 * unless the picker is already open (e.g. a reconnect or project resolution landed
 * while the user was looking at it). */
export function prefetchModelCatalog(): Promise<void> {
  const scope = untracked(modelCatalogScope);
  if (scope === null) {
    leaveCatalogScope();
    return Promise.resolve();
  }
  const generation = enterCatalogScope(scope);
  const pickerOpen = untracked(modelMenuOpen);
  return scope.threadId === null
    ? (pickerOpen
        ? warmDraftAgents(scope, generation, true)
        : warmDraftAgent(scope, generation, false))
    : warmThreadCatalog(scope, generation, pickerOpen);
}

/** Opening the picker asks for every agent's live catalog on a draft. A scope
 * that was already warmed only fills the agents that have not succeeded with
 * models yet. */
export function prefetchModelCatalogForPicker(): Promise<void> {
  const scope = untracked(modelCatalogScope);
  if (scope === null) {
    leaveCatalogScope();
    return Promise.resolve();
  }
  const generation = enterCatalogScope(scope);
  return scope.threadId === null
    ? warmDraftAgents(scope, generation, true)
    : warmThreadCatalog(scope, generation, true);
}

/** Ensures one agent's catalog is loaded (or retried if a previous read failed
 * or returned empty) when the user selects its rail inside the picker. */
export function ensureCatalogAgent(agent: AgentKind): Promise<void> {
  const scope = untracked(modelCatalogScope);
  if (scope === null) return Promise.resolve();
  const generation = enterCatalogScope(scope);
  if (scope.threadId !== null && scope.agent !== agent) return Promise.resolve();
  if (scope.threadId === null && !isAgentEnabled(scope.environment, agent)) return Promise.resolve();
  readAgentCatalogCache(scope, generation, agent);
  return loadCatalogAgent(scope, generation, agent, true).then(() => undefined);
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
  if (sidebarPanel() !== null) return;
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
    /* A harness draft can be composed from one of its presets; a Pi draft has no
     * composition, so what an earlier pick left is dropped. A harness pick also
     * asks the host for its compositions: the picker may have opened on a Pi
     * draft, before any harness roster existed. */
    if (model.agent === "dsh") {
      refreshAgentPresets();
    } else {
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

const threadThinkingPicks = new Map<string, number>();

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
  const pick = (threadThinkingPicks.get(id) ?? 0) + 1;
  threadThinkingPicks.set(id, pick);
  void daemon
    .setThinkingLevel(id, level)
    .then(() => {
      if (threadThinkingPicks.get(id) !== pick) return;
      /* The level is the user's choice for the sessions that follow on this
       * machine too, not only this thread's. */
      rememberThinkingLevel(environment, level);
    })
    .then(() => (threadThinkingPicks.get(id) === pick ? daemon.refreshState(id) : null))
    .catch((error: unknown) => {
      if (activeThreadId() === id && threadThinkingPicks.get(id) === pick) {
        reportFailure("pi.setThinkingLevel", error);
      }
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

/** The thread's own thinking level, or the remembered choice for a draft. */
export function composerThinkingLevel(): string | null {
  const shell = currentShell();
  if (shell !== null) return shell.thinkingLevel;
  return activeThreadId() === null ? preferredThinkingLevel(activeEnvironmentId()) : null;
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
    const canFly = attached.length === 0 && attachedFiles.length === 0 && contexts.length === 0;
    if (mode === "send" && (attempt.originThread !== null || attempt.input.owns(composerView()))) {
      const echoId = `local-submission:${attempt.token}`;
      const existingIds = attempt.originThread === null
        ? []
        : projectedMessages(attempt.originThread).map((message) => message.id);
      if (canFly) {
        const from = await captureComposerOrigin();
        if (from !== null) {
          sendFlight.prepare({
            token: attempt.token,
            key: echoId,
            text: prompt,
            from,
            threadId: attempt.originThread,
            excludeKeys: existingIds,
          });
        }
      }
      submissionEchoes.update((echoes) => [...echoes, {
        id: echoId,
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
      const existingSteers = mode === "steer"
        ? [
            ...projectedMessages(id).map((message) => message.id),
            ...pendingSteers().map((steer) => `pending:${steer.id}`),
          ]
        : [];
      if (mode === "steer" && canFly) {
        const from = await captureComposerOrigin();
        if (from !== null) {
          sendFlight.prepare({
            token: attempt.token,
            text: prompt,
            from,
            threadId: id,
            excludeKeys: existingSteers,
          });
        }
      }
      try {
        if (mode === "steer") await attempt.daemon.steer(id, attempt.payload.text, attached, attachedFiles);
        else await attempt.daemon.followUp(id, attempt.payload.text, attached, attachedFiles);
        const origin = composerOriginSnapshot();
        batch(() => {
          if (clearAcceptedInput(attempt)) {
            if (mode === "steer") sendFlight.launch(attempt.token, origin);
          } else {
            sendFlight.cancelByToken(attempt.token);
          }
        });
      } catch (error: unknown) {
        sendFlight.cancelByToken(attempt.token);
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
    revision: currentComposerRevision(),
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
  const preset = draftAgentPreset();
  const payload: SubmitInput = id === null ? {
    title: shorten(prompt), agent: preferredAgent(environment), text: prompt,
    ...(wantsWorktree ? {} : { workspace: projectDirectory() }),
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
  const origin = composerOriginSnapshot();
  batch(() => {
    sendFlight.alias(attempt.token, accepted.messageId, accepted.threadId);
    submissionEchoes.update((echoes) => echoes.map((echo) => echo.token === attempt.token
      ? { ...echo, threadId: accepted.threadId, runId: accepted.runId, acceptedMessageId: accepted.messageId }
      : echo));
    if (!clearAcceptedInput(attempt)) {
      sendFlight.cancelByToken(attempt.token);
      return;
    }
    connectionError.set("");
    if (attempt.originThread === null) {
      openThread(accepted.threadId, attempt.environment);
      attempt.input.moveTo(composerView());
    }
    sendFlight.launch(attempt.token, origin);
    submissionTransport.set({
      token: attempt.token,
      view: composerView(),
      accepted,
      originThread: attempt.originThread,
      environment: attempt.environment,
    });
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
      sendFlight.cancelByToken(attempt.token);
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
  if (attempt.accepted === null) sendFlight.cancelByToken(attempt.token);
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
  const request = ++agentPresetsRequest;
  void daemon
    .setAgentPreset(id, preset)
    .then(() => (request === agentPresetsRequest && activeThreadId() === id ? daemon.availableAgentPresets(id) : null))
    .then((answer) => {
      if (answer !== null && request === agentPresetsRequest && activeThreadId() === id) {
        noteAgentPresets(answer.data);
      }
    })
    .catch((error: unknown) => {
      if (request === agentPresetsRequest && activeThreadId() === id) {
        reportFailure("pi.setAgentPreset", error);
      }
    });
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

/** The background work the thread on screen is running now, newest first: the
 * jobs still doing something. */
export function backgroundJobs(): ReturnType<typeof projectedJobs> {
  return backgroundJobsFor(threadLoading());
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

/** Cancel the edit: the text goes back into the queue it came from.
 *
 * Wait for the daemon to accept the rewritten queue before clearing the composer,
 * matching `beginQueueEdit`, so a conflict or dropped socket never loses the
 * text being edited. */
export function cancelQueueEdit() {
  const row = editingQueueRow();
  if (row === null) return;
  const text = draft().trim();
  rewriteQueue(requeueAfterEdit(queue(), row, text === "" ? row.text : text), (owner) => {
    if (!composerStillOwns(owner.threadId, owner.view)) {
      updateStoredComposerDraft(owner.key, (record) => {
        releaseImages(record.images);
        record.images = [];
        record.files = [];
        record.text = "";
        record.imageError = null;
        record.fileError = null;
        record.historyIndex = null;
        record.editingQueueRow = null;
      });
      return;
    }
    editingQueueRow.set(null);
    changeComposerDraft("");
    dropDraftImages(draftImages());
    dropDraftFiles(draftFiles());
  });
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

/** The question the thread on screen is blocked on, `null` when it is not blocked. */
export const pendingDialog = computed(() => pendingDialogFor(threadLoading()));

/** Answers the question Pi is blocked on, and lets the runtime row say it is gone. */
export function answerDialog(answer: { cancelled?: boolean; confirmed?: boolean; value?: string; answers?: { id: string; answer: string }[] }) {
  submitDialogAnswer(threadLoading(), answer);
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
    if (localDaemon) {
      draftEnvironment.set(LOCAL_ENVIRONMENT);
    } else {
      const remaining = environmentSessions();
      const fallback = remaining.find((session) => session.status === "live")?.id ?? remaining[0]?.id ?? "";
      draftEnvironment.set(fallback);
    }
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
  setOnAgentSettingsMutated((environmentId, agent) => {
    invalidateAgentCatalog(environmentId, agent);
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
      if (state !== "live" && catalogEnvironment === environmentId) {
        leaveCatalogScope();
      }
      if (environmentId === LOCAL_ENVIRONMENT) {
        if (state === "down") {
          startupFailure.set(startupProblem({ message: detail }, stateDirectory()));
          return;
        }
        if (state === "live") startupFailure.set(null);
      }
      if (state === "live") {
        bumpCatalogConnectionEpoch(environmentId);
        // A device with no environment of its own starts its next thread on the
        // first machine that answers.
        if (draftEnvironment() === "" || environmentSession(draftEnvironment()) === null) {
          draftEnvironment.set(environmentId);
        }
        void refreshProjects(environmentId).catch((error: unknown) => reportFailure("projects.list", error));
        void refreshAgentSettings(environmentId);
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
      clearAgentSettings(environmentId);
      if (catalogEnvironment === environmentId) {
        leaveCatalogScope();
        resetCatalogs();
      }
      bumpCatalogConnectionEpoch(environmentId);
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
