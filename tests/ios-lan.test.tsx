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

/** Verifies the iOS LAN discovery & pairing pages on the native NavStack:
 * single scan action in the section header (no duplicate scanning rows) and
 * single primary Pair action on the pairing form. */
test("iOS machines page shows nearby LAN discovery and clean pairing form", async () => {
  const app = await open("../App.tsx", { platform: "ios", network: "live" });
  await app.waitFor("id:open-settings", { timeout: 15000 });

  if (app.texts().includes("Connect a machine")) {
    await app.press("text:Add a machine");
  } else {
    await app.press("id:open-settings");
    await app.waitFor("id:mobile-settings-machines", { timeout: 15000 });
    await app.press("id:mobile-settings-machines");
  }

  await app.waitFor("id:machines-page", { timeout: 15000 });
  await app.waitFor("id:scan-lan", { timeout: 15000 });
  const texts = app.texts();
  expect(texts.some((text) => text.toUpperCase() === "NEARBY (LAN)")).toBe(true);
  expect(texts).toContain("Connect with address");
  // No duplicate "Scanning…" row alongside "Scanning local network…".
  expect(texts).not.toContain("Scanning…");
  await maybeShot(app, "shots/lan-1-machines-page.png");

  await app.press("id:pair-manual");
  await app.waitFor("id:pair-host-page", { timeout: 15000 });
  await app.waitFor("id:pair-code", { timeout: 15000 });
  expect(app.shows("id:pair-submit")).toBe(true);
  // No duplicate header confirm-pair button alongside pair-submit.
  expect(app.shows("id:confirm-pair")).toBe(false);
  await maybeShot(app, "shots/lan-2-pair-form.png");

  await app.back();
  await app.waitFor("id:machines-page", { timeout: 15000 });
}, 90000);
