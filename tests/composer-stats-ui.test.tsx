/** The composer's statistics line: how fast the thread's agent generates, in the
 * reading DSH states in its composer dock.
 *
 * While a response is being written the line states that response's rate, counted
 * from the characters that have arrived (Pi reports no token count mid-stream, so
 * the reading is marked as an estimate). Once the response lands, the agent's own
 * numbers replace it — the scripted Pi answers the `stream` prompt with 30 output
 * tokens over 3 seconds, and no session token buckets, so a Pi thread has a speed
 * and no cache share. Before any reading exists the line keeps its rate slot and
 * context slot with placeholders rather than disappearing.
 *
 * Run with `scripts/test.sh tests/composer-stats-ui.test.tsx --target macos --display 2`. */

import { expect, open, test } from "nsh/test";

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
    /* Nothing has been written on this window yet: the line is still there, with
     * its rate and context slots holding placeholders. */
    expect(app.shows("id:composer-stats")).toBe(true);
    expect(app.shows("id:composer-stats-idle")).toBe(true);
    expect(app.shows("id:composer-stats-context")).toBe(true);
    expect(app.texts().includes("-- tok/s")).toBe(true);
    expect(app.texts().includes("--%")).toBe(true);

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
    await app.wait(600);
    await app.screenshot(`shots/composer-stats-${appearance}.png`);
  }
}, 120_000);
