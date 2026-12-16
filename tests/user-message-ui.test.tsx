import { expect, open, test } from "nsh/test";

const PROMPT = "Show the user message bubble.";
const PNG = "assets/nexo-icon.png";
const FILE = "README.md";

async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await app.wait(400);
  return app;
}

test("the user message bubble, its clock, and its copy action", async () => {
  const app = await launch();
  await app.type("id:composer-input", PROMPT);
  await app.waitFor("id:composer-send", { timeout: 15000 });
  await app.press("id:composer-send");
  await app.waitFor("id:turn-user-text", { timeout: 60000 });

  expect(app.shows("label:Copy message")).toBe(true);
  await app.wait(300);
  await app.screenshot("shots/user-message-1-rest.png");

  await app.hover("id:turn-user-text");
  await app.wait(300);
  await app.screenshot("shots/user-message-2-hover.png");

  await app.press("label:Copy message");
  await app.wait(150);
  expect(app.clipboard()).toBe(PROMPT);
  expect(app.shows("label:Copied")).toBe(true);
  await app.screenshot("shots/user-message-3-copied.png");
}, 120_000);

test("a user message with an image draws it above the bubble", async () => {
  const app = await launch();
  await app.paste("id:composer-input", { files: [PNG] });
  await app.waitFor("id:composer-images", { timeout: 15000 });
  await app.type("id:composer-input", "What does this image show?");
  await app.waitFor("id:composer-send", { timeout: 15000 });
  await app.press("id:composer-send");
  await app.waitFor("id:turn-images", { timeout: 60000 });
  await app.waitFor("id:turn-user-text", { timeout: 60000 });
  await app.wait(600);

  expect(app.shows("id:turn-images")).toBe(true);
  expect(app.shows("id:turn-user-text")).toBe(true);
  await app.screenshot("shots/user-message-4-image.png");

  await app.rightClick("id:turn-image-0");
  await app.wait(200);
  expect(app.menu()?.map((entry) => entry.label)).toContain("Open image");
  expect(app.menu()?.map((entry) => entry.label)).toContain("Copy image");
  await app.closeMenu();
  await app.wait(400);

  await app.press("id:turn-image-0");
  await app.waitFor("id:image-lightbox", { timeout: 15000 });
  await app.screenshot("shots/user-message-5-image-lightbox.png");
  await app.press("id:image-lightbox-close");
  await app.waitFor("id:image-lightbox", { state: "gone", timeout: 15000 });
}, 120_000);

test("several images become compact tiles", async () => {
  const app = await launch();
  await app.paste("id:composer-input", { files: [PNG, PNG] });
  await app.waitFor("id:composer-images", { timeout: 15000 });
  await app.type("id:composer-input", "What do these images show?");
  await app.waitFor("id:composer-send", { timeout: 15000 });
  await app.press("id:composer-send");
  await app.waitFor("id:turn-images", { timeout: 60000 });
  await app.wait(600);

  expect(app.shows("id:turn-image-0")).toBe(true);
  expect(app.shows("id:turn-image-1")).toBe(true);
  await app.screenshot("shots/user-message-6-images.png");
}, 120_000);

test("a file attachment becomes a card in the user message", async () => {
  const app = await launch();
  await app.paste("id:composer-input", { files: [FILE] });
  await app.waitFor("id:composer-files", { timeout: 15000 });
  expect(app.shows("id:draft-file-file-1")).toBe(true);
  await app.screenshot("shots/user-message-7-file-draft.png");
  await app.type("id:composer-input", "Summarize this file.");
  await app.waitFor("id:composer-send", { timeout: 15000 });
  await app.press("id:composer-send");
  await app.waitFor("id:turn-files", { timeout: 60000 });
  await app.wait(600);

  expect(app.shows("id:turn-file-0")).toBe(true);
  expect(app.texts()).toContain("README.md");
  await app.screenshot("shots/user-message-8-file.png");
}, 120_000);
