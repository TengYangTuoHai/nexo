/**
 * Native iOS / iPadOS (Apple HIG / UIKit) presentation primitives.
 *
 * Uses authentic Apple UIKit system colors (`iosTheme`: `#f2f2f7` / `#ffffff`
 * borderless inset-grouped cards in light mode, pure `#000000` / `#1c1c1e` in
 * dark mode, borderless system fills for search bars and segmented controls),
 * native `<NavPage>` headers with SF Symbols, native `pageSheet` modals,
 * restrained `Haptics`, and comfortable iOS touch targets.
 */

import { Keyboard, Scroll, Text, View, keyboardFrame, safeAreaInsets } from "nsh";
import type { HeaderItem, ImageAsset, JSX, SheetDetent, TextStyle, ViewStyle } from "nsh";
import { Button, Dialog, Input, NavPage, Select as BaseSelect } from "nsh/base";
import type { SelectEntry, SelectItem } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import type { HapticImpact, HapticNotification } from "nsh/mobile";
import { ios } from "../../platform";
import { iosTheme, palette } from "../../theme";
import { Icon } from "../../ui";
import checkIcon from "../../../assets/icons/check.svg";
import chevronDownIcon from "../../../assets/icons/chevron-down.svg";
import chevronRightIcon from "../../../assets/icons/chevron-right.svg";
import searchIcon from "../../../assets/icons/search.svg";
import xIcon from "../../../assets/icons/x.svg";

/** Apple UIKit system color roles for iOS / iPadOS. */
export function c() {
  return {
    background: palette.background,
    groupedSurface: iosTheme.groupedBg,
    card: iosTheme.card,
    elevated: iosTheme.elevated,
    fill: iosTheme.fill,
    fillSecondary: iosTheme.fillSecondary,
    border: iosTheme.separator,
    text: iosTheme.label,
    muted: iosTheme.secondaryLabel,
    dim: iosTheme.tertiaryLabel,
    accent: iosTheme.accent,
    accentTint: iosTheme.accentTint,
    working: iosTheme.accent,
    failed: iosTheme.destructive,
    errorSurface: iosTheme.destructiveTint,
    errorForeground: iosTheme.destructive,
    separator: iosTheme.separator,
    segmentThumb: iosTheme.segmentThumb,
  };
}

/** Restrained haptic helpers (safe no-op in headless tests). */
export function hapticSelection(): void {
  if (!ios) return;
  try {
    Haptics.selection();
  } catch {
    // Ignore outside a real haptic engine.
  }
}

export function hapticImpact(style: HapticImpact = "light"): void {
  if (!ios) return;
  try {
    Haptics.impact(style);
  } catch {
    // Ignore outside a real haptic engine.
  }
}

export function hapticNotification(kind: HapticNotification = "success"): void {
  if (!ios) return;
  try {
    Haptics.notification(kind);
  } catch {
    // Ignore outside a real haptic engine.
  }
}

export function IosLabel(props: {
  children?: JSX.Element;
  size?: number;
  tone?: "text" | "muted" | "dim" | "accent" | "failed";
  weight?: number | "400" | "500" | "600" | "700";
  mono?: boolean;
  lines?: number;
  style?: TextStyle;
}) {
  return (
    <Text
      style={{
        numberOfLines: props.lines,
        fontFamily: props.mono ? "ui-monospace" : "system-ui",
        fontSize: props.size ?? 17,
        fontWeight: props.weight ?? 400,
        color: c()[props.tone ?? "text"],
        ...props.style,
      }}
    >
      {props.children}
    </Text>
  );
}

export function IosRow(props: { children?: JSX.Element; style?: ViewStyle }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, ...props.style }}>
      {props.children}
    </View>
  );
}

/** Headless fallback bar button (44x44pt). On real iOS UIKit, `NavPage` draws
 * native `ios.headerLeftItems` / `ios.headerRightItems` with SF Symbols and
 * omits `headerLeft` / `headerRight` views automatically. */
export function IosHeaderButton(props: {
  label: string;
  onPress: () => void;
  icon: ImageAsset;
  tint?: string;
  badge?: number;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label}
      role="button"
      focusable
      disabled={props.disabled}
      onPress={props.onPress}
      activeStyle={{ opacity: 0.4 }}
      style={{
        width: 44,
        height: 44,
        alignItems: "center",
        justifyContent: "center",
        position: "relative",
        opacity: props.disabled ? 0.4 : 1,
      }}
    >
      <Icon src={props.icon} size={20} tint={props.tint ?? c().accent} />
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
            backgroundColor: c().accent,
          }}
        >
          <Text
            style={{
              color: palette.onData,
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
    </View>
  );
}

/** UIKit-style action button: plain accent text, primary filled, tonal, or destructive. */
export function IosButton(props: {
  title: string;
  action: () => void;
  disabled?: boolean;
  primary?: boolean;
  tonal?: boolean;
  danger?: boolean;
  fullWidth?: boolean;
  testID?: string;
}) {
  const bg = () => {
    if (props.primary) return c().accent;
    if (props.tonal) return c().accentTint;
    if (props.danger && props.fullWidth) return c().errorSurface;
    return "transparent";
  };
  const fg = () => {
    if (props.primary) return palette.onData;
    if (props.danger) return c().failed;
    return c().accent;
  };
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.title}
      onPress={() => {
        if (props.primary || props.danger) hapticImpact("light");
        props.action();
      }}
      disabled={props.disabled}
      activeStyle={{ opacity: 0.55 }}
      style={{
        minHeight: 46,
        width: props.fullWidth ? "100%" : undefined,
        paddingHorizontal: props.primary || props.tonal || props.fullWidth ? 18 : 10,
        justifyContent: "center",
        alignItems: "center",
        borderRadius: props.primary || props.tonal || props.fullWidth ? 14 : 10,
        backgroundColor: bg(),
        opacity: props.disabled ? 0.4 : 1,
      }}
    >
      <Text
        style={{
          fontFamily: "system-ui",
          fontSize: 17,
          fontWeight: props.primary || props.tonal || props.fullWidth ? 600 : 400,
          color: fg(),
          numberOfLines: 1,
        }}
      >
        {props.title}
      </Text>
    </Button>
  );
}

/** Grouped inset scrollable form matching UIKit Settings / Mail. */
export function IosForm(props: { children?: JSX.Element; backgroundColor?: string }) {
  const insets = safeAreaInsets();
  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: props.backgroundColor ?? c().groupedSurface }}>
      <Scroll keyboardShouldPersistTaps="always" style={{ flex: 1, minHeight: 0 }}>
        <View
          style={{
            paddingHorizontal: 16,
            paddingTop: 14,
            paddingBottom: Math.max(40, insets().bottom + 24) + keyboardFrame().height * 0,
            gap: 22,
            maxWidth: 640,
            width: "100%",
            alignSelf: "center",
          }}
        >
          {props.children}
        </View>
      </Scroll>
    </View>
  );
}

/** Authentic UIKit `insetGrouped` section: borderless card separated cleanly
 * from `iosTheme.groupedBg` by surface contrast alone. */
export function IosSection(props: {
  title?: string;
  footer?: string;
  action?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <View style={{ gap: 6 }}>
      {props.title !== undefined || props.action !== undefined ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            minHeight: props.action !== undefined ? 32 : 20,
          }}
        >
          {props.title ? (
            <IosLabel size={13} weight={400} tone="muted" style={{ letterSpacing: 0.2 }}>
              {props.title.toUpperCase()}
            </IosLabel>
          ) : (
            <View />
          )}
          {props.action ?? null}
        </View>
      ) : null}
      <View
        style={{
          borderRadius: 12,
          backgroundColor: c().card,
          overflow: "hidden",
        }}
      >
        {props.children}
      </View>
      {props.footer ? (
        <View style={{ paddingHorizontal: 16, paddingTop: 2 }}>
          <IosLabel size={13} tone="muted" lines={4} style={{ lineHeight: 17 }}>
            {props.footer}
          </IosLabel>
        </View>
      ) : null}
    </View>
  );
}

export function IosRule(props?: { inset?: number }) {
  return <View style={{ height: 0.5, backgroundColor: c().separator, marginLeft: props?.inset ?? 16 }} />;
}

export function IosBanner(props: { message: string; tone?: "error" | "info" }) {
  const isError = (props.tone ?? "error") === "error";
  return (
    <View
      style={{
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: 12,
        backgroundColor: isError ? c().errorSurface : c().accentTint,
      }}
    >
      <Text
        style={{
          color: isError ? c().errorForeground : c().accent,
          fontSize: 13,
          lineHeight: 18,
        }}
      >
        {props.message}
      </Text>
    </View>
  );
}

export function IosField(props: {
  title?: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  testID?: string;
  secret?: boolean;
  multiline?: boolean;
  number?: boolean;
  mono?: boolean;
  onSubmit?: () => void;
  onBlur?: () => void;
}) {
  return (
    <IosRow
      style={{
        paddingHorizontal: 16,
        minHeight: props.multiline ? 132 : 46,
        gap: 10,
        alignItems: props.multiline ? "flex-start" : "center",
      }}
    >
      {props.title ? <IosLabel size={17}>{props.title}</IosLabel> : null}
      <Input
        testID={props.testID}
        accessibilityLabel={props.title ?? props.placeholder}
        value={props.value}
        placeholder={props.placeholder}
        onChange={(event) => props.onChange(event.value)}
        onSubmit={() => props.onSubmit?.()}
        onBlur={() => props.onBlur?.()}
        masked={props.secret}
        multiline={props.multiline}
        autoCorrect={false}
        autoCapitalize="none"
        keyboardType={props.number ? "number-pad" : "default"}
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: props.multiline ? 132 : 44,
          paddingVertical: props.multiline ? 12 : 0,
          fontFamily: props.mono || props.multiline ? "ui-monospace" : "system-ui",
          fontSize: props.multiline ? 13 : 17,
          color: c().text,
          placeholderColor: c().dim,
          caretColor: c().accent,
          backgroundColor: "transparent",
          borderWidth: 0,
          textAlign: props.title ? "right" : "left",
        }}
      />
    </IosRow>
  );
}

export function IosInfoRow(props: { title: string; value: string; mono?: boolean }) {
  return (
    <IosRow style={{ minHeight: 46, paddingHorizontal: 16, paddingVertical: 8 }}>
      <IosLabel size={17}>{props.title}</IosLabel>
      <View style={{ flex: 1, alignItems: "flex-end" }}>
        <IosLabel mono={props.mono} size={15} tone="muted" lines={2} style={{ textAlign: "right" }}>
          {props.value}
        </IosLabel>
      </View>
    </IosRow>
  );
}

/** UIKit disclosure row with optional subtitle, leading icon, trailing value, and chevron. */
export function IosLinkRow(props: {
  title: string;
  subtitle?: string;
  value?: string;
  valueTone?: "muted" | "accent" | "failed" | "text";
  leading?: JSX.Element;
  action: () => void;
  disabled?: boolean;
  showChevron?: boolean;
  testID?: string;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.title}
      onPress={props.action}
      disabled={props.disabled}
      activeStyle={{ backgroundColor: c().fill }}
      style={{
        minHeight: props.subtitle ? 58 : 48,
        paddingHorizontal: 16,
        paddingVertical: props.subtitle ? 10 : 8,
        justifyContent: "center",
        opacity: props.disabled ? 0.4 : 1,
      }}
    >
      <IosRow style={{ gap: 12 }}>
        {props.leading ?? null}
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <IosLabel size={17} lines={1}>
            {props.title}
          </IosLabel>
          {props.subtitle ? (
            <IosLabel size={13} tone="muted" lines={1}>
              {props.subtitle}
            </IosLabel>
          ) : null}
        </View>
        {props.value ? (
          <IosLabel
            size={15}
            tone={props.valueTone ?? "muted"}
            lines={2}
            style={{ flexShrink: 1, maxWidth: 150, textAlign: "right" }}
          >
            {props.value}
          </IosLabel>
        ) : null}
        {props.showChevron !== false ? (
          <Icon src={chevronRightIcon} size={14} tint={c().dim} style={{ flexShrink: 0 }} />
        ) : null}
      </IosRow>
    </Button>
  );
}

/** Authentic UIKit inset-grouped selector row backed by `nsh/base`'s `Select`
 * (`presentation="auto"` renders as a native bottom sheet on iOS phones and tablets). */
export function IosSelectRow(props: {
  testID?: string;
  title: string;
  items: ReadonlyArray<SelectItem>;
  value: string | null;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const insets = safeAreaInsets();

  const selectedTitle = (): string => {
    const current = props.value;
    if (current === null) return "";
    return props.items.find((item) => item.value === current)?.title ?? "";
  };

  return (
    <BaseSelect
      testID={props.testID}
      accessibilityLabel={props.title}
      items={[...props.items]}
      value={props.value}
      disabled={props.disabled}
      presentation="auto"
      style={{ width: "100%" }}
      onChange={(event) => {
        if (event.value === null) return;
        if (event.value !== props.value) {
          hapticSelection();
        }
        props.onChange(event.value);
      }}
      backdropStyle={{ backgroundColor: palette.scrim }}
      popupStyle={{
        backgroundColor: c().elevated,
        borderTopLeftRadius: 20,
        borderTopRightRadius: 20,
        paddingTop: 12,
        paddingHorizontal: 16,
        paddingBottom: Math.max(24, insets().bottom + 12),
        maxHeight: "70%",
      }}
      listStyle={{ gap: 2 }}
      itemClass="group flex-row items-center rounded-xl px-4 min-h-12 active:opacity-70 disabled:opacity-40"
      renderItem={(entry: SelectEntry) => (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1, minWidth: 0 }}>
          <Text
            style={{
              flex: 1,
              minWidth: 0,
              fontFamily: "system-ui",
              fontSize: 17,
              color: c().text,
              numberOfLines: 1,
            }}
          >
            {entry.title}
          </Text>
          <View
            class="opacity-0 group-selected:opacity-100"
            style={{ flexShrink: 0, width: 20, alignItems: "flex-end" }}
          >
            <Icon src={checkIcon} size={16} tint={c().accent} />
          </View>
        </View>
      )}
      trigger={
        <View
          testID={props.testID ? `${props.testID}-trigger` : undefined}
          activeStyle={{ backgroundColor: c().fill }}
          disabledStyle={{ opacity: 0.4 }}
          style={{
            width: "100%",
            minHeight: 48,
            paddingHorizontal: 16,
            paddingVertical: 8,
            justifyContent: "center",
          }}
        >
          <IosRow style={{ gap: 8 }}>
            <IosLabel size={17} lines={1} style={{ flex: 1, minWidth: 0 }}>
              {props.title}
            </IosLabel>
            <IosLabel
              size={16}
              tone="muted"
              lines={1}
              style={{ flexShrink: 1, maxWidth: 160, textAlign: "right" }}
            >
              {selectedTitle()}
            </IosLabel>
            <Icon src={chevronDownIcon} size={14} tint={c().dim} style={{ flexShrink: 0 }} />
          </IosRow>
        </View>
      }
    />
  );
}

/** Authentic UIKit `UISegmentedControl` look: borderless system fill track with
 * crisp elevated thumb (`#ffffff` light / `#636366` dark) and selection haptic. */
export function IosSegments<T extends string>(props: {
  options: ReadonlyArray<readonly [string, T]>;
  value: T;
  change: (value: T) => void;
}) {
  return (
    <IosRow style={{ gap: 2, padding: 2, backgroundColor: c().fill, borderRadius: 9 }}>
      <Each of={props.options} key={(option) => option[1]}>
        {(option) => {
          const active = () => option()[1] === props.value;
          return (
            <Button
              accessibilityLabel={option()[0]}
              selected={active()}
              onPress={() => {
                if (!active()) {
                  hapticSelection();
                  props.change(option()[1]);
                }
              }}
              style={{
                flex: 1,
                minHeight: 34,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 7,
                backgroundColor: active() ? c().segmentThumb : "transparent",
              }}
            >
              <IosLabel size={13} weight={active() ? 600 : 500}>
                {option()[0]}
              </IosLabel>
            </Button>
          );
        }}
      </Each>
    </IosRow>
  );
}

/** One row of a chooser: UIKit checkmark in system blue. */
export function IosChoiceRow(props: {
  title: string;
  detail?: string;
  selected?: boolean;
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.title}
      selected={props.selected}
      disabled={props.disabled}
      onPress={() => {
        hapticSelection();
        props.onPress();
      }}
      activeStyle={{ backgroundColor: c().fill }}
      style={{
        minHeight: 48,
        paddingHorizontal: 16,
        paddingVertical: 8,
        justifyContent: "center",
        opacity: props.disabled ? 0.45 : 1,
      }}
    >
      <IosRow>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <IosLabel size={17} tone={props.danger ? "failed" : "text"} lines={1}>
            {props.title}
          </IosLabel>
          {props.detail ? (
            <IosLabel size={13} tone="muted" lines={2}>
              {props.detail}
            </IosLabel>
          ) : null}
        </View>
        {props.selected ? <Icon src={checkIcon} size={16} tint={c().accent} style={{ flexShrink: 0 }} /> : null}
      </IosRow>
    </Button>
  );
}

/** Authentic borderless iOS search field (`UISearchTextField` look: soft system
 * fill pill, no wireframe border, crisp clear button). */
export function IosSearchBar(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  testID?: string;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        height: 40,
        borderRadius: 20,
        paddingLeft: 14,
        paddingRight: props.value.length > 0 ? 0 : 14,
        backgroundColor: c().fill,
      }}
    >
      <Icon src={searchIcon} size={16} tint={c().muted} style={{ flexShrink: 0 }} />
      <Input
        testID={props.testID}
        accessibilityLabel={props.placeholder}
        value={props.value}
        onChange={(event) => props.onChange(event.value)}
        placeholder={props.placeholder}
        autoCorrect={false}
        style={{
          flex: 1,
          height: 40,
          color: c().text,
          placeholderColor: c().muted,
          caretColor: c().accent,
          fontSize: 16,
          backgroundColor: "transparent",
          borderWidth: 0,
          padding: 0,
        }}
      />
      <If when={props.value.length > 0}>
        <Button
          accessibilityLabel={t("sidebar.clearSearch")}
          onPress={() => props.onChange("")}
          activeStyle={{ opacity: 0.4 }}
          style={{ width: 44, height: 40, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
        >
          <Icon src={xIcon} size={15} tint={c().muted} />
        </Button>
      </If>
    </View>
  );
}

/** Calm centered iOS empty state with optional primary or tonal CTA. */
export function IosEmptyState(props: {
  icon?: ImageAsset;
  title: string;
  body: string;
  actionTitle?: string;
  actionPrimary?: boolean;
  onAction?: () => void;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      style={{
        flex: 1,
        minHeight: 0,
        paddingHorizontal: 32,
        justifyContent: "center",
        alignItems: "center",
        gap: 10,
      }}
    >
      {props.icon !== undefined ? (
        <View
          style={{
            width: 56,
            height: 56,
            borderRadius: 16,
            backgroundColor: c().fill,
            alignItems: "center",
            justifyContent: "center",
            marginBottom: 4,
          }}
        >
          <Icon src={props.icon} size={26} tint={c().muted} />
        </View>
      ) : null}
      <Text style={{ color: c().text, fontSize: 20, fontWeight: "600", textAlign: "center", lineHeight: 25 }}>
        {props.title}
      </Text>
      <Text
        style={{
          color: c().muted,
          fontSize: 15,
          textAlign: "center",
          lineHeight: 21,
          maxWidth: 320,
        }}
      >
        {props.body}
      </Text>
      {props.actionTitle !== undefined && props.onAction !== undefined ? (
        <View style={{ marginTop: 8 }}>
          <IosButton
            title={props.actionTitle}
            primary={props.actionPrimary !== false}
            tonal={props.actionPrimary === false}
            action={props.onAction}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Native iOS UIKit `<NavPage>` with iOS 26 shadowless navigation bar, large
 * title support, native SF Symbol bar items, and system swipe back. */
export function IosPage(props: {
  title: string;
  left?: JSX.Element;
  right?: JSX.Element;
  leftSymbol?: string;
  rightSymbol?: string;
  iosLeftItems?: HeaderItem[];
  iosRightItems?: HeaderItem[];
  large?: boolean;
  headerVisible?: boolean;
  backTitle?: string;
  backgroundColor?: string;
  onDismiss?: () => void;
  children?: JSX.Element;
  testID?: string;
}) {
  return (
    <NavPage
      testID={props.testID}
      title={props.title}
      headerVisible={props.headerVisible}
      headerLargeTitle={props.large}
      headerShadowVisible={false}
      headerBackTitle={props.backTitle}
      onDismiss={props.onDismiss}
      headerLeft={props.left}
      headerRight={props.right}
      ios={{
        headerLeftSymbol: props.iosLeftItems && props.iosLeftItems.length > 0 ? undefined : props.leftSymbol,
        headerRightSymbol: props.iosRightItems && props.iosRightItems.length > 0 ? undefined : props.rightSymbol,
        headerLeftItems: props.iosLeftItems && props.iosLeftItems.length > 0 ? props.iosLeftItems : undefined,
        headerRightItems: props.iosRightItems && props.iosRightItems.length > 0 ? props.iosRightItems : undefined,
      }}
      headerStyle={{ color: c().text, tintColor: c().accent }}
      statusBar={{ foreground: "auto" }}
      style={{ flex: 1, minHeight: 0, backgroundColor: props.backgroundColor ?? c().groupedSurface }}
    >
      {props.children}
    </NavPage>
  );
}

/** Native iOS `pageSheet` modal with detents, grabber, and airy iOS 26 header. */
export function IosSheet(props: {
  title: string;
  subtitle?: string;
  left?: JSX.Element | null;
  right?: (close: () => void) => JSX.Element | null;
  close: () => void;
  children?: JSX.Element;
  testID?: string;
  detents?: SheetDetent[];
  defaultDetent?: SheetDetent;
  backgroundColor?: string;
}) {
  return (
    <Dialog
      testID={props.testID}
      presentation="pageSheet"
      detents={props.detents}
      defaultDetent={props.defaultDetent}
      grabber={props.detents !== undefined}
      accessibilityLabel={props.title}
      onCancel={props.close}
      onOpenChange={(event) => {
        if (!event.open) props.close();
        Keyboard.dismiss();
      }}
      style={{ flex: 1, minHeight: 0, backgroundColor: props.backgroundColor ?? c().groupedSurface }}
    >
      <View style={{ flex: 1, minHeight: 0, backgroundColor: props.backgroundColor ?? c().groupedSurface }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 12,
            paddingTop: props.detents !== undefined ? 18 : 12,
            paddingBottom: 10,
            minHeight: 56,
            gap: 6,
          }}
        >
          <View style={{ width: 80, alignItems: "flex-start" }}>{props.left ?? null}</View>
          <View style={{ flex: 1, minWidth: 0, alignItems: "center", gap: 2 }}>
            <Text
              style={{
                numberOfLines: 1,
                textAlign: "center",
                fontFamily: "system-ui",
                fontSize: 17,
                fontWeight: 600,
                color: c().text,
              }}
            >
              {props.title}
            </Text>
            {props.subtitle ? (
              <Text
                style={{
                  numberOfLines: 1,
                  textAlign: "center",
                  fontFamily: "system-ui",
                  fontSize: 12,
                  color: c().muted,
                }}
              >
                {props.subtitle}
              </Text>
            ) : null}
          </View>
          <View style={{ width: 80, alignItems: "flex-end" }}>
            {props.right ? props.right(props.close) : <IosButton title={t("mobile.done")} action={props.close} />}
          </View>
        </View>
        <View style={{ flex: 1, minHeight: 0 }}>{props.children}</View>
      </View>
    </Dialog>
  );
}
