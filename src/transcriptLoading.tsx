/** The placeholder a conversation shows while its snapshot is being read.
 *
 * The rows echo the transcript's shape — a prompt on the right, prose on the
 * left — so the lane does not jump when the conversation lands. They breathe
 * while the read is in flight; a reader who asked for less motion gets the rows
 * at rest, and the label states what is happening in words.
 */

import { cleanup, createAnimatedValue, effect, Easing, Text, View } from "nsh";
import type { DimensionValue } from "nsh";
import { t } from "nsh/i18n";
import { CONTENT_MAX_WIDTH } from "./appModel";
import { loops } from "./motion";
import { palette } from "./theme";
import { Skeleton } from "./ui";

/** The pulse's own period: it changes the character of the breathing, not the
 * app's transition tempo. */
const LOADING_PULSE_MS = 1400;

function LoadingBubble(props: { width: DimensionValue; height: number }) {
  return (
    <View style={{ alignItems: "flex-end" }}>
      <Skeleton
        style={{
          width: props.width,
          height: props.height,
          borderRadius: 16,
          backgroundColor: palette.messageSurface,
        }}
      />
    </View>
  );
}

function LoadingLine(props: { width: DimensionValue }) {
  return (
    <Skeleton
      style={{ width: props.width, height: 12, borderRadius: 6, backgroundColor: palette.border }}
    />
  );
}

export function TranscriptLoading(props: { compact?: boolean }) {
  const pulse = createAnimatedValue(1);
  effect(() => {
    if (loops()) {
      void pulse.keyframes([0.55, 1, 0.55], {
        duration: LOADING_PULSE_MS,
        easing: Easing.inOut(Easing.sin),
        iterations: "infinite",
      });
    }
    return () => void pulse.stop();
  });
  return (
    <View
      testID="transcript-loading"
      accessibilityLabel={t("transcript.loading")}
      style={{
        flex: 1,
        minHeight: 0,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: props.compact ? 12 : 24,
        paddingVertical: 16,
      }}
    >
      <View style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, alignItems: "center", gap: 24 }}>
        <View testID="transcript-loading-placeholder" style={{ width: "100%", gap: 16, opacity: pulse }}>
          <LoadingBubble width="46%" height={40} />
          <View style={{ gap: 8 }}>
            <LoadingLine width="62%" />
            <LoadingLine width="88%" />
            <LoadingLine width="72%" />
          </View>
          <LoadingBubble width="36%" height={36} />
          <View style={{ gap: 8 }}>
            <LoadingLine width="78%" />
            <LoadingLine width="54%" />
          </View>
        </View>
        <Text testID="transcript-loading-label" style={{ color: palette.mutedForeground, fontSize: 13 }}>
          {t("transcript.loading")}
        </Text>
      </View>
    </View>
  );
}
