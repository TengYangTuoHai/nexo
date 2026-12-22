import { expect, open, test } from "nsh/test";

/** Rows in a shelf keep their surfaces apart. Two rows that both show a surface —
 * the one on screen and the one under the pointer — are two rows, not one block
 * with a waist: each row's rounded fill keeps a gap to the next, the 4pt step the
 * thread list itself is built on. The Working shelf holds running threads, the
 * Settled shelf what the person put away, and both draw the row group the same way.
 *
 * Seeded the way the sidebar row's hover acceptance is:
 * `STATE=$(mktemp -d -t nexo-r3-qa-gap-XXXX) &&
 *  cargo run -q -p nexo-daemon --example recovery-fixture -- "$STATE" --sidebar-row &&
 *  NEXO_STATE_DIR=$STATE scripts/test.sh tests/sidebar-shelf-gap-ui.test.tsx --target macos` */

/** The step between two thread rows (`ROW_GAP` in `App.tsx`). */
const ROW_GAP = 4;

type App = Awaited<ReturnType<typeof open>>;

async function launch(colorScheme: "light" | "dark") {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
    colorScheme,
    storage: null,
  });
  await app.waitFor("id:thread-sidebar");
  await app.wait(700);
  return app;
}

/** Starts a run the scripted Pi keeps open for 20 s, so its row stays in the
 * Working shelf while the shelf is read. */
async function startRun(app: App, id: string, prompt: string) {
  await app.press(`id:sidebar-thread-${id}`);
  await app.type("id:composer-input", prompt);
  await app.keyboard.press("enter");
  await app.waitFor(`id:sidebar-thread-run-${id}`);
}

/** The vertical space between two rows, read from layout rather than from a
 * style: what the person sees is where the rows land. */
function rowGap(app: App, one: string, other: string): number {
  const first = app.layout(one);
  const second = app.layout(other);
  expect(first).not.toBeNull();
  expect(second).not.toBeNull();
  const [top, bottom] = first!.y <= second!.y ? [first!, second!] : [second!, first!];
  return Math.round(bottom.y - (top.y + top.height));
}

/** Puts a row on the Settled shelf with the row's own action, the way the person
 * does: the surface lifts under the pointer and offers settle. */
async function settle(app: App, id: string) {
  await app.hover(`id:sidebar-thread-${id}`);
  await app.press(`id:sidebar-thread-action-${id}`);
  await app.waitFor("id:sidebar-section-settled");
}

test("the Working shelf keeps a gap between its rows", async () => {
  const app = await launch("light");
  await startRun(app, "qa-row-1", "sleep while the first row is read");
  await startRun(app, "qa-row-3", "sleep while the third row is read");

  /* The row on screen is a working row, and the row under the pointer is the one
   * beside it: the state the screenshot that reported this was in. */
  await app.press("id:sidebar-thread-qa-row-1");
  await app.wait(400);
  await app.hover("id:sidebar-thread-qa-row-3");
  expect(rowGap(app, "id:sidebar-thread-qa-row-1", "id:sidebar-thread-qa-row-3")).toBe(ROW_GAP);
  await app.screenshot("shots/sidebar-shelf-gap-light.png");

  /* The same two surfaces in the dark appearance: a gap reads there for the same
   * reason, the two fills are what differ. The runs still hold the shelf open. */
  app.dispose();
  const dark = await launch("dark");
  await dark.press("id:sidebar-thread-qa-row-1");
  await dark.wait(400);
  await dark.hover("id:sidebar-thread-qa-row-3");
  expect(rowGap(dark, "id:sidebar-thread-qa-row-1", "id:sidebar-thread-qa-row-3")).toBe(ROW_GAP);
  await dark.screenshot("shots/sidebar-shelf-gap-dark.png");
  dark.dispose();
}, 60_000);

test("the Settled shelf keeps a gap between its rows", async () => {
  const app = await launch("light");
  await settle(app, "qa-row-1");
  await settle(app, "qa-row-2");

  /* Open the shelf and read the two rows it now holds: one on screen, one under
   * the pointer. */
  await app.press("id:sidebar-section-settled");
  await app.wait(400);
  await app.press("id:sidebar-thread-qa-row-1");
  await app.wait(300);
  await app.hover("id:sidebar-thread-qa-row-2");
  expect(rowGap(app, "id:sidebar-thread-qa-row-1", "id:sidebar-thread-qa-row-2")).toBe(ROW_GAP);
  await app.screenshot("shots/sidebar-settled-gap-light.png");

  /* The settled marks are the threads', not the window's: a new window opens on
   * the same two rows, drawn in the dark appearance. */
  app.dispose();
  const dark = await launch("dark");
  await dark.press("id:sidebar-section-settled");
  await dark.wait(400);
  await dark.press("id:sidebar-thread-qa-row-1");
  await dark.wait(300);
  await dark.hover("id:sidebar-thread-qa-row-2");
  expect(rowGap(dark, "id:sidebar-thread-qa-row-1", "id:sidebar-thread-qa-row-2")).toBe(ROW_GAP);
  await dark.screenshot("shots/sidebar-settled-gap-dark.png");
  dark.dispose();
}, 60_000);
