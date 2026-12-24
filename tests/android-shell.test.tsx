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

/** Android phone shell: exposes Settings in the top app bar, keeps Machines
 * inside Settings as native stack pages, and navigates back cleanly. */
test("Android Material 3 phone shell navigates Settings -> Machines -> Add SSH machine", async () => {
  const app = await open("../App.tsx", { platform: "android", network: "live", width: 412, height: 915 });
  await app.waitFor("id:open-settings", { timeout: 15000 });
  expect(app.shows("id:open-settings")).toBe(true);
  // Machines are housed inside Settings, not exposed as a separate top-bar icon.
  expect(app.shows("id:open-machines")).toBe(false);

  const title = app.layout("id:page-title");
  const settings = app.layout("id:open-settings");
  if (title !== null && settings !== null) {
    const titleMid = title.y + title.height / 2;
    const settingsMid = settings.y + settings.height / 2;
    expect(Math.abs(titleMid - settingsMid)).toBeLessThanOrEqual(3);
  }
  await maybeShot(app, "shots/android-m3-threads.png");

  await app.press("id:open-settings");
  await app.waitFor("id:mobile-settings-page", { timeout: 15000 });
  expect(app.shows("id:mobile-settings-machines")).toBe(true);
  expect(app.shows("id:mobile-settings-theme")).toBe(true);
  expect(app.shows("id:mobile-settings-text-scale")).toBe(true);
  expect(app.shows("id:mobile-settings-language")).toBe(true);
  await maybeShot(app, "shots/android-m3-settings.png");

  // Exercise the M3 Select bottom sheet for Theme and Language.
  await app.press("id:mobile-settings-theme-trigger");
  await app.waitFor("role:option[Dark]", { timeout: 10000 });
  await app.press("role:option[Dark]");
  await app.waitUntil(() => app.storage()["theme_appearance"] === "dark", { timeout: 10000 });
  await app.press("id:mobile-settings-theme-trigger");
  await app.waitFor("role:option[System]", { timeout: 10000 });
  await app.press("role:option[System]");
  await app.waitUntil(() => app.storage()["theme_appearance"] === "system", { timeout: 10000 });

  await app.press("id:mobile-settings-language-trigger");
  await app.waitFor("role:option[简体中文]", { timeout: 10000 });
  await app.press("role:option[简体中文]");
  await app.waitUntil(() => app.storage()["language"] === "zh", { timeout: 10000 });
  await app.press("id:mobile-settings-language-trigger");
  await app.waitFor("role:option[跟随系统]", { timeout: 10000 });
  await app.press("role:option[跟随系统]");
  await app.waitUntil(() => app.storage()["language"] === "system", { timeout: 10000 });

  await app.press("id:mobile-settings-machines");
  await app.waitFor("id:machines-page", { timeout: 15000 });
  await app.waitFor("id:add-machine", { timeout: 15000 });
  await maybeShot(app, "shots/android-m3-machines.png");

  await app.press("id:add-machine");
  await app.waitFor("id:machine-form-page", { timeout: 15000 });
  await app.waitFor("id:environment-host", { timeout: 15000 });
  await maybeShot(app, "shots/android-m3-machine-form.png");

  await app.back();
  await app.waitUntil(() => !app.shows("id:machine-form-page"), { timeout: 15000 });
  await app.waitFor("id:machines-page", { timeout: 15000 });

  await app.back();
  await app.waitUntil(() => !app.shows("id:machines-page"), { timeout: 15000 });
  await app.waitFor("id:mobile-settings-page", { timeout: 15000 });

  await app.back();
  await app.waitUntil(() => !app.shows("id:mobile-settings-page"), { timeout: 15000 });
  await app.waitFor("id:open-settings", { timeout: 15000 });
}, 90000);

/** Android phone thread page: aligned M3 top app bar, model picker bottom sheet,
 * thread details sheet, and full-page workspace changes. */
test("Android Material 3 phone thread page opens model picker, details and workspace changes", async () => {
  const app = await open("./support/android-thread-probe.tsx", { platform: "android", width: 412, height: 915 });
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
  await maybeShot(app, "shots/android-m3-thread.png");

  await app.press("id:model-control");
  await app.waitFor("id:model-picker", { timeout: 15000 });
  await app.waitFor("id:model-list", { timeout: 15000 });
  expect(app.shows("id:picker-permissions")).toBe(true);
  await maybeShot(app, "shots/android-m3-model-picker.png");

  /* Choosing a model closes the sheet with its own leave motion. */
  await app.press("id:model-row-claude-anthropic-claude-sonnet-4-6");
  await app.waitUntil(() => !app.shows("id:model-picker"), { timeout: 15000 });

  await app.press("id:thread-details");
  await app.waitFor("id:thread-details-sheet", { timeout: 15000 });
  await app.waitFor("id:mobile-thread-rename", { timeout: 15000 });
  await maybeShot(app, "shots/android-m3-details.png");

  await app.press("id:mobile-workspace-changes");
  await app.waitFor("id:workspace-changes-page", { timeout: 15000 });
  await app.back();
  await app.waitUntil(() => !app.shows("id:workspace-changes-page"), { timeout: 15000 });
}, 90000);

/** Android medium width (portrait tablet, 640dp) stays on single-pane mobile UI
 * rather than squeezing two panes side by side. */
test("Android portrait tablet (640dp) uses single-pane UI instead of cramped two-pane", async () => {
  const app = await open("./support/android-thread-probe.tsx", { platform: "android", width: 640, height: 960 });
  await app.waitFor("id:model-control", { timeout: 15000 });
  expect(app.shows("id:tablet-split-layout")).toBe(false);
  expect(app.shows("id:page-back")).toBe(true);
}, 90000);

/** Android expanded tablet adaptive layout (>= 840dp): switches dynamically
 * between two-pane and single-pane when resized into split-screen (476dp). */
test("Android shell dynamically switches between two-pane (960dp) and single-pane (476dp) on resize", async () => {
  const app = await open("../App.tsx", { platform: "android", network: "live", width: 960, height: 640 });
  await app.waitFor("id:tablet-split-layout", { timeout: 15000 });
  expect(app.shows("id:tablet-sidebar-pane")).toBe(true);
  expect(app.shows("id:tablet-detail-pane")).toBe(true);

  // Simulate entering Android split-screen (476dp wide): must drop two-pane and show single-pane UI.
  await app.setViewport(476, 640);
  await app.waitUntil(() => !app.shows("id:tablet-split-layout"), { timeout: 15000 });
  expect(app.shows("id:threads-page")).toBe(true);

  // Returning to full landscape width restores two-pane layout.
  await app.setViewport(960, 640);
  await app.waitFor("id:tablet-split-layout", { timeout: 15000 });
  expect(app.shows("id:tablet-sidebar-pane")).toBe(true);
}, 90000);

/** Android expanded tablet adaptive layout (>= 840dp): two-pane list + detail
 * with collapsible left thread list pane. */
test("Android tablet renders two-pane layout and collapses/expands the thread list", async () => {
  const app = await open("./support/android-thread-probe.tsx", { platform: "android", width: 960, height: 640 });
  await app.waitFor("id:tablet-split-layout", { timeout: 15000 });
  expect(app.shows("id:tablet-sidebar-pane")).toBe(true);
  expect(app.shows("id:tablet-detail-pane")).toBe(true);
  expect(app.shows("id:collapse-sidebar")).toBe(true);
  await maybeShot(app, "shots/android-m3-tablet-open.png");

  await app.press("id:collapse-sidebar");
  await app.waitUntil(() => !app.shows("id:tablet-sidebar-pane"), { timeout: 15000 });
  expect(app.shows("id:expand-sidebar")).toBe(true);
  await maybeShot(app, "shots/android-m3-tablet-collapsed.png");

  await app.press("id:expand-sidebar");
  await app.waitFor("id:tablet-sidebar-pane", { timeout: 15000 });
  expect(app.shows("id:collapse-sidebar")).toBe(true);
}, 90000);
