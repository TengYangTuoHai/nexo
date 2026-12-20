/**
 * The app's menus: the styled wrapper over `nsh/base`'s `Menu` with its items and
 * separators.
 */

import { safeAreaInsets, Text, View } from "nsh";
import type { ImageAsset, JSX, StyleProp, ViewRef, ViewStyle } from "nsh";
import { Menu as BaseMenu, MenuItem as BaseMenuItem, MenuSeparator as BaseMenuSeparator } from "nsh/base";
import type { Align, MenuPresentation, OpenChangeReason, Placement } from "nsh/base";
import { android, mobile } from "../platform";
import { m3, palette, withAlpha } from "../theme";
import { EASE, MOTION, duration } from "../motion";
import { Icon } from "./icon";
import checkIcon from "../../assets/icons/check.svg";

function menuSurface(): ViewStyle {
  return {
    backgroundColor: palette.popover,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 12,
    padding: 6,
    boxShadow: [
      { x: 0, y: 8, blur: 24, color: withAlpha(palette.shadow, 0.5) },
      { x: 0, y: 1, blur: 2, color: withAlpha(palette.shadow, 0.35) },
    ],
    transitionProperty: "opacity, transform",
    transitionDuration: duration(MOTION.instant),
    transitionTimingFunction: EASE.out,
  };
}

/** A menu its trigger opens: the styled wrapper around `nsh/base`'s `Menu`. */
export function Menu(props: {
  open?: boolean | null;
  trigger?: JSX.Element;
  presentation?: MenuPresentation;
  placement?: Placement;
  align?: Align;
  offset?: number;
  margin?: number;
  children?: JSX.Element;
  testID?: string;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  onOpenChange?: (event: { open: boolean; reason: OpenChangeReason }) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onCancel?: () => void;
}) {
  const insets = safeAreaInsets();
  const mobileSheetStyle = (): ViewStyle => ({
    width: "100%",
    borderTopLeftRadius: android ? 28 : 16,
    borderTopRightRadius: android ? 28 : 16,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    borderWidth: android ? 0 : 1,
    backgroundColor: android ? m3.surfaceContainerLow : palette.popover,
    boxShadow: android ? undefined : undefined,
    paddingHorizontal: android ? 12 : 12,
    paddingTop: android ? 16 : 12,
    paddingBottom: Math.max(16, insets().bottom + 10),
  });
  return (
    <BaseMenu
      open={props.open}
      trigger={props.trigger}
      presentation={props.presentation}
      placement={props.placement ?? "bottom"}
      align={props.align ?? "start"}
      offset={props.offset ?? 6}
      margin={props.margin}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      backdropStyle={mobile ? { backgroundColor: palette.scrim } : undefined}
      popupStyle={mobile ? [menuSurface(), mobileSheetStyle()] : [menuSurface(), props.style]}
      onOpenChange={props.onOpenChange}
      onOpen={props.onOpen}
      onClose={props.onClose}
      onCancel={props.onCancel}
    >
      {props.children}
    </BaseMenu>
  );
}

/** A styled row of a `Menu`: its label, optional icon, description, shortcut and
 * checked state, styled from the app's theme. */
export function MenuItem(props: {
  label: string;
  description?: string;
  icon?: ImageAsset;
  iconTint?: string;
  shortcut?: string;
  trailing?: string;
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  /** A checkable or plain item: `menuitemradio` for one choice of a group. */
  role?: "menuitem" | "menuitemcheckbox" | "menuitemradio";
  closeOnSelect?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityDescription?: string;
  ref?: (node: ViewRef) => void;
  onSelect?: () => void;
}) {
  return (
    <BaseMenuItem
      ref={props.ref}
      disabled={props.disabled}
      destructive={props.destructive}
      checked={props.checked}
      role={props.role}
      closeOnSelect={props.closeOnSelect}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityDescription={props.accessibilityDescription ?? props.description}
      onSelect={props.onSelect}
      android={android ? { ripple: { color: m3.ripple } } : undefined}
      hoverStyle={{ backgroundColor: palette.accent }}
      activeStyle={android ? undefined : { backgroundColor: palette.accent }}
      focusStyle={{ backgroundColor: palette.accent }}
      disabledStyle={{ opacity: 0.45 }}
      style={{
        minHeight: android ? 48 : mobile ? 44 : 32,
        flexDirection: "row",
        alignItems: "center",
        gap: android ? 12 : 8,
        paddingHorizontal: android ? 16 : mobile ? 12 : 8,
        paddingVertical: mobile ? 8 : 5,
        borderRadius: android ? 14 : mobile ? 10 : 7,
        cursor: "pointer",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
        {props.icon !== undefined ? (
          <Icon src={props.icon} size={15} tint={props.iconTint ?? palette.iconMuted} style={{ flexShrink: 0 }} />
        ) : null}
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text style={{ color: props.destructive === true ? palette.error : palette.foreground, fontSize: 13, numberOfLines: 1 }}>
            {props.label}
          </Text>
          {props.description !== undefined && props.description !== "" ? (
            <Text style={{ color: palette.mutedForeground, fontSize: 11, numberOfLines: 2 }}>{props.description}</Text>
          ) : null}
        </View>
        {props.trailing !== undefined ? <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{props.trailing}</Text> : null}
        {props.shortcut !== undefined ? <Text style={{ color: palette.secondaryLabel, fontSize: 11 }}>{props.shortcut}</Text> : null}
        {props.checked === true ? <Icon src={checkIcon} size={14} tint={palette.foreground} style={{ flexShrink: 0 }} /> : null}
      </View>
    </BaseMenuItem>
  );
}

/** A hairline between groups of a menu's items. */
export function MenuSeparator() {
  return <BaseMenuSeparator style={{ height: 1, backgroundColor: palette.border, marginVertical: 4, marginHorizontal: 4 }} />;
}
