import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** ei in the real window, over the scripted JSONL process `scripts/test.sh`
 * hands the daemon as `EI_BINARY`. The model rail, the full-access work mode and
 * the transcript all travel through the daemon, not the window's agent protocol.
 *
 * Run with `scripts/test.sh tests/ei-ui.test.tsx --target macos --display 2`. */
test("an ei model can be picked and completes a full-access thread", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.shows("text:Connecting to Nexo…"), { timeout: 30000 });
  await app.wait(600);
  await openLocalDraft(app);

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  /* A draft opens on Pi; the rail switches to ei so its catalog is listed. */
  await app.press("id:model-source-ei");
  await app.waitFor("text:Fake ei", { timeout: 20000 });
  await app.screenshot("shots/ei-1-picker.png");
  await app.type("id:model-search", "Fake ei");
  await app.wait(300);
  await app.keyboard.press("enter");
  await app.waitFor("text:Thinking", { timeout: 10000 });
  await app.press("id:model-picker >> text:High");
  await app.wait(700);
  if (app.shows("id:model-picker")) await app.keyboard.press("escape");
  await app.waitFor("id:model-picker", { state: "gone", timeout: 10000 });

  await app.waitUntil(() => app.texts().includes("Fake ei"), { timeout: 10000 });
  await app.type("id:composer-input", "hello ei");
  await app.keyboard.press("enter");
  await app.waitFor("id:transcript >> text:hello ei", { timeout: 60000 });
  await app.waitFor("id:transcript >> text:Scripted ei reply", { timeout: 60000 });
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 60000 });
  await app.wait(2600);
  await app.screenshot("shots/ei-2-thread.png");

  expect(app.shows("text:Fake ei")).toBe(true);
  expect(app.shows("text:Scripted ei reply")).toBe(true);
  expect(app.shows("text:fullAccess")).toBe(false);
  expect(app.shows("id:runtime-dialog")).toBe(false);

  await app.rightClick("id:thread-sidebar >> text:hello ei");
  await app.chooseMenuItem("Delete");
  await app.waitFor("id:delete-thread-dialog");
  await app.press("id:delete-thread-delete");
  await app.wait(600);
}, 120_000);
