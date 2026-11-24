import { expect, open, test } from "nsh/test";

test("message flow isolates draft echoes and in-flight history requests", async () => {
  const app = await open("./support/message-flow-model-probe.tsx", { platform: "macos", network: "live" });
  for (const check of ["Check draft echo", "Check history pager"]) {
    await app.press(`text:${check}`);
    await app.waitUntil(() => !app.shows("text:Checking"), { timeout: 15000 });
    expect(app.texts()).toContain("Passed");
  }
}, 40_000);
