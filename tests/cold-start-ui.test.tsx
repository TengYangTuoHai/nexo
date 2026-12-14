import { expect, open, test } from "nsh/test";
import { startLocalTestThread } from "./support/test-new-thread";

/** Where a launch lands. The window opens on the draft lane — the headline and an
 * empty composer — not on a thread the daemon lists: the first row of the list is
 * not the person's last, and a row is written by the first prompt, not by opening
 * the window.
 *
 * Run with `scripts/test.sh tests/cold-start-ui.test.tsx --target macos --display 2`. */
async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30_000 });
  await app.wait(600);
  return app;
}

test("a launch opens on the draft lane, not on a listed thread", async () => {
  const app = await launch();
  /* The lane is the draft's: the composer is there and nothing is written in it. */
  expect(app.shows("id:composer-input")).toBe(true);
  expect(app.shows("id:composer-send")).toBe(true);
  /* The header reads the draft's own title, and no transcript is drawn: the
   * headline is the draft lane's, not a thread's. */
  expect(app.shows("id:thread-title")).toBe(true);
  expect(app.shows("id:transcript")).toBe(false);
  await app.screenshot("shots/cold-start-draft-lane.png");

  /* The thread an earlier run left is in the sidebar, not on screen. */
  await startLocalTestThread(app);
  await app.wait(600);
  expect(app.shows("id:transcript")).toBe(true);

  /* A second window of the same daemon: the draft lane again, with the thread the
   * first window made in the list beside it. */
  const fresh = await launch();
  expect(fresh.shows("id:transcript")).toBe(false);
  expect(fresh.shows("id:composer-send")).toBe(true);
  await fresh.screenshot("shots/cold-start-second-window.png");
});