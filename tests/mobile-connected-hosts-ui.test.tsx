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

async function verifyConnectedHostFiltering(platform: "ios" | "android"): Promise<void> {
  const size = platform === "ios" ? { width: 390, height: 844 } : { width: 412, height: 915 };
  const app = await open("./support/mobile-connected-hosts-probe.tsx", { platform, ...size });

  // Initially Studio Mac is live and Build Box is down: only Studio Mac's task appears.
  await app.waitFor("id:thread-row-thread-live", { timeout: 15000 });
  expect(app.shows("id:thread-row-thread-remote")).toBe(false);
  expect(app.texts()).not.toContain("Disconnected host task");
  expect(app.shows("id:mobile-project-filter")).toBe(false);
  expect(app.shows("id:new-thread")).toBe(true);
  await maybeShot(app, `shots/mobile-connected-hosts-${platform}-partial.png`);

  // While connecting or reconnecting, Build Box's task still stays hidden.
  await app.press("id:set-remote-connecting");
  await app.wait(100);
  expect(app.shows("id:thread-row-thread-remote")).toBe(false);

  await app.press("id:set-remote-reconnecting");
  await app.wait(100);
  expect(app.shows("id:thread-row-thread-remote")).toBe(false);

  // Once Build Box is genuinely live, its task and project filter immediately appear.
  await app.press("id:set-remote-live");
  await app.waitFor("id:thread-row-thread-remote", { timeout: 15000 });
  expect(app.texts()).toContain("Disconnected host task");
  expect(app.shows("id:mobile-project-filter")).toBe(true);
  await maybeShot(app, `shots/mobile-connected-hosts-${platform}-both-live.png`);

  // Dropping Build Box hides its task again while keeping Studio Mac's task.
  await app.press("id:set-remote-down");
  await app.waitUntil(() => !app.shows("id:thread-row-thread-remote"), { timeout: 15000 });
  expect(app.shows("id:thread-row-thread-live")).toBe(true);
  expect(app.shows("id:mobile-project-filter")).toBe(false);

  // When no host is connected, no tasks show and the disconnected empty state takes over.
  await app.press("id:set-all-down");
  await app.waitFor("id:mobile-no-connected-machines", { timeout: 15000 });
  expect(app.shows("id:thread-row-thread-live")).toBe(false);
  expect(app.shows("id:thread-row-thread-remote")).toBe(false);
  expect(app.shows("id:new-thread")).toBe(false);
  await maybeShot(app, `shots/mobile-connected-hosts-${platform}-all-down.png`);
}

test("iOS hides tasks from disconnected hosts until they are actually connected", async () => {
  await verifyConnectedHostFiltering("ios");
}, 90000);

test("Android hides tasks from disconnected hosts until they are actually connected", async () => {
  await verifyConnectedHostFiltering("android");
}, 90000);
