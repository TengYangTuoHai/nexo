import { expect, open, test } from "nsh/test";

/** The Working shelf's own rule: it opens itself while it has tasks, and the user's
 * own close is final for the launch. A seeded state directory gives the rows and their
 * ids; no Pi runs beyond the one the prompt starts:
 * `STATE=$(mktemp -d -t nexo-r3-qa-row-XXXX) &&
 *  cargo run -q -p nexo-daemon --example recovery-fixture -- "$STATE" --sidebar-row &&
 *  NEXO_STATE_DIR=$STATE nsh test sidebar-shelves-ui.test.tsx --target macos --display 2` */
async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:thread-sidebar");
  await app.wait(700);
  return app;
}

test("the Working shelf opens itself while a thread works, and the person's close sticks", async () => {
  const app = await launch();

  /* Send the run in qa-row-3 and leave it running. The fixture's fake Pi streams its
   * turn slowly, so the row stays working long enough to read. */
  await app.press("id:sidebar-thread-qa-row-3");
  await app.type("id:composer-input", "Paint the sidebar row");
  await app.keyboard.press("enter");
  await app.waitFor("id:sidebar-thread-run-qa-row-3");

  /* Leave the working thread: the shelf is what shows it, and the row is only there
   * if the shelf auto-opened. A collapsed shelf would show only the routed row. */
  await app.press("id:sidebar-thread-qa-row-1");
  await app.wait(500);
  expect(app.shows("id:sidebar-thread-qa-row-3")).toBe(true);
  await app.screenshot("shots/sr-13b-working-auto-open.png");

  /* The person closes it by hand: the choice is final for this launch, so the task
   * landing later must not reopen it. */
  await app.press("id:sidebar-section-working");
  await app.wait(400);
  expect(app.shows("id:sidebar-thread-qa-row-3")).toBe(false);
  await app.screenshot("shots/sr-14b-working-closed.png");
});

test("Pinned and Active sections can be collapsed and reopened", async () => {
  const app = await launch();

  /* Both Pinned and Active start expanded. */
  expect(app.shows("id:sidebar-thread-qa-row-4")).toBe(true);
  expect(app.shows("id:sidebar-thread-qa-row-1")).toBe(true);
  expect(app.shows("id:sidebar-thread-qa-row-2")).toBe(true);

  /* Select an Active row so collapsing Pinned hides the pinned row completely. */
  await app.press("id:sidebar-thread-qa-row-1");
  await app.wait(300);

  await app.press("id:sidebar-section-pinned");
  await app.wait(300);
  expect(app.shows("id:sidebar-thread-qa-row-4")).toBe(false);
  await app.screenshot("shots/sr-15-pinned-collapsed.png");

  /* Collapsing Active hides non-selected Active rows while keeping the routed row. */
  await app.press("id:sidebar-section-active");
  await app.wait(300);
  expect(app.shows("id:sidebar-thread-qa-row-1")).toBe(true);
  expect(app.shows("id:sidebar-thread-qa-row-2")).toBe(false);
  await app.screenshot("shots/sr-16-active-collapsed.png");

  /* Reopening both restores their rows. */
  await app.press("id:sidebar-section-pinned");
  await app.press("id:sidebar-section-active");
  await app.wait(300);
  expect(app.shows("id:sidebar-thread-qa-row-4")).toBe(true);
  expect(app.shows("id:sidebar-thread-qa-row-2")).toBe(true);
  await app.screenshot("shots/sr-17-pinned-active-reopened.png");
});
