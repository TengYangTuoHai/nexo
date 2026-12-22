/** The session's current todo list, docked above the composer: a collapsible
 * panel with a progress summary and the tasks themselves, following DeepSeek
 * Harness's TodoPanel. Empty or absent lists render nothing. */

import { computed, signal, Scroll, Text, View } from "nsh";
import { t } from "nsh/i18n";
import dshChecklistIcon from "../assets/icons/dsh-checklist.svg";
import dshChevronIcon from "../assets/icons/dsh-chevron-down.svg";
import { projectedTodos } from "./daemonProjection";
import { EASE, MOTION, duration } from "./motion";
import type { TodoItem, TodoStatus } from "./protocol";
import { palette } from "./theme";
import { activeThreadId } from "./threads";
import { Icon } from "./ui";

const TITLE_FONT_SIZE = 13;
const TITLE_LINE_HEIGHT = 24;
const PROGRESS_FONT_SIZE = 13;
const PROGRESS_LINE_HEIGHT = 20;
const ITEM_FONT_SIZE = 13;
const ITEM_LINE_HEIGHT = 20;
const LIST_MAX_HEIGHT = 180;
const HEADER_GAP = 10;
const ITEM_GAP = 10;
const LIST_GAP = 8;
const DOT_SLOT = 10;
const DOT_CORE = 6;

function statusLabel(status: TodoStatus): string {
  switch (status) {
    case "completed": return t("todo.status.completed");
    case "in_progress": return t("todo.status.inProgress");
    default: return t("todo.status.pending");
  }
}

function statusColor(status: TodoStatus): string {
  switch (status) {
    case "completed": return palette.success;
    case "in_progress": return palette.primary;
    default: return palette.mutedForeground;
  }
}

function activeTodos(): readonly TodoItem[] {
  const id = activeThreadId();
  return id === null ? [] : projectedTodos(id);
}

/** `todos` is for probes/tests; the app always reads the active thread's list. */
export function TodoPanel(props: { todos?: () => readonly TodoItem[] } = {}) {
  const collapsed = signal(true);
  const hover = signal(false);
  const todos = computed(() => (props.todos === undefined ? activeTodos() : props.todos()));
  const done = computed(() => todos().filter((item) => item.status === "completed").length);
  const active = computed(() => todos().filter((item) => item.status === "in_progress").length);
  const pending = computed(() => todos().length - done() - active());
  const progress = computed(() => {
    const parts: string[] = [];
    if (done() > 0) parts.push(t("todo.progress.done", { done: done() }));
    if (active() > 0) parts.push(t("todo.progress.active", { active: active() }));
    if (pending() > 0) parts.push(t("todo.progress.pending", { pending: pending() }));
    return parts.join(" · ");
  });
  return (
    <If when={todos().length > 0}>
      <View
        testID="todo-panel"
        accessibilityLabel={`${t("todo.title")}, ${progress()}`}
        class="w-full flex-col"
        style={{
          width: "100%",
          flexDirection: "column",
          gap: LIST_GAP,
          marginBottom: 8,
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: palette.border,
          backgroundColor: palette.popover,
        }}
      >
        <View
          testID="todo-panel-header"
          accessibilityLabel={`${t("todo.title")}, ${progress()}`}
          accessibilityState={{ expanded: !collapsed() }}
          onPress={() => collapsed.set(!collapsed())}
          onMouseEnter={() => hover.set(true)}
          onMouseLeave={() => {
            if (hover()) hover.set(false);
          }}
          style={{
            width: "100%",
            minHeight: 24,
            flexDirection: "row",
            alignItems: "center",
            gap: HEADER_GAP,
            cursor: "pointer",
          }}
        >
          <Icon src={dshChecklistIcon} size={16} tint={palette.mutedForeground} />
          <Text
            testID="todo-panel-title"
            style={{
              color: palette.foreground,
              fontSize: TITLE_FONT_SIZE,
              lineHeight: TITLE_LINE_HEIGHT,
              fontWeight: "500",
              flexShrink: 0,
            }}
          >
            {t("todo.title")}
          </Text>
          <Text
            testID="todo-panel-progress"
            style={{
              color: palette.mutedForeground,
              fontSize: PROGRESS_FONT_SIZE,
              lineHeight: PROGRESS_LINE_HEIGHT,
              flex: 1,
              minWidth: 0,
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {progress()}
          </Text>
          <Icon
            src={dshChevronIcon}
            size={14}
            tint={hover() ? palette.foreground : palette.mutedForeground}
            style={{
              flexShrink: 0,
              rotate: collapsed() ? 0 : 180,
              transitionProperty: "rotate, colors",
              transitionDuration: duration(MOTION.instant),
              transitionTimingFunction: EASE.inOut,
            }}
          />
        </View>
        <If when={!collapsed()}>
          <Scroll scrollsToTop={false} style={{ maxHeight: LIST_MAX_HEIGHT }}>
            <View style={{ gap: LIST_GAP, paddingTop: 2, paddingBottom: 2 }}>
              <Each of={todos()} key={(item, index) => `${index}:${item.content}`}>
                {(item, index) => (
                  <View
                    testID={`todo-item-${index()}`}
                    style={{
                      minWidth: 0,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: ITEM_GAP,
                    }}
                  >
                    <View
                      accessibilityLabel={statusLabel(item().status)}
                      style={{
                        width: DOT_SLOT,
                        height: DOT_SLOT,
                        flexShrink: 0,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <View
                        style={{
                          width: DOT_CORE,
                          height: DOT_CORE,
                          borderRadius: DOT_CORE / 2,
                          backgroundColor: statusColor(item().status),
                        }}
                      />
                    </View>
                    <Text
                      testID={`todo-item-text-${index()}`}
                      style={{
                        color: palette.secondaryLabel,
                        fontSize: ITEM_FONT_SIZE,
                        lineHeight: ITEM_LINE_HEIGHT,
                        flex: 1,
                        minWidth: 0,
                        numberOfLines: 1,
                        textOverflow: "ellipsis",
                      }}
                    >
                      {item().content}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </If>
      </View>
    </If>
  );
}
