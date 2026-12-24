/**
 * The app's toast layer: `nsh/base`'s toast manager, stack and toast, styled
 * with the app's roles and laid out the way its device expects.
 *
 * Desktop: a card in the bottom-right corner, swiped right. A phone or tablet:
 * a capsule across the width, above the composer, that rises in and is swiped
 * down. `src/toasts.ts` owns the queue; `src/notifications.tsx` decides what
 * the window's state puts in it.
 */

import { Overlay, Text, View, cleanup, keyboardFrame, safeArea } from "nsh";
import type { ImageAsset, ViewStyle } from "nsh";
import { Button as BaseButton, Toast as BaseToast, ToastStack } from "nsh/base";
import type { ToastEntry } from "nsh/base";
import { t } from "nsh/i18n";
import { android, mobile } from "../platform";
import { EASE, MOTION, SCALE, duration } from "../motion";
import { m3, palette, withAlpha } from "../theme";
import {
  stopToastClock,
  toastContents,
  toastEntries,
  toastExpanded,
  toastMotion,
  userDismissToast,
} from "../toasts";
import type { ToastAction, ToastContent, ToastKind } from "../toasts";
import circleAlertIcon from "../../assets/icons/circle-alert.svg";
import checkIcon from "../../assets/icons/check.svg";
import infoIcon from "../../assets/icons/info.svg";
import xIcon from "../../assets/icons/x.svg";
import { Button } from "./button";
import { focusRing } from "./focus";
import { Icon } from "./icon";

/** The corner a pointer points at, and the space above a phone's bottom composer. */
const EDGE = 16;
const MOBILE_EDGE = 12;
const MOBILE_CLEARANCE = 112;

function kindInk(kind: ToastKind): string {
  switch (kind) {
    case "error":
      return android ? m3.error : palette.errorForeground;
    case "warning":
      return palette.warning;
    case "success":
      return palette.success;
    default:
      return palette.infoForeground;
  }
}

function kindBorder(kind: ToastKind): string {
  if (android) return m3.outlineVariant;
  switch (kind) {
    case "error":
      return withAlpha(palette.error, 0.35);
    case "warning":
      return withAlpha(palette.warning, 0.45);
    case "success":
      return withAlpha(palette.success, 0.4);
    default:
      return withAlpha(palette.infoForeground, 0.35);
  }
}

function kindIcon(kind: ToastKind): ImageAsset {
  switch (kind) {
    case "error":
    case "warning":
      return circleAlertIcon;
    case "success":
      return checkIcon;
    default:
      return infoIcon;
  }
}

function toastSurface(kind: ToastKind): ViewStyle {
  return {
    width: "100%",
    flexDirection: "row",
    alignItems: mobile ? "center" : "flex-start",
    gap: 10,
    paddingLeft: mobile ? 16 : 12,
    paddingRight: 4,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: kindBorder(kind),
    borderRadius: mobile ? 24 : 12,
    backgroundColor: android ? m3.surfaceContainerHighest : mobile ? palette.glass : palette.popover,
    ...(mobile && !android ? { backdropFilter: "blur(16px) saturate(1.08)" } : {}),
    boxShadow: mobile
      ? [{ x: 0, y: 6, blur: 20, color: withAlpha(palette.shadow, 0.3) }]
      : [
          { x: 0, y: 8, blur: 24, color: withAlpha(palette.shadow, 0.5) },
          { x: 0, y: 1, blur: 2, color: withAlpha(palette.shadow, 0.35) },
        ],
  };
}

function ToastActionButton(props: { action: () => ToastAction }) {
  return (
    <Button
      label={props.action().label}
      variant="secondary"
      size="sm"
      testID={props.action().testID}
      onPress={() => props.action().onPress()}
      style={mobile ? { height: 44, paddingHorizontal: 14 } : undefined}
    />
  );
}

function ToastClose(props: { id: string }) {
  const box = () => (mobile ? 44 : 28);
  return (
    <BaseButton
      accessibilityLabel={t("common.close")}
      testID="toast-close"
      onPress={() => userDismissToast(props.id)}
      hoverStyle={{ backgroundColor: android ? withAlpha(m3.onSurface, 0.08) : palette.accent }}
      activeStyle={{ opacity: 0.9, transform: `scale(${SCALE.icon})` }}
      focusVisibleStyle={focusRing()}
      style={{
        width: box(),
        height: box(),
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: mobile ? 22 : 6,
        cursor: "pointer",
        transitionProperty: "background-color, transform, opacity",
        transitionDuration: duration(MOTION.instant),
        transitionTimingFunction: EASE.settle,
      }}
    >
      <Icon src={xIcon} size={14} tint={android ? m3.onSurfaceVariant : palette.mutedForeground} />
    </BaseButton>
  );
}

/** One mounted toast. The entry is an accessor: its lifecycle status and its
 * content update in place while the toast stays in the same stack slot. */
export function ToastItem(props: { entry: () => ToastEntry }) {
  const content = (): ToastContent => toastContents()[props.entry().id] ?? {
    kind: "info",
    message: "",
  };
  const kind = () => content().kind;
  const label = () => [content().title, content().message].filter((part) => part !== undefined && part !== "").join(". ");
  return (
    <BaseToast
      testID={content().testID ?? props.entry().id}
      transitionStatus={props.entry().status}
      role={kind() === "error" ? "alert" : "status"}
      accessibilityLabel={label()}
      onDismissRequest={() => userDismissToast(props.entry().id)}
      swipeDirection={mobile ? "down" : "right"}
      swipingClass="transition-none"
      class="w-full transition-all"
      startingClass="opacity-0 translate-y-2"
      endingClass="opacity-0 scale-95"
      style={toastSurface(kind())}
    >
      <Icon
        src={kindIcon(kind())}
        size={mobile ? 20 : 16}
        tint={kindInk(kind())}
        style={{ marginTop: mobile ? 0 : 1, flexShrink: 0 }}
      />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <If when={content().title !== undefined && content().title !== ""}>
          <Text
            style={{
              color: android ? m3.onSurface : palette.foreground,
              fontSize: mobile ? 14 : 13,
              fontWeight: 600,
              lineHeight: mobile ? 19 : 18,
            }}
          >
            {content().title ?? ""}
          </Text>
        </If>
        <Text
          style={{
            color: android ? m3.onSurface : palette.foreground,
            fontSize: mobile ? 14 : 13,
            lineHeight: mobile ? 19 : 18,
            numberOfLines: 4,
            textOverflow: "ellipsis",
          }}
        >
          {content().message}
        </Text>
        <If when={(content().actions?.length ?? 0) > 0}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: mobile ? 4 : 6 }}>
            <Each of={content().actions ?? []} key={(action) => action.label}>
              {(action) => <ToastActionButton action={action} />}
            </Each>
          </View>
        </If>
      </View>
      <ToastClose id={props.entry().id} />
    </BaseToast>
  );
}

function dismissNewest(): void {
  const newest = toastEntries().filter((entry) => entry.status !== "ending").at(-1);
  if (newest !== undefined) userDismissToast(newest.id);
}

/** Placed once at the root of each shell. The overlay is outside the window's
 * content flow, so a toast never changes what it describes. */
export function Toaster() {
  cleanup(stopToastClock);
  const insets = () => safeArea();
  return (
    <Overlay
      testID="toaster"
      style={
        mobile
          ? {
              pointerEvents: "box-none",
              left: 0,
              right: 0,
              bottom: 0,
              paddingLeft: insets().left + MOBILE_EDGE,
              paddingRight: insets().right + MOBILE_EDGE,
              paddingBottom: Math.max(insets().bottom, keyboardFrame().height) + MOBILE_CLEARANCE,
              alignItems: "center",
            }
          : {
              pointerEvents: "box-none",
              left: 0,
              right: 0,
              bottom: 0,
              paddingLeft: EDGE,
              paddingRight: EDGE,
              paddingTop: EDGE,
              paddingBottom: insets().bottom + EDGE,
              alignItems: "flex-end",
            }
      }
    >
      <ToastStack
        testID="toast-stack"
        placement={mobile ? "bottomCenter" : "bottomRight"}
        motion={toastMotion()}
        onExpandedChange={(event) => {
          if (toastExpanded() !== event.expanded) toastExpanded.set(event.expanded);
        }}
        onCancel={dismissNewest}
        style={mobile ? { width: "100%", maxWidth: 480 } : { width: 360, maxWidth: "100%" }}
      >
        <Each of={toastEntries()} key={(entry) => entry.id}>
          {(entry) => <ToastItem entry={entry} />}
        </Each>
      </ToastStack>
    </Overlay>
  );
}
