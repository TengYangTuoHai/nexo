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

/** Android's mobile shell: aligned top bar actions, settings sheet, machines
 * sheet, and Android back navigation through sub-pages. */
test("Android phone shell renders aligned header actions and bottom sheets", async () => {
  const app = await open("../App.tsx", { platform: "android", network: "live" });
  await app.waitFor("id:thread-search", { timeout: 15000 });
  expect(app.shows("id:open-machines")).toBe(true);
  expect(app.shows("id:open-settings")).toBe(true);
  expect(app.shows("id:new-thread")).toBe(true);

  const left = app.layout("id:open-machines");
  const title = app.layout("id:page-title");
  const right = app.layout("id:new-thread");
  if (left !== null && title !== null && right !== null) {
    const leftMid = left.y + left.height / 2;
    const titleMid = title.y + title.height / 2;
    const rightMid = right.y + right.height / 2;
    expect(Math.abs(leftMid - rightMid)).toBeLessThanOrEqual(2);
    expect(Math.abs(leftMid - titleMid)).toBeLessThanOrEqual(3);
  }
  await maybeShot(app, "shots/android-fix-threads.png");

  await app.press("id:open-settings");
  await app.waitFor("id:mobile-settings-sheet", { timeout: 15000 });
  await maybeShot(app, "shots/android-fix-settings.png");
  await app.back();
  await app.waitUntil(() => !app.shows("id:mobile-settings-sheet"), { timeout: 15000 });

  await app.press("id:open-machines");
  await app.waitFor("id:machines-sheet", { timeout: 15000 });
  await app.waitFor("id:add-machine", { timeout: 15000 });

  await app.press("id:add-machine");
  await app.waitFor("id:environment-host", { timeout: 15000 });
  await app.back();
  await app.waitUntil(() => !app.shows("id:environment-host"), { timeout: 15000 });
  await app.waitFor("id:add-machine", { timeout: 15000 });

  await app.back();
  await app.waitUntil(() => !app.shows("id:machines-sheet"), { timeout: 15000 });
  await app.waitFor("id:thread-search", { timeout: 15000 });
}, 90000);

/** Android thread page: header vertical alignment, model picker sheet, and
 * thread details sheet. */
test("Android thread page aligns header and opens model picker and details sheets", async () => {
  const app = await open("./support/android-thread-probe.tsx", { platform: "android" });
  await app.waitFor("id:model-control", { timeout: 15000 });
  expect(app.shows("id:page-back")).toBe(true);
  expect(app.shows("id:page-title")).toBe(true);
  expect(app.shows("id:thread-changes")).toBe(true);
  expect(app.shows("id:thread-details")).toBe(true);

  const back = app.layout("id:page-back");
  const header = app.layout("id:thread-page-header");
  const changes = app.layout("id:thread-changes");
  const details = app.layout("id:thread-details");
  if (back !== null && header !== null && changes !== null && details !== null) {
    const headerMid = header.y + header.height / 2;
    expect(Math.abs(back.y + back.height / 2 - headerMid)).toBeLessThanOrEqual(2);
    expect(Math.abs(changes.y + changes.height / 2 - headerMid)).toBeLessThanOrEqual(2);
    expect(Math.abs(details.y + details.height / 2 - headerMid)).toBeLessThanOrEqual(2);
  }
  await maybeShot(app, "shots/android-fix-thread.png");

  await app.press("id:model-control");
  await app.waitFor("id:model-picker", { timeout: 15000 });
  await app.waitFor("id:model-list", { timeout: 15000 });
  await maybeShot(app, "shots/android-fix-model-picker.png");

  await app.press("id:model-row-claude-anthropic-claude-sonnet-4-6");
  await app.back();
  await app.waitUntil(() => !app.shows("id:model-picker"), { timeout: 15000 });

  await app.press("id:thread-details");
  await app.waitFor("id:thread-details-sheet", { timeout: 15000 });
  await app.waitFor("id:mobile-thread-rename", { timeout: 15000 });
  await maybeShot(app, "shots/android-fix-details.png");

  await app.back();
  await app.waitUntil(() => !app.shows("id:thread-details-sheet"), { timeout: 15000 });
}, 90000);
