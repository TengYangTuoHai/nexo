import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** A Claude thread in the real window, over the scripted stream `scripts/test.sh`
 * hands the daemon as `CLAUDE_BINARY`. The picker's rail switches the draft to
 * Claude so the daemon starts the script with the thread it creates. */
async function openClaudeThread() {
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
  return app;
}

/** The permission dialog shows the command from Claude's `can_use_tool` input
 * and offers the suggestion's "Always allow" beside Allow once and Deny.
 *
 * Run with `scripts/test.sh tests/claude-tools-ui.test.tsx --target macos --display 2`. */
test("Claude's permission dialog previews the command and offers always allow", async () => {
  const app = await openClaudeThread();

  await app.type("id:composer-input", "permission bash");
  await app.keyboard.press("enter");
  await app.waitFor("id:runtime-dialog", { timeout: 60000 });
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("Remove the build output") && text.includes("rm -rf build")),
    { timeout: 10000 },
  );
  expect(app.shows("id:runtime-dialog-always allow")).toBe(true);
  expect(app.shows("id:runtime-dialog-allow once")).toBe(true);
  expect(app.shows("id:runtime-dialog-deny")).toBe(true);
  await app.wait(400);
  await app.screenshot("shots/claude-permission-1-dialog.png");

  await app.press("id:runtime-dialog-always allow");
  await app.waitFor("id:runtime-dialog", { state: "gone", timeout: 30000 });
  await app.waitFor("text:Permission allowed.", { timeout: 30000 });
  await app.wait(300);
  await app.screenshot("shots/claude-permission-2-allowed.png");
  await app.waitFor("id:composer-send", { timeout: 30000 });
  await app.wait(600);
  await app.waitFor("id:thread-sidebar >> text:permission bash", { timeout: 15000 });

  await app.rightClick("id:thread-sidebar >> text:permission bash");
  await app.chooseMenuItem("Delete");
  await app.waitFor("id:delete-thread-dialog");
  await app.press("id:delete-thread-delete");
  await app.wait(600);
}, 150_000);

/** A subagent's steps are drawn in the tool card of the call that carried them,
 * and the tool result's picture is drawn once under the process chain.
 *
 * Run with `scripts/test.sh tests/claude-tools-ui.test.tsx --target macos --display 2`. */
test("Claude's Task card shows subagent steps and a tool result's image", async () => {
  const app = await openClaudeThread();

  await app.type("id:composer-input", "tool showcase");
  await app.keyboard.press("enter");
  await app.waitFor("id:transcript >> text:Showcase done.", { timeout: 60000 });
  await app.waitFor("text:Completed in", { timeout: 15000 });
  await app.press("text:Completed in");
  await app.waitFor("id:tool-row-call-task", { timeout: 15000 });
  await app.press("id:tool-row-call-task");
  await app.waitFor("id:tool-card-call-task", { timeout: 15000 });
  await app.waitFor("text:Subagent", { timeout: 10000 });
  await app.waitFor("text:Reading the project files.", { timeout: 10000 });
  await app.waitFor("text:Grep · needle", { timeout: 10000 });
  await app.waitFor("label:Open image", { timeout: 10000 });
  /* The picture lives once under the chain, not again inside the open card. */
  expect(app.shows("id:tool-images-call-task")).toBe(false);
  await app.wait(800);
  await app.screenshot("shots/claude-tools-1-subagent-image.png");

  await app.waitFor("id:thread-sidebar >> text:tool showcase", { timeout: 15000 });
  await app.rightClick("id:thread-sidebar >> text:tool showcase");
  await app.chooseMenuItem("Delete");
  await app.waitFor("id:delete-thread-dialog");
  await app.press("id:delete-thread-delete");
  await app.wait(600);
}, 150_000);

/** Claude's background task messages feed the header's background-tasks control:
 * its badge counts the live jobs, and pressing it opens the panel with the job's
 * log read from the CLI's output file and Stop sending `stop_task`.
 *
 * Run with `scripts/test.sh tests/claude-tools-ui.test.tsx --target macos --display 2`. */
test("Claude's background task appears in the header control with its log and stop", async () => {
  const app = await openClaudeThread();

  await app.type("id:composer-input", "background task");
  await app.keyboard.press("enter");
  await app.waitFor("id:background-jobs", { timeout: 60000 });
  /* The header carries the count; the row is inside the panel it opens. */
  await app.press("id:background-jobs");
  await app.waitFor("id:background-job-task-1", { timeout: 10000 });
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("npm run dev")),
    { timeout: 10000 },
  );
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("running") && text.includes("compiling")),
    { timeout: 10000 },
  );
  await app.wait(400);
  await app.screenshot("shots/claude-background-1-running.png");

  await app.press("id:background-job-toggle-task-1");
  await app.waitFor("id:background-job-log-task-1", { timeout: 10000 });
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("line one") && text.includes("line two")),
    { timeout: 10000 },
  );
  await app.wait(400);
  await app.screenshot("shots/claude-background-2-log.png");

  await app.press("id:background-job-kill-task-1");
  await app.waitFor("id:background-jobs", { state: "gone", timeout: 30000 });
  await app.waitFor("id:composer-send", { timeout: 30000 });
  await app.wait(2600);
  await app.waitFor("id:thread-sidebar >> text:background task", { timeout: 15000 });
  await app.screenshot("shots/claude-background-3-stopped.png");

  await app.rightClick("id:thread-sidebar >> text:background task");
  await app.chooseMenuItem("Delete");
  await app.waitFor("id:delete-thread-dialog");
  await app.press("id:delete-thread-delete");
  await app.wait(600);
}, 150_000);
