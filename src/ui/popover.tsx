/**
 * The app's popup surface: the styled wrapper over `nsh/base`'s `Popover`.
 */

import type { JSX, StyleProp, ViewStyle } from "nsh";
import { Popover as BasePopover } from "nsh/base";
import type { Align, OpenChangeReason, Placement } from "nsh/base";
import { palette, withAlpha } from "../theme";
import { EASE, MOTION, duration } from "../motion";

export function popupSurface(): ViewStyle {
  return {
    backgroundColor: palette.popover,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 12,
    boxShadow: [
      { x: 0, y: 8, blur: 24, color: withAlpha(palette.shadow, 0.5) },
      { x: 0, y: 1, blur: 2, color: withAlpha(palette.shadow, 0.35) },
    ],
    transitionProperty: "opacity, transform",
    transitionDuration: duration(MOTION.instant),
    transitionTimingFunction: EASE.out,
  };
}

/** A popover anchored to its trigger, with the app's shared popup surface. */
export function Popover(props: {
  open?: boolean | null;
  trigger?: JSX.Element;
  placement?: Placement;
  align?: Align;
  offset?: number;
  margin?: number;
  closeOnEscape?: boolean;
  closeOnPressOutside?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  onOpenChange?: (event: { open: boolean; reason: OpenChangeReason }) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onCancel?: () => void;
  children?: JSX.Element;
}) {
  return (
    <BasePopover
      open={props.open}
      trigger={props.trigger}
      placement={props.placement ?? "bottom"}
      align={props.align ?? "start"}
      offset={props.offset ?? 6}
      margin={props.margin}
      closeOnEscape={props.closeOnEscape}
      closeOnPressOutside={props.closeOnPressOutside}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      popupStyle={[popupSurface(), props.style]}
      onOpenChange={props.onOpenChange}
      onOpen={props.onOpen}
      onClose={props.onClose}
      onCancel={props.onCancel}
    >
      {props.children}
    </BasePopover>
  );
}
