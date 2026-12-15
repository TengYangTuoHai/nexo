/** A patch the workspace panel shows: the diff view reads a `git diff` it is
 * given, so the panel draws no rows of its own. The proof is the lines the view
 * names for itself — `diff-line:<side>:<number>` — for a patch with one change. */
import { expect, open, test } from "nsh/test";

test("the patch view draws the change it is given", async () => {
  const app = await open("./support/patch-view-fixture.tsx", { platform: "macos", width: 560, height: 400 });
  await app.waitFor("id:workspace-change-patch");
  await app.wait(500);

  const removed = "id:diff-line:old:2";
  const added = "id:diff-line:new:2";
  expect(app.shows(removed)).toBe(true);
  expect(app.shows(added)).toBe(true);
  /* The view scrolls its own rows: the panel gives it the column, not a list. */
  expect(app.layout("id:workspace-change-patch")?.width).toBeGreaterThan(0);

  await app.screenshot("shots/patch-view.png");
  app.dispose();
});
