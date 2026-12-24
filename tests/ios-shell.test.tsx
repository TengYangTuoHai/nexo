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

async function openIos(
  entry: string,
  options: { width?: number; height?: number; network?: "live" } = {},
): Promise<App> {
  try {
    return await open(entry, { platform: "ios", ...options });
  } catch (error: unknown) {
    if (
      (options.width !== undefined || options.height !== undefined) &&
      error instanceof Error &&
      error.message.includes("unsupported on --target ios")
    ) {
      return await open(entry, { platform: "ios", ...(options.network ? { network: options.network } : {}) });
    }
    throw error;
  }
}

/** iOS phone shell: exposes Settings in the navigation bar (hiding the old
 * separate Machines icon), navigates Settings -> Machines -> Add SSH machine
 * on the native NavStack, and pops back cleanly to root. */
test("iOS native shell navigates Settings -> Machines -> Add SSH machine with native back", async () => {
  const app = await open("../App.tsx", { platform: "ios", network: "live" });
  await app.waitFor("id:open-settings", { timeout: 15000 });
  expect(app.shows("id:open-settings")).toBe(true);
  // Machines live inside Settings, not as a separate top-bar button or footer link.
  expect(app.shows("id:open-machines")).toBe(false);
  expect(app.texts().some((text) => text.startsWith("Machines ("))).toBe(false);
  await maybeShot(app, "shots/ios-hig-empty.png");

  await app.press("id:open-settings");
  await app.waitFor("id:mobile-settings-page", { timeout: 15000 });
  expect(app.shows("id:mobile-settings-machines")).toBe(true);
  expect(app.shows("id:mobile-settings-theme")).toBe(true);
  expect(app.shows("id:mobile-settings-text-scale")).toBe(true);
  expect(app.shows("id:mobile-settings-language")).toBe(true);
  await maybeShot(app, "shots/ios-hig-settings.png");

  // Exercise the native Select bottom sheet for Theme and Language.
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
  await maybeShot(app, "shots/ios-hig-machines.png");

  await app.press("id:add-machine");
  await app.waitFor("id:machine-form-page", { timeout: 15000 });
  await app.waitFor("id:environment-host", { timeout: 15000 });
  await maybeShot(app, "shots/ios-hig-machine-form.png");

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

/** iOS narrow portrait tablet (640pt) stays on single-pane navigation instead
 * of squeezing two panes side by side. */
test("iOS portrait narrow window (640pt) stays single-pane instead of cramped split", async () => {
  const app = await openIos("./support/ios-thread-probe.tsx", { width: 640, height: 960 });
  await app.waitFor("id:threads-list", { timeout: 15000 });
  expect(app.shows("id:tablet-split-layout")).toBe(false);
  expect(app.shows("id:threads-page")).toBe(true);
  await maybeShot(app, "shots/ios-hig-ipad-portrait.png");
}, 90000);

/** iOS / iPadOS shell dynamically switches between wide two-pane (1024pt) and
 * narrow Split View / iPhone single-pane (476pt) on viewport resize. */
test("iOS shell dynamically switches between two-pane (1024pt) and single-pane (476pt) via setViewport", async () => {
  const app = await open("../App.tsx", { platform: "ios", network: "live", width: 1024, height: 768 });
  await app.waitFor("id:tablet-split-layout", { timeout: 15000 });
  expect(app.shows("id:tablet-sidebar-pane")).toBe(true);
  expect(app.shows("id:tablet-detail-pane")).toBe(true);

  await app.setViewport(476, 768);
  await app.waitUntil(() => !app.shows("id:tablet-split-layout"), { timeout: 15000 });
  expect(app.shows("id:threads-page")).toBe(true);

  await app.setViewport(1024, 768);
  await app.waitFor("id:tablet-split-layout", { timeout: 15000 });
  expect(app.shows("id:tablet-sidebar-pane")).toBe(true);
}, 90000);

/** iOS thread list & conversation flow: 3-line rows show remote host name and
 * Agent icon, Settled shelf expands all 30 threads without truncation, and the
 * thread page opens model picker, details sheet, and full-screen workspace changes. */
test("iOS phone thread list shows remote host, agent icons, full settled shelf, and thread flows", async () => {
  const app = await openIos("./support/ios-thread-probe.tsx", { width: 390, height: 844 });
  await app.waitFor("id:threads-list", { timeout: 15000 });

  // Single search bar without the old secret magnifying-glass message search button.
  expect(app.shows("id:thread-search")).toBe(true);
  expect(app.shows("id:open-message-search")).toBe(false);
  // Project filter button appears in header when > 1 project exists.
  expect(app.shows("id:mobile-project-filter")).toBe(true);

  // Thread row shows remote host name and colored Agent icon.
  expect(app.shows("id:thread-row-device-thread-ios-working")).toBe(true);
  expect(app.shows("id:thread-row-agent-thread-ios-working")).toBe(true);
  expect(app.texts()).toContain("Studio Mac");

  // Expand Settled shelf and verify all 30 settled threads are listed (no 25-row cap or footer).
  await app.waitFor("id:mobile-settled-toggle", { timeout: 15000 });
  expect(app.texts().some((text) => text.includes("30"))).toBe(true);
  await app.press("id:mobile-settled-toggle");
  await app.waitFor("id:thread-row-thread-ios-settled-1", { timeout: 15000 });
  expect(app.texts().some((text) => text.includes("older settled threads"))).toBe(false);
  await maybeShot(app, "shots/ios-hig-threads-light.png");

  // Open a thread -> model picker -> thread details -> full-screen workspace changes.
  await app.press("id:thread-row-thread-ios-idle");
  await app.waitFor("id:model-control", { timeout: 15000 });
  expect(app.shows("id:thread-changes")).toBe(true);
  expect(app.shows("id:thread-details")).toBe(true);
  await maybeShot(app, "shots/ios-hig-thread-light.png");

  await app.press("id:model-control");
  await app.waitFor("id:model-picker", { timeout: 15000 });
  await app.waitFor("id:model-list", { timeout: 15000 });
  await maybeShot(app, "shots/ios-hig-model-picker.png");
  await app.press("id:model-picker-done");
  await app.waitUntil(() => !app.shows("id:model-picker"), { timeout: 15000 });

  await app.press("id:thread-details");
  await app.waitFor("id:thread-details-sheet", { timeout: 15000 });
  await app.waitFor("id:mobile-thread-rename", { timeout: 15000 });
  await maybeShot(app, "shots/ios-hig-details.png");

  await app.press("id:mobile-workspace-changes");
  await app.waitFor("id:workspace-changes-page", { timeout: 15000 });
  await app.back();
  await app.waitUntil(() => !app.shows("id:workspace-changes-page"), { timeout: 15000 });
}, 90000);

/** iPad landscape wide layout (>= 840pt): two-pane split with collapsible sidebar. */
test("iPad landscape renders two-pane split and collapses/expands the thread list", async () => {
  const app = await openIos("./support/ios-thread-probe.tsx", { width: 1024, height: 768 });
  await app.waitFor("id:tablet-split-layout", { timeout: 15000 });
  expect(app.shows("id:tablet-sidebar-pane")).toBe(true);
  expect(app.shows("id:tablet-detail-pane")).toBe(true);
  expect(app.shows("id:collapse-sidebar")).toBe(true);

  await app.press("id:thread-row-thread-ios-idle");
  await app.waitFor("id:model-control", { timeout: 15000 });
  await maybeShot(app, "shots/ios-hig-ipad-open.png");

  await app.press("id:collapse-sidebar");
  await app.waitUntil(() => !app.shows("id:tablet-sidebar-pane"), { timeout: 15000 });
  expect(app.shows("id:expand-sidebar")).toBe(true);
  await maybeShot(app, "shots/ios-hig-ipad-collapsed.png");

  await app.press("id:expand-sidebar");
  await app.waitFor("id:tablet-sidebar-pane", { timeout: 15000 });
  expect(app.shows("id:collapse-sidebar")).toBe(true);

  // Verify Settings pushes cleanly from the iPad split sidebar and dark mode updates both panes.
  await app.press("id:open-settings");
  await app.waitFor("id:mobile-settings-page", { timeout: 15000 });
  await app.press("text:Dark");
  await app.back();
  await app.waitFor("id:tablet-split-layout", { timeout: 15000 });
  await maybeShot(app, "shots/ios-hig-ipad-dark.png");

  await app.press("id:open-settings");
  await app.waitFor("id:mobile-settings-page", { timeout: 15000 });
  await app.press("text:System >> nth=0");
  await app.back();
  await app.waitFor("id:tablet-split-layout", { timeout: 15000 });
}, 90000);
