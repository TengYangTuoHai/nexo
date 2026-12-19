import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** Claude's `AskUserQuestion` in the real window, over the scripted stream
 * `scripts/test.sh` hands the daemon as `CLAUDE_BINARY`. A prompt that says
 * "ask question" parks the fake CLI on a can_use_tool request with two
 * questions; the daemon draws them as the `ask` card, and the answer the person
 * gives is sent back as the tool's `updatedInput.answers`.
 *
 * Run with `scripts/test.sh tests/claude-ask-ui.test.tsx --target macos --display 2`. */
test("Claude's AskUserQuestion is drawn as the question card and sends the answers", async () => {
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

  await app.type("id:composer-input", "ask question now");
  await app.keyboard.press("enter");
  await app.waitFor("id:runtime-dialog", { timeout: 60000 });
  await app.waitFor("text:Which approach should we use?", { timeout: 10000 });
  await app.waitFor("text:Smaller change.", { timeout: 10000 });
  expect(app.shows("text:1 / 2")).toBe(true);
  expect(app.shows("text:Which extras?")).toBe(false);
  await app.wait(400);
  await app.screenshot("shots/claude-ask-1-question.png");

  await app.press("id:runtime-dialog-ask-q1-Thorough");
  await app.wait(300);
  await app.screenshot("shots/claude-ask-2-first-chosen.png");

  await app.press("id:runtime-dialog-ask-next");
  await app.waitFor("text:Which extras?", { timeout: 10000 });
  expect(app.shows("text:2 / 2")).toBe(true);
  expect(app.shows("text:Select one or more")).toBe(true);
  expect(app.shows("text:Which approach should we use?")).toBe(false);
  await app.wait(300);
  await app.screenshot("shots/claude-ask-3-second.png");

  await app.press("id:runtime-dialog-ask-q2-Tests");
  await app.press("id:runtime-dialog-ask-q2-Docs");
  await app.wait(300);
  await app.screenshot("shots/claude-ask-4-second-chosen.png");

  /* Going back keeps the first answer and returning keeps the second. */
  await app.press("id:runtime-dialog-ask-back");
  await app.waitFor("text:Which approach should we use?", { timeout: 10000 });
  await app.press("id:runtime-dialog-ask-next");
  await app.waitFor("text:Which extras?", { timeout: 10000 });

  await app.press("id:runtime-dialog-answer");
  await app.waitFor("id:runtime-dialog", { state: "gone", timeout: 30000 });
  await app.waitFor("text:Questions answered.", { timeout: 30000 });
  await app.wait(400);
  await app.screenshot("shots/claude-ask-5-answered.png");
}, 150_000);
