/**
 * Android Material Design 3 primitives.
 *
 * Every control here follows Material 3 rather than iOS HIG: tonal surface
 * containers instead of hairline-bordered inset cards, 64dp left-aligned top
 * app bars with neutral icon actions, native Material ripple feedback, pill
 * buttons and segmented controls, outlined stacked text fields, 28dp-radius
 * modal bottom sheets with a 32x4 drag handle, and 48dp touch targets.
 */

import { Keyboard, Scroll, Text, View, safeAreaInsets, signal } from "nsh";
import type { ImageAsset, JSX, SheetDetent, TextStyle, ViewStyle } from "nsh";
import { Button, Input, NavPage, Select as BaseSelect, Sheet as BottomSheet } from "nsh/base";
import type { SelectEntry, SelectItem } from "nsh/base";
import { t } from "nsh/i18n";
import { m3, palette, withAlpha } from "../../theme";
import { Icon } from "../../ui";
import arrowLeftIcon from "../../../assets/icons/arrow-left.svg";
import checkIcon from "../../../assets/icons/check.svg";
import chevronDownIcon from "../../../assets/icons/chevron-down.svg";
import searchIcon from "../../../assets/icons/search.svg";
import xIcon from "../../../assets/icons/x.svg";

/** Material 3 Expanded window width threshold (dp) where two-pane adaptive
 * list-detail layout activates (landscape tablets / wide screens). Compact and
 * medium widths (< 840dp, including phones and portrait tablets) use the
 * single-pane stack layout. */
export const TABLET_MIN_WIDTH = 840;

export function m3Ripple(borderless = false) {
  return { color: m3.ripple, borderless };
}

/** 64dp Material 3 Top App Bar over the status-bar safe area. */
export function M3TopAppBar(props: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  leading?: JSX.Element;
  actions?: JSX.Element;
  surfaceColor?: string;
  divider?: boolean;
  includeSafeArea?: boolean;
  testID?: string;
}) {
  const hasLeading = () => props.leading !== undefined || props.onBack !== undefined;
  return (
    <View
      style={{
        paddingTop: props.includeSafeArea === false ? 0 : "env(safe-area-inset-top)",
        backgroundColor: props.surfaceColor ?? m3.surface,
        borderBottomWidth: props.divider ? 1 : 0,
        borderBottomColor: m3.outlineVariant,
      }}
    >
      <View
        testID={props.testID}
        style={{
          height: 64,
          flexDirection: "row",
          alignItems: "center",
          paddingLeft: hasLeading() ? 4 : 16,
          paddingRight: 4,
          gap: 4,
        }}
      >
        {props.leading !== undefined ? (
          <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}>
            {props.leading}
          </View>
        ) : props.onBack !== undefined ? (
          <M3IconButton
            testID="page-back"
            label={props.backLabel ?? t("mobile.back")}
            icon={arrowLeftIcon}
            onPress={props.onBack}
          />
        ) : null}

        <View style={{ flex: 1, minWidth: 0, justifyContent: "center", paddingRight: 4 }}>
          <Text
            testID="page-title"
            style={{
              color: m3.onSurface,
              fontSize: props.subtitle ? 18 : 22,
              fontWeight: "500",
              lineHeight: props.subtitle ? 22 : 28,
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {props.title}
          </Text>
          {props.subtitle !== undefined && props.subtitle !== "" ? (
            <Text
              style={{
                color: m3.onSurfaceVariant,
                fontSize: 13,
                lineHeight: 16,
                numberOfLines: 1,
                textOverflow: "ellipsis",
              }}
            >
              {props.subtitle}
            </Text>
          ) : null}
        </View>

        {props.actions !== undefined ? (
          <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}>
            {props.actions}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** A full Material 3 stack page with safe-area top app bar and predictive back. */
export function M3Page(props: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  onDismiss?: () => void;
  leading?: JSX.Element;
  actions?: JSX.Element;
  divider?: boolean;
  surfaceColor?: string;
  testID?: string;
  children?: JSX.Element;
}) {
  return (
    <NavPage
      testID={props.testID}
      title={props.title}
      headerVisible={false}
      onDismiss={props.onDismiss}
      statusBar={{ foreground: "auto" }}
      style={{ flex: 1, minHeight: 0, backgroundColor: props.surfaceColor ?? m3.surface }}
    >
      <M3TopAppBar
        testID={props.testID ? `${props.testID}-header` : undefined}
        title={props.title}
        subtitle={props.subtitle}
        onBack={props.onBack}
        leading={props.leading}
        actions={props.actions}
        divider={props.divider}
        surfaceColor={props.surfaceColor}
      />
      <View style={{ flex: 1, minHeight: 0 }}>{props.children}</View>
    </NavPage>
  );
}

/** 48x48dp Material 3 icon button with circular ripple and optional badge. */
export function M3IconButton(props: {
  label: string;
  icon: ImageAsset;
  onPress: () => void;
  tint?: string;
  tonal?: boolean;
  selected?: boolean;
  badge?: number;
  disabled?: boolean;
  compact?: boolean;
  size?: number;
  testID?: string;
}) {
  const iconColor = () => {
    if (props.tint !== undefined) return props.tint;
    if (props.selected) return m3.onSecondaryContainer;
    if (props.tonal) return m3.onPrimaryContainer;
    return m3.onSurfaceVariant;
  };
  const fill = () => {
    if (props.selected) return m3.secondaryContainer;
    if (props.tonal) return m3.primaryContainer;
    return "transparent";
  };
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      android={{ ripple: m3Ripple(fill() === "transparent") }}
      selected={props.selected}
      style={{
        width: props.compact ? 40 : 48,
        height: 48,
        alignItems: "center",
        justifyContent: "center",
        position: "relative",
        opacity: props.disabled ? 0.38 : 1,
      }}
    >
      <View
        style={{
          width: 40,
          height: 40,
          borderRadius: 20,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: fill(),
        }}
      >
        <Icon src={props.icon} size={props.size ?? 22} tint={iconColor()} />
      </View>
      {props.badge !== undefined && props.badge > 0 ? (
        <View
          style={{
            position: "absolute",
            top: 6,
            right: 5,
            minWidth: 16,
            height: 16,
            paddingHorizontal: 4,
            borderRadius: 8,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: m3.error,
          }}
        >
          <Text
            style={{
              color: m3.onError,
              fontSize: 10,
              fontWeight: "700",
              fontVariant: ["tabular-nums"],
              lineHeight: 12,
            }}
          >
            {`${props.badge}`}
          </Text>
        </View>
      ) : null}
    </Button>
  );
}

/** 56x56dp Material 3 Floating Action Button (rounded 16dp, primaryContainer). */
export function M3Fab(props: {
  label: string;
  icon: ImageAsset;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
  style?: ViewStyle;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      android={{ elevation: 6, ripple: m3Ripple(false) }}
      style={{
        width: 56,
        height: 56,
        borderRadius: 16,
        backgroundColor: m3.primaryContainer,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        opacity: props.disabled ? 0.45 : 1,
        ...props.style,
      }}
    >
      <Icon src={props.icon} size={24} tint={m3.onPrimaryContainer} />
    </Button>
  );
}

export type M3ButtonVariant = "filled" | "tonal" | "outlined" | "text" | "danger";

/** Material 3 full-pill button (40-44dp height, rounded-full, ripple). */
export function M3Button(props: {
  title: string;
  onPress: () => void;
  variant?: M3ButtonVariant;
  icon?: ImageAsset;
  disabled?: boolean;
  fullWidth?: boolean;
  compact?: boolean;
  testID?: string;
  style?: ViewStyle;
}) {
  const variant = () => props.variant ?? "filled";
  const backgroundColor = () => {
    switch (variant()) {
      case "filled":
        return m3.primary;
      case "tonal":
        return m3.secondaryContainer;
      case "danger":
        return m3.errorContainer;
      case "outlined":
      case "text":
        return "transparent";
    }
  };
  const foregroundColor = () => {
    switch (variant()) {
      case "filled":
        return m3.onPrimary;
      case "tonal":
        return m3.onSecondaryContainer;
      case "danger":
        return m3.onErrorContainer;
      case "outlined":
      case "text":
        return m3.primary;
    }
  };
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.title}
      disabled={props.disabled}
      onPress={props.onPress}
      android={{ ripple: m3Ripple(false) }}
      style={{
        minHeight: props.compact ? 40 : 44,
        paddingHorizontal: variant() === "text" ? 12 : 20,
        borderRadius: 999,
        borderWidth: variant() === "outlined" ? 1 : 0,
        borderColor: variant() === "outlined" ? m3.outline : "transparent",
        backgroundColor: backgroundColor(),
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        overflow: "hidden",
        width: props.fullWidth ? "100%" : undefined,
        opacity: props.disabled ? 0.38 : 1,
        ...props.style,
      }}
    >
      {props.icon !== undefined ? <Icon src={props.icon} size={18} tint={foregroundColor()} /> : null}
      <Text
        style={{
          color: foregroundColor(),
          fontSize: 14,
          fontWeight: "600",
          letterSpacing: 0.1,
          numberOfLines: 1,
        }}
      >
        {props.title}
      </Text>
    </Button>
  );
}

/** Centered Material 3 scrollable form/settings body (capped at 680dp on tablets). */
export function M3ScrollForm(props: { children?: JSX.Element; bottomInset?: number }) {
  const insets = safeAreaInsets();
  return (
    <Scroll keyboardShouldPersistTaps="handled" style={{ flex: 1, minHeight: 0 }}>
      <View
        style={{
          paddingHorizontal: 16,
          paddingTop: 8,
          paddingBottom: Math.max(32, insets().bottom + (props.bottomInset ?? 24)),
          gap: 20,
          maxWidth: 680,
          width: "100%",
          alignSelf: "center",
        }}
      >
        {props.children}
      </View>
    </Scroll>
  );
}

/** Material 3 tonal grouped section with primary-colored section label. */
export function M3Section(props: {
  title?: string;
  action?: JSX.Element;
  footer?: string;
  surface?: "low" | "container" | "high";
  children?: JSX.Element;
}) {
  const surfaceColor = () => {
    switch (props.surface) {
      case "container":
        return m3.surfaceContainer;
      case "high":
        return m3.surfaceContainerHigh;
      default:
        return m3.surfaceContainerLow;
    }
  };
  return (
    <View style={{ gap: 8 }}>
      {props.title || props.action ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingLeft: 12,
            paddingRight: 4,
            minHeight: 28,
          }}
        >
          {props.title ? (
            <Text
              style={{
                color: m3.primary,
                fontSize: 14,
                fontWeight: "600",
                letterSpacing: 0.1,
              }}
            >
              {props.title}
            </Text>
          ) : (
            <View />
          )}
          {props.action ?? null}
        </View>
      ) : null}
      <View
        style={{
          borderRadius: 20,
          backgroundColor: surfaceColor(),
          overflow: "hidden",
        }}
      >
        {props.children}
      </View>
      {props.footer ? (
        <View style={{ paddingHorizontal: 12 }}>
          <Text style={{ color: m3.onSurfaceVariant, fontSize: 12, lineHeight: 18 }}>
            {props.footer}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export function M3Divider(props: { inset?: number }) {
  return (
    <View
      style={{
        height: 1,
        backgroundColor: m3.outlineVariant,
        marginLeft: props.inset ?? 16,
        marginRight: props.inset ? 0 : 16,
        opacity: 0.5,
      }}
    />
  );
}

/** Material 3 ListItem (56dp+ touch target, ripple, no iOS trailing chevron). */
export function M3ListItem(props: {
  headline: string;
  supportingText?: string;
  supportingLines?: number;
  leading?: JSX.Element;
  trailing?: JSX.Element;
  onPress?: () => void;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
  monoSupporting?: boolean;
  testID?: string;
  style?: ViewStyle;
}) {
  const content = (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 16,
        minHeight: props.supportingText ? 64 : 56,
        paddingHorizontal: 16,
        paddingVertical: 10,
        backgroundColor: props.selected ? m3.secondaryContainer : "transparent",
        opacity: props.disabled ? 0.38 : 1,
        ...props.style,
      }}
    >
      {props.leading !== undefined ? (
        <View style={{ flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
          {props.leading}
        </View>
      ) : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text
          style={{
            color: props.danger
              ? m3.error
              : props.selected
                ? m3.onSecondaryContainer
                : m3.onSurface,
            fontSize: 16,
            fontWeight: props.selected ? "600" : "400",
            lineHeight: 22,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.headline}
        </Text>
        {props.supportingText ? (
          <Text
            style={{
              color: props.selected ? m3.onSecondaryContainer : m3.onSurfaceVariant,
              fontSize: 13,
              lineHeight: 18,
              fontFamily: props.monoSupporting ? "ui-monospace" : undefined,
              numberOfLines: props.supportingLines ?? 2,
              textOverflow: "ellipsis",
            }}
          >
            {props.supportingText}
          </Text>
        ) : null}
      </View>
      {props.trailing !== undefined ? (
        <View style={{ flexShrink: 0, alignItems: "flex-end", justifyContent: "center" }}>
          {props.trailing}
        </View>
      ) : null}
    </View>
  );

  if (props.onPress === undefined) {
    return <View testID={props.testID}>{content}</View>;
  }

  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.headline}
      selected={props.selected}
      disabled={props.disabled}
      onPress={props.onPress}
      android={{ ripple: m3Ripple(false) }}
      style={{ width: "100%", overflow: "hidden" }}
    >
      {content}
    </Button>
  );
}

/** Material 3 selectable list row with radio/check indicator. */
export function M3ChoiceItem(props: {
  headline: string;
  supportingText?: string;
  supportingLines?: number;
  leading?: JSX.Element;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <M3ListItem
      testID={props.testID}
      headline={props.headline}
      supportingText={props.supportingText}
      supportingLines={props.supportingLines}
      leading={props.leading}
      selected={props.selected}
      danger={props.danger}
      disabled={props.disabled}
      onPress={props.onPress}
      trailing={
        props.selected ? (
          <Icon src={checkIcon} size={20} tint={m3.primary} />
        ) : undefined
      }
    />
  );
}

/** Material 3 list row backed by native `Select` (`presentation="auto"` opens a bottom sheet on Android). */
export function M3SelectRow(props: {
  testID?: string;
  headline: string;
  supportingText?: string;
  items: ReadonlyArray<SelectItem>;
  value: string | null;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const insets = safeAreaInsets();

  const selectedTitle = (): string | null => {
    const value = props.value;
    if (value === null) return null;
    const found = props.items.find((item) => item.value === value);
    return found ? found.title : null;
  };

  return (
    <BaseSelect
      testID={props.testID}
      accessibilityLabel={props.headline}
      presentation="auto"
      items={[...props.items]}
      value={props.value}
      disabled={props.disabled}
      style={{ width: "100%" }}
      onChange={(event) => {
        if (event.value !== null) props.onChange(event.value);
      }}
      backdropStyle={{ backgroundColor: palette.scrim }}
      popupStyle={{
        backgroundColor: m3.surfaceContainerLow,
        borderTopLeftRadius: 28,
        borderTopRightRadius: 28,
        paddingTop: 14,
        paddingHorizontal: 12,
        paddingBottom: Math.max(24, insets().bottom + 12),
        maxHeight: "70%",
      }}
      listStyle={{ gap: 4 }}
      itemClass="group flex-row items-center rounded-2xl px-4 min-h-14 selected:bg-m3-secondary-container disabled:opacity-40"
      renderItem={(entry: SelectEntry) => (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1, minWidth: 0 }}>
          <Text
            class="group-selected:font-semibold"
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 16,
              lineHeight: 22,
              color: m3.onSurface,
              numberOfLines: 1,
            }}
          >
            {entry.title}
          </Text>
          <View
            class="opacity-0 group-selected:opacity-100"
            style={{ flexShrink: 0, width: 22, alignItems: "flex-end" }}
          >
            <Icon src={checkIcon} size={20} tint={m3.primary} />
          </View>
        </View>
      )}
      trigger={
        <View
          testID={props.testID ? `${props.testID}-trigger` : undefined}
          android={{ ripple: m3Ripple(false) }}
          disabledStyle={{ opacity: 0.38 }}
          style={{
            minHeight: props.supportingText ? 64 : 56,
            paddingHorizontal: 16,
            paddingVertical: 10,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            width: "100%",
            overflow: "hidden",
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text
              style={{
                color: m3.onSurface,
                fontSize: 16,
                lineHeight: 22,
                numberOfLines: 1,
                textOverflow: "ellipsis",
              }}
            >
              {props.headline}
            </Text>
            {props.supportingText ? (
              <Text
                style={{
                  color: m3.onSurfaceVariant,
                  fontSize: 13,
                  lineHeight: 18,
                  numberOfLines: 2,
                  textOverflow: "ellipsis",
                }}
              >
                {props.supportingText}
              </Text>
            ) : null}
          </View>
          <View
            style={{
              flexShrink: 0,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Text
              style={{
                color: m3.onSurfaceVariant,
                fontSize: 14,
                fontWeight: "500",
                maxWidth: 140,
                numberOfLines: 1,
                textAlign: "right",
              }}
            >
              {selectedTitle() ?? ""}
            </Text>
            <Icon src={chevronDownIcon} size={18} tint={m3.onSurfaceVariant} style={{ flexShrink: 0 }} />
          </View>
        </View>
      }
    />
  );
}

/** Material 3 key-value read-only row inside a card. */
export function M3InfoRow(props: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <View
      style={{
        minHeight: 52,
        paddingHorizontal: 16,
        paddingVertical: 10,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
      }}
    >
      <Text style={{ color: m3.onSurfaceVariant, fontSize: 14, flexShrink: 0 }}>
        {props.label}
      </Text>
      <Text
        style={{
          color: m3.onSurface,
          fontSize: 14,
          fontFamily: props.mono ? "ui-monospace" : undefined,
          flex: 1,
          textAlign: "right",
          numberOfLines: 2,
          textOverflow: "ellipsis",
        }}
      >
        {props.value}
      </Text>
    </View>
  );
}

/** Material 3 Outlined TextField: stacked label, 12dp outline, left-aligned text. */
export function M3TextField(props: {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  supportingText?: string;
  errorText?: string | null;
  secret?: boolean;
  multiline?: boolean;
  number?: boolean;
  mono?: boolean;
  onSubmit?: () => void;
  onBlur?: () => void;
  testID?: string;
  style?: ViewStyle;
}) {
  const focused = signal(false);
  const hasError = () => props.errorText !== undefined && props.errorText !== null && props.errorText !== "";
  return (
    <View style={{ gap: 6, ...props.style }}>
      <Text
        style={{
          color: hasError() ? m3.error : focused() ? m3.primary : m3.onSurfaceVariant,
          fontSize: 12,
          fontWeight: "500",
          paddingLeft: 4,
        }}
      >
        {props.label}
      </Text>
      <View
        style={{
          minHeight: props.multiline ? 128 : 52,
          borderRadius: 12,
          borderWidth: focused() ? 2 : 1,
          borderColor: hasError() ? m3.error : focused() ? m3.primary : m3.outline,
          backgroundColor: m3.surfaceContainerLowest,
          paddingHorizontal: 14,
          justifyContent: props.multiline ? "flex-start" : "center",
        }}
      >
        <Input
          testID={props.testID}
          accessibilityLabel={props.label}
          value={props.value}
          placeholder={props.placeholder ?? ""}
          onChange={(event) => props.onChange(event.value)}
          onSubmit={() => props.onSubmit?.()}
          onFocus={() => focused.set(true)}
          onBlur={() => {
            focused.set(false);
            props.onBlur?.();
          }}
          masked={props.secret}
          multiline={props.multiline}
          autoCorrect={false}
          autoCapitalize="none"
          keyboardType={props.number ? "number-pad" : "default"}
          style={{
            width: "100%",
            minHeight: props.multiline ? 120 : 48,
            paddingVertical: props.multiline ? 12 : 0,
            fontFamily: props.mono || props.multiline ? "ui-monospace" : undefined,
            fontSize: props.multiline ? 13 : 16,
            color: m3.onSurface,
            placeholderColor: withAlpha(m3.onSurfaceVariant, 0.7),
            caretColor: m3.primary,
            backgroundColor: "transparent",
            borderWidth: 0,
            textAlign: "left",
          }}
        />
      </View>
      {hasError() ? (
        <Text style={{ color: m3.error, fontSize: 12, paddingLeft: 4 }}>{props.errorText ?? ""}</Text>
      ) : props.supportingText ? (
        <Text style={{ color: m3.onSurfaceVariant, fontSize: 12, lineHeight: 16, paddingLeft: 4 }}>
          {props.supportingText}
        </Text>
      ) : null}
    </View>
  );
}

/** Material 3 Connected Segmented Button (pill outline, secondaryContainer fill + check). */
export function M3SegmentedButton<T extends string>(props: {
  options: ReadonlyArray<readonly [string, T]>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        height: 42,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: m3.outline,
        overflow: "hidden",
      }}
    >
      <Each of={props.options} key={(option) => option[1]}>
        {(option, index) => {
          const selected = () => option()[1] === props.value;
          return (
            <View style={{ flex: 1, flexDirection: "row" }}>
              {index() > 0 ? <View style={{ width: 1, backgroundColor: m3.outline }} /> : null}
              <Button
                accessibilityLabel={option()[0]}
                selected={selected()}
                onPress={() => props.onChange(option()[1])}
                android={{ ripple: m3Ripple(false) }}
                style={{
                  flex: 1,
                  height: 40,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  paddingHorizontal: 8,
                  backgroundColor: selected() ? m3.secondaryContainer : "transparent",
                }}
              >
                {selected() ? (
                  <Icon src={checkIcon} size={15} tint={m3.onSecondaryContainer} />
                ) : null}
                <Text
                  style={{
                    color: selected() ? m3.onSecondaryContainer : m3.onSurface,
                    fontSize: 13,
                    fontWeight: selected() ? "600" : "500",
                    numberOfLines: 1,
                  }}
                >
                  {option()[0]}
                </Text>
              </Button>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

/** Material 3 Filter Chip (36dp visual chip inside a 48dp touch target, 8dp radius). */
export function M3FilterChip(props: {
  label: string;
  selected: boolean;
  onPress: () => void;
  icon?: JSX.Element;
  trailing?: JSX.Element;
  testID?: string;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      selected={props.selected}
      onPress={props.onPress}
      android={{ ripple: m3Ripple(false) }}
      style={{
        height: 48,
        minWidth: 48,
        paddingHorizontal: 0,
        borderRadius: 8,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
      }}
    >
      <View
        style={{
          height: 36,
          paddingHorizontal: 12,
          borderRadius: 8,
          borderWidth: props.selected ? 0 : 1,
          borderColor: m3.outlineVariant,
          backgroundColor: props.selected ? m3.secondaryContainer : "transparent",
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
        }}
      >
        {props.icon !== undefined ? (
          props.icon
        ) : props.selected ? (
          <Icon src={checkIcon} size={15} tint={m3.onSecondaryContainer} />
        ) : null}
        <Text
          style={{
            color: props.selected ? m3.onSecondaryContainer : m3.onSurfaceVariant,
            fontSize: 13,
            fontWeight: props.selected ? "600" : "500",
            numberOfLines: 1,
          }}
        >
          {props.label}
        </Text>
        {props.trailing ?? null}
      </View>
    </Button>
  );
}

/** Material 3 Pill Search Bar (48dp height, surfaceContainerHigh, leading icon, clear button). */
export function M3SearchBar(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  autoFocus?: boolean;
  testID?: string;
  style?: ViewStyle;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        height: 48,
        borderRadius: 999,
        paddingLeft: 16,
        paddingRight: 8,
        backgroundColor: m3.surfaceContainerHigh,
        ...props.style,
      }}
    >
      <Icon src={searchIcon} size={20} tint={m3.onSurfaceVariant} style={{ flexShrink: 0 }} />
      <Input
        testID={props.testID}
        accessibilityLabel={props.placeholder}
        value={props.value}
        onChange={(event) => props.onChange(event.value)}
        placeholder={props.placeholder}
        autoCorrect={false}
        autoFocus={props.autoFocus}
        style={{
          flex: 1,
          minWidth: 0,
          height: 44,
          color: m3.onSurface,
          placeholderColor: m3.onSurfaceVariant,
          caretColor: m3.primary,
          fontSize: 16,
          backgroundColor: "transparent",
          borderWidth: 0,
          padding: 0,
        }}
      />
      {props.value.length > 0 ? (
        <M3IconButton
          label={t("sidebar.clearSearch")}
          icon={xIcon}
          size={18}
          onPress={() => props.onChange("")}
        />
      ) : null}
    </View>
  );
}

/** Material 3 tonal inline banner for errors or status callouts. */
export function M3Banner(props: {
  message: string;
  tone?: "error" | "info";
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
}) {
  const isError = () => (props.tone ?? "error") === "error";
  return (
    <View
      testID={props.testID}
      style={{
        borderRadius: 16,
        backgroundColor: isError() ? m3.errorContainer : m3.secondaryContainer,
        paddingLeft: 16,
        paddingRight: props.actionLabel ? 8 : 16,
        paddingVertical: 10,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      }}
    >
      <Text
        style={{
          flex: 1,
          minWidth: 0,
          color: isError() ? m3.onErrorContainer : m3.onSecondaryContainer,
          fontSize: 13,
          lineHeight: 18,
          numberOfLines: 3,
        }}
      >
        {props.message}
      </Text>
      {props.actionLabel && props.onAction ? (
        <Button
          accessibilityLabel={props.actionLabel}
          onPress={props.onAction}
          android={{ ripple: m3Ripple(false) }}
          style={{
            minHeight: 36,
            paddingHorizontal: 12,
            borderRadius: 999,
            justifyContent: "center",
            alignItems: "center",
            overflow: "hidden",
          }}
        >
          <Text
            style={{
              color: isError() ? m3.onErrorContainer : m3.onSecondaryContainer,
              fontSize: 13,
              fontWeight: "600",
            }}
          >
            {props.actionLabel}
          </Text>
        </Button>
      ) : null}
    </View>
  );
}

/** Material 3 Empty State: tonal icon badge, headline, supporting copy, optional CTA. */
export function M3EmptyState(props: {
  icon?: ImageAsset;
  title: string;
  body?: string;
  actionTitle?: string;
  actionVariant?: M3ButtonVariant;
  onAction?: () => void;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 32,
        paddingVertical: 40,
        gap: 12,
      }}
    >
      {props.icon !== undefined ? (
        <View
          style={{
            width: 64,
            height: 64,
            borderRadius: 20,
            backgroundColor: m3.surfaceContainerHigh,
            alignItems: "center",
            justifyContent: "center",
            marginBottom: 4,
          }}
        >
          <Icon src={props.icon} size={28} tint={m3.onSurfaceVariant} />
        </View>
      ) : null}
      <Text
        style={{
          color: m3.onSurface,
          fontSize: 20,
          fontWeight: "500",
          textAlign: "center",
          lineHeight: 26,
        }}
      >
        {props.title}
      </Text>
      {props.body ? (
        <Text
          style={{
            color: m3.onSurfaceVariant,
            fontSize: 14,
            textAlign: "center",
            lineHeight: 20,
            maxWidth: 320,
          }}
        >
          {props.body}
        </Text>
      ) : null}
      {props.actionTitle && props.onAction ? (
        <View style={{ marginTop: 8 }}>
          <M3Button
            title={props.actionTitle}
            variant={props.actionVariant ?? "filled"}
            onPress={props.onAction}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Material 3 Modal Bottom Sheet (28dp top radius, 32x4 drag handle, left-aligned title). */
export function M3Sheet(props: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  trailing?: (close: () => void) => JSX.Element | null;
  close: () => void;
  bindClose?: (close: () => void) => void;
  detents?: SheetDetent[];
  detent?: SheetDetent | null;
  defaultDetent?: SheetDetent;
  onDetentChange?: (event: { detent: SheetDetent }) => void;
  maxContentWidth?: number;
  footer?: JSX.Element;
  testID?: string;
  children?: JSX.Element;
}) {
  const open = signal(true);
  const requestClose = () => open.set(false);
  props.bindClose?.(requestClose);

  return (
    <BottomSheet
      open={open()}
      detents={props.detents}
      detent={props.detent}
      defaultDetent={props.defaultDetent}
      onDetentChange={props.onDetentChange}
      grabber={props.detents !== undefined}
      grabberStyle={{
        alignSelf: "center",
        width: 32,
        height: 4,
        borderRadius: 2,
        marginTop: 12,
        marginBottom: 4,
        backgroundColor: withAlpha(m3.onSurfaceVariant, 0.4),
      }}
      closeOnSwipe
      closeOnBackdropPress
      onCancel={() => Keyboard.dismiss()}
      onOpenChange={(event) => {
        if (event.open) return;
        if (event.reason === "cancel" && props.onBack !== undefined) {
          props.onBack();
          return;
        }
        open.set(false);
      }}
      onClose={() => {
        if (!open()) props.close();
      }}
      popupStyle={{
        minHeight: 0,
        backgroundColor: m3.surfaceContainerLow,
        borderTopLeftRadius: 28,
        borderTopRightRadius: 28,
        overflow: "hidden",
      }}
      backdropStyle={{ backgroundColor: palette.scrim }}
      footer={props.footer}
      accessibilityLabel={props.title}
    >
      <View testID={props.testID} style={{ flex: 1, minHeight: 0 }}>
        <View
          style={{
            height: 56,
            flexDirection: "row",
            alignItems: "center",
            paddingLeft: props.onBack !== undefined ? 4 : 20,
            paddingRight: 8,
            gap: 4,
            width: "100%",
            maxWidth: props.maxContentWidth,
            alignSelf: "center",
          }}
        >
          {props.onBack !== undefined ? (
            <M3IconButton
              testID="sheet-back"
              label={t("mobile.back")}
              icon={arrowLeftIcon}
              onPress={props.onBack}
            />
          ) : null}
          <View style={{ flex: 1, minWidth: 0, justifyContent: "center" }}>
            <Text
              style={{
                color: m3.onSurface,
                fontSize: props.subtitle ? 18 : 20,
                fontWeight: "500",
                lineHeight: props.subtitle ? 22 : 28,
                numberOfLines: 1,
                textOverflow: "ellipsis",
              }}
            >
              {props.title}
            </Text>
            {props.subtitle !== undefined && props.subtitle !== "" ? (
              <Text
                style={{
                  color: m3.onSurfaceVariant,
                  fontSize: 13,
                  lineHeight: 16,
                  numberOfLines: 1,
                  textOverflow: "ellipsis",
                }}
              >
                {props.subtitle}
              </Text>
            ) : null}
          </View>
          {props.trailing !== undefined ? (
            props.trailing(requestClose)
          ) : (
            <M3IconButton
              testID="sheet-close"
              label={t("common.close")}
              icon={xIcon}
              size={20}
              onPress={requestClose}
            />
          )}
        </View>
        <View
          style={{
            flex: 1,
            minHeight: 0,
            width: "100%",
            maxWidth: props.maxContentWidth,
            alignSelf: "center",
          }}
        >
          {props.children}
        </View>
      </View>
    </BottomSheet>
  );
}

/** Shared monospace / muted text styles for Android screens. */
export function M3Text(props: {
  children?: JSX.Element;
  size?: number;
  weight?: "400" | "500" | "600" | "700";
  color?: string;
  mono?: boolean;
  lines?: number;
  style?: TextStyle;
}) {
  return (
    <Text
      style={{
        fontSize: props.size ?? 14,
        fontWeight: props.weight ?? "400",
        color: props.color ?? m3.onSurface,
        fontFamily: props.mono ? "ui-monospace" : undefined,
        numberOfLines: props.lines,
        ...props.style,
      }}
    >
      {props.children}
    </Text>
  );
}
