import { expect, open, test } from "nsh/test";

test("command completion re-reads when the process appears or restarts and when the list reopens", async () => {
  const app = await open("./support/composer-command-refresh-probe.tsx", { platform: "macos", network: "live" });
  await app.press("text:Check command refresh");
  await app.waitUntil(() => !app.shows("text:Checking"), { timeout: 30000 });
  expect(app.texts()).toContain("Passed");
}, 60_000);
