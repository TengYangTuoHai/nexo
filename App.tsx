import { cleanup, Clipboard, computed, createAnimatedValue, Easing, effect, Image, keymap, LayoutAnimation, List, mount, signal, Scroll, Text, View, windowSize } from "nsh";
import type { ImageAsset, JSX, ListRef, PressEvent, ViewRef } from "nsh";
import { Dialog, Input } from "nsh/base";
import { isAvailable, Menu, titleBar, Window } from "nsh/desktop";
import type { MenuItem } from "nsh/desktop";
import { Bootstrap, ProjectFolders } from "nexo/native";
import { DaemonClient, ticketFromBootstrap } from "./src/daemonClient";
import type { ConnectionState } from "./src/daemonClient";
import { DaemonCommands, DaemonFailure } from "./src/daemonCommands";
import { DEFAULT_PROJECT_ID } from "./src/protocol";
import type { Project } from "./src/protocol";
import { startupProblem } from "./src/startupProblem";
import type { StartupProblem } from "./src/startupProblem";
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
import { newThreadProject, nextThreadAfterClose, selectProjectScope, sidebarThreads } from "./src/sidebar";
import { sidebarThreadMenu } from "./src/sidebarThreadMenu";
import type { SidebarThreadAction } from "./src/sidebarThreadMenu";
import { SidebarThreadRename } from "./src/sidebarThreadRename";
import { AddProjectDialog } from "./src/addProjectDialog";
import { SidebarProjectPanel } from "./src/sidebarProjectPanel";
import type { SidebarPanelMode } from "./src/sidebarProjectPanel";
import { ModelEffort, ModelPicker, beginModelPicker } from "./src/modelPicker";
import {
  beginSettings,
  notePiDraft,
  notePiProgram,
  notePiRefusal,
  notePiSaving,
  piDraft,
  piSaving,
  SettingsPanel,
} from "./src/settingsPanel";
import {
  clearThinkingLevels,
  noteAvailableModels,
  noteThinkingLevels,
  setCatalogFetching,
  type PiModel,
} from "./src/modelCatalog";
import { activeThreadId, setActiveThread } from "./src/threads";
import type {
  ChatMessage,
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
  COLLAPSED_BODY_HEIGHT,
  COLLAPSED_FADE_HEIGHT,
  dayStartMs,
  formatPromptTime,
  formatPromptTimestampTooltip,
  formatWorkingDuration,
  LIVE_ROW_ID,
  liveThoughtLine,
  liveTimelineRow,
  showsSteerMarker,
  thoughtLabel,
  timelineRows,
  workRow,
} from "./src/timeline";
import type {
  ThoughtRow,
  TimelineRow,
  ToolAction,
  TranscriptRow as TranscriptItem,
  WorkCall,
  WorkRow,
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
import redo2Icon from "./assets/icons/redo-2.svg";
import brainIcon from "./assets/icons/brain.svg";
import eyeIcon from "./assets/icons/eye.svg";
import squarePenIcon from "./assets/icons/square-pen.svg";
import terminalIcon from "./assets/icons/terminal.svg";
import wrenchIcon from "./assets/icons/wrench.svg";
import refreshIcon from "./assets/icons/refresh.svg";
import searchIcon from "./assets/icons/search.svg";
import settingsIcon from "./assets/icons/settings.svg";
import shieldOffIcon from "./assets/icons/shield-off.svg";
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
if (isAvailable) Window.setTitleBar({ style: "hidden", height: BAR_HEIGHT });
/** The bar's height at the platform's actual value, which `setTitleBar` can round. */
const barHeight = () => titleBar().height || BAR_HEIGHT;
/** T3 Code's `--workspace-gutter` at `sm` and up: 1.25rem, the header's padding. */
const GUTTER = 20;
/** T3 Code's `--thread-details-panel-width`: 17.5rem. */
const DETAILS_WIDTH = 280;

/* The connection. One daemon serves every thread, so there is one socket, one
 * set of subscriptions, and one answer to "is the app usable". The daemon owns
 * the Pi processes: a thread's process is started where its row says it runs, and
 * the GUI never talks to Pi itself. */
const bootstrap = new Bootstrap();
let client: DaemonClient | null = null;
let commands: DaemonCommands | null = null;
/** The daemon's connection, mapped to what the UI says. `live` is the only state
 * where a prompt can go out; `down` says so plainly; everything else is still
 * coming up, which is what the composer's disabled state is for. */
function connectionOf(state: ConnectionState): string {
  if (state === "live") return "ready";
  if (state === "down") return "disconnected";
  return "starting";
}
/** The directory the app was launched in: the project's own checkout. A thread
 * in a worktree runs there instead, and a new thread starts back here. */
const homeDirectory = signal("");
/** Ticks so the working-exit grace and the row timestamps stay current. */
const now = signal(Date.now());
const draft = signal("");
const connection = signal("starting");
const connectionError = signal("");
/** A native startup failure is independent of command errors. Opening settings
 * must not overwrite its cause, and only a new startup attempt clears it. */
const startupFailure = signal<StartupProblem | null>(null);
/** Whether the thread on screen has a run going. Read from the daemon's row — the
 * run's status is what says so, including the `queued` stretch between a send and
 * Pi's `agent_start` — so there is no second, optimistic copy of it here. */
const busy = computed(() => {
  const id = activeThreadId();
  const shell = id === null ? null : projectedShell(id);
  return shell !== null && isThreadWorking(shell, now());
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
const sidebarPanel = signal<SidebarPanelMode | "add" | null>(null);
const projectScope = signal<string[]>([]);
const projectActionBusy = signal(false);
const projectActionError = signal("");
let projectFilterControl: ViewRef | null = null;
let newThreadControl: ViewRef | null = null;
/** The model picker, open or not. T3 Code's popover is placed against the
 * composer's own control, which hands over its view as its ref. The ref is a
 * plain variable, not a signal: it arrives during layout, and setting a signal
 * then would re-render the view that carries it. */
const modelMenuOpen = signal(false);
let modelControl: ViewRef | null = null;
/** Whether the pointer is over the model control. T3 Code brightens the trigger's
 * effort word with the trigger itself (`group-hover/model-trigger:text-foreground`),
 * and nsh's native hover style reaches one view, not its children, so the trigger
 * reports the pointer and the word follows it. */
const modelControlHover = signal(false);
/** Whether the settings panel is open, and the control it is placed against. What
 * the panel *shows* lives with it (`src/settingsPanel.tsx`): an overlay draws from
 * its own root, so a value handed to it as a prop would be the one it opened with. */
const settingsOpen = signal(false);
let settingsControl: ViewRef | null = null;
let transcriptList: ListRef | null = null;
const sidebarOpen = signal(true);
/** T3 Code's thread details panel, opened from the header's panel controls. */
const detailsOpen = signal(false);
/** A title edit belongs to one row and surface; sidebar edits never change the route. */
const renaming = signal<{ id: string; title: string; surface: "header" | "sidebar" } | null>(null);
const pendingThreadActions = signal<string[]>([]);
/** T3 Code reveals the title's chevron only while the pointer is over the title. */
const titleHover = signal(false);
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
/** Which tool-call groups are opened to their individual calls. T3 Code keeps this
 * per work group in its UI-state store; here it is keyed by the row's id. */
const expandedWorkGroups = signal<string[]>([]);
/** Which tool call's output is open, and which message's thinking is. T3 Code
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
const projectLabel = signal("this folder");
const projects = signal<Record<string, Project>>({});
const projectTitle = (id: string) => projects()[id]?.label ?? (id === projectId() ? projectLabel() : id);
const projectDirectory = () => {
  const shell = currentShell();
  return shell === null ? homeDirectory() : (projects()[shell.project]?.path ?? "");
};
const workspaceDirectory = () => currentShell()?.worktreePath ?? projectDirectory();
let registration: Promise<string> | null = null;
let projectGeneration = 0;
async function currentProject(daemon: DaemonCommands): Promise<string> {
  const selected = currentShell();
  if (selected !== null) return selected.project;
  if (projectId() !== null) return projectId()!;
  if (registration !== null) return registration;
  const pending = daemon.registerProject({ path: homeDirectory() }).then(project => {
    if (registration === pending) {
      projectId.set(project.id);
      projectLabel.set(project.label);
      projects.set({ ...projects(), [project.id]: project });
    }
    return project.id;
  });
  registration = pending;
  try { return await pending; } finally { if (registration === pending) registration = null; }
}
async function refreshProjects(daemon: DaemonCommands): Promise<void> {
  const generation = ++projectGeneration;
  await currentProject(daemon);
  if (generation !== projectGeneration || commands !== daemon) return;
  const known = await daemon.listProjects();
  if (generation !== projectGeneration || commands !== daemon) return;
  projects.set(Object.fromEntries(known.projects.map(project => [project.id, project])));
  probeWorkspace();
}

/** Opening a picker refreshes project metadata, including folders another window added. */
function openSidebarPanel(mode: SidebarPanelMode | "add"): void {
  if (projectActionBusy()) return;
  modelMenuOpen.set(false);
  settingsOpen.set(false);
  sidebarPanel.set(null);
  projectActionError.set("");
  sidebarPanel.set(mode);
  const daemon = commands;
  if (daemon !== null) {
    void refreshProjects(daemon).catch((error: unknown) => reportFailure("projects.list", error));
  }
}

function closeSidebarPanel(): void {
  sidebarPanel.set(null);
}

function selectSidebarProject(id: string | null, multiple: boolean): void {
  if (projectActionBusy()) return;
  if (sidebarPanel() === "filter") {
    projectScope.set(selectProjectScope(projectScope(), id, multiple));
    if (!multiple) closeSidebarPanel();
  } else if (id !== null) {
    startNewThread(id);
  }
}

function newThreadFromSidebar(useCurrent = false): void {
  if (connection() !== "ready" || projectActionBusy()) return;
  const target = newThreadProject(
    Object.values(projects()), projectScope(), currentShell()?.project ?? projectId(), useCurrent,
  );
  if (target !== null) startNewThread(target.id);
  else openSidebarPanel(Object.keys(projects()).length === 0 ? "add" : "new");
}

/** Both sidebar creation paths use the same project checkout and UI transition. */
async function createProjectThread(daemon: DaemonCommands, project: Project): Promise<void> {
  const created = await daemon.createThread({
    title: "New thread", projectId: project.id, workspace: project.path,
  });
  if (commands !== daemon) return;
  if (projectScope().length > 0 && !projectScope().includes(project.id)) projectScope.set([project.id]);
  search.set("");
  draft.set("");
  historyIndex.set(null);
  draftEnvMode.set("local");
  closeSidebarPanel();
  openThread(created.threadId);
}

/** Ask the window's native chooser first. Cancellation never reaches the daemon.
 * Re-adding a folder keeps its identity and opens its latest unsettled thread. */
async function chooseSidebarProject(): Promise<void> {
  const daemon = commands;
  if (daemon === null || connection() !== "ready" || projectActionBusy()) return;
  projectActionBusy.set(true);
  projectActionError.set("");
  try {
    const path = await new ProjectFolders().choose();
    if (path === null || commands !== daemon) return;
    const project = await daemon.registerProject({ path });
    if (commands !== daemon) return;
    ++projectGeneration;
    projects.set({ ...projects(), [project.id]: project });
    // Keep a deliberate scope, but reveal the project that was just opened.
    if (projectScope().length > 0) projectScope.set([project.id]);
    search.set("");
    const latest = allShells()
      .filter((shell) => shell.project === project.id && !isSettled(shell))
      .sort((left, right) => lastActivityMs(right) - lastActivityMs(left))[0];
    if (latest) {
      closeSidebarPanel();
      openThread(latest.id);
    } else {
      await createProjectThread(daemon, project);
    }
  } catch (error: unknown) {
    if (commands === daemon) {
      projectActionError.set(error instanceof Error ? error.message : String(error));
    }
  } finally {
    projectActionBusy.set(false);
  }
}
const loadingThreads = signal(false);
const loadingMessages = signal(false);
async function loadMoreThreads(): Promise<void> {
  const page = projectedThreadPaging();
  if (!commands || !page.cursor || loadingThreads()) return;
  loadingThreads.set(true);
  try { applyThreadPage(await commands.listThreads({ cursor: page.cursor, ...(page.projectId ? { projectId: page.projectId } : {}) }), page.cursor, page.generation); }
  catch (error) { reportFailure("threads.list", error); }
  finally { loadingThreads.set(false); }
}
async function loadOlderMessages(): Promise<void> {
  const id = activeThreadId();
  if (!commands || !id || loadingMessages()) return;
  const page = projectedMessagePaging(id);
  if (!page.cursor) return;
  loadingMessages.set(true);
  try { applyTranscriptPage(await commands.listMessages(id, { cursor: page.cursor }), page.cursor, page.generation); }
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

/* T3 Code's user turn (`TimelineUserMessageRow.tsx`): the bubble is
 * `--message-surface` — neutral-950 at 92% with white — with a 16pt radius
 * (`rounded-2xl`), 12pt of padding (`p-3`), and 6pt corners (`rounded-md`) on the
 * sides two of our own turns meet. Its text is `text-sm leading-relaxed` at 90% of
 * the foreground, the colour `--contrast-message-foreground` settles to. */
const MESSAGE_SURFACE = "#1e1e1e";
const MESSAGE_FOREGROUND = "rgba(245,245,245,0.9)";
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
const COLLAPSED_FADE_OVERLAY = `linear-gradient(to bottom, rgba(30,30,30,0), ${MESSAGE_SURFACE})`;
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
/** Muted text: T3 Code's `--muted-foreground`, used by meta lines and the working row. */
const MUTED = "#a3a3a3";
/** T3 Code's working row: a 24pt line (`h-6`) over a hairline of `--border`,
 * `pt-1 pb-2`, its label 14pt muted with tabular figures. */
const WORKING_LINE_HEIGHT = 24;
const WORKING_PADDING_TOP = 4;
const WORKING_PADDING_BOTTOM = 8;
const WORKING_BORDER = "rgba(255,255,255,0.08)";
/** nsh's `List` recycles rows near the viewport, like T3 Code's `LegendList`;
 * this is the height it assumes for a row it has not measured yet. */
const ESTIMATED_ROW_HEIGHT = 140;
/** T3 Code's `maintainScrollAtEnd`, as nsh's `autoscrollToBottomThreshold`: a
 * transcript at the end of its content — or within this many points of it —
 * stays there as a reply streams in; scrolled up, it holds what is on screen. */
const FOLLOW_END_THRESHOLD = 120;
/** T3 Code's work-log line (`WorkLogLine`): a 24pt row, a 16pt icon in a 24pt box,
 * 6pt of gap, one truncated line in `--secondary-label`, and 2pt of padding
 * (`px-0.5 py-0.5`) inside a block that keeps 8pt under it (`pb-2`). */
const WORK_LINE_HEIGHT = 24;
const WORK_ICON_SIZE = 16;
const WORK_GAP = 6;
const WORK_PADDING_X = 2;
const WORK_PADDING_Y = 2;
const WORK_BLOCK_GAP = 8;
/** `--secondary-label` and `--icon-muted` of T3 Code's dark theme, and the 40%
 * tool-error tint a failed call's icon takes (`failedToolIconClassName`). */
const SECONDARY_LABEL = "#8f8f8f";
const ICON_MUTED = "#a3a3a3";
const FAILED_TOOL_ICON = "rgba(252,165,165,0.4)";
/** The glyph each kind of tool call gets, T3 Code's `toolGroupSummaryIconName`. */
const WORK_ICONS: Record<ToolAction, ImageAsset> = {
  read: eyeIcon,
  edit: squarePenIcon,
  command: terminalIcon,
  search: searchIcon,
  other: wrenchIcon,
};
/** T3 Code's `WorkLogDetails`: what a work row opens to, indented past the icon
 * (`ms-7`), scrollable, and capped in height (`max-h-96`, `max-h-64` for a tool's
 * own output). */
const DETAILS_INDENT = 28;
const DETAILS_GAP = 12;
const OUTPUT_MAX_HEIGHT = 256;
const THOUGHT_MAX_HEIGHT = 384;
/** `--text-2xs` at `leading-relaxed`: the code face a tool's output is read in. */
const CODE_FONT_SIZE = 11;
const CODE_LINE_HEIGHT = 16.5;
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

/** The transcript lane's width, which decides where a grouped turn's actions sit. */
const laneWidth = signal(CONTENT_MAX_WIDTH);
/** The start of the current day. A turn's stamp is day-aware, so it changes when the
 * day does — not on every tick of the clock that keeps the sidebar's relative times
 * current, which would re-render every row's stamp once a second. */
const transcriptDay = signal(dayStartMs(Date.now()));

/** A row's letter badge, coloured per project. */
function badgeFor(project: string): { text: string; color: string; bg: string } {
  const letters = project
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
  const palette: Record<string, [string, string, string?]> = {
    nexo: ["#d9b23a", "#2a2412", "NO"],
    comfyui: ["#4cc3e8", "#15272f"],
  };
  const [color, bg, override] = palette[project.toLowerCase()] ?? ["#9a9aa0", "#1b1b1e"];
  return { text: override ?? (letters || "N"), color, bg };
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

/** Pi is inside a thought right now, which is what the thinking row shows for. The
 * projection says so by whether the row being written ends in a thinking block, so
 * there is no separate "is it thinking" flag to keep in step with the stream. */
const thinkingNow = computed(() => {
  const live = liveRow();
  return live !== null && live.thought !== null;
});

/** The calls this run is inside of right now: the ones whose result has not come
 * back, wherever they were written.
 *
 * Pi announces a call twice — in the assistant row that asked for it, and as the
 * tool starts — and either can come first, so a running call belongs to a row that
 * is still being written or to one already published. Both are the same fact to the
 * person watching: the run is inside that call. So the live work row is built from
 * the calls still running, not from the row being streamed, and the rows that asked
 * for them leave them to it rather than showing them twice.
 *
 * A run that is over ends the line even if a call never reported back (an abort
 * mid-call leaves it running): the daemon's run state is what says the run is going,
 * and a shimmer nobody is waiting on would lie. That is read from the row's run
 * status rather than from `busy()`, which follows the clock: a scan of the
 * transcript must not be paid for once a second. */
const runningCalls = computed(() => {
  const shell = currentShell();
  if (shell === null || shell.activityRunStatus === null) return [];
  const calls: ToolCallRow[] = [];
  for (const message of transcript()) {
    for (const call of message.calls ?? []) if (call.running) calls.push(call);
  }
  const live = liveRow();
  if (live !== null) {
    for (const call of live.calls) if (call.running) calls.push(call);
  }
  return calls;
});

/** The stored messages' rows: grouping, folds and stamps. Recomputed when the
 * transcript changes, not on every streamed token — those only move the live row.
 * A call the run is still inside belongs to the live row, not to both. */
const storedRows = computed(() =>
  timelineRows(transcript(), "", new Set(runningCalls().map((call) => call.id))),
);

/** The transcript as the list shows it: those rows, then the reply still being
 * written (T3 Code keeps one row for a streaming message while only its text grows). */
const transcriptRows = computed(() => {
  const rows = storedRows();
  const live = liveRow();
  const calls = runningCalls();
  if (live === null && calls.length === 0) return rows;
  const out = [...rows];
  if (live !== null && live.text !== "") out.push(liveTimelineRow(live.text));
  /* The calls the run has made so far sit under the reply that asked for them, as
   * they do once the message is stored. */
  if (calls.length > 0) {
    out.push(workRow(LIVE_ROW_ID, calls, true, calls[0]?.at ?? null));
  }
  return out;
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

function openThread(id: string) {
  // A newly created id can arrive in its response before the shell subscription.
  // Its thread snapshot supplies the row, just as it supplies the transcript.
  const leaving = activeThreadId();
  setActiveThread(id);
  cancelTitleMenu();
  renaming.set(null);
  connectionError.set("");
  /* A model picker belongs to the thread it was opened against: its thinking
   * levels are that thread's model's, and its anchor is the thread that is leaving. */
  modelMenuOpen.set(false);
  clearThinkingLevels();
  editingQueueRow.set(null);
  queueExpanded.set(false);

  if (leaving === id) return;
  probeWorkspace();
  const daemon = client;
  if (daemon === null) return;
  /* The old thread stops being read before the new one starts: the daemon drops a
   * subscription's cursor when it unsubscribes, and two live thread subscriptions
   * would both be handed transcripts. */
  daemon.unsubscribe(THREAD_SUBSCRIPTION);
  void daemon
    .subscribe(THREAD_SUBSCRIPTION, { kind: "thread", threadId: id })
    .then(() => {
      if (activeThreadId() === id && client === daemon) transcriptList?.scrollToEnd({ animated: false });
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
    modelMenuOpen.set(false);
    return;
  }
  const id = activeThreadId();
  const daemon = commands;
  if (id === null || daemon === null) {
    connectionError.set("There is no thread to pick a model for.");
    return;
  }
  beginModelPicker();
  setCatalogFetching(true);
  modelMenuOpen.set(true);
  void daemon
    .availableModels(id)
    .then((answer) => noteAvailableModels(answer.data))
    .then(() => daemon.availableThinkingLevels(id))
    .then((answer) => noteThinkingLevels(answer.data))
    .catch((error: unknown) => reportFailure("pi.availableModels", error));
}

/** Points this thread's session at one of Pi's models. The daemon re-reads the
 * session afterwards, so the row follows Pi's answer rather than a guess here. */
function pickModel(model: PiModel) {
  const id = activeThreadId();
  const daemon = commands;
  if (id === null || daemon === null) return;
  /* Thinking levels belong to the model, so the column cannot keep the old
   * model's, and the level Pi settles on after the switch is its answer to
   * report, not the one the thread had. */
  clearThinkingLevels();
  void daemon
    .setModel(id, model.provider, model.id)
    .then(() => daemon.availableThinkingLevels(id))
    .then((answer) => noteThinkingLevels(answer.data))
    .catch((error: unknown) => reportFailure("pi.setModel", error));
}

/** Sets the session's thinking level. Pi answers with success alone, so the level
 * the row mirrors comes back from the daemon's re-read of the session. */
function pickThinkingLevel(level: string) {
  const id = activeThreadId();
  const daemon = commands;
  if (id === null || daemon === null) return;
  void daemon
    .setThinkingLevel(id, level)
    .then(() => daemon.refreshState(id))
    .catch((error: unknown) => reportFailure("pi.setThinkingLevel", error));
}

/* The settings panel. One setting lives here: which Pi the daemon starts. It is
 * the daemon's row, read when the panel opens and written back through a command,
 * so two windows cannot end up running two different builds of Pi. */

/** Opens the panel against the sidebar's control, or closes it again.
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
  const daemon = commands;
  if (daemon === null || connection() !== "ready" || piSaving()) return;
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
          : `environment.setPiProgram could not be carried out: ${error instanceof Error ? error.message : String(error)}`,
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
    { label: "Rename thread", onSelect: startRename },
    isSettled(shell)
      ? { label: "Un-settle thread", onSelect: () => settle(shell.id, false) }
      : { label: "Settle thread", onSelect: () => settle(shell.id, true) },
    { type: "separator" },
    {
      label: "Copy path",
      onSelect: () => void Clipboard.writeText(shell.worktreePath ?? projects()[shell.project]?.path ?? ""),
    },
    ...(branch === null
      ? []
      : [{ label: "Copy branch", onSelect: () => void Clipboard.writeText(branch) }]),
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
    shell, project: projects()[shell.project], scope: projectScope(),
    canMutate: connection() === "ready" && !pendingThreadActions().includes(id),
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
      if (project) projectScope.set(projectScope().includes(project.id) ? [] : [project.id]);
      return;
    case "copy-path": copied = shell.worktreePath ?? project?.path ?? null; break;
    case "copy-branch": copied = shell.branch; break;
    case "copy-thread-id": copied = id; break;
    case "rename": startRename(id, "sidebar"); return;
    case "delete": askDeleteThread(id); return;
    case "settle": {
      const wasCurrent = activeThreadId() === id;
      const next = wasCurrent
        ? nextThreadAfterClose(sidebarThreads(allShells(), projects(), projectScope(), search(), now()), id)
        : null;
      runThreadCommand(id, "threads.settle", async (daemon) => {
        await daemon.settleThread(id);
        if (!wasCurrent || commands !== daemon || activeThreadId() !== id) return;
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
  if (connection() !== "ready" || pendingThreadActions().includes(id)) return;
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
    ? nextThreadAfterClose(sidebarThreads(allShells(), projects(), projectScope(), search(), now()), id)
    : null;
  const project = projectedShell(id)?.project ?? DEFAULT_PROJECT_ID;
  runThreadCommand(id, "threads.delete", async (daemon) => {
    await daemon.deleteThread(id);
    if (!wasCurrent || commands !== daemon || activeThreadId() !== id) return;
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
  if (id === null || connection() !== "ready" || pendingThreadActions().includes(id)) return;
  const shell = projectedShell(id);
  if (shell === null) return;
  renaming.set({ id: shell.id, title: shell.title, surface });
}

function commitRename(expectedId = renaming()?.id) {
  const edit = renaming();
  const daemon = commands;
  if (edit === null || edit.id !== expectedId || daemon === null || connection() !== "ready") return;
  renaming.set(null);
  const title = edit.title.trim();
  if (title === "" || title === projectedShell(edit.id)?.title) return;
  runThreadCommand(edit.id, "threads.rename", (current) => current.renameThread(edit.id, title));
}

/** A row has at most one local write in flight, including inline title edits. */
function runThreadCommand(id: string, method: string, action: (daemon: DaemonCommands) => Promise<unknown>): void {
  const daemon = commands;
  if (daemon === null || connection() !== "ready" || pendingThreadActions().includes(id)) return;
  pendingThreadActions.set([...pendingThreadActions(), id]);
  void action(daemon).catch((error: unknown) => {
    if (commands === daemon) reportFailure(method, error);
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
  const daemon = commands;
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
      if (generation !== workspaceProbeGeneration || daemon !== commands) return;
      isGitRepo.set(probe.isGitRepo);
      repoRoot.set(probe.repoRoot === "" ? directory : probe.repoRoot);
      repoBranch.set(probe.branch);
      return daemon.branches(probe.repoRoot === "" ? directory : probe.repoRoot);
    })
    .then((answer) => {
      if (answer && generation === workspaceProbeGeneration && daemon === commands) knownBranches.set(answer.branches);
    })
    .catch(() => {
      if (generation === workspaceProbeGeneration && daemon === commands) isGitRepo.set(false);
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
  const daemon = commands;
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
  const daemon = commands;
  if (id === null || shell === null || shell.worktreePath === null || daemon === null) return;
  void daemon
    .removeWorktree(id, repoRoot(), shell.worktreePath)
    .then(() => probeWorkspace())
    .catch((error: unknown) => reportFailure("workspace.removeWorktree", error));
}

function shorten(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 32 ? `${clean.slice(0, 32)}…` : clean || "New thread";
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
  connectionError.set(`${method} could not be carried out: ${detail}`);
}

/** Sends the draft, choosing how as T3 Code's composer does: a new turn while
 * idle, steering into the running one, or a queue for after it (⌘/Ctrl held). */
function dispatchPrompt(alternateModifier = false, text = draft()) {
  const prompt = text.trim();
  if (!prompt || connection() !== "ready" || projectActionBusy()) return;

  const tooLong = promptLengthError(text);
  if (tooLong !== null) {
    connectionError.set(tooLong);
    return;
  }
  const daemon = commands;
  if (daemon === null) return;

  const mode = resolveDispatchMode({ running: busy(), alternateModifier });
  if (mode === "send") {
    sendMessage(prompt);
    return;
  }

  const id = activeThreadId();
  if (id === null) {
    /* Steering needs a turn to steer into. With no thread on screen there is no
     * run, so this is a new one. */
    sendMessage(prompt);
    return;
  }
  const method = mode === "steer" ? "pi.steer" : "pi.followUp";
  const call = mode === "steer" ? daemon.steer(id, prompt) : daemon.followUp(id, prompt);
  void call
    .then(() => {
      draft.set("");
      historyIndex.set(null);
    })
    .catch((error: unknown) => reportFailure(method, error));
}

/** Puts a prompt into a thread, making the thread when there is none.
 *
 * The daemon owns the ordering this used to need help with: a thread aimed at a
 * new checkout is given the prompt in the same command that makes the checkout, so
 * it is sent once the runtime is up rather than by a client watching for the setup
 * to finish. Nothing here waits, and nothing here holds the prompt. */
function sendMessage(prompt: string, existingId?: string) {
  const daemon = commands;
  if (daemon === null || connection() !== "ready") return;

  /* Every prompt belongs to a thread; sending into a settled one brings it back. */
  let id = existingId ?? activeThreadId();
  if (id === null || projectedShell(id) === null) {
    void createAndSend(prompt);
    return;
  }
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
        prompt,
      })
      .then(() => {
        draftEnvMode.set("local");
        draft.set("");
        historyIndex.set(null);
        connectionError.set("");
      })
      .catch((error: unknown) => reportFailure("workspace.createWorktree", error));
    return;
  }

  void sendTo(daemon, id, prompt);
}

/** The thread's first prompt, in a thread that does not exist yet.
 *
 * A thread aimed at a new checkout is created without a workspace: the checkout is
 * what starts its process, and a runtime opened in the project's checkout first
 * would be stopped and restarted a moment later. */
async function createAndSend(prompt: string): Promise<void> {
  const daemon = commands;
  if (daemon === null) return;
  const wantsWorktree = draftEnvMode() === "worktree" && isGitRepo();
  const directory = projectDirectory();
  try {
    const created = await daemon.createThread({
      title: "New thread",
      projectId: await currentProject(daemon),
      ...(wantsWorktree ? {} : { workspace: directory }),
    });
    const id = created.threadId;
    setActiveThread(id);
    if (client !== null) await client.subscribe(THREAD_SUBSCRIPTION, { kind: "thread", threadId: id });
    if (wantsWorktree) {
      const branch = branchNameFromPrompt(prompt, knownBranches());
      await daemon.createWorktree({
        threadId: id,
        workspace: repoRoot(),
        branch,
        baseRef: repoBranch() ?? "HEAD",
        startFromOrigin: startFromOrigin(),
        prompt,
      });
      draftEnvMode.set("local");
    } else {
      await sendTo(daemon, id, prompt);
    }
  } catch (error: unknown) {
    reportFailure("threads.create", error);
  }
}

/** One turn into a thread that exists, and the title its prompt gives it.
 *
 * The rename goes first: `threads.rename` also names Pi's session, so the session
 * and the row are called the same thing before the turn starts. The transcript row
 * for the prompt is the daemon's — it records what it sent and answers Pi's echo
 * with the intent it went out with — so nothing here writes one. */
async function sendTo(daemon: DaemonCommands, threadId: string, prompt: string): Promise<void> {
  if (projectedShell(threadId)?.title === "New thread") {
    await daemon.renameThread(threadId, shorten(prompt));
  }
  draft.set("");
  historyIndex.set(null);
  connectionError.set("");
  const answer = await daemon.send(threadId, prompt);
  if (activeThreadId() === threadId && commands === daemon) transcriptList?.scrollToEnd({ animated: false });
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
function startNewThread(targetProjectId?: string) {
  const daemon = commands;
  if (daemon === null || connection() !== "ready" || projectActionBusy()) return;
  const target = projects()[targetProjectId ?? currentShell()?.project ?? projectId() ?? ""];
  if (!target) {
    openSidebarPanel("new");
    return;
  }
  projectActionBusy.set(true);
  projectActionError.set("");
  cancelTitleMenu();
  renaming.set(null);
  connectionError.set("");
  modelMenuOpen.set(false);
  editingQueueRow.set(null);
  queueExpanded.set(false);
  void (async () => {
    try {
      await createProjectThread(daemon, target);
    } catch (error: unknown) {
      if (commands === daemon) {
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
  const daemon = commands;
  if (id === null || daemon === null) return;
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
  const daemon = commands;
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
  const daemon = commands;
  if (id === null || daemon === null) return;
  if (busy()) {
    queueBusy.set(true);
    void daemon
      .queueSteer(id, row.id)
      .catch((error: unknown) => reportFailure("pi.queueSteer", error))
      .then(() => queueBusy.set(false));
    return;
  }
  const promoted = promoteQueued(queue(), row);
  rewriteQueue(promoted.rewrite, () => sendMessage(promoted.text, id));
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
  const daemon = commands;
  if (id === null || question === null || daemon === null || dialogBusy()) return;
  dialogBusy.set(true);
  dialogAnswerFor.set(question.id);
  void daemon
    .answerDialog(id, question.id, answer)
    .catch((error: unknown) => reportFailure("pi.answerDialog", error))
    .then(() => dialogBusy.set(false));
}

/* The connection's one start path.
 *
 * The daemon is found or started by the bootstrap, which is the only part that may
 * wait for a process: `ensure` can take seconds on a cold start, and it is a
 * promise so the window keeps drawing. The project is registered after the socket
 * opens, because a thread's process starts in its project's checkout and the daemon
 * has to know this checkout's path to answer that at all — the script side has no
 * other way to name it.
 *
 * One shell subscription carries the sidebar; the thread on screen gets its own.
 * Nothing here polls: the daemon pushes whole entities, and the projection replaces
 * its rows as they arrive. */
let connectionGeneration = 0;
async function connect(): Promise<void> {
  const generation = ++connectionGeneration;
  connection.set("starting");
  startupFailure.set(null);
  connectionError.set("");
  const paths = JSON.parse(bootstrap.paths()) as { workingDirectory?: string; stateDir?: string };
  const directory = paths.workingDirectory ?? "";
  homeDirectory.set(directory);

  const ensured = JSON.parse(await bootstrap.ensure()) as { ok?: boolean; code?: string; message?: string };
  if (generation !== connectionGeneration) return;
  if (!ensured.ok) {
    connection.set("disconnected");
    startupFailure.set(startupProblem(ensured, paths.stateDir));
    return;
  }

  let initialized = false;
  const daemon = new DaemonClient({
    ticket: async () => {
      const readiness = JSON.parse(await bootstrap.ensure()) as { ok?: boolean; message?: string };
      if (!readiness.ok) throw new Error(readiness.message ?? "The daemon could not be started.");
      return ticketFromBootstrap(bootstrap);
    },
    onSnapshot: (snapshot) => {
      applySnapshot(snapshot);
      /* A window shows one thread, so the first snapshot of the rows decides which
       * one — the top of the list, which is the thread most recently worth looking
       * at. A daemon with no threads leaves the composer on its empty lane. */
      if (activeThreadId() === null) {
        const first = projectedThreadIds()[0];
        if (first !== undefined) openThread(first);
      }
      probeWorkspace();
    },
    onUpdate: applyEvents,
    onStoreChanged: () => {
      client?.unsubscribe(THREAD_SUBSCRIPTION);
      clearProjection();
      ++projectGeneration;
      ++workspaceProbeGeneration;
      projects.set({});
      projectScope.set([]);
      closeSidebarPanel();
      setActiveThread(null);
      projectId.set(null);
      registration = null;
    },
    onState: (state, detail) => {
      connection.set(connectionOf(state));
      if (state === "live") connectionError.set("");
      if (state === "live" && initialized && commands !== null) {
        void refreshProjects(commands).catch((error: unknown) => reportFailure("projects.list", error));
      }
      /* The daemon's words about a socket that went down are the useful ones; a
       * reconnect in progress is not an error to show over the transcript. */
      if (state === "down") connectionError.set(detail);
    },
    onResync: (_subscriptionId, reason) => {
      connectionError.set(`The daemon asked for a fresh snapshot (${reason}).`);
    },
  });
  client = daemon;
  commands = new DaemonCommands(daemon);

  await daemon.start();
  await refreshProjects(commands);
  initialized = true;
  await daemon.subscribe(SHELL_SUBSCRIPTION, { kind: "shell", projectId: null });
}

/** Once a client exists it owns reconnection and pending command receipts. A
 * manual bootstrap retry must never replace that client or resend its actions. */
function retryStartup(): void {
  if (client !== null || connection() === "starting") return;
  startConnection();
}

function startConnection(): void {
  const generation = connectionGeneration + 1;
  void connect().catch((error: unknown) => {
    if (generation !== connectionGeneration) return;
    const message = error instanceof Error ? error.message : String(error);
    if (client === null) {
      connection.set("disconnected");
      startupFailure.set(startupProblem({ message }));
    } else {
      connectionError.set(message);
    }
  });
}

function copyStartupDetails(): void {
  void Clipboard.writeText(startupFailure()?.details ?? connectionError());
}

function App() {
  startConnection();

  // The overlay has its own reactive root. Re-read when an open panel reconnects,
  // and discard a response from an earlier open or connection generation.
  effect(() => {
    const opened = settingsOpen();
    const ready = connection() === "ready";
    const generation = ++settingsReadGeneration;
    const daemon = commands;
    if (!opened || !ready || daemon === null) return;
    beginSettings();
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
    ++connectionGeneration;
    ++settingsReadGeneration;
    clearInterval(ticker);
    const daemon = client;
    client = null;
    commands = null;
    /* The daemon outlives the window — another window may have it open — so this
     * closes our socket and nothing else. */
    if (daemon !== null) void daemon.stop();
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
    if (modelMenuOpen()) {
      modelMenuOpen.set(false);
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

  return (
    <View class="flex-1 flex-row bg-[#030303] text-[#ededed]" style={{ backgroundColor: "#030303" }}>
      <View style={{ width: sidebarOpen() ? 350 : 0, flexShrink: 0, overflow: "hidden" }}>
        <Sidebar />
      </View>
      <View class="flex-1 min-w-0 flex-col" style={{ flex: 1, minWidth: 0, backgroundColor: "#030303" }}>
        <TopBar />
        <View
          class="flex-1 min-h-0 items-center justify-center px-6"
          style={{ flex: 1, minHeight: 0, paddingLeft: 24, paddingRight: 24, position: "relative" }}
          onLayout={(event) => laneHeight.set(event.bounds.size.height)}
        >
          <If when={transcript().length === 0}>
            <View class="w-full items-center" style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, alignItems: "center" }}>
              <Text style={{ color: "#f4f4f4", fontSize: 30, fontWeight: "400", letterSpacing: -0.75, textAlign: "center", lineHeight: 36 }}>
                {`What should we build in ${currentShell() ? projectTitle(currentShell()!.project) : projectLabel()}?`}
              </Text>
              <View style={{ paddingTop: 8, paddingBottom: 20 }}>
                <Text style={{ color: "#a1a1a1", fontSize: 14 }}>or start without a project</Text>
              </View>
              <Composer />
            </View>
          </If>
          <If when={transcript().length > 0}>
            <View
              class="w-full flex-1 min-h-0 justify-end"
              style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, flex: 1, minHeight: 0 }}
              onLayout={(event) => laneWidth.set(event.bounds.size.width)}
            >
              {/* T3 Code's timeline: a virtualized list whose rows carry their own
               * spacing, opening and closing with 16pt of their own. nsh's `List`
               * recycles the rows near the viewport (its `LegendList`), and
               * `maintainVisibleContentPosition` is its `maintainScrollAtEnd`. */}
              <If when={activeThreadId() !== null && projectedMessagePaging(activeThreadId()!).cursor !== null}>
                <View testID="load-older-messages" accessibilityLabel="Load older messages" onPress={() => { void loadOlderMessages(); }} style={{ paddingVertical: 10, alignItems: "center" }}>
                  <Text style={{ color: "#a1a1aa", fontSize: 13 }}>{loadingMessages() ? "Loading earlier messages…" : "Load older messages"}</Text>
                </View>
              </If>
              <List
                testID="transcript"
                ref={(node) => { transcriptList = node; }}
                each={transcriptRows()}
                initialScrollIndex={Math.max(0, transcriptRows().length - 1)}
                keyExtractor={(row) => row.id}
                estimatedItemSize={ESTIMATED_ROW_HEIGHT}
                maintainVisibleContentPosition={{ autoscrollToBottomThreshold: FOLLOW_END_THRESHOLD }}
                style={{ flex: 1, minHeight: 0 }}
                contentStyle={{ paddingTop: TIMELINE_INSET, paddingBottom: TIMELINE_INSET }}
                footer={() => (
                  <>
                    <ThinkingRow />
                    <WorkingRow />
                  </>
                )}
              >
                {(item) => <TimelineCell item={item} />}
              </List>
              <QueuedRuns />
              <Composer />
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
          <View testID="startup-failure" style={{ marginHorizontal: 24, marginBottom: 12, borderRadius: 12, borderWidth: 1, borderColor: "#5a3434", backgroundColor: "#241414", padding: 16, gap: 8 }}>
            <Text style={{ color: "#f0b0a8", fontSize: 14, fontWeight: "500" }}>{startupFailure()?.title ?? ""}</Text>
            <Text style={{ color: "#f0b0a8", fontSize: 13 }}>{startupFailure()?.message ?? ""}</Text>
            <View style={{ flexDirection: "row", gap: 16 }}>
              <View testID="startup-retry" onPress={retryStartup}><Text style={{ color: "#f4f4f4", fontSize: 13 }}>Retry connection</Text></View>
              <View testID="startup-copy-details" onPress={copyStartupDetails}><Text style={{ color: "#f4f4f4", fontSize: 13 }}>Copy details</Text></View>
            </View>
          </View>
        </If>
        <If when={startupFailure() === null && connectionError().length > 0}>
          <View class="mx-6 mb-3 rounded-xl border border-[#5a3434] bg-[#241414] px-4 py-3" style={{ marginLeft: 24, marginRight: 24, marginBottom: 12, borderRadius: 12, borderWidth: 1, borderColor: "#5a3434", backgroundColor: "#241414", paddingHorizontal: 16, paddingVertical: 12 }}>
            <Text style={{ color: "#f0b0a8", fontSize: 13 }}>{connectionError()}</Text>
          </View>
        </If>
      </View>
      <If when={sidebarPanel() === "add"}>
        <AddProjectDialog
          busy={() => projectActionBusy()}
          error={() => projectActionError()}
          onChooseFolder={() => { void chooseSidebarProject(); }}
          onClose={closeSidebarPanel}
        />
      </If>
      <Each of={sidebarPanel() === "filter" || sidebarPanel() === "new" ? [sidebarPanel() as SidebarPanelMode] : []} key={(mode) => mode}>
        {(mode) => <SidebarProjectPanel
          anchor={mode() === "filter" ? projectFilterControl : newThreadControl}
          mode={mode()}
          projects={() => Object.values(projects())}
          scope={() => projectScope()}
          busy={() => projectActionBusy()}
          error={() => projectActionError()}
          onSelect={selectSidebarProject}
          onAddProject={() => openSidebarPanel("add")}
          onClose={closeSidebarPanel}
        />}
      </Each>
      <If when={settingsOpen()}>
        <SettingsPanel
          anchor={settingsControl}
          connection={() => connection()}
          startupProblem={() => startupFailure()}
          canRetry={() => client === null && connection() === "disconnected"}
          onRetry={retryStartup}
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
          onClose={() => modelMenuOpen.set(false)}
        />
      </If>
      <DeleteThreadDialog />
    </View>
  );
}

function Sidebar() {
  const shells = computed(allShells);
  const view = computed(() => sidebarThreads(shells(), projects(), projectScope(), search(), now()));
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

  return (
    <View class="shrink-0 flex-col border-r border-[#1c1c1e] bg-black" style={{ width: 350, flexGrow: 1, flexShrink: 0, borderRightWidth: 1, borderRightColor: "#1c1c1e", backgroundColor: "#050505" }}>
      <View
        desktop={{ windowDrag: true }}
        class="flex-row items-center gap-4"
        style={{
          height: barHeight(),
          flexDirection: "row",
          alignItems: "center",
          gap: 13,
          paddingLeft: titleBar().left + 8,
          paddingRight: 20,
        }}
      >
        <IconButton src={sidebarIcon} label="Hide sidebar" onPress={toggleSidebar} />
        <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Image src={nexoIcon} style={{ width: 22, height: 22 }} />
          <Text style={{ color: "#eeeeef", fontSize: 16, fontWeight: "600" }}>Nexo</Text>
        </View>
        <IconButton src={arrowLeftIcon} label="Back" onPress={() => {}} />
        <IconButton src={arrowRightIcon} label="Forward" onPress={() => {}} />
      </View>
      <View class="flex-row items-center gap-2 px-5 pb-4" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingBottom: 16 }}>
        <Image src={searchIcon} style={{ width: 16, height: 16, tintColor: "#8b8b91", flexShrink: 0 }} />
        <Input
          testID="thread-search"
          value={search()}
          onChange={(event) => search.set(event.value)}
          placeholder="Search"
          style={{ flex: 1, height: 34, color: "#c4c4c8", fontSize: 15, backgroundColor: "transparent", padding: 0, borderWidth: 0 }}
        />
        <If when={search().length > 0}>
          <IconButton src={xIcon} label="Clear search" testID="sidebar-clear-search" onPress={() => search.set("")} />
        </If>
        <IconButton src={filterIcon} label="Filter" testID="sidebar-filter" ref={(node) => { projectFilterControl = node; }} tint={projectScope().length > 0 ? "#8caff5" : undefined} onPress={() => sidebarPanel() === "filter" ? closeSidebarPanel() : openSidebarPanel("filter")} />
        <IconButton src={folderPlusIcon} label="Add project" testID="sidebar-add-project" disabled={connection() !== "ready" || projectActionBusy()} onPress={() => sidebarPanel() === "add" ? closeSidebarPanel() : openSidebarPanel("add")} />
        <IconButton src={composeIcon} label="New thread" testID="sidebar-new-thread" ref={(node) => { newThreadControl = node; }} disabled={connection() !== "ready" || projectActionBusy()} onPress={(event) => newThreadFromSidebar(event.modifiers.shift)} />
      </View>
      <If when={projectScope().length > 0}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 22, paddingBottom: 8 }}>
          <Text testID="sidebar-project-scope" style={{ flex: 1, color: "#a4bbec", fontSize: 12, numberOfLines: 1 }}>
            {projectScope().map(projectTitle).join(", ")}
          </Text>
          <View testID="sidebar-clear-scope" accessibilityLabel="Show all projects" onPress={() => projectScope.set([])} style={{ padding: 4 }}>
            <Text style={{ color: "#99999f", fontSize: 13 }}>×</Text>
          </View>
        </View>
      </If>
      <Scroll testID="thread-sidebar" class="flex-1" style={{ flex: 1 }}>
        <View class="gap-1 px-3" style={{ gap: 4, paddingHorizontal: 12, flexGrow: 1 }}>
          <If when={pinned().length > 0}>
            <View testID="sidebar-pinned">
              <SectionHeader label="Pinned" count={pinned().length} />
              <Each of={pinned()} key={(shell) => shell.id}>
                {(shell) => <ThreadRow shell={shell} working={isThreadWorking(shell(), now())} />}
              </Each>
            </View>
          </If>
          <If when={idle().length > 0}>
            <SectionHeader label="Active" count={idle().length} />
            <Each of={idle()} key={(shell) => shell.id}>
              {(shell) => <ThreadRow shell={shell} working={false} />}
            </Each>
          </If>
          {/* The shelves hang off the bottom: this spacer is `margin-top: auto`. */}
          <If when={hasShelf()}>
            <View style={{ flexGrow: 1, minHeight: 0 }} />
          </If>
          <If when={working().length > 0}>
            <SectionHeader
              label="Working"
              count={working().length}
              expanded={workingShelfOpen()}
              onToggle={() => workingShelfOpen.set(!workingShelfOpen())}
            />
            <Each of={workingRows()} key={(shell) => shell.id}>
              {(shell) => <ThreadRow shell={shell} working />}
            </Each>
          </If>
          <If when={settled().listed.length > 0}>
            <SectionHeader
              label="Settled"
              count={settled().listed.length + settled().olderCount}
              expanded={settledShelfOpen()}
              onToggle={() => settledShelfOpen.set(!settledShelfOpen())}
            />
            <Each of={settledRows()} key={(shell) => shell.id}>
              {(shell) => <ThreadRow shell={shell} working={false} />}
            </Each>
            <If when={settledShelfOpen() && settled().olderCount > 0}>
              <Text style={{ color: "#6c6c72", fontSize: 12, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 10 }}>
                {`${settled().olderCount} older settled threads`}
              </Text>
            </If>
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
            <Each of={archivedRows()} key={(shell) => shell.id}>
              {(shell) => <ThreadRow shell={shell} working={false} />}
            </Each>
            <If when={archivedShelfOpen() && archived().olderCount > 0}>
              <Text style={{ color: "#6c6c72", fontSize: 12, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 10 }}>
                {`${archived().olderCount} older archived threads`}
              </Text>
            </If>
          </If>
          <If when={projectedThreadPaging().cursor !== null}>
            <View testID="load-more-threads" accessibilityLabel="Load more threads" onPress={() => { void loadMoreThreads(); }} style={{ paddingVertical: 12, paddingHorizontal: 10 }}>
              <Text style={{ color: "#a1a1aa", fontSize: 13 }}>{loadingThreads() ? "Loading threads…" : "Load more threads"}</Text>
            </View>
          </If>
          <If when={connection() === "ready" && view().total === 0}>
            <Text style={{ color: "#6c6c72", fontSize: 13, paddingHorizontal: 10, paddingTop: 14, lineHeight: 20 }}>
              {projectedThreadIds().length === 0 ? "No threads yet. Create a thread or send a prompt." : "No threads match the current filters."}
            </Text>
          </If>
        </View>
      </Scroll>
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
            borderTopColor: "#1a1a1c",
          }}
        >
          <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <IconButton
              src={settingsIcon}
              label="Settings"
              testID="sidebar-settings"
              ref={(node) => {
                settingsControl = node;
              }}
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
            style={{ color: "#a3a3a3", fontSize: 14, fontWeight: "500", maxWidth: 160, numberOfLines: 1 }}
          >
            {(currentShell() ? projectTitle(currentShell()!.project) : projectLabel())}
          </Text>
        </View>
        <Text style={{ color: "#a3a3a3", fontSize: 14, flexShrink: 0 }}>/</Text>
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
              style={{ color: "#ededed", fontSize: 14, fontWeight: "500", flexShrink: 1, numberOfLines: 1 }}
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
                color: "#ededed",
                fontSize: 14,
                backgroundColor: "transparent",
                borderWidth: 1,
                borderColor: "rgba(52,107,241,0.5)",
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
                style={{ width: 14, height: 14, flexShrink: 0, tintColor: "#a3a3a3" }}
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
        borderColor: "rgba(255,255,255,0.10)",
        backgroundColor: "rgba(12,12,12,0.82)",
        backdropFilter: "blur(16px) saturate(1.08)",
        boxShadow: [
          { x: 0, y: 14, blur: 32, spread: -18, color: "rgba(0,0,0,0.75)" },
          { x: 0, y: 1, blur: 0, color: "rgba(255,255,255,0.05)", inset: true },
        ],
      }}
    >
      <Scroll class="flex-1" style={{ flex: 1, minHeight: 0 }}>
        {/* A scroll view takes the height it is given, not its content's, so the content
         * is measured and the card sized to it — T3 Code measures the card's content the
         * same way, to decide how much of it the room leaves room for. */}
        <View onLayout={(event) => detailsContent.set(event.bounds.size.height)}>
          <If when={shell() === null}>
            <Text style={{ color: "#6c6c72", fontSize: 13, lineHeight: 20, paddingHorizontal: 14, paddingTop: 12 }}>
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
        borderTopColor: "rgba(255,255,255,0.07)",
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
          ...(props.tint === null ? {} : { tintColor: props.tint ?? "#8f8f95" }),
        }}
      />
      <Text
        style={{
          color: "rgba(237,237,237,0.82)",
          fontSize: 13,
          fontWeight: "500",
          flexShrink: 1,
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
      <If when={props.trailing !== undefined}>
        <Text style={{ color: "#8f8f95", fontSize: 12, fontWeight: "500", flexShrink: 0 }}>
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
      hoverStyle={{ backgroundColor: "rgba(255,255,255,0.04)" }}
      style={{
        width: 28,
        height: 28,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 8,
        backgroundColor: props.pressed === true ? "rgba(255,255,255,0.04)" : "transparent",
      }}
    >
      <Image src={props.src} style={{ width: 16, height: 16, tintColor: off ? "#6f6f75" : "#c6c6ca" }} />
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
function UserTurn(props: { row: TimelineRow }) {
  const row = props.row;
  /** A turn followed by another of ours puts its actions beside it, so the pair
   * stays one block; narrow lanes have no room, and keep them underneath. */
  const floats = () => row.groupedWithNext && laneWidth() >= ACTIONS_FLOAT_MIN_LANE;
  const revealed = () => (hoveredRow() === row.id ? 1 : 0);
  return (
    <View
      testID={`turn-user-${row.id}`}
      style={{
        flexDirection: "column",
        alignItems: "flex-end",
        gap: 4,
        paddingBottom: row.groupedWithNext ? ROW_JOINT_GAP : ROW_GAP,
      }}
      onMouseEnter={() => hoveredRow.set(row.id)}
      onMouseLeave={() => {
        if (hoveredRow() === row.id) hoveredRow.set(null);
      }}
    >
      <If when={showsSteerMarker(row)}>
        <SteerMarker />
      </If>
      <View
        style={{
          position: "relative",
          minWidth: 0,
          maxWidth: TURN_MAX_WIDTH,
          padding: BUBBLE_PADDING,
          backgroundColor: MESSAGE_SURFACE,
          borderRadius: BUBBLE_RADIUS,
          /* The corner where two of our turns meet takes the joint's 6pt, so the
           * pair reads as one stack of bubbles. */
          borderTopRightRadius: row.groupedWithPrevious ? BUBBLE_JOINT_RADIUS : BUBBLE_RADIUS,
          borderBottomRightRadius: row.groupedWithNext ? BUBBLE_JOINT_RADIUS : BUBBLE_RADIUS,
        }}
      >
        <PromptBody row={row} />
        <If when={row.collapsible}>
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
      <Image src={redo2Icon} style={{ width: 12, height: 12, tintColor: "#a3a3a3" }} />
      <Text style={{ color: "#a3a3a3", fontSize: 12 }}>Steer</Text>
    </View>
  );
}

/** The prompt itself: 14pt at 1.625 leading, the colour T3 Code's markdown body
 * settles to on the message surface. A prompt over 600 characters or 8 lines folds
 * to `max-h-44`, its last 28pt fading out behind a mask. */
function PromptBody(props: { row: TimelineRow }) {
  const folded = () => props.row.collapsible && !expandedPrompts().includes(props.row.id);
  return (
    <View
      style={{
        position: "relative",
        ...(folded() ? { maxHeight: COLLAPSED_BODY_HEIGHT, overflow: "hidden" as const } : {}),
      }}
    >
      <Text
        style={{
          color: MESSAGE_FOREGROUND,
          fontSize: PROMPT_FONT_SIZE,
          lineHeight: PROMPT_LINE_HEIGHT,
          fontVariant: ["tabular-nums"],
        }}
      >
        {props.row.text}
      </Text>
      <If when={folded()}>
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: COLLAPSED_FADE_HEIGHT,
            backgroundImage: COLLAPSED_FADE_OVERLAY,
          }}
        />
      </If>
    </View>
  );
}

/** T3 Code's `Show full message` / `Show less`: a ghost-muted `xs` button, 24pt
 * tall, pulled 4pt left of the row's right edge. */
function PromptFoldToggle(props: { row: TimelineRow }) {
  const open = () => expandedPrompts().includes(props.row.id);
  return (
    <View
      testID={`turn-fold-${props.row.id}`}
      onPress={() => togglePromptFold(props.row.id)}
      accessibilityLabel={open() ? "Show less" : "Show full message"}
      hoverStyle={{ backgroundColor: "rgba(255,255,255,0.04)" }}
      style={{
        height: 24,
        marginLeft: -4,
        paddingHorizontal: 7,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: "#a3a3a3", fontSize: 12 }}>{open() ? "Show less" : "Show full message"}</Text>
    </View>
  );
}

/** What a turn offers: when it was sent, and its text on the clipboard. T3 Code
 * adds `Edit from here` and a prompt link; nexo has no checkpoints to rewind to and
 * no host to link a prompt to, so neither is faked. */
function TurnActions(props: { row: TimelineRow }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <If when={props.row.at !== null}>
        <Text
          testID={`turn-time-${props.row.id}`}
          tooltip={formatPromptTimestampTooltip(props.row.at)}
          style={{ color: "#a3a3a3", fontSize: 12, fontVariant: ["tabular-nums"] }}
        >
          {formatPromptTime(props.row.at, transcriptDay())}
        </Text>
      </If>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        <CopyPromptButton row={props.row} />
      </View>
    </View>
  );
}

/** T3 Code's `MessageCopyButton`: a 24pt ghost button whose icon turns to a check
 * while the copy is acknowledged. */
function CopyPromptButton(props: { row: TimelineRow }) {
  const copied = () => copiedRow() === props.row.id;
  return (
    <View
      testID={`turn-copy-${props.row.id}`}
      onPress={() => copyPrompt(props.row.id, props.row.text)}
      accessibilityLabel="Copy message"
      tooltip={copied() ? "Copied" : "Copy message"}
      hoverStyle={{ backgroundColor: "rgba(255,255,255,0.04)" }}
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
        style={{ width: 12, height: 12, tintColor: copied() ? "#c6c6ca" : "#a3a3a3" }}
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
        const item = row();
        if (item.kind === "work") return <WorkRowView row={item} />;
        if (item.kind === "thought") return <ThoughtRowView row={item} />;
        return item.role === "user" ? <UserTurn row={item} /> : <AssistantTurn row={item} />;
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
          borderBottomColor: WORKING_BORDER,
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

/** T3 Code's thinking row: while Pi is thinking, the work-log line saying what it
 * is thinking about — the first line of it, `liveThoughtLine`, or the plain word
 * before there is anything to say. */
function ThinkingRow() {
  return (
    <If when={thinkingNow()}>
      <View style={{ width: "100%", paddingBottom: WORK_BLOCK_GAP }}>
        <WorkLine
          icon={brainIcon}
          label={liveThoughtLine(liveRow()?.thought ?? "") || "Thinking"}
          testId="thinking-row"
          at={null}
          rowId="thinking"
          shimmer
        />
      </View>
    </If>
  );
}

/** T3 Code's thinking row for a message that is already stored: one line saying
 * there was thinking, opened to what the model wrote. */
function ThoughtRowView(props: { row: ThoughtRow }) {
  const row = props.row;
  const label = thoughtLabel(row.texts.length);
  const open = () => expandedThoughts().includes(row.id);
  return (
    <View
      style={{ width: "100%", paddingBottom: row.continuesWorkLog ? 0 : WORK_BLOCK_GAP }}
      onMouseEnter={() => hoveredRow.set(row.id)}
      onMouseLeave={() => {
        if (hoveredRow() === row.id) hoveredRow.set(null);
      }}
    >
      <View
        testID={row.id}
        accessibilityLabel={label}
        onPress={() => toggleOpen(expandedThoughts, (ids) => expandedThoughts.set(ids), row.id)}
      >
        <WorkLine
          icon={brainIcon}
          label={label}
          testId={`thought-label-${row.id}`}
          at={row.at}
          rowId={row.id}
        />
      </View>
      <If when={open()}>
        <Scroll
          testID={`thought-details-${row.id}`}
          style={{ marginLeft: DETAILS_INDENT, paddingRight: DETAILS_INDENT, maxHeight: THOUGHT_MAX_HEIGHT }}
        >
          <Each of={row.texts} key={(_text, index) => index}>
            {(text) => (
              <Text
                style={{
                  color: MESSAGE_FOREGROUND,
                  fontSize: PROMPT_FONT_SIZE,
                  lineHeight: PROMPT_LINE_HEIGHT,
                  marginBottom: DETAILS_GAP,
                }}
              >
                {text()}
              </Text>
            )}
          </Each>
        </Scroll>
      </If>
    </View>
  );
}

/** One work-log line: a 16pt icon in a 24pt box, 6pt of gap, one truncated line,
 * and the row's stamp at its end once the pointer is over the row. */
function WorkLine(props: {
  icon: ImageAsset;
  label: string;
  testId: string;
  at: number | null;
  rowId: string;
  failed?: boolean;
  shimmer?: boolean;
}) {
  return (
    <View
      style={{
        minHeight: WORK_LINE_HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        gap: WORK_GAP,
        paddingHorizontal: WORK_PADDING_X,
        paddingVertical: WORK_PADDING_Y,
      }}
    >
      <View
        style={{
          width: WORK_LINE_HEIGHT,
          height: WORK_LINE_HEIGHT,
          flexShrink: 0,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Image
          src={props.icon}
          style={{
            width: WORK_ICON_SIZE,
            height: WORK_ICON_SIZE,
            tintColor: props.failed ? FAILED_TOOL_ICON : ICON_MUTED,
          }}
        />
      </View>
      <If when={props.shimmer}>
        <LiveLabel label={props.label} testId={props.testId} />
      </If>
      <If when={!props.shimmer}>
        <Text
          testID={props.testId}
          style={{
            color: SECONDARY_LABEL,
            fontSize: PROMPT_FONT_SIZE,
            lineHeight: PROMPT_LINE_HEIGHT,
            flexShrink: 1,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.label}
        </Text>
      </If>
      <If when={props.at !== null}>
        <Text
          style={{
            color: ICON_MUTED,
            fontSize: 12,
            fontVariant: ["tabular-nums"],
            marginLeft: "auto",
            flexShrink: 0,
            opacity: hoveredRow() === props.rowId ? 1 : 0,
            transitionProperty: "opacity",
            transitionDuration: ACTIONS_REVEAL_MS,
          }}
        >
          {formatPromptTime(props.at, transcriptDay())}
        </Text>
      </If>
    </View>
  );
}

/** A message's tool calls: one line for a single call, a summary line for a group
 * that opens to its calls when pressed (T3 Code's `work` and `work-toggle` rows).
 * A call opens again, one step further, to what it printed (`WorkLogDetails`). */
function WorkRowView(props: { row: WorkRow }) {
  const row = props.row;
  const group = row.calls.length > 1;
  const single = group ? undefined : row.calls[0];
  const open = () => expandedWorkGroups().includes(row.id);
  const at = row.at;
  const failed = row.calls.some((call) => call.failed);
  return (
    <View
      style={{ width: "100%", paddingBottom: row.continuesWorkLog ? 0 : WORK_BLOCK_GAP }}
      onMouseEnter={() => hoveredRow.set(row.id)}
      onMouseLeave={() => {
        if (hoveredRow() === row.id) hoveredRow.set(null);
      }}
    >
      <View
        testID={row.id}
        accessibilityLabel={row.summary}
        onPress={() => {
          if (group) {
            toggleOpen(expandedWorkGroups, (ids) => expandedWorkGroups.set(ids), row.id);
          } else if (single !== undefined) {
            toggleOpen(expandedCalls, (ids) => expandedCalls.set(ids), single.id);
          }
        }}
      >
        <WorkLine
          icon={WORK_ICONS[row.action]}
          label={row.summary}
          testId={`work-label-${row.id}`}
          at={at}
          rowId={row.id}
          failed={failed}
          shimmer={row.live}
        />
      </View>
      <If when={!group && single !== undefined && expandedCalls().includes(single.id)}>
        <CallOutput call={single!} />
      </If>
      <If when={group && open()}>
        <Each of={row.calls} key={(call) => call.id}>
          {(call) => (
            <>
              <View
                accessibilityLabel={call().label}
                onPress={() => toggleOpen(expandedCalls, (ids) => expandedCalls.set(ids), call().id)}
              >
                <WorkLine
                  icon={WORK_ICONS[call().action]}
                  label={call().label}
                  testId={`work-call-${call().id}`}
                  at={at}
                  rowId={row.id}
                  failed={call().failed}
                />
              </View>
              <If when={expandedCalls().includes(call().id)}>
                <CallOutput call={call()} />
              </If>
            </>
          )}
        </Each>
      </If>
    </View>
  );
}

/** What a call printed, under it: T3 Code's `WorkLogDetails` around the tool
 * output — indented past the icon, scrollable, in the code face. */function CallOutput(props: { call: WorkCall }) {
  const call = props.call;
  return (
    <Scroll
      testID={`work-details-${call.id}`}
      style={{
        marginLeft: DETAILS_INDENT,
        paddingRight: DETAILS_INDENT,
        maxHeight: OUTPUT_MAX_HEIGHT,
      }}
    >
      <Text
        style={{
          color: SECONDARY_LABEL,
          fontFamily: "monospace",
          fontSize: CODE_FONT_SIZE,
          lineHeight: CODE_LINE_HEIGHT,
        }}
      >
        {call.output ?? (call.running ? "Still running." : "(no output)")}
      </Text>
    </Scroll>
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
          color: SECONDARY_LABEL,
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
              color: MESSAGE_FOREGROUND,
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
 * still streaming carries no meta line; a finished one shows `(empty response)`. */
function AssistantTurn(props: { row: TimelineRow }) {
  const row = props.row;
  return (
    <View
      style={{ width: "100%", paddingBottom: row.live ? ROW_GAP_NO_META : ROW_GAP }}
      onMouseEnter={() => hoveredRow.set(row.id)}
      onMouseLeave={() => {
        if (hoveredRow() === row.id) hoveredRow.set(null);
      }}
    >
      <View style={{ paddingHorizontal: ROW_PADDING_X, paddingVertical: ROW_PADDING_Y }}>
        <Text
          testID={`assistant-text-${row.id}`}
          style={{ color: MESSAGE_FOREGROUND, fontSize: PROMPT_FONT_SIZE, lineHeight: PROMPT_LINE_HEIGHT }}
        >
          {row.text === "" && !row.live ? "(empty response)" : row.text}
        </Text>
        <If when={!row.live}>
          <AssistantMeta row={row} />
        </If>
      </View>
    </View>
  );
}

/** The line under a finished reply: copy, then when it landed. T3 Code keeps it
 * invisible until the pointer is over the row, and it is the row's hover that
 * reveals it, not the line's own. */
function AssistantMeta(props: { row: TimelineRow }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        marginTop: META_MARGIN_TOP,
        opacity: hoveredRow() === props.row.id ? 1 : 0,
        transitionProperty: "opacity",
        transitionDuration: ACTIONS_REVEAL_MS,
      }}
    >
      <CopyPromptButton row={props.row} />
      <If when={props.row.at !== null}>
        <Text
          testID={`turn-time-${props.row.id}`}
          tooltip={formatPromptTimestampTooltip(props.row.at)}
          style={{ color: MUTED, fontSize: 12, fontVariant: ["tabular-nums"] }}
        >
          {formatPromptTime(props.row.at, transcriptDay())}
        </Text>
      </If>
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
            <Text style={{ color: "#a1a1a1", fontSize: 12 }}>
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
          borderColor: isEditingQueueRow(props.row) ? "rgba(52,107,241,0.6)" : "rgba(161,161,161,0.4)",
          borderRadius: 16,
          paddingHorizontal: 12,
          paddingVertical: 8,
        }}
      >
        <Text
          style={{
            color: isEditingQueueRow(props.row) ? "#ededee" : "#a1a1a1",
            fontSize: 14,
            lineHeight: 20,
          }}
        >
          {props.row.text}
        </Text>
      </View>
      <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 2, paddingRight: 4 }}>
        <Text style={{ color: "#6c6c72", fontSize: 11, paddingHorizontal: 4 }}>
          {props.row.kind === "steering" ? "This turn" : "After it"}
        </Text>
        <If when={isEditingQueueRow(props.row)}>
          <Text style={{ color: "#a1a1a1", fontSize: 12, paddingHorizontal: 4 }}>Editing in the composer</Text>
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
  const tint = () => (props.disabled?.() === true ? "#5c5c62" : "#a1a1a1");
  return (
    <View
      onPress={props.onPress}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      class="flex-row items-center"
      hoverStyle={{ backgroundColor: "rgba(255,255,255,0.05)" }}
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

function Composer() {
  const ready = () => connection() === "ready";
  const running = () => busy();
  const hasDraft = () => draft().trim() !== "";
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
          borderColor: "rgba(255,255,255,0.05)",
          backgroundColor: "#0e0e0e",
          backdropFilter: "blur(16px) saturate(1.08)",
          boxShadow: [
            { x: 0, y: 14, blur: 32, spread: -18, color: "rgba(0,0,0,0.75)" },
            { x: 0, y: 1, blur: 0, color: "rgba(255,255,255,0.03)", inset: true },
          ],
        }}
      >
        <View class="w-full" style={{ width: "100%", paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 }}>
          <Input
            testID="composer-input"
            readonly={projectActionBusy()}
            value={draft()}
            onChange={(event) => {
              draft.set(event.value);
              historyIndex.set(null);
            }}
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
              color: "#f4f4f4",
              placeholderColor: "#a1a1a1",
              caretColor: "#346bf1",
              fontSize: 14,
              lineHeight: EDITOR_LINE_HEIGHT,
              backgroundColor: "transparent",
              borderWidth: 0,
            }}
          />
          <If when={tooLong() !== null}>
            <Text style={{ color: "#df3c3c", fontSize: 12, paddingHorizontal: 12, paddingBottom: 8 }}>{tooLong()}</Text>
          </If>
        </View>

        <View class="flex-row items-center w-full" style={{ flexDirection: "row", alignItems: "center", width: "100%", paddingHorizontal: 8, paddingBottom: 8 }}>
          <View
            onPress={() => connectionError.set("File attachments will be added after the Pi RPC chat path.")}
            accessibilityLabel="Attach files"
            class="items-center justify-center"
            hoverStyle={{ backgroundColor: "rgba(255,255,255,0.04)" }}
            activeStyle={{ backgroundColor: "rgba(255,255,255,0.04)" }}
            style={{ width: 28, height: 28, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 8, marginRight: 8 }}
          >
            <Image src={paperclipIcon} style={{ width: 16, height: 16, tintColor: "#a1a1a1", transform: "translateY(1px)" }} />
          </View>

          <If when={!ready()}>
            <Text style={{ color: connection() === "disconnected" ? "#df3c3c" : "#a1a1a1", fontSize: 12, marginRight: 8 }}>
              {connection() === "disconnected" ? "Nexo service unavailable" : "Connecting to Nexo…"}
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
            <ComposerControl
              onPress={() => connectionError.set("Pi runs with its own permissions; Nexo cannot change them yet.")}
              label="Full access"
              icon={<Image src={shieldOffIcon} style={{ width: 12, height: 12, tintColor: "#a1a1a1" }} />}
              small
            />
          </View>

          <If when={showStop()}>
            <View
              testID="composer-stop"
              onPress={stopRun}
              accessibilityLabel="Stop generation"
              class="items-center justify-center"
              hoverStyle={{ backgroundColor: "#df3c3c" }}
              style={{
                width: 32,
                height: 32,
                flexShrink: 0,
                marginLeft: 8,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 16,
                backgroundColor: "#ca3737",
                boxShadow: [
                  { x: 0, y: 1, blur: 2, color: "rgba(223,60,60,0.24)" },
                  { x: 0, y: 1, blur: 0, color: "rgba(255,255,255,0.16)", inset: true },
                ],
              }}
            >
              <Image src={stopIcon} style={{ width: 12, height: 12, tintColor: "#ffffff" }} />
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
              hoverStyle={{ backgroundColor: ready() && hasDraft() ? "#2f60d9" : "#2a2a2a", transform: "scale(1.05)" }}
              style={{
                width: 32,
                height: 32,
                flexShrink: 0,
                marginLeft: 8,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 16,
                backgroundColor: ready() && hasDraft() ? "#346bf1" : "#2a2a2a",
                transitionProperty: "background-color, transform",
                transitionDuration: 150,
                boxShadow: [
                  { x: 0, y: 1, blur: 2, color: ready() && hasDraft() ? "rgba(52,107,241,0.24)" : "transparent" },
                  { x: 0, y: 1, blur: 0, color: "rgba(255,255,255,0.16)", inset: true },
                ],
              }}
            >
              <Image
                src={running() ? (mode() === "queue" ? listPlusIcon : cornerUpRightIcon) : arrowUpIcon}
                style={{ width: running() ? 16 : 14, height: running() ? 16 : 14, tintColor: ready() && hasDraft() ? "#ffffff" : "#a1a1a1" }}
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
        <Text style={{ color: "#6c6c72", fontSize: 12 }}>
          {projectDirectory().split(/[\\/]/).pop() || "Workspace"}
        </Text>
        <If when={currentShell() !== null && (currentShell()!.branch !== null || currentShell()!.worktreePath !== null)}>
          <Text style={{ color: "#a1a1a1", fontSize: 12 }}>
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
  const tint = () => (worktreePath() !== null ? "#6c6c72" : "#a1a1a1");
  return (
    <View
      onPress={() => {
        if (!interactive()) return;
        workspaceMenuOpen.set(!workspaceMenuOpen());
      }}
      accessibilityLabel="Choose workspace"
      hoverStyle={{ backgroundColor: interactive() ? "rgba(255,255,255,0.05)" : "transparent" }}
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
      class="absolute z-20 rounded-2xl border border-[#29292b] bg-[#141415] p-2"
      style={{ position: "absolute", left: 8, bottom: 34, zIndex: 20, width: 300, borderRadius: 16, borderWidth: 1, borderColor: "#29292b", backgroundColor: "#141415", padding: 8 }}
    >
      <Text style={{ color: "#6c6c72", fontSize: 11, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6 }}>WORKSPACE</Text>
      <MenuRow
        iconSrc={folderIcon}
        iconTint="#a7a7ad"
        title={resolveCurrentWorkspaceLabel(null)}
        trailing={localChosen()}
        onPress={() => {
          draftEnvMode.set("local");
          workspaceMenuOpen.set(false);
        }}
      />
      <MenuRow
        iconSrc={folderGit2Icon}
        iconTint="#a7a7ad"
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
          iconTint="#a7a7ad"
          title={resolvePreviousWorktreeLabel(previous!)}
          onPress={() => {
            workspaceMenuOpen.set(false);
            usePreviousWorktree();
          }}
        />
      </If>
      <View style={{ height: 1, backgroundColor: "#262629", marginVertical: 8 }} />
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
        borderColor: "rgba(52,107,241,0.35)",
        backgroundColor: "#101014",
        paddingHorizontal: 14,
        paddingTop: 10,
        paddingBottom: 10,
      }}
    >
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: "#ededed", fontSize: 13, fontWeight: "500" }}>
          {question().title ?? "Pi is asking"}
        </Text>
        <If when={Number.isFinite(leftMs())}>
          <Text style={{ color: "#6c6c72", fontSize: 12 }}>{`answering itself in ${Math.max(0, Math.ceil(leftMs() / 1000))}s`}</Text>
        </If>
      </View>
      <If when={question().message !== null}>
        <Text style={{ color: "#a1a1a1", fontSize: 13, lineHeight: 19, paddingTop: 4 }}>{question().message}</Text>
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
            color: "#ededed",
            caretColor: "#346bf1",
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
  const fill = () => (props.destructive ? "#c8493f" : "#346bf1");
  return (
    <View
      testID={props.testID ?? `runtime-dialog-${props.label.toLowerCase()}`}
      onPress={props.onPress}
      accessibilityLabel={props.label}
      class="flex-row items-center"
      hoverStyle={{ backgroundColor: props.primary ? (props.destructive ? "#d5544a" : "#2f60d9") : "rgba(255,255,255,0.06)" }}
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
        borderColor: "rgba(255,255,255,0.08)",
      }}
    >
      <Text style={{ color: off() ? "#5c5c62" : props.primary ? "#ffffff" : "#a1a1a1", fontSize: 13 }}>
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
        backdropStyle={{ backgroundColor: "#00000080" }}
        onOpenChange={(event) => { if (!event.open) deletingThread.set(null); }}
        style={{ position: "absolute", top: Math.max(80, windowSize().height * 0.22), alignSelf: "center", width: 430, maxWidth: "92%", borderRadius: 16, borderWidth: 1, borderColor: "#343438", backgroundColor: "#171719", padding: 18, gap: 9 }}
      >
        <Text testID="delete-thread-title" style={{ color: "#ededf0", fontSize: 15, lineHeight: 21 }}>
          {`Delete "${shell()?.title ?? ""}"?`}
        </Text>
        <Text testID="delete-thread-detail" style={{ color: "#9a9aa2", fontSize: 13, lineHeight: 19 }}>
          This ends the thread and clears its whole conversation. There is no undo.
        </Text>
        <If when={shell()?.worktreePath !== null && shell()?.worktreePath !== undefined}>
          <Text style={{ color: "#7f7f88", fontSize: 12, lineHeight: 18 }}>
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
  const headerColor = () => (row().phase === "failed" ? "#df6a5f" : "#a1a1a1");
  const elapsed = () => `${Math.max(0, Math.round(((row().endedAtMs ?? now()) - row().startedAtMs) / 1000))}s`;
  return (
    <View
      testID="worktree-setup"
      class="w-full flex-col rounded-2xl border border-[#262628] bg-[#101011]"
      style={{
        width: "100%",
        marginBottom: 10,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: "#262628",
        backgroundColor: "#101011",
        paddingHorizontal: 14,
        paddingTop: 10,
        paddingBottom: 12,
      }}
    >
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: headerColor(), fontSize: 13 }}>{setupHeaderLabel(row())}</Text>
        <Text style={{ color: "#6c6c72", fontSize: 12 }}>{elapsed()}</Text>
      </View>
      <If when={row().branch !== null}>
        <Text style={{ color: "#6c6c72", fontSize: 12, paddingTop: 2 }}>
          {`${row().branch}${row().baseRef !== null ? ` ← ${row().baseRef}` : ""}`}
        </Text>
      </If>
      <View class="flex-col" style={{ paddingTop: 8, gap: 4 }}>
        <Each of={row().stages} key={(stage) => stage.id}>
          {(stage) => <SetupStageRow stage={stage} />}
        </Each>
      </View>
      <If when={row().error !== null}>
        <Text style={{ color: "#df6a5f", fontSize: 12, paddingTop: 6 }}>{row().error}</Text>
      </If>
      <If when={row().phase !== "running" && row().worktreePath !== null}>
        <Text style={{ color: "#6c6c72", fontSize: 12, paddingTop: 6 }}>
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
      ? "#df6a5f"
      : stage().status === "warning"
        ? "#d9a13a"
        : stage().status === "pending"
          ? "#5c5c62"
          : "#8b8b91";
  return (
    <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <If when={stage().status === "running"}>
        <Image src={spinnerIcon} style={{ width: 12, height: 12, tintColor: "#6996d2" }} />
      </If>
      <If when={stage().status !== "running"}>
        <Text style={{ color: color(), fontSize: 12, width: 12, textAlign: "center" }}>{glyph()}</Text>
      </If>
      <Text style={{ color: color(), fontSize: 12 }}>{setupStageLabel(stage().id)}</Text>
      <If when={stage().detail !== null}>
        <Text style={{ color: "#6c6c72", fontSize: 11, numberOfLines: 1 }}>{stage().detail}</Text>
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
}) {
  const height = 28;
  const hover = props.onHoverChange;
  return (
    <View
      ref={props.ref}
      testID={props.testID}
      onPress={props.onPress}
      onMouseEnter={hover === undefined ? undefined : () => hover(true)}
      onMouseLeave={hover === undefined ? undefined : () => hover(false)}
      class="flex-row items-center justify-center"
      hoverStyle={{ backgroundColor: "rgba(255,255,255,0.04)" }}
      activeStyle={{ backgroundColor: "rgba(255,255,255,0.04)" }}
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
          color: props.small ? "#a1a1a1" : "rgba(244,244,244,0.8)",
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
    <View onPress={props.onPress} class="flex-row items-center gap-3 rounded-xl px-3 py-3 active:bg-[#1d1d1f]" style={{ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 12 }}>
      <If when={props.iconSrc === undefined}>
        <Text style={{ color: "#a7a7ad", fontSize: 17, width: 18 }}>{props.icon}</Text>
      </If>
      <If when={props.iconSrc !== undefined}>
        <View style={{ width: 18, alignItems: "center" }}>
          <PiMark size={16} src={props.iconSrc} tint={props.iconTint} />
        </View>
      </If>
      <Text style={{ color: "#d5d5d8", fontSize: 15, flex: 1 }}>{props.title}</Text>
      {props.trailing ? <Text style={{ color: "#8b8b91", fontSize: 14 }}>{props.trailing}</Text> : null}
    </View>
  );
}

function SectionHeader(props: { label: string; count: number; expanded?: boolean; onToggle?: () => void }) {
  return (
    <View
      testID={`sidebar-section-${props.label.toLowerCase()}`}
      onPress={props.onToggle}
      class="flex-row items-center justify-between active:bg-[#151517]"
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
      <Text style={{ color: "#75757b", fontSize: 11, fontWeight: "700", letterSpacing: 0.6 }}>{props.label}</Text>
      <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={{ color: "#67676d", fontSize: 11 }}>{props.count}</Text>
        <If when={props.onToggle !== undefined}>
          <Text style={{ color: "#5f5f66", fontSize: 11 }}>{props.expanded ? "⌄" : "›"}</Text>
        </If>
      </View>
    </View>
  );
}

function ThreadRow(props: { shell: () => ThreadShell; working: boolean }) {
  const shell = () => props.shell();
  const badge = () => badgeFor(projectTitle(shell().project));
  const selected = () => shell().id === activeThreadId();
  const editing = () => renaming()?.surface === "sidebar" && renaming()?.id === shell().id;
  return (
    <View
      testID={`sidebar-thread-${shell().id}`}
      accessibilityLabel={shell().title}
      onPress={() => { if (!editing()) openThread(shell().id); }}
      onContextMenu={(event) => openSidebarThreadMenu(shell().id, event.pagePosition)}
      class="rounded-xl px-3 py-3 active:bg-[#1d1d1f]"
      style={{ borderRadius: 12, paddingHorizontal: 12, paddingVertical: 12, backgroundColor: selected() ? "#151517" : "transparent" }}
    >
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View class="rounded px-1" style={{ borderRadius: 4, backgroundColor: badge().bg, paddingHorizontal: 4 }}>
            <Text style={{ color: badge().color, fontSize: 9, fontWeight: "700" }}>{badge().text}</Text>
          </View>
          <Text style={{ color: "#94949a", fontSize: 13 }}>{projectTitle(shell().project)}</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <If when={shell().pinnedAt !== null}>
            <Image src={pinIcon} accessibilityLabel="Pinned" style={{ width: 12, height: 12, tintColor: "#a4bbec" }} />
          </If>
          <Text style={{ color: "#7d7d83", fontSize: 12 }}>{relativeTime(lastActivityMs(shell()))}</Text>
        </View>
      </View>
      <View style={{ paddingTop: 8 }}>
        <If when={!editing()}>
          <Text testID={`sidebar-thread-title-${shell().id}`} style={{ color: "#c6c6ca", fontSize: 15, numberOfLines: 1 }}>{shell().title}</Text>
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
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 5 }}>
        <Text style={{ color: "#6f6f75", fontSize: 12 }}>{shell().branch ?? shell().status}</Text>
        <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <If when={props.working || pendingThreadActions().includes(shell().id)}>
            <Image testID={`sidebar-thread-busy-${shell().id}`} src={spinnerIcon} style={{ width: 13, height: 13, tintColor: "#6996d2" }} />
          </If>
          <PiMark size={13} />
        </View>
      </View>
    </View>
  );
}

function IconGlyph(props: { src: ImageAsset; size?: number; tint?: string }) {
  return (
    <View class="h-8 w-8 shrink-0 items-center justify-center" style={{ width: 32, height: 32, flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
      <Image src={props.src} style={{ width: props.size ?? 17, height: props.size ?? 17, tintColor: props.tint ?? "#939399" }} />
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
    <View ref={props.ref} testID={props.testID} onPress={props.onPress} disabled={props.disabled} tooltip={props.label} accessibilityLabel={props.label} class="h-8 w-8 shrink-0 items-center justify-center rounded-lg active:bg-[#202022]" style={{ width: 32, height: 32, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 8, opacity: props.disabled ? 0.4 : 1 }}>
      <Image src={props.src} style={{ width: 17, height: 17, tintColor: props.tint ?? "#939399" }} />
    </View>
  );
}

mount(App);
