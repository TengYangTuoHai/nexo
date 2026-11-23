import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** omp in the real window, over the scripted RPC mode `scripts/test.sh` hands the
 * daemon as `OMP_BINARY`.
 *
 * The rail is the whole selection mechanism: omp appears there only when its
 * catalog answered, and picking one of its models is what a new thread is created
 * with. A turn then runs through the real daemon and the fake process, so the
 * settle record — the one word omp says differently from Pi — is exercised where
 * a person sees it: the stop control goes away and the thread settles.
 *
 * The approval mode is omp's `tools.approvalMode`, a launch option. Changing it on
 * an idle thread retires the process and the next command resumes the session, so
 * this also covers the mode's own path rather than only its catalog.
 *
 * Run with `scripts/test.sh omp-ui.test.tsx --target macos --display 2`. */
test("an omp thread starts, settles and changes its approval mode", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  /* The sidebar's new-thread control waits for the daemon's first frame. */
  await app.waitUntil(() => !app.shows("text:Connecting to Nexo…"), { timeout: 30000 });
  await app.wait(600);
  await openLocalDraft(app);

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  /* Every agent's catalog arrives behind the panel; omp's rail entry is the one
   * this test is about. */
  await app.waitFor("id:model-source-omp", { timeout: 30000 });
  await app.press("id:model-source-omp");
  await app.waitFor("text:OMP Model", { timeout: 20000 });
  await app.screenshot("shots/omp-1-rail.png");

  await app.keyboard.press("enter");
  await app.wait(400);
  await app.keyboard.press("escape");
  await app.waitFor("id:model-picker", { state: "gone", timeout: 10000 });

  /* The draft now carries omp's model; sending is what creates the thread. */
  await app.waitUntil(() => app.texts().includes("OMP Model"), { timeout: 10000 });
  await app.type("id:composer-input", "hello omp");
  await app.keyboard.press("enter");

  await app.waitFor("id:transcript >> text:hello omp", { timeout: 60000 });
  await app.waitFor("id:transcript >> text:Scripted omp reply", { timeout: 60000 });
  /* omp says `session_settled`; the daemon turns it into the settle every thread
   * is read by, so a stream that lost the word would leave this control up. */
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 60000 });
  await app.wait(2600);
  await app.screenshot("shots/omp-2-thread.png");
  expect(app.shows("text:Scripted omp reply")).toBe(true);

  /* The approval mode is omp's own catalog, and it is visible before a tool asks. */
  await app.waitFor("id:permissions-control", { timeout: 15000 });
  expect(app.shows("id:permissions-control >> text:Write")).toBe(true);
  await app.press("id:permissions-control");
  await app.waitFor("id:permissions-menu");
  await app.waitFor("id:permission-option-write", { timeout: 15000 });
  await app.press("id:permission-option-yolo");
  await app.waitFor("id:permissions-menu", { state: "gone", timeout: 15000 });
  /* The row carries the new mode at once; the process behind it is retired and
   * starts again with the new one on the next command. */
  await app.waitFor("id:permissions-control >> text:Yolo", { timeout: 15000 });
  await app.screenshot("shots/omp-3-mode.png");

  /* The thread keeps working after the process was retired to apply the mode. */
  await app.type("id:composer-input", "after the mode change");
  await app.keyboard.press("enter");
  await app.waitFor("id:transcript >> text:after the mode change", { timeout: 60000 });
  await app.waitFor("id:transcript >> text:Scripted omp reply", { timeout: 60000 });
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 60000 });
  /* A finished run stays on the Working shelf for a moment before it returns to
   * the list; the row is what the menu below hangs off. */
  await app.wait(2600);
  await app.waitFor("id:thread-sidebar >> text:hello omp", { timeout: 15000 });

  /* Take the thread back: the daemon outlives this window, and the tests that
   * share this state directory count their rows. */
  await app.rightClick("id:thread-sidebar >> text:hello omp");
  await app.chooseMenuItem("Delete");
  await app.waitFor("id:delete-thread-dialog");
  await app.press("id:delete-thread-delete");
  await app.wait(600);
}, 150_000);
