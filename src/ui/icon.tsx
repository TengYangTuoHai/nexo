/**
 * The app's one icon: a glyph from the Lucide family in `assets/icons`, sized by
 * the caller and tinted from the theme. Marks and content images stay separate.
 */

import { Image, View } from "nsh";
import type { ImageAsset, ImageStyle } from "nsh";
import { palette } from "../theme";
import { tip } from "./tooltip";

export function Icon(props: {
  src: ImageAsset;
  /** Square size in points. */
  size?: number;
  /** A theme role; `null` keeps the asset's own colors (a colored mark). */
  tint?: string | null;
  /** Layout, position or state of this instance: margin, flex, rotation, opacity. */
  style?: ImageStyle;
  testID?: string;
  accessibilityLabel?: string;
  tooltip?: string;
}) {
  const size = () => props.size ?? 16;
  return (
    <Image
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      tooltip={tip(props.tooltip)}
      src={props.src}
      style={{
        width: size(),
        height: size(),
        ...(props.tint === null ? {} : { tintColor: props.tint ?? palette.iconMuted }),
        ...props.style,
      }}
    />
  );
}

/** An icon centered in a 32pt square slot, for compact lists and header bars. */
export function IconGlyph(props: { src: ImageAsset; size?: number; tint?: string }) {
  return (
    <View
      class="h-8 w-8 shrink-0 items-center justify-center"
      style={{ width: 32, height: 32, flexShrink: 0, alignItems: "center", justifyContent: "center" }}
    >
      <Icon src={props.src} size={props.size ?? 17} tint={props.tint ?? palette.iconMuted} />
    </View>
  );
}
