/**
 * The app's modal dialog: the styled wrapper over `nsh/base`'s `Dialog`.
 */

import type { JSX, StyleProp, ViewStyle } from "nsh";
import { Dialog as BaseDialog } from "nsh/base";
import { palette, withAlpha } from "../theme";

function dialogSurface(): ViewStyle {
  return {
    backgroundColor: palette.card,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 16,
    overflow: "hidden",
    boxShadow: [
      { x: 0, y: 18, blur: 48, color: withAlpha(palette.shadow, 0.55) },
      { x: 0, y: 2, blur: 6, color: withAlpha(palette.shadow, 0.35) },
    ],
  };
}

/** A modal surface with the app's card roles, border and shadow; placement and
 * sizing come from `style`. */
export function Dialog(props: {
  open?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityDescription?: string;
  role?: "dialog" | "alertdialog";
  animation?: "slide" | "fade" | "none";
  style?: StyleProp<ViewStyle>;
  backdropStyle?: StyleProp<ViewStyle>;
  onOpen?: () => void;
  onClose?: () => void;
  onCancel?: () => void;
  onOpenChange?: (event: { open: boolean; reason: "cancel" | "backdropPress" | "swipe" }) => void;
  children?: JSX.Element;
}) {
  return (
    <BaseDialog
      open={props.open}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityDescription={props.accessibilityDescription}
      role={props.role}
      animation={props.animation}
      backdropStyle={props.backdropStyle ?? { backgroundColor: palette.scrim }}
      onOpen={props.onOpen}
      onClose={props.onClose}
      onCancel={props.onCancel}
      onOpenChange={props.onOpenChange}
      style={[dialogSurface(), props.style]}
    >
      {props.children}
    </BaseDialog>
  );
}
