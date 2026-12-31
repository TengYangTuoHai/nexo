/** Pure math and state machine tests for Alma-ported `SendFlight`
 * (`src/sendFlightMotion.ts` and `src/sendFlight.ts`). */
import { Animated } from "nsh";
import { expect, test } from "nsh/test";
import {
  criticallyDampedSpring,
  SEND_FLIGHT_CAP_MS,
  SEND_FLIGHT_DAMPING,
  SEND_FLIGHT_FIND_MS,
  SEND_FLIGHT_FLOOR_GAP,
  SEND_FLIGHT_MAX_CHARS,
  SEND_FLIGHT_RESPONSE_S,
  SEND_FLIGHT_STIFFNESS,
  sendFlightAcross,
  sendFlightEligible,
  sendFlightPillScales,
  sendFlightTargetTextRect,
  smoothstep,
  smoothstepStops,
  USER_BUBBLE_PADDING_X,
  USER_BUBBLE_PADDING_Y,
} from "../src/sendFlightMotion";
import { createSendFlight } from "../src/sendFlight";

const FIELD = { x: 40, y: 620, width: 520, height: 20 };
const BUBBLE = { x: 380, y: 420, width: 180, height: 42 };

test("only short, plain prose prompts are eligible to fly", () => {
  expect(sendFlightEligible("Where did we leave the release?")).toBe(true);
  expect(sendFlightEligible("帮我看一下 send_flight 的状态切换")).toBe(true);
  expect(sendFlightEligible("first line\nsecond line")).toBe(true);
  expect(sendFlightEligible("x".repeat(SEND_FLIGHT_MAX_CHARS))).toBe(true);

  expect(sendFlightEligible("")).toBe(false);
  expect(sendFlightEligible("x".repeat(SEND_FLIGHT_MAX_CHARS + 1))).toBe(false);
  expect(sendFlightEligible("a\nb\nc\nd\ne\nf\ng\nh\ni")).toBe(false);
  expect(sendFlightEligible("para one\n\npara two")).toBe(false);
  expect(sendFlightEligible("run `ls` there")).toBe(false);
  expect(sendFlightEligible("```\ncode\n```")).toBe(false);
  expect(sendFlightEligible("# Heading")).toBe(false);
  expect(sendFlightEligible("> quoted line")).toBe(false);
  expect(sendFlightEligible("- item one\n- item two")).toBe(false);
  expect(sendFlightEligible("1. first item")).toBe(false);
  expect(sendFlightEligible("check https://example.com")).toBe(false);
  expect(sendFlightEligible("open [docs](https://example.com)")).toBe(false);
  expect(sendFlightEligible("make this **bold**")).toBe(false);
  expect(sendFlightEligible("keep _italic_ out")).toBe(false);
  expect(sendFlightEligible("| a | b |\n| --- | --- |")).toBe(false);
});

test("critically damped spring matches Alma's response with zero overshoot", () => {
  expect(criticallyDampedSpring(0, SEND_FLIGHT_RESPONSE_S)).toBe(0);
  expect(criticallyDampedSpring(0.1, SEND_FLIGHT_RESPONSE_S)).toBeCloseTo(0.55, 1);
  expect(criticallyDampedSpring(0.25, SEND_FLIGHT_RESPONSE_S)).toBeCloseTo(0.94, 1);

  const samples = Animated.sampleSpring(
    { from: 0, toValue: 1, stiffness: SEND_FLIGHT_STIFFNESS, damping: SEND_FLIGHT_DAMPING, mass: 1 },
    60,
  );
  expect(samples.length).toBeGreaterThan(15);
  expect(samples.length).toBeLessThan(60);
  let prev = 0;
  for (const value of samples) {
    expect(value).toBeGreaterThanOrEqual(prev - 1e-4);
    expect(value).toBeLessThanOrEqual(1.001);
    prev = value;
  }
  /* Frame 6 (~100ms) ~55%, frame 15 (~250ms) ~94%. */
  expect(samples[6]!).toBeCloseTo(0.55, 1);
  expect(samples[15]!).toBeCloseTo(0.94, 1);
});

test("horizontal lead, smoothstep, floor clamp, and pill scale geometry", () => {
  expect(sendFlightAcross(0)).toBe(0);
  expect(sendFlightAcross(0.5)).toBeCloseTo(0.875, 5);
  expect(sendFlightAcross(1)).toBe(1);

  expect(smoothstep(0.3, 0.8, 0.1)).toBe(0);
  expect(smoothstep(0.3, 0.8, 0.9)).toBe(1);
  expect(smoothstep(0.3, 0.8, 0.55)).toBeCloseTo(0.5, 5);

  const stops = smoothstepStops(0.25, 0.6, 6);
  expect(stops.inputRange[0]).toBeCloseTo(0.25, 5);
  expect(stops.inputRange[6]).toBeCloseTo(0.6, 5);
  expect(stops.outputRange[0]).toBe(0);
  expect(stops.outputRange[6]).toBe(1);

  /* Normal target above composer keeps its inset position. */
  const normal = sendFlightTargetTextRect(
    BUBBLE,
    FIELD,
    FIELD.y,
    USER_BUBBLE_PADDING_X,
    USER_BUBBLE_PADDING_Y,
  );
  expect(normal).toEqual({
    x: BUBBLE.x + USER_BUBBLE_PADDING_X,
    y: BUBBLE.y + USER_BUBBLE_PADDING_Y,
    width: BUBBLE.width - USER_BUBBLE_PADDING_X * 2,
    height: BUBBLE.height - USER_BUBBLE_PADDING_Y * 2,
  });

  /* Row temporarily laid out below the composer clamps above the composer. */
  const below = sendFlightTargetTextRect(
    { ...BUBBLE, y: 700 },
    FIELD,
    FIELD.y,
    USER_BUBBLE_PADDING_X,
    USER_BUBBLE_PADDING_Y,
  );
  expect(below.y).toBe(FIELD.y - FIELD.height - SEND_FLIGHT_FLOOR_GAP);

  /* Keyboard dismissal lowers the live composer: floor follows it down so the
   * landing spot reaches the real lowered bubble. */
  const lowered = sendFlightTargetTextRect(
    { ...BUBBLE, y: 680 },
    FIELD,
    780,
    USER_BUBBLE_PADDING_X,
    USER_BUBBLE_PADDING_Y,
  );
  expect(lowered.y).toBe(680 + USER_BUBBLE_PADDING_Y);

  const scales = sendFlightPillScales(BUBBLE.width, BUBBLE.height, USER_BUBBLE_PADDING_X, USER_BUBBLE_PADDING_Y);
  expect(scales.minScaleX + scales.spanScaleX).toBeCloseTo(1, 5);
  expect(scales.minScaleY + scales.spanScaleY).toBeCloseTo(1, 5);
  expect(scales.minScaleX).toBeLessThan(1);
  expect(scales.minScaleY).toBeLessThan(1);
});

test("state machine hides echo, survives durable messageId handoff, and lands cleanly", () => {
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  let clock = 1000;
  const flight = createSendFlight({
    allowed: () => true,
    now: () => clock,
    setTimer: (fn, ms) => {
      const entry = { fn, ms, cleared: false };
      timers.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (handle) => {
      (handle as unknown as { cleared: boolean }).cleared = true;
    },
  });

  const id = flight.prepare({
    token: "tok-1",
    key: "local-submission:tok-1",
    text: "hello",
    from: FIELD,
    threadId: null,
    excludeKeys: ["old-msg"],
  });
  expect(id).toBe(1);
  expect(flight.current()?.phase).toBe("preparing");
  expect(flight.hides("local-submission:tok-1", "hello")).toBe(true);
  expect(flight.hides("old-msg", "hello")).toBe(false);
  /* A brand-new durable message arriving before RPC `accepted` is hidden on
   * frame 0 when its text matches and it was not already present. */
  expect(flight.hides("msg-1", "hello")).toBe(true);
  expect(flight.hides("msg-1", "other")).toBe(false);

  /* Echo reports its frame while waiting on admission. */
  flight.reportTarget("local-submission:tok-1", BUBBLE, { topRight: 16, bottomRight: 16 });
  expect(flight.current()?.target).toEqual(BUBBLE);

  /* Admission aliases durable server messageId and newly created threadId. */
  flight.alias("tok-1", "msg-1", "thread-42");
  expect(flight.hides("local-submission:tok-1")).toBe(true);
  expect(flight.hides("msg-1")).toBe(true);

  /* Promoting draft to thread-42 preserves the flight. */
  flight.landForThreadSwitch("thread-42");
  expect(flight.current()?.id).toBe(1);

  /* Launching enters flying phase and arms find + cap timers. */
  expect(flight.launch("tok-1", FIELD)).toBe(true);
  expect(flight.current()?.phase).toBe("flying");
  expect(timers.map((t) => t.ms)).toEqual([SEND_FLIGHT_FIND_MS, SEND_FLIGHT_CAP_MS]);

  /* Local echo unmounts when projection replaces it with msg-1: flight continues! */
  flight.vanished("local-submission:tok-1");
  expect(flight.current()?.keys).toEqual(["msg-1"]);
  expect(flight.hides("msg-1")).toBe(true);

  /* Landing reveals msg-1 and clears timers. */
  flight.land(1);
  expect(flight.current()).toBeNull();
  expect(flight.hides("msg-1")).toBe(false);
  expect(timers.every((t) => t.cleared)).toBe(true);
});

test("timeouts, superseded launches, steer claim isolation, and reduced motion", () => {
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  let allow = true;
  const flight = createSendFlight({
    allowed: () => allow,
    setTimer: (fn, ms) => {
      const entry = { fn, ms, cleared: false };
      timers.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (handle) => {
      (handle as unknown as { cleared: boolean }).cleared = true;
    },
  });

  /* Find timeout lands a flight whose bubble never reported. */
  flight.startDirect({ token: "t1", key: "k1", text: "first", from: FIELD, threadId: "th-1" });
  expect(flight.current()?.id).toBe(1);
  timers[0]!.fn();
  expect(flight.current()).toBeNull();

  /* Stale land(oldId) never lands a newer flight. */
  const first = flight.startDirect({ token: "t2", key: "k2", text: "one", from: FIELD, threadId: "th-1" });
  const second = flight.startDirect({ token: "t3", key: "k3", text: "two", from: FIELD, threadId: "th-1" });
  expect(second).not.toBe(first);
  flight.land(first!);
  expect(flight.current()?.text).toBe("two");

  /* Switching to another thread lands the active flight. */
  flight.landForThreadSwitch("th-2");
  expect(flight.current()).toBeNull();

  /* Steer claim ignores pre-existing rows with identical text. */
  flight.prepare({
    token: "steer-1",
    text: "ok",
    from: FIELD,
    threadId: "th-2",
    excludeKeys: ["pending:old"],
  });
  expect(flight.claim("pending:old", "ok")).toBe(false);
  expect(flight.claim("pending:new", "different")).toBe(false);
  expect(flight.claim("pending:new", "ok")).toBe(true);
  expect(flight.claim("pending:second", "ok")).toBe(false);
  expect(flight.hides("pending:new")).toBe(true);
  /* Cell recycling while preparing never aborts before launch. */
  flight.vanished("pending:new");
  expect(flight.current()?.phase).toBe("preparing");
  expect(flight.launch("steer-1", FIELD)).toBe(true);
  flight.vanished("pending:new");
  expect(flight.current()).toBeNull();

  /* Reduced motion never starts a flight. */
  allow = false;
  expect(flight.startDirect({ token: "rm", key: "krm", text: "still", from: FIELD, threadId: "th-2" })).toBeNull();
  expect(flight.hides("krm")).toBe(false);
});
