/**
 * The running subagents capsule and expandable inspector docked above the todo
 * panel and composer (following Alma's subagent pill).
 *
 * Purely derived from the active thread's projected messages and live draft via
 * `collectThreadSubagents`: hidden while no subagents are running and the panel
 * is closed, so idle threads stay quiet. Expanding it lists every active
 * subagent (plus recently settled ones while open), lets the reader expand any
 * entry inline to inspect its prompt, nested tool calls, steps and output, or
 * jump straight to its card in the transcript.
 */

import { cleanup, computed, linkedSignal, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import botIcon from "../assets/icons/bot.svg";
import checkIcon from "../assets/icons/check.svg";
import circleAlertIcon from "../assets/icons/circle-alert.svg";
import cornerUpRightIcon from "../assets/icons/corner-up-right.svg";
import dshChevronIcon from "../assets/icons/dsh-chevron-down.svg";
import minusIcon from "../assets/icons/minus.svg";
import { projectedMessages, projectedStreaming } from "./daemonProjection";
import { now } from "./model/clock";
import { EASE, MOTION, SCALE, duration } from "./motion";
import { android, ios } from "./platform";
import { iosTheme, m3, palette, withAlpha } from "./theme";
import { activeThreadId } from "./threads";
import {
  collectThreadSubagents,
  formatRunDuration,
  formatWorkingDuration,
  isSubagentRunning,
} from "./timeline";
import type { CallRow, SubagentStatus } from "./timeline";
import { ToolRowView } from "./transcriptProcess";
import { requestJumpToCall } from "./transcriptState";
import { Icon, WorkingSpinner, focusRing } from "./ui";

const LIST_MAX_HEIGHT = 240;
const RECENT_SETTLED_LIMIT = 6;

const dockOpenState = signal(false);
let closeActiveDock: (() => void) | null = null;

/** Whether the composer's subagent dock panel is currently expanded. */
export function isSubagentDockOpen(): boolean {
  return dockOpenState();
}

/** Closes the composer's subagent dock panel if open. */
export function closeSubagentDock(): void {
  closeActiveDock?.();
}

function activeThreadSubagents(): CallRow[] {
  const id = activeThreadId();
  if (id === null) return [];
  return collectThreadSubagents(projectedMessages(id), projectedStreaming(id));
}

function dockTheme() {
  if (ios) {
    return {
      surface: iosTheme.card,
      border: iosTheme.separator,
      rowSurface: iosTheme.fillSecondary,
      foreground: iosTheme.label,
      muted: iosTheme.secondaryLabel,
      accent: iosTheme.accent,
      headerHeight: 44,
      rowMinHeight: 44,
      radius: 14,
    };
  }
  if (android) {
    return {
      surface: m3.surfaceContainerHigh,
      border: m3.outlineVariant,
      rowSurface: m3.surfaceContainerHighest,
      foreground: m3.onSurface,
      muted: m3.onSurfaceVariant,
      accent: m3.primary,
      headerHeight: 48,
      rowMinHeight: 48,
      radius: 16,
    };
  }
  return {
    surface: palette.popover,
    border: palette.border,
    rowSurface: withAlpha(palette.muted, 0.55),
    foreground: palette.foreground,
    muted: palette.mutedForeground,
    accent: palette.primary,
    headerHeight: 36,
    rowMinHeight: 36,
    radius: 12,
  };
}

function statusOf(call: CallRow): SubagentStatus {
  const status = call.subagentMeta?.status;
  if (status !== undefined) return status;
  if (call.running) return "running";
  return call.failed ? "failed" : "completed";
}

function statusTint(status: SubagentStatus, accent: string, muted: string): string {
  switch (status) {
    case "running": return accent;
    case "completed": return palette.success;
    case "failed": return palette.error;
    case "cancelled": return muted;
  }
}

function elapsedLabel(call: CallRow, running: boolean): string {
  const started = call.startedAtMs ?? call.at;
  if (started === null || started === undefined) return "";
  if (running) return formatWorkingDuration(Math.max(0, now() - started));
  const ended = call.endedAtMs;
  if (ended === null || ended === undefined || ended < started) return "";
  return formatRunDuration(ended - started);
}

/** `calls` is for probes/tests; the app always reads the active thread's subagents. */
export function SubagentDock(props: { calls?: () => readonly CallRow[] } = {}) {
  const open = linkedSignal(() => {
    activeThreadId();
    dockOpenState.set(false);
    return false;
  });
  const expandedIds = linkedSignal<string[]>(() => {
    activeThreadId();
    return [];
  });
  const setOpen = (next: boolean) => {
    open.set(next);
    dockOpenState.set(next);
  };
  closeActiveDock = () => setOpen(false);
  cleanup(() => {
    dockOpenState.set(false);
    closeActiveDock = null;
  });

  const allSubagents = computed(() =>
    props.calls === undefined ? activeThreadSubagents() : [...props.calls()],
  );
  const running = computed(() => allSubagents().filter(isSubagentRunning));
  const listed = computed(() => {
    const active: CallRow[] = [];
    const settled: CallRow[] = [];
    for (const call of allSubagents()) {
      if (isSubagentRunning(call)) active.push(call);
      else settled.push(call);
    }
    const recentSettled = settled.slice(-RECENT_SETTLED_LIMIT).reverse();
    return [...active, ...recentSettled];
  });
  const visible = computed(() => running().length > 0 || (open() && listed().length > 0));

  const headerTitle = computed(() => {
    const count = running().length;
    if (count === 1) return t("subagent.working.one", { count: 1 });
    if (count > 1) return t("subagent.working.many", { count });
    return t("subagent.title");
  });
  const headerPreview = computed(() => {
    const current = running().at(-1) ?? listed()[0];
    if (current === undefined) return "";
    const role = current.subagentMeta?.role ?? current.label;
    const activity = isSubagentRunning(current) ? current.subagentMeta?.activity : undefined;
    if (activity && activity !== "" && activity !== role) return `${role} · ${activity}`;
    return role;
  });

  const toggleRow = (id: string) => {
    const current = expandedIds();
    expandedIds.set(
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  return (
    <If when={visible()}>
      <View
        testID="subagent-dock"
        class="w-full flex-col"
        style={{
          width: "100%",
          flexDirection: "column",
          marginBottom: 8,
          borderRadius: dockTheme().radius,
          borderWidth: 1,
          borderColor: dockTheme().border,
          backgroundColor: dockTheme().surface,
          overflow: "hidden",
        }}
      >
        <If when={open()}>
          <View
            testID="subagent-dock-list"
            style={{
              borderBottomWidth: 1,
              borderBottomColor: dockTheme().border,
              paddingHorizontal: 8,
              paddingVertical: 8,
            }}
          >
            <Scroll scrollsToTop={false} style={{ maxHeight: LIST_MAX_HEIGHT }}>
              <View style={{ flexDirection: "column", gap: 6 }}>
                <Each of={listed()} key={(call) => call.id}>
                  {(call) => (
                    <SubagentDockRow
                      call={call}
                      expanded={() => expandedIds().includes(call().id)}
                      onToggle={() => toggleRow(call().id)}
                      onJump={() => {
                        setOpen(false);
                        requestJumpToCall(call().id);
                      }}
                    />
                  )}
                </Each>
              </View>
            </Scroll>
          </View>
        </If>
        <Button
          testID="subagent-dock-header"
          accessibilityLabel={`${headerTitle()}${headerPreview() !== "" ? `, ${headerPreview()}` : ""}`}
          expanded={open()}
          onPress={() => setOpen(!open())}
          android={android ? { ripple: { color: m3.ripple, borderless: false } } : undefined}
          hoverStyle={{ backgroundColor: withAlpha(dockTheme().foreground, 0.04) }}
          activeStyle={android ? undefined : { transform: `scale(${SCALE.press})` }}
          focusVisibleStyle={focusRing()}
          style={{
            width: "100%",
            minHeight: dockTheme().headerHeight,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 6,
            cursor: "pointer",
            transitionProperty: "transform, colors",
            transitionDuration: duration(MOTION.instant),
            transitionTimingFunction: EASE.settle,
          }}
        >
          <If
            when={running().length > 0}
            else={<Icon src={botIcon} size={14} tint={dockTheme().muted} />}
          >
            <WorkingSpinner size={13} tint={dockTheme().accent} />
          </If>
          <Text
            testID="subagent-dock-title"
            style={{
              color: dockTheme().foreground,
              fontSize: 13,
              lineHeight: 20,
              fontWeight: "600",
              fontVariant: ["tabular-nums"],
              flexShrink: 0,
            }}
          >
            {headerTitle()}
          </Text>
          <Text
            testID="subagent-dock-preview"
            style={{
              color: dockTheme().muted,
              fontSize: 12,
              lineHeight: 18,
              flex: 1,
              minWidth: 0,
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {headerPreview()}
          </Text>
          <Icon
            src={dshChevronIcon}
            size={14}
            tint={dockTheme().muted}
            style={{
              flexShrink: 0,
              rotate: open() ? 0 : 180,
              transitionProperty: "rotate, colors",
              transitionDuration: duration(MOTION.instant),
              transitionTimingFunction: EASE.inOut,
            }}
          />
        </Button>
      </View>
    </If>
  );
}

function formatSubagentStep(step: import("./timeline").SubagentStep): string {
  if (step.kind === "text") return step.text;
  return step.text === null ? step.name : `${step.name} · ${step.text}`;
}

function SubagentDockRow(props: {
  call: () => CallRow;
  expanded: () => boolean;
  onToggle: () => void;
  onJump: () => void;
}) {
  const call = () => props.call();
  const meta = () => call().subagentMeta;
  const status = computed(() => statusOf(call()));
  const running = computed(() => status() === "running");
  const role = computed(() => meta()?.role || call().label || t("transcript.subagent"));
  const detailLine = computed(() => {
    const parts: string[] = [];
    const m = meta();
    if (m?.kind) parts.push(m.kind);
    if (m?.model) parts.push(m.model);
    if (running() && m?.activity) {
      parts.push(m.activity);
    } else if ((call().subcalls?.length ?? 0) > 0) {
      const count = call().subcalls!.length;
      parts.push(
        count === 1
          ? t("subagent.toolCalls.one", { count: 1 })
          : t("subagent.toolCalls.many", { count }),
      );
    } else {
      parts.push(t(`subagent.status.${status()}`));
    }
    return parts.join(" · ");
  });
  const elapsed = computed(() => elapsedLabel(call(), running()));
  const prompt = computed(() => {
    const text = meta()?.prompt?.trim() ?? "";
    return text !== "" && text !== role().trim() ? text : "";
  });
  const subcalls = () => call().subcalls ?? [];
  const steps = () => call().subagent ?? [];

  return (
    <View
      testID={`subagent-dock-row-${call().id}`}
      style={{
        width: "100%",
        flexDirection: "column",
        borderRadius: 10,
        borderWidth: 0.5,
        borderColor: withAlpha(dockTheme().border, 0.8),
        backgroundColor: dockTheme().rowSurface,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          width: "100%",
          minHeight: dockTheme().rowMinHeight,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingLeft: 10,
          paddingRight: 6,
          paddingVertical: 5,
        }}
      >
        <Button
          testID={`subagent-dock-toggle-${call().id}`}
          accessibilityLabel={role()}
          expanded={props.expanded()}
          onPress={props.onToggle}
          android={android ? { ripple: { color: m3.ripple, borderless: false } } : undefined}
          hoverStyle={{ backgroundColor: withAlpha(dockTheme().foreground, 0.04) }}
          activeStyle={android ? undefined : { transform: `scale(${SCALE.press})` }}
          focusVisibleStyle={focusRing()}
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            borderRadius: 8,
            paddingVertical: 2,
            paddingHorizontal: 2,
            cursor: "pointer",
            transitionProperty: "transform, colors",
            transitionDuration: duration(MOTION.instant),
            transitionTimingFunction: EASE.settle,
          }}
        >
          <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
            <If when={running()}>
              <WorkingSpinner size={11} tint={dockTheme().accent} />
            </If>
            <If when={status() === "completed"}>
              <Icon src={checkIcon} size={13} tint={palette.success} />
            </If>
            <If when={status() === "failed"}>
              <Icon src={circleAlertIcon} size={13} tint={palette.error} />
            </If>
            <If when={status() === "cancelled"}>
              <Icon src={minusIcon} size={13} tint={dockTheme().muted} />
            </If>
          </View>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "column", gap: 1 }}>
            <Text
              style={{
                color: dockTheme().foreground,
                fontSize: 12,
                lineHeight: 17,
                fontWeight: "500",
                numberOfLines: 1,
                textOverflow: "ellipsis",
              }}
            >
              {role()}
            </Text>
            <If when={detailLine() !== ""}>
              <Text
                style={{
                  color: dockTheme().muted,
                  fontSize: 11,
                  lineHeight: 15,
                  numberOfLines: 1,
                  textOverflow: "ellipsis",
                }}
              >
                {detailLine()}
              </Text>
            </If>
          </View>
          <If when={elapsed() !== ""}>
            <Text
              style={{
                color: statusTint(status(), dockTheme().accent, dockTheme().muted),
                fontFamily: "monospace",
                fontVariant: ["tabular-nums"],
                fontSize: 11,
                lineHeight: 16,
                flexShrink: 0,
              }}
            >
              {elapsed()}
            </Text>
          </If>
          <Icon
            src={dshChevronIcon}
            size={12}
            tint={dockTheme().muted}
            style={{
              flexShrink: 0,
              rotate: props.expanded() ? 180 : 0,
              transitionProperty: "rotate, colors",
              transitionDuration: duration(MOTION.instant),
              transitionTimingFunction: EASE.inOut,
            }}
          />
        </Button>
        <Button
          testID={`subagent-dock-jump-${call().id}`}
          accessibilityLabel={t("subagent.showInChat")}
          onPress={props.onJump}
          android={android ? { ripple: { color: m3.ripple, borderless: true } } : undefined}
          hoverStyle={{ backgroundColor: withAlpha(dockTheme().foreground, 0.08) }}
          activeStyle={android ? undefined : { transform: `scale(${SCALE.icon})` }}
          focusVisibleStyle={focusRing()}
          style={{
            minWidth: ios || android ? 36 : 26,
            minHeight: ios || android ? 36 : 26,
            borderRadius: 7,
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
            cursor: "pointer",
            transitionProperty: "transform, colors",
            transitionDuration: duration(MOTION.instant),
            transitionTimingFunction: EASE.settle,
          }}
        >
          <Icon src={cornerUpRightIcon} size={13} tint={dockTheme().muted} />
        </Button>
      </View>
      <If when={props.expanded()}>
        <View
          testID={`subagent-dock-detail-${call().id}`}
          style={{
            borderTopWidth: 0.5,
            borderTopColor: withAlpha(dockTheme().border, 0.7),
            backgroundColor: palette.codeBackground,
            paddingHorizontal: 10,
            paddingVertical: 8,
            gap: 6,
          }}
        >
          <If when={prompt() !== ""}>
            <Text style={{ color: palette.secondaryLabel, fontSize: 11, lineHeight: 16 }}>
              {prompt()}
            </Text>
          </If>
          <If when={subcalls().length > 0}>
            <View style={{ gap: 2 }}>
              <Each of={subcalls()} key={(sub) => sub.id}>
                {(sub) => <ToolRowView call={sub} />}
              </Each>
            </View>
          </If>
          <If when={steps().length > 0}>
            <View style={{ gap: 2 }}>
              <Each of={steps()} key={(_, index) => String(index)}>
                {(step) => (
                  <Text
                    style={{
                      color: step().kind === "call" ? palette.foreground : palette.mutedForeground,
                      fontFamily: step().kind === "call" ? "monospace" : undefined,
                      fontSize: 11,
                      lineHeight: 16,
                    }}
                  >
                    {formatSubagentStep(step())}
                  </Text>
                )}
              </Each>
            </View>
          </If>
          <If when={call().output !== undefined && call().output !== ""}>
            <Text
              style={{
                color: status() === "failed" ? palette.error : palette.foreground,
                fontFamily: "monospace",
                fontSize: 11,
                lineHeight: 16,
              }}
            >
              {call().output}
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}
