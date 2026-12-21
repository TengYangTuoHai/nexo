/** The Android Settings update row: a development build says it does not check
 * for updates, and the channel control is hidden rather than deciding a feed
 * nothing will read.
 *
 *   scripts/test.sh tests/android-update-settings.test.tsx --filter "Android Settings shows the update row"
 */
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

test("Android Settings shows the update row and says a development build does not check", async () => {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 412,
    height: 915,
    network: "live",
    localeSettings: { languages: ["en"] },
  });
  await app.waitFor("id:open-settings", { timeout: 15000 });
  await app.press("id:open-settings");
  await app.waitFor("id:mobile-settings-page", { timeout: 15000 });
  await app.waitFor("id:mobile-settings-update-state", { timeout: 15000 });
  expect(app.shows("text:Development builds do not check for updates.")).toBe(true);
  expect(app.shows("id:mobile-settings-update-check")).toBe(false);
  expect(app.shows("text:Preview releases")).toBe(false);
  await maybeShot(app, "shots/android-m3-settings-update.png");
}, 90000);
