/** The settings window's own pieces: buttons, rows, sections, switches, fields
 * and sidebar nav items. Kept in the ui layer with the app's other styled
 * controls, because they are the settings family's measure and rhythm. */

import { Text, View } from "nsh";
import { Icon } from "./icon";
import type { ImageAsset, JSX, StyleProp, ViewStyle } from "nsh";
import { Input, Switch } from "nsh/base";
import { palette, withAlpha } from "../theme";
import { EASE, MOTION, SCALE, duration } from "../motion";
import { Button } from "./button";
import { focusRing } from "./focus";

/** A compact desktop settings button over the shared `Button` primitive. */
export function SettingsButton(props: {
  testID: string;
  label: string;
  primary?: boolean;
  danger?: boolean;
  enabled: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      testID={props.testID}
      label={props.label}
      size="sm"
      variant={props.primary === true ? "primary" : props.danger === true ? "danger" : "outline"}
      disabled={!props.enabled}
      onPress={props.onPress}
    />
  );
}

/** A compact desktop switch over `nsh/base`'s `Switch`. */
export function SettingsSwitch(props: {
  testID?: string;
  accessibilityLabel?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Switch
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      checked={props.checked}
      disabled={props.disabled}
      focusVisibleStyle={focusRing()}
      disabledStyle={{ opacity: 0.45 }}
      trackClass="flex h-5 w-9 items-center rounded-full p-0.5 bg-input checked:bg-primary transition-colors"
      trackStyle={{ cursor: props.disabled === true ? "default" : "pointer" }}
      thumbClass="h-4 w-4 rounded-full transition-transform checked:translate-x-4"
      thumbStyle={{
        backgroundColor: palette.switchThumb,
        boxShadow: [{ x: 0, y: 1, blur: 2, color: palette.switchThumbShadow }],
      }}
      onChange={(event) => props.onChange(event.checked)}
    />
  );
}

/** A labelled group of rows: a quiet heading over one flat rounded card. */
export function SettingsSection(props: { testID?: string; title?: string; children: JSX.Element }) {
  return (
    <View testID={props.testID} style={{ gap: 6 }}>
      <If when={props.title !== undefined && props.title !== ""}>
        <Text
          style={{
            color: palette.mutedForeground,
            fontSize: 12,
            fontWeight: "600",
            paddingLeft: 4,
          }}
        >
          {props.title ?? ""}
        </Text>
      </If>
      <View
        style={{
          borderRadius: 10,
          borderWidth: 1,
          borderColor: palette.border,
          backgroundColor: palette.card,
          overflow: "hidden",
        }}
      >
        {props.children}
      </View>
    </View>
  );
}


/** One compact macOS-style row: optional leading icon, title and description on
 * the left, a control on the right. The `first` row carries no top separator. */
export function SettingsRow(props: {
  first?: boolean;
  icon?: JSX.Element;
  title: string;
  description?: string;
  control?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <View
      style={{
        paddingHorizontal: 14,
        paddingVertical: 11,
        minHeight: 44,
        gap: 8,
        borderTopWidth: props.first === true ? 0 : 1,
        borderTopColor: palette.border,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        {props.icon}
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ color: palette.foreground, fontSize: 13, fontWeight: "500" }}>
            {props.title}
          </Text>
          <If when={props.description !== undefined}>
            <Text style={{ color: palette.mutedForeground, fontSize: 11.5, lineHeight: 16 }}>
              {props.description ?? ""}
            </Text>
          </If>
        </View>
        <If when={props.control !== undefined}>
          <View style={{ flexShrink: 0, alignItems: "flex-end", justifyContent: "center" }}>
            {props.control}
          </View>
        </If>
      </View>
      {props.children}
    </View>
  );
}

/** A row's read-only answer, right-aligned so a long path wraps instead of pushing
 * the row's name off the card. */
export function SettingsValue(props: { testID?: string; value: string; muted?: boolean }) {
  return (
    <Text
      testID={props.testID}
      style={{
        color: props.muted === true ? palette.mutedForeground : palette.foreground,
        fontSize: 12.5,
        lineHeight: 17,
        textAlign: "right",
        maxWidth: 320,
      }}
    >
      {props.value}
    </Text>
  );
}

/** One segment: the pick reaches it as a boolean read where the row is drawn.
 * A component inside `<Each>` keeps its props, so the boolean is threaded
 * rather than closed over, and read inline rather than copied to a local. */
function SegmentOption(props: {
  id: string;
  label: () => string;
  chosen: boolean;
  onPress: () => void;
  testIDPrefix: string;
  large: boolean;
}) {
  return (
    <View
      testID={`${props.testIDPrefix}-${props.id}`}
      accessibilityLabel={props.label()}
      accessibilityState={{ selected: props.chosen }}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: props.chosen ? palette.card : withAlpha(palette.foreground, 0.06) }}
      activeStyle={{ opacity: 0.85, transform: `scale(${SCALE.press})` }}
      style={{
        flex: 1,
        height: props.large ? 44 : 30,
        borderRadius: props.large ? 10 : 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: props.chosen ? palette.card : "transparent",
        borderWidth: 1,
        borderColor: props.chosen ? palette.border : "transparent",
        boxShadow: props.chosen ? [{ x: 0, y: 1, blur: 4, spread: 0, color: withAlpha(palette.shadow, 0.4) }] : undefined,
        transitionProperty: "opacity, transform, background-color, border-color",
        transitionDuration: duration(MOTION.instant),
        transitionTimingFunction: EASE.settle,
        cursor: "pointer",
      }}
    >
      <Text
        style={{
          fontSize: props.large ? 14 : 12.5,
          fontWeight: props.chosen ? "600" : "500",
          color: props.chosen ? palette.foreground : palette.mutedForeground,
          letterSpacing: -0.1,
          numberOfLines: 1,
        }}
      >
        {props.label()}
      </Text>
    </View>
  );
}

/** The sort of control the language and appearance rows use: one track, one
 * segment per option. The track reads as one surface; the picked segment lifts
 * onto the card above it. */
export function SegmentedControl(props: {
  options: ReadonlyArray<{ id: string; label: () => string; chosen: () => boolean; onPress: () => void }>;
  testIDPrefix: string;
  /** Phone-sized touch targets; the desktop and settings controls keep the compact row. */
  large?: boolean;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        padding: 3,
        gap: 2,
        borderRadius: 11,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.muted,
        alignSelf: "stretch",
      }}
    >
      <Each of={props.options} key={(option) => option.id}>
        {(item) => {
          const option = item();
          return (
            <SegmentOption
              id={option.id}
              label={option.label}
              chosen={option.chosen()}
              onPress={option.onPress}
              testIDPrefix={props.testIDPrefix}
              large={props.large === true}
            />
          );
        }}
      </Each>
    </View>
  );
}


/** A compact status indicator: a flat dot and a word, with the test id on the word. */
export function StatusPill(props: { testID: string; label: string; color: string; dot: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View
        style={{
          width: 7,
          height: 7,
          borderRadius: 4,
          backgroundColor: props.dot,
        }}
      />
      <Text testID={props.testID} style={{ color: props.color, fontSize: 12, fontWeight: "500" }}>
        {props.label}
      </Text>
    </View>
  );
}

/** A compact desktop text field with border, focus ring and disabled state. */
export function SettingsField(props: {
  testID: string;
  accessibilityLabel?: string;
  value: string;
  placeholder?: string;
  monospace?: boolean;
  masked?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  onChange: (value: string) => void;
  onSubmit?: () => void;
}) {
  return (
    <View
      focusWithinStyle={focusRing()}
      style={[
        {
          height: 28,
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 10,
          borderRadius: 7,
          borderWidth: 1,
          borderColor: palette.border,
          backgroundColor: palette.muted,
          opacity: props.disabled === true ? 0.5 : 1,
          transitionProperty: "border-color, box-shadow",
          transitionDuration: duration(MOTION.instant),
          transitionTimingFunction: EASE.out,
        },
        props.style,
      ]}
    >
      <Input
        testID={props.testID}
        accessibilityLabel={props.accessibilityLabel ?? props.placeholder}
        value={props.value}
        placeholder={props.placeholder}
        disabled={props.disabled}
        masked={props.masked}
        autoCorrect={false}
        submitBehavior={props.onSubmit !== undefined ? "submit" : undefined}
        onSubmit={props.onSubmit !== undefined ? () => props.onSubmit?.() : undefined}
        style={{
          flex: 1,
          minWidth: 0,
          color: palette.foreground,
          fontSize: 12.5,
          fontFamily: props.monospace === true ? "monospace" : undefined,
          placeholderColor: palette.placeholder,
        }}
        onChange={(event) => props.onChange(event.value)}
      />
    </View>
  );
}

/** A macOS-style sidebar navigation item for the Settings window. */
export function SettingsNavItem(props: {
  testID: string;
  label: string;
  icon: ImageAsset;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      role="tab"
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      hoverStyle={{
        backgroundColor: props.selected ? palette.sidebarRowActive : palette.sidebarRowHover,
      }}
      activeStyle={{ opacity: 0.9, transform: `scale(${SCALE.press})` }}
      focusVisibleStyle={focusRing()}
      style={{
        height: 32,
        flexDirection: "row",
        alignItems: "center",
        gap: 9,
        paddingHorizontal: 10,
        borderRadius: 7,
        backgroundColor: props.selected ? palette.sidebarRowActive : "transparent",
        transitionProperty: "background-color, transform, opacity",
        transitionDuration: duration(MOTION.instant),
        transitionTimingFunction: EASE.settle,
        cursor: "pointer",
      }}
    >
      <Icon
        src={props.icon}
        size={15}
        tint={props.selected ? palette.foreground : palette.iconMuted}
        style={{ flexShrink: 0 }}
      />
      <Text
        style={{
          color: props.selected ? palette.foreground : palette.mutedForeground,
          fontSize: 13,
          fontWeight: props.selected ? "500" : "400",
          flex: 1,
          minWidth: 0,
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

