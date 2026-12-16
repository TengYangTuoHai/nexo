import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** Claude Code's queue in the real window, over the scripted stream `scripts/test.sh`
 * hands the daemon as `CLAUDE_BINARY`. The first prompt holds its turn open for 25
 * seconds; the daemon owns the queue, so prompts the composer sends meanwhile are
 * shown, edited and removed against real `threads.replaceQueue` and `pi.clearQueue`
 * calls before the held turn ends and drains the promoted prompt.
 *
 * Run with `scripts/test.sh tests/claude-queue-ui.test.tsx --target macos --display 2`. */
test("Claude queued prompts are projected and can be edited, removed or sent now", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.shows("text:Connecting to Nexo…"), { timeout: 30000 });
  await app.wait(600);
  await openLocalDraft(app);

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("id:model-source-claude", { timeout: 30000 });
  await app.press("id:model-source-claude");
  await app.waitFor("text:Claude Sonnet", { timeout: 20000 });
  await app.keyboard.press("enter");
  await app.wait(400);
  if (app.shows("id:model-picker")) await app.keyboard.press("escape");
  await app.waitFor("id:model-picker", { state: "gone", timeout: 10000 });
  await app.waitUntil(() => app.texts().includes("Claude Sonnet"), { timeout: 10000 });

  /* The fake CLI holds this turn open; the composer stays in its running state
   * while the queue below is worked on. */
  const held = "queue hold this turn";
  await app.type("id:composer-input", held);
  await app.keyboard.press("enter");
  await app.waitFor(`id:transcript >> text:${held}`, { timeout: 60000 });
  await app.waitFor("id:composer-stop", { timeout: 60000 });

  /* Two queued follow-ups: held by the daemon, not by the CLI, which is still
   * inside the first turn. */
  await app.type("id:composer-input", "First queued Claude follow-up.");
  await app.wait(250);
  await app.keyboard.press("mod+enter");
  await app.waitUntil(() => app.value("id:composer-input") === "", { timeout: 10000 });
  await app.type("id:composer-input", "Second queued Claude follow-up.");
  await app.wait(250);
  await app.keyboard.press("mod+enter");
  await app.waitFor("id:queued-runs", { timeout: 10000 });
  await app.wait(400);
  expect(app.shows("id:queued-row-followUp-0")).toBe(true);
  expect(app.shows("id:queued-row-followUp-1")).toBe(true);
  await app.screenshot("shots/claude-queue-1-rows.png");

  /* Remove the first row: the daemon clears and re-sends the rest. */
  await app.press("id:queued-row-followUp-0 >> label:Remove from queue");
  await app.waitUntil(() => !app.texts().includes("First queued Claude follow-up."), { timeout: 10000 });
  expect(app.texts().includes("Second queued Claude follow-up.")).toBe(true);
  await app.wait(400);
  await app.screenshot("shots/claude-queue-2-removed.png");

  /* Edit the remaining row in the composer. */
  await app.keyboard.press("alt+up");
  await app.waitUntil(() => app.value("id:composer-input") === "Second queued Claude follow-up.", { timeout: 10000 });
  expect(app.texts().includes("Editing in the composer")).toBe(true);
  await app.screenshot("shots/claude-queue-3-editing.png");

  /* Esc puts it back in the queue. */
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.value("id:composer-input") === "", { timeout: 10000 });
  await app.waitFor("id:queued-row-followUp-0", { timeout: 10000 });
  await app.screenshot("shots/claude-queue-4-requeued.png");

  /* Send now promotes it to steering: it leaves the card and appears as a
   * pending steer in the transcript until the held turn ends. */
  await app.keyboard.press("mod+shift+enter");
  await app.waitUntil(() => !app.shows("id:queued-row-followUp-0"), { timeout: 10000 });
  expect(app.shows("id:queued-row-steering-0")).toBe(false);
  expect(app.texts().includes("Second queued Claude follow-up.")).toBe(true);
  await app.waitFor("id:turn-steer-marker", { timeout: 10000 });
  await app.screenshot("shots/claude-queue-5-sent-now.png");

  /* Let the held turn finish: its result drains the promoted prompt. */
  await app.waitFor("id:transcript >> text:Held turn done.", { timeout: 60000 });
  await app.waitFor("id:transcript >> text:Scripted reply", { timeout: 60000 });
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 60000 });
  expect(app.shows("id:queued-runs")).toBe(false);
  await app.wait(2600);
  await app.screenshot("shots/claude-queue-6-drained.png");

  await app.rightClick(`id:thread-sidebar >> text:${held}`);
  await app.chooseMenuItem("Delete");
  await app.waitFor("id:delete-thread-dialog");
  await app.press("id:delete-thread-delete");
  await app.waitFor("id:delete-thread-dialog", { state: "gone", timeout: 15000 });
}, 150_000);
