import { expect, open, test } from "nsh/test";

const PROMPT = "Show me an image.";

async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await app.wait(400);
  return app;
}

test("an assistant image block draws as its own row and opens the lightbox", async () => {
  const app = await launch();
  await app.type("id:composer-input", PROMPT);
  await app.waitFor("id:composer-send", { timeout: 15000 });
  await app.press("id:composer-send");
  await app.waitFor("id:assistant-image-0", { timeout: 60000 });
  await app.wait(500);

  await app.screenshot("shots/assistant-1-image-block.png");
  await app.press("id:assistant-image-0");
  await app.waitFor("id:image-lightbox", { timeout: 15000 });
  expect(app.shows("id:image-lightbox")).toBe(true);
  await app.screenshot("shots/assistant-2-image-block-lightbox.png");
  await app.press("id:image-lightbox-close");
  await app.waitFor("id:image-lightbox", { state: "gone", timeout: 15000 });
}, 120_000);

test("a markdown image in a reply opens the same lightbox", async () => {
  const app = await launch();
  await app.type("id:composer-input", PROMPT);
  await app.waitFor("id:composer-send", { timeout: 15000 });
  await app.press("id:composer-send");
  await app.waitFor("label:a picture from the agent", { timeout: 60000 });
  await app.wait(500);

  await app.wait(1000);
  await app.screenshot("shots/assistant-3-markdown-image.png");
  await app.wait(300);
  await app.press("label:a picture from the agent >> nth=0");
  await app.waitFor("id:image-lightbox", { timeout: 15000 });
  await app.screenshot("shots/assistant-4-markdown-lightbox.png");
  await app.press("id:image-lightbox-close");
  await app.waitFor("id:image-lightbox", { state: "gone", timeout: 15000 });
}, 120_000);
