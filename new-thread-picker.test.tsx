import { expect, open, test } from "nsh/test";

test("choose a device before a project, and return to choose another", async () => {
  const app = await open("./spike/new-thread-picker-probe.tsx");
  await app.waitFor("id:sidebar-new-thread-environment-local");
  expect(app.shows("id:sidebar-new-thread-project-local-project")).toBe(false);
  await app.screenshot("shots/new-thread-multiple-environments.png");
  await app.press("id:sidebar-new-thread-environment-local");
  await app.waitFor("id:sidebar-new-thread-project-local-project");
  expect(app.texts()).toContain("Current ·");
  expect(app.shows("id:sidebar-new-thread-project-remote-project")).toBe(false);
  expect(app.shows("id:sidebar-new-thread-project-local-copy")).toBe(false);
  await app.press("id:sidebar-new-thread-back");
  await app.waitFor("id:sidebar-new-thread-environment-empty");
  await app.press("id:sidebar-new-thread-environment-empty");
  expect(app.texts()).toContain("No projects on this device. Add a project to continue.");
  await app.press("id:sidebar-new-thread-back");
  await app.type("label:Search environments for a new thread", "Build server");
  await app.keyboard.press("enter");
  await app.waitFor("id:sidebar-new-thread-project-remote-project");
  expect(app.shows("id:sidebar-new-thread-project-local-project")).toBe(false);
  await app.type("label:Search projects to start a thread in", "beta");
  await app.press("id:sidebar-new-thread-project-remote-project");
  expect(app.texts()).toContain("remote-project");
});

test("an open project picker updates when repository identities arrive", async () => {
  const app = await open("./spike/new-thread-live-groups-probe.tsx");
  await app.waitFor("id:sidebar-new-thread-environment-local");
  await app.press("id:sidebar-new-thread-environment-local");
  await app.waitFor("id:sidebar-new-thread-project-a");
  await app.waitFor("id:sidebar-new-thread-project-b");
  await app.waitFor("id:sidebar-new-thread-project-b", { state: "gone", timeout: 10000 });
  expect(app.texts()).toContain("team/shared");
});
