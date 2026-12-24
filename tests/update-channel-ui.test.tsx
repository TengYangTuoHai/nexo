/** The About page's update channel: what switch it offers, and what that switch
 * does to the stored choice.
 *
 * A development run (`nsh run`, `nsh test`) is not an installed app, so
 * `shellInfo().version` is `null` and a check could do nothing. The switch is
 * therefore disabled and says so, rather than offering a choice that changes a
 * feed this run will never read. The words are read, not the ids, for the reason
 * `update-settings-ui.test.tsx` gives.
 *
 *   scripts/test.sh tests/update-channel-ui.test.tsx --target macos
 */
import { expect, open, test } from "nsh/test";

async function openAbout() {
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
  await app.waitFor("id:settings-update-channel-select", { timeout: 30_000 });
  return app;
}

test("the About page offers the update channel, set to Release, and disables it in dev builds", async () => {
  const app = await openAbout();
  expect(app.shows("text:Update channel")).toBe(true);
  /* Nothing stored, so the install follows releases. */
  expect(app.shows("text:Release")).toBe(true);
  /* A development build cannot replace itself, so the choice would decide
   * nothing: the dropdown says that instead of pretending to work. */
  expect(app.accessibility("id:settings-update-channel-select")?.disabled).toBe(true);
  await app.window("settings").screenshot("shots/settings-update-channel.png");
}, 180_000);
