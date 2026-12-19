/** Small transcript actions shared by user and assistant rows. */

import { Text, View } from "nsh";
import { Icon, tip } from "./ui";
import { t } from "nsh/i18n";
import checkIcon from "../assets/icons/check.svg";
import copyIcon from "../assets/icons/copy.svg";
import { palette } from "./theme";
import { copyTranscriptText, copiedRow } from "./transcriptState";

export function CopyButton(props: { id: string; text: string; testID?: string; label?: string }) {
  const copied = () => copiedRow() === props.id;
  const label = () => props.label ?? t("transcript.copyMessage");
  return (
    <View
      testID={props.testID ?? `turn-copy-${props.id}`}
      accessibilityLabel={copied() ? t("transcript.copied") : label()}
      tooltip={tip(copied() ? t("transcript.copied") : label())}
      onPress={() => copyTranscriptText(props.id, props.text)}
      hoverStyle={{ backgroundColor: palette.accent }}
      style={{
        width: 24,
        height: 24,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 6,
        cursor: "pointer",
      }}
    >
      <Icon
        src={copied() ? checkIcon : copyIcon}
        size={13}
        tint={copied() ? palette.foreground : palette.mutedForeground}
      />
    </View>
  );
}

export function TokenRate(props: {
  id: string;
  outputTokens: number | null | undefined;
  durationMs: number | null | undefined;
  label: string;
}) {
  return (
    <Text
      testID={`turn-rate-${props.id}`}
      tooltip={tip(t("transcript.tokenRateTooltip", {
        tokens: props.outputTokens ?? 0,
        seconds: ((props.durationMs ?? 0) / 1000).toFixed(1),
      }))}
      style={{ color: palette.mutedForeground, fontSize: 12, fontVariant: ["tabular-nums"] }}
    >
      {props.label}
    </Text>
  );
}
