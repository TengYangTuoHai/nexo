/** Assistant prose: dsh's Markdown on the canvas, with the closing response's
 * actions below it. The row model lives in `timeline.ts`. */

import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import { CONTENT_MAX_WIDTH } from "./appModel";
import { MarkdownBody } from "./markdownView";
import { palette, withAlpha } from "./theme";
import { formatMessageClock, LIVE_ROW_ID, tokenRateLabel } from "./timeline";
import type { AssistantActionsRow, AssistantMessageRow } from "./timeline";
import { CopyButton, TokenRate } from "./transcriptActions";
import { hoveredRow } from "./transcriptState";

const ROW_GAP = 16;
const ROW_GAP_NO_META = 8;
const ROW_PADDING_X = 4;
const ROW_PADDING_Y = 2;
const ACTIONS_REVEAL_MS = 200;
const STREAMING_TAIL_FADE_HEIGHT = 28;

const streamingTailFade = () =>
  `linear-gradient(to bottom, ${withAlpha(palette.background, 0)}, ${withAlpha(palette.background, 0.92)})`;

/** The last line of a live reply fades into the canvas, so the arriving tail
 * reads as output still being written. It takes no pointer input. */
function StreamingTailFade() {
  return (
    <View
      testID="assistant-streaming-tail-fade"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: STREAMING_TAIL_FADE_HEIGHT,
        backgroundImage: streamingTailFade(),
        pointerEvents: "none",
      }}
    />
  );
}

export function AssistantTurn(props: { row: () => AssistantMessageRow }) {
  const row = () => props.row();
  return (
    <View
      style={{ width: "100%", alignItems: "center" }}
      onMouseEnter={() => hoveredRow.set(row().id)}
      onMouseLeave={() => {
        if (hoveredRow() === row().id) hoveredRow.set(null);
      }}
    >
      <View
        style={{
          width: "100%",
          maxWidth: CONTENT_MAX_WIDTH,
          paddingBottom: ROW_GAP_NO_META,
        }}
      >
        <View style={{ paddingHorizontal: ROW_PADDING_X, paddingVertical: ROW_PADDING_Y }}>
          <If when={row().text !== "" || row().live} else={
            <Text
              testID={`assistant-text-${row().id}`}
              style={{ color: palette.foreground, fontSize: 14, lineHeight: 22.75 }}
            >
              {t("transcript.emptyResponse")}
            </Text>
          }>
            <View style={{ position: "relative", width: "100%", minWidth: 0 }}>
              <MarkdownBody
                text={row().text}
                testID={`assistant-text-${row().streaming ? LIVE_ROW_ID : row().id}`}
                streaming={row().live}
              />
              <If when={row().live}>
                <StreamingTailFade />
              </If>
            </View>
          </If>
        </View>
      </View>
    </View>
  );
}

export function AssistantActions(props: { row: () => AssistantActionsRow }) {
  const row = props.row;
  const rate = () => tokenRateLabel(row().outputTokens, row().durationMs);
  return (
    <View
      style={{ width: "100%", alignItems: "center" }}
      onMouseEnter={() => hoveredRow.set(row().replyId)}
      onMouseLeave={() => {
        if (hoveredRow() === row().replyId) hoveredRow.set(null);
      }}
    >
      <View style={{
        width: "100%",
        maxWidth: CONTENT_MAX_WIDTH,
        paddingHorizontal: ROW_PADDING_X,
        paddingBottom: ROW_GAP,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        opacity: row().alwaysVisible || hoveredRow() === row().replyId ? 1 : 0,
        transitionProperty: "opacity",
        transitionDuration: ACTIONS_REVEAL_MS,
      }}>
        <CopyButton id={row().replyId} text={row().text} label={t("transcript.copyReply")} />
        <If when={rate()}>{(label) => (
          <TokenRate id={row().replyId} outputTokens={row().outputTokens} durationMs={row().durationMs} label={label()} />
        )}</If>
        <If when={row().at}>{(at) => (
          <Text
            testID={`turn-time-${row().replyId}`}
            tooltip={new Date(at()).toLocaleString()}
            style={{ color: palette.mutedForeground, fontSize: 12, fontVariant: ["tabular-nums"] }}
          >
            {formatMessageClock(at())}
          </Text>
        )}</If>
      </View>
    </View>
  );
}
