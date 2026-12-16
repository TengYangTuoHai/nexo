import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** Codex in the real window, over the scripted app server `scripts/test.sh`
 * hands the daemon as `CODEX_BINARY`.
 *
 * The picker's rail is the whole selection mechanism for an agent: Codex appears
 * there only when its catalog answered, and picking one of its models is what a
 * new thread is created with. The turn then runs through the real daemon and the
 * fake host, so the mark, the row, the composer's chips and the transcript are
 * exercised together.
 *
 * Run with `scripts/test.sh codex-ui.test.tsx --target macos --display 2`. */
test("a Codex model can be picked from the same rail as Pi and Harness", async () => {  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  /* The sidebar's new-thread control waits for the daemon's first frame. */
  await app.waitUntil(() => !app.shows("text:Connecting to Nexo…"), { timeout: 30000 });
  await app.wait(600);
  await openLocalDraft(app);

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  /* A draft opens on its preferred agent; the rail switches to Codex so its
   * catalog is the one the panel lists. */
  await app.press("id:model-source-codex");
  await app.waitFor("text:Codex One", { timeout: 20000 });
  await app.screenshot("shots/codex-1-picker.png");

  await app.type("id:model-search", "Codex One");
  await app.wait(300);
  expect(app.shows("text:Codex One")).toBe(true);
  await app.keyboard.press("enter");
  /* The model's row is followed by its levels; the choice is made when one is. */
  await app.waitFor("text:Thinking", { timeout: 10000 });
  await app.press("id:model-picker >> text:Low");
  await app.wait(700);
  if (app.shows("id:model-picker")) {
    await app.keyboard.press("escape");
  }
  await app.waitFor("id:model-picker", { state: "gone", timeout: 10000 });

  /* The draft now carries Codex's model; sending is what creates the thread. */
  await app.waitUntil(() => app.texts().includes("Codex One"), { timeout: 10000 });
  await app.type("id:composer-input", "hello codex");
  await app.keyboard.press("enter");

  await app.waitFor("id:transcript >> text:hello codex", { timeout: 60000 });
  /* Admission precedes runtime preparation; wait for the durable reply even when
   * the scripted turn finishes between rendered frames. */
  await app.waitFor("id:transcript >> text:Scripted reply", { timeout: 60000 });
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 60000 });
  /* The sidebar keeps a finished run in Working for a moment, so the row settles
   * out of that shelf before the screenshot. */
  await app.wait(2600);
  await app.screenshot("shots/codex-2-thread.png");

  /* The composer's work-mode control is Codex's own catalog: a Codex thread
   * starts supervised, so the chip is there. The catalog gives the selected
   * Codex route its display name. */
  expect(app.shows("text:workspace-write")).toBe(true);
  expect(app.shows("text:Codex One")).toBe(true);
  expect(app.shows("text:Scripted reply")).toBe(true);

  /* A second turn proves that each reasoning item keeps its own Think row: the
   * reply after the call is its own group, and the thought before the call is
   * still inside that call's step. */
  await app.type("id:composer-input", "reasoning please");
  await app.keyboard.press("enter");
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 60000 });
  /* A completed turn folds its process rows; open the second turn's fold to
   * read the two reasoning rows and the call between them. */
  await app.waitFor("text:Completed in", { timeout: 15000 });
  await app.press("text:Completed in");
  await app.press("text:Ran 1 command >> nth=0");
  await app.waitFor("text:Then reply.", { timeout: 10000 });
  await app.waitFor("text:First look.", { timeout: 10000 });
  await app.screenshot("shots/codex-3-reasoning.png");
  await app.wait(2600);

  /* Take the thread back: the daemon outlives this window, and the tests that
   * share this state directory count their rows. The sidebar's own menu is the
   * one that offers deletion. */
  await app.rightClick("id:thread-sidebar >> text:hello codex");
  await app.chooseMenuItem("Delete");
  await app.waitFor("id:delete-thread-dialog");
  await app.press("id:delete-thread-delete");
  await app.wait(600);
}, 120_000);
