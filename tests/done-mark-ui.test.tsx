/** The done-mark dismissal kept in storage: the window opens with the marks it
 * kept dismissed, and a dismissal is kept for the next window. A probe window
 * seeded with what storage holds keeps the read and the write out of the daemon.
 *
 *   scripts/test.sh tests/done-mark-ui.test.tsx --target macos
 */
import { expect, open, test } from "nsh/test";

async function launch(storage?: Record<string, string>) {
  const app = await open("./support/done-mark-probe.tsx", { platform: "macos", storage });
  await app.waitFor("id:probe-state");
  return app;
}

test("a mark a window dismissed is kept for the next one", async () => {
  const app = await launch();
  await app.waitUntil(() => app.shows("text:visible"));

  await app.press("id:probe-dismiss");
  await app.waitUntil(() => app.shows("text:hidden"));

  /* The dismissal is written, not just shown: the next window reads the same
   * key back. */
  await app.waitUntil(() => (app.storage().done_mark_dismissed ?? "").includes("t-probe"), { timeout: 10_000 });
});

test("a stored dismissal leaves the mark hidden on a fresh window", async () => {
  const app = await launch({
    done_mark_dismissed: JSON.stringify({ "t-probe": "2026-11-20T08:00:00.000Z" }),
  });
  await app.waitUntil(() => app.shows("text:hidden"));
  expect(app.shows("text:visible")).toBe(false);
});
