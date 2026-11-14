/** The conversation step: a harness thread can start fresh or continue one of the
 * conversations the host already holds.
 *
 * Opening the host's store is the only way to see this list, so this runs the real
 * app against a real harness. Nothing is created: the dialog is escaped after the
 * list is photographed.
 *
 *   NEXO_STATE_DIR=$(mktemp -d) nsh test spike/sessions-ui.test.tsx --target macos
 */
import { expect, open, test } from "nsh/test";

test("a harness thread can continue a stored conversation", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
  });
  await app.waitFor("id:composer-input");
  await app.waitFor("id:sidebar-new-thread", { timeout: 90_000 });
  for (let attempt = 0; ; attempt++) {
    try {
      await app.press("id:sidebar-new-thread");
      break;
    } catch (error: unknown) {
      if (attempt > 60) throw error;
      await app.wait(1000);
    }
  }
  await app.waitFor("id:sidebar-new-thread-environment-local", { timeout: 30_000 });
  await app.press("id:sidebar-new-thread-environment-local");
  await app.waitFor("id:sidebar-new-thread-agent-dsh", { timeout: 20_000 });
  await app.press("id:sidebar-new-thread-agent-dsh");
  await app.waitFor("label:Search projects to start a thread in", { timeout: 20_000 });
  /* Return picks the highlighted project; the list takes focus a moment after it
   * mounts, so the press is retried rather than raced. */
  for (let attempt = 0; attempt < 10; attempt++) {
    await app.keyboard.press("enter");
    if (await app.waitFor("id:sidebar-new-thread-session-fresh", { timeout: 5_000 }).then(() => true).catch(() => false)) break;
  }

  /* A fresh start is always offered; the host's own conversations follow it, once
   * the daemon has asked the host — which boots a process on a cold state
   * directory, so this waits rather than races. */
  await app.waitFor("id:sidebar-new-thread-session-fresh", { timeout: 60_000 });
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
  await app.waitFor("id:sidebar-new-thread-dialog", { state: "gone", timeout: 15_000 });
}, 180_000);
