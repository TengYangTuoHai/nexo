import { expect, open, test } from "nsh/test";

test("the work-mode catalog asks once per thread and process generation", async () => {
  const app = await open("./support/workmode-refresh-probe.tsx", { platform: "macos", network: "live" });
  await app.press("text:Check work mode refresh");
  await app.waitUntil(() => !app.shows("text:Checking"), { timeout: 30000 });
  expect(app.texts()).toContain("Passed");
}, 60_000);
