/** The message flow. User turns are right-aligned bubbles, assistant replies
 * are Markdown on the canvas, and thinking/tool calls fold into process rows.
 * `src/timeline.ts` owns what a row is; this module only draws it. */

import { cleanup, computed, effect, Image, List, Text, View } from "nsh";
import { t } from "nsh/i18n";
import redo2Icon from "../assets/icons/redo-2.svg";
import {
  clearSettledSubmissionEcho,
  CONTENT_MAX_WIDTH,
  currentShell,
  liveRow,
  pendingSteers,
  pendingSubmissionEcho,
  transcript,
} from "./appModel";
import { palette } from "./theme";
import {
  formatMessageClock,
  showsSteerMarker,
  transcriptRows,
  visibleTranscriptRows,
} from "./timeline";
import type {
  AssistantMessageRow,
  ProcessRow,
  TranscriptRow,
  TurnFoldRow,
  UserMessageRow,
} from "./timeline";
import { CopyButton } from "./transcriptActions";
import { AssistantTurn } from "./transcriptAssistant";
import { TranscriptImageLightbox, UserImageGallery } from "./transcriptImages";
import { UserFileGallery } from "./transcriptFiles";
import { StepProcessGroup, TurnFoldRowView, WorkingRow } from "./transcriptProcess";
import {
  clearTranscriptTimers,
  expandedTurnFolds,
  hoveredRow,
  copiedRow,
} from "./transcriptState";

const USER_STACK_MAX_WIDTH = "82%";
const BUBBLE_RADIUS = 16;
const BUBBLE_JOINT_RADIUS = 6;
const BUBBLE_PADDING_X = 16;
const BUBBLE_PADDING_Y = 10;
const ROW_GAP = 16;
const ROW_JOINT_GAP = 4;
const rows = computed(() => {
  const echo = pendingSubmissionEcho();
  const local = echo === null ? null : {
    id: echo.id,
    text: echo.text,
    images: echo.images,
    files: echo.files,
    at: echo.at,
    ...(echo.placement === "steering" ? { intent: "steer" as const } : {}),
  };
  return visibleTranscriptRows(
    transcriptRows(
      transcript(),
      liveRow(),
      (currentShell()?.activityRunStatus ?? null) !== null,
      pendingSteers(),
      local,
    ),
    expandedTurnFolds(),
  );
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
        if (item.kind === "process") return <StepProcessGroup row={() => row() as ProcessRow} />;
        return <TurnFoldRowView row={() => row() as TurnFoldRow} />;
      }}
    </Each>
  );
}

function SteerMarker() {
  return (
    <View
      testID="turn-steer-marker"
      tooltip={t("transcript.steered")}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingRight: 4 }}
    >
      <Image src={redo2Icon} style={{ width: 12, height: 12, tintColor: palette.mutedForeground }} />
      <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{t("transcript.steered")}</Text>
    </View>
  );
}

function MessageActions(props: {
  id: string;
  text: string;
  at: number | null;
  revealed: () => boolean;
}) {
  return (
    <View
      style={{
        height: 28,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: 8,
        paddingRight: 4,
        opacity: props.revealed() ? 1 : 0,
        transitionProperty: "opacity",
        transitionDuration: 120,
      }}
    >
      <If when={props.at}>{(at) => (
        <Text
          testID={`turn-time-${props.id}`}
          tooltip={new Date(at()).toLocaleString()}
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

function UserMessage(props: { row: () => UserMessageRow }) {
  const row = () => props.row();
  const hovered = () => hoveredRow() === row().id;
  const revealed = () => !row().groupedWithNext || hovered() || copiedRow() === row().id;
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
            maxWidth: USER_STACK_MAX_WIDTH,
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 8,
            minWidth: 0,
          }}
        >
          <If when={row().images.length > 0}>
            <UserImageGallery images={row().images} />
          </If>
          <If when={row().files.length > 0}>
            <UserFileGallery files={row().files} />
          </If>
          <If when={row().text !== ""}>
            <View
              testID={`turn-bubble-${row().id}`}
              selectable
              style={{
                maxWidth: "100%",
                paddingHorizontal: BUBBLE_PADDING_X,
                paddingVertical: BUBBLE_PADDING_Y,
                backgroundColor: palette.messageSurface,
                borderRadius: BUBBLE_RADIUS,
                borderTopRightRadius: row().groupedWithPrevious ? BUBBLE_JOINT_RADIUS : BUBBLE_RADIUS,
                borderBottomRightRadius: row().groupedWithNext ? BUBBLE_JOINT_RADIUS : BUBBLE_RADIUS,
              }}
            >
              <Text
                testID="turn-user-text"
                style={{ color: palette.foreground, fontSize: 14, lineHeight: 22 }}
              >
                {row().text}
              </Text>
            </View>
          </If>
          <MessageActions id={row().id} text={row().text} at={row().at} revealed={revealed} />
        </View>
      </View>
    </View>
  );
}

export function Transcript() {
  effect(() => {
    pendingSubmissionEcho();
    clearSettledSubmissionEcho();
  });
  cleanup(() => {
    clearTranscriptTimers();
  });
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <List
        testID="transcript"
        each={rows()}
        keyExtractor={(row) => row.id}
        estimatedItemSize={96}
        initialScrollAtEnd
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 120 }}
        alignment="bottom"
        style={{ flex: 1, minHeight: 0 }}
        contentStyle={{ paddingHorizontal: 24, paddingVertical: 16 }}
        footer={() => <WorkingRow />}
      >
        {(row) => <TranscriptCell row={() => row()} />}
      </List>
      <TranscriptImageLightbox />
    </View>
  );
}
