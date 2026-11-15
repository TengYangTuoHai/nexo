/** The Harness settings page: the keys the host names, and which are set.
 *
 * Reading them is the whole point of the page, so it runs against a real harness.
 * Nothing is written: the page is photographed and closed.
 *
 *   scripts/test.sh spike/harness-settings-ui.test.tsx --target macos
 */
import { expect, open, test } from "nsh/test";

test("the Harness page names the keys the host needs", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
    /* The shots this test takes are the dark ones the README shows; the appearance
     * a previous run kept would otherwise decide them. */
    storage: { theme_appearance: "dark" },
  });
  await app.waitFor("id:composer-input");
  await app.waitFor("id:sidebar-settings", { timeout: 90_000 });
  for (let attempt = 0; ; attempt++) {
    try {
      await app.press("id:sidebar-settings");
      break;
    } catch (error: unknown) {
      if (attempt > 60) throw error;
      await app.wait(1000);
    }
  }
  await app.waitFor("id:settings-dialog", { timeout: 30_000 });
  await app.press("id:settings-nav-harness");
  await app.waitFor("id:settings-harness", { timeout: 30_000 });
  const named = await app
    .waitFor("id:settings-harness-input-DEEPSEEK_API_KEY", { timeout: 60_000 })
    .then(() => true)
    .catch(() => false);
  console.log(`named DEEPSEEK_API_KEY: ${named}`);
  expect(named).toBe(true);
  await app.screenshot("shots/settings-harness.png");
  await app.keyboard.press("Escape");
}, 180_000);
