/** The composer caret's rules, apart from the view: which move snaps, which
 * trails, which glides, and the box a trail fills. */
import { expect, test } from "nsh/test";
import {
  CARET_FAST_TYPING_MS,
  CARET_POINTER_WINDOW_MS,
  CARET_PREDICT_MAX,
  CARET_TRAIL_MAX_WIDTH,
  caretPointerMove,
  caretTrail,
  caretTypedMove,
} from "../src/caretMotion";
import { createComposerCaret } from "../src/composerCaret";

test("a fast, small keystroke is predicted and snaps with no trail", () => {
  expect(caretTypedMove("a", "ab", 40)).toBe("typed");
  /* Burst events in the same millisecond (IME / fast repeat) are still predicted. */
  expect(caretTypedMove("a", "ab", 0)).toBe("typed");
  /* An input method commits two characters at once: still predicted. */
  expect(caretTypedMove("", "你好", CARET_FAST_TYPING_MS - 1)).toBe("typed");
  /* A surrogate pair is one code point, as the text system counts it. */
  expect(caretTypedMove("", "😀", 50)).toBe("typed");
});

test("the first keystroke, slow typing and a paste glide and trail", () => {
  expect(caretTypedMove("", "a", null)).toBe("pointer");
  expect(caretTypedMove("a", "ab", CARET_FAST_TYPING_MS)).toBe("pointer");
  expect(caretTypedMove("a", "ab", CARET_FAST_TYPING_MS + 80)).toBe("pointer");
  /* More than the predicted size is a paste, however fast. */
  expect(caretTypedMove("", "hello", 10)).toBe("pointer");
  expect(caretTypedMove("", "a".repeat(CARET_PREDICT_MAX + 1), 10)).toBe("pointer");
  /* A line break changes the line count: the caret snaps when it is placed. */
  expect(caretTypedMove("a", "a\n", 10)).toBe("pointer");
});

test("a slow shrink is Backspace's key move: snap with a trail, no glide", () => {
  expect(caretTypedMove("ab", "a", 200)).toBe("key");
  expect(caretTypedMove("ab", "a", null)).toBe("key");
  expect(caretTypedMove("你好", "你", CARET_FAST_TYPING_MS)).toBe("key");
  /* A fast shrink is still predicted: the text is arriving as quickly as a
   * keystroke does, so it snaps with no trail. */
  expect(caretTypedMove("ab", "a", 40)).toBe("typed");
});

test("a caret move without a text change is the pointer's right after a press, else a caret key's", () => {
  expect(caretPointerMove(0)).toBe("pointer");
  expect(caretPointerMove(CARET_POINTER_WINDOW_MS - 1)).toBe("pointer");
  expect(caretPointerMove(CARET_POINTER_WINDOW_MS)).toBe("key");
  expect(caretPointerMove(null)).toBe("key");
});

test("a trail fills the gap between the two carets, capped, shrinking toward the new one", () => {
  /* Moving right: the trail ends at the new caret and shrinks from the left. */
  expect(caretTrail(10, 30)).toEqual({ x: 10, width: 20, right: true });
  /* Moving left: the trail starts at the new caret and shrinks from the right. */
  expect(caretTrail(30, 10)).toEqual({ x: 10, width: 20, right: false });
  /* A long jump is capped at the largest trail. */
  expect(caretTrail(0, 400)).toEqual({ x: 400 - CARET_TRAIL_MAX_WIDTH, width: CARET_TRAIL_MAX_WIDTH, right: true });
  expect(caretTrail(400, 0)).toEqual({ x: 0, width: CARET_TRAIL_MAX_WIDTH, right: false });
  /* A move too short to read as one leaves no trail. */
  expect(caretTrail(10, 11)).toBe(null);
  expect(caretTrail(10, 10)).toBe(null);
});

test("reclassifying AppKit caret-before-text preserves trail and glide origin, and blur resets stale state", () => {
  const caret = createComposerCaret(14);
  const boxAt = (x: number) => ({ origin: { x, y: 10 }, size: { width: 2, height: 20 } });

  caret.focus();
  caret.caretMoved(boxAt(10));
  expect(caret.placement()?.x).toBe(10);

  /* AppKit reports caretMoved before textChanged on a paste: provisionally
   * classified as "key" with a trail, then reclassified to "pointer" 1ms later. */
  caret.caretMoved(boxAt(80));
  expect(caret.kind()).toBe("key");
  caret.textChanged("", "hello world");
  expect(caret.kind()).toBe("pointer");
  expect(caret.trails().length).toBe(1);
  expect(caret.moveOrigin()).toMatchObject({ x: 10, reclassified: true });

  /* Blur clears placement, trails and prior coordinates so refocusing does not
   * flash the old position or draw a phantom trail. */
  caret.blur();
  expect(caret.placement()).toBe(null);
  expect(caret.trails().length).toBe(0);

  caret.focus();
  expect(caret.placement()).toBe(null);
  caret.pointerPressed();
  caret.caretMoved(boxAt(20));
  expect(caret.kind()).toBe("snap");
  expect(caret.trails().length).toBe(0);
});
