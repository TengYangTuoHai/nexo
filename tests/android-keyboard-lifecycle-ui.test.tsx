import { expect, open, test } from "nsh/test";

/** Android brings the soft keyboard back with the window for an input that
 * still holds the focus it had before the app went away — even when the person
 * had already dismissed the keyboard. The shell gives that focus up as the app
 * leaves active, so returning shows no keyboard; a keyboard that was still up
 * when the app left is left to the system to restore. Typing into the field
 * focuses it (and raises the keyboard) again. */
test("Android keeps a dismissed composer keyboard down after returning from the background", async () => {
  const app = await open("./support/android-keyboard-lifecycle-probe.tsx", {
    platform: "android",
    network: "live",
    width: 412,
    height: 915,
  });
  await app.waitFor("id:new-thread", { timeout: 30000 });
  await app.press("id:new-thread");
  await app.waitFor("id:new-thread-sheet", { timeout: 15000 });
  await app.waitFor("id:new-thread-sheet >> text:nexo-nsh", { timeout: 30000 });
  await app.press("id:new-thread-sheet >> text:nexo-nsh");
  await app.waitFor("id:composer-input", { timeout: 15000 });
  await app.waitFor("text:focused", { timeout: 15000 });

  /* The keyboard was already put away (no keyboard inset) while the field
   * still held the focus. Android would bring it back with the window. */
  await app.setLifecycle("inactive");
  await app.waitFor("text:blurred", { timeout: 5000 });
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.wait(200);
  expect(app.shows("text:focused")).toBe(false);

  /* Typing focuses the field and raises the keyboard again. A keyboard that is
   * up when the app leaves is the system's to restore on return. */
  await app.type("id:composer-input", "typing again");
  await app.waitFor("text:focused", { timeout: 5000 });
  await app.setKeyboardHeight(300);
  await app.wait(100);
  await app.setLifecycle("inactive");
  await app.wait(100);
  expect(app.shows("text:focused")).toBe(true);
  await app.setLifecycle("active");
  await app.wait(100);
  expect(app.shows("text:focused")).toBe(true);

  /* Putting the keyboard away and then leaving gives the focus up too. */
  await app.setKeyboardHeight(0);
  await app.wait(100);
  await app.setLifecycle("inactive");
  await app.waitFor("text:blurred", { timeout: 5000 });
  await app.setLifecycle("active");
  await app.wait(200);
  expect(app.shows("text:focused")).toBe(false);
}, 90000);
