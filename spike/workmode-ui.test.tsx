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
  /* A cold state directory boots the harness host for the first time, which is
   * seconds of node before the thread exists. */
  await app.waitFor("id:sidebar-new-thread-dialog", { state: "gone", timeout: 90_000 });
  await app.waitFor("id:permissions-control", { timeout: 30_000 });
  /* The chip labels itself from the catalog the agent reports, so it fills a
   * moment after the row does. The host's own names are the preset ids. */
  await app.waitFor("label:Permissions: workspace-write", { timeout: 30_000 });

  /* A harness thread starts on the host's default preset, and the chip says so
   * before anything has run. The presets are the host's own names now. */
  expect(app.shows("label:Permissions: workspace-write")).toBe(true);
  await app.screenshot("shots/workmode-1-supervised.png");

  await app.press("id:permissions-control");
  await app.waitFor("id:permissions-menu");
  await app.wait(250);
  /* The host's own catalog, including the read-only preset this app's three
   * T3 words have no name for. */
  expect(app.shows("id:permission-option-read-only")).toBe(true);
  expect(app.shows("id:permission-option-workspace-write")).toBe(true);
  expect(app.shows("id:permission-option-danger-full-access")).toBe(true);
  expect(app.shows("id:permission-option-supervised")).toBe(false);
  await app.screenshot("shots/workmode-2-selector.png");

  await app.press("id:permission-option-danger-full-access");
  await app.wait(1000);
  expect(app.shows("label:Permissions: danger-full-access")).toBe(true);
  await app.screenshot("shots/workmode-3-full-access.png");
}, 180_000);
