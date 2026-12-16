/**
 * The app's text field and its labelled field wrapper, styled over `nsh/base`'s
 * `Input`.
 */

import { Text, View } from "nsh";
import type { InputRef, InputStyle, JSX, StyleProp, ViewStyle } from "nsh";
import { Input as BaseInput } from "nsh/base";
import { palette } from "../theme";
import { EASE, MOTION, duration } from "../motion";
import { focusRing } from "./focus";

function inputSurface(invalid: boolean): InputStyle {
  return {
    height: 32,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: invalid ? palette.error : palette.border,
    backgroundColor: palette.muted,
    color: palette.foreground,
    placeholderColor: palette.placeholder,
    caretColor: palette.primary,
    fontSize: 13,
    transitionProperty: "border-color, box-shadow, background-color",
    transitionDuration: duration(MOTION.instant),
    transitionTimingFunction: EASE.out,
  };
}

/** A single-line or multiline text field: default height, border, focus ring and
 * theme roles, with layout from the caller. */
export function Input(props: {
  testID?: string;
  accessibilityLabel?: string;
  value?: string;
  defaultValue?: string;
  placeholder?: string;
  disabled?: boolean;
  readonly?: boolean;
  autoFocus?: boolean;
  multiline?: boolean;
  maxLength?: number;
  autoCorrect?: boolean;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  submitBehavior?: "submit" | "blurAndSubmit" | "newline";
  invalid?: boolean;
  ref?: InputRef | ((node: InputRef) => void);
  style?: StyleProp<InputStyle>;
  onChange?: (event: { value: string }) => void;
  onSubmit?: (event: { text: string }) => void;
  onCompositionChange?: (event: { composing: boolean; text: string }) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  return (
    <BaseInput
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      value={props.value}
      defaultValue={props.defaultValue}
      placeholder={props.placeholder}
      disabled={props.disabled}
      readonly={props.readonly}
      autoFocus={props.autoFocus}
      multiline={props.multiline}
      maxLength={props.maxLength}
      autoCorrect={props.autoCorrect}
      autoCapitalize={props.autoCapitalize}
      submitBehavior={props.submitBehavior}
      ref={props.ref}
      onChange={props.onChange}
      onSubmit={props.onSubmit}
      onCompositionChange={props.onCompositionChange}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      focusStyle={focusRing()}
      disabledStyle={{ opacity: 0.5 }}
      style={[inputSurface(props.invalid === true), props.style]}
    />
  );
}

/** A label, its control, and the description or error under it. */
export function Field(props: {
  testID?: string;
  label?: string;
  description?: string;
  error?: string;
  style?: StyleProp<ViewStyle>;
  children?: JSX.Element;
}) {
  return (
    <View testID={props.testID} style={[{ flexDirection: "column", gap: 6 }, props.style]}>
      {props.label !== undefined ? (
        <Text style={{ color: palette.foreground, fontSize: 12, fontWeight: 500 }}>{props.label}</Text>
      ) : null}
      {props.children}
      {props.error !== undefined && props.error !== "" ? (
        <Text style={{ color: palette.errorForeground, fontSize: 12 }}>{props.error}</Text>
      ) : null}
      {props.description !== undefined && props.description !== "" ? (
        <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{props.description}</Text>
      ) : null}
    </View>
  );
}
