import { expect, open, test } from "nsh/test";

test("a repository on two devices is one searchable project group", async () => {
  const app = await open("./support/sidebar-environments-probe.tsx");
  await app.waitFor("id:sidebar-project-local-project");
  expect(app.shows("id:sidebar-project-remote-project")).toBe(false);
  expect(app.texts()).toContain("Build server · /work/app");
  expect(app.texts()).toContain("Test server · /work/app");
  await app.screenshot("shots/sidebar-project-environments.png");
  await app.type("id:sidebar-project-query", "/srv/app");
  expect(app.shows("id:sidebar-project-local-project")).toBe(true);
  expect(app.shows("id:sidebar-project-other-project")).toBe(false);
  await app.press("id:sidebar-project-local-project");
  expect(app.texts()).toContain(JSON.stringify(["repository", "github.com/team/app"]));
});
