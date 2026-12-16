import { expect, open, test } from "nsh/test";
import { openLocalDraft, pointDraftAtDsh } from "./support/test-new-thread";

/** The conversation step: a harness thread can start fresh or continue one of the
 * conversations the host already holds.
 *
 * Opening the host's store is the only way to see this list, so this runs the real
 * app against a real harness. Nothing is created: the dialog is escaped after the
 * list is photographed.
 *
 *   scripts/test.sh tests/sessions-ui.test.tsx --target macos
 */
test("a harness thread can continue a stored conversation", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
  });
  await app.waitFor("id:composer-input");
  await app.waitFor("id:sidebar-new-thread", { timeout: 90_000 });
  await openLocalDraft(app);
  await pointDraftAtDsh(app);

  /* The draft's conversation control opens the picker over the composer. */
  await app.press("label:Start on");
  await app.waitFor("id:draft-session-dialog");
  await app.waitFor("id:draft-session-fresh", { timeout: 60_000 });
  expect(app.texts()).toContain("Start fresh");
  for (let attempt = 0; attempt < 30; attempt++) {
    await app.wait(1000);
    const paths = app.texts().filter((text: string) => text.startsWith("/"));
    if (paths.length > 1) break;
  }
  const dirs = app.texts().filter((text: string) => text.startsWith("/"));
  console.log(`dialog rows with a directory: ${dirs.length}`);
  expect(dirs.length).toBeGreaterThan(1);
  await app.screenshot("shots/sessions-1-conversations.png");

  await app.keyboard.press("Escape");
  await app.waitFor("id:draft-session-dialog", { state: "gone", timeout: 15_000 });
}, 180_000);
