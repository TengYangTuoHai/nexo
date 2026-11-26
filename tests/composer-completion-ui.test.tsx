import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** The composer's three lists, on the macOS host: the checkout's paths after `@`,
 * the agent's commands after `/`, and its skills after `$`. Run with
 * `nsh test composer-completion-ui.test.tsx --target macos --display 2`. */
type TestApp = Awaited<ReturnType<typeof open>>;

/** A thread started through the picker a person uses.
 *
 * The draft the picker leaves behind is reset a beat after it closes, and a prompt
 * typed into it before that is replaced by the empty draft. Sending again is what
 * a person would do; the test does the same rather than sleep on a fixed guess. */
async function startThread(app: TestApp): Promise<void> {
  await openLocalDraft(app);
  for (let attempt = 0; attempt < 3; attempt++) {
    await app.type("id:composer-input", "New thread");
    await app.keyboard.press("enter");
    const started = await app
      .waitFor("id:transcript >> text:New thread", { timeout: 8_000 })
      .then(() => true, () => false);
    if (started) return;
  }
  throw new Error("the test thread did not start");
}

async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  /* The window connects its daemon before the sidebar can start a thread. */
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30_000 });
  await startThread(app);
  /* The prompt runs a real fake-π turn; wait it out so the composer is between
   * turns, which is the state the lists open in. */
  await app.waitUntil(() => app.shows("id:composer-stop"), { timeout: 60_000 });
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 120_000 });
  await app.wait(600);
  return app;
}

test("the composer offers files, commands and skills", async () => {
  const app = await launch();

  /* `@` opens on the checkout's paths. The first rows are the repository's own,
   * read from Git by the daemon, and the query narrows them by name. */
  await app.type("id:composer-input", "Read @");
  await app.waitFor("id:composer-completion", { timeout: 20_000 });
  await app.waitFor("id:composer-file-App.tsx", { timeout: 20_000 });
  await app.screenshot("shots/composer-at-files.png");

  await app.type("id:composer-input", "composerCompletion");
  await app.waitFor("id:composer-file-src/composerCompletion.ts", { timeout: 20_000 });
  await app.screenshot("shots/composer-at-query.png");

  /* A pick completes the mention in place and leaves the sentence around it. */
  await app.press("id:composer-file-src/composerCompletion.ts");
  expect(app.value("id:composer-input")).toBe("Read @src/composerCompletion.ts ");

  /* `/` is the agent's catalog. The fake Pi announces two commands; the skill is
   * one of them, so the whole list shows both. */
  await app.clear("id:composer-input");
  await app.type("id:composer-input", "/");
  await app.waitFor("id:composer-command-compact", { timeout: 20_000 });
  await app.screenshot("shots/composer-slash-commands.png");

  /* `$` narrows that catalog to the skills, and a pick writes the command Pi
   * expands. */
  await app.clear("id:composer-input");
  await app.type("id:composer-input", "$");
  await app.waitFor("id:composer-skill-test-notes", { timeout: 20_000 });
  expect(app.shows("id:composer-command-compact")).toBe(false);
  await app.screenshot("shots/composer-dollar-skills.png");

  await app.press("id:composer-skill-test-notes");
  expect(app.value("id:composer-input")).toBe("/skill:test-notes ");

  /* Esc puts the list away and leaves the draft alone. */
  await app.clear("id:composer-input");
  await app.type("id:composer-input", "$");
  await app.waitFor("id:composer-completion", { timeout: 20_000 });
  await app.keyboard.press("escape");
  await app.waitFor("id:composer-completion", { state: "gone", timeout: 5_000 });
  expect(app.value("id:composer-input")).toBe("$");
}, 180_000);
