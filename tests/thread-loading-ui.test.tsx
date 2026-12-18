import { expect, open, test } from "nsh/test";

/** A conversation being read shows its loading placeholder until the snapshot
 * lands; the read is held open by the probe. Run with
 * `scripts/test.sh tests/thread-loading-ui.test.tsx --target macos`. */

test("a conversation waiting for its snapshot shows the loading placeholder", async () => {
  const app = await open("./support/thread-loading-probe.tsx", {
    platform: "macos", width: 1100, height: 640, network: "live",
  });
  await app.waitFor("id:transcript-loading", { timeout: 20000 });
  expect(app.shows("id:transcript")).toBe(false);
  expect(app.shows("id:transcript-loading-placeholder")).toBe(true);
  expect(app.shows("id:transcript-loading-label")).toBe(true);
  expect(app.texts()).toContain("Loading conversation…");
  await app.screenshot("shots/thread-loading-light.png");

  await app.waitFor("id:transcript >> text:The conversation arrived", { timeout: 15000 });
  expect(app.shows("id:transcript-loading")).toBe(false);
  await app.screenshot("shots/thread-loading-loaded.png");
}, 60_000);

test("the loading placeholder rests still under reduced motion, in the dark appearance", async () => {
  const app = await open("./support/thread-loading-probe.tsx", {
    platform: "macos", width: 1100, height: 640, network: "live",
    colorScheme: "dark", reducedMotion: true,
  });
  await app.waitFor("id:transcript-loading", { timeout: 20000 });
  expect(app.shows("id:transcript-loading-placeholder")).toBe(true);
  expect(app.viewStyle("id:transcript-loading-placeholder")?.opacity).toBe(1);
  await app.screenshot("shots/thread-loading-dark-reduced.png");
}, 60_000);
