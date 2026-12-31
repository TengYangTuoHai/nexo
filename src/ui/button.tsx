/**
 * The app's buttons. `Button` is the styled wrapper over `nsh/base`'s `Button`:
 * one variant, size and set of states, the same everywhere. `IconButton` is the
 * square icon-only button used in toolbars and panel headers.
 */

import { Text, View } from "nsh";
import type { ImageAsset, JSX, PressEvent, StyleProp, ViewRef, ViewStyle } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { palette, withAlpha } from "../theme";
import { EASE, MOTION, SCALE, duration } from "../motion";
import { Icon } from "./icon";
import { focusRing } from "./focus";
import { tip } from "./tooltip";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "outline" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const SIZES = {
  sm: { height: 28, paddingHorizontal: 10, fontSize: 12, radius: 8, gap: 6, icon: 13 },
  md: { height: 32, paddingHorizontal: 12, fontSize: 13, radius: 10, gap: 7, icon: 14 },
  lg: { height: 38, paddingHorizontal: 16, fontSize: 14, radius: 11, gap: 8, icon: 16 },
} as const;

function surface(variant: ButtonVariant) {
  switch (variant) {
    case "primary":
      return {
        background: palette.primary,
        hover: withAlpha(palette.primary, 0.9),
        border: palette.primary,
        text: palette.primaryForeground,
      };
    case "danger":
      return {
        background: palette.destructive,
        hover: withAlpha(palette.destructive, 0.9),
        border: palette.destructive,
        text: palette.primaryForeground,
      };
    case "ghost":
      return {
        background: "transparent",
        hover: palette.accent,
        border: "transparent",
        text: palette.foreground,
      };
    case "outline":
      return {
        background: "transparent",
        hover: palette.accent,
        border: palette.border,
        text: palette.foreground,
      };
    default:
      return {
        background: palette.muted,
        hover: palette.accent,
        border: palette.border,
        text: palette.foreground,
      };
  }
}

function buttonStyle(variant: ButtonVariant, size: ButtonSize, selected: boolean): ViewStyle {
  const tone = surface(variant);
  const dims = SIZES[size];
  return {
    height: dims.height,
    paddingHorizontal: dims.paddingHorizontal,
    borderRadius: dims.radius,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: dims.gap,
    borderWidth: 1,
    borderColor: tone.border,
    backgroundColor: selected ? tone.hover : tone.background,
    cursor: "pointer",
    transitionProperty: "background-color, border-color, transform, opacity",
    transitionDuration: duration(MOTION.instant),
    transitionTimingFunction: EASE.settle,
  };
}

/** A labelled or icon-led action: the styled wrapper over `nsh/base`'s `Button`. */
export function Button(props: {
  label?: string;
  children?: JSX.Element;
  icon?: ImageAsset;
  trailingIcon?: ImageAsset;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  busy?: boolean;
  selected?: boolean;
  expanded?: boolean | null;
  hasPopup?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  tooltip?: string;
  ref?: (node: ViewRef) => void;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
}) {
  const variant = () => props.variant ?? "secondary";
  const size = () => props.size ?? "md";
  const dims = () => SIZES[size()];
  return (
    <BaseButton
      ref={props.ref}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      tooltip={tip(props.tooltip)}
      disabled={props.disabled || props.busy === true}
      busy={props.busy}
      selected={props.selected}
      expanded={props.expanded}
      hasPopup={props.hasPopup}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: surface(variant()).hover }}
      activeStyle={{ transform: `scale(${SCALE.press})`, opacity: 0.9 }}
      focusVisibleStyle={focusRing()}
      disabledStyle={{ opacity: 0.45 }}
      style={[buttonStyle(variant(), size(), props.selected === true), props.style]}
    >
      {props.icon !== undefined ? (
        <Icon src={props.icon} size={dims().icon} tint={surface(variant()).text} />
      ) : null}
      {props.children ?? (
        <Text style={{ color: surface(variant()).text, fontSize: dims().fontSize, fontWeight: 500, letterSpacing: -0.1 }}>
          {props.label ?? ""}
        </Text>
      )}
      {props.trailingIcon !== undefined ? (
        <Icon src={props.trailingIcon} size={dims().icon} tint={surface(variant()).text} />
      ) : null}
    </BaseButton>
  );
}

/** An icon-only button: a square target with the app's hover wash and icon press. */
export function IconButton(props: {
  src: ImageAsset;
  label: string;
  tint?: string;
  onPress: (event: PressEvent) => void;
  testID?: string;
  disabled?: boolean;
  /** Whether the popup or dialog it opens is shown. */
  expanded?: boolean;
  /** The view, for a popover that is placed against it. */
  ref?: (node: ViewRef) => void;
  /** A phone-sized target instead of the compact desktop toolbar icon. */
  large?: boolean;
}) {
  const size = () => (props.large === true ? 44 : 32);
  return (
    <View
      ref={props.ref}
      testID={props.testID}
      onPress={props.onPress}
      disabled={props.disabled}
      tooltip={tip(props.label)}
      desktop={{ windowDrag: false }}
      role="button"
      accessibilityLabel={props.label}
      accessibilityState={props.expanded === undefined ? undefined : { hasPopup: true, expanded: props.expanded }}
      hoverStyle={{ backgroundColor: palette.accent }}
      activeStyle={{ backgroundColor: palette.accent, transform: `scale(${SCALE.icon})`, opacity: 0.9 }}
      focusVisibleStyle={focusRing()}
      disabledStyle={{ opacity: 0.4 }}
      style={{
        width: size(),
        height: size(),
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: props.large === true ? 12 : 8,
        transitionProperty: "background-color, transform, opacity",
        transitionDuration: duration(MOTION.instant),
        transitionTimingFunction: EASE.settle,
        cursor: props.disabled === true ? "default" : "pointer",
      }}
    >
      <Icon src={props.src} size={props.large === true ? 20 : 17} tint={props.tint ?? palette.iconMuted} />
    </View>
  );
}
