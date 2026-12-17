/** The sidebar pages its thread list by scrolling to its end. Seeded with the
 * default recovery fixture's 205 threads:
 * `STATE=$(mktemp -d -t nexo-r3-qa-list-XXXX) &&
 *  cargo run -q -p nexo-daemon --example recovery-fixture -- "$STATE" &&
 *  NEXO_STATE_DIR=$STATE scripts/test.sh tests/thread-list-pagination-ui.test.tsx --target macos --display 2` */
import { expect, open, test } from "nsh/test";

test("desktop sidebar loads the next thread page when scrolled to the end", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1100, height: 820, network: "live" });
  await app.waitFor("id:sidebar-thread-qa-main", { timeout: 20000 });
  expect(app.shows("id:load-more-threads")).toBe(false);
  expect(app.shows("id:sidebar-thread-qa-200")).toBe(false);

  for (let attempt = 0; attempt < 8 && !app.shows("id:sidebar-thread-qa-204"); attempt += 1) {
    await app.scroll("id:thread-sidebar", 4000);
    await app.wait(200);
  }
  await app.waitFor("id:sidebar-thread-qa-204", { timeout: 15000 });
  await app.screenshot("shots/thread-list-older.png");
}, 120_000);
