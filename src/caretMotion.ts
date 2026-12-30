/** How the composer's custom caret moves, as Alma's composer caret decides it:
 * a fast, small keystroke is predicted and snaps; anything slower or larger
 * glides and leaves a trail; Backspace is taken as a key move, which trails
 * without gliding.
 *
 * These are the decisions and the numbers they use, without a view or a clock,
 * so the rules can be read and tested apart from the drawing in
 * `src/composerCaret.tsx`. */

/** A move of the caret: what the presenter turns into a snap, a glide or a
 * trail. `snap` is for the first placement, a reflow or a line change. */
export type CaretMoveKind = "snap" | "typed" | "key" | "pointer";

/** Typing faster than this since the last keystroke counts as prediction: the
 * caret snaps with no trail, as the text around it is still arriving. */
export const CARET_FAST_TYPING_MS = 120;

/** The largest keystroke a predicted move can be (a character or two at once,
 * as an input method may commit). Anything larger is a paste or a rewrite. */
export const CARET_PREDICT_MAX = 2;

/** How long after a pointer press a caret move still counts as the pointer's
 * (the platform may report the new caret just after the release). */
export const CARET_POINTER_WINDOW_MS = 400;

/** How long a click's glide to the new caret takes. */
export const CARET_GLIDE_MS = 120;

/** How long a trail takes to shrink away and fade. */
export const CARET_TRAIL_MS = 180;

/** The largest trail a horizontal move leaves, in points. */
export const CARET_TRAIL_MAX_WIDTH = 96;

/** How far apart two trails must start, in milliseconds, so a run of fast
 * moves leaves a few soft trails rather than one per frame. */
export const CARET_TRAIL_MIN_GAP_MS = 32;

/** One blink cycle of the caret: solid, down to its low opacity, back. */
export const CARET_BLINK_MS = 1200;

/** After this long without the caret moving it rests solid instead of blinking. */
export const CARET_REST_MS = 8000;

/** The caret's blink draws on a lower clock than the display's, as a slow
 * pulse needs. */
export const CARET_BLINK_FRAME_RATE = 30;

/** The caret's bar: 2.5 points wide, 1.2em tall, corners rounded by one point. */
export const CARET_WIDTH = 2.5;
export const CARET_HEIGHT_EM = 1.2;
export const CARET_RADIUS = 1;

/** The glow around the caret, and how opaque it is. */
export const CARET_GLOW_BLUR = 4;
export const CARET_GLOW_ALPHA = 0.4;

/** A trail's strongest opacity, at the caret's edge. */
export const CARET_TRAIL_ALPHA = 0.6;

/** The caret's dimmest opacity in its blink. */
export const CARET_BLINK_LOW = 0.3;

/** The code points in `text`, so a surrogate pair counts once as the text
 * system's caret does. */
function runeCount(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/** The number of line breaks in `text`: two texts with the same count are on
 * the same number of lines. */
function breakCount(text: string): number {
  let count = 0;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) count += 1;
  return count;
}

/** How the caret moves when the text goes from `oldText` to `newText`, when
 * the previous input was `sinceLastInputMs` ago (`null` for the first one).
 *
 * Fast, small and on the same lines is a predicted keystroke: snap, no trail.
 * A slower shrink is Backspace or Delete: snap with a trail, no glide.
 * Anything else (the first keystroke, slow typing, a paste) glides and trails.
 * A move that changes the line count snaps when the caret is placed, whatever
 * the kind. */
export function caretTypedMove(
  oldText: string,
  newText: string,
  sinceLastInputMs: number | null,
): CaretMoveKind {
  const delta = runeCount(newText) - runeCount(oldText);
  const small = delta !== 0 && delta >= -CARET_PREDICT_MAX && delta <= CARET_PREDICT_MAX;
  const fast = sinceLastInputMs !== null && sinceLastInputMs >= 0 && sinceLastInputMs < CARET_FAST_TYPING_MS;
  const lines = breakCount(oldText) !== breakCount(newText);
  if (fast && small && !lines) return "typed";
  if (delta < 0) return "key";
  return "pointer";
}

/** How the caret moves when only its position changed (an arrow key, Home and
 * End, a click, a drag), `sincePressMs` after the pointer's press (`null` for
 * none). A recent press is the pointer's: the caret glides to where the press
 * put it; otherwise it is a caret key's: snap with a trail. */
export function caretPointerMove(sincePressMs: number | null): CaretMoveKind {
  if (sincePressMs !== null && sincePressMs >= 0 && sincePressMs < CARET_POINTER_WINDOW_MS) return "pointer";
  return "key";
}

/** A trail left by a horizontal move from `from` to `to`: the box it fills,
 * and which way it shrinks (towards the caret it ends at). `null` when the
 * move is too short to read as one. */
export interface CaretTrailGeometry {
  x: number;
  width: number;
  right: boolean;
}

export function caretTrail(
  from: number,
  to: number,
  maxWidth: number = CARET_TRAIL_MAX_WIDTH,
): CaretTrailGeometry | null {
  const distance = Math.abs(to - from);
  if (distance < 2) return null;
  const width = Math.min(distance, maxWidth);
  const right = to > from;
  return { x: right ? to - width : to, width, right };
}
