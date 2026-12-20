import { expect, open, test } from "nsh/test";

/** Verifies the iOS LAN discovery & pairing UI in MachinesSheet and captures
 * screenshots of the affected states. */
test("machines sheet shows nearby LAN discovery and pairing form", async () => {
  const app = await open("../App.tsx", { platform: "ios", network: "live" });
  await app.waitFor("id:thread-search", { timeout: 15000 });
  await app.wait(800);

  if (app.texts().includes("Connect a machine")) {
    await app.press("text:Add a machine");
  } else {
    await app.press("id:machines-button");
  }

  await app.waitFor("id:scan-lan", { timeout: 15000 });
  await app.wait(3000);
  const texts = app.texts();
  expect(texts).toContain("Nearby (LAN)");
  expect(texts).toContain("Connect with address");
  await app.screenshot("shots/lan-1-machines-sheet.png");

  await app.press("id:pair-manual");
  await app.waitFor("id:pair-code", { timeout: 15000 });
  await app.screenshot("shots/lan-2-pair-form.png");
}, 90000);
