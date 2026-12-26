import { expect, open, test } from "nsh/test";

/** The sidebar row: T3 Code's card row under the pointer — the surface lifting, the
 * run's state giving its place to settle/un-settle, the title coming up
 * to full strength, and a pin turning into unpin.
 *
 * Five threads are seeded first, in a state directory of their own, so the rows and
 * their ids are known and no Pi runs:
 * `STATE=$(mktemp -d -t nexo-r3-qa-row-XXXX) &&
 *  cargo run -q -p nexo-daemon --example recovery-fixture -- "$STATE" --sidebar-row &&
 *  NEXO_STATE_DIR=$STATE nsh test sidebar-row-ui.test.tsx --target macos --display 2` */
async function launch() {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
    storage: { theme_appearance: "dark" },
  });
  await app.waitFor("id:thread-sidebar");
  await app.wait(700);
  return app;
}

test("a row lifts under the pointer and offers its own actions", async () => {
  const app = await launch();

  /* Resting: the pinned shelf, then Active, and no control in sight. */
  expect(app.shows("id:sidebar-pinned")).toBe(true);
  expect(app.shows("id:sidebar-thread-qa-row-2")).toBe(true);
  /* The row's bottom-left names the device it runs on; its state lives on the
   * top-right slot, not repeated below the title. */
  expect(app.shows("id:sidebar-thread-qa-row-2 >> text:This Mac")).toBe(true);
  await app.screenshot("shots/sr-1-rows.png");

  /* Pinned and in-progress rows fold under their headers, and a folded group
   * keeps showing the thread on screen. */
  await app.press("id:sidebar-section-pinned");
  await app.wait(250);
  expect(app.shows("id:sidebar-thread-qa-row-4")).toBe(false);
  await app.screenshot("shots/sr-1a-pinned-collapsed.png");
  await app.press("id:sidebar-section-pinned");
  await app.wait(250);
  expect(app.shows("id:sidebar-thread-qa-row-4")).toBe(true);

  await app.press("id:sidebar-thread-qa-row-2");
  await app.wait(250);
  await app.press("id:sidebar-section-active");
  await app.wait(250);
  expect(app.shows("id:sidebar-thread-qa-row-2")).toBe(true);
  expect(app.shows("id:sidebar-thread-qa-row-1")).toBe(false);
  await app.screenshot("shots/sr-1b-active-collapsed.png");
  await app.press("id:sidebar-section-active");
  await app.wait(250);
  expect(app.shows("id:sidebar-thread-qa-row-1")).toBe(true);

  /* An idle row under the pointer: the surface lifts, the title comes up to full
   * strength, and the settle control appears in the top-right slot. */
  await app.hover("id:sidebar-thread-qa-row-2");
  await app.wait(300);
  await app.screenshot("shots/sr-2-hover.png");

  /* Resting a moment longer opens T3 Code's thread card beside the row: the whole
   * title, the project, the branch and the model the thread answers with. */
  await app.wait(800);
  expect(app.shows("id:sidebar-thread-card-qa-row-2")).toBe(true);
  expect(app.shows("text:Fake Model · High")).toBe(true);
  await app.screenshot("shots/sr-3-thread-card.png");

  /* The pin belongs to the row: the row's own hover leaves it a pin, and the pin's
   * pointer turns it into unpin — T3 Code's `group/unpin`. */
  await app.hover("id:sidebar-thread-qa-row-4");
  await app.wait(300);
  await app.screenshot("shots/sr-4-pinned-hover.png");
  await app.hover("id:sidebar-thread-pin-qa-row-4");
  await app.wait(300);
  await app.screenshot("shots/sr-5-unpin.png");
  await app.press("id:sidebar-thread-pin-qa-row-4");
  await app.wait(600);
  expect(app.shows("id:sidebar-pinned")).toBe(false);
  await app.screenshot("shots/sr-6-unpinned.png");

  /* A run that ended as completed leaves its "done" mark in the corner: the row
   * reads as finished until the person clicks the session. */
  expect(app.shows("id:sidebar-thread-done-qa-row-3")).toBe(true);
  await app.screenshot("shots/sr-done-mark.png");
  await app.press("id:sidebar-thread-qa-row-3");
  await app.wait(300);
  expect(app.shows("id:sidebar-thread-done-qa-row-3")).toBe(false);

  /* Settle from the row itself: the run goes to the Settled shelf, and the row is
   * still there, now offering the way back. */
  await app.hover("id:sidebar-thread-qa-row-3");
  await app.wait(300);
  await app.screenshot("shots/sr-7-settle-action.png");
  await app.press("id:sidebar-thread-action-qa-row-3");
  await app.wait(600);
  expect(app.shows("id:sidebar-section-settled")).toBe(true);
  await app.screenshot("shots/sr-8-settled-shelf.png");

  /* A collapsed shelf keeps the row you are looking at, and this one is not it, so
   * the shelf is opened to read the settled row's own hover. */
  await app.press("id:sidebar-section-settled");
  await app.wait(400);
  expect(app.shows("id:sidebar-thread-qa-row-3")).toBe(true);

  /* Away from the row a settled thread's title recedes to the sidebar's muted
   * foreground; the pointer brings it back to full strength, T3 Code's
   * `shouldRecede` and its hover. */
  await app.hover("id:thread-search");
  await app.wait(300);
  expect(app.spanStyle("text:Settled when it is done >> nth=0").color).toBe("#a3a3a3ff");
  await app.screenshot("shots/sr-9-settled.png");

  await app.hover("id:sidebar-thread-qa-row-3");
  await app.wait(300);
  expect(app.spanStyle("text:Settled when it is done >> nth=0").color).toBe("#f1f3f7ff");
  await app.screenshot("shots/sr-10-unsettle-action.png");
  await app.press("id:sidebar-thread-action-qa-row-3");
  await app.wait(600);
  expect(app.shows("id:sidebar-section-settled")).toBe(false);
  expect(app.shows("id:sidebar-thread-qa-row-3")).toBe(true);
  await app.screenshot("shots/sr-11-unsettled.png");

  /* A run in flight leads its row with its state; how long it has been at it
   * sits beside the agent's mark, where an idle row shows the time it was last
   * touched. The fixture's fake Pi streams its turn slowly, so the row stays
   * working long enough to read. */
  await app.press("id:sidebar-thread-qa-row-1");
  await app.wait(600);
  await app.type("id:composer-input", "Paint the sidebar row");
  await app.keyboard.press("enter");
  await app.waitFor("id:sidebar-thread-run-qa-row-1");
  await app.wait(300);
  /* The state is the row's own, in the palette's `--update` blue. */
  expect(app.spanStyle("id:sidebar-thread-run-qa-row-1 >> text:Working").color).toBe("#366bf1ff");
  await app.screenshot("shots/sr-12-working.png");

  /* Under the pointer the state gives way to the row's own action. */
  await app.hover("id:sidebar-thread-qa-row-1");
  await app.wait(300);
  await app.screenshot("shots/sr-13-working-hover.png");
}, 60_000);
