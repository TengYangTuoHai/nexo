import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** A long approval in the real window, over the scripted Codex app server
 * `scripts/test.sh` hands the daemon as `CODEX_BINARY`.
 *
 * T3 Code keeps approval detail inside `max-h-40` and scrolls the rest. This test
 * drives a command long enough to exceed that ceiling, checks that its answers
 * remain visible, and takes the before/after scroll screenshots.
 *
 * Run with `scripts/test.sh runtime-dialog-ui.test.tsx --target macos --display 2`. */
test("a long approval scrolls inside its card", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.shows("text:Connecting to Nexo…"), { timeout: 30000 });
  await app.wait(600);
  await openLocalDraft(app);

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  /* A draft opens on Pi; the rail switches to Codex for this test's model. */
  await app.press("id:model-source-codex");
  await app.waitFor("text:Codex One", { timeout: 20000 });
  await app.type("id:model-search", "Codex One");
  await app.wait(300);
  await app.keyboard.press("enter");
  await app.waitFor("text:Thinking", { timeout: 10000 });
  await app.press("id:model-picker >> text:Low");
  await app.wait(700);
  if (app.shows("id:model-picker")) await app.keyboard.press("escape");
  await app.waitFor("id:model-picker", { state: "gone", timeout: 10000 });

  await app.type("id:composer-input", "approval long");
  await app.keyboard.press("enter");
  await app.waitFor("id:transcript >> text:approval long", { timeout: 60000 });
  await app.waitFor("id:runtime-dialog", { timeout: 60000 });
  await app.waitFor("id:runtime-dialog-message", { timeout: 10000 });
  await app.waitFor("id:runtime-dialog-allow once", { timeout: 10000 });
  await app.waitFor("id:runtime-dialog-deny", { timeout: 10000 });
  await app.screenshot("shots/runtime-dialog-1-long-approval.png");

  await app.scroll("id:runtime-dialog-message", 150);
  await app.wait(250);
  await app.screenshot("shots/runtime-dialog-2-scrolled.png");
  expect(app.shows("id:runtime-dialog-allow once")).toBe(true);
  expect(app.shows("id:runtime-dialog-deny")).toBe(true);

  await app.press("id:runtime-dialog-deny");
  await app.waitFor("id:runtime-dialog", { state: "gone", timeout: 30000 });
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 30000 });
  await app.wait(2600);

  await app.rightClick("id:thread-sidebar >> text:approval long");
  await app.chooseMenuItem("Delete");
  await app.waitFor("id:delete-thread-dialog");
  await app.press("id:delete-thread-delete");
  await app.wait(600);
}, 120_000);
