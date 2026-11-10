import { cleanup, Clipboard, computed, createAnimatedValue, Easing, effect, Image, keymap, LayoutAnimation, List, mount, signal, Scroll, Text, View } from "nsh";
import type { ImageAsset, JSX, ViewRef } from "nsh";
import { Input } from "nsh/base";
import { isAvailable, Menu, titleBar, Window } from "nsh/desktop";
import type { MenuItem } from "nsh/desktop";
import { Bootstrap, PiSession, Workspace } from "nexo/native";
import { DaemonClient, ticketFromBootstrap } from "./src/daemonClient";
import { ModelPicker, beginModelPicker } from "./src/modelPicker";
import {
  clearThinkingLevels,
  noteAvailableModels,
  noteThinkingLevels,
  setCatalogFetching,
  type PiModel,
} from "./src/modelCatalog";
import {
  activeShell,
  contentText,
  contentCalls,
  contentThoughts,
  activeThreadId,
  activeThreads,
  applyAutoSettle,
  createThread,
  finishCall,
  flushStore,
  ingest,
  isExtensionDialog,
  isSettled,
  isThreadWorking,
  lastActivityMs,
  loadStore,
  messagesOf,
  recordAssistantMessage,
  recordUserMessage,
  renameThread,
  resultText,
  setActiveThread,
  setThreadWorkspace,
  settleThread,
  settledThreads,
  shellOf,
  threadIds,
  threadsLoaded,
  unsettleThread,
  workingThreads,
} from "./src/threads";
import type { MessageContent, PromptIntent, ThreadShell, ToolCallRow } from "./src/threads";
import {
  intentForMode,
  MAX_PROMPT_CHARS,
  promptHistoryEntries,
  promptLengthError,
  resolveDispatchMode,
  stepPromptHistory,
  takeSentPromptIntent,
} from "./src/composer";
import type { SentPrompt } from "./src/composer";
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
  clearedQueue,
  editQueued,
  promoteQueued,
  queueSnapshot,
  QUEUE_VISIBLE_ROWS,
  sameRewrite,
  requeueAfterEdit,
  withoutQueued,
  visibleQueueRows,
} from "./src/composerQueue";
import type { QueueRewrite, QueuedPrompt } from "./src/composerQueue";
import {
  branchNameFromPrompt,
  formatWorktreePathForDisplay,
  orphanedWorktreePath,
  resolveCurrentWorkspaceLabel,
  resolveEffectiveEnvMode,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
  resolvePreviousWorktreeLabel,
  resolvePreviousWorktreeSeed,
  setupBlocksSend,
  setupHeaderLabel,
  setupSnapshotFromEvent,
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
import { DEFAULT_PROJECT_ID } from "./src/protocol";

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

type RpcEvent = {
  type?: string;
  command?: string;
  method?: string;
  success?: boolean;
  error?: string;
  aborted?: boolean;
  data?: {
    model?: { id?: string; name?: string; provider?: string };
    thinkingLevel?: string;
    disposition?: string;
    steering?: string[];
    followUp?: string[];
    /* `get_available_models` answers with the models themselves. */
    models?: unknown[];
    levels?: string[];
  };
  assistantMessageEvent?: {
    type?: string;
    delta?: string;
    content?: string;
  };
  message?: { role?: string; content?: MessageContent; stopReason?: string; timestamp?: number };
  toolName?: string;
  toolCallId?: string;
  args?: unknown;
  /** What a finished tool call printed (`tool_execution_end`), in whatever shape
   * that tool uses; `resultText` reads them all. */
  result?: unknown;
  isError?: boolean;
  /** Stamped by the bridge: which Pi process generation an event came from. */
  epoch?: string;
  /* `queue_update` carries both queues at the top level, not under `data`. */
  steering?: string[];
  followUp?: string[];
};

const pi = new PiSession();
/** T0 spike: the thin daemon bootstrap under validation. Inert unless
 * NEXO_DAEMON_SPIKE=1; T7 replaces this call site with the real one. */
const bootstrap = new Bootstrap();
/** The directory the app was launched in: the project's own checkout. A thread
 * in a worktree moves Pi elsewhere, and a new thread starts back here. */
const homeDirectory = signal("");
/** The project's git workspace: its checkout, branch, and managed worktrees. */
const workspace = new Workspace();
/** The assistant reply still streaming in; committed to the thread when it ends. */
const streaming = signal("");
/** Ticks so the working-exit grace and the row timestamps stay current. */
const now = signal(Date.now());
const draft = signal("");
const connection = signal("starting");
const connectionError = signal("");
const busy = signal(false);
/** The tool calls of the run still going. Pi reported them, and their results have
 * not all come back; they become part of the assistant message when it ends. */
const liveCalls = signal<ToolCallRow[]>([]);
/** Pi is thinking right now, which is what the thinking row shows for. */
const thinkingActive = signal(false);
/** How far the thinking has streamed: the row shows its first line, as T3 Code's
 * `liveThoughtLine` picks it. Only the start is kept — the row never shows more.
 */
const liveThought = signal("");

/** Drop the run's live rows: the tool calls it made and whether it was thinking.
 * They belong to the run, not to the thread, and go when the run does. */
function endLiveActivity(): void {
  liveCalls.set([]);
  thinkingActive.set(false);
  liveThought.set("");
}
/** ⌘/Ctrl held on the primary button, which flips steer and queue as T3 Code's does. */
const alternateModifier = signal(false);
/** Which recalled prompt the draft holds (null: the draft is the user's own). */
const historyIndex = signal<number | null>(null);
/** Pi's queued prompts, mirrored from its `queue_update` snapshots. Pi has no
 * per-row queue RPC, so a change is sent as clear-then-re-send. */
const queue = signal<QueuedPrompt[]>([]);
/** A queued prompt whose text is sitting in the composer to be rewritten. */
const editingQueueRow = signal<QueuedPrompt | null>(null);
/** A queue rewrite is in flight: Pi's answer, not a guess, refills the mirror. */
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
/** Start a new checkout from the base branch's remote tip, T3 Code's default. */
const startFromOrigin = signal(true);
const workspaceMenuOpen = signal(false);
/** The worktree setup in flight, as the whole snapshot the native layer last published. */
const setup = signal<SetupSnapshot | null>(null);
/** The prompt waiting for its worktree: a send queues behind workspace preparation. */
const pendingSend = signal<{ threadId: string; prompt: string } | null>(null);
const projectMenuOpen = signal(false);
/** The model picker, open or not. T3 Code's popover is placed against the
 * composer's own control, which hands over its view as its ref. The ref is a
 * plain variable, not a signal: it arrives during layout, and setting a signal
 * then would re-render the view that carries it. */
const modelMenuOpen = signal(false);
let modelControl: ViewRef | null = null;
const sidebarOpen = signal(true);
/** T3 Code's thread details panel, opened from the header's panel controls. */
const detailsOpen = signal(false);
/** The thread whose title is being renamed in the header, with the draft text;
 * T3 Code's `ChatHeader` keeps the same shape and drops it on a thread switch. */
const renaming = signal<{ id: string; title: string } | null>(null);
/** T3 Code reveals the title's chevron only while the pointer is over the title. */
const titleHover = signal(false);
/** T3 keeps Working and Settled as bottom shelves, collapsed until you open them. */
const workingShelfOpen = signal(false);
const settledShelfOpen = signal(false);
/** The transcript row under the pointer: T3 Code reveals a turn's timestamp and
 * copy button on the row's hover, and hides them again once it has left. */
const hoveredRow = signal<string | null>(null);
/** When the run the working row reports on started, in Unix ms; null when this
 * client did not see the start (a thread opened while already working). */
const runStartedAt = signal<number | null>(null);
/** The turn whose prompt was just copied; its button keeps the check a moment. */
const copiedRow = signal<string | null>(null);
/** Prompts sent through the queue, with the intent Pi's echo of them does not
 * carry: each is taken back when its echo arrives. */
const pendingIntents = signal<SentPrompt[]>([]);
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

/* The project a thread belongs to when none is named. The daemon fills in the
 * same constant, so a row cannot be grouped under one name here and another
 * there. */
const projectName = DEFAULT_PROJECT_ID;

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
/** Prompts whose intent Pi's echo will not carry, held until it does. */
const PENDING_INTENTS_MAX = 32;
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

/** The conversation on screen: the thread's stored messages. The reply still
 * streaming is not one of them, so `transcriptRows` adds it as a row of its own. */
function transcript() {
  const id = activeThreadId();
  return id === null ? [] : messagesOf(id);
}

/** The stored messages' rows: grouping, folds and stamps. Recomputed when the
 * transcript changes, not on every streamed token — those only move the live row.
 * A call the run is still inside belongs to the live row, not to both. */
const storedRows = computed(() =>
  timelineRows(transcript(), "", new Set(liveCalls().map((call) => call.id))),
);

/** The transcript as the list shows it: those rows, then the reply still being
 * written (T3 Code keeps one row for a streaming message while only its text grows). */
const transcriptRows = computed(() => {
  const rows = storedRows();
  const live = streaming();
  const calls = liveCalls();
  if (live === "" && calls.length === 0) return rows;
  const out = [...rows];
  if (live !== "") out.push(liveTimelineRow(live));
  /* The calls the run has made so far sit under the reply that asked for them, as
   * they do once the message is stored. */
  if (calls.length > 0) out.push(workRow(LIVE_ROW_ID, calls, true, calls[0]?.at ?? null));
  return out;
});

/** Opens a thread: resumes its Pi session and re-reads its transcript. */
function openThread(id: string) {
  const shell = shellOf(id);
  if (shell === null) return;
  setActiveThread(id);
  cancelTitleMenu();
  renaming.set(null);
  streaming.set("");
  endLiveActivity();
  connectionError.set("");
  /* A model picker belongs to the session it was opened against: its thinking
   * levels are that model's, and its anchor is the thread that is leaving. */
  modelMenuOpen.set(false);
  clearThinkingLevels();
  forgetQueue();
  if (isThreadWorking(shell, now())) busy.set(true);
  runStartedAt.set(shell.activityRunStartedAt === null ? null : Date.parse(shell.activityRunStartedAt));
  /* A thread in its own checkout runs its own Pi process: Pi's RPC has no way to
   * move a running process to another working directory, so the process follows
   * the thread and the session resumes on the new stream. */
  if (shell.worktreePath !== null && openWorkspaceFor(shell) !== "") return;
  if (shell.sessionFile !== null) {
    const error = pi.switchSession(shell.sessionFile);
    if (error) connectionError.set(error);
    else pi.getMessages();
  }
}

/* The model picker. The catalog is Pi's and the choice is the thread's: opening
 * asks Pi what it has, and a pick is an RPC the thread's own session answers. */

/** Opens the picker against the composer's control, or closes it again. The
 * catalog is asked for rather than kept: Pi answers on the event stream, so the
 * popover never waits on a subprocess. */
function openModelPicker() {
  if (modelMenuOpen()) {
    modelMenuOpen.set(false);
    return;
  }
  beginModelPicker();
  setCatalogFetching(true);
  const error = pi.availableModels() || pi.availableThinkingLevels();
  if (error) {
    setCatalogFetching(false);
    connectionError.set(error);
  }
  modelMenuOpen.set(true);
}

/** Points this thread's Pi session at one of Pi's models. The shell follows Pi's
 * own `set_model` answer, so the trigger changes once Pi has changed. */
function pickModel(model: PiModel) {
  const error = pi.setModel(model.provider, model.id);
  if (error) {
    connectionError.set(error);
    return;
  }
  /* Thinking levels belong to the model, so the column cannot keep the old
   * model's, and the level Pi settles on after the switch is its answer to
   * report, not the one the thread had. */
  clearThinkingLevels();
  const levelsError = pi.availableThinkingLevels() || pi.refreshState();
  if (levelsError) connectionError.set(levelsError);
}

/** Sets the session's thinking level. Pi answers with success alone, so the
 * level the shell mirrors comes back from `get_state`. */
function pickThinkingLevel(level: string) {
  const error = pi.setThinkingLevel(level);
  if (error) {
    connectionError.set(error);
    return;
  }
  pi.refreshState();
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
  const shell = activeShell();
  if (shell === null) return [];
  const branch = shell.branch;
  return [
    { label: "Rename thread", onSelect: startRename },
    isSettled(shell)
      ? { label: "Un-settle thread", onSelect: () => unsettleThread(shell.id) }
      : { label: "Settle thread", onSelect: () => settleThread(shell.id) },
    { type: "separator" },
    {
      label: "Copy path",
      onSelect: () => void Clipboard.writeText(shell.worktreePath ?? pi.directory),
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

/** The title being renamed, only while it is the thread on screen. */
function renamingTitle(): string | null {
  const edit = renaming();
  return edit !== null && edit.id === activeThreadId() ? edit.title : null;
}

function startRename() {
  const shell = activeShell();
  if (shell === null) return;
  renaming.set({ id: shell.id, title: shell.title });
}

function commitRename() {
  const edit = renaming();
  if (edit === null) return;
  renaming.set(null);
  /* threads.ts owns the rule: a blank title is rejected and an unchanged one is
   * a no-op, so the commit a blur follows an Enter with cannot double-apply. */
  renameThread(edit.id, edit.title);
}

function cancelRename() {
  renaming.set(null);
}

/** Every thread's shell, for the workspace choices that span threads. */
function allShells(): ThreadShell[] {
  const shells: ThreadShell[] = [];
  for (const id of threadIds()) {
    const shell = shellOf(id);
    if (shell !== null) shells.push(shell);
  }
  return shells;
}

type WorkspaceProbe = {
  isGitRepo: boolean;
  repoRoot: string;
  branch: string | null;
  hasOrigin: boolean;
  worktrees: Array<{ path: string; branch: string | null }>;
};

/** Re-reads the repository the active thread runs in: branch, branches, checkouts. */
function probeWorkspace() {
  try {
    const probe = JSON.parse(workspace.probe(pi.directory)) as WorkspaceProbe;
    isGitRepo.set(probe.isGitRepo === true);
    repoRoot.set(probe.repoRoot ?? pi.directory);
    repoBranch.set(probe.branch ?? null);
    const branches = JSON.parse(workspace.branches(probe.repoRoot ?? pi.directory)) as string[];
    knownBranches.set(Array.isArray(branches) ? branches : []);
  } catch {
    isGitRepo.set(false);
  }
}

/** Points Pi at the thread's checkout, restarting the RPC process if it lives in
 * another one. Returns the error, empty when the process is where it should be. */
function openWorkspaceFor(shell: ThreadShell): string {
  const error = pi.openFor(shell.worktreePath ?? "");
  if (error) connectionError.set(error);
  else probeWorkspace();
  return error;
}

/**
 * One published stage change. The native layer republishes the whole snapshot,
 * so the newest sequence wins; a finished one records the workspace on the thread
 * and releases the prompt that was waiting for it.
 */
function handleWorkspaceEvent(event: Record<string, unknown>) {
  const snapshot = setupSnapshotFromEvent(event);
  if (snapshot === null) return;
  const current = setup();
  if (current !== null && (current.threadId !== snapshot.threadId || snapshot.sequence < current.sequence)) {
    return;
  }
  setup.set(snapshot);
  if (snapshot.phase === "failed") {
    connectionError.set(snapshot.error ?? "The worktree could not be created.");
    pendingSend.set(null);
    return;
  }
  if (snapshot.phase !== "done" || snapshot.worktreePath === null) return;

  setThreadWorkspace(snapshot.threadId, {
    branch: snapshot.branch,
    worktreePath: snapshot.worktreePath,
  });
  draftEnvMode.set("local");
  const shell = shellOf(snapshot.threadId);
  if (shell !== null && openWorkspaceFor(shell) === "") pi.refreshState();

  const waiting = pendingSend();
  if (waiting !== null && waiting.threadId === snapshot.threadId) {
    pendingSend.set(null);
    sendMessage(waiting.prompt, snapshot.threadId);
  }
}

/** T3 Code's reuse choice: attach this thread to a checkout another thread made. */
function usePreviousWorktree() {
  const id = activeThreadId();
  const shell = id === null ? null : shellOf(id);
  if (shell === null) return;
  const seed = resolvePreviousWorktreeSeed(allShells(), shell.worktreePath);
  if (seed === null) return;
  setThreadWorkspace(id!, { branch: seed.branch, worktreePath: seed.worktreePath });
  openWorkspaceFor(shellOf(id!) ?? shell);
  pi.refreshState();
}

/** Removes the active thread's checkout, but only when it is the last one on it. */
function removeActiveWorktree() {
  const id = activeThreadId();
  const shell = id === null ? null : shellOf(id);
  if (shell === null || shell.worktreePath === null) return;
  const orphan = orphanedWorktreePath(allShells(), id!);
  if (orphan === null) {
    connectionError.set("Another thread is still using that worktree.");
    return;
  }
  const error = workspace.removeWorktree(repoRoot(), orphan);
  if (error) {
    connectionError.set(error);
    return;
  }
  setThreadWorkspace(id!, { branch: null, worktreePath: null });
  openWorkspaceFor(shellOf(id!) ?? shell);
  pi.refreshState();
}

function shorten(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 32 ? `${clean.slice(0, 32)}…` : clean || "New thread";
}

function messageText(event: RpcEvent): string {
  return contentText(event.message?.content);
}

/** When Pi sent a message, in Unix ms; 0 when it said nothing. */
function messageAt(event: RpcEvent): number {
  const at = event.message?.timestamp;
  return typeof at === "number" ? at : Date.now();
}

/** The tool calls an assistant message asked for, keeping whatever outcome the
 * live rows already learned for each of them. */
function messageCalls(
  event: RpcEvent,
  at: number,
  seen: Map<string, ToolCallRow>,
): ToolCallRow[] {
  return contentCalls(event.message?.content).map((call) => {
    const known = seen.get(call.id);
    return {
      id: call.id,
      name: call.name,
      args: call.args,
      at,
      failed: known?.failed ?? false,
      running: known ? known.running : true,
      /* The result may have come back while the message was being written. */
      ...(known?.output ? { output: known.output } : {}),
    };
  });
}

function handlePiEvent(event: RpcEvent) {
  if (event.type === "response") {
    if (event.command === "get_state" && event.success) connection.set("ready");
    if (event.command === "get_state" && !event.success) {
      connection.set("disconnected");
      connectionError.set(event.error ?? "Pi could not read its current state.");
    }
    /* The model catalog is Pi's, asked for when the picker opens and answered
     * on this same stream; the picker fills in as it arrives. */
    if (event.command === "get_available_models") {
      if (event.success) noteAvailableModels(event.data);
      else {
        setCatalogFetching(false);
        connectionError.set(event.error ?? "Pi could not list its models.");
      }
    }
    if (event.command === "get_available_thinking_levels" && event.success) noteThinkingLevels(event.data);
    if (event.command === "set_model" && !event.success) {
      connectionError.set(event.error ?? "Pi could not switch to that model.");
    }
    if (event.command === "set_thinking_level") {
      if (event.success) pi.refreshState();
      else connectionError.set(event.error ?? "Pi could not change its thinking level.");
    }
    if (event.command === "new_session" && !event.success) {
      connectionError.set(event.error ?? "Pi could not create a new session.");
    }
    if (event.command === "prompt" && !event.success) {
      connectionError.set(event.error ?? "Pi rejected the prompt.");
      busy.set(false);
      endLiveActivity();
      runStartedAt.set(null);
    }
    if (event.command === "prompt" && event.success && event.data?.disposition === "handled") {
      busy.set(false);
      endLiveActivity();
      runStartedAt.set(null);
    }
    /* Pi hands back what `clear_queue` dropped; its RPC docs put that text back
     * in the client's editor, so an Esc does not lose what was never read. */
    if (event.command === "clear_queue" && event.success) {
      /* A queue rewrite also clears first; its own re-sends follow, so the text
       * Pi returns there is already on its way back and must not land in the draft. */
      if (queueRewrite !== null) {
        const rewrite = queueRewrite;
        rewrite.resent = true;
        for (const text of rewrite.next.steering) pi.queueSteer(text);
        for (const text of rewrite.next.followUp) pi.followUp(text);
        rewrite.after?.();
        /* An empty rewrite re-sends nothing, so no snapshot will arrive to
         * confirm it; Pi's answer to the clear is the confirmation. */
        if (rewrite.next.steering.length === 0 && rewrite.next.followUp.length === 0) finishQueueRewrite();
        return;
      }
      const cleared = clearedQueue(event.data);
      if (cleared.length > 0 && draft().trim() === "") draft.set(cleared.join("\n\n"));
      editingQueueRow.set(null);
      return;
    }
    if (event.command === "clear_queue" && !event.success) {
      finishQueueRewrite();
      connectionError.set(event.error ?? "Pi could not clear its queue.");
    }
    return;
  }

  /* Pi reports its queues in full, so the mirror is a snapshot, not a tally. */
  if (event.type === "queue_update") {
    const rows = queueSnapshot(event.steering, event.followUp);
    queue.set(rows);
    /* A rewrite has landed when a snapshot after the re-sends agrees with it. A
     * snapshot from before them can match by luck, which would let the clear's
     * own answer drop the text back into the draft. */
    if (queueRewrite !== null && queueRewrite.resent && sameRewrite(rows, queueRewrite.next)) {
      finishQueueRewrite();
    }
    return;
  }

  /* A queued prompt Pi delivered is a user message like any other. */
  if (event.type === "message_end" && event.message?.role === "user") {
    /* A prompt we sent is already in the transcript; Pi's copy of it is the one
     * to skip. Counting them, rather than matching text, keeps a prompt the user
     * genuinely sent twice. */
    if (pendingLocalUserMessages > 0) {
      pendingLocalUserMessages -= 1;
      return;
    }
    const id = activeThreadId();
    const text = messageText(event);
    if (id !== null && text !== "") {
      /* A prompt this client queued or steered keeps the intent it went out with. */
      const tagged = takeSentPromptIntent(pendingIntents(), text);
      pendingIntents.set(tagged.rest);
      recordUserMessage(id, text, tagged.intent);
    }
    return;
  }

  if (event.type === "bridge_error") {
    connectionError.set(event.error ?? "Pi's RPC stream returned an error.");
    busy.set(false);
    return;
  }

  if (event.type === "process_exit") {
    /* Moving a thread to its own checkout restarts Pi on purpose: an old
     * generation closing is not a disconnect, only the current one's is. */
    if (event.epoch !== undefined && event.epoch !== pi.epoch) return;
    connection.set("disconnected");
    connectionError.set("Pi closed the RPC connection. Restart the app to reconnect.");
    busy.set(false);
    liveCalls.set([]);
    thinkingActive.set(false);
    runStartedAt.set(null);
    return;
  }

  if (event.type === "agent_start") {
    busy.set(true);
    if (runStartedAt() === null) runStartedAt.set(Date.now());
    return;
  }

  if (event.type === "message_update") {
    const update = event.assistantMessageEvent;
    if (update?.type === "text_delta" && update.delta) {
      streaming.set(streaming() + update.delta);
      thinkingActive.set(false);
    }
    if (update?.type === "thinking_delta" && update.delta) {
      thinkingActive.set(true);
      /* Only the start of a thought is ever shown, so only the start is kept. */
      if (liveThought().length < 1200) liveThought.set(liveThought() + update.delta);
    }
    return;
  }

  /* Only the assistant's own messages are rows. Pi also ends `toolResult`
   * messages, whose text is what a tool printed — that belongs to the call's row,
   * not to the transcript. */
  if (event.type === "message_end" && event.message?.role === "assistant") {
    const text = messageText(event);
    const at = messageAt(event);
    const id = activeThreadId();
    /* The message carries the calls it asked for. The ones already answered keep
     * the outcome the live rows learned; the rest are still running. */
    const seen = new Map(liveCalls().map((call) => [call.id, call]));
    const calls = messageCalls(event, at, seen);
    const thoughts = contentThoughts(event.message?.content);
    if (id !== null && (text !== "" || calls.length > 0 || thoughts.length > 0)) {
      recordAssistantMessage(id, text, at, calls, thoughts);
    }
    streaming.set("");
    /* They are rows of the message now, not of the run. */
    liveCalls.set(liveCalls().filter((call) => !seen.has(call.id)));
    thinkingActive.set(false);
    liveThought.set("");
    if (event.message?.stopReason === "error") {
      connectionError.set("Pi reported an error. Check its provider login and configuration.");
    }
    return;
  }

  if (event.type === "tool_execution_start") {
    thinkingActive.set(false);
    liveCalls.set([
      ...liveCalls(),
      {
        id: event.toolCallId ?? `call-${liveCalls().length}`,
        name: event.toolName ?? "a tool",
        args: event.args && typeof event.args === "object" ? (event.args as Record<string, unknown>) : null,
        at: Date.now(),
        failed: false,
        running: true,
      },
    ]);
    return;
  }

  if (event.type === "tool_execution_end") {
    const callId = event.toolCallId ?? "";
    const failed = event.isError === true;
    const output = resultText(event.result);
    /* The answer belongs to the live row while the run is inside the call, and to
     * the message that asked for it once that message is recorded — which of the
     * two came first is Pi's business, so both are told. */
    const live = liveCalls();
    if (live.some((call) => call.id === callId)) {
      liveCalls.set(
        live.map((call) =>
          call.id === callId
            ? { ...call, running: false, failed, ...(output !== "" ? { output } : {}) }
            : call,
        ),
      );
    }
    const threadId = activeThreadId();
    if (threadId !== null) finishCall(threadId, callId, failed, output);
    return;
  }

  if (event.type === "agent_settled") {
    busy.set(false);
    liveCalls.set([]);
    thinkingActive.set(false);
    liveThought.set("");
    runStartedAt.set(null);
    return;
  }

  if (event.type === "extension_ui_request" && isExtensionDialog(event)) {
    connectionError.set("Pi asked for a decision (confirm / select / input). This client cannot answer it yet.");
  }
}

/** Sends the draft, choosing how as T3 Code's composer does: a new turn while
 * idle, steering into the running one, or a queue for after it (⌘/Ctrl held). */
function dispatchPrompt(alternateModifier = false, text = draft()) {
  const prompt = text.trim();
  if (!prompt || connection() !== "ready") return;

  const tooLong = promptLengthError(text);
  if (tooLong !== null) {
    connectionError.set(tooLong);
    return;
  }

  const mode = resolveDispatchMode({ running: busy(), alternateModifier });
  if (mode === "send") {
    sendMessage(prompt);
    return;
  }

  const error = mode === "steer" ? pi.steer(prompt) : pi.followUp(prompt);
  if (error) {
    connectionError.set(error);
    return;
  }
  /* Pi's echo of a prompt it took from a queue carries no intent, so the one this
   * dispatch used is held until that echo comes back for it. */
  rememberSentPrompt(prompt, intentForMode(mode));
  draft.set("");
  historyIndex.set(null);
}

function sendMessage(prompt: string, existingId?: string) {
  if (connection() !== "ready") return;

  /* Every prompt belongs to a thread; sending into a settled one brings it back. */
  let id = existingId ?? activeThreadId();
  if (id === null || shellOf(id) === null) id = createThread(projectName);
  else unsettleThread(id);

  /* A thread aimed at a new worktree cannot send before that checkout exists: the
   * prompt waits for the setup, the way T3 Code's send queues behind workspace
   * preparation rather than starting in the wrong directory. */
  const shell = shellOf(id)!;
  if (shell.worktreePath === null && draftEnvMode() === "worktree" && isGitRepo()) {
    const branch = branchNameFromPrompt(prompt, knownBranches());
    const error = workspace.createWorktree(
      repoRoot(),
      repoBranch() ?? "HEAD",
      branch,
      startFromOrigin(),
      id,
    );
    if (error) {
      connectionError.set(error);
      return;
    }
    pendingSend.set({ threadId: id, prompt });
    draft.set("");
    historyIndex.set(null);
    return;
  }
  /* Already in a checkout of its own: Pi moves to it before the prompt goes in. */
  if (shell.worktreePath !== null && openWorkspaceFor(shell) !== "") return;

  recordUserMessage(id, prompt, "turn_start");
  if (shellOf(id)?.title === "New thread") {
    const title = shorten(prompt);
    renameThread(id, title);
    pi.setSessionName(title);
  }

  streaming.set("");
  draft.set("");
  historyIndex.set(null);
  connectionError.set("");
  busy.set(true);
  endLiveActivity();
  if (runStartedAt() === null) runStartedAt.set(Date.now());

  const error = pi.send(prompt);
  if (error) {
    connectionError.set(error);
    busy.set(false);
    endLiveActivity();
    return;
  }
  /* Pi will echo this prompt back as a user message; the transcript already has it. */
  pendingLocalUserMessages += 1;
}

/** Prompts this client sent into the active session, whose echo from Pi should
 * not be recorded a second time. */
let pendingLocalUserMessages = 0;

/** Hold the intent a queued or steered prompt went out with, until its echo from
 * Pi takes it back. A prompt dropped from the queue never echoes, so the list is
 * kept short; it is cleared with the queue itself. */
function rememberSentPrompt(text: string, intent: PromptIntent) {
  const kept = [...pendingIntents(), { text, intent }];
  pendingIntents.set(kept.slice(-PENDING_INTENTS_MAX));
}

/** ArrowUp/ArrowDown through the prompts already sent. */
function recallPrompt(direction: "backward" | "forward") {
  const id = activeThreadId();
  const entries = promptHistoryEntries(id === null ? [] : messagesOf(id));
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

function startNewThread() {
  if (busy()) stopPi();
  cancelTitleMenu();
  renaming.set(null);
  /* A draft thread runs in the project's own checkout, so a thread that had one
   * of its own does not leave the next one stranded in it. */
  const moveError = pi.openFor(homeDirectory());
  if (moveError) connectionError.set(moveError);
  else probeWorkspace();
  const error = pi.newSession();
  if (error) {
    connectionError.set(error);
    return;
  }
  /* The shell is ours; Pi's session file arrives with the next get_state. */
  createThread(projectName);
  pi.refreshState();
  streaming.set("");
  busy.set(false);
  endLiveActivity();
  runStartedAt.set(null);
  connectionError.set("");
  draft.set("");
  modelMenuOpen.set(false);
  forgetQueue();
}

function stopPi() {
  /* A rewrite in flight would answer this clear with its own re-sends, so it is
   * dropped first: Esc's clear is what should empty the queue. */
  finishQueueRewrite();
  /* An abort leaves Pi's queued prompts for the next turn, so they go first. */
  pi.clearQueue();
  const error = pi.abort();
  if (error) connectionError.set(error);
}

/* Pi has no RPC for one queued message, so every change to the queue is sent as
 * `clear_queue` and then re-sent in full. The rewrite waits for Pi's answer,
 * which is the only ordering that cannot race with the clear. Two phases, because
 * Pi snapshots an emptied queue before the re-sends land: the answer to the clear
 * releases the re-sends, and only a snapshot after them can finish the rewrite. */
let queueRewrite: { next: QueueRewrite; after: (() => void) | null; resent: boolean } | null = null;
let queueRewriteTimer: number | null = null;

/** Ask Pi for a new queue. False when another change is still in flight, which
 * is why the caller keeps its own state until this is accepted. */
function rewriteQueue(next: QueueRewrite, after: (() => void) | null = null): boolean {
  if (queueRewrite !== null) return false;
  queueBusy.set(true);
  queueRewrite = { next, after, resent: false };
  /* Pi answers every re-send with a `queue_update`, so a rewrite normally lands
   * on its own. If it never does, let the buttons move again rather than freeze. */
  queueRewriteTimer = setTimeout(() => {
    if (queueRewrite !== null && queueRewrite.next === next) finishQueueRewrite();
  }, 5000);
  const error = pi.clearQueue();
  if (error) {
    finishQueueRewrite();
    connectionError.set(error);
    return false;
  }
  return true;
}

/** A queue change is over: either Pi's snapshot agrees, or it refused. */
function finishQueueRewrite() {
  queueRewrite = null;
  if (queueRewriteTimer !== null) {
    clearTimeout(queueRewriteTimer);
    queueRewriteTimer = null;
  }
  queueBusy.set(false);
}

/** T3 Code's "Remove from queue": the prompt is gone, the run keeps going. */
function removeQueued(row: QueuedPrompt) {
  rewriteQueue(withoutQueued(queue(), row));
}

/** T3 Code's "Edit queued message": out of the queue and into the composer. */
function beginQueueEdit(row: QueuedPrompt) {
  if (queueBusy() || editingQueueRow() !== null) return;
  const removed = editQueued(queue(), row);
  if (!rewriteQueue(removed.rewrite)) return;
  editingQueueRow.set(row);
  draft.set(removed.text);
  historyIndex.set(null);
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
 * running turn, or start a turn with it once Pi has settled. */
function sendQueuedNow(row: QueuedPrompt) {
  if (queueBusy()) return;
  const promoted = promoteQueued(queue(), row);
  rewriteQueue(promoted.rewrite, () => {
    if (busy()) {
      const error = pi.steer(promoted.text);
      if (error) connectionError.set(error);
      else {
        /* It left the queue to steer: re-tag it, so the transcript marks the row
         * T3 Code's `promoted_queued_to_steer` and not the queue it came from. */
        const dropped = takeSentPromptIntent(pendingIntents(), promoted.text);
        pendingIntents.set(dropped.rest);
        rememberSentPrompt(promoted.text, "promoted_queued_to_steer");
      }
      return;
    }
    sendMessage(promoted.text);
  });
}

/** Pi's queues belong to one session, so another thread starts with none. */
function forgetQueue() {
  finishQueueRewrite();
  pendingLocalUserMessages = 0;
  pendingIntents.set([]);
  queue.set([]);
  editingQueueRow.set(null);
  queueExpanded.set(false);
}

function App() {
  /* Snapshot first, then the log's events after the snapshot's cursor. */
  void loadStore().then(() => {
    applyAutoSettle(Date.now());
  });

  /* T0 spike: prove a helper process outlives this window. Each call leaves a
   * line in the state directory's bootstrap.log, which is how a hot reload or a
   * reopened window is checked. */
  if (bootstrap.spikeEnabled()) {
    const report = JSON.parse(bootstrap.ensure()) as { ok?: boolean; code?: string };
    if (!report.ok) console.error("[t0] daemon bootstrap failed: " + (report.code ?? "unknown"));

    /* T6a: the same window over a WebSocket. Nothing here feeds the UI yet — the
     * point is to watch what a hot reload and a window close do to a connection,
     * which is the assumption T6b builds on. */
    const daemon = new DaemonClient({
      ticket: () => ticketFromBootstrap(bootstrap),
      onState: (state, detail) => console.log(`[t6] ${state}: ${detail}`),
      onResync: (subscription, reason) => console.log(`[t6] resync ${subscription}: ${reason}`),
    });
    void daemon
      .start()
      .then(() => daemon.subscribe("s-shell", { kind: "shell", projectId: null }))
      .then(() => console.log("[t6] subscribed to the shell"))
      .catch((error: unknown) => console.error("[t6] " + (error instanceof Error ? error.message : error)));
    cleanup(() => {
      void daemon.stop();
    });
  }

  const startupError = pi.start();
  if (startupError) {
    connection.set("disconnected");
    connectionError.set(startupError);
  }
  homeDirectory.set(pi.directory);
  probeWorkspace();

  const ticker = setInterval(() => {
    now.set(Date.now());
    const day = dayStartMs(Date.now());
    if (day !== transcriptDay()) transcriptDay.set(day);
  }, 1000);
  const poller = setInterval(() => {
    const raw = pi.poll();
    try {
      const events = JSON.parse(raw) as RpcEvent[];
      for (const event of events) {
        /* A restarted process can still have its exit in flight: an event from
         * another generation must not reach the log or the projection. */
        if (event.epoch !== undefined && event.epoch !== pi.epoch) continue;
        ingest(pi.epoch, event);
        handlePiEvent(event);
      }
    } catch {
      connectionError.set("Could not read an event from Pi.");
    }
    /* Worktree setup runs off the UI thread and reports whole snapshots. */
    try {
      const rows = JSON.parse(workspace.poll()) as Array<Record<string, unknown>>;
      for (const event of rows) handleWorkspaceEvent(event);
    } catch {
      connectionError.set("Could not read an event from the workspace.");
    }
  }, 60);
  cleanup(() => {
    clearInterval(poller);
    clearInterval(ticker);
    pi.shutdown();
    void flushStore();
  });

  keymap.bind("mod+b", toggleSidebar);

  /* A bound keystroke is taken from the input, so ArrowUp/ArrowDown are bound
   * only while a recall can actually happen: an empty draft, or one still
   * holding a recalled prompt. Otherwise the caret keeps moving normally. */
  effect(() => {
    const id = activeThreadId();
    const entries = promptHistoryEntries(id === null ? [] : messagesOf(id));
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
  keymap.bind("mod+enter", () => dispatchPrompt(true), { when: "always" });
  /* Esc: a rename in the header is what Esc leaves first; then a queued prompt
   * being edited; then Pi's RPC docs: clear the queue, abort, give the text back. */
  keymap.bind("escape", () => {
    if (renamingTitle() !== null) {
      cancelRename();
      return;
    }
    if (modelMenuOpen()) {
      modelMenuOpen.set(false);
      return;
    }
    if (editingQueueRow() !== null) {
      cancelQueueEdit();
      return;
    }
    if (busy()) stopPi();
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
                {`What should we build in ${projectName}?`}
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
              <List
                testID="transcript"
                each={transcriptRows()}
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
        <If when={connectionError().length > 0}>
          <View class="mx-6 mb-3 rounded-xl border border-[#5a3434] bg-[#241414] px-4 py-3" style={{ marginLeft: 24, marginRight: 24, marginBottom: 12, borderRadius: 12, borderWidth: 1, borderColor: "#5a3434", backgroundColor: "#241414", paddingHorizontal: 16, paddingVertical: 12 }}>
            <Text style={{ color: "#f0b0a8", fontSize: 13 }}>{connectionError()}</Text>
          </View>
        </If>
      </View>
      <If when={projectMenuOpen()}>
        <View class="absolute right-5 z-20 w-[390px] rounded-3xl border border-[#29292b] bg-[#101011] p-4" style={{ position: "absolute", right: 20, top: barHeight() + 8, zIndex: 20, width: 390, borderRadius: 24, borderWidth: 1, borderColor: "#29292b", backgroundColor: "#101011", padding: 16 }}>
          <MenuRow icon="▣" title="This Mac" trailing="⌄" onPress={() => projectMenuOpen.set(false)} />
          <MenuRow icon="↗" title="Open in Zed" trailing="⌄" onPress={() => projectMenuOpen.set(false)} />
          <MenuRow icon="＋" title="Add project script" onPress={() => projectMenuOpen.set(false)} />
          <View style={{ height: 1, backgroundColor: "#262629", marginVertical: 8 }} />
          <MenuRow icon="⑂" title="Initialize Git" onPress={() => projectMenuOpen.set(false)} />
        </View>
      </If>
      <If when={modelMenuOpen()}>
        <ModelPicker
          anchor={modelControl}
          current={activeShell()?.model ?? null}
          currentLevel={activeShell()?.thinkingLevel ?? null}
          onPickModel={pickModel}
          onPickLevel={pickThinkingLevel}
          onClose={() => modelMenuOpen.set(false)}
        />
      </If>
    </View>
  );
}

function Sidebar() {
  const query = () => search().trim().toLowerCase();
  const matches = (shell: ThreadShell) =>
    query() === "" || `${shell.project} ${shell.title}`.toLowerCase().includes(query());
  const working = () => workingThreads(now()).filter(matches);
  const idle = () => activeThreads(now()).filter(matches);
  const settled = () => settledThreads();
  const settledListed = () => settled().listed.filter(matches);
  const active = () => activeShell();
  /** A collapsed shelf still shows the thread you are looking at. */
  const routeRow = (shells: ThreadShell[]) => shells.filter((shell) => shell.id === activeThreadId());
  const workingRows = () => (workingShelfOpen() ? working() : routeRow(working()));
  const settledRows = () => (settledShelfOpen() ? settledListed() : routeRow(settledListed()));
  const hasShelf = () => working().length > 0 || settled().listed.length > 0;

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
          value={search()}
          onChange={(event) => search.set(event.value)}
          placeholder="Search"
          style={{ flex: 1, height: 34, color: "#c4c4c8", fontSize: 15, backgroundColor: "transparent", padding: 0, borderWidth: 0 }}
        />
        <IconButton src={filterIcon} label="Filter" onPress={() => search.set(search() ? "" : "nexo")} />
        <IconButton src={folderPlusIcon} label="Projects" onPress={() => projectMenuOpen.set(!projectMenuOpen())} />
        <IconButton src={composeIcon} label="New thread" onPress={startNewThread} />
      </View>
      <Scroll class="flex-1" style={{ flex: 1 }}>
        <View class="gap-1 px-3" style={{ gap: 4, paddingHorizontal: 12, flexGrow: 1 }}>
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
          <If when={threadsLoaded() && working().length === 0 && idle().length === 0 && settled().listed.length === 0}>
            <Text style={{ color: "#6c6c72", fontSize: 13, paddingHorizontal: 10, paddingTop: 14, lineHeight: 20 }}>
              No threads yet. Send a prompt to start one.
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
            <IconGlyph src={settingsIcon} />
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
          onPress={startNewThread}
          tooltip={`New thread in ${activeShell()?.project ?? projectName}`}
          class="flex-row items-center"
          style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}
        >
          <Image src={nexoIcon} style={{ width: 14, height: 14, flexShrink: 0 }} />
          <Text
            style={{ color: "#a3a3a3", fontSize: 14, fontWeight: "500", maxWidth: 160, numberOfLines: 1 }}
          >
            {activeShell()?.project ?? projectName}
          </Text>
        </View>
        <Text style={{ color: "#a3a3a3", fontSize: 14, flexShrink: 0 }}>/</Text>
        <View
          testID="thread-title"
          tooltip={activeShell()?.title ?? "New thread"}
          onPress={(event) => {
            /* A draft has no thread to act on: only a thread has a menu. */
            if (activeShell() === null) return;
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
              {activeShell()?.title ?? "New thread"}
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
              onSubmit={commitRename}
              onBlur={commitRename}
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
          <If when={editing() === null && titleHover() && activeShell() !== null}>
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
  const shell = () => activeShell();
  const checkout = () => {
    const s = shell();
    if (s === null) return "";
    return formatWorktreePathForDisplay(s.worktreePath ?? (repoRoot() || homeDirectory()));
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
              <DetailsRow icon={nexoIcon} iconSize={14} label={shell()!.project} />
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
    <If when={thinkingActive()}>
      <View style={{ width: "100%", paddingBottom: WORK_BLOCK_GAP }}>
        <WorkLine
          icon={brainIcon}
          label={liveThoughtLine(liveThought()) || "Thinking"}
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
              {connection() === "disconnected" ? "Pi unavailable" : "Connecting to Pi…"}
            </Text>
          </If>

          <View class="flex-1 flex-row items-center justify-end" style={{ flexDirection: "row", alignItems: "center", flex: 1, minWidth: 0, justifyContent: "flex-end", gap: 2 }}>
            <ComposerControl
              testID="model-control"
              ref={(node) => {
                modelControl = node;
              }}
              onPress={openModelPicker}
              label={activeShell()?.model?.name ?? "Choose model"}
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
              onPress={stopPi}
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
          {(homeDirectory() || pi.directory).split(/[\\/]/).pop() || "Workspace"}
        </Text>
        <If when={activeShell() !== null && (activeShell()!.branch !== null || activeShell()!.worktreePath !== null)}>
          <Text style={{ color: "#a1a1a1", fontSize: 12 }}>
            {`· ${activeShell()!.branch ?? formatWorktreePathForDisplay(activeShell()!.worktreePath!)}`}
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
  const worktreePath = () => activeShell()?.worktreePath ?? null;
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
  const shell = activeShell();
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
  small?: boolean;
  maxWidth?: number;
  /** The view, for a popover that is placed against it. */
  ref?: (node: ViewRef) => void;
  testID?: string;
}) {
  const height = 28;
  return (
    <View
      ref={props.ref}
      testID={props.testID}
      onPress={props.onPress}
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
  const badge = badgeFor(shell().project);
  const selected = shell().id === activeThreadId();
  return (
    <View
      onPress={() => openThread(shell().id)}
      class="rounded-xl px-3 py-3 active:bg-[#1d1d1f]"
      style={{ borderRadius: 12, paddingHorizontal: 12, paddingVertical: 12, backgroundColor: selected ? "#151517" : "transparent" }}
    >
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View class="rounded px-1" style={{ borderRadius: 4, backgroundColor: badge.bg, paddingHorizontal: 4 }}>
            <Text style={{ color: badge.color, fontSize: 9, fontWeight: "700" }}>{badge.text}</Text>
          </View>
          <Text style={{ color: "#94949a", fontSize: 13 }}>{shell().project}</Text>
        </View>
        <Text style={{ color: "#7d7d83", fontSize: 12 }}>{relativeTime(lastActivityMs(shell()))}</Text>
      </View>
      <View style={{ paddingTop: 8 }}>
        <Text style={{ color: "#c6c6ca", fontSize: 15, numberOfLines: 1 }}>{shell().title}</Text>
      </View>
      <View class="flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 5 }}>
        <Text style={{ color: "#6f6f75", fontSize: 12 }}>{shell().branch ?? shell().status}</Text>
        <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <If when={props.working}>
            <Image src={spinnerIcon} style={{ width: 13, height: 13, tintColor: "#6996d2" }} />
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

function IconButton(props: { src: ImageAsset; label: string; tint?: string; onPress: () => void }) {
  return (
    <View onPress={props.onPress} accessibilityLabel={props.label} class="h-8 w-8 shrink-0 items-center justify-center rounded-lg active:bg-[#202022]" style={{ width: 32, height: 32, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 8 }}>
      <Image src={props.src} style={{ width: 17, height: 17, tintColor: props.tint ?? "#939399" }} />
    </View>
  );
}

mount(App);
