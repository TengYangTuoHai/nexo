/**
 * The phone's own pieces: the native look the app is held to on iOS and Android.
 *
 * The design follows the system's grouped lists and sheets — a page with the
 * system header, sections on a card, a form that scrolls above the keyboard — so
 * the app feels like an app on the device rather than a window that happens to be
 * narrow. Colours come from the same theme tokens the desktop reads, so both
 * appearances stay one palette.
 */

import { Keyboard, View, Text, Scroll, safeAreaInsets, signal, keyboardFrame } from "nsh";
import type { HeaderItem, ImageAsset, JSX, SheetDetent, TextStyle, ViewStyle } from "nsh";
import { Button, Input, NavPage, Dialog, NavStack, Sheet as BottomSheet, createNavStack } from "nsh/base";
import { t } from "nsh/i18n";
import { ios } from "../platform";
import { palette } from "../theme";
import { Icon } from "../ui";
import arrowLeftIcon from "../../assets/icons/arrow-left.svg";
import checkIcon from "../../assets/icons/check.svg";

/** The roles the phone draws with, named once. */
export function c() {
  return {
    background: palette.background,
    card: palette.card,
    border: palette.border,
    text: palette.foreground,
    muted: palette.mutedForeground,
    dim: palette.secondaryLabel,
    accent: palette.updateForeground,
    working: palette.updateForeground,
    failed: palette.error,
    separator: palette.border,
  };
}

export function Label(props: {
  children?: JSX.Element;
  size?: number;
  tone?: "text" | "muted" | "dim" | "accent" | "failed";
  weight?: number;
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

export function Row(props: { children?: JSX.Element; style?: ViewStyle }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, ...props.style }}>
      {props.children}
    </View>
  );
}

/** A header button: iOS draws its system symbol over this press target, while
 * Android shows the glyph this view holds in the aligned top bar. */
export function HeaderButton(props: {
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
      style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", position: "relative", opacity: props.disabled ? 0.4 : 1 }}
    >
      <Icon src={props.icon} size={21} tint={props.tint ?? c().accent} />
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
            backgroundColor: palette.primary,
          }}
        >
          <Text style={{ color: palette.primaryForeground, fontSize: 10, fontWeight: "700", fontVariant: ["tabular-nums"], lineHeight: 12 }}>
            {`${props.badge}`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** A text button for a header slot, in the system's accent colour. */
export function ButtonText(props: {
  title: string;
  action: () => void;
  disabled?: boolean;
  primary?: boolean;
  danger?: boolean;
  testID?: string;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.title}
      onPress={props.action}
      disabled={props.disabled}
      activeStyle={{ opacity: 0.5 }}
      style={{
        minHeight: 44,
        paddingHorizontal: props.primary ? 18 : 12,
        justifyContent: "center",
        alignItems: "center",
        borderRadius: 12,
        backgroundColor: props.primary ? c().accent : "transparent",
        opacity: props.disabled ? 0.4 : 1,
      }}
    >
      <Text
        style={{
          fontFamily: "system-ui",
          fontSize: 17,
          fontWeight: props.primary ? 600 : 400,
          color: props.primary ? palette.onData : props.danger ? c().failed : c().accent,
        }}
      >
        {props.title}
      </Text>
    </Button>
  );
}

/* ------------------------------------------------------------------ lists ---- */

export function Form(props: { children?: JSX.Element }) {
  const insets = safeAreaInsets();
  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: c().background }}>
      <Scroll keyboardShouldPersistTaps="always" style={{ flex: 1, minHeight: 0 }}>
        <View
          style={{
            padding: 16,
            paddingTop: 20,
            paddingBottom: Math.max(40, insets().bottom + 24) + keyboardFrame().height * 0,
            gap: 28,
            maxWidth: 620,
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

export function Section(props: { title?: string; footer?: string; children?: JSX.Element }) {
  return (
    <View style={{ gap: 8 }}>
      {props.title ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Label size={13} weight={600} tone="muted" style={{ letterSpacing: 0.4 }}>
            {props.title}
          </Label>
        </View>
      ) : null}
      <View style={{ borderRadius: 16, backgroundColor: c().card, overflow: "hidden", borderWidth: 1, borderColor: c().border }}>
        {props.children}
      </View>
      {props.footer ? (
        <View style={{ paddingHorizontal: 16 }}>
          <Label size={12} tone="muted" lines={4}>
            {props.footer}
          </Label>
        </View>
      ) : null}
    </View>
  );
}

export function Rule() {
  return <View style={{ height: 1, backgroundColor: c().separator, marginLeft: 16 }} />;
}

export function Field(props: {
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
    <Row style={{ paddingHorizontal: 16, minHeight: props.multiline ? 132 : 52, gap: 10, alignItems: props.multiline ? "flex-start" : "center" }}>
      {props.title ? <Label>{props.title}</Label> : null}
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
          minHeight: props.multiline ? 132 : 48,
          paddingVertical: props.multiline ? 12 : 0,
          fontFamily: props.mono || props.multiline ? "ui-monospace" : "system-ui",
          fontSize: props.multiline ? 12 : 17,
          color: c().text,
          placeholderColor: c().dim,
          backgroundColor: "transparent",
          borderWidth: 0,
          textAlign: props.title ? "right" : "left",
        }}
      />
    </Row>
  );
}

export function InfoRow(props: { title: string; value: string; mono?: boolean }) {
  return (
    <Row style={{ minHeight: 48, paddingHorizontal: 16 }}>
      <Label>{props.title}</Label>
      <View style={{ flex: 1, alignItems: "flex-end" }}>
        <Label mono={props.mono} size={15} tone="muted" lines={2}>
          {props.value}
        </Label>
      </View>
    </Row>
  );
}

export function LinkRow(props: { title: string; action: () => void; value?: string; disabled?: boolean; testID?: string }) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.title}
      onPress={props.action}
      disabled={props.disabled}
      activeStyle={{ opacity: 0.5 }}
      style={{ minHeight: 50, paddingHorizontal: 16, justifyContent: "center", opacity: props.disabled ? 0.4 : 1 }}
    >
      <Row>
        <Label>{props.title}</Label>
        <View style={{ flex: 1 }} />
        {props.value ? (
          <Label size={15} tone="muted" lines={1}>
            {props.value}
          </Label>
        ) : null}
      </Row>
    </Button>
  );
}

export function Segments<T extends string>(props: { options: ReadonlyArray<readonly [string, T]>; value: T; change: (value: T) => void }) {
  return (
    <Row style={{ gap: 2, padding: 3, backgroundColor: palette.muted, borderRadius: 9 }}>
      <Each of={props.options} key={(option) => option[1]}>
        {(option) => (
          <Button
            accessibilityLabel={option()[0]}
            selected={props.value === option()[1]}
            onPress={() => props.change(option()[1])}
            style={{
              flex: 1,
              minHeight: 32,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 7,
              backgroundColor: option()[1] === props.value ? c().card : "transparent",
            }}
          >
            <Label size={13} weight={option()[1] === props.value ? 600 : 400}>
              {option()[0]}
            </Label>
          </Button>
        )}
      </Each>
    </Row>
  );
}

/** One row of a chooser: the picked value wears the accent check. */
export function ChoiceRow(props: {
  title: string;
  detail?: string;
  selected?: boolean;
  onPress: () => void;
  danger?: boolean;
  testID?: string;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.title}
      selected={props.selected}
      onPress={props.onPress}
      activeStyle={{ opacity: 0.5 }}
      style={{ minHeight: 48, paddingHorizontal: 16, justifyContent: "center" }}
    >
      <Row>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Label size={16} tone={props.danger ? "failed" : "text"} lines={1}>
            {props.title}
          </Label>
        </View>
        {props.detail ? (
          <Label size={13} tone="muted" lines={1} style={{ flexShrink: 1 }}>
            {props.detail}
          </Label>
        ) : null}
        {props.selected ? (
          <Icon src={checkIcon} size={16} tint={c().accent} />
        ) : null}
      </Row>
    </Button>
  );
}

/** The platform's sheet surface: a native page sheet on iOS, and NSH's bottom
 * sheet — draggable detents, grabber, scrim and Android back — everywhere else. */
export function SheetSurface(props: {
  testID?: string;
  detents?: SheetDetent[];
  defaultDetent?: SheetDetent;
  close: () => void;
  onBack?: () => void;
  accessibilityLabel?: string;
  style?: ViewStyle;
  children: (close: () => void) => JSX.Element;
}) {
  if (ios) {
    return (
      <Dialog
        testID={props.testID}
        presentation="pageSheet"
        detents={props.detents}
        defaultDetent={props.defaultDetent}
        grabber={props.detents !== undefined}
        accessibilityLabel={props.accessibilityLabel}
        onCancel={props.close}
        onOpenChange={(event) => {
          if (!event.open) props.close();
          Keyboard.dismiss();
        }}
        style={{ flex: 1, minHeight: 0, backgroundColor: c().background, ...props.style }}
      >
        {props.children(props.close)}
      </Dialog>
    );
  }

  const open = signal(true);
  const requestClose = () => open.set(false);
  return (
    <BottomSheet
      open={open()}
      detents={props.detents}
      defaultDetent={props.defaultDetent}
      grabber={props.detents !== undefined}
      grabberStyle={{
        alignSelf: "center",
        width: 36,
        height: 4,
        borderRadius: 2,
        marginTop: 8,
        marginBottom: 4,
        backgroundColor: palette.border,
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
        backgroundColor: c().background,
        borderTopLeftRadius: 16,
        borderTopRightRadius: 16,
        overflow: "hidden",
        ...props.style,
      }}
      backdropStyle={{ backgroundColor: palette.scrim }}
      accessibilityLabel={props.accessibilityLabel}
    >
      <View testID={props.testID} style={{ flex: 1, minHeight: 0 }}>
        {props.children(requestClose)}
      </View>
    </BottomSheet>
  );
}

/** A sheet whose body changes under one header.
 *
 * The header is drawn here rather than by the system navigation stack: a stack
 * nested in a dialog keeps the page it was given, so a body swapped under it
 * would keep showing the first screen. A plain sheet with its own title row
 * follows the body it is handed, and the platform's dismiss gesture still works.
 */
export function SheetScreen(props: {
  title: string;
  left?: JSX.Element | null;
  right?: (close: () => void) => JSX.Element | null;
  close: () => void;
  onBack?: () => void;
  children?: JSX.Element;
  testID?: string;
  /* The heights the sheet rests at, with its grabber. `undefined` leaves the
   * sheet at its content height. */
  detents?: SheetDetent[];
  defaultDetent?: SheetDetent;
}) {
  return (
    <SheetSurface
      testID={props.testID}
      detents={props.detents}
      defaultDetent={props.defaultDetent}
      close={props.close}
      onBack={props.onBack}
      accessibilityLabel={props.title}
    >
      {(close) => (
        <View style={{ flex: 1, minHeight: 0 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 12,
              paddingTop: 10,
              paddingBottom: 6,
              minHeight: 54,
              gap: 6,
            }}
          >
            <View style={{ width: 96, alignItems: "flex-start" }}>{props.left ?? null}</View>
            <Text
              style={{
                numberOfLines: 1,
                flex: 1,
                textAlign: "center",
                fontFamily: "system-ui",
                fontSize: 17,
                fontWeight: 600,
                color: c().text,
              }}
            >
              {props.title}
            </Text>
            <View style={{ width: 96, alignItems: "flex-end" }}>{props.right?.(close) ?? null}</View>
          </View>
          <View style={{ flex: 1, minHeight: 0 }}>{props.children}</View>
        </View>
      )}
    </SheetSurface>
  );
}

/* ------------------------------------------------------------- the pages ---- */

/** One page of the phone's stack: the system header, the system colours. */
export function Page(props: {
  title: string;
  subtitle?: string;
  left?: JSX.Element;
  right?: JSX.Element;
  leftSymbol?: string;
  rightSymbol?: string;
  iosLeftItems?: HeaderItem[];
  iosRightItems?: HeaderItem[];
  large?: boolean;
  backTitle?: string;
  onBack?: () => void;
  onDismiss?: () => void;
  children?: JSX.Element;
  testID?: string;
}) {
  if (ios) {
    return (
      <NavPage
        testID={props.testID}
        title={props.title}
        headerLargeTitle={props.large}
        headerBackTitle={props.backTitle}
        onDismiss={props.onDismiss}
        headerLeft={props.left}
        headerRight={props.right}
        ios={{
          headerLeftSymbol: props.iosLeftItems ? undefined : props.leftSymbol,
          headerRightSymbol: props.iosRightItems ? undefined : props.rightSymbol,
          headerLeftItems: props.iosLeftItems,
          headerRightItems: props.iosRightItems,
        }}
        headerStyle={{ color: c().text, tintColor: c().accent }}
        style={{ flex: 1, minHeight: 0, backgroundColor: c().background }}
      >
        {props.children}
      </NavPage>
    );
  }

  return (
    <NavPage
      testID={props.testID}
      title={props.title}
      headerVisible={false}
      onDismiss={props.onDismiss}
      statusBar={{ foreground: "auto" }}
      style={{ flex: 1, minHeight: 0, backgroundColor: c().background }}
    >
      <View
        style={{
          paddingTop: "env(safe-area-inset-top)",
          backgroundColor: c().background,
          borderBottomWidth: props.large ? 0 : 1,
          borderBottomColor: c().border,
        }}
      >
        <View
          testID={props.testID ? `${props.testID}-header` : undefined}
          style={{
            height: 56,
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 8,
            gap: 4,
          }}
        >
          {props.left !== undefined ? (
            <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}>
              {props.left}
            </View>
          ) : props.onBack !== undefined ? (
            <HeaderButton
              testID="page-back"
              label={props.backTitle ?? t("mobile.back")}
              onPress={props.onBack}
              icon={arrowLeftIcon}
              tint={c().text}
            />
          ) : null}
          <View
            style={{
              flex: 1,
              minWidth: 0,
              justifyContent: "center",
              paddingLeft: props.left !== undefined || props.onBack !== undefined ? 4 : 8,
              paddingRight: 4,
            }}
          >
            <Text
              testID="page-title"
              style={{
                color: c().text,
                fontSize: props.large ? 20 : 17,
                fontWeight: "600",
                lineHeight: props.large ? 24 : 21,
                numberOfLines: 1,
                textOverflow: "ellipsis",
              }}
            >
              {props.title}
            </Text>
            {props.subtitle !== undefined && props.subtitle !== "" ? (
              <Text
                style={{
                  color: c().muted,
                  fontSize: 12,
                  lineHeight: 15,
                  numberOfLines: 1,
                  textOverflow: "ellipsis",
                }}
              >
                {props.subtitle}
              </Text>
            ) : null}
          </View>
          {props.right !== undefined ? (
            <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0, gap: 2 }}>
              {props.right}
            </View>
          ) : null}
        </View>
      </View>
      <View style={{ flex: 1, minHeight: 0 }}>
        {props.children}
      </View>
    </NavPage>
  );
}

/** A sheet: the system's page sheet, with a page and its own header inside. */
export function Sheet(props: {
  title: string;
  children?: JSX.Element;
  close: () => void;
  left?: JSX.Element | null;
  right?: JSX.Element | null;
  testID?: string;
  /* The heights the sheet rests at, as `SheetScreen` takes them. */
  detents?: SheetDetent[];
  defaultDetent?: SheetDetent;
}) {
  if (!ios) {
    return (
      <SheetScreen
        title={props.title}
        left={props.left ?? null}
        right={(close) => props.right === undefined ? <ButtonText title={t("mobile.done")} action={close} /> : props.right}
        close={props.close}
        testID={props.testID}
        detents={props.detents}
        defaultDetent={props.defaultDetent}
      >
        {props.children}
      </SheetScreen>
    );
  }
  const navigation = createNavStack(["sheet"]);
  return (
    <Dialog
      testID={props.testID}
      presentation="pageSheet"
      detents={props.detents}
      defaultDetent={props.defaultDetent}
      grabber={props.detents !== undefined}
      onCancel={props.close}
      onOpenChange={(event) => {
        if (!event.open) props.close();
        Keyboard.dismiss();
      }}
      style={{ flex: 1, minHeight: 0, backgroundColor: c().background }}
    >
      <NavStack state={navigation} style={{ flex: 1 }}>
        {() => (
          <Page
            title={props.title}
            left={props.left ?? undefined}
            right={props.right === undefined ? <ButtonText title={t("mobile.done")} action={props.close} /> : (props.right ?? undefined)}
            onDismiss={props.close}
          >
            {props.children}
          </Page>
        )}
      </NavStack>
    </Dialog>
  );
}
