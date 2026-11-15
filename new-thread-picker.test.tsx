import { expect, open, test } from "nsh/test";

test("choose a device before a project, and return to choose another", async () => {
  const app = await open("./spike/new-thread-picker-probe.tsx");
  await app.waitFor("id:sidebar-new-thread-environment-local");
  expect(app.shows("id:sidebar-new-thread-project-local-project")).toBe(false);
  await app.screenshot("shots/new-thread-multiple-environments.png");
  await app.press("id:sidebar-new-thread-environment-local");
  /* The agent step sits between the device and the project: a thread keeps the
   * agent it was created with, so it is asked once, before the checkout. */
  await app.waitFor("id:sidebar-new-thread-agent-pi");
  expect(app.texts()).toContain("Last used ·");
  await app.screenshot("shots/new-thread-agent-step.png");
  await app.press("id:sidebar-new-thread-agent-pi");
  await app.waitFor("id:sidebar-new-thread-project-local-project");
  expect(app.texts()).toContain("Current ·");
  expect(app.shows("id:sidebar-new-thread-project-remote-project")).toBe(false);
  expect(app.shows("id:sidebar-new-thread-project-local-copy")).toBe(false);
  await app.press("id:sidebar-new-thread-back");
  await app.waitFor("id:sidebar-new-thread-agent-pi");
  await app.press("id:sidebar-new-thread-back");
  await app.waitFor("id:sidebar-new-thread-environment-empty");
  await app.press("id:sidebar-new-thread-environment-empty");
  await app.waitFor("id:sidebar-new-thread-agent-dsh");
  await app.press("id:sidebar-new-thread-agent-dsh");
  expect(app.texts()).toContain("No projects on this device. Add a project to continue.");
  await app.press("id:sidebar-new-thread-back");
  await app.waitFor("id:sidebar-new-thread-agent-pi");
  await app.press("id:sidebar-new-thread-back");
  await app.waitFor("id:sidebar-new-thread-environment-empty");
  await app.type("label:Search environments for a new thread", "Build server");
  await app.keyboard.press("enter");
  await app.waitFor("id:sidebar-new-thread-agent-dsh");
  await app.press("id:sidebar-new-thread-agent-dsh");
  await app.waitFor("id:sidebar-new-thread-project-remote-project");
  expect(app.shows("id:sidebar-new-thread-project-local-project")).toBe(false);
  await app.type("label:Search projects to start a thread in", "beta");
  await app.press("id:sidebar-new-thread-project-remote-project");
  /* An agent that keeps its own conversations asks which one: a fresh start, or one
   * the host already has. */
  await app.waitFor("id:sidebar-new-thread-session-fresh");
  expect(app.shows("id:sidebar-new-thread-session-sess-1")).toBe(true);
  await app.press("id:sidebar-new-thread-session-fresh");
  /* What the dialog reports is what the daemon needs: which project, which agent
   * runs the thread in it, and which stored conversation to start on. */
  expect(app.texts()).toContain("remote-project:dsh");
});

test("an open project picker updates when repository identities arrive", async () => {
  const app = await open("./spike/new-thread-live-groups-probe.tsx");
  await app.waitFor("id:sidebar-new-thread-environment-local");
  await app.press("id:sidebar-new-thread-environment-local");
  await app.waitFor("id:sidebar-new-thread-agent-pi");
  await app.press("id:sidebar-new-thread-agent-pi");
  await app.waitFor("id:sidebar-new-thread-project-a");
  await app.waitFor("id:sidebar-new-thread-project-b");
  await app.waitFor("id:sidebar-new-thread-project-b", { state: "gone", timeout: 10000 });
  expect(app.texts()).toContain("team/shared");
});
