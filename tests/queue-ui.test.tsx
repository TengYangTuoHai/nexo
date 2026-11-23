import { expect, open, test } from "nsh/test";
import { startLocalTestThread } from "./support/test-new-thread";

/** Screenshots of Pi's queue inside the composer area, on the macOS host.
 * Run with `nsh test queue-ui.test.tsx --target macos --display 2`. */
async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.wait(900);
  return app;
}

test("the queue between the transcript and the composer", async () => {
  /* A thread of its own: one daemon serves every window, so the rows this test
   * addresses by position have to be its own queue and nobody else's. */
  const app = await launch();
  await startLocalTestThread(app);
  await app.wait(600);
  /* Six tool calls, so the run is still going while the queue is worked on. */
  await app.type(
    "id:composer-input",
    "Run exactly these three shell commands, one after another, and say nothing else: `sleep 4 && ls`, `sleep 4 && ls src`, `sleep 4 && ls assets`.",
  );
  await app.keyboard.press("enter");
  await app.waitFor("id:composer-stop", { timeout: 15000 });

  /* Two queued turns, both held until the run ends. */
  await app.type("id:composer-input", "Also count them.");
  await app.wait(250);
  await app.keyboard.press("mod+enter");
  await app.wait(400);
  await app.type("id:composer-input", "And note the largest one.");
  await app.wait(250);
  await app.keyboard.press("mod+enter");
  await app.waitFor("id:queued-runs", { timeout: 5000 });
  await app.wait(300);
  expect(app.shows("id:queued-row-followUp-0")).toBe(true);
  expect(app.shows("id:queued-row-followUp-1")).toBe(true);
  await app.screenshot("shots/queue-rows.png");

  /* T3 Code's "Remove from queue": Pi's own snapshot refills the mirror. */
  await app.press("id:queued-row-followUp-0 >> label:Remove from queue");
  await app.wait(1200);
  expect(app.texts().includes("Also count them.")).toBe(false);
  expect(app.shows("id:queued-row-followUp-0")).toBe(true);
  expect(app.shows("id:queued-row-followUp-1")).toBe(false);
  await app.screenshot("shots/queue-removed.png");

  /* T3 Code's `thread.editQueuedMessage`: the last row out of the queue and into
   * the composer, which is where its text is rewritten. */
  await app.keyboard.press("alt+up");
  await app.wait(900);
  expect(app.value("id:composer-input")).toBe("And note the largest one.");
  expect(app.texts().includes("Editing in the composer")).toBe(true);
  await app.screenshot("shots/queue-editing.png");

  /* Esc leaves the edit and puts the text back in the queue. */
  await app.keyboard.press("escape");
  await app.wait(900);
  expect(app.value("id:composer-input")).toBe("");
  expect(app.shows("id:queued-row-followUp-0")).toBe(true);
  await app.screenshot("shots/queue-requeued.png");

  /* T3 Code's `thread.steerQueuedMessage`: out of the follow-up queue and into
   * the running turn, which Pi holds as a steering message until it takes it. The
   * words are the user's already, so the transcript shows them at once and the card
   * has nothing left to say about them. */
  await app.keyboard.press("mod+shift+enter");
  await app.wait(1200);
  expect(app.shows("id:queued-row-followUp-0")).toBe(false);
  expect(app.texts().includes("And note the largest one.")).toBe(true);
  expect(app.shows("id:queued-row-steering-0")).toBe(false);
  await app.screenshot("shots/queue-sent-now.png");
});
