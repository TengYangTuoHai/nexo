/** The app's marks: a project's hashed monogram tile and an agent's own mark. */

import { Text, View } from "nsh";
import type { ImageAsset } from "nsh";
import { projectMark } from "../projectIdentity";
import { Icon } from "./icon";
import piMark from "../../assets/pi-mark.svg";

export const MONO_FONT = "Menlo";

/** T3 Code's `ProjectMonogram`: a project's two letters on a tile tinted with the
 * colour its name hashes to. */
export function ProjectMark(props: { name: string; size: number; testID?: string }) {
  const mark = () => projectMark(props.name);
  const glyphs = () => Array.from(mark().monogram).length;
  return (
    <View
      testID={props.testID}
      style={{
        width: props.size,
        height: props.size,
        borderRadius: props.size / 4,
        backgroundColor: mark().tint,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          color: mark().color,
          fontFamily: MONO_FONT,
          fontSize: glyphs() === 1 ? props.size * 0.64 : props.size * 0.5,
          fontWeight: "700",
          letterSpacing: glyphs() === 1 ? 0 : -props.size * 0.04,
        }}
      >
        {mark().monogram}
      </Text>
    </View>
  );
}

/** Pi's colorful pixel mark (coral, blue, yellow): pi.dev/logo-auto.svg. */
export function PiMark(props: { size: number; src?: ImageAsset; tint?: string }) {
  return (
    <Icon
      src={props.src ?? piMark}
      size={props.size}
      /* The mark carries its own colours; a monochrome asset has to be told what
       * colour to be, or its black stroke vanishes on a dark surface. */
      tint={props.tint ?? null}
      style={{ flexShrink: 0 }}
    />
  );
}
