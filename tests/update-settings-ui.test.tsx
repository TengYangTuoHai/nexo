/** The About page's update row: what this build does about updates.
 *
 * A development run (`nsh run`, `nsh test`) is not an installed app, so there is
 * nothing to replace and the row says that; "up to date" would claim a check that
 * never happened. The words are read, not the ids: a row that rendered in the
 * wrong language would pass a weaker test.
 *
 *   scripts/test.sh tests/update-settings-ui.test.tsx --target macos
 */
import { expect, open, test } from "nsh/test";

test("the About page says a development build does not check for updates", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
    /* One language, so the assertion reads a fixed sentence. */
    localeSettings: { languages: ["en"] },
  });
  await app.waitFor("id:composer-input");
  await app.waitFor("id:sidebar-settings", { timeout: 90_000 });
  /* The settings button is disabled until the window has a daemon to read. */
  for (let attempt = 0; ; attempt++) {
    try {
      await app.press("id:sidebar-settings");
      break;
    } catch (error: unknown) {
      if (attempt > 60) throw error;
      await app.wait(1000);
    }
  }
  await app.waitFor("id:settings-window", { timeout: 30_000 });
  await app.press("id:settings-nav-about");
  await app.waitFor("id:settings-update-state", { timeout: 30_000 });
  expect(app.shows("text:Development builds do not check for updates.")).toBe(true);
  /* A development build offers no check, because a check could do nothing. */
  expect(app.shows("id:settings-update-check")).toBe(false);
  await app.window("settings").screenshot("shots/settings-update.png");
}, 180_000);
