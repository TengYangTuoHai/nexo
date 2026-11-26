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
 *   scripts/test.sh tests/workmode-ui.test.tsx --target macos
 */
import { expect, open, test } from "nsh/test";

test("a harness thread shows and switches its work mode", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
    /* The shots this test takes are the dark ones the README shows; the appearance
     * a previous run kept would otherwise decide them. */
    storage: { theme_appearance: "dark" },
  });
  await app.waitFor("id:composer-input");
  /* The sidebar's new-thread control is disabled until the daemon answers, and a
   * scratch state directory starts one from nothing. The press is retried rather
   * than raced against "Connecting" disappearing. */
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
  await app.waitFor("id:sidebar-new-thread-environment-local", { timeout: 20000 });
  await app.press("id:sidebar-new-thread-environment-local");
  await app.waitFor("id:sidebar-new-thread-agent-dsh", { timeout: 15000 });
  await app.press("id:sidebar-new-thread-agent-dsh");
  await app.waitFor("label:Search projects to start a thread in", { timeout: 15000 });
  await app.keyboard.press("enter");
  /* A harness thread asks which conversation: a new one here. */
  await app.waitFor("id:sidebar-new-thread-session-fresh", { timeout: 90_000 });
  await app.press("id:sidebar-new-thread-session-fresh");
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

  /* One turn, so the details card has numbers to show: the host reports what the
   * session spent and how full its window is, and the daemon projects that as the
   * thread's usage row. */
  await app.type("id:composer-input", "Reply with exactly: OK");
  await app.keyboard.press("enter");
  await app.waitFor("id:details-context", { timeout: 5_000 }).catch(async () => {
    await app.press("id:header-toggle-thread-details");
  });
  await app.wait(12_000);
  await app.screenshot("shots/workmode-4-usage.png");
  expect(app.shows("id:details-context")).toBe(true);

  /* The `/` list is the agent's own commands. A pick completes the line; the
   * command runs through the host, and its effect shows up in the mode chip. */
  await app.type("id:composer-input", "/");
  await app.waitFor("id:composer-completion", { timeout: 20_000 });
  await app.waitFor("id:composer-command-permission", { timeout: 20_000 });
  await app.screenshot("shots/workmode-5-commands.png");
  await app.press("id:composer-command-permission");
  await app.type("id:composer-input", "read-only");
  await app.keyboard.press("enter");
  await app.waitFor("label:Permissions: read-only", { timeout: 30_000 });
  await app.screenshot("shots/workmode-6-command-ran.png");

  /* Background work: a job the agent started outlives the call that started it,
   * and shows above the input with the one action a person can take. Starting one
   * is the model's choice, so the shot is taken when it happens rather than
   * asserted — this is the only way to photograph the strip. */
  await app.type(
    "id:composer-input",
    "Start `for i in 1 2 3 4 5; do echo tick-$i; sleep 1; done` as a background job with the bash tool, then tell me its job id. Do not wait for it.",
  );
  await app.keyboard.press("enter");
  const sawJob = await app
    .waitFor("id:background-jobs", { timeout: 60_000 })
    .then(() => true)
    .catch(() => false);
  console.log(`background job shown: ${sawJob}`);
  if (sawJob) {
    /* The row carries the tail of what the job printed, once its output stream has
     * been read. */
    await app.wait(4000);
    await app.screenshot("shots/workmode-7-background-job.png");
  }
}, 180_000);
