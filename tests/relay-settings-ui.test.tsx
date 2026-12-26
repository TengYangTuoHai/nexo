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

test("Environments settings shows the relay controls", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
  });
  await app.waitFor("id:composer-input", { timeout: 15000 });
  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-window", { timeout: 15000 });
  await app.press("id:settings-nav-environments");
  await app.waitFor("id:settings-relay-section", { timeout: 15000 });
  expect(app.shows("id:settings-relay-toggle")).toBe(true);
  expect(app.shows("id:settings-relay-url")).toBe(true);
  expect(app.shows("id:settings-relay-key")).toBe(true);
  expect(app.shows("id:settings-relay-import-alma")).toBe(true);
  expect(app.shows("id:settings-relay-refresh")).toBe(true);
  await app.scroll("id:settings-relay-section", 900);
  await app.wait(300);
  await maybeShot(app, "shots/relay-settings-ui.png");

  // Saving a relay URL and enabling the tunnel shows the connect code and the
  // pairing link the phone scans or types.
  await app.type("id:settings-relay-url", "http://127.0.0.1:1");
  await app.wait(200);
  await app.press("id:settings-relay-url-save");
  await app.wait(300);
  await app.press("id:settings-relay-toggle");
  await app.waitUntil(() => app.shows("id:settings-relay-code"), { timeout: 15000 });
  expect(app.shows("id:settings-relay-link")).toBe(true);
  expect(app.texts().some((text) => text.includes("nexo://pair?relay="))).toBe(true);
  await app.scroll("id:settings-relay-code", 500);
  await app.wait(300);
  await maybeShot(app, "shots/relay-settings-enabled.png");
  await app.press("id:settings-relay-toggle");
  await app.wait(300);
}, 90000);
