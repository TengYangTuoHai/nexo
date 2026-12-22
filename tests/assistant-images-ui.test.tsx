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

test("a screenshot a reply names by path is read through the daemon", async () => {
  /* The reply writes `![alt](/tmp/…png)`, which the text view will not load: local
   * media is read only under `capabilities.fs.read`, which this app does not ask
   * for. The daemon reads the file and the window draws the bytes, so the picture
   * replaces its alt text — and a press opens the same lightbox a `data:` picture
   * does. Both appearances, because a picture sits on the transcript's surface. */
  for (const appearance of ["light", "dark"] as const) {
    const app = await open("../App.tsx", {
      platform: "macos",
      width: 1280,
      height: 820,
      network: "live",
      storage: { theme_appearance: appearance },
    });
    await app.waitFor("id:composer-input");
    await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
    await app.wait(400);
    await app.type("id:composer-input", "show me a local screenshot");
    await app.waitFor("id:composer-send", { timeout: 15000 });
    await app.press("id:composer-send");

    await app.waitFor("id:markdown-image", { timeout: 60000 });
    await app.wait(600);
    expect(app.texts().includes("a local screenshot")).toBe(false);
    /* A 1200x600 picture is wider than the reply's measure: it is held to the
     * column, its height following, which is how the text view sizes one. */
    const box = app.layout("id:markdown-image");
    if (box === null) throw new Error("the picture has no box");
    expect(box.width).toBeGreaterThan(600);
    expect(box.width).toBeLessThan(780);
    expect(box.height).toBeGreaterThan(box.width * 0.45);
    expect(box.height).toBeLessThan(box.width * 0.55);
    await app.screenshot(`shots/markdown-local-image-${appearance}.png`);

    await app.press("label:a local screenshot");
    await app.waitFor("id:image-lightbox", { timeout: 15000 });
    await app.press("id:image-lightbox-close");
    await app.waitFor("id:image-lightbox", { state: "gone", timeout: 15000 });
  }
}, 180_000);

test("a picture a reply names but cannot be read keeps its alt text", async () => {
  /* The daemon refuses a path that names nothing, and the transcript has to say
   * something rather than hold an empty box where a picture was promised. */
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await app.wait(400);
  await app.type("id:composer-input", "show me a missing screenshot");
  await app.waitFor("id:composer-send", { timeout: 15000 });
  await app.press("id:composer-send");

  await app.waitFor("text:a missing screenshot", { timeout: 60000 });
  expect(app.shows("id:markdown-image")).toBe(false);
  await app.screenshot("shots/markdown-missing-image.png");
}, 120_000);
