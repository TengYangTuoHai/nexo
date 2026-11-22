/** The message flow. User turns are right-aligned bubbles; the row owns its
 * actions, while `src/timeline.ts` owns what a row is. */

import { cleanup, Clipboard, computed, effect, Image, List, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import checkIcon from "../assets/icons/check.svg";
import copyIcon from "../assets/icons/copy.svg";
import redo2Icon from "../assets/icons/redo-2.svg";
import {
  clearSettledSubmissionEcho,
  CONTENT_MAX_WIDTH,
  pendingSteers,
  pendingSubmissionEcho,
  transcript,
} from "./appModel";
import { palette } from "./theme";
import { formatMessageClock, showsSteerMarker, userMessageRows } from "./timeline";
import type { UserMessageRow } from "./timeline";
import { TranscriptImageLightbox, UserImageGallery } from "./transcriptImages";
import { UserFileGallery } from "./transcriptFiles";

const USER_STACK_MAX_WIDTH = "82%";
const BUBBLE_RADIUS = 16;
const BUBBLE_JOINT_RADIUS = 6;
const BUBBLE_PADDING_X = 16;
const BUBBLE_PADDING_Y = 10;
const ROW_GAP = 16;
const ROW_JOINT_GAP = 4;
const COPY_FEEDBACK_MS = 1000;

const hoveredMessage = signal<string | null>(null);
const copiedMessage = signal<string | null>(null);
const copyTimers = new Map<string, ReturnType<typeof setTimeout>>();

const rows = computed(() => {
  const echo = pendingSubmissionEcho();
  return userMessageRows(
    transcript(),
    pendingSteers(),
    echo === null ? null : {
      id: echo.id,
      text: echo.text,
      images: echo.images,
      files: echo.files,
      at: echo.at,
      ...(echo.placement === "steering" ? { intent: "steer" as const } : {}),
    },
  );
});

function copyMessage(id: string, text: string): void {
  const previous = copyTimers.get(id);
  if (previous !== undefined) {
    clearTimeout(previous);
    copyTimers.delete(id);
  }
  void Clipboard.writeText(text).then(() => {
    copiedMessage.set(id);
    const timer = setTimeout(() => {
      copyTimers.delete(id);
      if (copiedMessage() === id) copiedMessage.set(null);
    }, COPY_FEEDBACK_MS);
    copyTimers.set(id, timer);
  }).catch(() => {});
}

function CopyButton(props: { id: string; text: string; testID?: string }) {
  const copied = () => copiedMessage() === props.id;
  return (
    <View
      testID={props.testID ?? `turn-copy-${props.id}`}
      accessibilityLabel={copied() ? t("transcript.copied") : t("transcript.copyMessage")}
      tooltip={copied() ? t("transcript.copied") : t("transcript.copyMessage")}
      onPress={() => copyMessage(props.id, props.text)}
      hoverStyle={{ backgroundColor: palette.accent }}
      style={{
        width: 28,
        height: 28,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 6,
        cursor: "pointer",
      }}
    >
      <Image
        src={copied() ? checkIcon : copyIcon}
        style={{
          width: 15,
          height: 15,
          tintColor: copied() ? palette.foreground : palette.mutedForeground,
        }}
      />
    </View>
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
  const hovered = () => hoveredMessage() === row().id;
  const revealed = () => !row().groupedWithNext || hovered() || copiedMessage() === row().id;
  return (
    <View
      style={{ width: "100%", alignItems: "center" }}
      onMouseEnter={() => hoveredMessage.set(row().id)}
      onMouseLeave={() => {
        if (hoveredMessage() === row().id) hoveredMessage.set(null);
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
    for (const timer of copyTimers.values()) clearTimeout(timer);
    copyTimers.clear();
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
      >
        {(row) => <UserMessage row={() => row()} />}
      </List>
      <TranscriptImageLightbox />
    </View>
  );
}
