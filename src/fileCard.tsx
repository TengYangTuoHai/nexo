/** One attached file, as dsh draws it: a 240×64 card with a type icon, name and
 * extension / size line. */

import { Image, Text, View } from "nsh";
import { t } from "nsh/i18n";
import fileTextIcon from "../assets/icons/file-text.svg";
import xIcon from "../assets/icons/x.svg";
import { palette } from "./theme";

export type FileCardData = {
  name: string;
  size: number;
  mimeType?: string;
};

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 || dot === name.length - 1 ? "" : name.slice(dot + 1).toUpperCase().slice(0, 8);
}

function sizeOf(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KiB`;
  return `${Math.round(bytes / (1024 * 102.4)) / 10} MiB`;
}

export function FileCard(props: {
  file: FileCardData;
  testID?: string;
  tooltip?: string;
  onRemove?: () => void;
}) {
  const meta = [extensionOf(props.file.name), sizeOf(props.file.size)]
    .filter((part) => part !== "")
    .join(" ");
  return (
    <View
      testID={props.testID}
      tooltip={props.tooltip}
      style={{
        width: 240,
        maxWidth: "100%",
        minHeight: 64,
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderWidth: 0.5,
        borderColor: palette.border,
        borderRadius: 16,
        backgroundColor: palette.accent,
      }}
    >
      <Image src={fileTextIcon} style={{ width: 28, height: 28, tintColor: palette.iconMuted }} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text
          testID={props.testID === undefined ? undefined : `${props.testID}-name`}
          style={{ color: palette.foreground, fontSize: 14, fontWeight: "500", lineHeight: 22, numberOfLines: 1 }}
        >
          {props.file.name}
        </Text>
        <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 15 }}>{meta}</Text>
      </View>
      <If when={props.onRemove !== undefined}>
        <View
          accessibilityLabel={t("composer.removeFile")}
          onPress={props.onRemove}
          hoverStyle={{ backgroundColor: palette.accent }}
          style={{ width: 24, height: 24, alignItems: "center", justifyContent: "center", borderRadius: 6 }}
        >
          <Image src={xIcon} style={{ width: 12, height: 12, tintColor: palette.mutedForeground }} />
        </View>
      </If>
    </View>
  );
}
