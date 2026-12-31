/**
 * How a sent message's words fly from the composer into their user bubble,
 * ported from Alma's `SendFlight` (iOS `Design/SendFlight.swift` and Android
 * `design/SendFlight.kt`).
 *
 * The words lift off from the composer's text box on a critically damped spring
 * (`response = 0.34s`, zero overshoot), swing horizontally ahead of the vertical
 * rise (`across = 1 - (1 - p)^3`), and grow their user bubble pill around them
 * mid-flight (`shown` over 0.25..0.6, `grow` over 0.3..0.8).
 *
 * This module holds only the pure decisions and geometry math, with no views
 * and no timers, so every rule can be tested apart from the drawing layer.
 */

export interface FlightRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlightCorners {
  topRight: number;
  bottomRight: number;
}

export interface FlightPillScale {
  minScaleX: number;
  spanScaleX: number;
  minScaleY: number;
  spanScaleY: number;
}

/** Words worth flying: typed prompts, not pasted pages. */
export const SEND_FLIGHT_MAX_CHARS = 600;
/** Prompts longer than 8 lines collapse in the transcript, so they do not fly. */
export const SEND_FLIGHT_MAX_LINES = 8;

/** If no bubble reports its frame by then, land so words never hang. */
export const SEND_FLIGHT_FIND_MS = 450;
/** Hard cap: however the flight goes, it is down by then. */
export const SEND_FLIGHT_CAP_MS = 2000;

/** Critically damped spring response (seconds): ~55% at 100ms, ~94% at 250ms,
 * zero overshoot (measured off Alma's `SendFlight`). */
export const SEND_FLIGHT_RESPONSE_S = 0.34;
/** Target blend response (seconds) when a bubble is found mid-flight. */
export const SEND_FLIGHT_JOIN_RESPONSE_S = 0.18;

/** Native spring parameters (`mass = 1`) matching critically damped responses. */
export const SEND_FLIGHT_STIFFNESS = ((2 * Math.PI) / SEND_FLIGHT_RESPONSE_S) ** 2;
export const SEND_FLIGHT_DAMPING = 2 * Math.sqrt(SEND_FLIGHT_STIFFNESS);
export const SEND_FLIGHT_JOIN_STIFFNESS = ((2 * Math.PI) / SEND_FLIGHT_JOIN_RESPONSE_S) ** 2;
export const SEND_FLIGHT_JOIN_DAMPING = 2 * Math.sqrt(SEND_FLIGHT_JOIN_STIFFNESS);

/** A target found within this window of launch snaps without a mid-flight blend,
 * matching Alma's `foundAtStart = p < 0.02`. */
export const SEND_FLIGHT_START_GRACE_MS = 32;

/** Initial upward guess above the composer until the target bubble measures. */
export const SEND_FLIGHT_GUESS_LIFT = 96;
/** Never fly down into or behind the composer / software keyboard. */
export const SEND_FLIGHT_FLOOR_GAP = 24;

/** Progress ranges over which the bubble pill fades in and expands around text. */
export const SEND_FLIGHT_SHOWN_START = 0.25;
export const SEND_FLIGHT_SHOWN_END = 0.6;
export const SEND_FLIGHT_GROW_START = 0.3;
export const SEND_FLIGHT_GROW_END = 0.8;

/** Sub-point cushion on the flying text box width so layout rounding never
 * wraps the final word onto an extra line compared to the real bubble. */
export const SEND_FLIGHT_TEXT_WIDTH_EPS = 1;

/** User message bubble metrics shared between `src/transcript.tsx` and
 * `src/sendFlightLayer.tsx`, so the flying pill lands with identical padding,
 * corner radii and typography. */
export const USER_BUBBLE_PADDING_X = 16;
export const USER_BUBBLE_PADDING_Y = 10;
export const USER_BUBBLE_RADIUS = 16;
export const USER_BUBBLE_ANDROID_RADIUS = 20;
export const USER_BUBBLE_JOINT_RADIUS = 6;
export const USER_BUBBLE_FONT_SIZE = 14;
export const USER_BUBBLE_LINE_HEIGHT = 22.75;

const BLANK_LINE = /\n[ \t]*\n/;
const HEADING_LINE = /^[ \t]{0,3}#{1,6}[ \t]/m;
const BLOCKQUOTE_LINE = /^[ \t]{0,3}>/m;
const LIST_LINE = /^[ \t]{0,3}(?:[-*+]|\d+[.)])[ \t]/m;
const RULE_LINE = /^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/m;
const LINK_OR_URL = /!?\[[^\]\n]+\]\([^)\n]+\)|https?:\/\/|<https?:\/\//i;
const INLINE_EMPHASIS =
  /\*\*[^\s*]|__[^\s_]|~~[^\s~]|(?:^|[^\w])\*[^\s*][^*\n]*\*(?:$|[^\w])|(?:^|[^\w])_[^\s_][^_\n]*_(?:$|[^\w])/;
const TABLE_SEPARATOR = /^[ \t]*\|?[ \t]*[-:]+[ \t]*(?:\|[ \t]*[-:]+[ \t]*)+\|?[ \t]*$/m;

/** Whether `text` renders in the user bubble as plain prose matching the
 * composer's text, rather than rich Markdown blocks or a collapsed prompt. */
export function sendFlightEligible(text: string): boolean {
  if (text.length === 0 || text.length > SEND_FLIGHT_MAX_CHARS) return false;
  if (text.split("\n").length > SEND_FLIGHT_MAX_LINES) return false;
  if (text.includes("`")) return false;
  if (BLANK_LINE.test(text)) return false;
  if (HEADING_LINE.test(text)) return false;
  if (BLOCKQUOTE_LINE.test(text)) return false;
  if (LIST_LINE.test(text)) return false;
  if (RULE_LINE.test(text)) return false;
  if (LINK_OR_URL.test(text)) return false;
  if (INLINE_EMPHASIS.test(text)) return false;
  if (TABLE_SEPARATOR.test(text)) return false;
  return true;
}

/** Exact analytical critically damped spring value at `tSec` for `responseSec`. */
export function criticallyDampedSpring(
  tSec: number,
  responseSec: number = SEND_FLIGHT_RESPONSE_S,
): number {
  if (tSec <= 0 || responseSec <= 0) return 0;
  const w = ((2 * Math.PI) / responseSec) * tSec;
  return 1 - (1 + w) * Math.exp(-w);
}

/** Cubic Hermite smoothstep clamped to `[0, 1]`. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Piecewise-linear sample points for `AnimatedNode.interpolate` matching
 * `smoothstep(edge0, edge1, p)` without per-frame JS callbacks. */
export function smoothstepStops(
  edge0: number,
  edge1: number,
  segments = 6,
): { inputRange: number[]; outputRange: number[] } {
  const inputRange: number[] = [];
  const outputRange: number[] = [];
  for (let i = 0; i <= segments; i += 1) {
    const x = edge0 + ((edge1 - edge0) * i) / segments;
    inputRange.push(x);
    outputRange.push(smoothstep(edge0, edge1, x));
  }
  return { inputRange, outputRange };
}

/** Horizontal lead curve: words swing over to the bubble's side early, then rise. */
export function sendFlightAcross(progress: number): number {
  const p = Math.max(0, Math.min(1, progress));
  return 1 - (1 - p) ** 3;
}

/** Whether `rect` is laid out with positive size. */
export function isValidFlightRect(rect: FlightRect | null | undefined): rect is FlightRect {
  return (
    rect !== null &&
    rect !== undefined &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 1 &&
    rect.height > 1
  );
}

/** Compares two rects within `eps` points to ignore sub-pixel layout jitter. */
export function sendFlightRectEqual(
  a: FlightRect | null,
  b: FlightRect | null,
  eps = 0.5,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    Math.abs(a.x - b.x) <= eps &&
    Math.abs(a.y - b.y) <= eps &&
    Math.abs(a.width - b.width) <= eps &&
    Math.abs(a.height - b.height) <= eps
  );
}

/** Initial guess delta above the composer before the real bubble reports its rect. */
export function sendFlightGuessDelta(from: FlightRect): { dx: number; dy: number } {
  return {
    dx: 0,
    dy: -(from.height + SEND_FLIGHT_GUESS_LIFT),
  };
}

/** The words' destination rect inside the user bubble, clamped so words never
 * dip down below the composer while a new list row is still scrolling into view. */
export function sendFlightTargetTextRect(
  target: FlightRect,
  from: FlightRect,
  floorAnchorY: number,
  insetX: number,
  insetY: number,
): FlightRect {
  const innerWidth = Math.max(1, target.width - insetX * 2);
  const innerHeight = Math.max(1, target.height - insetY * 2);
  const floorY = Math.max(from.y, floorAnchorY) - from.height - SEND_FLIGHT_FLOOR_GAP;
  return {
    x: target.x + insetX,
    y: Math.min(target.y + insetY, floorY),
    width: innerWidth,
    height: innerHeight,
  };
}

/** Scale bounds for expanding the pill background from tightly wrapping the
 * words (`grow = 0`) to the full padded bubble (`grow = 1`). */
export function sendFlightPillScales(
  bubbleWidth: number,
  bubbleHeight: number,
  insetX: number,
  insetY: number,
): FlightPillScale {
  const safeW = Math.max(1, bubbleWidth);
  const safeH = Math.max(1, bubbleHeight);
  const minScaleX = Math.max(0.2, Math.min(1, (safeW - insetX * 2) / safeW));
  const minScaleY = Math.max(0.2, Math.min(1, (safeH - insetY * 2) / safeH));
  return {
    minScaleX,
    spanScaleX: 1 - minScaleX,
    minScaleY,
    spanScaleY: 1 - minScaleY,
  };
}
