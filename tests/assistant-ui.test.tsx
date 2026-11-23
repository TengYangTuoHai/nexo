import { expect, open, test } from "nsh/test";
import { startLocalTestThread } from "./support/test-new-thread";

async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await startLocalTestThread(app, "button");
  return app;
}

test("assistant prose streams on the canvas and keeps its closing actions", async () => {
  const app = await launch();
  const prompt = "stream one short sentence about this folder, then stop.";
  await app.type("id:composer-input", prompt);
  await app.press("id:composer-send");

  await app.waitFor("id:working-row", { timeout: 15000 });
  await app.waitFor("id:assistant-text-streaming", { timeout: 30000 });
  await app.waitFor("id:assistant-streaming-caret", { timeout: 15000 });
  await app.waitFor("id:assistant-streaming-tail-fade", { timeout: 15000 });
  await app.screenshot("shots/assistant-1-streaming.png");
  await app.wait(300);
  await app.screenshot("shots/assistant-1b-streaming-pulse.png");

  await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 60000 });
  await app.waitFor("id:working-row", { state: "gone", timeout: 15000 });
  expect(app.shows("id:assistant-text-streaming")).toBe(false);
  expect(app.shows("id:assistant-streaming-caret")).toBe(false);
  expect(app.shows("id:assistant-streaming-tail-fade")).toBe(false);
  expect(app.shows("text:Streamed reply")).toBe(true);
  expect(app.count("text:10 tok/s")).toBeGreaterThanOrEqual(2);
  await app.screenshot("shots/assistant-2-settled.png");

  await app.hover("text:Streamed reply");
  await app.wait(300);
  expect(app.shows("label:Copy reply")).toBe(true);
  await app.screenshot("shots/assistant-3-hover.png");
}, 120_000);

test("thinking and a tool call fold behind the completed turn", async () => {
  const app = await launch();
  await app.type("id:composer-input", "interleave this turn");
  await app.press("id:composer-send");

  await app.waitFor("id:composer-stop", { timeout: 15000 });
  await app.waitFor("text:Checking the files.", { timeout: 15000 });
  await app.screenshot("shots/assistant-4-process-live.png");

  await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 60000 });
  await app.waitFor("id:working-row", { state: "gone", timeout: 15000 });
  await app.wait(400);
  expect(app.shows("text:Files listed.")).toBe(true);
  expect(app.shows("text:Completed in")).toBe(true);
  await app.screenshot("shots/assistant-5-folded.png");

  await app.press("text:Completed in");
  await app.wait(300);
  await app.screenshot("shots/assistant-6-fold-open.png");

  await app.press("label:Think");
  await app.wait(300);
  await app.screenshot("shots/assistant-7-think-open.png");

  await app.press("label:Bash");
  await app.wait(300);
  expect(app.texts().some((text) => text.includes("AGENTS.md"))).toBe(true);
  await app.screenshot("shots/assistant-8-tool-open.png");
}, 120_000);
