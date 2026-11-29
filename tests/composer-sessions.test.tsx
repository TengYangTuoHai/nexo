import { expect, open, test } from "nsh/test";

test("each session keeps its own composer box", async () => {
  const app = await open("./support/composer-sessions-probe.tsx", { platform: "macos", network: "live" });
  for (const check of [
    "Check threads keep their box",
    "Check the draft keeps its box",
    "Check the same thread keeps its box",
  ]) {
    await app.press(`text:${check}`);
    await app.waitUntil(() => !app.shows("text:Checking"), { timeout: 15000 });
    expect(app.texts()).toContain("Passed");
  }
}, 60_000);
