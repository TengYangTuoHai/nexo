import { cleanup, Image, keymap, LayoutAnimation, mount, signal, Scroll, Text, View } from "nsh";
import type { ImageAsset } from "nsh";
import { Input } from "nsh/base";
import { isAvailable, titleBar, Window } from "nsh/desktop";
import { PiSession } from "nexo/native";
import {
  activeShell,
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
import type { ThreadShell } from "./src/threads";
import piMark from "./assets/pi-mark.svg";
import nexoIcon from "./assets/nexo-icon.png";
import arrowLeftIcon from "./assets/icons/arrow-left.svg";
import arrowRightIcon from "./assets/icons/arrow-right.svg";
import chartIcon from "./assets/icons/chart.svg";
import composeIcon from "./assets/icons/compose.svg";
import filterIcon from "./assets/icons/filter.svg";
import folderPlusIcon from "./assets/icons/folder-plus.svg";
import gitBranchIcon from "./assets/icons/git-branch.svg";
import refreshIcon from "./assets/icons/refresh.svg";
import searchIcon from "./assets/icons/search.svg";
import settingsIcon from "./assets/icons/settings.svg";
import sidebarIcon from "./assets/icons/sidebar.svg";
import spinnerIcon from "./assets/icons/spinner.svg";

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
  };
  assistantMessageEvent?: {
    type?: string;
    delta?: string;
    content?: string;
  };
  message?: {
    role?: string;
    content?: Array<{ type?: string; text?: string }>;
    stopReason?: string;
  };
  toolName?: string;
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
  const blocks = event.message?.content ?? [];
  return blocks
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text ?? "")
    .join("");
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

function sendMessage(text = draft()) {
  const prompt = text.trim();
  if (!prompt || busy() || connection() !== "ready") return;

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
  connectionError.set("");
  busy.set(true);
  activity.set("Sending to Pi…");

  const error = pi.send(prompt);
  if (error) {
    connectionError.set(error);
    busy.set(false);
    activity.set("");
  }
}

function startNewThread() {
  if (busy()) pi.abort();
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
}

function stopPi() {
  const error = pi.abort();
  if (error) connectionError.set(error);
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

  return (
    <View class="flex-1 flex-row bg-[#030303] text-[#ededed]" style={{ backgroundColor: "#030303" }}>
      <View style={{ width: sidebarOpen() ? 350 : 0, flexShrink: 0, overflow: "hidden" }}>
        <Sidebar />
      </View>
      <View class="flex-1 min-w-0 flex-col" style={{ flex: 1, minWidth: 0, backgroundColor: "#030303" }}>
        <TopBar />
        <View class="flex-1 min-h-0 items-center justify-center px-6" style={{ flex: 1, minHeight: 0, paddingLeft: 24, paddingRight: 24 }}>
          <If when={transcript().length === 0}>
            <View class="w-full max-w-[960px] items-center gap-5" style={{ width: "100%", maxWidth: 960, alignItems: "center", gap: 18 }}>
              <Text style={{ color: "#f2f2f3", fontSize: 38, fontWeight: "500", textAlign: "center" }}>
                What should we build in nexo-nsh?
              </Text>
              <Text style={{ color: "#8b8b91", fontSize: 18 }}>or start without a project</Text>
              <Composer />
            </View>
          </If>
          <If when={transcript().length > 0}>
            <View class="w-full max-w-[960px] flex-1 min-h-0 justify-end" style={{ width: "100%", maxWidth: 960, flex: 1, minHeight: 0 }}>
              <Scroll class="flex-1" style={{ flex: 1, minHeight: 0 }}>
                <View class="gap-7 py-8" style={{ gap: 28, paddingTop: 32, paddingBottom: 28 }}>
                  <Each of={transcript()} key={(message) => message.id}>
                    {(message) => (
                      <View
                        class="max-w-[760px] rounded-2xl px-5 py-4"
                        style={{
                          alignSelf: message().role === "user" ? "flex-end" : "flex-start",
                          maxWidth: 760,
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
              <Composer />
            </View>
          </If>
        </View>
        <If when={connectionError().length > 0}>
          <View class="mx-6 mb-3 rounded-xl border border-[#5a3434] bg-[#241414] px-4 py-3" style={{ marginLeft: 24, marginRight: 24, marginBottom: 12, borderRadius: 12, borderWidth: 1, borderColor: "#5a3434", backgroundColor: "#241414", paddingHorizontal: 16, paddingVertical: 12 }}>
            <Text style={{ color: "#f0b0a8", fontSize: 13 }}>{connectionError()}</Text>
          </View>
        </If>
        <View class="items-end px-6 pb-3" style={{ alignItems: "flex-end", paddingHorizontal: 24, paddingBottom: 12 }}>
          <Text style={{ color: "#77777d", fontSize: 13 }}>◈  Full access</Text>
        </View>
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
        <View class="absolute bottom-[112px] right-[96px] z-20 rounded-2xl border border-[#29292b] bg-[#141415] p-2" style={{ position: "absolute", right: 96, bottom: 112, zIndex: 20, borderRadius: 16, borderWidth: 1, borderColor: "#29292b", backgroundColor: "#141415", padding: 8 }}>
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

function Composer() {
  const isReady = () => connection() === "ready";
  const sending = () => busy();

  return (
    <View class="mt-1 w-full rounded-[22px] border border-[#262628] bg-[#101011] px-5 pt-4 pb-3" style={{ width: "100%", marginTop: 4, borderRadius: 22, borderWidth: 1, borderColor: "#262628", backgroundColor: "#101011", paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12 }}>
      <Input
        value={draft()}
        onChange={(event) => draft.set(event.value)}
        onSubmit={(event) => sendMessage(event.text)}
        placeholder="Ask anything.  @ files,  $ skills,  / commands"
        multiline
        submitBehavior="submit"
        style={{ minHeight: 66, maxHeight: 180, color: "#d9d9dc", fontSize: 16, lineHeight: 24, backgroundColor: "transparent", padding: 0, borderWidth: 0 }}
      />
      <View class="mt-3 flex-row items-center justify-between" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 12 }}>
        <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <IconButton icon="⌁" label="Attach file" onPress={() => connectionError.set("File attachments will be added after the Pi RPC chat path.")} />
          <If when={!isReady()}>
            <Text style={{ color: connection() === "disconnected" ? "#d98b7d" : "#88888e", fontSize: 12 }}>
              {connection() === "disconnected" ? "Pi unavailable" : "Connecting to Pi…"}
            </Text>
          </If>
        </View>
        <View class="flex-row items-center gap-2" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View onPress={() => modelMenuOpen.set(!modelMenuOpen())} class="flex-row items-center gap-2 rounded-xl bg-[#19191b] px-3 py-2" style={{ flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 12, backgroundColor: "#19191b", paddingHorizontal: 12, paddingVertical: 8 }}>
            <PiMark size={15} />
            <Text style={{ color: "#e1e1e4", fontSize: 14 }}>{modelLabel()}</Text>
            <Text style={{ color: "#c6c6ca", fontSize: 13 }}>High</Text>
          </View>
          <View
            onPress={sending() ? stopPi : () => sendMessage()}
            class="h-10 w-10 items-center justify-center rounded-full"
            style={{ width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: 22, backgroundColor: sending() ? "#38211d" : isReady() && draft().trim() ? "#d9d9dc" : "#2b2b2d" }}
          >
            <Text style={{ color: sending() ? "#e49a7c" : isReady() && draft().trim() ? "#202023" : "#77777d", fontSize: sending() ? 15 : 20, fontWeight: "600" }}>
              {sending() ? "■" : "↑"}
            </Text>
          </View>
        </View>
      </View>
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
