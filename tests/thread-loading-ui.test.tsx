import { expect, open, test } from "nsh/test";

/** A conversation being read shows its loading spinner until the snapshot
 * lands; the read is held open by the probe. Run with
 * `scripts/test.sh tests/thread-loading-ui.test.tsx --target macos`. */

test("a conversation waiting for its snapshot shows the loading state", async () => {
  const app = await open("./support/thread-loading-probe.tsx", {
    platform: "macos", width: 1100, height: 640, network: "live",
  });
  await app.waitFor("id:transcript-loading", { timeout: 20000 });
  expect(app.shows("id:transcript")).toBe(false);
  expect(app.shows("id:transcript-loading-spinner")).toBe(true);
  expect(app.shows("id:transcript-loading-label")).toBe(true);
  expect(app.texts()).toContain("Loading conversation…");
  await app.screenshot("shots/thread-loading-light.png");

  await app.waitFor("id:transcript >> text:The conversation arrived", { timeout: 15000 });
  expect(app.shows("id:transcript-loading")).toBe(false);
  await app.screenshot("shots/thread-loading-loaded.png");
}, 60_000);

test("the loading state stays readable under reduced motion, in the dark appearance", async () => {
  const app = await open("./support/thread-loading-probe.tsx", {
    platform: "macos", width: 1100, height: 640, network: "live",
    colorScheme: "dark", reducedMotion: true,
  });
  await app.waitFor("id:transcript-loading", { timeout: 20000 });
  expect(app.shows("id:transcript-loading-spinner")).toBe(true);
  expect(app.shows("id:transcript-loading-label")).toBe(true);
  expect(app.texts()).toContain("Loading conversation…");
  await app.screenshot("shots/thread-loading-dark-reduced.png");
}, 60_000);

test("switching back to a loaded conversation waits for its fresh snapshot", async () => {
  const app = await open("./support/thread-switch-loading-probe.tsx", {
    platform: "macos", width: 1100, height: 640, network: "live",
  });
  await app.waitFor("id:transcript >> text:Loaded second", { timeout: 15000 });
  await app.press("id:probe-switch-back");
  await app.waitFor("id:transcript-loading", { timeout: 15000 });
  expect(app.shows("id:transcript")).toBe(false);
  expect(app.shows("text:Cached first")).toBe(false);
  await app.screenshot("shots/thread-switch-loading.png");

  await app.press("id:probe-arrive-fresh");
  await app.waitFor("id:transcript >> text:Fresh first", { timeout: 15000 });
  expect(app.shows("id:transcript-loading")).toBe(false);
  expect(app.shows("text:Cached first")).toBe(true);
  expect(app.shows("text:Fresh first")).toBe(true);
  await app.screenshot("shots/thread-switch-loaded.png");
}, 60_000);
