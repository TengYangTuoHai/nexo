/** A thought body opens at its end, whether the thought is still being written
 * or finished. Run with `./scripts/test.sh tests/think-open.test.tsx`. */
import { expect, open, test } from "nsh/test";

/** How far short of the box's end the last line may rest: the body's own
 * padding and the layout's rounding, not a gap a reader sees. */
const END_SLACK = 12;

test("a finished thought opens at its end", async () => {
  const app = await open("./support/think-row-probe.tsx", { platform: "macos", width: 720, height: 640, clock: {} });
  await app.waitFor("id:probe");

  await app.press("id:think-row-done");
  const box = app.layout("id:think-scroll-done");
  const text = app.layout("id:think-details-done");
  if (box === null || text === null) throw new Error("the opened body is not laid out");

  expect(text.clipped).toBe(true);
  expect(text.y).toBeLessThan(box.y);
  expect(Math.abs(box.y + box.height - (text.y + text.height))).toBeLessThanOrEqual(END_SLACK);
});

test("a running thought opens at its end", async () => {
  const app = await open("./support/think-row-probe.tsx", { platform: "macos", width: 720, height: 640, clock: {} });
  await app.waitFor("id:probe");

  await app.press("id:thinking-row");
  const box = app.layout("id:think-scroll-probe");
  const text = app.layout("id:think-details-probe");
  if (box === null || text === null) throw new Error("the opened body is not laid out");

  expect(text.clipped).toBe(true);
  expect(text.y).toBeLessThan(box.y);
  expect(Math.abs(box.y + box.height - (text.y + text.height))).toBeLessThanOrEqual(END_SLACK);
});
