import { expect, open, test } from "nsh/test";

test("choose a device, then a project; the project is all a new thread needs", async () => {
  const app = await open("./support/new-thread-picker-probe.tsx");
  await app.waitFor("id:sidebar-new-thread-environment-local");
  expect(app.shows("id:sidebar-new-thread-project-local-project")).toBe(false);
  await app.screenshot("shots/new-thread-multiple-environments.png");
  await app.press("id:sidebar-new-thread-environment-local");
  /* No agent step: which agent runs the thread is the composer's model picker's
   * decision, made in the draft the project opens. */
  await app.waitFor("id:sidebar-new-thread-project-local-project");
  expect(app.shows("id:sidebar-new-thread-agent-pi")).toBe(false);
  expect(app.texts()).toContain("Current ·");
  await app.screenshot("shots/new-thread-project-step.png");
  expect(app.shows("id:sidebar-new-thread-project-remote-project")).toBe(false);
  expect(app.shows("id:sidebar-new-thread-project-local-copy")).toBe(false);
  await app.press("id:sidebar-new-thread-back");
  await app.waitFor("id:sidebar-new-thread-environment-empty");
  await app.press("id:sidebar-new-thread-environment-empty");
  await app.waitFor("text:No projects on this device. Add a project to continue.");
  await app.press("id:sidebar-new-thread-back");
  await app.waitFor("id:sidebar-new-thread-environment-empty");
  await app.type("label:Search environments for a new thread", "Build server");
  await app.keyboard.press("enter");
  await app.waitFor("id:sidebar-new-thread-project-remote-project");
  expect(app.shows("id:sidebar-new-thread-project-local-project")).toBe(false);
  await app.type("label:Search projects to start a thread in", "beta");
  /* What the dialog reports is where the draft would run: its project, and nothing
   * created yet. */
  await app.press("id:sidebar-new-thread-project-remote-project");
  await app.waitFor("id:new-thread-selection");
  expect(app.texts()).toContain("remote-project");
});

test("an open project picker updates when repository identities arrive", async () => {
  const app = await open("./support/new-thread-live-groups-probe.tsx");
  await app.waitFor("id:sidebar-new-thread-environment-local");
  await app.press("id:sidebar-new-thread-environment-local");
  await app.waitFor("id:sidebar-new-thread-project-a");
  await app.waitFor("id:sidebar-new-thread-project-b");
  await app.waitFor("id:sidebar-new-thread-project-b", { state: "gone", timeout: 10000 });
  expect(app.texts()).toContain("team/shared");
});
