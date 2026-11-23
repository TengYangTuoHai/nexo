import { expect, open, test } from "nsh/test";
import { startLocalTestThread } from "./support/test-new-thread";

/** The composer's images, on the macOS host: a paste puts a picture in the draft,
 * the draft says why it will not take one, and a send carries what it took into
 * the turn it made. Run with `nsh test composer-images-ui.test.tsx --target macos`. */

/** A PNG the app already ships, so a paste has real bytes and nothing has to be
 * written to disk for the test. */
const PNG = "assets/nexo-icon.png";

async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.wait(900);
  return app;
}

test("a pasted image waits in the draft, and goes out with the prompt", async () => {
  const app = await launch();
  await startLocalTestThread(app);

  await app.paste("id:composer-input", { files: [PNG] });
  await app.waitFor("id:composer-images");
  /* One chip per image, named by the order it was admitted in. */
  expect(app.shows("id:draft-image-image-1")).toBe(true);
  expect(app.shows("id:composer-notice")).toBe(false);
  await app.screenshot("shots/composer-image-draft.png");

  /* An image rides with a prompt, not on its own: the send button follows the
   * text, and Pi is given the two together. */
  await app.type("id:composer-input", "What does this icon look like?");
  await app.wait(200);
  await app.screenshot("shots/composer-image-ready.png");
  await app.keyboard.press("enter");

  await app.waitFor("id:turn-images", { timeout: 20000 });
  await app.wait(600);
  /* The bubble shows the picture the prompt carried, and the draft has nothing
   * left holding it. */
  expect(app.shows("id:composer-images")).toBe(false);
  await app.screenshot("shots/composer-image-sent.png");
});

test("a paste past what one prompt can carry says why and keeps what fits", async () => {
  const app = await launch();

  /* Nine of the same small picture: the daemon's budget is eight, and the ninth
   * is what the draft has to refuse out loud. */
  await app.paste("id:composer-input", { files: Array.from({ length: 9 }, () => PNG) });
  await app.waitFor("id:composer-notice");
  expect(app.shows("text:You can attach up to 8 images.")).toBe(true);
  expect(app.shows("id:draft-image-image-8")).toBe(true);
  expect(app.shows("id:draft-image-image-9")).toBe(false);
  await app.screenshot("shots/composer-image-budget.png");
});

test("an image in the draft can be taken out again", async () => {
  const app = await launch();

  await app.paste("id:composer-input", { files: [PNG] });
  await app.waitFor("id:draft-image-image-1");
  /* The button that takes it out appears under the pointer, as the chip's own
   * hover state decides; hover first so the press lands on what it is. */
  await app.hover("id:draft-image-image-1");
  await app.wait(200);
  await app.press("id:draft-image-remove-image-1");
  await app.waitFor("id:composer-images", { state: "gone", timeout: 15000 });
  expect(app.shows("id:draft-image-image-1")).toBe(false);
  await app.screenshot("shots/composer-image-removed.png");
});
