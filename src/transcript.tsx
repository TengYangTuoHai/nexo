/** The message flow. User turns are right-aligned bubbles, assistant replies
 * are Markdown on the canvas, and thinking/tool calls fold into process rows.
 * `src/timeline.ts` owns what a row is; this module only draws it. */

import { cleanup, computed, effect, keyboardFrame, linkedSignal, List, signal, Text, View, windowSize } from "nsh";
import { Icon, tip } from "./ui";
import type { ListRef, ViewRef } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import redo2Icon from "../assets/icons/redo-2.svg";
import {
  CONTENT_MAX_WIDTH,
  currentShell,
  liveRow,
  loadOlderMessages,
  pendingSteers,
  pendingSubmissionEcho,
  runInFlight,
  threadLoading,
  transcriptFollowRequest,
} from "./appModel";
import { activeThreadId } from "./threads";
import type { ThreadShell } from "./threads";
import { environmentReady, environmentSession, retryEnvironment } from "./environments";
import { projectedMessages, projectedRun, projectedViewVersion } from "./daemonProjection";
import type { StreamingRow } from "./daemonProjection";
import { MarkdownBody, promptHasList, shouldCollapsePrompt } from "./markdownView";
import { android, pointerHover } from "./platform";
import { m3, palette, withAlpha } from "./theme";
import { EASE, MOTION, duration, motionAllowed } from "./motion";
import { sendFlight } from "./sendFlight";
import {
  USER_BUBBLE_ANDROID_RADIUS,
  USER_BUBBLE_JOINT_RADIUS,
  USER_BUBBLE_PADDING_X,
  USER_BUBBLE_PADDING_Y,
  USER_BUBBLE_RADIUS,
} from "./sendFlightMotion";
import {
  formatMessageClock,
  showsSteerMarker,
  transcriptRows,
  visibleTranscriptRows,
} from "./timeline";
import type {
  AssistantActionsRow,
  AssistantImagesRow,
  AssistantMessageRow,
  CompactionRow,
  NoticeRow,
  PendingSteer,
  ProcessRow,
  TranscriptRow,
  TurnFoldRow,
  UserMessageRow,
} from "./timeline";
import { CopyButton } from "./transcriptActions";
import { AssistantActions, AssistantImages, AssistantTurn } from "./transcriptAssistant";
import { TranscriptImageLightbox, MessageImage } from "./transcriptImages";
import { TranscriptLoading } from "./transcriptLoading";
import { minimapItems, minimapVisibleRange, MINIMAP_TARGET_OFFSET } from "./transcriptMinimap";
import type { MinimapItem, MinimapVisibleRange } from "./transcriptMinimap";
import { TranscriptMinimap } from "./transcriptMinimapView";
import { FileCard } from "./fileCard";
import type { MessageAttachment } from "./threads";
import { StepProcessGroup, TurnFoldRowView, WorkingRow } from "./transcriptProcess";
import { CompactionRowView } from "./transcriptCompaction";
import { NoticeRowView } from "./transcriptNotice";
import {
  clearTranscriptTimers,
  expandedCalls,
  expandedProcessGroups,
  expandedTurnFolds,
  expandedUserMessages,
  hoveredRow,
  copiedRow,
  toggleOpen,
  transcriptJumpRequest,
} from "./transcriptState";

const USER_STACK_MAX_WIDTH = "82%";
const ROW_GAP = 16;
const ROW_JOINT_GAP = 4;
const COLLAPSED_PROMPT_HEIGHT = 176;
const FOLLOW_END_THRESHOLD = 120;
/* The list estimates rows it has not measured at the height of a one-line reply.
 * It is end-anchored, so an overestimate leaves a gap under the newest row that
 * collapses when the row measures (the list snaps back past the end, which reads
 * as a twitch when a reply starts); an underestimate lets that row grow downward
 * while the end stays put. A one-line reply is the lower bound, not an average,
 * for that reason. */
const ROW_SIZE_ESTIMATE = 36;
/* Every event in the projection re-runs this computed — the projection is
 * shared by every thread's sidebar row, not just the one on screen. Without
 * the memo, an event that touched none of what the transcript reads (a job
 * finishing, a usage tick) rebuilt the whole row model and handed the list a
 * fresh array, which reconciled every cell before anything changed. Every
 * input here is a stable reference — the projections cache their answers — so
 * the key is cheap. */
type RowsMemo = {
  id: string;
  version: number;
  live: StreamingRow | null;
  shell: ThreadShell | null;
  pending: readonly PendingSteer[];
  echo: ReturnType<typeof pendingSubmissionEcho>;
  expanded: readonly string[];
  inFlight: boolean;
  rows: TranscriptRow[];
};
let lastRowsMemo: RowsMemo | null = null;
const NO_ROWS: TranscriptRow[] = [];

const rows = computed(() => {
  const threadId = activeThreadId();
  /* A fresh snapshot is still on its way: build nothing from the cached copy
   * while the loading placeholder stands in for it. */
  if (threadLoading()) return NO_ROWS;
  const shell = currentShell();
  const inFlight = runInFlight();
  const pending = pendingSteers();
  const echo = pendingSubmissionEcho();
  const expanded = expandedTurnFolds();
  const live = threadId === null ? null : liveRow();
  const version = threadId === null ? 0 : projectedViewVersion(threadId);
  const messages = threadId === null ? [] : projectedMessages(threadId);
  const last = lastRowsMemo;
  if (last !== null
    && last.id === (threadId ?? "draft")
    && last.version === version
    && last.live === live
    && last.shell === shell
    && last.pending === pending
    && last.echo === echo
    && last.expanded === expanded
    && last.inFlight === inFlight) {
    return last.rows;
  }
  const local = echo === null ? null : {
    id: echo.id,
    text: echo.text,
    images: echo.images,
    files: echo.files,
    at: echo.at,
    runId: echo.runId,
  };
  const built = visibleTranscriptRows(
    transcriptRows(
      messages,
      live,
      {
        latestId: shell?.latestRunId ?? null,
        inFlight,
        find: (id) => threadId === null ? undefined : projectedRun(threadId, id),
      },
      pending,
      local,
    ),
    expanded,
  );
  lastRowsMemo = {
    id: threadId ?? "draft",
    version,
    live,
    shell,
    pending,
    echo,
    expanded,
    inFlight,
    rows: built,
  };
  return built;
});

/*
 * The list owns one cell per row id. The cell reads the row's kind once: a row
 * never changes kind under the same id, while its text and status keep arriving
 * through the accessor it hands to the child.
 */
function TranscriptCell(props: { row: () => TranscriptRow }) {
  return (
    <Each of={[props.row()]} key={(row) => row.id}>
      {(row) => {
        const item = row();
        if (item.kind === "user") return <UserMessage row={() => row() as UserMessageRow} />;
        if (item.kind === "assistant") return <AssistantTurn row={() => row() as AssistantMessageRow} />;
        if (item.kind === "assistantImages") return <AssistantImages row={() => row() as AssistantImagesRow} />;
        if (item.kind === "assistantActions") return <AssistantActions row={() => row() as AssistantActionsRow} />;
        if (item.kind === "process") return <StepProcessGroup row={() => row() as ProcessRow} />;
        if (item.kind === "compaction") return <CompactionRowView row={() => row() as CompactionRow} />;
        if (item.kind === "notice") return <NoticeRowView row={() => row() as NoticeRow} />;
        if (item.kind === "working") return <WorkingRow />;
        return <TurnFoldRowView row={() => row() as TurnFoldRow} />;
      }}
    </Each>
  );
}

function SteerMarker() {
  return (
    <View
      testID="turn-steer-marker"
      tooltip={tip(t("transcript.steered"))}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingRight: 4 }}
    >
      <Icon src={redo2Icon} size={12} tint={palette.mutedForeground} />
      <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{t("transcript.steered")}</Text>
    </View>
  );
}

function MessageActions(props: {
  id: string;
  text: string;
  at: number | null;
  revealed: () => boolean;
  instantHide?: () => boolean;
}) {
  return (
    <View
      testID={`turn-actions-${props.id}`}
      style={{
        height: 28,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: 8,
        paddingRight: 4,
        opacity: props.revealed() ? 1 : 0,
        transitionProperty: "opacity",
        transitionDuration: duration(props.instantHide?.() ? 0 : MOTION.instant),
        transitionTimingFunction: EASE.out,
      }}
    >
      <If when={props.at}>{(at) => (
        <Text
          testID={`turn-time-${props.id}`}
          tooltip={tip(new Date(at()).toLocaleString())}
          style={{
            color: palette.mutedForeground,
            fontSize: 13,
            lineHeight: 24,
            fontVariant: ["tabular-nums"],
          }}
        >
          {formatMessageClock(at())}
        </Text>
      )}</If>
      <CopyButton id={props.id} text={props.text} />
    </View>
  );
}

export function UserMessage(props: { row: () => UserMessageRow }) {
  const row = () => props.row();
  const rowId = () => row().id;
  const flightHidden = computed(() => sendFlight.hides(rowId(), row().text));
  const hovered = () => hoveredRow() === rowId();
  /* A grouped bubble hides its actions until the pointer is on it, which keeps a
   * run of prompts quiet. Where no pointer rests, the actions are there to press.
   * While the sent words are still flying into this bubble, hold the actions back
   * so the timestamp and Copy button do not float over an empty slot. */
  const revealed = () =>
    !flightHidden() && (!pointerHover || !row().groupedWithNext || hovered() || copiedRow() === rowId());
  const fullWidth = computed(() => promptHasList(row().text));
  const collapsible = computed(() => shouldCollapsePrompt(row().text));
  const collapsed = () => collapsible() && !expandedUserMessages().includes(rowId());
  const attachments = computed<readonly MessageAttachment[]>(() => row().attachments ?? [
    ...row().images.map((src) => ({ kind: "image" as const, src })),
    ...row().files.map((file) => ({ kind: "file" as const, file })),
  ]);
  let bubbleRef: ViewRef | null = null;
  let mounted = true;
  const reportBubbleRect = () => {
    const current = row();
    const id = current.id;
    if (!mounted || !sendFlight.hides(id, current.text) || bubbleRef === null) return;
    const base = android ? USER_BUBBLE_ANDROID_RADIUS : USER_BUBBLE_RADIUS;
    const corners = {
      topRight: current.groupedWithPrevious ? USER_BUBBLE_JOINT_RADIUS : base,
      bottomRight: current.groupedWithNext ? USER_BUBBLE_JOINT_RADIUS : base,
    };
    void bubbleRef
      .measure()
      .then((measured) => {
        if (!mounted || measured === null || !sendFlight.hides(id, current.text)) return;
        sendFlight.reportTarget(
          id,
          {
            x: measured.pagePosition.x,
            y: measured.pagePosition.y,
            width: measured.bounds.size.width,
            height: measured.bounds.size.height,
          },
          corners,
        );
      })
      .catch(() => {});
  };
  /* Claim newly arrived daemon-assigned pending steer bubbles when a steer flight
   * is waiting for its target row. */
  effect(() => {
    const current = row();
    if (current.pending === true && current.echo !== true && current.text !== "") {
      sendFlight.claim(current.id, current.text);
    }
  });
  /* Re-measure while hidden so the flight tracks scroll, layout and keyboard
   * dismissal frame by frame. */
  effect(() => {
    if (!flightHidden()) return;
    void sendFlight.measureTick();
    void keyboardFrame();
    void windowSize();
    reportBubbleRect();
    const raf = requestAnimationFrame(reportBubbleRect);
    cleanup(() => cancelAnimationFrame(raf));
  });
  cleanup(() => {
    mounted = false;
    bubbleRef = null;
  });
  /* The stack keeps the lane's 82% as a definite width, not only a percentage
   * `maxWidth`: nsh's text view measures a wrapped line against this width only
   * when the stack has one, so a long unbreakable token (a URL, a hex string)
   * that wraps makes the row's ancestors size by the unwrapped height while the
   * bubble draws taller and the next row overlaps it. The bubble still hugs its
   * prose within that width. */
  return (
    <View
      style={{ width: "100%", alignItems: "center" }}
      onMouseEnter={() => hoveredRow.set(row().id)}
      onMouseLeave={() => {
        if (hoveredRow() === row().id) hoveredRow.set(null);
      }}
    >
      <View
        testID={`turn-user-${row().id}`}
        style={{
          width: "100%",
          maxWidth: CONTENT_MAX_WIDTH,
          flexDirection: "column",
          alignItems: "flex-end",
          gap: 6,
          paddingBottom: row().groupedWithNext ? ROW_JOINT_GAP : ROW_GAP,
        }}
      >
        <If when={showsSteerMarker(row())}>
          <SteerMarker />
        </If>
        <View
          style={{
            width: USER_STACK_MAX_WIDTH,
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 8,
            minWidth: 0,
          }}
        >
          <If when={attachments().length > 0}>
            <View
              testID={row().files.length === 0 ? "turn-images"
                : row().images.length === 0 ? "turn-files" : "turn-attachments"}
              style={{ maxWidth: "100%", flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}
            >
              <Each of={attachments()} key={(attachment, index) => `${attachment.kind}:${index}`}>
                {(attachment, index) => {
                  if (attachment().kind === "image") {
                    const src = () => (attachment() as Extract<MessageAttachment, { kind: "image" }>).src;
                    return <MessageImage src={src()} index={index()} compact={attachments().length > 1} />;
                  }
                  const file = () => (attachment() as Extract<MessageAttachment, { kind: "file" }>).file;
                  return <FileCard file={file()} testID={`turn-file-${index()}`} tooltip={file().path} />;
                }}
              </Each>
            </View>
          </If>
          <If when={row().text !== ""}>
            <View
              testID={`turn-bubble-${row().id}`}
              ref={(node) => {
                bubbleRef = node;
                reportBubbleRect();
              }}
              onLayout={reportBubbleRect}
              style={{
                width: fullWidth() ? "100%" : undefined,
                maxWidth: "100%",
                paddingHorizontal: USER_BUBBLE_PADDING_X,
                paddingVertical: USER_BUBBLE_PADDING_Y,
                backgroundColor: android ? m3.surfaceContainerHigh : palette.messageSurface,
                borderRadius: android ? USER_BUBBLE_ANDROID_RADIUS : USER_BUBBLE_RADIUS,
                borderTopRightRadius: row().groupedWithPrevious
                  ? USER_BUBBLE_JOINT_RADIUS
                  : android ? USER_BUBBLE_ANDROID_RADIUS : USER_BUBBLE_RADIUS,
                borderBottomRightRadius: row().groupedWithNext
                  ? USER_BUBBLE_JOINT_RADIUS
                  : android ? USER_BUBBLE_ANDROID_RADIUS : USER_BUBBLE_RADIUS,
                opacity: flightHidden() ? 0 : 1,
              }}
            >
              <View style={{
                minWidth: 0,
                position: "relative",
                maxHeight: collapsed() ? COLLAPSED_PROMPT_HEIGHT : undefined,
                overflow: collapsed() ? "hidden" : "visible",
              }}>
                <MarkdownBody text={row().text} testID="turn-user-text" breaks html={false} />
                <If when={collapsed()}>
                  <View
                    style={{
                      position: "absolute", left: 0, right: 0, bottom: 0, height: 28, pointerEvents: "none",
                      backgroundImage: `linear-gradient(to bottom, ${withAlpha(android ? m3.surfaceContainerHigh : palette.messageSurface, 0)}, ${android ? m3.surfaceContainerHigh : palette.messageSurface})`,
                    }}
                  />
                </If>
              </View>
              <If when={collapsible()}>
                <Button
                  testID={`turn-user-disclosure-${row().id}`}
                  onPress={() => toggleOpen(expandedUserMessages, (ids) => expandedUserMessages.set(ids), row().id)}
                  expanded={!collapsed()}
                  style={{ minHeight: 32, alignSelf: "flex-start", justifyContent: "center" }}
                >
                  <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>
                    {collapsed() ? t("transcript.showFull") : t("transcript.showLess")}
                  </Text>
                </Button>
              </If>
            </View>
          </If>
          <MessageActions id={row().id} text={row().text} at={row().at} revealed={revealed} instantHide={flightHidden} />
        </View>
      </View>
    </View>
  );
}

function sameMinimapBasis(
  previousRows: readonly TranscriptRow[],
  nextRows: readonly TranscriptRow[],
  previousItems: readonly MinimapItem[],
): boolean {
  if (previousItems.length === 0 && nextRows.length > 0) return false;
  if (previousRows.length !== nextRows.length) return false;
  let seenUserAfter = false;
  for (let index = nextRows.length - 1; index >= 0; index -= 1) {
    const prev = previousRows[index]!;
    const next = nextRows[index]!;
    if (prev !== next) {
      if (prev.kind === "process" && next.kind === "process") continue;
      if (prev.kind === "working" && next.kind === "working") continue;
      if (
        !seenUserAfter
        && prev.kind === "assistant"
        && next.kind === "assistant"
        && prev.id === next.id
        && (next.streaming === true || next.live === true)
        && prev.text.trim() !== ""
        && next.text.trim() !== ""
      ) {
        continue;
      }
      return false;
    }
    if (next.kind === "user") seenUserAfter = true;
  }
  return true;
}

export function Transcript(props: { compact?: boolean }) {
  let list: ListRef | null = null;
  let followingEnd = true;
  let scrollMeasureRaf: number | undefined;
  /* A list made anew for another thread starts with no visible range until it
   * lays out and reports its rows. */
  const visibleRows = linkedSignal<MinimapVisibleRange | null>(() => {
    activeThreadId();
    return null;
  });
  const viewportWidth = signal(0);
  const viewportHeight = signal(0);
  let prevMinimapRows: readonly TranscriptRow[] = NO_ROWS;
  let prevMinimapItems: MinimapItem[] = [];
  const minimap = computed(() => {
    const current = rows();
    if (sameMinimapBasis(prevMinimapRows, current, prevMinimapItems)) return prevMinimapItems;
    prevMinimapRows = current;
    prevMinimapItems = minimapItems(current);
    return prevMinimapItems;
  });
  const noteViewableItems = (info: {
    viewableItems: readonly { index: number; isViewable: boolean }[];
  }) => {
    /* Native viewability reports only when the visible range changes, so the
     * minimap's current-turn mark follows the list without an async position
     * read on every scroll or streaming frame. */
    const next = minimapVisibleRange(info.viewableItems);
    const current = visibleRows();
    if (next?.first !== current?.first || next?.last !== current?.last) visibleRows.set(next);
  };
  let lastFollowRequest = transcriptFollowRequest();
  let lastJumpSeq = transcriptJumpRequest()?.seq ?? 0;
  const selectMinimapItem = (item: MinimapItem) => {
    list?.scrollToIndex({
      index: item.rowIndex,
      viewOffset: MINIMAP_TARGET_OFFSET,
      animated: motionAllowed(),
    });
  };
  const findCallPath = (calls: readonly import("./timeline").CallRow[], targetId: string): string[] | null => {
    for (const call of calls) {
      if (call.id === targetId) return [call.id];
      if (call.subcalls !== undefined && call.subcalls.length > 0) {
        const nested = findCallPath(call.subcalls, targetId);
        if (nested !== null) return [call.id, ...nested];
      }
    }
    return null;
  };
  effect(() => {
    const request = transcriptJumpRequest();
    if (request === null || request.seq === lastJumpSeq) return;
    lastJumpSeq = request.seq;
    const threadId = activeThreadId();
    if (threadId === null || threadLoading()) return;
    const shell = currentShell();
    const allRows = transcriptRows(
      projectedMessages(threadId),
      liveRow(),
      {
        latestId: shell?.latestRunId ?? null,
        inFlight: runInFlight(),
        find: (id) => projectedRun(threadId, id),
      },
      pendingSteers(),
      null,
    );
    let targetRowId: string | null = null;
    let foldId: string | undefined;
    let processGroupId: string | null = null;
    let callIds: string[] = [request.callId];
    for (const row of allRows) {
      if (row.kind !== "process") continue;
      for (const item of row.items) {
        if (item.kind !== "call") continue;
        const found = findCallPath([item], request.callId);
        if (found !== null) {
          targetRowId = row.id;
          foldId = row.foldId;
          if (row.items.length > 1) processGroupId = row.id;
          callIds = found;
          break;
        }
      }
      if (targetRowId !== null) break;
    }
    if (targetRowId === null) return;
    if (foldId !== undefined && !expandedTurnFolds().includes(foldId)) {
      expandedTurnFolds.set([...expandedTurnFolds(), foldId]);
    }
    if (processGroupId !== null && !expandedProcessGroups().includes(processGroupId)) {
      expandedProcessGroups.set([...expandedProcessGroups(), processGroupId]);
    }
    const openCalls = expandedCalls();
    const missingCalls = callIds.filter((id) => !openCalls.includes(id));
    if (missingCalls.length > 0) {
      expandedCalls.set([...openCalls, ...missingCalls]);
    }
    const jumpRowId = targetRowId;
    requestAnimationFrame(() => {
      const index = rows().findIndex((row) => row.id === jumpRowId);
      if (index >= 0) {
        followingEnd = false;
        list?.scrollToIndex({
          index,
          viewOffset: MINIMAP_TARGET_OFFSET,
          animated: motionAllowed(),
        });
      }
    });
  });
  effect(() => {
    if (threadLoading()) list = null;
  });
  /* If a flying message's target row genuinely leaves the transcript (not a
   * virtualized `<List>` cell recycling across row indices), land the flight
   * instead of leaving words flying toward a deleted row. */
  effect(() => {
    const currentRows = rows();
    const active = sendFlight.current();
    if (
      active === null ||
      active.phase !== "flying" ||
      active.keys.length === 0 ||
      active.target === null
    ) {
      return;
    }
    if (!currentRows.some((entry) => active.keys.includes(entry.id))) {
      sendFlight.land(active.id);
    }
  });
  effect(() => {
    const request = transcriptFollowRequest();
    if (request === lastFollowRequest) return;
    lastFollowRequest = request;
    followingEnd = true;
    list?.scrollToEnd({ animated: false });
  });
  const load = () => void loadOlderMessages(async () => {
    const node = list;
    if (node === null || followingEnd) return;
    const anchor = await node.measureScrollPosition().catch(() => null);
    if (anchor === null || list !== node || followingEnd) return;
    const id = rows()[anchor.index]?.id;
    if (id === undefined) return;
    return () => {
      if (list !== node || followingEnd) return;
      const index = rows().findIndex((row) => row.id === id);
      if (index >= 0) node.scrollToIndex({ index, viewOffset: -anchor.offset, animated: false });
    };
  });
  cleanup(() => {
    list = null;
    if (scrollMeasureRaf !== undefined) {
      cancelAnimationFrame(scrollMeasureRaf);
      scrollMeasureRaf = undefined;
    }
    clearTranscriptTimers();
  });
  const offlineEmpty = () => {
    const shell = currentShell();
    return (
      !threadLoading() &&
      shell !== null &&
      rows().length === 0 &&
      !environmentReady(shell.environmentId)
    );
  };
  const offlineEnvStatus = () => {
    const shell = currentShell();
    return shell === null ? "down" : (environmentSession(shell.environmentId)?.status ?? "down");
  };
  return (
    <View
      style={{ flex: 1, minHeight: 0, position: "relative" }}
      onLayout={(event) => {
        viewportWidth.set(event.bounds.size.width);
        viewportHeight.set(event.bounds.size.height);
      }}
    >
      <If when={threadLoading()}>
        <TranscriptLoading compact={props.compact} />
      </If>
      <If when={offlineEmpty()}>
        <View
          testID="transcript-offline-empty"
          style={{ flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, gap: 10 }}
        >
          <Text style={{ color: palette.mutedForeground, fontSize: 13, textAlign: "center" }}>
            {offlineEnvStatus() === "reconnecting" || offlineEnvStatus() === "connecting"
              ? t("environment.reconnectingHistoryUnavailable")
              : t("environment.offlineHistoryUnavailable")}
          </Text>
          <If when={offlineEnvStatus() === "reconnecting" || offlineEnvStatus() === "down"}>
            <Button
              testID="transcript-reconnect"
              accessibilityLabel={t("environment.reconnectNow")}
              onPress={() => {
                const shell = currentShell();
                if (shell !== null) void retryEnvironment(shell.environmentId);
              }}
              hoverStyle={{ backgroundColor: palette.accent }}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: palette.border,
                cursor: "pointer",
              }}
            >
              <Text style={{ color: palette.foreground, fontSize: 12, fontWeight: "500" }}>
                {t("environment.reconnectNow")}
              </Text>
            </Button>
          </If>
        </View>
      </If>
      <If when={!threadLoading() && !offlineEmpty()}>
        <Each of={[activeThreadId() ?? "draft"]} key={(id) => id}>
          {() => (
            <View style={{ flex: 1, minHeight: 0, position: "relative" }}>
              <List
                testID="transcript"
                ref={(node) => {
                  list = node;
                  followingEnd = true;
                }}
                each={rows()}
                keyExtractor={(row) => row.id}
                estimatedItemSize={ROW_SIZE_ESTIMATE}
                smoothWheel
                initialScrollAtEnd
                maintainVisibleContentPosition={{ autoscrollToBottomThreshold: FOLLOW_END_THRESHOLD }}
                alignment="bottom"
                style={{ flex: 1, minHeight: 0 }}
                contentStyle={{ paddingHorizontal: props.compact ? 12 : 24, paddingVertical: 16 }}
                onScroll={(event) => {
                  followingEnd = event.contentSize.height - event.size.height - event.offset.y <= FOLLOW_END_THRESHOLD;
                  if (sendFlight.current() !== null && scrollMeasureRaf === undefined) {
                    scrollMeasureRaf = requestAnimationFrame(() => {
                      scrollMeasureRaf = undefined;
                      sendFlight.requestTargetMeasure();
                    });
                  }
                }}
                onViewableItemsChange={props.compact ? undefined : noteViewableItems}
                onLoadMoreAtStart={load}
                loadMoreAtStartThreshold={0.25}
              >
                {(row) => <TranscriptCell row={() => row()} />}
              </List>
              <If when={!props.compact && pointerHover}>
                <TranscriptMinimap
                  items={minimap}
                  viewportWidth={viewportWidth}
                  viewportHeight={viewportHeight}
                  visibleRows={visibleRows}
                  rowCount={() => rows().length}
                  onSelect={selectMinimapItem}
                />
              </If>
            </View>
          )}
        </Each>
      </If>
      <TranscriptImageLightbox />
    </View>
  );
}
