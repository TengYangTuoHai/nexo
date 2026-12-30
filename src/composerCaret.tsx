/** The composer's custom caret: Alma's `PromptInputTextarea` caret, drawn as a
 * layer over the composer input whose own caret is hidden while this one is
 * placed.
 *
 * The movement rules live in `src/caretMotion.ts`; this file turns a
 * `CaretMoveKind` into drawing: a snap, a 120ms glide with the settle curve, a
 * trail that shrinks and fades toward the caret, the blink that rests solid
 * after eight seconds, and the colours read from the theme (`palette.caret`,
 * `palette.caretTrail`; the glow is the primary at 40%).
 *
 * The layer is a sibling of the `<Input>` declared after it inside the
 * composer's positioned wrapper: a view declared after the input stacks above
 * the native input pad, which is hosted on the input's own view. It takes no
 * presses, so a click falls through to the input, whose `onPressDown` the
 * controller hears. */

import { cleanup, createAnimatedValue, Easing, effect, fontScale, signal, View } from "nsh";
import type { CaretEvent, JSX } from "nsh";
import {
  CARET_BLINK_FRAME_RATE,
  CARET_BLINK_LOW,
  CARET_BLINK_MS,
  CARET_GLIDE_MS,
  CARET_GLOW_ALPHA,
  CARET_GLOW_BLUR,
  CARET_HEIGHT_EM,
  CARET_RADIUS,
  CARET_REST_MS,
  CARET_TRAIL_ALPHA,
  CARET_TRAIL_MAX_WIDTH,
  CARET_TRAIL_MIN_GAP_MS,
  CARET_TRAIL_MS,
  CARET_WIDTH,
  caretPointerMove,
  caretTrail,
  caretTypedMove,
} from "./caretMotion";
import type { CaretMoveKind } from "./caretMotion";
import { duration, EASE_NATIVE, loops } from "./motion";
import { palette, withAlpha } from "./theme";

/** Where the caret is in the input's own box, and how tall its bar is. The
 * bar is 1.2em, centred in the line box the platform reports. */
export interface CaretPlacement {
  x: number;
  y: number;
  height: number;
}

/** One trail of a horizontal move: a bar that shrinks to nothing and fades out
 * over `CARET_TRAIL_MS`, anchored at the caret's new position and pointing back
 * the way the caret came. */
export interface CaretTrailBox {
  id: number;
  x: number;
  width: number;
  y: number;
  height: number;
  right: boolean;
}

/** Where the current move started from, so a provisional AppKit `caretMoved`
 * reclassified by a following `textChanged` can still glide from the real start. */
export interface CaretMoveOrigin {
  x: number;
  y: number;
  reclassified: boolean;
}

/** What the input's events tell the caret. The composer feeds it from the
 * `<Input>`'s own handlers. The platforms report the text change and the caret
 * move in either order (AppKit's selection notification can come before the
 * text), so the controller takes both and settles the move's kind when it has
 * both. */
export interface ComposerCaretController {
  /** The input took the focus. */
  focus(): void;
  /** The input lost the focus. */
  blur(): void;
  /** Clears cached placement and motion state after programmatic draft or thread
   * changes so the next placement snaps cleanly with no phantom trail. */
  reset(): void;
  /** The text changed (from `oldText` to `newText`). */
  textChanged(oldText: string, newText: string): void;
  /** The selection changed; a selection hides the caret. */
  selectionChanged(start: number, end: number): void;
  /** The caret moved: where it is in the input's box. */
  caretMoved(bounds: CaretEvent["bounds"]): void;
  /** A pointer press landed on the input: the caret moves it makes are the
   * pointer's, which glide. */
  pointerPressed(): void;
  /** The placement the caret draws at, or `null` while it is hidden. */
  placement(): CaretPlacement | null;
  /** How the last move went: snap, a predicted keystroke, a caret key or the
   * pointer. */
  kind(): CaretMoveKind;
  /** Origin of the latest move when it moved from a prior placement. */
  moveOrigin(): CaretMoveOrigin | null;
  /** The trails still fading out. */
  trails(): readonly CaretTrailBox[];
  /** A trail finished fading: it leaves the list. */
  removeTrail(id: number): void;
  /** Changes whenever the caret has to be looked at again: a new placement, a
   * text change, the caret hidden or shown. */
  revision(): number;
}

/** How long after a caret move the text change that goes with it may still
 * arrive (the platform reports the two in separate events of one turn). */
const TEXT_AFTER_MOVE_MS = 200;

interface RawPlacement {
  x: number;
  lineY: number;
  lineHeight: number;
}

interface LastMove {
  fromX: number | null;
  fromY: number | null;
  toX: number;
  toY: number;
  toRaw: RawPlacement;
  kind: CaretMoveKind;
  at: number;
  trailId: number | null;
  prevTrailAt: number;
  /** True only when `caretMoved` fired without a preceding `textChanged`
   * (AppKit ordering), so a later keystroke's `textChanged` can never steal an
   * already-matched move. */
  provisional: boolean;
}

/** The caret's state, fed by the input's events. One per composer input. */
export function createComposerCaret(fontSize: number): ComposerCaretController {
  const focused = signal(false);
  const selecting = signal(false);
  const rawPlacement = signal<RawPlacement | null>(null);
  const kind = signal<CaretMoveKind>("snap");
  const trailList = signal<CaretTrailBox[]>([]);
  const revision = signal(0);

  let lastInputAt: number | null = null;
  let lastPressAt: number | null = null;
  let pending: { kind: CaretMoveKind; at: number } | null = null;
  let placedX: number | null = null;
  let placedY: number | null = null;
  let lastMove: LastMove | null = null;
  let origin: CaretMoveOrigin | null = null;
  let nextTrailId = 1;
  let lastTrailAt = -Infinity;

  const now = () => Date.now();
  const bump = () => revision.update((value) => value + 1);
  const caretHeight = () => CARET_HEIGHT_EM * fontSize * fontScale();
  const placeFrom = (raw: RawPlacement): CaretPlacement => {
    const height = caretHeight();
    return {
      x: raw.x,
      y: raw.lineY + (raw.lineHeight - height) / 2,
      height,
    };
  };

  const addTrail = (fromX: number, toX: number, y: number, height: number): number | null => {
    if (duration(CARET_TRAIL_MS) <= 0) return null;
    const at = now();
    if (at - lastTrailAt < CARET_TRAIL_MIN_GAP_MS) return null;
    const geometry = caretTrail(fromX, toX, CARET_TRAIL_MAX_WIDTH);
    if (geometry === null) return null;
    lastTrailAt = at;
    const trail: CaretTrailBox = {
      id: nextTrailId++,
      x: geometry.x,
      width: geometry.width,
      y,
      height,
      right: geometry.right,
    };
    trailList.update((list) => [...list, trail]);
    return trail.id;
  };

  const dropTrail = (id: number | null) => {
    if (id === null) return;
    trailList.update((list) => list.filter((trail) => trail.id !== id));
  };

  const clearPlacementState = () => {
    rawPlacement.set(null);
    placedX = null;
    placedY = null;
    pending = null;
    lastPressAt = null;
    lastMove = null;
    origin = null;
    selecting.set(false);
    trailList.set([]);
    kind.set("snap");
  };

  /** Puts the caret at `raw` moving `how`: a trail for a same-line key or
   * pointer move, and the new placement. A move that changes the line snaps,
   * whatever the kind was. */
  const applyMove = (
    fromX: number | null,
    fromY: number | null,
    raw: RawPlacement,
    how: CaretMoveKind,
    reclassified = false,
    provisional = false,
  ): LastMove => {
    const placed = placeFrom(raw);
    const { x, y, height } = placed;
    const sameLine = fromY !== null && Math.abs(y - fromY) < 0.5;
    const settled: CaretMoveKind = fromY !== null && !sameLine ? "snap" : how;
    const prevTrailAt = lastTrailAt;
    let trailId: number | null = null;
    if (sameLine && fromX !== null && (settled === "key" || settled === "pointer")) {
      trailId = addTrail(fromX, x, y, height);
    }
    placedX = x;
    placedY = y;
    origin = fromX !== null && fromY !== null ? { x: fromX, y: fromY, reclassified } : null;
    kind.set(settled);
    rawPlacement.set(raw);
    bump();
    return {
      fromX,
      fromY,
      toX: x,
      toY: y,
      toRaw: raw,
      kind: settled,
      at: now(),
      trailId,
      prevTrailAt,
      provisional: provisional && settled !== "snap",
    };
  };

  return {
    focus() {
      focused.set(true);
      bump();
    },
    blur() {
      focused.set(false);
      clearPlacementState();
      bump();
    },
    reset() {
      clearPlacementState();
      bump();
    },
    textChanged(oldText, newText) {
      const at = now();
      const since = lastInputAt === null ? null : at - lastInputAt;
      lastInputAt = at;
      const how = caretTypedMove(oldText, newText, since);
      /* The caret move may have arrived before the text change: reclassify
       * that move with what the text says it was. A predicted keystroke
       * drops the trail the provisional move left and snaps; a slow keystroke
       * or paste restores `lastTrailAt` so the reclassified trail is not
       * throttled by the provisional one it replaced. */
      if (
        lastMove !== null &&
        lastMove.provisional &&
        at - lastMove.at <= TEXT_AFTER_MOVE_MS &&
        lastMove.toX === placedX &&
        lastMove.toY === placedY
      ) {
        if (lastMove.kind !== how) {
          dropTrail(lastMove.trailId);
          lastTrailAt = lastMove.prevTrailAt;
          lastMove = applyMove(lastMove.fromX, lastMove.fromY, lastMove.toRaw, how, true, false);
        } else {
          lastMove = { ...lastMove, provisional: false };
          bump();
        }
      } else {
        pending = { kind: how, at };
        bump();
      }
    },
    selectionChanged(start, end) {
      const selected = start !== end;
      selecting.set(selected);
      /* A selection hides the caret; when it collapses, the caret snaps back
       * where it is rather than trailing from where it was before. */
      if (selected) {
        placedX = null;
        placedY = null;
        pending = null;
        lastMove = null;
        origin = null;
      }
      bump();
    },
    caretMoved(bounds) {
      const at = now();
      if (!focused()) return;
      /* A platform that could not place the caret reports an empty box. */
      if (bounds.size.width <= 0 && bounds.size.height <= 0) return;
      const raw: RawPlacement = {
        x: bounds.origin.x,
        lineY: bounds.origin.y,
        lineHeight: bounds.size.height,
      };
      let how: CaretMoveKind;
      let provisional = false;
      if (placedX === null || placedY === null) {
        how = "snap";
      } else if (pending !== null && at - pending.at <= TEXT_AFTER_MOVE_MS) {
        how = pending.kind;
      } else {
        /* The text change may still be on its way: classify by position for
         * now, and let `textChanged` reclassify the move if it says so. */
        how = caretPointerMove(lastPressAt === null ? null : at - lastPressAt);
        provisional = true;
      }
      pending = null;
      if (how === "key" || how === "pointer") lastPressAt = null;
      lastMove = applyMove(placedX, placedY, raw, how, false, provisional);
    },
    pointerPressed() {
      lastPressAt = now();
    },
    placement() {
      if (!focused() || selecting()) return null;
      const raw = rawPlacement();
      return raw === null ? null : placeFrom(raw);
    },
    kind() {
      return kind();
    },
    moveOrigin() {
      return origin;
    },
    trails() {
      return trailList();
    },
    removeTrail(id) {
      trailList.update((list) => list.filter((trail) => trail.id !== id));
    },
    revision() {
      return revision();
    },
  };
}

/** One trail fading out: it shrinks toward the caret's end and fades, both on
 * the settle curve over `CARET_TRAIL_MS`, then leaves the list. The gradient is
 * opaque at the caret's end and clear at the far end; the view's own opacity
 * carries the trail's strength and its fade. */
function CaretTrailView(props: { trail: CaretTrailBox; done: () => void }): JSX.Element {
  const scale = createAnimatedValue(1);
  const fade = createAnimatedValue(CARET_TRAIL_ALPHA);
  effect(() => {
    const ms = duration(CARET_TRAIL_MS);
    if (ms > 0) {
      void scale.timing(0, { duration: ms, easing: EASE_NATIVE.settle });
      void fade
        .timing(0, { duration: ms, easing: EASE_NATIVE.settle })
        .then(() => props.done());
    } else {
      props.done();
    }
    return () => {
      void scale.stop();
      void fade.stop();
    };
  });
  const trail = props.trail;
  const edge = palette.caretTrail;
  return (
    <View
      testID="composer-caret-trail"
      accessibilityElementsHidden
      style={{
        position: "absolute",
        left: trail.x,
        top: trail.y,
        width: trail.width,
        height: trail.height,
        pointerEvents: "none",
        transformOrigin: trail.right ? "right center" : "left center",
        transform: [{ scaleX: scale }],
        opacity: fade,
        backgroundImage: trail.right
          ? `linear-gradient(to right, transparent, ${edge})`
          : `linear-gradient(to right, ${edge}, transparent)`,
      }}
    />
  );
}

/** The settle curve at `t` (0..1), sampled once from the engine's own curve
 * so a glide caught half way starts again from where the bar was drawn. */
function sampleCurve(samples: readonly number[], t: number): number {
  const at = Math.max(0, Math.min(1, t)) * (samples.length - 1);
  const low = Math.floor(at);
  const high = Math.min(low + 1, samples.length - 1);
  return samples[low] + (samples[high] - samples[low]) * (at - low);
}
let settleSamples: readonly number[] | null = null;
function settleAt(t: number): number {
  if (settleSamples === null) settleSamples = Easing.sample(EASE_NATIVE.settle, 33);
  return sampleCurve(settleSamples, t);
}

/** The caret drawn over the composer input: the bar, its blink and its trails.
 *
 * It is a sibling of the input inside the composer's positioned wrapper, so it
 * stacks above the native input pad and stays clipped to the card. */
export function ComposerCaret(props: { controller: ComposerCaretController }): JSX.Element {
  const controller = props.controller;
  const blink = createAnimatedValue(1);
  const glide = createAnimatedValue(0);
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  let drawnX: number | null = null;
  let drawnY: number | null = null;
  let shown = false;
  /* The glide in flight: from where, to where, since when, and how long. A
   * glide that finished (or was interrupted) reads as the bar's drawn x. */
  let glideFrom = 0;
  let glideTo = 0;
  let glideAt = 0;
  let glideMs = 0;
  const glideNow = (): number => {
    if (glideMs <= 0) return drawnX ?? glideTo;
    const t = (Date.now() - glideAt) / glideMs;
    if (t >= 1) return glideTo;
    return glideFrom + (glideTo - glideFrom) * settleAt(t);
  };

  const stopBlink = () => {
    void blink.stop();
    blink.set(1);
  };
  const stopRest = () => {
    if (restTimer !== undefined) {
      clearTimeout(restTimer);
      restTimer = undefined;
    }
  };
  /* A move restarts the blink from the top of its cycle: solid for the first
   * 40% of it, then down to `CARET_BLINK_LOW` and back; after `CARET_REST_MS`
   * without a move the caret rests solid. Under reduced motion the loop never
   * starts and the caret is simply solid. */
  const startBlink = () => {
    stopRest();
    void blink.stop();
    blink.set(1);
    if (!loops()) return;
    void blink.keyframes(
      [
        { offset: 0, value: 1 },
        { offset: 0.4, value: 1, easing: EASE_NATIVE.inOut },
        { offset: 0.5, value: CARET_BLINK_LOW },
        { offset: 0.9, value: CARET_BLINK_LOW, easing: EASE_NATIVE.inOut },
        { offset: 1, value: 1 },
      ],
      {
        duration: CARET_BLINK_MS,
        iterations: "infinite",
        frameRate: CARET_BLINK_FRAME_RATE,
      },
    );
    restTimer = setTimeout(() => {
      restTimer = undefined;
      stopBlink();
    }, CARET_REST_MS);
  };

  /* Watches the controller: a new revision is a new placement, a text change
   * or the caret hidden or shown. A placement that moved on the same line as
   * the pointer's move glides from where the bar was drawn to where it now
   * sits; everything else snaps. */
  effect(() => {
    void controller.revision();
    /* The palette is read here so a change of appearance re-reads the bar's
     * colour and its glow: a token resolves to the appearance shown. */
    void palette.caret;
    void palette.primary;
    const box = controller.placement();
    if (box === null) {
      if (shown) {
        shown = false;
        stopBlink();
        stopRest();
        void glide.stop();
        glide.set(0);
        glideMs = 0;
        glideFrom = 0;
        glideTo = 0;
        drawnX = null;
        drawnY = null;
      }
      return;
    }
    const how = controller.kind();
    const moveOrigin = controller.moveOrigin();
    const reclassified = moveOrigin !== null && moveOrigin.reclassified;
    const sameLine = reclassified
      ? Math.abs(box.y - moveOrigin.y) < 0.5
      : drawnX !== null && drawnY !== null && Math.abs(box.y - drawnY) < 0.5;
    const ms = duration(CARET_GLIDE_MS);
    const from = reclassified ? moveOrigin.x : glideNow();
    if (sameLine && (reclassified || drawnX !== null) && how === "pointer" && from !== box.x && ms > 0) {
      /* The bar is laid at its new x at once and the transform carries the
       * offset from where it was drawn to zero: Alma's 120ms transition, run
       * natively. A glide already running is caught where it is, as Alma's
       * second click does. */
      void glide.stop();
      glide.set(from - box.x);
      void glide.timing(0, { duration: ms, easing: EASE_NATIVE.settle });
      glideFrom = from;
      glideTo = box.x;
      glideAt = Date.now();
      glideMs = ms;
    } else {
      void glide.stop();
      glide.set(0);
      glideMs = 0;
      glideFrom = box.x;
      glideTo = box.x;
    }
    drawnX = box.x;
    drawnY = box.y;
    shown = true;
    startBlink();
  });

  cleanup(() => {
    stopRest();
    void blink.stop();
    void glide.stop();
  });

  const bar = () => controller.placement();
  const caretColor = () => palette.caret;
  const glowColor = () => withAlpha(palette.primary, CARET_GLOW_ALPHA);

  return (
    <View
      testID="composer-caret-layer"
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
      }}
    >
      <Each of={controller.trails()} key={(trail) => trail.id}>
        {(trail) => <CaretTrailView trail={trail()} done={() => controller.removeTrail(trail().id)} />}
      </Each>
      <If when={bar()}>
        {(current) => (
          <View
            testID="composer-caret"
            accessibilityElementsHidden
            style={{
              position: "absolute",
              left: current().x,
              top: current().y,
              width: CARET_WIDTH,
              height: current().height,
              borderRadius: CARET_RADIUS,
              backgroundColor: caretColor(),
              boxShadow: [{ x: 0, y: 0, blur: CARET_GLOW_BLUR, spread: 0, color: glowColor() }],
              opacity: blink,
              transform: [{ translateX: glide }],
              pointerEvents: "none",
            }}
          />
        )}
      </If>
    </View>
  );
}
