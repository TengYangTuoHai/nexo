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
import { chooseFreshHarnessSession, openLocalDraft, pointDraftAtDsh } from "./support/test-new-thread";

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
  await openLocalDraft(app);
  /* The agent is one of the model picker's choices now: point the draft at the
   * harness, then choose a fresh conversation for it. */
  await pointDraftAtDsh(app);
  await chooseFreshHarnessSession(app);
  await app.waitFor("id:permissions-control", { timeout: 30_000 });
  /* The chip labels itself from the catalog the agent reports, so it fills a
   * moment after the row does. The stock preset ids take the UI's words. */
  await app.waitFor("label:Permissions: Workspace Write", { timeout: 30_000 });

  /* A harness thread starts on the host's default preset, and the chip says so
   * before anything has run. */
  expect(app.shows("label:Permissions: Workspace Write")).toBe(true);
  await app.screenshot("shots/workmode-1-supervised.png");

  /* The menu can close again under a catalog refresh, so open it until its
   * rows are actually on screen. */
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await app.press("id:permissions-control");
    if (await app.waitFor("id:permission-option-danger-full-access", { timeout: 5_000 }).then(() => true).catch(() => false)) break;
  }
  await app.waitFor("id:permission-option-danger-full-access", { timeout: 10_000 });
  await app.wait(250);
  /* Before the first prompt there is no thread and no live host, so the
   * menu shows the shipped fallback: the two presets a stock harness
   * configures, under the UI's words. No `read-only` preset is in the
   * stock table, and the experimental `auto` preset only joins a live
   * catalog, so neither is offered here; no T3 word names a harness preset. */
  expect(app.shows("id:permission-option-workspace-write")).toBe(true);
  expect(app.shows("id:permission-option-danger-full-access")).toBe(true);
  expect(app.shows("id:permission-option-read-only")).toBe(false);
  expect(app.shows("id:permission-option-auto")).toBe(false);
  expect(app.shows("id:permission-option-supervised")).toBe(false);
  expect(app.shows("text:Workspace Write")).toBe(true);
  await app.screenshot("shots/workmode-2-selector.png");

  /* The unconfined presets ask for a second look first: picking one holds
   * the pick, and the chip does not move until the confirmation says yes. */
  await app.press("id:permission-option-danger-full-access");
  await app.waitFor("id:work-mode-confirm-danger-full-access", { timeout: 10_000 });
  expect(app.shows("label:Permissions: Workspace Write")).toBe(true);
  await app.screenshot("shots/workmode-2b-confirm.png");
  await app.press("id:work-mode-confirm-danger-full-access-cancel");
  await app.wait(250);
  expect(app.shows("label:Permissions: Workspace Write")).toBe(true);

  /* The pick closed the menu, so it opens again before the second look. */
  await app.press("id:permissions-control");
  await app.waitFor("id:permission-option-danger-full-access", { timeout: 10_000 });
  await app.press("id:permission-option-danger-full-access");
  await app.waitFor("id:work-mode-confirm-danger-full-access", { timeout: 10_000 });
  await app.press("id:work-mode-confirm-danger-full-access-confirm");
  await app.wait(1000);
  expect(app.shows("label:Permissions: Full access")).toBe(true);
  await app.screenshot("shots/workmode-3-full-access.png");

  /* Switching back to the confined preset needs no second look, and the
   * chip follows the daemon's answer, not the press. */
  await app.press("id:permissions-control");
  await app.waitFor("id:permission-option-workspace-write", { timeout: 10_000 });
  await app.press("id:permission-option-workspace-write");
  await app.waitFor("label:Permissions: Workspace Write", { timeout: 30_000 });
  await app.screenshot("shots/workmode-4-workspace-write.png");
}, 180_000);
