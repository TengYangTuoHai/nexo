/**
 * The app's motion: the durations, curves, distances and scales a state change
 * uses, and what reduced motion does to them.
 *
 * Like the palette, the values are one set that the UI reads, so a change to the
 * app's tempo is one edit rather than a hunt through the presenters. Unlike the
 * palette they cannot live in `nsh.json`: that file carries color and font only,
 * and a duration has to be a number a `transitionDuration` or a
 * `LayoutAnimation.configureNext` receives, which is the app's decision, not the
 * engine's. A component naming a number is what this file replaces — a hand-tuned
 * 120 here and 140 there is the same gesture performed at four tempos.
 *
 * The tempo is calm on purpose: this is a desktop tool read all day, so pointer
 * feedback stays under 200ms and only a panel reveal runs longer. Leaving is
 * faster than entering.
 */

import { reduceMotion } from "nsh";

/** The three tempos the app moves at. `instant` is the fastest thing that is still
 * an animation — a hover wash, a color change, a press settling — and below it a
 * change reads as a glitch rather than a move. A panel sliding in takes `base`, the
 * one tempo longer than pointer feedback, because it moves a whole window's worth of
 * frames. A reveal longer than that is not in the app: nothing here enters
 * unhurriedly, and `slow`/`slower` were left out with it rather than kept as a
 * suggestion for a screen that has not asked for one. */
export const MOTION = {
  instant: 120,
  fast: 180,
  base: 240,
} as const;

/** The curves. `settle` is a press: it leaves fast and stops without bouncing. A
 * thing moving between two places — a disclosure glyph rotating, a rail entry
 * shifting — takes `inOut`; a thing arriving or being revealed takes `out`. A thing
 * that only leaves (`in`) is not in the app: every exit here is the same
 * transition running backwards, which is why NSH animates a state style both ways. */
export const EASE = {
  settle: "cubic-bezier(0.22, 1, 0.36, 1)",
  out: "ease-out",
  inOut: "ease-in-out",
  linear: "linear",
} as const;

/** The same two curves in the vocabulary NSH's animator takes (`Plot` motion),
 * for native drawing that does not read CSS strings. */
export const EASE_NATIVE = {
  out: "easeOut",
  inOut: "easeInOut",
  settle: [0.22, 1, 0.36, 1] as [number, number, number, number],
} as const;

/** The press. A control answers a press by shrinking a little: enough to feel under
 * the pointer, not enough to move what is beside it. A control with an area to move
 * (a button, a segment, a rail entry) presses by `press`; a bare icon, whose whole
 * body is a glyph, presses by `icon` — the same gesture over a smaller area, so the
 * same amount would read as a jerk. Those two are the whole set: a third amount would
 * make a control read as a different kind of control. */
export const SCALE = { press: 0.97, icon: 0.95 } as const;

/**
 * A duration for a `transitionDuration` or a `LayoutAnimation`.
 *
 * Reduced motion is decided here rather than at each call site, because the rule
 * is the same everywhere and a presenter's own check is a rule a later edit can
 * forget. Only the time-based kinds pass through: NSH settles a
 * `createMotion`'s enter and exit by itself, and a driver an app started
 * on purpose plays as written (see the loops' `reduceMotion()` guard), so this
 * function is not the whole policy — it is the half that covers transitions and
 * layout animations, which NSH leaves to the app.
 */
export function duration(ms: number): number {
  return reduceMotion() ? 0 : ms;
}

/** Whether a movement the app asks for — a scroll to a turn — should animate.
 * A reader who asked for less motion gets the destination at once. */
export function motionAllowed(): boolean {
  return !reduceMotion();
}

/** Whether a continuous effect — a sweep, a shimmer, a breathing caret — should
 * run at all. A user who asked for less motion gets the same text at rest: what
 * is live stays said in the label's words, so the sweep carries no information
 * reduced motion would lose. */
export function loops(): boolean {
  return !reduceMotion();
}
