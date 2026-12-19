import { expect, open, test } from "nsh/test";

/** The light appearance's selected row reads against the sidebar's near-white
 * surface: a primary wash for the row on screen, a neutral wash under the pointer,
 * so the two states stay apart.
 *
 * Seeded the same way as the sidebar row's hover acceptance:
 * `STATE=$(mktemp -d -t nexo-r3-qa-selection-XXXX) &&
 *  cargo run -q -p nexo-daemon --example recovery-fixture -- "$STATE" --sidebar-row &&
 *  NEXO_STATE_DIR=$STATE scripts/test.sh tests/sidebar-selection-ui.test.tsx --target macos --display 2` */
test("the selected row reads in the light appearance", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
    colorScheme: "light",
    storage: null,
  });
  await app.waitFor("id:thread-sidebar");
  await app.wait(700);

  await app.press("id:sidebar-thread-qa-row-3");
  await app.wait(500);
  expect(app.viewStyle("id:sidebar-thread-qa-row-3")?.backgroundColor).toBe("#dfe5f6ff");
  expect(app.viewStyle("id:sidebar-thread-qa-row-2")?.backgroundColor).toBeFalsy();
  await app.screenshot("shots/sidebar-selection-light.png");

  await app.hover("id:sidebar-thread-qa-row-2");
  await app.wait(300);
  expect(app.viewStyle("id:sidebar-thread-qa-row-2")?.backgroundColor).toBe("#f0f0f1ff");
  await app.screenshot("shots/sidebar-selection-light-hover.png");
  app.dispose();
}, 30_000);
