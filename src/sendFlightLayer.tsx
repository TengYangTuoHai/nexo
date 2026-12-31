/**
 * The visual overlay for `SendFlight`: draws the sent words flying from the
 * composer into their user bubble over the chat pane, driven natively by
 * `createAnimatedValue` (critically damped spring + cubic horizontal lead +
 * smoothstep bubble pill reveal), with zero per-frame JS work.
 *
 * Mount `<SendFlightLayer />` inside the positioned container that holds both
 * `<Transcript />` and `<Composer />` (desktop chat column, iOS thread body,
 * Android thread pane). It takes no pointer events and is hidden from
 * assistive technologies.
 */

import {
  cleanup,
  computed,
  createAnimatedValue,
  Easing,
  effect,
  signal,
  Text,
  View,
  windowSize,
} from "nsh";
import type { JSX, ViewRef } from "nsh";
import { android } from "./platform";
import { m3, palette, withAlpha } from "./theme";
import { composerOriginSnapshot, sendFlight } from "./sendFlight";
import type { SendFlightController, SendFlightState } from "./sendFlight";
import {
  SEND_FLIGHT_DAMPING,
  SEND_FLIGHT_GROW_END,
  SEND_FLIGHT_GROW_START,
  SEND_FLIGHT_JOIN_DAMPING,
  SEND_FLIGHT_JOIN_STIFFNESS,
  SEND_FLIGHT_SHOWN_END,
  SEND_FLIGHT_SHOWN_START,
  SEND_FLIGHT_START_GRACE_MS,
  SEND_FLIGHT_STIFFNESS,
  SEND_FLIGHT_TEXT_WIDTH_EPS,
  sendFlightGuessDelta,
  sendFlightPillScales,
  sendFlightTargetTextRect,
  smoothstepStops,
  USER_BUBBLE_ANDROID_RADIUS,
  USER_BUBBLE_FONT_SIZE,
  USER_BUBBLE_LINE_HEIGHT,
  USER_BUBBLE_PADDING_X,
  USER_BUBBLE_PADDING_Y,
  USER_BUBBLE_RADIUS,
} from "./sendFlightMotion";
import type { FlightRect } from "./sendFlightMotion";

interface LayerOrigin {
  x: number;
  y: number;
}

const SHOWN_STOPS = smoothstepStops(SEND_FLIGHT_SHOWN_START, SEND_FLIGHT_SHOWN_END, 6);
const GROW_STOPS = smoothstepStops(SEND_FLIGHT_GROW_START, SEND_FLIGHT_GROW_END, 6);
/** Target moves larger than this (e.g. an instant `scrollToEnd` snap) blend
 * onto the new position instead of jumping; smaller per-frame moves (keyboard
 * dismissal or smooth scroll) track 1:1. */
const TARGET_BLEND_THRESHOLD = 28;

function offsetRect(rect: FlightRect, origin: LayerOrigin): FlightRect {
  return {
    x: rect.x - origin.x,
    y: rect.y - origin.y,
    width: rect.width,
    height: rect.height,
  };
}

function SendFlightWords(props: {
  controller: SendFlightController;
  flight: () => SendFlightState;
  origin: () => LayerOrigin;
}): JSX.Element {
  const controller = props.controller;
  const initial = props.flight();
  const flightId = initial.id;
  const initialGuess = sendFlightGuessDelta(initial.from);

  const progress = createAnimatedValue(0);
  const deltaX = createAnimatedValue(initialGuess.dx);
  const deltaY = createAnimatedValue(initialGuess.dy);
  const minScaleX = createAnimatedValue(1);
  const spanScaleX = createAnimatedValue(0);
  const minScaleY = createAnimatedValue(1);
  const spanScaleY = createAnimatedValue(0);

  const across = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 1],
    easing: Easing.out(Easing.cubic),
    extrapolate: "clamp",
  });
  const translateX = across.mul(deltaX);
  const translateY = progress.mul(deltaY);
  const pillOpacity = progress.interpolate({
    inputRange: SHOWN_STOPS.inputRange,
    outputRange: SHOWN_STOPS.outputRange,
    extrapolate: "clamp",
  });
  const pillGrow = progress.interpolate({
    inputRange: GROW_STOPS.inputRange,
    outputRange: GROW_STOPS.outputRange,
    extrapolate: "clamp",
  });
  const pillScaleX = minScaleX.add(pillGrow.mul(spanScaleX));
  const pillScaleY = minScaleY.add(pillGrow.mul(spanScaleY));

  const measuredWords = signal<{ width: number; height: number } | null>(null);

  let disposed = false;
  let started = false;
  let progressDone = false;
  let joinPending = 0;
  let hasAppliedTarget = false;
  let lastDx = initialGuess.dx;
  let lastDy = initialGuess.dy;

  const maybeLand = () => {
    if (disposed || !progressDone || joinPending > 0) return;
    const active = controller.current();
    if (active === null || active.id !== flightId) return;
    if (controller.target() === null) return;
    controller.land(flightId);
  };

  const blendDelta = (nextDx: number, nextDy: number) => {
    joinPending += 1;
    const springConfig = {
      stiffness: SEND_FLIGHT_JOIN_STIFFNESS,
      damping: SEND_FLIGHT_JOIN_DAMPING,
      mass: 1,
    };
    void Promise.all([
      deltaX.spring(nextDx, springConfig),
      deltaY.spring(nextDy, springConfig),
    ]).then(() => {
      joinPending = Math.max(0, joinPending - 1);
      maybeLand();
    });
  };

  const syncTarget = (state: SendFlightState, origin: LayerOrigin, targetRect: FlightRect | null) => {
    if (targetRect === null) return;
    const localFrom = offsetRect(state.from, origin);
    const localTarget = offsetRect(targetRect, origin);
    const liveComposer = composerOriginSnapshot();
    const floorAnchorY = liveComposer !== null ? liveComposer.y - origin.y : localFrom.y;
    const dest = sendFlightTargetTextRect(
      localTarget,
      localFrom,
      floorAnchorY,
      USER_BUBBLE_PADDING_X,
      USER_BUBBLE_PADDING_Y,
    );
    const scales = sendFlightPillScales(
      localTarget.width,
      localTarget.height,
      USER_BUBBLE_PADDING_X,
      USER_BUBBLE_PADDING_Y,
    );
    minScaleX.set(scales.minScaleX);
    spanScaleX.set(scales.spanScaleX);
    minScaleY.set(scales.minScaleY);
    spanScaleY.set(scales.spanScaleY);

    const nextDx = dest.x - localFrom.x;
    const nextDy = dest.y - localFrom.y;

    if (!hasAppliedTarget) {
      hasAppliedTarget = true;
      lastDx = nextDx;
      lastDy = nextDy;
      const elapsed = state.launchedAt === null ? 0 : Date.now() - state.launchedAt;
      if (elapsed <= SEND_FLIGHT_START_GRACE_MS) {
        deltaX.set(nextDx);
        deltaY.set(nextDy);
        maybeLand();
      } else {
        blendDelta(nextDx, nextDy);
      }
      return;
    }

    const move = Math.hypot(nextDx - lastDx, nextDy - lastDy);
    if (move <= 0.5) return;
    lastDx = nextDx;
    lastDy = nextDy;
    if (move > TARGET_BLEND_THRESHOLD) {
      blendDelta(nextDx, nextDy);
    } else {
      deltaX.set(nextDx);
      deltaY.set(nextDy);
    }
  };

  effect(() => {
    const state = props.flight();
    const origin = props.origin();
    const currentTarget = controller.target();
    syncTarget(state, origin, currentTarget?.rect ?? null);
    if (!started) {
      started = true;
      void progress
        .spring(1, {
          stiffness: SEND_FLIGHT_STIFFNESS,
          damping: SEND_FLIGHT_DAMPING,
          mass: 1,
        })
        .then((result) => {
          if (!disposed && result.finished) {
            progressDone = true;
            maybeLand();
          }
        });
    }
  });

  cleanup(() => {
    disposed = true;
    void progress.stop();
    void deltaX.stop();
    void deltaY.stop();
  });

  const localFrom = () => offsetRect(props.flight().from, props.origin());
  const targetInfo = () => controller.target();
  const target = () => targetInfo()?.rect ?? null;
  const wordsWidth = () => {
    const rect = target();
    if (rect !== null) {
      return Math.max(1, rect.width - USER_BUBBLE_PADDING_X * 2 + SEND_FLIGHT_TEXT_WIDTH_EPS);
    }
    return Math.max(1, localFrom().width);
  };
  const pillWidth = () => {
    const rect = target();
    if (rect !== null) return rect.width;
    return (measuredWords()?.width ?? wordsWidth()) + USER_BUBBLE_PADDING_X * 2;
  };
  const pillHeight = () => {
    const rect = target();
    if (rect !== null) return rect.height;
    return (measuredWords()?.height ?? localFrom().height) + USER_BUBBLE_PADDING_Y * 2;
  };
  const baseRadius = android ? USER_BUBBLE_ANDROID_RADIUS : USER_BUBBLE_RADIUS;
  const topRightRadius = () => targetInfo()?.corners?.topRight ?? baseRadius;
  const bottomRightRadius = () => targetInfo()?.corners?.bottomRight ?? baseRadius;
  const bubbleFill = () => (android ? m3.surfaceContainerHigh : palette.messageSurface);
  const textColor = () => withAlpha(palette.foreground, 0.9);

  return (
    <View
      testID="send-flight-words"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: "absolute",
        left: localFrom().x,
        top: localFrom().y,
        width: wordsWidth(),
        transform: [{ translateX }, { translateY }],
        pointerEvents: "none",
      }}
    >
      <View
        testID="send-flight-pill"
        style={{
          position: "absolute",
          left: -USER_BUBBLE_PADDING_X,
          top: -USER_BUBBLE_PADDING_Y,
          width: pillWidth(),
          height: pillHeight(),
          borderRadius: baseRadius,
          borderTopRightRadius: topRightRadius(),
          borderBottomRightRadius: bottomRightRadius(),
          backgroundColor: bubbleFill(),
          opacity: pillOpacity,
          transformOrigin: "center center",
          transform: [{ scaleX: pillScaleX }, { scaleY: pillScaleY }],
          pointerEvents: "none",
        }}
      />
      <Text
        onLayout={(event) => {
          const { width, height } = event.bounds.size;
          if (width > 0 && height > 0) measuredWords.set({ width, height });
        }}
        style={{
          color: textColor(),
          fontSize: USER_BUBBLE_FONT_SIZE,
          lineHeight: USER_BUBBLE_LINE_HEIGHT,
        }}
      >
        {props.flight().text}
      </Text>
    </View>
  );
}

/** Draws the active send flight over the conversation and composer. */
export function SendFlightLayer(props: { controller?: SendFlightController } = {}): JSX.Element {
  const controller = props.controller ?? sendFlight;
  let host: ViewRef | null = null;
  let live = true;
  const origin = signal<LayerOrigin | null>(null);

  const measureOrigin = () => {
    const node = host;
    if (node === null) return;
    void node
      .measure()
      .then((measured) => {
        if (!live || measured === null) return;
        const next = { x: measured.pagePosition.x, y: measured.pagePosition.y };
        const prev = origin();
        if (prev === null || Math.abs(prev.x - next.x) > 0.5 || Math.abs(prev.y - next.y) > 0.5) {
          origin.set(next);
        }
      })
      .catch(() => {});
  };

  const activeFlightId = computed(() => controller.current()?.id ?? 0);
  effect(() => {
    void windowSize();
    if (activeFlightId() !== 0) measureOrigin();
  });

  cleanup(() => {
    live = false;
    host = null;
  });

  const flying = (): SendFlightState[] => {
    const active = controller.current();
    if (active === null || active.phase !== "flying" || origin() === null) return [];
    return [active];
  };

  return (
    <View
      testID="send-flight-layer"
      ref={(node) => {
        host = node;
        measureOrigin();
      }}
      onLayout={measureOrigin}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        overflow: "hidden",
        pointerEvents: "none",
        zIndex: 20,
      }}
    >
      <Each of={flying()} key={(item) => item.id}>
        {(item) => (
          <SendFlightWords
            controller={controller}
            flight={item}
            origin={() => origin() ?? { x: 0, y: 0 }}
          />
        )}
      </Each>
    </View>
  );
}
