import { cleanup, Clipboard, effect, signal, Text, View } from "nsh";
import { Menu } from "nsh/desktop";
import { t } from "nsh/i18n";
import { TerminalScreen } from "nexo/native";
import type { TerminalScreenRef } from "nexo/native";
import type { DaemonCommands, TerminalSession } from "./daemonCommands";
import { terminalSelection } from "./terminalContext";
import { palette } from "./theme";

const INPUT_CHUNK = 16 * 1024;
const INPUT_LIMIT = 256 * 1024;

export function TerminalPane(props: {
  session: () => TerminalSession;
  threadId: string;
  commands: () => DaemonCommands | null;
  initialFocus: boolean;
  onFocusChange: (id: string, focused: boolean) => void;
  onClose: () => void;
  onSplit: (axis: "horizontal" | "vertical") => void;
  onNew: () => void;
  onAddContext: (text: string) => void;
  onExit: (id: string, exitCode: number) => void;
  onReady: (id: string, node: TerminalScreenRef | null) => void;
}) {
  const id = props.session().id;
  const ref = signal<TerminalScreenRef | null>(null);
  const sized = signal(false);
  const issue = signal("");
  const reload = signal(0);
  const requestReload = () => reload.set(reload() + 1);
  let replaying = true;
  let size: { cols: number; rows: number } | null = null;
  let sizeSent = "";
  let pending = "";
  let flushing = false;
  let resizeInFlight = false;
  let closed = false;
  let laidOut = false;
  let receivedOutput = false;
  let selection = "";
  let shownSelection = "";

  function attachSelection(text: string) {
    const excerpt = terminalSelection(text);
    if (excerpt) props.onAddContext(excerpt);
  }

  const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
  const attach = (node: TerminalScreenRef) => {
    ref.set(node);
    props.onReady(id, node);
    if (laidOut && props.initialFocus) node.focus();
  };
  cleanup(() => {
    closed = true;
    props.onFocusChange(id, false);
    props.onReady(id, null);
  });

  async function sendSize() {
    if (closed || resizeInFlight || replaying || size === null || props.session().exitCode !== null) return;
    const daemon = props.commands();
    if (daemon === null) return;
    const current = size;
    const key = `${current.cols}:${current.rows}`;
    if (key === sizeSent) return;
    resizeInFlight = true;
    try {
      await daemon.resizeTerminal(props.threadId, id, current.cols, current.rows);
      sizeSent = key;
    } catch (error) {
      if (!closed) issue.set(errorText(error));
      return;
    } finally {
      resizeInFlight = false;
    }
    if (size !== current) void sendSize();
  }

  effect(() => {
    const node = ref();
    const daemon = props.commands();
    reload();
    if (node === null || daemon === null || !sized()) return;
    let cancelled = false;
    cleanup(() => { cancelled = true; });
    replaying = true;
    sizeSent = "";
    if (receivedOutput) node.reset();
    issue.set("");

    void (async () => {
      let cursor: number | null = null;
      let lastFrameSize = "";
      while (!cancelled) {
        const page = await daemon.readTerminal(props.threadId, id, cursor);
        if (cancelled) return;
        if (page.reset) {
          replaying = true;
          node.reset();
          lastFrameSize = "";
        }
        cursor = page.cursor;
        const frameSize = page.size ?? size;
        if (frameSize !== null) {
          const key = `${frameSize.cols}:${frameSize.rows}`;
          if (page.data || key !== lastFrameSize) {
            receivedOutput = true;
            node.writeFrame(page.data, frameSize.cols, frameSize.rows, replaying);
            lastFrameSize = key;
          }
        }
        if (replaying && page.caughtUp) {
          replaying = false;
        }
        if (page.exitCode !== null) {
          props.onExit(id, page.exitCode);
          return;
        }
        void sendSize();
      }
    })().catch((error) => {
      if (!cancelled) issue.set(errorText(error));
    });
  });

  async function flushInput() {
    if (flushing) return;
    flushing = true;
    try {
      while (!closed && pending.length > 0) {
        const daemon = props.commands();
        if (daemon === null) break;
        let length = Math.min(INPUT_CHUNK, pending.length);
        const last = pending.charCodeAt(length - 1);
        if (last >= 0xd800 && last <= 0xdbff && length < pending.length) length -= 1;
        const data = pending.slice(0, length);
        pending = pending.slice(length);
        await daemon.writeTerminal(props.threadId, id, data);
      }
    } catch (error) {
      if (!closed) issue.set(errorText(error));
    } finally {
      pending = "";
      flushing = false;
    }
  }

  return (
    <View
      testID={`terminal-pane-${props.session().number}`}
      selectable
      onSelectionChange={({ text }) => {
        selection = text;
        if (!text) shownSelection = "";
      }}
      // NSH 0.12 replaces the system selection menu; keep its editing roles.
      contextMenu={[
        { role: "copy" },
        { role: "selectAll" },
        {
          label: t("terminal.addToChat"),
          onSelect: () => attachSelection(selection),
        },
      ]}
      onMouseUp={({ button, pagePosition }) => {
        const selected = selection;
        if (button !== "left" || !selected.trim() || selected === shownSelection) return;
        shownSelection = selected;
        void Menu.popup([
          { label: t("terminal.addToChat"), onSelect: () => attachSelection(selected) },
          { label: t("common.copy"), onSelect: () => { void Clipboard.writeText(selected).catch(() => {}); } },
        ], pagePosition).catch(() => {});
      }}
      onLayout={({ bounds }) => {
        if (laidOut || bounds.size.width === 0 || bounds.size.height === 0) return;
        laidOut = true;
        if (props.initialFocus) ref()?.focus();
      }}
      onContextMenu={(event) => {
        const selected = selection;
        void Menu.popup([
          ...(selected ? [
            { label: t("terminal.addToChat"), onSelect: () => attachSelection(selected) },
          ] : []),
          { label: t("terminal.copyOutput"), onSelect: () => { void ref()?.text().then((text) => Clipboard.writeText(text)).catch(() => {}); } },
          { label: t("terminal.new"), onSelect: props.onNew },
          { label: t("terminal.split"), onSelect: () => props.onSplit("horizontal") },
          { label: t("terminal.stack"), onSelect: () => props.onSplit("vertical") },
          { label: t("terminal.closePane"), onSelect: props.onClose },
        ], event.pagePosition).catch(() => {});
      }}
      style={{ flex: 1, minWidth: 0, minHeight: 0, padding: 8, backgroundColor: palette.background }}
    >
      <TerminalScreen
        testID={`terminal-screen-${props.session().number}`}
        accessibilityLabel={t("terminal.label", { number: props.session().number })}
        style={{ flex: 1, minWidth: 0, minHeight: 0 }}
        ref={attach}
        onFocusChange={({ focused }) => props.onFocusChange(id, focused)}
        onResize={(event) => {
          size = { cols: Math.min(event.cols, 512), rows: Math.min(event.rows, 512) };
          sized.set(true);
          void sendSize();
        }}
        onData={({ data }) => {
          if (closed || replaying || props.session().exitCode !== null) return;
          if (pending.length + data.length > INPUT_LIMIT) {
            issue.set(t("terminal.inputLimit"));
            return;
          }
          pending += data;
          void flushInput();
        }}
      />
      <If when={props.session().exitCode !== null}>
        <Text style={{ color: palette.mutedForeground, fontSize: 12, paddingTop: 5 }}>
          {t("terminal.exited", { code: props.session().exitCode ?? 0 })}
        </Text>
      </If>
      <If when={issue() !== ""}>
        <View onPress={requestReload} style={{ paddingTop: 5, gap: 4 }}>
          <Text style={{ color: palette.errorForeground, fontSize: 12 }}>{issue()}</Text>
          <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{t("terminal.reconnect")}</Text>
        </View>
      </If>
    </View>
  );
}
