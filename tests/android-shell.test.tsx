import { expect, open, test } from "nsh/test";

/** Android's native presenter: the toolbar actions are visible native views, the
 * machines sheet is an NSH bottom sheet, and the system back button walks back
 * through the sheet before closing it. */
test("Android phone shell renders native header actions and bottom sheets", async () => {
  const app = await open("../App.tsx", { platform: "android", network: "live" });
  await app.waitFor("id:thread-search", { timeout: 15000 });
  expect(app.shows("id:open-machines")).toBe(true);
  expect(app.shows("id:new-thread")).toBe(true);

  await app.press("id:open-machines");
  await app.waitFor("id:machines-sheet", { timeout: 15000 });
  await app.waitFor("id:add-machine", { timeout: 15000 });

  await app.press("id:add-machine");
  await app.waitFor("id:environment-host", { timeout: 15000 });
  await app.back();
  await app.waitUntil(() => !app.shows("id:environment-host"), { timeout: 15000 });
  await app.waitFor("id:add-machine", { timeout: 15000 });

  await app.back();
  await app.waitUntil(() => !app.shows("id:machines-sheet"), { timeout: 15000 });
  await app.waitFor("id:thread-search", { timeout: 15000 });
}, 90000);
