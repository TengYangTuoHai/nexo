import { expect, open, test } from "nsh/test";

test("two checkouts of one repository share a project filter", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => app.enabled("id:sidebar-add-project"), { timeout: 15000 });
  const groupLabel = "example/grouping-test";
  await app.waitUntil(() => app.count(`id:thread-sidebar >> text:${groupLabel}`) === 2, { timeout: 15000 });
  await app.press("id:sidebar-filter");
  await app.type("id:sidebar-project-query", "/repo-b");
  await app.waitFor(`id:sidebar-project-panel >> text:${groupLabel}`, { timeout: 15000 });
  await app.keyboard.press("mod+a");
  await app.type("id:sidebar-project-query", "/repo-a");
  await app.waitFor(`id:sidebar-project-panel >> text:${groupLabel}`);
  await app.screenshot("shots/sidebar-grouped-project-app.png");
  await app.press(`id:sidebar-project-panel >> text:${groupLabel}`);
  await app.waitFor("id:sidebar-project-panel", { state: "gone" });
  await app.waitUntil(() => app.count(`id:thread-sidebar >> text:${groupLabel}`) === 2, { timeout: 15000 });
  expect(app.texts()).toContain(groupLabel);
  await app.screenshot("shots/sidebar-grouped-threads-app.png");
  await app.type("id:thread-search", groupLabel);
  await app.waitUntil(() => app.count(`id:thread-sidebar >> text:${groupLabel}`) === 2, { timeout: 15000 });
});
