/** Async queue and submission results stay with the session that started them. */
import { expect, open, test } from "nsh/test";

test("queue and submission results stay with their origin session", async () => {
  const app = await open("./support/composer-ownership-probe.tsx", { platform: "macos", network: "live" });
  for (const check of [
    "Check queue edit ownership",
    "Check stop run ownership",
    "Check sent draft not restored",
  ]) {
    await app.press(`text:${check}`);
    await app.waitUntil(() => app.shows("text:Passed") || app.shows("text:Expected"), { timeout: 20000 });
    expect(app.texts()).toContain("Passed");
  }
}, 60_000);
