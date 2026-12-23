/**
 * The app's modal dialog: the styled wrapper over `nsh/base`'s `Dialog`.
 */

import type { JSX, StyleProp, ViewStyle } from "nsh";
import { Text, View } from "nsh";
import { Dialog as BaseDialog } from "nsh/base";
import { m3, palette, withAlpha } from "../theme";
import { android } from "../platform";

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
  /** False when the window's own Escape binding is what closes this dialog first. */
  closeOnEscape?: boolean;
  backdropTestID?: string;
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
      closeOnEscape={props.closeOnEscape}
      backdropTestID={props.backdropTestID}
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

/** One answer to a question: a ghost, or the filled one for the answer the
 * question is really asking for. The same 28pt button the settings and
 * add-project dialogs draw, so a decision looks the same wherever it is asked.
 * `destructive` fills it in the colour this app already uses for something that
 * went wrong, so an ending reads as the damage it does rather than as a routine
 * confirmation. */
export function DialogAction(props: {
  label: string;
  primary?: boolean;
  destructive?: boolean;
  disabled: () => boolean;
  onPress: () => void;
  /** Defaults to the runtime dialog's own, which is what most of these answer. */
  testID?: string;
}) {
  const off = () => props.disabled();
  const fill = () => (props.destructive ? (android ? m3.error : palette.destructive) : android ? m3.primary : palette.primary);
  const fg = () => (props.destructive ? (android ? m3.onError : palette.primaryForeground) : android ? m3.onPrimary : palette.primaryForeground);
  return (
    <View
      testID={props.testID ?? `runtime-dialog-${props.label.toLowerCase()}`}
      onPress={off() ? undefined : props.onPress}
      disabled={off()}
      accessibilityLabel={props.label}
      class="flex-row items-center justify-center"
      android={android ? { ripple: { color: m3.ripple } } : undefined}
      hoverStyle={off() ? undefined : { backgroundColor: props.primary ? withAlpha(fill(), 0.9) : palette.accent }}
      style={{
        height: android ? 40 : 28,
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: android ? 16 : 12,
        borderRadius: android ? 999 : 8,
        borderWidth: 1,
        borderColor: props.primary ? fill() : android ? m3.outline : palette.border,
        backgroundColor: props.primary ? fill() : "transparent",
        opacity: off() ? 0.45 : 1,
      }}
    >
      <Text style={{ color: props.primary ? fg() : android ? m3.onSurface : palette.foreground, fontSize: android ? 14 : 13, fontWeight: android ? "500" : "400" }}>
        {props.label}
      </Text>
    </View>
  );
}
