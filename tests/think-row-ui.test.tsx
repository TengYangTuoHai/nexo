/** The Think row's opened body: a thought shows its newest lines as it opens,
 * whether it is still being written or done, and the lines that follow a
 * running one stay in view. Run with
 * `scripts/test.sh tests/think-row-ui.test.tsx --target macos` for the shots. */
import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** How far short of the box's end the last line may rest: the body's own
 * padding and the layout's rounding, not a gap a reader sees. */
const END_SLACK = 12;

test("an opened thought rests at its end, and the lines that follow keep it there", async () => {
  const app = await open("./support/think-row-probe.tsx", { platform: "macos", width: 720, height: 640 });
  await app.waitFor("id:probe");
  expect(app.shows("id:think-details-probe")).toBe(false);

  await app.press("id:thinking-row");
  await app.waitFor("id:think-details-probe");

  const box = app.layout("id:think-scroll-probe");
  const text = app.layout("id:think-details-probe");
  if (box === null || text === null) throw new Error("the opened body is not laid out");
  const end = box.y + box.height;

  // The newest lines show: the text begins above the box and ends with it.
  expect(text.clipped).toBe(true);
  expect(text.y).toBeLessThan(box.y);
  expect(Math.abs(end - (text.y + text.height))).toBeLessThanOrEqual(END_SLACK);
  await app.screenshot("shots/think-row-1-open.png");

  await app.press("id:probe-more");
  const followed = app.layout("id:think-details-probe");
  if (followed === null) throw new Error("the body went away");
  expect(Math.abs(end - (followed.y + followed.height))).toBeLessThanOrEqual(END_SLACK);
  await app.screenshot("shots/think-row-2-follow.png");

  await app.press("id:think-collapse-probe");
  await app.waitFor("id:think-details-probe", { state: "gone" });
});

test("the thought a turn is writing opens at its end in the transcript", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await openLocalDraft(app);
  await app.type("id:composer-input", "answer with a long thought");
  await app.press("id:composer-send");

  await app.waitFor("id:thinking-row", { timeout: 30000 });
  await app.waitUntil(() => app.texts().some((text) => text.includes("Step 40")), { timeout: 30000 });
  await app.press("id:thinking-row");
  await app.waitFor("text:Show less");
  await app.screenshot("shots/think-row-3-turn.png");
}, 120_000);

test("a finished thought opens at its end too", async () => {
  const app = await open("./support/think-row-probe.tsx", { platform: "macos", width: 720, height: 640 });
  await app.waitFor("id:probe");
  expect(app.shows("id:think-details-done")).toBe(false);

  await app.press("id:think-row-done");
  await app.waitFor("id:think-details-done");

  const box = app.layout("id:think-scroll-done");
  const text = app.layout("id:think-details-done");
  if (box === null || text === null) throw new Error("the opened body is not laid out");

  // No longer running: the newest lines show on the first frame all the same.
  expect(text.clipped).toBe(true);
  expect(text.y).toBeLessThan(box.y);
  expect(Math.abs(box.y + box.height - (text.y + text.height))).toBeLessThanOrEqual(END_SLACK);
  await app.screenshot("shots/think-row-4-finished.png");

  await app.press("id:think-collapse-done");
  await app.waitFor("id:think-details-done", { state: "gone" });
});
