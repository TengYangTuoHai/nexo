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

async function expectPairForm(app: App): Promise<void> {
  await app.waitFor("id:pair-host-page", { timeout: 15000 });
  expect(app.value("id:pair-host")).toBe("192.168.1.20");
  expect(app.value("id:pair-port")).toBe("60682");
  expect(app.value("id:pair-code")).toBe("483920");
  expect(app.shows("id:pair-submit")).toBe(true);
}

const link = "nexo://pair?host=192.168.1.20&port=60682&code=483920";

test("an iOS nexo://pair link fills the pairing form", async () => {
  // Launched by the link, the way the phone's camera opens the app.
  const app = await open("../App.tsx", {
    platform: "ios",
    network: "live",
    urlScheme: link,
  });
  await expectPairForm(app);
  await maybeShot(app, "shots/pair-link-ios.png");
}, 90000);

test("an Android nexo://pair link fills the pairing form", async () => {
  const app = await open("../App.tsx", { platform: "android", network: "live" });
  await app.waitFor("id:open-settings", { timeout: 15000 });
  await app.openWithUrl(link);
  await expectPairForm(app);
  await maybeShot(app, "shots/pair-link-android.png");
}, 90000);
