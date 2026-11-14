/** The composer's work-mode control on a DeepSeek Harness thread.
 *
 * The mode belongs to the thread now, not to the window: the daemon answers the
 * harness's permission asks according to it. So this drives the real dialog and
 * the real control, and reads the label back from the row the daemon broadcasts —
 * a chip that changes is the daemon's answer, not an optimistic local edit.
 *
 * A harness thread is opened here rather than a Pi one, so the two modes the
 * agent can honour are the only ones offered.
 *
 *   cargo build -p nexo-daemon
 *   cp target/debug/nexo-daemon .nsh/rust/target/debug/nexo-daemon
 *   codesign -s - --force .nsh/rust/target/debug/nexo-daemon
 *   NEXO_STATE_DIR=$(mktemp -d) nsh test spike/workmode-ui.test.tsx --target macos
 */
import { expect, open, test } from "nsh/test";

test("a harness thread shows and switches its work mode", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
  });
  await app.waitFor("id:composer-input");
  /* The sidebar's new-thread control is disabled until the daemon answers, and a
   * scratch state directory starts one from nothing. */
  await app.waitFor("text:Connecting to Nexo…", { state: "gone", timeout: 40000 });
  await app.waitFor("id:sidebar-new-thread", { timeout: 20000 });

  // Device → agent → project: the harness, in the project this daemon knows.
  await app.press("id:sidebar-new-thread");
  await app.waitFor("id:sidebar-new-thread-environment-local", { timeout: 20000 });
  await app.press("id:sidebar-new-thread-environment-local");
  await app.waitFor("id:sidebar-new-thread-agent-dsh", { timeout: 15000 });
  await app.press("id:sidebar-new-thread-agent-dsh");
  await app.waitFor("label:Search projects to start a thread in", { timeout: 15000 });
  await app.keyboard.press("enter");
  await app.waitFor("id:sidebar-new-thread-dialog", { state: "gone", timeout: 20000 });
  await app.waitFor("id:permissions-control", { timeout: 20000 });
  await app.wait(600);

  /* A harness thread asks before a tool until someone says otherwise, and the chip
   * says so before anything has run. */
  expect(app.shows("label:Permissions: Supervised")).toBe(true);
  await app.screenshot("shots/workmode-1-supervised.png");

  await app.press("id:permissions-control");
  await app.waitFor("id:permissions-menu");
  await app.wait(250);
  /* Two modes, not three: the harness's ask names the call but not its kind, so
   * "auto-accept edits" is a promise it cannot keep and is not offered. */
  expect(app.shows("id:permission-option-supervised")).toBe(true);
  expect(app.shows("id:permission-option-fullAccess")).toBe(true);
  expect(app.shows("id:permission-option-autoAcceptEdits")).toBe(false);
  await app.screenshot("shots/workmode-2-selector.png");

  await app.press("id:permission-option-fullAccess");
  await app.wait(1000);
  expect(app.shows("label:Permissions: Full access")).toBe(true);
  await app.screenshot("shots/workmode-3-full-access.png");
}, 180_000);
