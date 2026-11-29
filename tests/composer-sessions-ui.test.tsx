import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** The composer keeps each session's box: typing in one thread never turns up in
 * another, and a draft keeps its own box across the trip. Run with
 * `scripts/test.sh tests/composer-sessions-ui.test.tsx --target macos --display 2`. */
test("a box survives the trip between sessions", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  /* The window connects its daemon before the sidebar can start a thread. */
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30_000 });
  await openLocalDraft(app);
  for (let attempt = 0; attempt < 3; attempt++) {
    await app.type("id:composer-input", "New thread");
    await app.keyboard.press("enter");
    const started = await app
      .waitFor("id:transcript >> text:New thread", { timeout: 12_000 })
      .then(() => true, () => false);
    if (started) break;
  }
  /* The prompt runs a real turn; wait it out so the composer is between turns. */
  await app.waitUntil(() => app.shows("id:composer-stop"), { timeout: 60_000 });
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 120_000 });
  await app.wait(600);

  await app.type("id:composer-input", "Thread words");
  await app.wait(200);
  expect(app.value("id:composer-input")).toBe("Thread words");
  await app.screenshot("shots/composer-session-thread-a.png");

  /* New thread: the draft's box is the one that opens, not the thread's. */
  await openLocalDraft(app);
  expect(app.value("id:composer-input")).toBe("");
  await app.screenshot("shots/composer-session-draft.png");

  await app.type("id:composer-input", "draft words");
  await app.wait(200);
  expect(app.value("id:composer-input")).toBe("draft words");

  /* Back to the thread: its box is the one the person left. */
  await app.press("id:thread-sidebar >> text:nexo-nsh");
  await app.waitFor("id:composer-input");
  await app.wait(200);
  expect(app.value("id:composer-input")).toBe("Thread words");
  await app.screenshot("shots/composer-session-back-to-thread.png");

  /* And the draft keeps its own box on the way back. */
  await openLocalDraft(app);
  await app.wait(200);
  expect(app.value("id:composer-input")).toBe("draft words");
  await app.screenshot("shots/composer-session-back-to-draft.png");
}, 300_000);
