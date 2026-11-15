import { cleanup, Clipboard, computed, createAnimatedValue, createMotion, Easing, effect, Image, keymap, LayoutAnimation, List, localeSettings, mount, Picker, signal, Scroll, Text, View, windowSize } from "nsh";
import type { ImageAsset, JSX, ListRef, PressEvent, ScrollRef, ViewRef } from "nsh";
import { Dialog, HoverCard, Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { currentWindow, isAvailable, Menu, titleBar } from "nsh/desktop";
import type { MenuItem } from "nsh/desktop";
import { Bootstrap } from "nexo/native";
import { DaemonCommands, DaemonFailure } from "./src/daemonCommands";
import type { HarnessCredential } from "./src/daemonCommands";
import { DEFAULT_PROJECT_ID } from "./src/protocol";
import type { AgentKind, Project, PromptImage } from "./src/protocol";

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
  projectedJobs,
  projectedUsage,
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
import { agentMark } from "./src/agents";
import {
  clearCommands,
  commandQuery,
  completedDraft,
  availableCommands,
  filterCommands,
  noteCommands,
} from "./src/composerCommands";
import { SidebarProjectPanel } from "./src/sidebarProjectPanel";
import { setLocale, t } from "nsh/i18n";
import { restoreThemeAppearance, palette, withAlpha } from "./src/theme";
import { appLanguage, restoreAppLanguage } from "./src/i18n";
import { ModelEffort, ModelPicker, beginModelPicker, focusModel } from "./src/modelPicker";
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
  preferredAgent,
  preferredModel,
  preferredThinkingLevel,
  readStoredPreference,
  rememberAgent,
  rememberModel,
  rememberThinkingLevel,
} from "./src/sessionPreference";
import { activeThreadId, hasRunInFlight, setActiveThread, sidebarRunStatus } from "./src/threads";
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

/** The app draws its own title bar, so the system's bar goes away; the window
 * controls stay in the area `titleBar()` reports. T3 Code's `--workspace-topbar-
 * height` is 52pt, and its sidebar header and chat header share it. macOS answers
 * a request above 44pt with its regular chrome — 66pt tall, 40pt for a shorter
 * one — so 52 is not a height this window can have; the bars take what AppKit
 * actually gives them, from one constant, which keeps them on the same line. */
const BAR_HEIGHT = 66;
/** The bar's height at the platform's actual value, which the window's request for
 * a bar of `BAR_HEIGHT` can round. */
const barHeight = () => titleBar().height || BAR_HEIGHT;
/** T3 Code's `--workspace-gutter` at `sm` and up: 1.25rem, the header's padding. */
const GUTTER = 20;
/** T3 Code's `--thread-details-panel-width`: 17.5rem. */
const DETAILS_WIDTH = 280;

/* The environments. Each one runs its own daemon, so there is one socket and one
 * shell subscription per environment, and a row says which daemon owns it. The
 * daemon owns the Pi processes: a thread's process starts where its row says it
 * runs, and the GUI never talks to Pi itself. */
const bootstrap = new Bootstrap();
/** The state directory this window's local daemon uses, for failure details. */
const stateDirectory = signal("");
/** The environment the next new thread starts in when it has no project. T3 Code's
 * composer "Run on"; opening a thread points it at that thread's environment. */
const draftEnvironment = signal<EnvironmentId>(LOCAL_ENVIRONMENT);
/** A thread a notification asked for before the window could show it. A press can
 * open the app, and the thread's daemon takes a moment to answer; this is the one
 * thing kept across that gap. */
const requestedThread = signal<{ environmentId: EnvironmentId; threadId: string } | null>(null);
/** The environment whose rows this window is looking at. A thread's environment
 * wins; with no thread, the draft's does. */
const activeEnvironmentId = computed<EnvironmentId>(() => {
  const id = activeThreadId();
  if (id !== null) {
    const shell = projectedShell(id);
    if (shell !== null) return shell.environmentId;
  }
  return draftEnvironment();
});
/** The directory that environment's daemon works in. A local daemon reports the
 * checkout it was started in; a remote one reports its own home. */
const homeDirectory = computed(() => environmentSession(activeEnvironmentId())?.workingDirectory ?? "");
/** The selected environment's connection, mapped to what the UI says. `live` is
 * the only state where a prompt can go out for that environment. */
const connection = computed(() => {
  const session = environmentSession(activeEnvironmentId());
  if (session === undefined || session === null) return "disconnected";
  if (session.status === "live") return "ready";
  if (session.status === "down") return "disconnected";
  return "starting";
});
/** One command failure, shown until the next action clears it. It is the window's
 * own error, unlike an environment's connection error, which belongs to the row. */
const connectionError = signal("");
/** A native startup failure is independent of command errors. Opening settings
 * must not overwrite its cause, and only a new startup attempt clears it. */
const startupFailure = signal<StartupProblem | null>(null);
/** Ticks so the working-exit grace and the row timestamps stay current. */
const now = signal(Date.now());
const draft = signal("");
/** Images pasted or picked into the draft. They travel with its text: a send takes
 * both, and an image that cannot go says why in `draftImageError` instead of
 * disappearing. */
const draftImages = signal<ComposerImage[]>([]);
/** The last image a paste refused, and why. Cleared by the next paste or removal. */
const draftImageError = signal<string | null>(null);
/** Names one draft image. The ids only have to tell one from another while the
 * draft holds them; the daemon mints nothing for an attachment. */
let nextDraftImageId = 0;
/** Whether the thread on screen has a run going. Read from the daemon's row — the
 * run's status is what says so, including the `queued` stretch between a send and
 * Pi's `agent_start` — so there is no second, optimistic copy of it here. */
const busy = computed(() => {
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
const runInFlight = computed(() => {
  const id = activeThreadId();
  const shell = id === null ? null : projectedShell(id);
  return shell !== null && hasRunInFlight(shell);
});
/** ⌘/Ctrl held on the primary button, which flips steer and queue as T3 Code's does. */
const alternateModifier = signal(false);
/** Which recalled prompt the draft holds (null: the draft is the user's own). */
const historyIndex = signal<number | null>(null);
/** The thread on screen's queue, as the daemon mirrors it. Pi reports both queues
 * in full, so the newest one is the whole answer; the ids it carries are what
 * "Send now" addresses a row by. */
const queue = computed(() => {
  const id = activeThreadId();
  return id === null ? [] : projectedQueue(id);
});
/** The prompts Pi holds for the running turn: already the user's words, so the
 * transcript draws them where they were said. */
const pendingSteers = computed(() => pendingSteerRows(queue()));
/** The queue card's rows: the prompts that wait for the whole turn, which is what
 * keeps them out of the transcript until they run. */
const queuedFollowUps = computed(() => followUpRows(queue()));
/** A queued prompt whose text is sitting in the composer to be rewritten. */
const editingQueueRow = signal<QueuedPrompt | null>(null);
/** A queue change is in flight. The daemon answers a replacement with the queue it
 * ended up holding, so this only stops two edits being sent at once; the mirror
 * itself is the daemon's, not something this window waits to agree with. */
const queueBusy = signal(false);
/** T3 Code collapses a long queue to two rows until you open it. */
const queueExpanded = signal(false);
const search = signal("");
/** Where the next thread runs, as T3 Code's composer choice: the project's own
 * checkout, or a new managed worktree. A thread already in a worktree is locked. */
const draftEnvMode = signal<EnvMode>("local");
const isGitRepo = signal(false);
const repoRoot = signal("");
const repoBranch = signal<string | null>(null);
const knownBranches = signal<string[]>([]);
/** Start a new checkout from the base branch's remote tip, T3 Code's default. The
 * choice is this window's; it travels to the daemon as `startFromOrigin`. */
const startFromOrigin = signal(true);
const workspaceMenuOpen = signal(false);
/** The worktree setup the thread on screen has in flight, from its row. `null` is
 * the daemon's answer that the thread never asked for a checkout. */
const setup = computed(() => {
  const id = activeThreadId();
  return id === null ? null : projectedSetup(id);
});
/** Which of the sidebar's project pickers this window has open: the scope panel
 * against the filter control, or one of the two centered palettes. */
type SidebarPicker = "filter" | "add" | "new";
const sidebarPanel = signal<SidebarPicker | null>(null);
const projectScope = signal<string[]>([]);
/** The environment a project is being added to. The dialog's own choice; adding a
 * project never moves the app to another environment. */
const addProjectEnvironment = signal<EnvironmentId>(LOCAL_ENVIRONMENT);
const projectActionBusy = signal(false);
const projectActionError = signal("");
let projectFilterControl: ViewRef | null = null;
/** The model picker, open or not. T3 Code's popover is placed against the
 * composer's own control, which hands over its view as its ref. The ref is a
 * plain variable, not a signal: it arrives during layout, and setting a signal
 * then would re-render the view that carries it. */
const modelMenuOpen = signal(false);
let modelControl: ViewRef | null = null;
/** The composer's permission chip, which its selector is placed against while it
 * is on screen (T3 Code's `ComposerFooterModeControls`). */
let permissionControl: ViewRef | null = null;
/** Whether the pointer is over the model control. T3 Code brightens the trigger's
 * effort word with the trigger itself (`group-hover/model-trigger:text-foreground`),
 * and nsh's native hover style reaches one view, not its children, so the trigger
 * reports the pointer and the word follows it. */
const modelControlHover = signal(false);
/** Whether the settings dialog is open. What the dialog *shows* lives with it
 * (`src/settingsDialog.tsx`): a dialog's content is its own reactive root, so a
 * value handed to it as a prop would be the one it opened with. */
const settingsOpen = signal(false);
let transcriptList: ListRef | null = null;
const sidebarOpen = signal(true);
/** The width the user drags the sidebar to, and the widest this window can give it:
 * T3 Code's `sidebarWidth` and `resolveThreadSidebarMaximumWidth`, read again as the
 * window is resized. The panel keeps wanting this width while a narrow window makes
 * it shrink, and takes it back when there is room — T3 Code's clamped CSS variable
 * does the same. */
const sidebarWidth = signal(resolveInitialSidebarWidth(null, windowSize().width));
/** T3 Code's `brandWidth`: what the sidebar's brand row needs to stay whole, read
 * off the probe the root draws. Zero until the first layout. */
const sidebarBrandWidth = signal(0);
/** An open shelf's rows scroll inside this box, so a long shelf cannot take the
 * thread list's room: the shelves share 45% of the sidebar, one shelf at most this. */
const SHELF_ROWS_MIN = 120;
const SHELF_ROWS_MAX = 320;
/** T3 Code's `sidebarMinimumWidth` and `sidebarMaximumWidth`: the floor is 13rem or
 * the brand row, whichever is wider, and the ceiling is what the window leaves the
 * chat lane over that floor. */
const sidebarMinWidth = computed(() => resolveSidebarMinimumWidth(sidebarBrandWidth()));
const sidebarMaxWidth = computed(() => resolveSidebarMaximumWidth(windowSize().width, sidebarMinWidth()));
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
/** T3 Code's thread details panel, opened from the header's panel controls. */
const detailsOpen = signal(false);
/** A title edit belongs to one row and surface; sidebar edits never change the route. */
const renaming = signal<{ id: string; title: string; surface: "header" | "sidebar" } | null>(null);
const pendingThreadActions = signal<string[]>([]);
/** T3 Code reveals the title's chevron only while the pointer is over the title. */
const titleHover = signal(false);
/** The sidebar's own height: the open shelves' shared scroll budget is a share of it. */
const sidebarHeight = signal(0);
/** T3 keeps Working and Settled as bottom shelves, collapsed until you open them. */
const workingShelfOpen = signal(false);
const settledShelfOpen = signal(false);
const archivedShelfOpen = signal(false);
/** The thread whose deletion this window is asking about, by its id: the dialog
 * reads the row from the projection rather than holding a copy of it, so what it
 * names is what the sidebar shows at the moment the question is asked. */
const deletingThread = signal<string | null>(null);
/** The transcript row under the pointer: T3 Code reveals a turn's timestamp and
 * copy button on the row's hover, and hides them again once it has left. */
const hoveredRow = signal<string | null>(null);
/** When the run the working row reports on started, from the thread's row. Null
 * when the row has no run in progress, which is what "Working…" without a duration
 * means. */
const runStartedAt = computed(() => {
  const shell = currentShell();
  const at = shell === null ? null : shell.activityRunStartedAt;
  return at === null ? null : Date.parse(at);
});
/** The turn whose prompt was just copied; its button keeps the check a moment. */
const copiedRow = signal<string | null>(null);
/** Long prompts fold to T3 Code's `max-h-44`; these ids are the ones opened again. */
const expandedPrompts = signal<string[]>([]);
/** Which closed turns have their step process opened again, keyed by the fold
 * row's id. DeepSeek Harness keeps this per Turn in its UI-state store; a turn
 * that is still running is always open and never listed here. */
const expandedTurnFolds = signal<string[]>([]);
/** And the other way: the newest closed turn's fold starts open — DSH's
 * `next-input` timing — until the next prompt closes it, or a click does. These
 * are the ones a person closed by hand before that happened. */
const collapsedTurnFolds = signal<string[]>([]);
/** Which step-process group shows its rows. DSH keeps this per group in the
 * component; here it is keyed by id, so it survives a cell being reused. */
const expandedProcessGroups = signal<string[]>([]);
/** Which tool call's card is open, and which message's thinking is. T3 Code
 * keeps both per row in its UI-state store; here they are keyed by id. */
const expandedCalls = signal<string[]>([]);
const expandedThoughts = signal<string[]>([]);

/** Open or fold one of those: the same rule for a group, a call's output and a
 * message's thinking. */
function toggleOpen(list: () => string[], write: (ids: string[]) => void, id: string): void {
  const open = list();
  write(open.includes(id) ? open.filter((item) => item !== id) : [...open, id]);
}

/** Slide the sidebar in and out, animating the frames the next commit moves. */
function toggleSidebar() {
  LayoutAnimation.configureNext({
    duration: 260,
    update: { type: "easeInEaseOut" },
    create: { type: "easeOut", property: "opacity" },
    delete: { type: "easeIn", property: "opacity" },
  });
  sidebarOpen.set(!sidebarOpen());
}

/** The same slide for the details panel. */
function toggleDetails() {
  LayoutAnimation.configureNext({
    duration: 260,
    update: { type: "easeInEaseOut" },
    create: { type: "easeOut", property: "opacity" },
    delete: { type: "easeIn", property: "opacity" },
  });
  detailsOpen.set(!detailsOpen());
}

const projectId = signal<string | null>(null);
const projectLabel = signal<string | null>(null);
/** What the headline calls the place a prompt goes when no project is open. */
const draftProjectLabel = () => projectLabel() ?? t("app.thisFolder");
/** A project plus the environment whose daemon owns it. The protocol row has no
 * environment of its own; this window knows which connection it came from. */
type ScopedProject = Project & { environmentId: EnvironmentId; daemonId: string };
function scopeProject(project: Project, environmentId: EnvironmentId): ScopedProject {
  return { ...project, id: scopedProjectId(environmentId, project.id), daemonId: project.id, environmentId };
}
const projects = signal<Record<string, ScopedProject>>({});
const projectRepositories = new ProjectRepositories();
const projectGroups = computed(() => groupProjects(Object.values(projects()), (id) => projectRepositories.key(id)));
const projectGroupByMember = computed(() => {
  const byMember = new Map<string, ReturnType<typeof projectGroups>[number]>();
  for (const group of projectGroups()) for (const member of group.members) byMember.set(member.id, group);
  return byMember;
});
const projectGroupLabels = computed(() => {
  const labels: Record<string, string> = {};
  for (const [id, group] of projectGroupByMember()) labels[id] = group.label;
  return labels;
});
const selectedGroups = computed(() => selectedProjectGroups(projectGroups(), projectScope()));
const expandedProjectScope = computed(() => expandProjectScope(projectGroups(), projectScope()));
const projectName = (id: string) => projectGroupByMember().get(id)?.label ?? projects()[id]?.label ?? (id === projectId() ? draftProjectLabel() : id);
const environmentLabel = (id: EnvironmentId) => id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : (environmentSession(id)?.label ?? id);
const sidebarEnvironmentLabels = computed(() => Object.fromEntries(environmentSessions().map((session) => [session.id, session.id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : session.label])));
const projectTitle = (id: string) => {
  const project = projects()[id];
  if (project === undefined) return id === projectId() ? draftProjectLabel() : id;
  return project.environmentId === LOCAL_ENVIRONMENT
    ? project.label
    : `${project.label} · ${project.environmentId}`;
};
/** The environment that owns a project, `null` while its row has not arrived. */
const projectEnvironment = (id: string | null | undefined): EnvironmentId | null =>
  id === null || id === undefined ? null : (projects()[id]?.environmentId ?? null);
/** The commands for a thread, chosen by the daemon that owns its row. */
function commandsForThread(id: string | null): DaemonCommands | null {
  if (id === null) return null;
  const shell = projectedShell(id);
  return shell === null ? null : commandsForEnvironment(shell.environmentId);
}
/** The commands for a project, chosen by the daemon that listed it. */
function commandsForProject(id: string | null): DaemonCommands | null {
  const environment = projectEnvironment(id);
  return environment === null ? null : commandsForEnvironment(environment);
}
/** The commands that create a thread with no project: the draft's environment. */
function draftCommands(): DaemonCommands | null {
  return commandsForEnvironment(draftEnvironment());
}
const projectDirectory = () => {
  const shell = currentShell();
  return shell === null ? homeDirectory() : (projects()[shell.project]?.path ?? "");
};
const workspaceDirectory = () => currentShell()?.worktreePath ?? projectDirectory();
/** One implicit registration per environment: each daemon names its own checkout,
 * and two environments must not share the promise that registers them. */
const registrations = new Map<EnvironmentId, Promise<string>>();
const projectGenerations = new Map<EnvironmentId, number>();
async function currentProject(daemon: DaemonCommands, environmentId: EnvironmentId): Promise<string | null> {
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
  const pending = daemon.registerProject({ path: directory }).then(project => {
    if (registrations.get(environmentId) === pending) {
      const scoped = scopeProject(project, environmentId);
      projectId.set(scoped.id);
      projectLabel.set(project.label);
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
async function refreshProjects(environmentId: EnvironmentId): Promise<void> {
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
function openSidebarPanel(mode: SidebarPicker): void {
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

function closeSidebarPanel(): void {
  sidebarPanel.set(null);
}

/** The scope panel answers with the projects the sidebar lists; a plain choice
 * closes it, a Shift one keeps it open to add another. */
function selectSidebarProject(id: string | null, multiple: boolean): void {
  if (projectActionBusy()) return;
  const next = selectProjectScope(selectedGroups().map((group) => group.id), id, multiple);
  const byId = new Map(projectGroups().map((group) => [group.id, group]));
  projectScope.set(next.flatMap((key) => { const group = byId.get(key); return group ? [group.representative.id] : []; }));
  if (!multiple) closeSidebarPanel();
}

function newThreadFromSidebar(useCurrent = false): void {
  if (projectActionBusy()) return;
  if (useCurrent) {
    const target = projects()[currentShell()?.project ?? projectId() ?? ""] ?? Object.values(projects())[0];
    if (target) { startNewThread(target.id); return; }
  }
  openSidebarPanel("new");
}

/** Both sidebar creation paths use the same project checkout and UI transition. */
async function createProjectThread(
  daemon: DaemonCommands,
  project: ScopedProject,
  agent: AgentKind = preferredAgent(),
  sessionId?: string,
): Promise<void> {
  rememberAgent(agent);
  const created = await daemon.createThread({
    title: t("sidebar.newThread"), projectId: project.daemonId, workspace: project.path,
    agent,
    // A stored conversation to start on, when the picker offered one.
    ...(sessionId === undefined ? {} : { sessionId }),
  });
  if (commandsForEnvironment(project.environmentId) !== daemon) return;
  /* The session Pi just started runs what `pi` is configured with. Putting the
   * remembered choice on it before the thread opens is what makes the control
   * name the model the first prompt will run, instead of Pi's default. */
  await applyPreferredSession(daemon, created.threadId, agent);
  if (commandsForEnvironment(project.environmentId) !== daemon) return;
  if (projectScope().length > 0 && !expandedProjectScope().includes(project.id)) projectScope.set([project.id]);
  search.set("");
  draft.set("");
  dropDraftImages(draftImages());
  historyIndex.set(null);
  draftEnvMode.set("local");
  closeSidebarPanel();
  openThread(created.threadId, project.environmentId);
}

/** Opens the project a register call returned: its latest unsettled thread if it
 * has one, otherwise a new thread in it. The same step for every environment. */
async function revealProject(daemon: DaemonCommands, project: ScopedProject): Promise<void> {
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
  try {
    await createProjectThread(daemon, project);
  } catch (error: unknown) {
    if (commandsForEnvironment(project.environmentId) === daemon) reportFailure("threads.create", error);
  }
}

/** Registers one path on one environment's daemon. The dialog names the
 * environment because the same path may mean different checkouts on two machines. */
async function registerSidebarProject(environmentId: EnvironmentId, path: string): Promise<void> {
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

const loadingThreads = signal(false);
const loadingMessages = signal(false);
async function loadMoreThreads(): Promise<void> {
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
async function loadOlderMessages(): Promise<void> {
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
const EDITOR_LINE_HEIGHT = 22.75;
const MIN_EDITOR_HEIGHT = 2 * EDITOR_LINE_HEIGHT + 8;
const MAX_EDITOR_HEIGHT = 208;
/* T3 Code's `--chat-content-max-width`: 46rem of transcript and composer. */
const CONTENT_MAX_WIDTH = 736;
/** How big a prompt's images are drawn in the bubble: big enough to recognise what
 * was sent, small enough that several fit on one line of a 46rem lane. */
const TRANSCRIPT_IMAGE_SIZE = 120;
/** T3 Code's `px-6`: the lane keeps this much off the chat area's edges when it has
 * to narrow. The transcript list spans the whole chat area — so its scroll bar sits
 * at the main area's right edge — and the lane is centred inside it by these insets. */
const LANE_MIN_INSET = 24;

/* T3 Code's user turn (`TimelineUserMessageRow.tsx`): the bubble is
 * `--message-surface` — neutral-950 at 92% with white — with a 16pt radius
 * (`rounded-2xl`), 12pt of padding (`p-3`), and 6pt corners (`rounded-md`) on the
 * sides two of our own turns meet. Its text is `text-sm leading-relaxed` at 90% of
 * the foreground, the colour `--contrast-message-foreground` settles to. */
const BUBBLE_RADIUS = 16;
const BUBBLE_JOINT_RADIUS = 6;
const BUBBLE_PADDING = 12;
/** The bubble and the actions under it take 80% of the lane (`max-w-[80%]`). */
const TURN_MAX_WIDTH = "80%" as const;
const PROMPT_FONT_SIZE = 14;
const PROMPT_LINE_HEIGHT = 22.75;
/** A row carries its own spacing: T3 Code's `pb-4`, or `pb-1` between two turns
 * that group; the timeline itself opens and closes with 16pt (`h-4`). */
const ROW_GAP = 16;
const ROW_JOINT_GAP = 4;
const TIMELINE_INSET = 16;
/** T3 Code puts a grouped turn's actions beside the bubble, not under it, once its
 * `@container` reaches 37rem; they take 20% of it less the 8pt that holds them off
 * the bubble (`me-2`, `max-w-[calc(20cqw-0.5rem)]`). */
const ACTIONS_FLOAT_MIN_LANE = 592;
const ACTIONS_FLOAT_MARGIN = 8;
/** T3 Code's `ACTIONS_REVEAL_CLASS_NAME`: the actions fade in over 200ms. */
const ACTIONS_REVEAL_MS = 200;
/** The fold's fade, T3 Code's `COLLAPSED_USER_MESSAGE_FADE_HEIGHT_REM`: its last
 * 1.75rem fades into the bubble's own surface, saying the text goes on. T3 Code
 * masks the text out; nsh paints the surface back over it, which on a flat bubble
 * is the same picture. */
const collapsedFade = () =>
  `linear-gradient(to bottom, ${withAlpha(palette.messageSurface, 0)}, ${palette.messageSurface})`;
/** How long a copy button keeps its check (T3 Code's `ANCHORED_COPY_TOAST_TIMEOUT_MS`). */
const COPY_FEEDBACK_MS = 1000;
/** T3 Code's assistant row is markdown on the canvas, `px-1 py-0.5`: 4pt of side
 * padding, 2pt above and below, no bubble and no width cap. */
const ROW_PADDING_X = 4;
const ROW_PADDING_Y = 2;
/** Its meta line sits 6pt under the prose (`mt-1.5`). */
const META_MARGIN_TOP = 6;
/** A row's own bottom spacing: `pb-4`, or `pb-2` when it carries no meta line. */
const ROW_GAP_NO_META = 8;
/** A turn's own text, `--contrast-message-foreground` at 90% of the foreground. */
const messageForeground = () => withAlpha(palette.foreground, 0.9);

/** T3 Code's working row: a 24pt line (`h-6`) over a hairline of `--border`,
 * `pt-1 pb-2`, its label 14pt muted with tabular figures. */
const WORKING_LINE_HEIGHT = 24;
const WORKING_PADDING_TOP = 4;
const WORKING_PADDING_BOTTOM = 8;

/** nsh's `List` recycles rows near the viewport, like T3 Code's `LegendList`;
 * this is the height it assumes for a row it has not measured yet. */
const ESTIMATED_ROW_HEIGHT = 140;
/** T3 Code's `maintainScrollAtEnd`, as nsh's `autoscrollToBottomThreshold`: a
 * transcript at the end of its content — or within this many points of it —
 * stays there as a reply streams in; scrolled up, it holds what is on screen. */
const FOLLOW_END_THRESHOLD = 120;
/** The disclosure row's line box: a 24pt row (`WORK_LINE_HEIGHT`) with a 16pt
 * leading box and 6pt of gap — T3 Code's `WorkLogLine` measure, kept as the
 * DeepSeek Harness row's own line height. */
const WORK_LINE_HEIGHT = 24;
const WORK_GAP = 6;

/** DeepSeek Harness's label tiers — `--dsw-alias-label-tertiary` for a process
 * row, `--dsw-alias-label-secondary` under the pointer, its shimmer for the sweep
 * — are the palette's muted foreground, foreground and foreground; its
 * `--dsw-alias-border-l2` hairlines are `palette.border`. */

/** The glyph a step-process group leads with, per activity — DSH's
 * `PROCESS_ICONS`. */
const ACTIVITY_ICONS: Record<ProcessActivity | "thinking", ImageAsset> = {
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
const DISCLOSURE_GLYPH = 14;
/** The live title, DSH's `message.stepProcess.*`, in the language the app shows.
 * Read while drawing, never held: a table made at import keeps the language it was
 * made in. */
const liveTitle = (activity: ProcessActivity | "thinking") => t(`transcript.live.${activity}`);
/** A tool row's title, DSH's `tool.title.*`. */
const toolTitle = (variant: ToolVariant) => t(`transcript.tool.${variant}`);
const TOOL_ICONS: Record<ToolVariant, ImageAsset> = {
  read: dshBrowseIcon,
  search: dshSearchIcon,
  bash: dshApiIcon,
  write: dshEditIcon,
  edit: dshEditIcon,
  others: dshSparkleIcon,
};
/** T3 Code's live shimmer (`live-activity-focus`): a 4.5rem band, the label's own
 * text in the full-strength colour, swept across the muted line in 2.2s. */
const SHIMMER_BAND = 72;
const SHIMMER_MS = 2200;
const SHIMMER_MASK =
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
const THINK_FONT_SIZE = 13;
const THINK_SUMMARY_LINE_HEIGHT = 20;
const THINK_BODY_FONT_SIZE = 13;
const THINK_BODY_LINE_HEIGHT = 20;
const THINK_DOT_SIZE = 2;
const THINK_DOT_MARGIN = 8;
const THINK_FADE_WIDTH = 48;
/** The fade a streaming summary ends in: the canvas, transparent to solid. */
const thinkFade = () => `linear-gradient(to right, ${withAlpha(palette.background, 0)}, ${palette.background})`;
const THINK_BODY_INDENT = 24;
const THINK_SWEEP_MS = 1500;
const THINK_SWEEP_MASK =
  "linear-gradient(105deg, rgba(0,0,0,0) 0%, rgba(0,0,0,1) 40%, rgba(0,0,0,1) 60%, rgba(0,0,0,0) 100%)";
const ROW_COLOR_MS = 100;

/* DeepSeek Harness's step-process group: a 14pt title over the 24pt row height
 * (`--dsh-content-font-size`), a body capped at 400pt (`min(400px, 50vh)`) with
 * 24pt fades at its scrolled edges and 4pt between member rows, the header 8pt
 * off the body once open, and a closed turn's fold: a 33pt row over a hairline
 * with 16pt of air above it. */
const GROUP_TITLE_FONT_SIZE = 14;
const GROUP_LEADING_BOX = 16;
const GROUP_BODY_MAX_HEIGHT = 400;
const GROUP_BODY_FADE = 24;
const GROUP_BODY_GAP = 4;
const GROUP_HEADER_OPEN_PADDING = 8;
/** DSH's flow gap: a running group sits this far under the prompt, and a group
 * that follows prose sits this far under the reply. */
const PROCESS_FLOW_GAP = 4;
const TURN_FOLD_HEIGHT = 33;
const TURN_FOLD_GAP = 16;
/* The cards read the palette: `--dsw-alias-markdown-code-block` and its banner
 * are the code surfaces, its label tiers the foreground and muted foreground, and
 * its diff tints the diff surfaces. */

const CARD_INDENT = 4;
const CARD_FONT_SIZE = 11;
const CARD_LINE_HEIGHT = 19;
const TERMINAL_LINE_HEIGHT = 18;
const TERMINAL_OUTPUT_MAX_HEIGHT = 224;
const DIFF_LINE_HEIGHT = 19;
const IO_LINE_HEIGHT = 16;
const SEARCH_LINE_HEIGHT = 22;
/* DSH's chat caps: a diff keeps nine lines (5+4), a read and a search eight
 * (4+4); the terminal is capped by its 224pt scroll instead. */
const DIFF_MAX_LINES = 9;
const READ_MAX_LINES = 8;
const SEARCH_MAX_LINES = 8;

/** The transcript lane's width, which decides where a grouped turn's actions sit. */
const laneWidth = signal(CONTENT_MAX_WIDTH);
/** The transcript list's viewport width, which places the lane inside the chat area. */
const transcriptWidth = signal(CONTENT_MAX_WIDTH + LANE_MIN_INSET * 2);

/** How far the lane sits from the chat area's edges: `LANE_MIN_INSET`, widening to
 * centre a lane narrower than `CONTENT_MAX_WIDTH`. */
function laneInset(): number {
  return Math.max(LANE_MIN_INSET, (transcriptWidth() - CONTENT_MAX_WIDTH) / 2);
}

/** The lane's width in a transcript viewport of `width`: the inset leaves it either
 * side of the centre. */
function laneWidthOf(width: number): number {
  return Math.min(CONTENT_MAX_WIDTH, width - LANE_MIN_INSET * 2);
}
/** The start of the current day. A turn's stamp is day-aware, so it changes when the
 * day does — not on every tick of the clock that keeps the sidebar's relative times
 * current, which would re-render every row's stamp once a second. */
const transcriptDay = signal(dayStartMs(Date.now()));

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

function relativeTime(atMs: number): string {
  const minutes = Math.max(0, Math.round((now() - atMs) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** The thread on screen, as the daemon's row says it. `null` before the daemon
 * has answered, and for a thread the daemon does not have. */
function currentShell(): ThreadShell | null {
  const id = activeThreadId();
  return id === null ? null : projectedShell(id);
}

/** The conversation on screen: the thread's stored messages. The reply still
 * being written is not one of them — the projection keeps it apart, so
 * `transcriptRows` adds it as a row of its own. */
function transcript(): ChatMessage[] {
  const id = activeThreadId();
  return id === null ? [] : projectedMessages(id);
}

/** The reply still being written, as the daemon's row says it: the text streamed
 * so far, the thought it is inside, and the calls it has asked for. `null` when
 * nothing is being written. This is the only place the live row's parts are read,
 * which is what keeps the app from holding a second copy of a run's progress. */
const liveRow = computed(() => {
  const id = activeThreadId();
  return id === null ? null : projectedStreaming(id);
});

/** The one Think row still moving: the last thinking block of the row being
 * written, and only while thinking is what the stream is inside. The projection
 * says so by whether that row ends in a thinking block, so there is no separate
 * "is it thinking" flag to keep in step with the stream. */
const runningThoughtId = computed(() => {
  const live = liveRow();
  if (live === null || live.thought === null || live.thoughts.length === 0) return null;
  return `thought:${live.id}:${live.thoughts.length - 1}`;
});

/** The transcript as the list shows it: the thread's messages and the live reply,
 * grouped DeepSeek Harness's way — thinking and tool calls join a step-process
 * group, prose stands outside it, and a closed turn's groups sit behind a fold.
 * A turn that is still running titles its groups live and gets no fold; the run
 * state is read from the shell rather than from `busy()`, which follows the clock:
 * a scan of the transcript must not be paid for once a second. */
const transcriptRows = computed(() => {
  const shell = currentShell();
  const turnOpen = shell !== null && shell.activityRunStatus !== null;
  const live = liveRow();
  return timelineRows(
    transcript(),
    live === null
      ? null
      : { id: live.id, text: live.text, thoughts: live.thoughts, calls: live.calls },
    turnOpen,
    pendingSteers(),
  );
});

/** A closed turn's groups sit behind its fold: they are in the list only while
 * the fold is open — by default for the newest closed turn, by click for the
 * older ones. The running turn's groups always show. */
const visibleRows = computed(() => {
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
    (row) => row.kind !== "process" || row.running || openTurns.has(row.turnId),
  );
});

/* One thread on screen. The daemon owns the process and the transcript, so
 * opening a thread is a subscription: the snapshot it answers with is the
 * transcript, and the process is started where the thread's row says it runs.
 * There is nothing here to switch, resume or re-read by hand. */

/** The subscription id of the thread on screen. One at a time: a window shows one
 * thread, and a second thread subscription would replay a transcript nobody reads. */
const THREAD_SUBSCRIPTION = "s-thread";
/** The subscription that carries every thread row: the sidebar's whole view. */
const SHELL_SUBSCRIPTION = "s-shell";

function openThread(id: string, environmentId?: EnvironmentId) {
  // A newly created id can arrive in its response before the shell subscription.
  // Its thread snapshot supplies the row, just as it supplies the transcript, so
  // the caller that created it passes the environment its response came from.
  const leaving = activeThreadId();
  const environment = projectedShell(id)?.environmentId ?? environmentId ?? null;
  if (environment !== null) draftEnvironment.set(environment);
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
  editingQueueRow.set(null);
  queueExpanded.set(false);

  if (leaving === id) return;
  probeWorkspace();
  const previous = commandsForThread(leaving);
  const daemon = environment === null ? null : commandsForEnvironment(environment);
  /* The old thread stops being read before the new one starts: the daemon drops a
   * subscription's cursor when it unsubscribes, and two live thread subscriptions
   * would both be handed transcripts. A thread on another environment unsubscribes
   * from its own daemon, not from this one. */
  if (previous !== null) previous.unsubscribe(THREAD_SUBSCRIPTION);
  if (daemon === null) return;
  void daemon
    .subscribe(THREAD_SUBSCRIPTION, { kind: "thread", threadId: id })
    .then(() => {
      if (activeThreadId() === id && commandsForEnvironment(environment!) === daemon) {
        transcriptList?.scrollToEnd({ animated: false });
      }
    })
    .catch((error: unknown) => {
      connectionError.set(error instanceof Error ? error.message : String(error));
    });
}

/* The model picker. The catalog is Pi's and the choice is the thread's: opening
 * asks the daemon what the thread's process has, and a pick is a command the
 * daemon carries out on that thread's session. */

/** Opens the picker against the composer's control, or closes it again.
 *
 * The catalog is asked for rather than kept, and the daemon brings the thread's
 * process up to answer: a model list exists nowhere else, so refusing to start a
 * process would leave the picker with nothing to show rather than with an answer.
 * The answer arrives as a promise, so opening the popover never waits on a
 * subprocess on the thread that draws it. */
function openModelPicker() {
  if (modelMenuOpen()) {
    closeModelPicker();
    return;
  }
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) {
    connectionError.set(t("composer.noThreadForModel"));
    return;
  }
  closePermissionsMenu();
  refreshWorkModes();
  beginModelPicker(currentShell()?.model ?? null);
  setCatalogFetching(true);
  modelMenuOpen.set(true);
  void daemon
    .availableModels(id)
    .then((answer) => {
      noteAvailableModels(answer.data);
      /* The catalog may have been empty when the popover opened: put the
       * highlight on the thread's model once its row exists. */
      focusModel(currentShell()?.model ?? null);
    })
    .then(() => daemon.availableThinkingLevels(id))
    .then((answer) => noteThinkingLevels(answer.data))
    .catch((error: unknown) => reportFailure("pi.availableModels", error));
}

/** Closes the model picker and whatever its footer opened, so a selector cannot
 * outlive the popover it was placed in. */
function closeModelPicker(): void {
  modelMenuOpen.set(false);
  closePermissionsMenu();
}

/** What this thread may do without asking, as its row says. No thread means no
 * claim: nothing is running that a mode could apply to. */
function threadWorkMode(): PermissionMode {
  return currentShell()?.workMode ?? defaultPermissionMode;
}

/** Asks the thread's agent which modes it offers, and keeps the answer for the
 * control. The ids are the agent's: Pi answers with this app's three words, a
 * harness host with its own presets. */
function refreshWorkModes(): void {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
  void daemon
    .availableWorkModes(id)
    .then((answer) => noteWorkModes(answer.data))
    .catch((error: unknown) => reportFailure("pi.availableWorkModes", error));
}

/** Whether the composer shows the mode under the input.
 *
 * T3 Code shows it only while the thread is off the default, and for Pi that is
 * the whole story. DeepSeek Harness runs supervised by default, so its control is
 * always there: it is the only place the mode can be seen before a tool asks. */
function showsWorkMode(): boolean {
  const shell = currentShell();
  if (shell === null) return false;
  return shell.agent === "dsh" || shell.workMode !== defaultPermissionMode;
}

/** Writes the mode where both the row and the running agent follow it. */
function pickWorkMode(mode: PermissionMode): void {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
  void daemon
    .setWorkMode(id, mode)
    .then(() => refreshWorkModes())
    .catch((error: unknown) => reportFailure("threads.setWorkMode", error));
}

/** T3 Code's `composer.mode`: opens the permission selector, or closes it again.
 * While the picker is open its footer owns the trigger, so the key opens that
 * selector rather than a second one against the composer. With the chip gone —
 * the mode is the default — the selector opens against the model control, which
 * is what the chip would sit beside. */
function openPermissionSelector(): void {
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
function pickModel(model: PiModel) {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
  /* Thinking levels belong to the model, so the column cannot keep the old
   * model's, and the level Pi settles on after the switch is its answer to
   * report, not the one the thread had. */
  clearThinkingLevels();
  void daemon
    .setModel(id, model.provider, model.id)
    .then(() => {
      /* Pi accepted the model, so it is what the sessions after this one start
       * from rather than a choice this thread alone remembers. */
      rememberModel(model);
    })
    .then(() => daemon.availableThinkingLevels(id))
    .then((answer) => noteThinkingLevels(answer.data))
    .catch((error: unknown) => reportFailure("pi.setModel", error));
}

/** Sets the session's thinking level. Pi answers with success alone, so the level
 * the row mirrors comes back from the daemon's re-read of the session. */
function pickThinkingLevel(level: string) {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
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

/* The settings dialog. One setting lives here: which Pi the daemon starts. It is
 * the daemon's row, read when the dialog opens and written back through a command,
 * so two windows cannot end up running two different builds of Pi. */

/** Opens the dialog from the sidebar's control, or closes it again.
 *
 * The read happens on open rather than at startup: the answer is a couple of `stat`
 * calls the daemon makes, not something worth doing before the transcript is on
 * screen, and a panel that opened with a stale path would show a program the daemon
 * had stopped using. */
function openSettings() {
  if (settingsOpen()) {
    settingsOpen.set(false);
    return;
  }
  closePermissionsMenu();
  settingsOpen.set(true);
}

let settingsReadGeneration = 0;

/** Names the Pi in the field, or clears the setting when the field is empty.
 *
 * The panel stays open on a refusal and shows the daemon's words: a rejected path is
 * something to fix and retry, and closing would throw away both the draft and the
 * reason. On success the panel redraws from the answer, which is the daemon saying
 * what it would exec now — not what this window typed into it. */
function savePiProgram() {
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
const TITLE_MENU_OPEN_DELAY_MS = 500;
let titleMenuTimer: ReturnType<typeof setTimeout> | null = null;

function cancelTitleMenu() {
  if (titleMenuTimer === null) return;
  clearTimeout(titleMenuTimer);
  titleMenuTimer = null;
}

/** The actions Nexo can actually take on the thread on screen. */
function threadMenuItems(): MenuItem[] {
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

function openThreadMenu(at: { x: number; y: number }) {
  const items = threadMenuItems();
  if (items.length === 0) return;
  void Menu.popup(items, at);
}

function scheduleTitleMenu(at: { x: number; y: number }) {
  cancelTitleMenu();
  titleMenuTimer = setTimeout(() => {
    titleMenuTimer = null;
    openThreadMenu(at);
  }, TITLE_MENU_OPEN_DELAY_MS);
}

/** The pointer's row owns the menu, even when another conversation is on screen. */
function openSidebarThreadMenu(id: string, at: { x: number; y: number }): void {
  const shell = projectedShell(id);
  if (shell === null) return;
  cancelTitleMenu();
  const items = sidebarThreadMenu({
    shell, project: projects()[shell.project], scope: expandedProjectScope(),
    canMutate: environmentReady(shell.environmentId) && !pendingThreadActions().includes(id),
    working: isThreadWorking(shell, now()),
    onAction: (action) => runSidebarThreadAction(id, action),
  });
  void Menu.popup(items, at).catch((error: unknown) => reportFailure("thread menu", error));
}

function runSidebarThreadAction(id: string, action: SidebarThreadAction): void {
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
function askDeleteThread(id: string): void {
  if (commandsForThread(id) === null || pendingThreadActions().includes(id)) return;
  if (projectedShell(id) === null) return;
  deletingThread.set(id);
}

/** Ends a thread.
 *
 * Deleting takes the row out of every list the daemon answers, so a window left
 * looking at it would be showing a conversation with nothing to send it to: the
 * next row in the sidebar takes the screen, and an empty sidebar starts a new
 * thread the way settling out of the last one does. */
function confirmDeleteThread(id: string): void {
  deletingThread.set(null);
  const wasCurrent = activeThreadId() === id;
  const next = wasCurrent
    ? nextThreadAfterClose(sidebarThreads(allShells(), projects(), expandedProjectScope(), search(), now(), sidebarEnvironmentLabels(), projectGroupLabels()), id)
    : null;
  const project = projectedShell(id)?.project ?? DEFAULT_PROJECT_ID;
  runThreadCommand(id, "threads.delete", async (daemon) => {
    await daemon.deleteThread(id);
    if (!wasCurrent || commandsForThread(id) !== daemon || activeThreadId() !== id) return;
    if (next !== null) openThread(next);
    else startNewThread(project);
  });
}

/** The title being renamed, only while it is the header of the thread on screen. */
function renamingTitle(): string | null {
  const edit = renaming();
  return edit !== null && edit.surface === "header" && edit.id === activeThreadId() ? edit.title : null;
}

function startRename(id = activeThreadId(), surface: "header" | "sidebar" = "header") {
  if (id === null || commandsForThread(id) === null || pendingThreadActions().includes(id)) return;
  const shell = projectedShell(id);
  if (shell === null) return;
  renaming.set({ id: shell.id, title: shell.title, surface });
}

function commitRename(expectedId = renaming()?.id) {
  const edit = renaming();
  const daemon = commandsForThread(edit?.id ?? expectedId ?? null);
  if (edit === null || edit.id !== expectedId || daemon === null) return;
  renaming.set(null);
  const title = edit.title.trim();
  if (title === "" || title === projectedShell(edit.id)?.title) return;
  runThreadCommand(edit.id, "threads.rename", (current) => current.renameThread(edit.id, title));
}

/** A row has at most one local write in flight, including inline title edits. */
function runThreadCommand(id: string, method: string, action: (daemon: DaemonCommands) => Promise<unknown>): void {
  const daemon = commandsForThread(id);
  if (daemon === null || pendingThreadActions().includes(id)) return;
  pendingThreadActions.set([...pendingThreadActions(), id]);
  void action(daemon).catch((error: unknown) => {
    if (commandsForThread(id) === daemon) reportFailure(method, error);
  }).finally(() => pendingThreadActions.set(pendingThreadActions().filter((pending) => pending !== id)));
}

/** Publish no optimistic state: every shelf follows the daemon's committed row. */
function changeThreadState(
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

function settle(threadId: string, toSettled: boolean) {
  changeThreadState(threadId, toSettled ? "settle" : "unsettle");
}

function cancelRename() {
  renaming.set(null);
}

/** Every thread's row, for the workspace choices that span threads. */
function allShells(): ThreadShell[] {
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
let workspaceProbeGeneration = 0;
function probeWorkspace() {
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
function usePreviousWorktree() {
  const id = activeThreadId();
  const shell = currentShell();
  const daemon = commandsForThread(id);
  if (id === null || shell === null || daemon === null) return;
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
function removeActiveWorktree() {
  const id = activeThreadId();
  const shell = currentShell();
  const daemon = commandsForThread(id);
  if (id === null || shell === null || shell.worktreePath === null || daemon === null) return;
  void daemon
    .removeWorktree(id, repoRoot(), shell.worktreePath)
    .then(() => probeWorkspace())
    .catch((error: unknown) => reportFailure("workspace.removeWorktree", error));
}

function shorten(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 32 ? `${clean.slice(0, 32)}…` : clean || t("sidebar.newThread");
}

/* What a failed command means for the window. The daemon's message is written for
 * a person, so it is shown rather than replaced; the two cases where the code
 * changes what the app does are named here rather than at every call site. */
function reportFailure(method: string, error: unknown): void {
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
function admitDraftImages(files: readonly File[]) {
  if (files.length === 0) return;
  const intake = addPastedImages(draftImages(), files, () => `image-${++nextDraftImageId}`);
  draftImages.set(intake.images);
  draftImageError.set(intake.error);
}

/** Opens the system's image picker: the paperclip's own way in, beside a paste. */
function pickDraftImages() {
  void Picker.pickImages({ multiple: true, limit: MAX_DRAFT_IMAGES })
    .then((picked) => admitDraftImages(picked.map((entry) => entry.file)))
    .catch((error: unknown) => {
      draftImageError.set(error instanceof Error ? error.message : String(error));
    });
}

/** Removes one image from the draft, giving back the preview it held. */
function removeDraftImage(id: string) {
  const image = draftImages().find((entry) => entry.id === id);
  if (image === undefined) return;
  releaseImages([image]);
  draftImages.set(draftImages().filter((entry) => entry !== image));
  draftImageError.set(null);
}

/** Lets the draft go of the images it is done with: they were sent, or the draft
 * they were in was replaced. One pasted since the send stays. */
function dropDraftImages(dropped: readonly ComposerImage[]) {
  if (dropped.length === 0) return;
  const ids = new Set(dropped.map((image) => image.id));
  releaseImages(dropped);
  draftImages.set(draftImages().filter((image) => !ids.has(image.id)));
  draftImageError.set(null);
}

/** Sends the draft, choosing how as T3 Code's composer does: a new turn while
 * idle, steering into the running one, or a queue for after it (⌘/Ctrl held). */
function dispatchPrompt(alternateModifier = false, text = draft()) {
  const prompt = text.trim();
  if (!prompt || connection() !== "ready" || projectActionBusy()) return;

  /* Return while a command word is still being typed completes the top row instead
   * of sending: `/permission` alone is not a line anyone means to run bare. The
   * second Return, after the space, sends it with its arguments. */
  const query = commandQuery(text);
  if (query !== null) {
    const rows = filterCommands(query);
    if (rows.length > 0) {
      draft.set(completedDraft(rows[0].name));
      historyIndex.set(null);
      return;
    }
  }

  const tooLong = promptLengthError(text);
  if (tooLong !== null) {
    connectionError.set(tooLong);
    return;
  }

  void dispatchPromptWithImages(prompt, alternateModifier);
}

/** Reads the draft's images and sends them with its text.
 *
 * The read is the only part that waits: the bytes go out base64, beside the text,
 * in the one command that carries both, so a prompt is never sent in halves. */
async function dispatchPromptWithImages(prompt: string, alternateModifier: boolean) {
  /* The mode is decided at the keystroke, not after the read: a run that ends
   * while four megabytes are being read must not turn a steer into a new turn. */
  const mode = resolveDispatchMode({ running: runInFlight(), alternateModifier });
  const id = activeThreadId();
  const images = draftImages();
  const attached = await promptImages(images).catch((error: unknown) => {
    connectionError.set(
      t("errors.pastedImages", { error: error instanceof Error ? error.message : String(error) }),
    );
    return null;
  });
  if (attached === null) return;
  /* The bytes are in hand, so the draft lets go of them: the previews have nothing
   * left to show, and a prompt sent twice is not one prompt. */
  dropDraftImages(images);

  if (mode === "send" || id === null) {
    /* Steering needs a turn to steer into. With no thread on screen there is no
     * run, so this is a new one. */
    sendMessage(prompt, attached);
    return;
  }
  const daemon = commandsForThread(id);
  if (daemon === null) return;
  const method = mode === "steer" ? "pi.steer" : "pi.followUp";
  const call = mode === "steer" ? daemon.steer(id, prompt, attached) : daemon.followUp(id, prompt, attached);
  void call
    .then(() => {
      draft.set("");
      historyIndex.set(null);
    })
    .catch((error: unknown) => reportFailure(method, error));
}

/** Puts a prompt into a thread, making the thread when there is none.
 *
 * The daemon owns the checkout's setup: `workspace.createWorktree` returns once the
 * worktree's process is up, and the prompt is sent after it through the same path
 * as every other prompt, so a session with no turn behind it is first put on the
 * model and level the user remembers. */
function sendMessage(prompt: string, images: readonly PromptImage[] = [], existingId?: string) {
  /* Every prompt belongs to a thread; sending into a settled one brings it back. */
  let id = existingId ?? activeThreadId();
  if (id === null || projectedShell(id) === null) {
    void createAndSend(prompt, images);
    return;
  }
  const daemon = commandsForThread(id);
  if (daemon === null) return;
  const shell = projectedShell(id)!;
  if (isSettled(shell)) {
    void daemon.unsettleThread(id).catch((error: unknown) => reportFailure("threads.unsettle", error));
  }

  const wantsWorktree = shell.worktreePath === null && draftEnvMode() === "worktree" && isGitRepo();
  if (wantsWorktree) {
    const branch = branchNameFromPrompt(prompt, knownBranches());
    void daemon
      .createWorktree({
        threadId: id,
        workspace: repoRoot(),
        branch,
        baseRef: repoBranch() ?? "HEAD",
        startFromOrigin: startFromOrigin(),
      })
      .then(() => {
        draftEnvMode.set("local");
        void sendTo(daemon, id, prompt, images);
      })
      .catch((error: unknown) => reportFailure("workspace.createWorktree", error));
    return;
  }

  void sendTo(daemon, id, prompt, images);
}

/** Whether the user dismissed the `/` list for the draft they are typing. It comes
 * back the next time the command word changes, which is what makes Esc a "not now"
 * rather than "never". */
const composerCommandsHidden = signal(false);
const composerCommandsKey = signal("");

/** The thread whose command catalog the composer last asked for. A `/` list is the
 * agent's, so switching threads has to ask again rather than show the old one. */
let commandsFetchedFor: string | null = null;

/** The commands the current draft is choosing between, or `null` when the draft is
 * not typing a command word. */
function slashRows(): ReturnType<typeof filterCommands> | null {
  const query = commandQuery(draft());
  return query === null ? null : filterCommands(query);
}

/** Asks the thread's agent what commands it has, once per thread. */
function refreshCommands(): void {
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
const harnessCredentials = signal<HarnessCredential[]>([]);
const harnessCredentialsProblem = signal<string | null>(null);
const harnessCredentialsBusy = signal(false);
const harnessCredentialDrafts = signal<Record<string, string>>({});
let harnessCredentialsGeneration = 0;

function credentialDraft(reference: string): string {
  return harnessCredentialDrafts()[reference] ?? "";
}

function noteCredentialDraft(reference: string, value: string): void {
  harnessCredentialDrafts.set({ ...harnessCredentialDrafts(), [reference]: value });
}

/** Asks the selected environment's harness what it needs. The host may have to boot,
 * so this is a page-open cost, not a render one. */
function loadHarnessCredentials(): void {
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
function saveHarnessCredential(reference: string): void {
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

function clearHarnessCredential(reference: string): void {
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
type HostSession = { sessionId: string; title: string; cwd: string; updatedAtMs: number | null };
const hostSessions = signal<HostSession[]>([]);
const hostSessionsProblem = signal<string | null>(null);
let hostSessionsGeneration = 0;

/** Asks the environment's harness host what it already has. Best effort: a machine
 * with no harness answers with none, and the dialog offers "Start fresh" anyway. */
function loadHostSessions(environmentId: EnvironmentId): void {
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

/** Branches a thread's conversation into a new thread and opens it.
 *
 * The daemon makes the row and starts it on the branch the agent returned, so this
 * only has to subscribe the new thread: a fork is another way to continue the same
 * work, in the same checkout, with the same agent. */
function forkThread(id: string): void {
  const shell = projectedShell(id);
  const daemon = commandsForThread(id);
  if (shell === null || daemon === null) return;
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
const expandedJob = signal<string | null>(null);
const jobLogs = signal<Record<string, string>>({});
const jobLogBusy = signal(false);

/** Opens one job's log, reading it the first time. */
function toggleJobLog(jobId: string): void {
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

/** The background jobs the thread on screen is running, newest first. */
function backgroundJobs(): ReturnType<typeof projectedJobs> {
  const id = activeThreadId();
  return id === null ? [] : projectedJobs(id);
}

/** The last line a job printed, for the one-line status strip: what it is doing
 * now is the tail, not the head. */
function lastLine(output: string | null): string {
  if (output === null || output === undefined) return "";
  const lines = output.trimEnd().split("\n");
  const last = (lines[lines.length - 1] ?? "").trim();
  if (last === "") return "";
  const clipped = last.length > 60 ? `${last.slice(0, 60)}…` : last;
  return ` · ${clipped}`;
}

/** Stops one background job. The list follows the agent, so this only asks. */
function killBackgroundJob(jobId: string): void {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
  void daemon
    .killJob(id, jobId)
    .catch((error: unknown) => reportFailure("pi.killJob", error));
}

/** The thread's first prompt, in a thread that does not exist yet.
 *
 * A thread aimed at a new checkout is created without a workspace: the checkout is
 * what starts its process, and a runtime opened in the project's checkout first
 * would be stopped and restarted a moment later. */
async function createAndSend(prompt: string, images: readonly PromptImage[]): Promise<void> {
  const environment = draftEnvironment();
  const daemon = commandsForEnvironment(environment);
  if (daemon === null) return;
  const wantsWorktree = draftEnvMode() === "worktree" && isGitRepo();
  const directory = projectDirectory();
  try {
    const projectId = await currentProject(daemon, environment);
    if (projectId === null) {
      /* This environment has no project yet: adding one is the next step, and the
       * add dialog opens on the environment the prompt was aimed at. */
      addProjectEnvironment.set(environment);
      openSidebarPanel("add");
      return;
    }
    const created = await daemon.createThread({
      title: t("sidebar.newThread"),
      projectId,
      agent: preferredAgent(),
      ...(wantsWorktree ? {} : { workspace: directory }),
    });
    const id = created.threadId;
    /* `openThread` subscribes the new thread on this environment's daemon; a
     * second subscribe would be refused as an already-open subscription. */
    openThread(id, environment);
    if (wantsWorktree) {
      const branch = branchNameFromPrompt(prompt, knownBranches());
      await daemon.createWorktree({
        threadId: id,
        workspace: repoRoot(),
        branch,
        baseRef: repoBranch() ?? "HEAD",
        startFromOrigin: startFromOrigin(),
      });
      draftEnvMode.set("local");
    }
    await sendTo(daemon, id, prompt, images);
  } catch (error: unknown) {
    reportFailure("threads.create", error);
  }
}

/** Puts the model and thinking level the user picked last on a session that has
 * not run a turn yet: when the thread opens, and again before its first prompt.
 *
 * Pi starts every session on what it is configured with, so without this the
 * choices a thread made would be forgotten by the next one. A thread opens on
 * the preference so the control and the session agree before anything runs; the
 * first prompt covers an empty thread that was already open when the preference was
 * read, and `sessionNeedsPreference` is what keeps that from being a write when the
 * session is already on it. The write is best-effort: a model this Pi no longer
 * offers, or a level the chosen model does not have, is dropped and the prompt
 * goes ahead without it rather than failing. The model goes first, because the
 * levels belong to it. */
async function applyPreferredSession(
  daemon: DaemonCommands,
  threadId: string,
  agent: AgentKind = projectedShell(threadId)?.agent ?? "pi",
): Promise<void> {
  /* The remembered model and level are Pi's: DeepSeek Harness names its models
   * itself and reports them through its own catalog, so a Pi model id would be
   * refused there — and forgetting the preference on that refusal would lose the
   * user's choice for their Pi threads too. The caller says which agent the thread
   * runs, because at creation time the row may not have arrived yet. */
  if (agent !== "pi") return;
  let applied = false;
  const model = preferredModel();
  if (model !== null) {
    try {
      await daemon.setModel(threadId, model.provider, model.id);
      applied = true;
    } catch {
      forgetModel();
    }
  }
  const level = preferredThinkingLevel();
  if (level !== null) {
    try {
      await daemon.setThinkingLevel(threadId, level);
      applied = true;
    } catch {
      forgetThinkingLevel();
    }
  }
  /* The shell names what Pi reports, so the control only shows the level once Pi
   * has answered with it: the set commands promise success, not the state. */
  if (applied) {
    await daemon.refreshState(threadId).catch(() => undefined);
  }
}

/** Whether this thread's session still has to be put on the remembered choice.
 *
 * The row mirrors what Pi reports, so the comparison is the whole question: a session
 * already running the model and level the person picked needs no write, and writing
 * one anyway would keep the first prompt of a thread the sidebar just made waiting on
 * three round trips that change nothing. A thread with a turn behind it is past the
 * point where the preference decides anything, and one Pi has not answered about has
 * no row to compare with. */
function sessionNeedsPreference(threadId: string): boolean {
  if (projectedMessages(threadId).length > 0 || projectedStreaming(threadId) !== null) return false;
  const shell = projectedShell(threadId);
  if (shell === null) return true;
  const model = preferredModel();
  if (model !== null) {
    const running = shell.model;
    if (running === null || running.provider !== model.provider || running.id !== model.id) return true;
  }
  const level = preferredThinkingLevel();
  return level !== null && shell.thinkingLevel !== level;
}

/** One turn into a thread that exists, and the title its prompt gives it.
 *
 * The order is what the person waits on. The draft empties at once, so the keystroke
 * is visibly taken. The remembered model has to be on the session before the prompt
 * goes out — a first turn runs on whatever Pi has — and nothing else does: the title
 * arrives through the shell subscription like every other row change, and Pi is told
 * the session's name after it has the prompt, which is the one moment its process is
 * known to be up. The transcript row for the prompt is the daemon's — it records what
 * it sent and answers Pi's echo with the intent it went out with — so nothing here
 * writes one. */
async function sendTo(
  daemon: DaemonCommands,
  threadId: string,
  prompt: string,
  images: readonly PromptImage[],
): Promise<void> {
  draft.set("");
  historyIndex.set(null);
  connectionError.set("");
  if (sessionNeedsPreference(threadId)) await applyPreferredSession(daemon, threadId);
  const answer = await daemon.send(threadId, prompt, images);
  /* `threads.rename` also names Pi's session, so the session and the row are called
   * the same thing — but a name is not something the turn waits on. */
  if (projectedShell(threadId)?.title === t("sidebar.newThread")) {
    void daemon.renameThread(threadId, shorten(prompt)).catch((error: unknown) =>
      reportFailure("threads.rename", error),
    );
  }
  if (activeThreadId() === threadId && commandsForThread(threadId) === daemon) transcriptList?.scrollToEnd({ animated: false });
  /* Pi says when it consumed the prompt itself instead of starting a turn — a
   * slash command, for instance. That is the run's whole life, and the row follows. */
  if (answer.disposition === "handled") probeWorkspace();
}

/** ArrowUp/ArrowDown through the prompts already sent. */
function recallPrompt(direction: "backward" | "forward") {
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
  draft.set(step.prompt);
}

/** Opens a thread that has not been written in yet.
 *
 * The daemon starts its process in the project's own checkout, so a thread that had
 * one of its own does not leave the next one stranded in it, and its session is
 * Pi's to begin. */
function startNewThread(
  targetProjectId?: string,
  agent: AgentKind = preferredAgent(),
  sessionId?: string,
) {
  if (projectActionBusy()) return;
  const target = projects()[targetProjectId ?? currentShell()?.project ?? projectId() ?? ""];
  if (!target) {
    openSidebarPanel(Object.keys(projects()).length === 0 ? "add" : "new");
    return;
  }
  const daemon = commandsForEnvironment(target.environmentId);
  if (daemon === null) return;
  projectActionBusy.set(true);
  projectActionError.set("");
  cancelTitleMenu();
  renaming.set(null);
  connectionError.set("");
  closeModelPicker();
  editingQueueRow.set(null);
  queueExpanded.set(false);
  void (async () => {
    try {
      await createProjectThread(daemon, target, agent, sessionId);
    } catch (error: unknown) {
      if (commandsForEnvironment(target.environmentId) === daemon) {
        projectActionError.set(error instanceof Error ? error.message : String(error));
        reportFailure("threads.create", error);
      }
    } finally {
      projectActionBusy.set(false);
    }
  })();
}

/** Esc on a running thread: stop the turn, and give back what was never read.
 *
 * An abort leaves Pi's queued prompts for the next turn, so they are cleared first
 * and put back in the composer — the daemon hands their text back, which is the
 * only place it can be had from. A thread with no process refuses both, and that is
 * the same as having nothing to stop. */
function stopRun() {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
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
function rewriteQueue(
  next: { steering: string[]; followUp: string[] },
  after: (() => void) | null = null,
): boolean {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null || queueBusy()) return false;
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
function removeQueued(row: QueuedPrompt) {
  rewriteQueue(withoutQueued(queue(), row));
}

/** T3 Code's "Edit queued message": out of the queue and into the composer.
 *
 * The text leaves the composer's owner only once the daemon has taken it out of
 * Pi's queue; a refusal leaves both where they were. */
function beginQueueEdit(row: QueuedPrompt) {
  if (queueBusy() || editingQueueRow() !== null) return;
  const removed = editQueued(queue(), row);
  if (!rewriteQueue(removed.rewrite, () => {
    editingQueueRow.set(row);
    /* Pi's queue holds text, so the images a draft was holding are not the edited
     * row's: the composer starts this edit with the row alone. */
    dropDraftImages(draftImages());
    draft.set(removed.text);
    historyIndex.set(null);
  })) {
    return;
  }
}

/** Cancel the edit: the text goes back into the queue it came from. */
function cancelQueueEdit() {
  const row = editingQueueRow();
  if (row === null) return;
  const text = draft().trim();
  if (!rewriteQueue(requeueAfterEdit(queue(), row, text === "" ? row.text : text))) return;
  editingQueueRow.set(null);
  draft.set("");
  dropDraftImages(draftImages());
}

/** T3 Code's "Send now": pull the row out of the queue and deliver it into the
 * running turn, or start a turn with it once the run has settled.
 *
 * While a run is going the daemon does this in one command: it knows the queue
 * item's id, and it re-sends the rest with the intent each one keeps, so the row
 * that leaves is marked as promoted rather than as the queue it came from. */
function sendQueuedNow(row: QueuedPrompt) {
  if (queueBusy()) return;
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
const dialogAnswer = signal("");
const dialogAnswerFor = signal<string | null>(null);
/** An answer is on its way to the daemon. The question leaves the row when the
 * daemon takes it, so this only covers the stretch before that. */
const dialogBusy = signal(false);

/** The question the thread on screen is blocked on, `null` when it is not blocked.
 * The runtime row owns it, so there is nothing here to clear: answering it, Pi
 * resolving its own timeout, and the process dying all take it away. */
const pendingDialog = computed(() => currentShell()?.pendingRuntimeRequest ?? null);

/** Answers the question Pi is blocked on, and lets the runtime row say it is gone.
 *
 * The daemon refuses an answer for a question it no longer holds — another window
 * got there first, or Pi's own timeout passed and it decided alone. Both are
 * answers rather than faults, and the daemon's words say which; the card goes away
 * either way, because the row says the question is gone. */
function answerDialog(answer: { cancelled?: boolean; confirmed?: boolean; value?: string }) {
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
function forgetEnvironmentState(environmentId: EnvironmentId): void {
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
function startEnvironments(): void {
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
      if (activeThreadId() === null) {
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
function openNotifiedThread(environmentId: EnvironmentId, threadId: string): void {
  if (commandsForEnvironment(environmentId) === null) {
    requestedThread.set({ environmentId, threadId });
    return;
  }
  openThread(threadId, environmentId);
}

/** Tries the environment on screen again. Its rows and its socket are its own, so
 * the other environments keep working while this one comes back. */
function retryStartup(): void {
  /* The banner is the local daemon's failure, so its Retry is the local daemon's;
   * with no local failure it retries the environment on screen. */
  const environmentId = startupFailure() !== null ? LOCAL_ENVIRONMENT : activeEnvironmentId();
  if (environmentId === LOCAL_ENVIRONMENT) startupFailure.set(null);
  void startEnvironment(environmentId);
}

/** The environment's own connection words, or this window's last command failure. */
const environmentErrorText = computed(() => {
  const session = environmentSession(activeEnvironmentId());
  return connectionError() !== "" ? connectionError() : (session?.error ?? "");
});

function copyStartupDetails(): void {
  void Clipboard.writeText(startupFailure()?.details ?? environmentErrorText());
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

  /* The platform reports the user's languages once the window is up, which
   * replaces whatever language the surface asked for while starting: the window's
   * own choice is put back on that report, and again on any later one, while
   * following the system keeps handing the window to it. */
  effect(() => {
    localeSettings();
    const chosen = appLanguage();
    setLocale(chosen === "system" ? null : chosen);
  });

  /* The work-mode chip labels itself from the agent's catalog, not from the id on
   * the row, so the catalog is read as soon as a thread is on screen. It costs one
   * command and starts nothing: a thread with no live agent answers with the
   * presets its agent is known to ship. */
  effect(() => {
    if (activeThreadId() === null) return;
    refreshWorkModes();
  });

  /* The composer's `/` list: the agent's catalog is asked for the first time a
   * draft starts naming a command, and hidden-again is forgotten as the word
   * changes. */
  effect(() => {
    const key = `${activeThreadId() ?? ""}:${commandQuery(draft()) ?? ""}`;
    if (key !== composerCommandsKey()) {
      composerCommandsKey.set(key);
      composerCommandsHidden.set(false);
    }
    if (commandQuery(draft()) !== null) refreshCommands();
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
    const generation = ++settingsReadGeneration;
    const daemon = commandsForEnvironment(environmentId);
    if (!opened || !ready || daemon === null) return;
    beginPiRead();
    void daemon.piProgram()
      .then((program) => {
        if (generation === settingsReadGeneration) notePiProgram(program);
      })
      .catch((error: unknown) => {
        if (generation === settingsReadGeneration)
          notePiRefusal(error instanceof Error ? error.message : String(error));
      });
  });

  const ticker = setInterval(() => {
    now.set(Date.now());
    const day = dayStartMs(Date.now());
    if (day !== transcriptDay()) transcriptDay.set(day);
  }, 1000);
  cleanup(() => {
    ++settingsReadGeneration;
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
    if (composerCommandsHidden() === false && slashRows() !== null) {
      // Leaving the list is what Esc means while it is open; the draft stays, so
      // the user can keep typing the line they were writing.
      composerCommandsHidden.set(true);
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
  }, { when: "always" });

  /* T3 Code's `thread.steerQueuedMessage` and `thread.editQueuedMessage`. */
  /* Both shortcuts address the card's rows. A steering prompt is not one of them:
   * it is already in the transcript, and pulling it out of Pi's queue is what Esc
   * does, which hands its words back to the composer along with the rest. */
  keymap.bind("mod+shift+enter", () => {
    const next = queuedFollowUps()[0];
    if (next !== undefined) sendQueuedNow(next);
  }, { when: "always" });
  keymap.bind("alt+up", () => {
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
          <Sidebar />
        </ResizablePanel>
        <ResizablePanel class="flex-col" style={{ backgroundColor: palette.background }}>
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
                <View testID="load-older-messages" accessibilityLabel={t("header.loadOlder")} onPress={() => { void loadOlderMessages(); }} style={{ paddingVertical: 10, alignItems: "center" }}>
                  <Text style={{ color: palette.mutedForeground, fontSize: 13 }}>{loadingMessages() ? t("header.loadingEarlier") : t("header.loadOlder")}</Text>
                </View>
              </If>
              <List
                testID="transcript"
                ref={(node) => { transcriptList = node; }}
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
        </ResizablePanel>
      </ResizablePanelGroup>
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
      <If when={sidebarPanel() === "filter"}>
        <SidebarProjectPanel
          anchor={projectFilterControl}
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
          environments={() => environmentSessions().map((session) => ({ id: session.id, label: session.id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : session.label, ready: session.status === "live" }))}
          groups={() => projectGroups()}
          currentProjectId={() => currentShell()?.project ?? projectId()}
          currentAgent={() => preferredAgent()}
          sessions={() => hostSessions()}
          sessionsProblem={() => hostSessionsProblem()}
          busy={() => projectActionBusy()}
          error={() => projectActionError()}
          onAgent={(_agent, environmentId) => loadHostSessions(environmentId)}
          onChoose={(id, agent, sessionId) => startNewThread(id, agent, sessionId)}
          onClose={closeSidebarPanel}
        />
      </If>
      <If when={settingsOpen()}>
        <SettingsDialog
          credentials={() => harnessCredentials()}
          credentialsProblem={() => harnessCredentialsProblem()}
          credentialsBusy={() => harnessCredentialsBusy()}
          credentialDraft={credentialDraft}
          onCredentialDraft={noteCredentialDraft}
          onSaveCredential={saveHarnessCredential}
          onClearCredential={clearHarnessCredential}
          onHarnessOpen={loadHarnessCredentials}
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
          anchor={modelControl}
          current={currentShell()?.model ?? null}
          currentLevel={currentShell()?.thinkingLevel ?? null}
          onPickModel={pickModel}
          onPickLevel={pickThinkingLevel}
          workMode={threadWorkMode}
          workOptions={availableWorkModes()}
          onPickWorkMode={pickWorkMode}
          onClose={closeModelPicker}
        />
      </If>
      <If when={permissionsMenu() === "composer"}>
        <PermissionsPopover
          anchor={showsWorkMode() ? permissionControl : modelControl}
          mode={threadWorkMode}
          options={availableWorkModes()}
          onPick={pickWorkMode}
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
      style={{ flexGrow: 1, flexShrink: 0, borderRightWidth: 1, borderRightColor: palette.sidebarBorder, backgroundColor: palette.sidebar }}
      onLayout={(event) => sidebarHeight.set(Math.round(event.bounds.size.height))}
    >
      <View desktop={{ windowDrag: true }} style={{ height: barHeight(), justifyContent: "center" }}>
        <SidebarBrand />
      </View>
      <View class="flex-row items-center gap-2 px-5 pb-4" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingBottom: 16 }}>
        <Image src={searchIcon} style={{ width: 16, height: 16, tintColor: palette.iconMuted, flexShrink: 0 }} />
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
        <IconButton src={filterIcon} label={t("sidebar.filter")} testID="sidebar-filter" ref={(node) => { projectFilterControl = node; }} tint={projectScope().length > 0 ? palette.updateForeground : undefined} onPress={() => sidebarPanel() === "filter" ? closeSidebarPanel() : openSidebarPanel("filter")} />
        <IconButton src={folderPlusIcon} label={t("sidebar.addProject")} testID="sidebar-add-project" disabled={connection() !== "ready" || projectActionBusy()} onPress={() => sidebarPanel() === "add" ? closeSidebarPanel() : openSidebarPanel("add")} />
        <IconButton src={composeIcon} label={t("sidebar.newThread")} testID="sidebar-new-thread" disabled={!environmentSessions().some((session) => session.status === "live") || projectActionBusy()} onPress={(event) => newThreadFromSidebar(event.modifiers.shift)} />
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
      <Scroll testID="thread-sidebar" class="flex-1" style={{ flex: 1, minHeight: 0 }}>
        <View class="gap-1 px-3" style={{ gap: 4, paddingHorizontal: 12 }}>
          <If when={pinned().length > 0}>
            <View testID="sidebar-pinned">
              <SectionHeader id="pinned" label={t("sidebar.pinned")} count={pinned().length} />
              <Each of={pinned()} key={(shell) => shell.id}>
                {(shell) => <ThreadRow shell={shell} />}
              </Each>
            </View>
          </If>
          <If when={idle().length > 0}>
            <SectionHeader id="active" label={t("sidebar.active")} count={idle().length} />
            <Each of={idle()} key={(shell) => shell.id}>
              {(shell) => <ThreadRow shell={shell} />}
            </Each>
          </If>
          <If when={environmentSessions().some((session) => projectedThreadPaging(session.id).cursor !== null)}>
            <View testID="load-more-threads" accessibilityLabel={t("sidebar.loadMore")} onPress={() => { void loadMoreThreads(); }} style={{ paddingVertical: 12, paddingHorizontal: 10 }}>
              <Text style={{ color: palette.mutedForeground, fontSize: 13 }}>{loadingThreads() ? t("sidebar.loading") : t("sidebar.loadMore")}</Text>
            </View>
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
              id="settled"
              label={t("sidebar.settled")}
              count={settled().listed.length + settled().olderCount}
              expanded={settledShelfOpen()}
              onToggle={() => settledShelfOpen.set(!settledShelfOpen())}
            />
            <Scroll testID="sidebar-settled-rows" style={{ maxHeight: shelfRowsMax(), minHeight: 0 }}>
              <Each of={settledRows()} key={(shell) => shell.id}>
                {(shell) => <ThreadRow shell={shell} />}
              </Each>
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
            <Scroll testID="sidebar-archived-rows" style={{ maxHeight: shelfRowsMax(), minHeight: 0 }}>
              <Each of={archivedRows()} key={(shell) => shell.id}>
                {(shell) => <ThreadRow shell={shell} />}
              </Each>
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
          tooltip={t("header.newThreadIn", { project: currentShell() ? projectTitle(currentShell()!.project) : draftProjectLabel() })}
          class="flex-row items-center"
          style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}
        >
          <Image src={nexoIcon} style={{ width: 14, height: 14, flexShrink: 0 }} />
          <Text
            style={{ color: palette.mutedForeground, fontSize: 14, fontWeight: "500", maxWidth: 160, numberOfLines: 1 }}
          >
            {(currentShell() ? projectTitle(currentShell()!.project) : draftProjectLabel())}
          </Text>
        </View>
        <Text style={{ color: palette.mutedForeground, fontSize: 14, flexShrink: 0 }}>/</Text>
        <View
          testID="thread-title"
          tooltip={currentShell()?.title ?? t("sidebar.newThread")}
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
      {/* T3 Code's `PanelLayoutControls`, at the header's right end: ghost toggles,
       * 28pt square, 16pt icon, 4pt apart. The thread details panel is the one
       * Nexo has; the terminal drawer and the right panel are shown disabled, the
       * way T3 Code shows a panel that is unavailable, rather than left out. */}
      <View
        class="flex-row items-center"
        style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}
      >
        <HeaderToggle
          id="thread-details"
          src={squareMenuIcon}
          label={t("header.threadDetails")}
          pressed={detailsOpen()}
          onPress={toggleDetails}
        />
        <HeaderToggle
          id="terminal-drawer"
          src={panelBottomIcon}
          label={t("header.terminalDrawer")}
          disabled
          unavailable={t("header.terminalUnavailable")}
          onPress={() => {}}
        />
        <HeaderToggle
          id="right-panel"
          src={panelRightIcon}
          label={t("header.rightPanel")}
          disabled
          unavailable={t("header.rightPanelUnavailable")}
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
/** A token count the way a meter reads it: whole thousands above 1k. */
function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return `${tokens}`;
}

function ThreadDetailsCard() {
  const shell = () => currentShell();
  /* What this thread has spent, once its agent has said. Pi reports nothing, so
   * the rows simply are not there. */
  const usage = () => {
    const s = shell();
    return s === null ? null : projectedUsage(s.id);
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
      <Scroll class="flex-1" style={{ flex: 1, minHeight: 0 }}>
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
  const off = props.disabled === true;
  return (
    <View
      testID={`header-toggle-${props.id}`}
      onPress={props.onPress}
      accessibilityLabel={props.label}
      accessibilityState={{ pressed: props.pressed === true, disabled: off }}
      disabled={off}
      tooltip={off ? (props.unavailable ?? t("header.unavailable", { label: props.label })) : props.label}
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
      <Image src={props.src} style={{ width: 16, height: 16, tintColor: off ? palette.secondaryLabel : palette.foreground }} />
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
function SteerMarker() {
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
function PromptFoldToggle(props: { row: () => TimelineRow }) {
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
function TurnActions(props: { row: () => TimelineRow }) {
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
function CopyPromptButton(props: { row: () => TimelineRow }) {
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
  return started === null
    ? t("transcript.working")
    : t("transcript.workingFor", { duration: formatWorkingDuration(now() - started) });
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
  const label = computed(() => (hover() ? palette.foreground : palette.mutedForeground));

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
function ToolRowView(props: { call: () => CallRow }) {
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
          <ThinkSweep base={() => headerGroup(`tool-summary-${call().id}`)} copy={headerCopy} />
        </If>
        <If when={!call().running}>{headerGroup(`tool-summary-${call().id}`)}</If>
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
    backgroundColor: palette.codeBackground,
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
      <Scroll style={{ maxHeight: TERMINAL_OUTPUT_MAX_HEIGHT, padding: 12, paddingLeft: 30 }}>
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
function IoCard(props: { call: () => CallRow }) {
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
          <Scroll style={{ flex: 1, minWidth: 0, maxHeight: 150 }}>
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
        <Scroll style={{ flex: 1, minWidth: 0, maxHeight: 150 }}>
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
            {t("transcript.emptyResponse")}
          </Text>
        ) : (
          <MarkdownBody
            text={row().text}
            testID={`assistant-text-${row().live ? LIVE_ROW_ID : row().id}`}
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
          style={{ color: palette.mutedForeground, fontSize: 12, fontVariant: ["tabular-nums"] }}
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
 * dashed edge, and each row can be sent now, edited, or removed. What the card
 * holds is `queuedFollowUps` — the prompts that wait for the whole turn, since a
 * steering prompt is already a row of the transcript.
 * Every signal is read where it is used, never held in a local: a component's
 * body runs once, and only these expressions re-run. */
function QueuedRuns() {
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
function QueueAction(props: {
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
        style={{ width: 56, height: 56, borderRadius: 10, backgroundColor: palette.muted }}
      />
      <View
        testID={`draft-image-remove-${props.image().id}`}
        accessibilityLabel={t("transcript.removeImage")}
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
  const running = () => runInFlight();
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
      {/* Background work: what the agent started that outlives the call which
       * started it, with the one action a person can take on it. */}
      <If when={backgroundJobs().length > 0}>
        <View
          testID="background-jobs"
          class="w-full flex-col"
          style={{ width: "100%", flexDirection: "column", gap: 6, paddingBottom: 8 }}
        >
          <Each of={backgroundJobs()} key={(job) => job.id}>
            {(job) => (
              <View
                testID={`background-job-${job().id}`}
                class="w-full flex-col"
                style={{
                  width: "100%",
                  flexDirection: "column",
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: withAlpha(palette.border, 0.7),
                  backgroundColor: withAlpha(palette.muted, 0.45),
                  overflow: "hidden",
                }}
              >
                <View
                  class="w-full flex-row items-center"
                  style={{
                    width: "100%",
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                  }}
                >
                  <WorkingSpinner
                    testID={`background-job-spinner-${job().id}`}
                    size={10}
                    tint={job().status === "running" ? palette.update : palette.mutedForeground}
                  />
                  <Text
                    style={{
                      color: palette.foreground,
                      fontSize: 12,
                      flexShrink: 1,
                      minWidth: 0,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                    }}
                  >
                    {job().label}
                  </Text>
                  {/* The line opens the log: a job is a status line until someone
                   * wants to read what it printed. */}
                  <View
                    testID={`background-job-toggle-${job().id}`}
                    onPress={() => toggleJobLog(job().id)}
                    hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.05) }}
                    style={{ flex: 1, minWidth: 0, borderRadius: 6, paddingHorizontal: 4, paddingVertical: 2 }}
                  >
                    <Text
                      testID={`background-job-line-${job().id}`}
                      style={{ color: palette.mutedForeground, fontSize: 11, minWidth: 0, numberOfLines: 1 }}
                    >
                      {`${job().status}${job().detail === null ? "" : ` · ${job().detail}`}${lastLine(job().output)}`}
                    </Text>
                  </View>
                  <If when={job().status === "running" || job().status === "stopping"}>
                    <View
                      testID={`background-job-kill-${job().id}`}
                      accessibilityLabel={t("jobs.stopLabel", { label: job().label })}
                      onPress={() => killBackgroundJob(job().id)}
                      hoverStyle={{ backgroundColor: withAlpha(palette.foreground, 0.08) }}
                      style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}
                    >
                      <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{t("jobs.stop")}</Text>
                    </View>
                  </If>
                </View>
                <If when={expandedJob() === job().id}>
                  <View
                    testID={`background-job-log-${job().id}`}
                    style={{
                      borderTopWidth: 1,
                      borderTopColor: withAlpha(palette.border, 0.5),
                      backgroundColor: withAlpha(palette.background, 0.6),
                    }}
                  >
                    <Scroll style={{ maxHeight: 200, paddingHorizontal: 10, paddingVertical: 8 }}>
                      <Text
                        style={{
                          color: palette.foreground,
                          fontSize: 11,
                          lineHeight: 16,
                          fontFamily: "monospace",
                        }}
                      >
                        {(jobLogs()[job().id] ?? (jobLogBusy() ? t("jobs.reading") : "")).trim() ||
                          (job().output ?? "").trim() ||
                          t("jobs.nothing")}
                      </Text>
                    </Scroll>
                  </View>
                </If>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* The `/` list sits on the composer's own card, where T3 Code puts its
       * command menu: the rows the agent advertises, filtered by the word being
       * typed. A pick completes the line rather than sending it. */}
      <If
        when={
          !composerCommandsHidden() &&
          activeThreadId() !== null &&
          slashRows() !== null &&
          (slashRows()?.length ?? 0) > 0
        }
      >
        <View
          testID="composer-commands"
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
          <Scroll style={{ maxHeight: 220 }}>
            <Each of={slashRows() ?? []} key={(command) => command.name}>
              {(command) => (
                <View
                  testID={`composer-command-${command().name}`}
                  accessibilityLabel={`/${command().name}`}
                  onPress={() => {
                    draft.set(completedDraft(command().name));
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
                    {`/${command().name}`}
                  </Text>
                  <If when={command().description !== ""}>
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
                      {command().description}
                    </Text>
                  </If>
                </View>
              )}
            </Each>
          </Scroll>
        </View>
      </If>
      <View
        testID="composer-card"
        class="w-full flex-col overflow-hidden"
        style={{
          width: "100%",
          borderRadius: 16,
          borderWidth: 1,
          borderColor: palette.border,
          backgroundColor: palette.card,
          backdropFilter: "blur(16px) saturate(1.08)",
          boxShadow: [
            { x: 0, y: 14, blur: 32, spread: -18, color: palette.shadow },
            { x: 0, y: 1, blur: 0, color: palette.glint, inset: true },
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
            placeholder={t("composer.askAnything")}
            multiline
            submitBehavior="submit"
            autoFocus
            style={{
              width: "100%",
              minHeight: MIN_EDITOR_HEIGHT,
              maxHeight: MAX_EDITOR_HEIGHT,
              padding: 4,
              color: palette.foreground,
              placeholderColor: palette.placeholder,
              caretColor: palette.primary,
              fontSize: 14,
              lineHeight: EDITOR_LINE_HEIGHT,
              backgroundColor: "transparent",
              borderWidth: 0,
            }}
          />
          <If when={notice() !== null}>
            <Text testID="composer-notice" style={{ color: palette.error, fontSize: 12, paddingHorizontal: 12, paddingBottom: 8 }}>{notice()}</Text>
          </If>
        </View>

        <View class="flex-row items-center w-full" style={{ flexDirection: "row", alignItems: "center", width: "100%", paddingHorizontal: 8, paddingBottom: 8 }}>
          <View
            testID="composer-attach"
            onPress={pickDraftImages}
            accessibilityLabel={t("composer.attachImages")}
            class="items-center justify-center"
            hoverStyle={{ backgroundColor: palette.accent }}
            activeStyle={{ backgroundColor: palette.accent }}
            style={{ width: 28, height: 28, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 8, marginRight: 8 }}
          >
            <Image src={paperclipIcon} style={{ width: 16, height: 16, tintColor: palette.mutedForeground, transform: "translateY(1px)" }} />
          </View>

          <If when={!ready()}>
            <Text style={{ color: connection() === "disconnected" ? palette.error : palette.mutedForeground, fontSize: 12, marginRight: 8 }}>
              {connection() === "disconnected" ? t("environment.unavailable") : t("environment.connectingToNexo")}
            </Text>
          </If>

          <View class="flex-1 flex-row items-center justify-end" style={{ flexDirection: "row", alignItems: "center", flex: 1, minWidth: 0, justifyContent: "flex-end", gap: 2 }}>
            <ComposerControl
              testID="model-control"
              ref={(node) => {
                modelControl = node;
              }}
              onPress={openModelPicker}
              onHoverChange={(hovered) => modelControlHover.set(hovered)}
              label={currentShell()?.model?.name ?? t("model.choose")}
              suffix={
                <ModelEffort
                  level={currentShell()?.thinkingLevel ?? null}
                  bright={modelMenuOpen() || modelControlHover()}
                />
              }
              icon={<PiMark size={16} {...agentMark(currentShell()?.agent ?? "pi")} />}
              maxWidth={224}
            />
            {/* T3 Code shows this chip only while the thread's mode differs from
             * the default: the presence of the chip is the signal that this thread
             * is not running Full access. It opens the same selector the picker's
             * footer does. */}
            <If when={showsWorkMode()}>
              <ComposerControl
                testID="permissions-control"
                ref={(node) => {
                  permissionControl = node;
                }}
                accessibilityLabel={t("permissions.prefix", { label: modeLabel(workModeOption(threadWorkMode())) })}
                onPress={openPermissionSelector}
                label={modeLabel(workModeOption(threadWorkMode()))}
                icon={
                  <Image
                    src={workModeOption(threadWorkMode()).icon}
                    style={{ width: 12, height: 12, tintColor: palette.mutedForeground }}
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
              accessibilityLabel={t("transcript.stop")}
              class="items-center justify-center"
              hoverStyle={{ backgroundColor: palette.error }}
              style={{
                width: 32,
                height: 32,
                flexShrink: 0,
                marginLeft: 8,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 16,
                backgroundColor: palette.error,
                boxShadow: [
                  { x: 0, y: 1, blur: 2, color: withAlpha(palette.error, 0.24) },
                  { x: 0, y: 1, blur: 0, color: palette.glint, inset: true },
                ],
              }}
            >
              <Image src={stopIcon} style={{ width: 12, height: 12, tintColor: palette.primaryForeground }} />
            </View>
          </If>
          <If when={!showStop()}>
            <View
              testID="composer-send"
              disabled={projectActionBusy()}
              onPress={() => dispatchPrompt(alternateModifier())}
              onPressDown={(event) => alternateModifier.set(event.modifiers.platform || event.modifiers.control)}
              onPressUp={() => alternateModifier.set(false)}
              accessibilityLabel={running() ? (mode() === "queue" ? t("transcript.queueMessage") : t("transcript.steerMessage")) : t("transcript.submitMessage")}
              class="items-center justify-center"
              hoverStyle={{ backgroundColor: ready() && hasDraft() ? withAlpha(palette.primary, 0.9) : palette.muted, transform: "scale(1.05)" }}
              style={{
                width: 32,
                height: 32,
                flexShrink: 0,
                marginLeft: 8,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 16,
                backgroundColor: ready() && hasDraft() ? palette.primary : palette.muted,
                transitionProperty: "background-color, transform",
                transitionDuration: 150,
                boxShadow: [
                  { x: 0, y: 1, blur: 2, color: ready() && hasDraft() ? withAlpha(palette.primary, 0.24) : "transparent" },
                  { x: 0, y: 1, blur: 0, color: palette.glint, inset: true },
                ],
              }}
            >
              <Image
                src={running() ? (mode() === "queue" ? listPlusIcon : cornerUpRightIcon) : arrowUpIcon}
                style={{ width: running() ? 16 : 14, height: running() ? 16 : 14, tintColor: ready() && hasDraft() ? palette.primaryForeground : palette.mutedForeground }}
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
        <Text style={{ color: palette.secondaryLabel, fontSize: 12 }}>
          {projectDirectory().split(/[\\/]/).pop() || t("workspace.title")}
        </Text>
        <If when={currentShell() !== null && (currentShell()!.branch !== null || currentShell()!.worktreePath !== null)}>
          <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>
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
  const tint = () => (worktreePath() !== null ? palette.secondaryLabel : palette.mutedForeground);
  return (
    <View
      onPress={() => {
        if (!interactive()) return;
        workspaceMenuOpen.set(!workspaceMenuOpen());
      }}
      accessibilityLabel={t("workspace.choose")}
      hoverStyle={{ backgroundColor: interactive() ? palette.accent : "transparent" }}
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
      style={{ position: "absolute", left: 8, bottom: 34, zIndex: 20, width: 300, borderRadius: 16, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.card, padding: 8 }}
    >
      <Text style={{ color: palette.secondaryLabel, fontSize: 11, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6 }}>{t("workspace.header")}</Text>
      <MenuRow
        iconSrc={folderIcon}
        iconTint={palette.mutedForeground}
        title={resolveCurrentWorkspaceLabel(null)}
        trailing={localChosen()}
        onPress={() => {
          draftEnvMode.set("local");
          workspaceMenuOpen.set(false);
        }}
      />
      <MenuRow
        iconSrc={folderGit2Icon}
        iconTint={palette.mutedForeground}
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
          iconTint={palette.mutedForeground}
          title={resolvePreviousWorktreeLabel(previous!)}
          onPress={() => {
            workspaceMenuOpen.set(false);
            usePreviousWorktree();
          }}
        />
      </If>
      <View style={{ height: 1, backgroundColor: palette.border, marginVertical: 8 }} />
      <MenuRow
        icon="↻"
        title={t("workspace.startFromRemoteTip")}
        trailing={startFromOrigin() ? t("workspace.on") : t("workspace.off")}
        onPress={() => startFromOrigin.set(!startFromOrigin())}
      />
      <If when={current !== null}>
        <MenuRow
          icon={"✕"}
          title={t("workspace.remove", { path: formatWorktreePathForDisplay(current!) })}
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
        borderColor: withAlpha(palette.primary, 0.35),
        backgroundColor: palette.card,
        paddingHorizontal: 14,
        paddingTop: 10,
        paddingBottom: 10,
      }}
    >
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: palette.foreground, fontSize: 13, fontWeight: "500" }}>
          {question().title ?? t("transcript.piAsking")}
        </Text>
        <If when={Number.isFinite(leftMs())}>
          <Text style={{ color: palette.secondaryLabel, fontSize: 12 }}>{t("transcript.answeringIn", { seconds: Math.max(0, Math.ceil(leftMs() / 1000)) })}</Text>
        </If>
      </View>
      <If when={question().message !== null}>
        <Text style={{ color: palette.mutedForeground, fontSize: 13, lineHeight: 19, paddingTop: 4 }}>{question().message}</Text>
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
            color: palette.foreground,
            caretColor: palette.primary,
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
        <DialogAction label={t("common.cancel")} disabled={() => dialogBusy()} onPress={() => answerDialog({ cancelled: true })} />
        <If when={question().kind === "confirm"}>
          <DialogAction label={t("common.confirm")} primary disabled={() => dialogBusy()} onPress={() => answerDialog({ confirmed: true })} />
        </If>
        <If when={needsText()}>
          <DialogAction label={t("transcript.answer")} primary disabled={() => dialogBusy()} onPress={() => answerDialog({ value: typed() })} />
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
  const fill = () => (props.destructive ? palette.destructive : palette.primary);
  return (
    <View
      testID={props.testID ?? `runtime-dialog-${props.label.toLowerCase()}`}
      onPress={props.onPress}
      accessibilityLabel={props.label}
      class="flex-row items-center"
      hoverStyle={{ backgroundColor: props.primary ? (props.destructive ? withAlpha(palette.destructive, 0.9) : withAlpha(palette.primary, 0.9)) : palette.accent }}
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
        borderColor: palette.border,
      }}
    >
      <Text style={{ color: off() ? palette.secondaryLabel : props.primary ? palette.primaryForeground : palette.mutedForeground, fontSize: 13 }}>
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

function WorktreeSetupCard() {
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
        <Text style={{ color: palette.secondaryLabel, fontSize: 12, paddingTop: 2 }}>
          {`${row().branch}${row().baseRef !== null ? ` ← ${row().baseRef}` : ""}`}
        </Text>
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
      <If when={stage().status !== "running"}>
        <Text style={{ color: color(), fontSize: 12, width: 12, textAlign: "center" }}>{glyph()}</Text>
      </If>
      <Text style={{ color: color(), fontSize: 12 }}>{setupStageLabel(stage().id)}</Text>
      <If when={stage().detail !== null}>
        <Text style={{ color: palette.secondaryLabel, fontSize: 11, numberOfLines: 1 }}>{stage().detail}</Text>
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
      hoverStyle={{ backgroundColor: palette.accent }}
      activeStyle={{ backgroundColor: palette.accent }}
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
          color: props.small ? palette.mutedForeground : withAlpha(palette.foreground, 0.8),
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

function SectionHeader(props: { id: string; label: string; count: number; expanded?: boolean; onToggle?: () => void }) {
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
    if (tone === "working") return palette.update;
    if (tone === "input") return palette.updateForeground;
    return palette.sidebarMutedForeground;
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
        backgroundColor: selected() ? palette.sidebarRowActive : "transparent",
        cursor: "pointer",
      }}
      /* The row on screen keeps its surface under the pointer; a hovered row does
       * not, so the two states stay apart. */
      hoverStyle={{ backgroundColor: selected() ? palette.sidebarRowActive : palette.sidebarRowHover }}
      focusVisibleStyle={{ boxShadow: [{ x: 0, y: 0, blur: 0, spread: 2, color: withAlpha(palette.primary, 0.75), inset: true }] }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 20 }}>
        <ProjectMark name={projectName(shell().project)} size={14} />
        {/* T3 Code keeps the pin left of the status slot: the time gives its place
         * to a wider control under the pointer, and nothing before it moves. */}
        <If when={shell().pinnedAt !== null}>
          <View
            testID={`sidebar-thread-pin-${shell().id}`}
            accessibilityLabel={t("threadMenu.unpin")}
            tooltip={t("threadMenu.unpin")}
            disabled={!canAct()}
            onPress={() => changeThreadState(shell().id, "unpin")}
            class="group"
            style={{ position: "relative", width: 14, height: 14, alignItems: "center", justifyContent: "center", cursor: "pointer" }}
          >
            <Image
              src={pinIcon}
              class="group-hover:opacity-0"
              style={{ width: 12, height: 12, tintColor: palette.updateForeground, transitionProperty: "opacity", transitionDuration: ROW_REVEAL_MS }}
            />
            <Image
              src={pinOffIcon}
              class="opacity-0 group-hover:opacity-100"
              style={{ position: "absolute", width: 12, height: 12, tintColor: palette.updateForeground, transitionProperty: "opacity", transitionDuration: ROW_REVEAL_MS }}
            />
          </View>
        </If>
        <Text style={{ flex: 1, minWidth: 0, color: palette.sidebarMutedForeground, fontSize: 12, numberOfLines: 1 }}>
          {projectName(shell().project)}
        </Text>
        <View style={{ position: "relative", height: 20, flexDirection: "row", alignItems: "center", justifyContent: "flex-end" }}>
          {/* The time, or the run it has in flight: T3 Code gives the row's state
           * this slot and the time only when there is nothing to report. */}
          <If when={run() === null}>
            <Text
              class="group-hover:opacity-0 group-focus-visible:opacity-0"
              style={{
                color: palette.sidebarMutedForeground,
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
                <WorkingSpinner size={12} tint={palette.update} />
              </If>
              <If when={run()?.tone !== "working"}>
                <Image src={runIcon()} style={{ width: 12, height: 12, tintColor: runTint() }} />
              </If>
              <Text style={{ color: runTint(), fontSize: 12, fontWeight: "500" }}>{run() === null ? "" : t(`transcript.run.${run()!.label}`)}</Text>
              <If when={run()?.startedAtMs !== null && run()?.tone !== "input"}>
                <Text style={{ color: palette.sidebarMutedForeground, fontSize: 12 }}>
                  {formatWorkingDuration(now() - (run()?.startedAtMs ?? now()))}
                </Text>
              </If>
            </View>
          </If>
          <If when={!archived()}>
            <View
              testID={`sidebar-thread-action-${shell().id}`}
              accessibilityLabel={settled() ? t("threadMenu.unsettle") : t("threadMenu.settle")}
              tooltip={settled() ? t("threadMenu.unsettle") : t("threadMenu.settle")}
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
        <Text style={{ flex: 1, minWidth: 0, color: palette.sidebarMutedForeground, fontSize: 12, numberOfLines: 1 }}>
          {shell().branch ?? shell().status}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
          {/* A local write in flight, not the run: the run is already the row's
           * top line, and one row does not need to say "busy" twice. */}
          <If when={pendingThreadActions().includes(shell().id)}>
            <WorkingSpinner testID={`sidebar-thread-busy-${shell().id}`} size={12} tint={palette.update} />
          </If>
          <If when={shell().environmentId !== LOCAL_ENVIRONMENT}>
            <Image testID={`sidebar-thread-environment-${shell().id}`} src={serverIcon} accessibilityLabel={t("sidebar.onEnvironment", { environment: environmentLabel(shell().environmentId) })}
              tooltip={environmentLabel(shell().environmentId)} style={{ width: 14, height: 14, tintColor: palette.sidebarMutedForeground }} />
          </If>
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

function IconGlyph(props: { src: ImageAsset; size?: number; tint?: string }) {
  return (
    <View class="h-8 w-8 shrink-0 items-center justify-center" style={{ width: 32, height: 32, flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
      <Image src={props.src} style={{ width: props.size ?? 17, height: props.size ?? 17, tintColor: props.tint ?? palette.iconMuted }} />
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
      <Image src={props.src} style={{ width: 17, height: 17, tintColor: props.tint ?? palette.iconMuted }} />
    </View>
  );
}

/* The window opens in the appearance and language the last one was left in.
 * Reading them is one storage read each, and mounting after it is what keeps a
 * light window from painting itself dark for a frame; until they land,
 * `nsh.json` `"appearance"` and the system's language are what a launch with
 * nothing kept should follow. */
void Promise.all([restoreThemeAppearance(), restoreAppLanguage()]).finally(() => mount(App));
