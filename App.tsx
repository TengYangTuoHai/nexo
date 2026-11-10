import { cleanup, effect, Image, keymap, LayoutAnimation, mount, signal, Scroll, Text, View } from "nsh";
import type { ImageAsset, JSX } from "nsh";
import { Input } from "nsh/base";
import { isAvailable, titleBar, Window } from "nsh/desktop";
import { PiSession } from "nexo/native";
import {
  activeShell,
  contentText,
  activeThreadId,
  activeThreads,
  applyAutoSettle,
  createThread,
  flushStore,
  ingest,
  isExtensionDialog,
  isThreadWorking,
  lastActivityMs,
  loadStore,
  messagesOf,
  recordAssistantMessage,
  recordUserMessage,
  renameThread,
  setActiveThread,
  settledThreads,
  shellOf,
  threadsLoaded,
  unsettleThread,
  workingThreads,
} from "./src/threads";
import type { MessageContent, ThreadShell } from "./src/threads";
import {
  MAX_PROMPT_CHARS,
  promptHistoryEntries,
  promptLengthError,
  resolveDispatchMode,
  stepPromptHistory,
} from "./src/composer";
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
import piMark from "./assets/pi-mark.svg";
import nexoIcon from "./assets/nexo-icon.png";
import arrowUpIcon from "./assets/icons/arrow-up.svg";
import arrowLeftIcon from "./assets/icons/arrow-left.svg";
import arrowRightIcon from "./assets/icons/arrow-right.svg";
import chartIcon from "./assets/icons/chart.svg";
import composeIcon from "./assets/icons/compose.svg";
import cornerUpRightIcon from "./assets/icons/corner-up-right.svg";
import filterIcon from "./assets/icons/filter.svg";
import folderPlusIcon from "./assets/icons/folder-plus.svg";
import gitBranchIcon from "./assets/icons/git-branch.svg";
import listPlusIcon from "./assets/icons/list-plus.svg";
import paperclipIcon from "./assets/icons/paperclip.svg";
import pencilIcon from "./assets/icons/pencil.svg";
import refreshIcon from "./assets/icons/refresh.svg";
import searchIcon from "./assets/icons/search.svg";
import sendIcon from "./assets/icons/send.svg";
import settingsIcon from "./assets/icons/settings.svg";
import shieldOffIcon from "./assets/icons/shield-off.svg";
import sidebarIcon from "./assets/icons/sidebar.svg";
import spinnerIcon from "./assets/icons/spinner.svg";
import stopIcon from "./assets/icons/stop.svg";
import xIcon from "./assets/icons/x.svg";

/** The app draws its own title bar, so the system's bar goes away; the window
 * controls stay in the area `titleBar()` reports. */
const BAR_HEIGHT = 66;
if (isAvailable) Window.setTitleBar({ style: "hidden", height: BAR_HEIGHT });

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
  };
  assistantMessageEvent?: {
    type?: string;
    delta?: string;
    content?: string;
  };
  message?: { role?: string; content?: MessageContent; stopReason?: string };
  toolName?: string;
  /* `queue_update` carries both queues at the top level, not under `data`. */
  steering?: string[];
  followUp?: string[];
};

const pi = new PiSession();
/** The assistant reply still streaming in; committed to the thread when it ends. */
const streaming = signal("");
/** Ticks so the working-exit grace and the row timestamps stay current. */
const now = signal(Date.now());
const draft = signal("");
const connection = signal("starting");
const connectionError = signal("");
const busy = signal(false);
const activity = signal("");
const modelLabel = signal("Pi · local agent");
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
const projectMenuOpen = signal(false);
const modelMenuOpen = signal(false);
const sidebarOpen = signal(true);
/** T3 keeps Working and Settled as bottom shelves, collapsed until you open them. */
const workingShelfOpen = signal(false);
const settledShelfOpen = signal(false);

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

const projectName = "nexo";

/* The editor's box, from T3 Code's `max-h-52 min-h-[calc(2lh+8px)] leading-relaxed`
 * at its 14px prompt size: 4px of padding either side, two lines at rest. */
const EDITOR_LINE_HEIGHT = 22.75;
const MIN_EDITOR_HEIGHT = 2 * EDITOR_LINE_HEIGHT + 8;
const MAX_EDITOR_HEIGHT = 208;
/* T3 Code's `--chat-content-max-width`: 46rem of transcript and composer. */
const CONTENT_MAX_WIDTH = 736;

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

/** The conversation on screen: the thread's stored messages plus the live reply. */
function transcript() {
  const id = activeThreadId();
  const stored = id === null ? [] : messagesOf(id);
  const live = streaming();
  return live === "" ? stored : [...stored, { id: "streaming", role: "assistant" as const, text: live }];
}

/** Opens a thread: resumes its Pi session and re-reads its transcript. */
function openThread(id: string) {
  const shell = shellOf(id);
  if (shell === null) return;
  setActiveThread(id);
  streaming.set("");
  activity.set("");
  connectionError.set("");
  forgetQueue();
  if (isThreadWorking(shell, now())) busy.set(true);
  if (shell.sessionFile !== null) {
    const error = pi.switchSession(shell.sessionFile);
    if (error) connectionError.set(error);
    else pi.getMessages();
  }
}

function shorten(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 32 ? `${clean.slice(0, 32)}…` : clean || "New thread";
}

function messageText(event: RpcEvent): string {
  return contentText(event.message?.content);
}

function handlePiEvent(event: RpcEvent) {
  if (event.type === "response") {
    if (event.command === "get_state" && event.success) {
      connection.set("ready");
      const model = event.data?.model;
      if (model?.name || model?.id) {
        modelLabel.set(`Pi · ${model.name ?? model.id}`);
      }
    }
    if (event.command === "get_state" && !event.success) {
      connection.set("disconnected");
      connectionError.set(event.error ?? "Pi could not read its current state.");
    }
    if (event.command === "new_session" && !event.success) {
      connectionError.set(event.error ?? "Pi could not create a new session.");
    }
    if (event.command === "prompt" && !event.success) {
      connectionError.set(event.error ?? "Pi rejected the prompt.");
      busy.set(false);
      activity.set("");
    }
    if (event.command === "prompt" && event.success && event.data?.disposition === "handled") {
      busy.set(false);
      activity.set("");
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
    if (id !== null && text !== "") recordUserMessage(id, text);
    return;
  }

  if (event.type === "bridge_error") {
    connectionError.set(event.error ?? "Pi's RPC stream returned an error.");
    busy.set(false);
    return;
  }

  if (event.type === "process_exit") {
    connection.set("disconnected");
    connectionError.set("Pi closed the RPC connection. Restart the app to reconnect.");
    busy.set(false);
    activity.set("");
    return;
  }

  if (event.type === "agent_start") {
    busy.set(true);
    activity.set("Pi is working…");
    return;
  }

  if (event.type === "message_update") {
    const update = event.assistantMessageEvent;
    if (update?.type === "text_delta" && update.delta) {
      streaming.set(streaming() + update.delta);
      activity.set("");
    }
    if (update?.type === "thinking_delta") activity.set("Thinking…");
    return;
  }

  if (event.type === "message_end" && event.message?.role !== "user") {
    const text = messageText(event);
    const id = activeThreadId();
    if (text !== "" && id !== null) recordAssistantMessage(id, text);
    streaming.set("");
    if (event.message?.stopReason === "error") {
      connectionError.set("Pi reported an error. Check its provider login and configuration.");
    }
    return;
  }

  if (event.type === "tool_execution_start") {
    activity.set(`Running ${event.toolName ?? "a tool"}…`);
    return;
  }

  if (event.type === "tool_execution_end") {
    activity.set("Reviewing tool output…");
    return;
  }

  if (event.type === "agent_settled") {
    busy.set(false);
    activity.set("");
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
  draft.set("");
  historyIndex.set(null);
}

function sendMessage(prompt: string) {
  if (connection() !== "ready") return;

  /* Every prompt belongs to a thread; sending into a settled one brings it back. */
  let id = activeThreadId();
  if (id === null || shellOf(id) === null) id = createThread(projectName);
  else unsettleThread(id);

  recordUserMessage(id, prompt);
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
  activity.set("Sending to Pi…");

  const error = pi.send(prompt);
  if (error) {
    connectionError.set(error);
    busy.set(false);
    activity.set("");
    return;
  }
  /* Pi will echo this prompt back as a user message; the transcript already has it. */
  pendingLocalUserMessages += 1;
}

/** Prompts this client sent into the active session, whose echo from Pi should
 * not be recorded a second time. */
let pendingLocalUserMessages = 0;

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
  activity.set("");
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
      return;
    }
    sendMessage(promoted.text);
  });
}

/** Pi's queues belong to one session, so another thread starts with none. */
function forgetQueue() {
  finishQueueRewrite();
  pendingLocalUserMessages = 0;
  queue.set([]);
  editingQueueRow.set(null);
  queueExpanded.set(false);
}

function App() {
  /* Snapshot first, then the log's events after the snapshot's cursor. */
  void loadStore().then(() => {
    applyAutoSettle(Date.now());
  });

  const startupError = pi.start();
  if (startupError) {
    connection.set("disconnected");
    connectionError.set(startupError);
  }

  const ticker = setInterval(() => now.set(Date.now()), 1000);
  const poller = setInterval(() => {
    const raw = pi.poll();
    try {
      const events = JSON.parse(raw) as RpcEvent[];
      for (const event of events) {
        ingest(pi.epoch, event);
        handlePiEvent(event);
      }
    } catch {
      connectionError.set("Could not read an event from Pi.");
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
  /* Esc: while a queued prompt is being edited that edit is what Esc leaves;
   * otherwise Pi's RPC docs say clear the queue, then abort, then give the text back. */
  keymap.bind("escape", () => {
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
        <View class="flex-1 min-h-0 items-center justify-center px-6" style={{ flex: 1, minHeight: 0, paddingLeft: 24, paddingRight: 24 }}>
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
            <View class="w-full flex-1 min-h-0 justify-end" style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, flex: 1, minHeight: 0 }}>
              <Scroll class="flex-1" style={{ flex: 1, minHeight: 0 }}>
                <View class="gap-7 py-8" style={{ gap: 28, paddingTop: 32, paddingBottom: 28 }}>
                  <Each of={transcript()} key={(message) => message.id}>
                    {(message) => (
                      <View
                        class="rounded-2xl px-5 py-4"
                        style={{
                          alignSelf: message().role === "user" ? "flex-end" : "flex-start",
                          paddingHorizontal: 20,
                          paddingVertical: 14,
                          borderRadius: 18,
                          backgroundColor: message().role === "user" ? "#171719" : "transparent",
                        }}
                      >
                        <Text style={{ color: "#ededee", fontSize: 16, lineHeight: 25 }}>
                          {message().text || (busy() ? " " : "")}
                        </Text>
                      </View>
                    )}
                  </Each>
                  <If when={activity().length > 0}>
                    <Text style={{ color: "#85858b", fontSize: 13 }}>{activity()}</Text>
                  </If>
                </View>
              </Scroll>
              <QueuedRuns />
              <Composer />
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
        <View class="absolute right-5 top-[72px] z-20 w-[390px] rounded-3xl border border-[#29292b] bg-[#101011] p-4" style={{ position: "absolute", right: 20, top: 72, zIndex: 20, width: 390, borderRadius: 24, borderWidth: 1, borderColor: "#29292b", backgroundColor: "#101011", padding: 16 }}>
          <MenuRow icon="▣" title="This Mac" trailing="⌄" onPress={() => projectMenuOpen.set(false)} />
          <MenuRow icon="↗" title="Open in Zed" trailing="⌄" onPress={() => projectMenuOpen.set(false)} />
          <MenuRow icon="＋" title="Add project script" onPress={() => projectMenuOpen.set(false)} />
          <View style={{ height: 1, backgroundColor: "#262629", marginVertical: 8 }} />
          <MenuRow icon="⑂" title="Initialize Git" onPress={() => projectMenuOpen.set(false)} />
        </View>
      </If>
      <If when={modelMenuOpen()}>
        <View class="absolute z-20 rounded-2xl border border-[#29292b] bg-[#141415] p-2" style={{ position: "absolute", right: 140, bottom: 78, zIndex: 20, borderRadius: 16, borderWidth: 1, borderColor: "#29292b", backgroundColor: "#141415", padding: 8 }}>
          <MenuRow iconSrc={piMark} title={modelLabel()} trailing="Default" onPress={() => modelMenuOpen.set(false)} />
          <MenuRow icon="◉" title="Pi's configured model" onPress={() => modelMenuOpen.set(false)} />
        </View>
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
          height: titleBar().height || BAR_HEIGHT,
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

function TopBar() {
  return (
    <View
      desktop={{ windowDrag: true }}
      class="flex-row items-center justify-between"
      style={{
        height: 58,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingLeft: sidebarOpen() ? 26 : titleBar().left + 8,
        paddingRight: 26,
        borderBottomWidth: 1,
        borderBottomColor: "#0f0f10",
      }}
    >
      <View class="flex-row items-center gap-3" style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <If when={!sidebarOpen()}>
          <IconButton icon="◧" label="Show sidebar" onPress={toggleSidebar} />
        </If>
        <Text style={{ color: "#a3a3a8", fontSize: 16 }}>nexo-nsh</Text>
        <Text style={{ color: "#77777d", fontSize: 18 }}>/</Text>
        <Text style={{ color: "#ededee", fontSize: 16, fontWeight: "500" }}>{activeShell()?.title ?? "New thread"}</Text>
      </View>
      <View class="flex-row items-center gap-4" style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
        <IconButton icon="▤" label="Thread details" onPress={() => modelMenuOpen.set(!modelMenuOpen())} />
        <IconButton icon="□" label="Workspace view" onPress={() => projectMenuOpen.set(!projectMenuOpen())} />
        <IconButton icon="◫" label="Panels" onPress={() => projectMenuOpen.set(!projectMenuOpen())} />
        <View onPress={() => projectMenuOpen.set(!projectMenuOpen())} class="ml-2 flex-row items-center gap-2 rounded-xl border border-[#262628] bg-[#111112] px-3 py-2" style={{ flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 12, borderWidth: 1, borderColor: "#262628", backgroundColor: "#111112", paddingHorizontal: 12, paddingVertical: 8 }}>
          <Text style={{ color: "#d0d0d4", fontSize: 13 }}>⌘</Text>
          <Text style={{ color: "#c4c4c8", fontSize: 13 }}>{pi.directory.split(/[\\/]/).pop() || "Workspace"}</Text>
          <Text style={{ color: "#86868b", fontSize: 12 }}>⌄</Text>
        </View>
      </View>
    </View>
  );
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
            <ComposerControl onPress={() => modelMenuOpen.set(!modelMenuOpen())} label={modelLabel()} icon={<PiMark size={16} />} maxWidth={224} />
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
                src={running() ? (mode() === "queue" ? listPlusIcon : cornerUpRightIcon) : sendIcon}
                style={{ width: running() ? 16 : 14, height: running() ? 16 : 14, tintColor: ready() && hasDraft() ? "#ffffff" : "#a1a1a1" }}
              />
            </View>
          </If>
        </View>
      </View>

      {/* T3 Code's context strip: a bare row under the card naming the project. */}
      <View class="flex-row items-center w-full" style={{ flexDirection: "row", alignItems: "center", width: "100%", paddingHorizontal: 8, paddingTop: 8, gap: 8 }}>
        <Image src={gitBranchIcon} style={{ width: 12, height: 12, tintColor: "#a1a1a1", flexShrink: 0 }} />
        <Text style={{ color: "#a1a1a1", fontSize: 12 }}>{pi.directory.split(/[\\/]/).pop() || "Workspace"}</Text>
        <If when={activeShell()?.branch !== null && activeShell() !== null}>
          <Text style={{ color: "#a1a1a1", fontSize: 12 }}>{`· ${activeShell()?.branch}`}</Text>
        </If>
      </View>
    </View>
  );
}

/** A footer control of T3 Code's composer: `ComposerControl`, sm and xs. */
function ComposerControl(props: { label: string; icon: JSX.Element; onPress: () => void; small?: boolean; maxWidth?: number }) {
  const height = 28;
  return (
    <View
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

function MenuRow(props: { icon?: string; iconSrc?: ImageAsset; title: string; trailing?: string; onPress: () => void }) {
  return (
    <View onPress={props.onPress} class="flex-row items-center gap-3 rounded-xl px-3 py-3 active:bg-[#1d1d1f]" style={{ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 12 }}>
      <If when={props.iconSrc === undefined}>
        <Text style={{ color: "#a7a7ad", fontSize: 17, width: 18 }}>{props.icon}</Text>
      </If>
      <If when={props.iconSrc !== undefined}>
        <View style={{ width: 18, alignItems: "center" }}>
          <PiMark size={16} src={props.iconSrc} />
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
function PiMark(props: { size: number; src?: ImageAsset }) {
  return <Image src={props.src ?? piMark} style={{ width: props.size, height: props.size, flexShrink: 0 }} />;
}

function IconButton(props: { icon?: string; src?: ImageAsset; label: string; tint?: string; onPress: () => void }) {
  return (
    <View onPress={props.onPress} accessibilityLabel={props.label} class="h-8 w-8 shrink-0 items-center justify-center rounded-lg active:bg-[#202022]" style={{ width: 32, height: 32, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 8 }}>
      <If when={props.src !== undefined}>
        <Image src={props.src} style={{ width: 17, height: 17, tintColor: props.tint ?? "#939399" }} />
      </If>
      <If when={props.src === undefined}>
        <Text style={{ color: "#939399", fontSize: 16, lineHeight: 20, textAlign: "center" }}>{props.icon}</Text>
      </If>
    </View>
  );
}

mount(App);
