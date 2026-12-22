import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

const link = "nexo://pair?host=192.168.1.21&port=60683&code=123456";

async function openPairPage(app: App): Promise<void> {
  if (app.texts().includes("Connect a machine")) {
    await app.press("text:Add a machine");
  } else {
    await app.press("id:open-settings");
    await app.waitFor("id:mobile-settings-machines", { timeout: 15000 });
    await app.press("id:mobile-settings-machines");
  }
  await app.waitFor("id:machines-page", { timeout: 15000 });
  await app.press("id:pair-manual");
  await app.waitFor("id:pair-host-page", { timeout: 15000 });
}

async function scanPairCode(app: App): Promise<void> {
  await app.press("id:pair-scan");
  await app.waitFor("id:pair-scan-page", { timeout: 15000 });

  await app.fake("nsh-scanner/camera", "show", [[{ rawValue: "https://example.com" }]]);
  await app.waitFor("That is not a Nexo pairing code.", { timeout: 5000 });
  expect(app.shows("id:pair-scan-page")).toBe(true);

  await app.fake("nsh-scanner/camera", "show", [[{ rawValue: link }]]);
  await app.waitFor("id:pair-host-page", { timeout: 15000 });
  expect(app.value("id:pair-host")).toBe("192.168.1.21");
  expect(app.value("id:pair-port")).toBe("60683");
  expect(app.value("id:pair-code")).toBe("123456");
}

test("the iOS pairing form scans a QR code", async () => {
  const app = await open("../App.tsx", { platform: "ios", network: "live" });
  await app.waitFor("id:open-settings", { timeout: 15000 });
  await openPairPage(app);
  await scanPairCode(app);
}, 90000);

test("the Android pairing form scans a QR code", async () => {
  const app = await open("../App.tsx", { platform: "android", network: "live" });
  await app.waitFor("id:open-settings", { timeout: 15000 });
  await openPairPage(app);
  await scanPairCode(app);
}, 90000);
