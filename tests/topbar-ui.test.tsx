import { expect, open, test } from "nsh/test";
import { startLocalTestThread } from "./support/test-new-thread";

/** Screenshots of the main area's header on the macOS host, for eyeballing the
 * T3 Code `ChatHeader` alignment. Run with
 * `nsh test topbar-ui.test.tsx --target macos --display 2`. */
async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.wait(900);
  return app;
}

/** A thread to act on: a draft has no thread, so it has no thread menu. */
async function launchWithThread() {
  const app = await launch();
  await startLocalTestThread(app);
  await app.wait(500);
  return app;
}

test("the project mark belongs to the project", async () => {
  const app = await launch();
  expect(app.shows("id:header-project-mark >> text:NN")).toBe(true);
  expect(app.shows("id:header-project >> text:nexo-nsh")).toBe(true);
});

test("the breadcrumb and its chevron", async () => {
  /* A thread of its own: a launch opens on the draft lane, so the header has to
   * be read over a thread this test started. */
  const app = await launchWithThread();

  /* T3 Code's header is the thread's breadcrumb: the project, then the thread. */
  expect(app.shows("id:header-project")).toBe(true);
  expect(app.shows("id:header-project-mark")).toBe(true);
  expect(app.shows("id:thread-title")).toBe(true);
  await app.screenshot("shots/tb-1-header.png");

  /* The title's chevron is the way into the thread's menu, and it waits for the
   * pointer. Opening that menu is the next test's subject. */
  await app.hover("id:thread-title");
  await app.wait(200);
  expect(app.shows("id:thread-title-menu")).toBe(true);
  await app.screenshot("shots/tb-2-hover.png");
});

test("the thread menu, from the pointer and from a click", async () => {
  const app = await launchWithThread();
  /* The chevron that opens the thread's menu appears only under the pointer. */
  await app.hover("id:thread-title");
  await app.wait(200);
  expect(app.shows("id:thread-title-menu")).toBe(true);
  await app.screenshot("shots/tb-2b-hover.png");

  /* Pressing it opens the menu at once, without the click's rename delay. */
  await app.press("id:thread-title-menu");
  await app.wait(200);
  expect((app.menu() ?? []).map((item) => item.label)).toContain("Rename thread");
  await app.closeMenu();
  await app.wait(300);
  await app.hover("id:header-project");
  await app.wait(100);
  /* A right click anywhere on the breadcrumb opens it at the pointer. */
  await app.rightClick("id:thread-title");
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0, { timeout: 5000 });
  expect((app.menu() ?? []).map((item) => item.label)).toEqual([
    "Rename thread",
    "Settle thread",
    "Copy path",
  ]);
  await app.screenshot("shots/tb-3-menu.png");
  await app.closeMenu();
  await app.wait(300);

  /* A single click opens the same menu, once the rename interval has passed. */
  await app.hover("id:thread-title");
  await app.wait(100);
  await app.press("id:thread-title");
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0, { timeout: 5000 });
  expect((app.menu() ?? []).map((item) => item.label)).toContain("Settle thread");
  await app.closeMenu();
});

test("renaming the thread from the header", async () => {
  const app = await launchWithThread();
  await app.rightClick("id:thread-title");
  await app.chooseMenuItem("Rename thread");
  await app.waitFor("id:rename-input");
  await app.screenshot("shots/tb-4-renaming.png");

  await app.type("id:rename-input", " (kept)");
  await app.submit("id:rename-input");
  await app.wait(400);
  expect(app.shows("text:New thread (kept)")).toBe(true);
  await app.screenshot("shots/tb-5-renamed.png");

  /* The title belongs to the thread, so it is back when the thread is. */
  await startLocalTestThread(app);
  await app.wait(1500);
  await app.screenshot("shots/tb-6-new-thread.png");
  /* The title belongs to its thread: only its own row still reads it. */
  expect(app.texts().filter((t) => t.includes("(kept)")).length).toBe(1);
});

test("Escape leaves the rename without changing the title", async () => {
  const app = await launchWithThread();
  await app.rightClick("id:thread-title");
  await app.chooseMenuItem("Rename thread");
  await app.waitFor("id:rename-input");
  await app.type("id:rename-input", " never kept");
  await app.keyboard.press("Escape");
  await app.wait(400);
  expect(app.shows("id:rename-input")).toBe(false);
  expect(app.shows("text:New thread never kept")).toBe(false);
});

test("Escape closes the message search dialog", async () => {
  const app = await launchWithThread();
  await app.keyboard.press("mod+shift+f");
  await app.waitFor("id:message-search-dialog");
  await app.keyboard.press("escape");
  await app.wait(300);
  expect(app.shows("id:message-search-dialog")).toBe(false);
});

test("the header once the sidebar is away", async () => {
  const app = await launchWithThread();
  await app.press("label:Hide sidebar");
  await app.wait(500);
  /* The bar takes the sidebar's toggle back, clear of the window controls. */
  expect(app.shows("label:Show sidebar")).toBe(true);
  await app.screenshot("shots/tb-7-collapsed.png");
});

test("the panel controls at the header's right end", async () => {
  const app = await launchWithThread();
  expect(app.shows("id:header-toggle-thread-details")).toBe(true);
  expect(app.shows("id:header-toggle-terminal-drawer")).toBe(true);
  expect(app.shows("id:header-toggle-right-panel")).toBe(true);

  await app.press("id:header-toggle-thread-details");
  await app.wait(600);
  expect(app.shows("id:thread-details-card")).toBe(true);
  expect(app.shows("id:details-checkout")).toBe(true);
  expect(app.shows("id:details-branch")).toBe(true);
  expect(app.shows("id:details-model")).toBe(true);
  await app.screenshot("shots/tb-8-details.png");

  /* Over a transcript the card floats above the messages and still stops above the
   * composer, which is why its frame is measured rather than fixed. */
  await app.type("id:composer-input", "Reply with the single word ok.");
  await app.keyboard.press("enter");
  await app.wait(7000);
  expect(app.shows("id:thread-details-card")).toBe(true);
  await app.screenshot("shots/tb-9-details-transcript.png");

  await app.press("id:header-toggle-thread-details");
  await app.wait(600);
  expect(app.shows("id:thread-details-card")).toBe(false);

  await app.press("id:header-toggle-right-panel");
  await app.waitFor("id:workspace-changes-panel");
  await app.waitUntil(() => app.shows("id:workspace-changes-files")
    || app.texts().includes("No workspace changes.")
    || app.texts().includes("This workspace is outside a Git repository."));
  expect(app.shows("id:chat-column >> id:header-toggle-thread-details")).toBe(true);
  expect(app.shows("id:chat-column >> id:header-toggle-terminal-drawer")).toBe(true);
  expect(app.shows("id:chat-column >> id:header-toggle-right-panel")).toBe(true);
  expect(app.shows("id:chat-column >> id:workspace-changes-panel")).toBe(false);
  expect(app.shows("id:right-panel >> id:workspace-changes-panel")).toBe(true);
  await app.screenshot("shots/workspace-right-sidebar-open.png");
  await app.press("id:header-toggle-right-panel");
  await app.waitFor("id:workspace-changes-panel", { state: "gone" });
  await app.screenshot("shots/workspace-right-sidebar-closed.png");

  await app.press("id:header-toggle-terminal-drawer");
  await app.waitFor("id:terminal-empty-new");
  await app.press("id:header-toggle-right-panel");
  await app.waitFor("id:terminal-empty-new", { state: "gone" });
  await app.waitFor("id:workspace-changes-panel");
});

test("the unified right sidebar switches tabs cleanly in light, dark, and reduced motion", async () => {
  for (const variant of [
    { name: "light", appearance: "light" as const, reducedMotion: false },
    { name: "dark", appearance: "dark" as const, reducedMotion: false },
    { name: "reduced", appearance: "dark" as const, reducedMotion: true },
  ]) {
    const app = await open("../App.tsx", {
      platform: "macos",
      localeSettings: { languages: ["en-US"] },
      width: 1280,
      height: 820,
      network: "live",
      reducedMotion: variant.reducedMotion,
      storage: { theme_appearance: variant.appearance },
    });
    await app.waitFor("id:composer-input");
    await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
    await app.wait(400);

    // Send a prompt that yields clickable file links so all 4 right-sidebar tabs are exercised.
    await app.type("id:composer-input", "show me clickable files");
    await app.waitFor("id:composer-send", { timeout: 15000 });
    await app.press("id:composer-send");
    await app.waitFor("text:markdownLinks.ts", { timeout: 60000 });
    await app.wait(400);

    // 1. Header Terminal toggle opens the unified right sidebar on the Terminal tab.
    expect(app.shows("id:header-toggle-terminal-drawer")).toBe(true);
    await app.press("id:header-toggle-terminal-drawer");
    await app.waitFor("id:terminal-empty-new", { timeout: 15000 });
    expect(app.shows("id:right-panel >> id:unified-right-panel")).toBe(true);
    expect(app.shows("id:right-panel-tab-terminal")).toBe(true);
    expect(app.shows("id:right-panel-tab-changes")).toBe(true);
    expect(app.shows("id:right-panel-tab-scripts")).toBe(true);
    expect(app.shows("id:right-panel-tab-file")).toBe(false);
    if (variant.name !== "reduced") {
      await maybeShot(app, `shots/right-sidebar-terminal-${variant.name}.png`);
    }

    // 2. Switch to Workspace changes via the unified tab strip.
    await app.press("id:right-panel-tab-changes");
    await app.waitFor("id:workspace-changes-panel", { timeout: 15000 });
    await app.waitUntil(() => app.shows("id:workspace-changes-files")
      || app.texts().includes("No workspace changes.")
      || app.texts().includes("This workspace is outside a Git repository."), { timeout: 15000 });
    expect(app.shows("id:chat-column >> id:workspace-changes-panel")).toBe(false);
    if (variant.name !== "reduced") {
      await maybeShot(app, `shots/right-sidebar-changes-${variant.name}.png`);
    }

    // 3. Switch to Project scripts via the unified tab strip.
    await app.press("id:right-panel-tab-scripts");
    await app.waitFor("id:project-scripts-panel", { timeout: 15000 });
    await app.wait(300);
    if (variant.name !== "reduced") {
      await maybeShot(app, `shots/right-sidebar-scripts-${variant.name}.png`);
    }

    // 4. Switch back to Terminal, then click a Markdown file link: opens contextual File tab.
    await app.press("id:right-panel-tab-terminal");
    await app.waitFor("id:terminal-empty-new", { timeout: 15000 });
    await app.press("text:markdownLinks.ts");
    await app.waitFor("id:file-preview-editor", { timeout: 15000 });
    expect(app.shows("id:right-panel-tab-file")).toBe(true);
    expect(app.shows("id:right-panel-tab-file-close")).toBe(true);
    await app.wait(300);
    if (variant.name !== "reduced") {
      await maybeShot(app, `shots/right-sidebar-file-${variant.name}.png`);
    }

    // 5. Escape closes the File preview tab and returns cleanly to Terminal (previous tab).
    await app.keyboard.press("Escape");
    await app.waitFor("id:file-preview-panel", { state: "gone", timeout: 15000 });
    await app.waitFor("id:terminal-empty-new", { timeout: 15000 });
    expect(app.shows("id:right-panel-tab-file")).toBe(false);

    // 6. Close button on the unified right sidebar collapses it cleanly.
    await app.press("id:right-panel-close");
    await app.waitFor("id:unified-right-panel", { state: "gone", timeout: 15000 });

    // 7. Thread details -> Project scripts still opens the unified right sidebar on Scripts.
    await app.press("id:header-toggle-thread-details");
    await app.waitFor("id:details-project-scripts", { timeout: 15000 });
    await app.press("id:details-project-scripts");
    await app.waitFor("id:project-scripts-panel", { timeout: 15000 });
    expect(app.shows("id:thread-details-card")).toBe(false);

    // 8. Pressing the Terminal header toggle switches to Terminal, and pressing again closes.
    await app.press("id:header-toggle-terminal-drawer");
    await app.waitFor("id:terminal-empty-new", { timeout: 15000 });
    await app.press("id:header-toggle-terminal-drawer");
    await app.waitFor("id:unified-right-panel", { state: "gone", timeout: 15000 });
  }
}, 240_000);

async function maybeShot(app: Awaited<ReturnType<typeof open>>, path: string) {
  try {
    await app.screenshot(path);
  } catch (error) {
    if (!String(error).includes("screenshot needs a real platform")) throw error;
  }
}
