/** The state a conversation shows while its snapshot is being read.
 *
 * A working spinner beside a label that says what is happening in words: the
 * snapshot read is usually short, so the transcript waits at rest rather than
 * guessing the shape of the messages that are about to arrive.
 */

import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import { palette } from "./theme";
import { WorkingSpinner } from "./ui";

export function TranscriptLoading(props: { compact?: boolean }) {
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
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <WorkingSpinner testID="transcript-loading-spinner" size={18} tint={palette.mutedForeground} />
        <Text testID="transcript-loading-label" style={{ color: palette.mutedForeground, fontSize: 13 }}>
          {t("transcript.loading")}
        </Text>
      </View>
    </View>
  );
}
