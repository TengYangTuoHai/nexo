import { expect, open, test } from "nsh/test";

// Run with an isolated NEXO_STATE_DIR and the freshly built daemon on PATH.
test("browse folders in the add project dialog", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => app.enabled("id:sidebar-add-project"), { timeout: 15000 });
  await app.press("id:sidebar-add-project");
  await app.waitFor("id:sidebar-add-project-dialog");
  await app.waitFor("id:add-project-parent", { timeout: 15000 });
  await app.type("id:add-project-path", "");
  await app.keyboard.press("mod+a");
  await app.type("id:add-project-path", "/usr/");
  await app.waitFor("id:add-project-folder-share", { timeout: 15000 });
  await app.screenshot("shots/add-project-browser.png");
  await app.type("id:add-project-path", "sh");
  await app.waitFor("id:add-project-folder-share");
  expect(app.shows("id:add-project-folder-bin")).toBe(false);
  await app.press("id:add-project-folder-share");
  await app.waitFor("id:add-project-folder-man", { timeout: 15000 });
  await app.screenshot("shots/add-project-browser-folder.png");
  await app.press("id:add-project-parent");
  await app.waitFor("id:add-project-folder-share", { timeout: 15000 });
  expect(app.enabled("id:add-project-submit")).toBe(true);
  await app.type("id:add-project-path", "");
  await app.keyboard.press("mod+a");
  await app.type("id:add-project-path", "/definitely/no-such-directory/");
  await app.waitFor("id:add-project-browse-error", { timeout: 15000 });
  await app.screenshot("shots/add-project-browser-error.png");
  await app.press("id:add-project-cancel");
  await app.waitFor("id:sidebar-add-project-dialog", { state: "gone" });
});

test("adding the selected folder registers it with the daemon", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => app.enabled("id:sidebar-add-project"), { timeout: 15000 });
  await app.press("id:sidebar-add-project");
  await app.waitFor("id:add-project-parent", { timeout: 15000 });
  await app.type("id:add-project-path", "");
  await app.keyboard.press("mod+a");
  await app.type("id:add-project-path", "/usr/share/");
  await app.waitFor("id:add-project-folder-man", { timeout: 15000 });
  await app.press("id:add-project-submit");
  await app.waitFor("id:sidebar-add-project-dialog", { state: "gone", timeout: 15000 });
  await app.wait(2000);
  await app.press("id:sidebar-filter");
  await app.waitFor("id:sidebar-project-panel");
  expect(app.texts()).toContain("share");
});
