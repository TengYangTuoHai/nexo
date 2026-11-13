/** Real-window acceptance, called with isolated state by test-sidebar-macos.py. */
import { expect, open } from "nsh/test";
import type { App } from "nsh/test";

async function rename(app: App, title: string): Promise<string> {
  await app.rightClick("id:thread-title");
  await app.chooseMenuItem("Rename thread");
  const expected = `${app.value("id:rename-input")} / ${title}`;
  await app.type("id:rename-input", ` / ${title}`);
  await app.submit("id:rename-input");
  await app.waitFor(`text:${expected}`);
  return expected;
}

async function screenshot(app: App, path: string): Promise<void> {
  // Let the native host present the committed layout after a popup closes.
  await app.wait(200);
  await app.screenshot(path);
}

export async function verifyProjectSourceMenu(entry: string): Promise<void> {
  const app = await open(entry, { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitUntil(() => app.enabled("id:sidebar-add-project"), { timeout: 15000 });
  await app.type("id:composer-input", "Keep this draft when closing Sources");
  await app.type("id:thread-search", "Recovery QA");
  await app.press("id:sidebar-add-project");
  await app.waitFor("id:sidebar-add-project-dialog");
  expect(app.shows("text:Sources")).toBe(true);
  expect(app.shows("text:Local folder")).toBe(true);
  expect(app.shows("id:sidebar-project-query")).toBe(false);
  expect(app.enabled("id:sidebar-add-source-url")).toBe(false);
  await screenshot(app, "shots/add-project-01-sources.png");
  await app.type("label:Search project sources", "no-such-source");
  await app.waitFor("text:No matching sources.");
  await screenshot(app, "shots/add-project-04-search-empty.png");
  await app.keyboard.press("mod+a");
  await app.keyboard.press("backspace");
  await app.type("label:Search project sources", "local");
  expect(app.shows("text:Git URL")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("text:Git URL");
  await app.keyboard.press("escape");
  await app.waitFor("id:sidebar-add-project-dialog", { state: "gone" });
  expect(app.value("id:composer-input")).toBe("Keep this draft when closing Sources");
  expect(app.value("id:thread-search")).toBe("Recovery QA");

  await app.press("id:sidebar-filter");
  await app.press("id:sidebar-picker-add-project");
  await app.waitFor("id:sidebar-add-project-dialog");
  expect(app.shows("id:sidebar-project-panel")).toBe(false);
  await app.setViewport(800, 560);
  expect(app.shows("text:Local folder")).toBe(true);
  await screenshot(app, "shots/add-project-05-compact.png");
  // At this height the backdrop's center is below the palette.
  await app.setViewport(1280, 1000);
  await app.press("id:sidebar-add-project-backdrop");
  await app.waitFor("id:sidebar-add-project-dialog", { state: "gone" });
  expect(app.value("id:composer-input")).toBe("Keep this draft when closing Sources");
}

export async function verifyFolderChooserUnavailable(entry: string): Promise<void> {
  // Headless has no platform directory chooser: exercise the actual native refusal.
  const app = await open(entry, { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitUntil(() => app.enabled("id:sidebar-add-project"), { timeout: 15000 });
  await app.type("id:composer-input", "Preserve the draft after a chooser error");
  await app.press("id:sidebar-add-project");
  await app.keyboard.press("enter");
  await app.waitFor("id:sidebar-project-error");
  expect(app.enabled("id:sidebar-add-source-local")).toBe(true);
  expect(app.value("id:composer-input")).toBe("Preserve the draft after a chooser error");
  await app.press("id:sidebar-add-source-local");
  await app.waitFor("id:sidebar-project-error");
  expect(app.enabled("id:sidebar-add-source-local")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:sidebar-add-project-dialog", { state: "gone" });
  await app.press("id:sidebar-add-project");
  expect(app.shows("id:sidebar-project-error")).toBe(false);
  expect(app.value("id:composer-input")).toBe("Preserve the draft after a chooser error");
}

export async function verifySidebar(entry: string, folder: string): Promise<void> {
  const app = await open(entry, { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:sidebar-new-thread", { timeout: 15000 });
  await app.waitUntil(() => app.enabled("id:sidebar-new-thread"), { timeout: 15000 });
  await app.type("id:thread-search", "Recovery QA");
  await app.press("id:sidebar-filter");
  await app.waitFor("id:sidebar-project-panel");
  expect(app.value("id:thread-search")).toBe("Recovery QA");
  await screenshot(app, "shots/sidebar-01-project-filter.png");
  await app.keyboard.press("escape");
  await app.waitFor("id:sidebar-project-panel", { state: "gone" });

  await app.type("id:composer-input", "Keep this draft when cancelling");
  await app.press("id:sidebar-add-project");
  await app.waitFor("id:sidebar-add-project-dialog");
  expect(app.shows("text:Sources")).toBe(true);
  expect(app.shows("text:Local folder")).toBe(true);
  expect(app.shows("id:sidebar-project-query")).toBe(false);
  expect(app.enabled("id:sidebar-add-source-url")).toBe(false);
  await screenshot(app, "shots/add-project-01-sources.png");

  // The external macOS driver cancels the first real NSOpenPanel.
  await app.press("id:sidebar-add-source-local");
  await app.waitUntil(() => app.enabled("id:sidebar-add-source-local"), { timeout: 15000 });
  expect(app.shows("id:sidebar-add-project-dialog")).toBe(true);
  expect(app.shows("id:sidebar-project-error")).toBe(false);
  expect(app.value("id:composer-input")).toBe("Keep this draft when cancelling");
  expect(app.value("id:thread-search")).toBe("Recovery QA");
  await screenshot(app, "shots/add-project-03-cancelled.png");
  await app.keyboard.press("escape");
  await app.waitFor("id:sidebar-add-project-dialog", { state: "gone" });
  await app.press("id:sidebar-add-project");
  await app.setViewport(1280, 1000);
  await app.press("id:sidebar-add-project-backdrop");
  await app.waitFor("id:sidebar-add-project-dialog", { state: "gone" });
  await app.setViewport(1280, 820);
  expect(app.value("id:composer-input")).toBe("Keep this draft when cancelling");

  await app.press("id:sidebar-add-project");
  await app.type("label:Search project sources", "no-such-source");
  await app.waitFor("text:No matching sources.");
  await screenshot(app, "shots/add-project-04-search-empty.png");
  await app.keyboard.press("mod+a");
  await app.keyboard.press("backspace");
  await app.type("label:Search project sources", "local");
  expect(app.shows("text:Git URL")).toBe(false);
  // Return chooses Local folder; the driver selects the test folder in NSOpenPanel.
  await app.keyboard.press("enter");
  await app.waitFor("id:sidebar-add-project-dialog", { state: "gone", timeout: 15000 });
  await app.waitFor("text:What should we build in Sidebar project?", { timeout: 15000 });
  expect(app.value("id:thread-search")).toBe("");
  const originalTitle = await rename(app, "Added project session");
  await screenshot(app, "shots/sidebar-03-project-added.png");

  // Multi-project creates must ask, rather than using the old active project.
  await app.press("id:sidebar-new-thread");
  await app.waitFor("id:sidebar-new-thread-environment-local");
  await app.press("id:sidebar-new-thread-environment-local");
  await app.waitFor("label:Search projects to start a thread in");
  expect(app.shows("text:Projects · This Mac")).toBe(true);
  expect(app.shows("id:sidebar-project-query")).toBe(false);
  await screenshot(app, "shots/sidebar-04-new-thread-picker.png");
  await app.type("label:Search projects to start a thread in", "Sidebar project");
  await app.keyboard.press("enter");
  await app.waitFor("id:sidebar-new-thread-dialog", { state: "gone", timeout: 15000 });
  const secondTitle = await rename(app, "Sidebar created session");

  // The real picker receives Shift+Return without submitting the composer.
  await app.press("id:sidebar-filter");
  await app.type("id:sidebar-project-query", "Sidebar project");
  await app.keyboard.press("shift+enter");
  expect(app.shows("id:sidebar-project-panel")).toBe(true);
  await app.press("id:sidebar-panel-close");
  await app.press("id:sidebar-filter");
  await app.type("id:sidebar-project-query", "Recovery workspace");
  await app.keyboard.press("shift+enter");
  expect(app.shows("id:sidebar-project-panel")).toBe(true);
  await screenshot(app, "shots/sidebar-09-multiple-projects.png");
  await app.keyboard.press("escape");
  // ⌘N across projects opens the same palette; Sources stays the sidebar's own control.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:sidebar-new-thread-dialog");
  expect(app.shows("text:Local folder")).toBe(false);
  await screenshot(app, "shots/sidebar-04b-new-thread-shortcut.png");
  await app.keyboard.press("escape");
  await app.press("id:sidebar-add-project");
  await app.waitFor("id:sidebar-add-project-dialog");
  expect(app.shows("id:sidebar-new-thread-dialog")).toBe(false);
  expect(app.shows("text:Local folder")).toBe(true);
  await app.keyboard.press("escape");
  await app.press("id:sidebar-clear-scope");

  // Scope applies independently of title search and uses the selected project.
  await app.press("id:sidebar-filter");
  await app.type("id:sidebar-project-query", "Sidebar project");
  await app.submit("id:sidebar-project-query");
  await app.waitFor("id:sidebar-project-panel", { state: "gone" });
  await app.waitFor("id:sidebar-project-scope");
  expect(app.shows("id:sidebar-thread-qa-main")).toBe(false);
  await screenshot(app, "shots/sidebar-05-project-scoped.png");
  await app.press("id:sidebar-new-thread");
  await app.waitFor("id:sidebar-new-thread-environment-local");
  await app.press("id:sidebar-new-thread-environment-local");
  await app.type("label:Search projects to start a thread in", "Sidebar project");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.enabled("id:sidebar-new-thread") && app.shows("text:What should we build in Sidebar project?"), { timeout: 15000 });
  const scopedTitle = await rename(app, "Scoped session");
  await app.type("id:composer-input", "Check the selected project workspace");
  await app.submit("id:composer-input");
  await app.waitFor("text:hello", { timeout: 15000 });
  await screenshot(app, "shots/sidebar-06-session-response.png");

  // Settled search is filtered before truncation, with consistent counts.
  await app.waitFor("id:composer-stop", { state: "gone", timeout: 10000 });
  await app.wait(200);
  await app.press(`id:thread-sidebar >> label:${originalTitle}`);
  await app.waitFor(`id:thread-title >> text:${originalTitle}`);
  await app.rightClick("id:thread-title");
  await app.chooseMenuItem("Settle thread");
  await app.type("id:thread-search", "Added project session");
  await app.waitFor("text:Settled");
  await app.press("text:Settled");
  await app.waitFor(`id:thread-sidebar >> text:${originalTitle}`);
  expect(app.shows(`id:thread-sidebar >> text:${secondTitle}`)).toBe(false);
  await screenshot(app, "shots/sidebar-07-filtered-settled.png");
  await app.press("id:sidebar-clear-search");

  // Re-add must preserve project identity and reuse an existing unsettled row.
  await app.press("id:sidebar-add-project");
  await app.press("id:sidebar-add-source-local");
  await app.waitFor("id:sidebar-add-project-dialog", { state: "gone", timeout: 15000 });
  await app.waitFor(`id:thread-sidebar >> text:${scopedTitle}`);

  // A second real window reads persisted projects and can find their sessions.
  const second = await open(entry, { platform: "macos", width: 1280, height: 820, network: "live" });
  await second.waitUntil(() => second.enabled("id:sidebar-new-thread"), { timeout: 15000 });
  await second.press("id:sidebar-filter");
  await second.type("id:sidebar-project-query", folder);
  await second.submit("id:sidebar-project-query");
  await second.waitFor("id:sidebar-project-scope");
  await second.waitFor(`text:${scopedTitle}`);
  await screenshot(second, "shots/sidebar-08-reopened.png");
  console.log("sidebar acceptance: source palette, native chooser, cancel, add, create, scoped create, send, settle, re-add, second window passed");
}
