import { expect, open, test } from "nsh/test";
import { startLocalTestThread } from "./support/test-new-thread";

/** Screenshots of the composer on the macOS host, for eyeballing the T3 Code
 * alignment. Run with `nsh test composer-ui.test.tsx --target macos --display 2`. */
async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.wait(900);
  return app;
}

test("the composer at rest", async () => {
  const app = await launch();
  /* A run left over from an earlier test would keep the thread "working", which
   * is the composer's Stop state; start fresh to see the resting one. */
  await startLocalTestThread(app);
  await app.wait(400);
  /* The context strip names the workspace and branch; the project name is
   * already in the header and sidebar, so it does not repeat here. */
  expect(app.shows("id:composer-context >> text:nexo-nsh")).toBe(false);
  expect(app.shows("id:composer-context >> label:Choose workspace")).toBe(true);
  await app.screenshot("shots/composer-empty.png");

  await app.type("id:composer-input", "Align the composer with T3 Code");
  await app.wait(200);
  await app.screenshot("shots/composer-filled.png");

  /* A line break is the return key here, so grow the editor with wrapped text. */
  await app.type("id:composer-input", " A long second sentence that keeps going and wraps over several lines, to show the editor growing toward the 208 point ceiling of T3 Code's max-h-52 before it scrolls.");
  await app.wait(250);
  await app.screenshot("shots/composer-tall.png");

  expect(app.shows("id:composer-send")).toBe(true);
  expect(app.shows("id:composer-stop")).toBe(false);
});

test("the composer during a real Pi turn", async () => {
  const app = await launch();
  await app.type("id:composer-input", "List the files in this folder, then stop.");
  await app.keyboard.press("enter");
  await app.waitFor("id:composer-stop", { timeout: 15000 });
  /* The run and the draft share one action control: Stop is that control in its
   * run state, not a second button that arrives after the send button leaves. */
  expect(app.shows("id:composer-submission-progress")).toBe(false);
  expect(app.count("id:composer-send")).toBe(0);
  expect(app.count("id:composer-stop")).toBe(1);
  const stop = app.layout("id:composer-stop");
  expect(stop).not.toBeNull();
  await app.screenshot("shots/composer-running.png");

  /* T3 Code: text in the composer turns Stop back into a send button, which
   * steers the running turn; ⌘+Return queues it instead. */
  await app.type("id:composer-input", "Also count them.");
  await app.wait(200);
  expect(app.shows("id:composer-stop")).toBe(false);
  expect(app.shows("id:composer-send")).toBe(true);
  /* The state changed; the control did not move or resize in the footer. */
  const steer = app.layout("id:composer-send");
  expect(steer).not.toBeNull();
  expect({ x: steer!.x, y: steer!.y, width: steer!.width, height: steer!.height })
    .toEqual({ x: stop!.x, y: stop!.y, width: stop!.width, height: stop!.height });
  await app.screenshot("shots/composer-steer.png");

  await app.keyboard.press("mod+enter");
  await app.wait(400);
  expect(app.value("id:composer-input")).toBe("");
  await app.screenshot("shots/composer-queued.png");
});

test("typing after selecting transcript text lands in the composer", async () => {
  const app = await launch();
  await app.type("id:composer-input", "Select my bubble.");
  await app.waitFor("id:composer-send", { timeout: 15000 });
  await app.press("id:composer-send");
  await app.waitFor("id:turn-user-text", { timeout: 60000 });
  await app.wait(300);
  /* Select the user bubble's text, so a non-input view inside the chat screen
   * holds the keyboard. Every message the file left behind shows a bubble of
   * its own, so the drag targets this bubble by its text. */
  await app.drag("id:transcript >> text:Select my bubble.", { x: 80 });
  await app.keyboard.press("a");
  expect(app.value("id:composer-input")).toContain("a");
}, 120_000);
