/**
 * The app's small presentational primitives: card surface, hairline, badge,
 * empty state and loading skeleton. Each reads the theme roles and takes layout
 * from its caller.
 */

import { Text, View } from "nsh";
import type { JSX, StyleProp, ViewStyle } from "nsh";
import { palette, withAlpha } from "../theme";

/** A rounded card on the app's card surface. */
export function Surface(props: { testID?: string; style?: StyleProp<ViewStyle>; children?: JSX.Element }) {
  return (
    <View
      testID={props.testID}
      style={[
        {
          backgroundColor: palette.card,
          borderWidth: 1,
          borderColor: palette.border,
          borderRadius: 12,
          padding: 12,
        },
        props.style,
      ]}
    >
      {props.children}
    </View>
  );
}

/** A hairline divider between groups. */
export function Separator(props: { vertical?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <View
      style={[
        props.vertical === true ? { width: 1, backgroundColor: palette.border } : { height: 1, backgroundColor: palette.border },
        props.style,
      ]}
    />
  );
}

export type BadgeTone = "neutral" | "primary" | "success" | "warning" | "danger";

/** A compact status or category label. */
export function Badge(props: { label: string; tone?: BadgeTone; testID?: string }) {
  const tone = () => {
    switch (props.tone ?? "neutral") {
      case "primary":
        return { background: withAlpha(palette.primary, 0.14), text: palette.primary };
      case "success":
        return { background: withAlpha(palette.success, 0.14), text: palette.success };
      case "warning":
        return { background: withAlpha(palette.warning, 0.16), text: palette.warning };
      case "danger":
        return { background: palette.errorSurface, text: palette.errorForeground };
      default:
        return { background: palette.muted, text: palette.mutedForeground };
    }
  };
  return (
    <View testID={props.testID} style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, backgroundColor: tone().background }}>
      <Text style={{ color: tone().text, fontSize: 11, fontWeight: 500 }}>{props.label}</Text>
    </View>
  );
}

/** A centered empty state: a title, optional body and an action slot. */
export function Empty(props: { title: string; description?: string; action?: JSX.Element; testID?: string }) {
  return (
    <View testID={props.testID} style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 24 }}>
      <Text style={{ color: palette.foreground, fontSize: 14, fontWeight: 600, textAlign: "center" }}>{props.title}</Text>
      {props.description !== undefined && props.description !== "" ? (
        <Text style={{ color: palette.mutedForeground, fontSize: 12, textAlign: "center" }}>{props.description}</Text>
      ) : null}
      {props.action}
    </View>
  );
}

/** A quiet loading placeholder; it takes its width and height from the caller. */
export function Skeleton(props: { style?: StyleProp<ViewStyle> }) {
  return <View style={[{ backgroundColor: palette.muted, borderRadius: 6 }, props.style]} />;
}
