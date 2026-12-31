import { cleanup, computed, effect, Scroll, signal, Text, View, windowSize } from "nsh";
import { Dialog, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import type { TerminalScreenRef } from "nexo/native";
import { randomUUID } from "crypto";
import { t } from "nsh/i18n";
import { commandsForEnvironment } from "./environments";
import type { TerminalAxis, TerminalSession } from "./daemonCommands";
import type { EnvironmentId } from "./threads";
import { groupTerminals, selectedTerminalTab, selectTerminalTab } from "./terminalPanelState";
import { TerminalPane } from "./terminalPane";
import { DialogAction } from "./ui";
import { Icon, IconButton, tip } from "./ui";
import { palette } from "./theme";
import terminalIcon from "../assets/icons/terminal.svg";
import sideIcon from "../assets/icons/panel-right.svg";
import stackIcon from "../assets/icons/panel-bottom.svg";
import closeIcon from "../assets/icons/x.svg";

export type TerminalShortcuts = {
  newTab: () => void;
  split: (axis: TerminalAxis) => void;
  closePane: () => void;
};

export function TerminalPanel(props: {
  threadId: string;
  environmentId: EnvironmentId;
  threadKey: string;
  toolbarHeight: number;
  embedded?: boolean;
  close: () => void;
  onKeyboardFocus: (shortcuts: TerminalShortcuts | null) => void;
  onAddContext: (session: TerminalSession, text: string) => void;
}) {
  const commands = computed(() => commandsForEnvironment(props.environmentId));
  const sessions = signal<TerminalSession[]>([]);
  const selected = signal<string | null>(selectedTerminalTab(props.threadKey));
  const focused = signal<string | null>(null);
  const busy = signal(false);
  const loading = signal(true);
  const problem = signal("");
  const confirmation = signal<string[] | null>(null);
  const tabs = computed(() => groupTerminals(sessions()));
  const current = computed(() => tabs().find((tab) => tab.id === selected()) ?? tabs()[0] ?? null);
  const paneIds = computed(() => current()?.panes.map((pane) => pane.id) ?? []);
  const refs = new Map<string, TerminalScreenRef>();
  let keyboardFocus: string | null = null;
  const find = (id: string) => sessions().find((pane) => pane.id === id);
  let disposed = false;
  let revision = 0;
  let focusOnMount: string | null = null;
  cleanup(() => {
    disposed = true;
    if (keyboardFocus !== null) props.onKeyboardFocus(null);
  });

  function select(tabId: string | null, paneId: string | null) {
    selectTerminalTab(props.threadKey, tabId);
    focusOnMount = paneId;
    selected.set(tabId);
    focused.set(paneId);
    if (paneId !== null) refs.get(paneId)?.focus();
  }

  function update(next: TerminalSession[]) {
    if (JSON.stringify(sessions()) === JSON.stringify(next)) return;
    const previous = tabs().findIndex((tab) => tab.id === selected());
    sessions.set(next);
    if (!tabs().some((tab) => tab.id === selected())) {
      const tab = tabs()[Math.max(0, Math.min(previous, tabs().length - 1))];
      select(tab?.id ?? null, tab?.panes[0].id ?? null);
    }
    if (focused() === null || !current()?.panes.some((pane) => pane.id === focused())) {
      focused.set(current()?.panes[0].id ?? null);
    }
  }

  async function refresh() {
    const daemon = commands();
    if (daemon === null || !daemon.supportsTerminal()) return;
    const version = ++revision;
    try {
      const next = await daemon.listTerminals(props.threadId);
      if (!disposed && version === revision) update(next);
    } catch (error) {
      if (!disposed && version === revision) problem.set(errorText(error));
    } finally {
      if (!disposed && version === revision) loading.set(false);
    }
  }

  effect(() => {
    const daemon = commands();
    if (daemon === null || !daemon.supportsTerminal()) return;
    void refresh();
    const timer = setInterval(() => { if (!busy()) void refresh(); }, 3000);
    cleanup(() => {
      ++revision;
      clearInterval(timer);
    });
  });

  async function perform(action: (daemon: NonNullable<ReturnType<typeof commands>>) => Promise<void>) {
    const daemon = commands();
    if (busy() || daemon === null || !daemon.supportsTerminal()) return;
    ++revision;
    busy.set(true);
    problem.set("");
    try {
      await action(daemon);
    } catch (error) {
      if (!disposed) problem.set(errorText(error));
    } finally {
      if (!disposed) {
        await refresh();
        busy.set(false);
      }
    }
  }

  const open = (tabId: string | null = null, axis: TerminalAxis = "horizontal") => void perform(async (daemon) => {
    const id = randomUUID();
    const opened = await daemon.openTerminal(props.threadId, id, tabId, axis);
    if (disposed) return;
    const next = sessions().map((pane) =>
      pane.tabId === opened.tabId ? { ...pane, axis: opened.axis } : pane);
    focusOnMount = id;
    sessions.set([...next, opened]);
    select(opened.tabId, id);
  });

  const close = (ids: string[]) => void perform(async (daemon) => {
    await Promise.all(ids.map((id) => daemon.closeTerminal(props.threadId, id)));
    if (!disposed) update(sessions().filter((pane) => !ids.includes(pane.id)));
  });
  const confirmClose = (ids: string[]) => {
    if (!disabled() && confirmation() === null) confirmation.set(ids);
  };

  const split = (axis: TerminalAxis) => {
    const tab = current();
    if (tab !== null && tab.panes.length < 4 && confirmation() === null) open(tab.id, axis);
  };
  function observeFocus(id: string, hasFocus: boolean) {
    if (disposed) return;
    if (hasFocus) {
      keyboardFocus = id;
      focused.set(id);
      props.onKeyboardFocus({
        newTab: () => { if (confirmation() === null) open(); },
        split,
        closePane: () => confirmClose([id]),
      });
    } else if (keyboardFocus === id) {
      keyboardFocus = null;
      props.onKeyboardFocus(null);
    }
  }
  const unavailable = () => commands() === null || !commands()?.supportsTerminal();
  const disabled = () => unavailable() || busy();
  const splitDisabled = () => disabled() || current() === null || paneIds().length >= 4;

  return (
    <View
      testID="thread-terminal-panel"
      style={{
        flex: 1,
        minHeight: 0,
        borderLeftWidth: props.embedded === true ? 0 : 1,
        borderColor: palette.border,
        backgroundColor: palette.background,
      }}
    >
      <View style={{
        height: props.toolbarHeight, flexDirection: "row", alignItems: "center", gap: 4,
        paddingHorizontal: 8, borderBottomWidth: 1, borderColor: palette.border,
        backgroundColor: palette.sidebar,
      }}>
        <Scroll horizontal style={{ flex: 1, minWidth: 0 }} contentStyle={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Each of={tabs()} key={(tab) => tab.id}>
            {(tab) => (
              <View style={{
                flexDirection: "row", alignItems: "center", borderRadius: 6,
                backgroundColor: current()?.id === tab().id ? palette.accent : "transparent",
              }}>
                <View
                  testID={`terminal-tab-${tab().panes[0].number}`}
                  onPress={() => select(tab().id, tab().panes[0].id)}
                  accessibilityState={{ selected: current()?.id === tab().id }}
                  tooltip={tip(tab().panes[0].cwd)}
                  style={{ paddingLeft: 8, paddingRight: 4, height: 28, flexDirection: "row", alignItems: "center", gap: 5 }}
                >
                  <Icon src={terminalIcon} size={13} tint={palette.mutedForeground} />
                  <Text style={{ fontSize: 12, color: palette.foreground }}>
                    {t("terminal.label", { number: tab().panes[0].number })}
                  </Text>
                </View>
                <View
                  testID={`terminal-close-tab-${tab().panes[0].number}`}
                  accessibilityLabel={t("terminal.closeTab")}
                  tooltip={tip(t("terminal.closeTab"))}
                  disabled={disabled()}
                  onPress={() => confirmClose(tab().panes.map((pane) => pane.id))}
                  style={{ width: 22, height: 24, alignItems: "center", justifyContent: "center" }}
                >
                  <Icon src={closeIcon} size={13} tint={palette.mutedForeground} />
                </View>
              </View>
            )}
          </Each>
        </Scroll>
        <View
          testID="terminal-new"
          accessibilityLabel={t("terminal.new")}
          tooltip={tip(t("terminal.new"))}
          disabled={disabled()}
          onPress={() => open()}
          hoverStyle={{ backgroundColor: palette.accent }}
          style={{ width: 30, height: 30, borderRadius: 6, alignItems: "center", justifyContent: "center" }}
        >
          <Text style={{ color: palette.foreground, fontSize: 20, lineHeight: 24 }}>+</Text>
        </View>
        <IconButton testID="terminal-split" src={sideIcon} label={t("terminal.split")} disabled={splitDisabled()} onPress={() => split("horizontal")} />
        <IconButton testID="terminal-stack" src={stackIcon} label={t("terminal.stack")} disabled={splitDisabled()} onPress={() => split("vertical")} />
        <If when={props.embedded !== true}>
          <IconButton testID="terminal-hide" src={closeIcon} label={t("terminal.hide")} onPress={props.close} />
        </If>
      </View>
      <If when={unavailable()}>
        <View style={{ flex: 1, padding: 20, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: palette.mutedForeground, fontSize: 13, textAlign: "center" }}>
            {commands() === null ? t("environment.isDisconnected") : t("terminal.updateDaemon")}
          </Text>
        </View>
      </If>
      <If when={!unavailable() && current() === null}>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16 }}>
          <If when={loading() || busy()}>
            <Text style={{ fontSize: 13, color: palette.mutedForeground }}>{t("terminal.loading")}</Text>
          </If>
          <If when={!loading() && !busy()}>
            <View
              testID="terminal-empty-new"
              onPress={() => open()}
              style={{ alignItems: "center", flexDirection: "row", gap: 7, padding: 8, borderRadius: 6, backgroundColor: palette.accent }}
            >
              <Icon src={terminalIcon} size={15} tint={palette.foreground} />
              <Text style={{ fontSize: 13, color: palette.foreground }}>{t("terminal.new")}</Text>
            </View>
          </If>
        </View>
      </If>
      <If when={!unavailable() && current() !== null}>
        <ResizablePanelGroup
          axis={current()?.panes[0].axis ?? "horizontal"}
          handleClass="w-[2px] bg-border group-hover:bg-muted-foreground"
          handleAccessibilityLabel={t("terminal.resizePane")}
          style={{ flex: 1, minHeight: 0 }}
        >
          <Each of={paneIds()} key={(id) => id}>
            {(paneId) => {
              const id = paneId();
              const initial = find(id)!;
              const pane = () => find(id) ?? initial;
              return (
                <ResizablePanel minSize={80} class="flex-col" style={{ minHeight: 0 }}>
                  <If when={paneIds().length > 1}>
                    <View style={{
                      flexDirection: "row", alignItems: "center", paddingLeft: 8, gap: 4,
                      backgroundColor: focused() === id ? palette.accent : palette.sidebar,
                    }}>
                      <View onPress={() => { focused.set(id); refs.get(id)?.focus(); }} style={{ flex: 1, minWidth: 0, paddingVertical: 5 }}>
                        <Text style={{ numberOfLines: 1, fontSize: 11, color: palette.mutedForeground }}>
                          {t("terminal.label", { number: pane().number })}
                        </Text>
                      </View>
                      <View
                        testID={`terminal-close-pane-${pane().number}`}
                        accessibilityLabel={t("terminal.closePane")}
                        tooltip={tip(t("terminal.closePane"))}
                        disabled={disabled()}
                        onPress={() => confirmClose([id])}
                        style={{ width: 24, height: 24, alignItems: "center", justifyContent: "center" }}
                      >
                        <Icon src={closeIcon} size={13} tint={palette.mutedForeground} />
                      </View>
                    </View>
                  </If>
                  <TerminalPane
                    threadId={props.threadId}
                    session={pane}
                    commands={() => commands()}
                    initialFocus={focusOnMount === id || (focusOnMount === null && paneIds()[0] === id)}
                    onFocusChange={observeFocus}
                    onClose={() => confirmClose([id])}
                    onSplit={split}
                    onNew={() => open()}
                    onAddContext={(text) => props.onAddContext(pane(), text)}
                    onExit={(id, exitCode) => sessions.set(sessions().map((pane) => pane.id === id ? { ...pane, exitCode } : pane))}
                    onReady={(id, ref) => {
                      if (ref === null) refs.delete(id);
                      else refs.set(id, ref);
                    }}
                  />
                </ResizablePanel>
              );
            }}
          </Each>
        </ResizablePanelGroup>
      </If>
      <If when={problem() !== ""}>
        <View role="alert" style={{ padding: 8 }}>
          <Text style={{ color: palette.errorForeground, fontSize: 12 }}>{problem()}</Text>
        </View>
      </If>
      <If when={confirmation() !== null}>
        <Dialog
          backdropStyle={{ backgroundColor: palette.scrim }}
          onOpenChange={({ open }) => { if (!open) confirmation.set(null); }}
          style={{ position: "absolute", top: Math.max(80, windowSize().height * 0.22), alignSelf: "center", width: 390, maxWidth: "92%", borderRadius: 12, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.popover, padding: 16, gap: 10 }}
        >
          <Text style={{ color: palette.foreground, fontSize: 15, fontWeight: "500" }}>
            {t("terminal.confirmTitle")}
          </Text>
          <Text style={{ color: palette.mutedForeground, fontSize: 13 }}>
            {t("terminal.confirmBody")}
          </Text>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <DialogAction testID="terminal-close-cancel" label={t("common.cancel")} disabled={() => false} onPress={() => confirmation.set(null)} />
            <DialogAction testID="terminal-close-confirm" label={t("terminal.closePane")} primary destructive disabled={disabled} onPress={() => {
              const ids = confirmation();
              confirmation.set(null);
              if (ids !== null) close(ids);
            }} />
          </View>
        </Dialog>
      </If>
    </View>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
