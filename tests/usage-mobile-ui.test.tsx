/** The phone shells reach the same Usage dialog from Settings. A phone has no
 * local daemon; with no paired environment the dialog says no usage is recorded
 * yet, and the dialog sizes to the whole viewport with touch-sized controls. */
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

for (const platform of ["ios", "android"] as const) {
  test("mobile settings opens the Usage dialog on " + platform, async () => {
    const app = await open("../App.tsx", {
      platform,
      network: "live",
      width: platform === "ios" ? 390 : 412,
      height: platform === "ios" ? 844 : 915,
    });
    await app.waitFor("id:open-settings", { timeout: 15000 });
    await app.press("id:open-settings");
    await app.waitFor("id:mobile-settings-page", { timeout: 15000 });
    expect(app.shows("id:mobile-settings-usage")).toBe(true);
    await app.press("id:mobile-settings-usage");
    await app.waitFor("id:usage-dialog", { timeout: 20000 });
    await app.waitFor("id:usage-empty", { timeout: 20000 });
    expect(app.shows("id:usage-period-90d")).toBe(true);
    expect(app.shows("id:usage-close")).toBe(true);
    expect(app.layout("id:usage-dialog")?.width ?? 0).toBeGreaterThanOrEqual(platform === "ios" ? 389 : 411);
    await maybeShot(app, "shots/usage-mobile-" + platform + ".png");
    await app.press("id:usage-close");
    await app.waitFor("id:usage-dialog", { state: "gone" });
    expect(app.shows("id:mobile-settings-page")).toBe(true);

    // The system back gesture closes the dialog before the Settings page beneath it.
    await app.press("id:mobile-settings-usage");
    await app.waitFor("id:usage-dialog", { timeout: 20000 });
    await app.back();
    await app.waitUntil(() => !app.shows("id:usage-dialog"), { timeout: 10000 });
    expect(app.shows("id:mobile-settings-page")).toBe(true);
  }, 60000);
}
