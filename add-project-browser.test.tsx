import { expect, open, test } from "nsh/test";

test("switching environments ignores a late listing and selects the remote folder", async () => {
  const app = await open("./spike/add-project-browser-probe.tsx");
  await app.waitFor("id:add-project-environment-remote");
  await app.press("id:add-project-environment-remote");
  await app.waitFor("id:add-project-folder-work");
  await app.wait(400);
  expect(app.shows("id:add-project-folder-stale")).toBe(false);
  expect(app.shows("id:add-project-folder-.hidden")).toBe(false);
  await app.press("id:add-project-folder-work");
  await app.waitFor("id:add-project-folder-project");
  await app.press("id:add-project-submit");
  expect(app.texts()).toContain("remote:/remote/work");
});
