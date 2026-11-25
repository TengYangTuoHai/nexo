/** The settings dialog's own pieces: the buttons, rows, sections and the pickers
 * it draws. Kept beside the dialog rather than beside the app's shared components,
 * because they are the dialog's measure and rhythm, not a library's. */

import { Image, Text, View } from "nsh";
import type { ImageAsset, JSX } from "nsh";
import { Input } from "nsh/base";
import { palette, withAlpha } from "./theme";

/** The dialog's accent action: the one button that does the work, pressing down
 * on press, not on release. */
export function SettingsButton(props: {
  testID: string;
  label: string;
  primary?: boolean;
  enabled: boolean;
  onPress: () => void;
}) {
  const primary = props.primary ?? false;
  return (
    <View
      testID={props.testID}
      onPress={props.enabled ? props.onPress : undefined}
      disabled={!props.enabled}
      accessibilityLabel={props.label}
      activeStyle={{ transform: "scale(0.97)", opacity: 0.92 }}
      hoverStyle={
        props.enabled
          ? {
              backgroundColor: primary ? withAlpha(palette.primary, 0.9) : palette.accent,
              transform: "scale(1.02)",
            }
          : undefined
      }
      style={{
        height: 34,
        paddingHorizontal: 14,
        borderRadius: 11,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: primary ? palette.primary : palette.border,
        backgroundColor: primary ? palette.primary : "transparent",
        boxShadow: primary ? [{ x: 0, y: 3, blur: 8, color: withAlpha(palette.primary, 0.32) }] : undefined,
        opacity: props.enabled ? 1 : 0.45,
        transitionProperty: "opacity, transform, background-color",
        transitionDuration: 130,
        cursor: props.enabled ? "pointer" : "default",
      }}
    >
      <Text
        style={{
          color: primary ? palette.primaryForeground : palette.foreground,
          fontSize: 13,
          fontWeight: primary ? "600" : "500",
          letterSpacing: -0.1,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

/** The dialog's labelled group of rows: a heading over one rounded card. */
export function SettingsSection(props: { testID?: string; title: string; children: JSX.Element }) {
  return (
    <View testID={props.testID} style={{ gap: 10 }}>
      <Text
        style={{
          color: palette.foreground,
          fontSize: 14,
          fontWeight: "700",
          letterSpacing: -0.25,
          paddingHorizontal: 4,
        }}
      >
        {props.title}
      </Text>
      <View
        style={{
          borderRadius: 16,
          borderWidth: 1,
          borderColor: palette.border,
          backgroundColor: palette.card,
          overflow: "hidden",
          boxShadow: [{ x: 0, y: 1, blur: 2, color: withAlpha(palette.shadow, 0.45) }],
        }}
      >
        {props.children}
      </View>
    </View>
  );
}

/** The hero card: the heaviest surface in the dialog, for a brand
 *  or a single large asset. Same card radius, but with more presence. */
export function SettingsHero(props: { testID?: string; children: JSX.Element }) {
  return (
    <View
      testID={props.testID}
      style={{
        borderRadius: 16,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.card,
        overflow: "hidden",
        boxShadow: [
          { x: 0, y: 12, blur: 28, spread: -12, color: withAlpha(palette.shadow, 0.5) },
        ],
      }}
    >
      {props.children}
    </View>
  );
}

/** One row: an icon on the left, a name and what it does beside it, a control on
 * the right. The `first` row carries no separator above it. */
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
        paddingHorizontal: 20,
        paddingVertical: 15,
        gap: 10,
        borderTopWidth: props.first === true ? 0 : 1,
        borderTopColor: palette.border,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        {props.icon}
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={{ color: palette.foreground, fontSize: 13.5, fontWeight: "600", letterSpacing: -0.15 }}>
            {props.title}
          </Text>
          <If when={props.description !== undefined}>
            <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 17 }}>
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
 * the row's name off the sheet. */
export function SettingsValue(props: { testID?: string; value: string; muted?: boolean }) {
  return (
    <Text
      testID={props.testID}
      style={{
        color: props.muted === true ? palette.mutedForeground : palette.foreground,
        fontSize: 12,
        lineHeight: 17,
        textAlign: "right",
        maxWidth: 380,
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
}) {
  return (
    <View
      testID={`${props.testIDPrefix}-${props.id}`}
      accessibilityLabel={props.label()}
      accessibilityState={{ selected: props.chosen }}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: props.chosen ? palette.card : withAlpha(palette.foreground, 0.06) }}
      activeStyle={{ opacity: 0.85, transform: "scale(0.97)" }}
      style={{
        flex: 1,
        height: 30,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: props.chosen ? palette.card : "transparent",
        borderWidth: 1,
        borderColor: props.chosen ? palette.border : "transparent",
        boxShadow: props.chosen ? [{ x: 0, y: 1, blur: 4, spread: 0, color: withAlpha(palette.shadow, 0.4) }] : undefined,
        transitionProperty: "opacity, transform, background-color, border-color",
        transitionDuration: 140,
        cursor: "pointer",
      }}
    >
      <Text
        style={{
          fontSize: 12.5,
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
            />
          );
        }}
      </Each>
    </View>
  );
}

/** The accent that distinguishes a row: a small squircle with a glyph. The picked
 * one (rail) goes solid, the rest carry a tinted glyph. */
export function IconTile(props: { icon: ImageAsset; color: string; size?: number; glyph?: number; active?: boolean; testID?: string }) {
  const size = props.size ?? 24;
  const active = props.active === true;
  return (
    <View
      testID={props.testID}
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: Math.max(6, Math.round(size * 0.32)),
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: active ? props.color : withAlpha(props.color, 0.18),
        borderWidth: active ? 0 : 1,
        borderColor: withAlpha(props.color, 0.28),
      }}
    >
      <Image
        src={props.icon}
        style={{
          width: props.glyph ?? Math.round(size * 0.5),
          height: props.glyph ?? Math.round(size * 0.5),
          tintColor: active ? "#ffffff" : props.color,
        }}
      />
    </View>
  );
}

/** A status: a dot and a word, the test id on the word so a screen reader and a
 * test read the same fact. */
export function StatusPill(props: { testID: string; label: string; color: string; dot: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      <View
        style={{
          width: 7,
          height: 7,
          borderRadius: 4,
          backgroundColor: props.dot,
          boxShadow: [{ x: 0, y: 0, blur: 6, color: withAlpha(props.dot, 0.6) }],
        }}
      />
      <Text testID={props.testID} style={{ color: props.color, fontSize: 12, fontWeight: "500", letterSpacing: -0.1 }}>
        {props.label}
      </Text>
    </View>
  );
}

/** The environment picker pill: the same look for every environment, the picked
 * one filled, hovering the picked one deepens the fill. */
export function EnvironmentChip(props: {
  testID: string;
  label: string;
  chosen: boolean;
  onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.chosen }}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: props.chosen ? withAlpha(palette.foreground, 0.14) : palette.accent }}
      activeStyle={{ opacity: 0.85, transform: "scale(0.97)" }}
      style={{
        height: 28,
        paddingHorizontal: 12,
        borderRadius: 9,
        justifyContent: "center",
        borderWidth: 1,
        borderColor: props.chosen ? withAlpha(palette.foreground, 0.16) : palette.border,
        backgroundColor: props.chosen ? withAlpha(palette.foreground, 0.09) : "transparent",
        transitionProperty: "opacity, transform, background-color",
        transitionDuration: 120,
        cursor: "pointer",
      }}
    >
      <Text style={{ color: props.chosen ? palette.foreground : palette.mutedForeground, fontSize: 12, fontWeight: props.chosen ? "500" : "400", letterSpacing: -0.1 }}>
        {props.label}
      </Text>
    </View>
  );
}

/** A text field with its own measure and focus: the border, the focus ring and
 * the disabled state live here, not at each call site. */
export function SettingsField(props: {
  testID: string;
  value: string;
  placeholder?: string;
  monospace?: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <View
      focusWithinStyle={{
        borderColor: palette.ring,
        boxShadow: [{ x: 0, y: 0, blur: 0, spread: 2, color: withAlpha(palette.ring, 0.22) }],
      }}
      style={{
        height: 38,
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.muted,
        opacity: props.disabled === true ? 0.5 : 1,
        transitionProperty: "border-color, box-shadow",
        transitionDuration: 120,
      }}
    >
      <Input
        testID={props.testID}
        value={props.value}
        placeholder={props.placeholder}
        disabled={props.disabled}
        style={{
          flex: 1,
          minWidth: 0,
          color: palette.foreground,
          fontSize: 13,
          fontFamily: props.monospace === true ? "monospace" : undefined,
          placeholderColor: palette.placeholder,
        }}
        onChange={(event) => props.onChange(event.value)}
      />
    </View>
  );
}

/** One entry of the dialog's left rail: a solid or tinted tile and a word. */
export function RailEntry(props: {
  testID: string;
  label: string;
  icon: ImageAsset;
  hue: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      role="tab"
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: props.selected ? withAlpha(palette.foreground, 0.13) : withAlpha(palette.foreground, 0.05), transform: "translateX(2px)" }}
      activeStyle={{ opacity: 0.85, transform: "scale(0.98)" }}
      style={{
        height: 38,
        flexDirection: "row",
        alignItems: "center",
        gap: 11,
        paddingHorizontal: 10,
        borderRadius: 11,
        backgroundColor: props.selected ? withAlpha(palette.foreground, 0.08) : "transparent",
        borderLeftWidth: 2,
        borderLeftColor: props.selected ? palette.primary : "transparent",
        transitionProperty: "background-color, transform",
        transitionDuration: 140,
        cursor: "pointer",
      }}
    >
      <IconTile icon={props.icon} color={props.hue} size={22} glyph={12} active={props.selected} />
      <Text
        style={{
          color: props.selected ? palette.foreground : palette.mutedForeground,
          fontSize: 13.5,
          fontWeight: props.selected ? "600" : "400",
          letterSpacing: -0.1,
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
