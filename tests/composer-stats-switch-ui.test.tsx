/** The composer's speed reading belongs to its thread: leaving for another
 * thread and coming back restores the rate it showed, even when the agent
 * reported no response timing to recompute it from. Claude's scripted `tps hold`
 * turn streams for three seconds and reports no duration, so the rate is the
 * one ComposerStats measured. Run with `scripts/test.sh
 * tests/composer-stats-switch-ui.test.tsx --target macos`. */

import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** A Claude thread in the real window, over the scripted stream the test
 * wrapper hands the daemon as `CLAUDE_BINARY`. */
async function openClaudeThread() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.shows("text:Connecting to Nexo…"), { timeout: 30000 });
  await app.wait(600);
  await openLocalDraft(app);

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("id:model-source-claude", { timeout: 30000 });
  await app.press("id:model-source-claude");
  await app.waitFor("text:Claude Sonnet", { timeout: 20000 });
  await app.keyboard.press("enter");
  await app.wait(400);
  if (app.shows("id:model-picker")) await app.keyboard.press("escape");
  await app.waitFor("id:model-picker", { state: "gone", timeout: 10000 });
  await app.waitUntil(() => app.texts().includes("Claude Sonnet"), { timeout: 10000 });
  return app;
}

test("a thread's speed reading survives a visit to another thread", async () => {
  const app = await openClaudeThread();

  await app.type("id:composer-input", "tps hold");
  await app.keyboard.press("enter");
  await app.waitFor("id:composer-stats-live", { timeout: 30000 });
  expect(app.texts().some((text) => text.startsWith("≈ "))).toBe(true);
  await app.waitFor("id:composer-stop", { state: "gone", timeout: 30000 });
  await app.waitFor("id:transcript >> text:Held reply long enough to measure.", { timeout: 30000 });
  expect(app.shows("id:composer-stats-live")).toBe(true);

  /* A new draft is a thread of its own and has no reading. */
  await openLocalDraft(app);
  expect(app.shows("id:composer-stats")).toBe(false);

  /* Back to the thread that ran: its measured rate is still its reading. */
  await app.waitFor("id:thread-sidebar >> text:tps hold", { timeout: 15000 });
  await app.press("id:thread-sidebar >> text:tps hold");
  await app.waitFor("id:transcript >> text:Held reply long enough to measure.", { timeout: 30000 });
  expect(app.shows("id:composer-stats-live")).toBe(true);
  expect(app.texts().some((text) => text.startsWith("≈ "))).toBe(true);
}, 120_000);
