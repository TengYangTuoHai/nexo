/** The composer's statistics: how fast the thread's agent generates, in the
 * reading DSH states in its composer strip.
 *
 * While a response is being written the line states that response's rate, counted
 * from the characters that have arrived (Pi reports no token count mid-stream, so
 * the reading is marked as an estimate). Once the response lands, the agent's own
 * numbers replace it — the scripted Pi answers the `stream` prompt with 30 output
 * tokens over 3 seconds, and no session token buckets, so a Pi thread has a speed
 * and no cache share. Before the first prompt the composer is a taskless draft,
 * so the stats are not rendered and keep no placeholder slots.
 *
 * Run with `scripts/test.sh tests/composer-stats-ui.test.tsx --target macos --display 2`. */

import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

async function maybeShot(app: App, path: string): Promise<void> {
  try {
    await app.screenshot(path);
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes("needs a real platform")) return;
    throw error;
  }
}

test("the composer states the live rate, then the rate the agent reported", async () => {
  for (const appearance of ["light", "dark"] as const) {
    const app = await open("../App.tsx", {
      platform: "macos",
      width: 1280,
      height: 820,
      network: "live",
      storage: { theme_appearance: appearance },
    });
    await app.waitFor("id:composer-input");
    await app.wait(900);
    /* Nothing has been started on this window yet: the draft has no statistics
     * pane and no placeholder readings above its composer. */
    expect(app.shows("id:composer-stats")).toBe(false);
    expect(app.shows("id:composer-stats-idle")).toBe(false);
    expect(app.shows("id:composer-stats-context")).toBe(false);
    expect(app.texts().includes("-- tok/s")).toBe(false);
    expect(app.texts().includes("--%")).toBe(false);
    await app.screenshot(`shots/composer-stats-draft-${appearance}.png`);

    await app.type("id:composer-input", "please stream a reply");
    await app.keyboard.press("enter");
    await app.waitFor("id:transcript >> text:please stream a reply", { timeout: 60000 });

    /* The response is still being written: the rate is the stream's own. */
    await app.waitFor("id:composer-stats-live", { timeout: 20000 });
    expect(app.texts().some((text) => text.startsWith("≈ "))).toBe(true);
    await app.screenshot(`shots/composer-stats-live-${appearance}.png`);

    /* Once it lands, the agent's reported tokens and duration take over: 30 tokens
     * over 3 seconds. */
    await app.waitFor("id:composer-stats-rate", { timeout: 60000 });
    await app.waitUntil(() => !app.shows("id:composer-stats-live"), { timeout: 60000 });
    expect(app.shows("text:10 tok/s")).toBe(true);
    /* Pi reports a response's tokens and duration, but no session token buckets,
     * so this thread has no cache share to state. */
    expect(app.shows("id:composer-stats-cache")).toBe(false);
    /* Pi reported no context window for this thread, so the empty slot is not
     * brought back as a placeholder beside the real rate. */
    expect(app.shows("id:composer-stats-context")).toBe(false);
    await app.wait(600);
    await app.screenshot(`shots/composer-stats-${appearance}.png`);
  }
}, 120_000);

test("the stats sit centred in the composer strip with the context share", async () => {
  for (const appearance of ["light", "dark"] as const) {
    const app = await open("./support/composer-usage-probe.tsx", {
      platform: "macos",
      width: 1000,
      height: 720,
      network: "live",
      storage: { theme_appearance: appearance },
    });
    await app.waitFor("id:composer-stats", { timeout: 30000 });

    /* Every reading now lives in the strip under the card, not in a second
     * banner above it. */
    expect(app.shows("id:composer-context >> id:composer-stats")).toBe(true);
    expect(app.shows("id:composer-stats-context-ring")).toBe(true);
    expect(app.shows("text:10 tok/s")).toBe(true);
    expect(app.shows("text:10.5k tok")).toBe(true);
    expect(app.shows("text:Cache hit 10%")).toBe(true);
    expect(app.shows("text:39%")).toBe(true);

    const strip = app.layout("id:composer-context");
    const stats = app.layout("id:composer-stats");
    if (strip === null || stats === null) throw new Error("the composer strip or its stats are not laid out");
    /* The workspace and permissions columns have equal growth, so the centre of
     * the stats equals the centre of the strip rather than being nudged aside by
     * whichever side happens to be wider. */
    expect(Math.abs((stats.x + stats.width / 2) - (strip.x + strip.width / 2))).toBeLessThanOrEqual(1);
    expect(stats.y).toBeGreaterThanOrEqual(strip.y);
    expect(stats.y + stats.height).toBeLessThanOrEqual(strip.y + strip.height + 1);
    await app.screenshot(`shots/composer-stats-inline-${appearance}.png`);
  }
}, 120_000);

/** A phone's context strip has no room for the readings beside the workspace and
 * the permissions, so they take their own line directly under the card there
 * too: below the card's bottom edge, centred on the card's centre, above the
 * workspace and permission strip. */
test("a phone centres the stats on their own line under the composer card", async () => {
  for (const platform of ["ios", "android"] as const) {
    for (const appearance of ["light", "dark"] as const) {
      let app: App;
      try {
        app = await open("./support/composer-usage-probe.tsx", {
          platform,
          network: "live",
          storage: { theme_appearance: appearance },
        });
      } catch (error: unknown) {
        /* A real target runs its own phone only; the other phone's placement is
         * checked by the headless run. */
        if (error instanceof Error && error.message.includes("is unsupported on --target")) break;
        throw error;
      }
      await app.waitFor("id:composer-stats", { timeout: 60000 });
      expect(app.shows("id:composer-stats-row")).toBe(true);
      const card = app.layout("id:composer-card");
      const stats = app.layout("id:composer-stats");
      const strip = app.layout("id:composer-context");
      if (card === null || stats === null || strip === null) {
        throw new Error("the composer card, its stats or its context strip are not laid out");
      }
      expect(stats.y).toBeGreaterThanOrEqual(card.y + card.height);
      expect(stats.y + stats.height).toBeLessThanOrEqual(strip.y + 1);
      expect(Math.abs((stats.x + stats.width / 2) - (card.x + card.width / 2))).toBeLessThanOrEqual(1);
      expect(app.shows("id:composer-stats-rate")).toBe(true);
      expect(app.shows("id:composer-stats-tokens")).toBe(true);
      expect(app.shows("id:composer-stats-cache")).toBe(true);
      expect(app.shows("id:composer-stats-context")).toBe(true);
      expect(app.shows("id:composer-stats-context-ring")).toBe(true);
      await maybeShot(app, `shots/composer-stats-${platform}-line-${appearance}.png`);
    }
  }
}, 120_000);

/** Where the strip can hold the readings beside the workspace and the
 * permissions (a tablet's width, or a phone's landscape), they sit on that same
 * line, centred on the strip itself rather than only in the gap between two
 * differently wide sides. */
test("a tablet keeps the stats on the context strip's own line between the workspace and the permissions", async () => {
  for (const platform of ["ios", "android"] as const) {
    for (const [width, height] of [[640, 900], [960, 640]] as const) {
      let app: App;
      try {
        app = await open("./support/composer-usage-probe.tsx", { platform, width, height, network: "live" });
      } catch (error: unknown) {
        /* A real target fixes the window to its device's size: the tablet
         * placement is checked by the headless run. */
        if (error instanceof Error && error.message.includes("is unsupported on --target")) break;
        throw error;
      }
      await app.waitFor("id:composer-stats", { timeout: 60000 });
      expect(app.shows("id:composer-stats-row")).toBe(false);
      expect(app.shows("id:composer-context >> id:composer-stats")).toBe(true);
      const strip = app.layout("id:composer-context");
      const stats = app.layout("id:composer-stats");
      const permissions = app.layout("id:permissions-control");
      if (strip === null || stats === null || permissions === null) {
        throw new Error("the composer strip, its stats or its permissions control are not laid out");
      }
      expect(stats.y).toBeGreaterThanOrEqual(strip.y);
      expect(stats.y + stats.height).toBeLessThanOrEqual(strip.y + strip.height + 1);
      expect(Math.abs((stats.y + stats.height / 2) - (permissions.y + permissions.height / 2))).toBeLessThanOrEqual(1);
      expect(Math.abs((stats.x + stats.width / 2) - (strip.x + strip.width / 2))).toBeLessThanOrEqual(1);
      await maybeShot(app, `shots/composer-stats-${platform}-${width}-strip.png`);
    }
  }
}, 120_000);

test("a stopped reply keeps its last speed instead of a placeholder", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
  });
  await app.waitFor("id:composer-input");
  await app.wait(900);

  await app.type("id:composer-input", "please stream a reply");
  await app.keyboard.press("enter");
  await app.waitFor("id:transcript >> text:please stream a reply", { timeout: 60000 });
  await app.waitFor("id:composer-stats-live", { timeout: 20000 });
  expect(app.texts().some((text) => text.startsWith("≈ "))).toBe(true);

  await app.waitFor("id:composer-stop", { timeout: 20000 });
  await app.press("id:composer-stop");
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 60000 });
  await app.wait(400);

  /* Stopping closes the stream, not the reading: the last speed stays in its
   * slot instead of falling back to a placeholder. */
  expect(app.shows("id:composer-stats")).toBe(true);
  expect(app.texts().includes("-- tok/s")).toBe(false);
  expect(
    app.shows("id:composer-stats-rate") ||
    app.shows("id:composer-stats-live"),
  ).toBe(true);
  await app.screenshot("shots/composer-stats-stopped.png");
}, 120_000);
