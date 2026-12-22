import { expect, open, test } from "nsh/test";

/** A draft with no DSH model selected yet offers DSH's thinking levels, and
 * choosing one selects the route it belongs to. */
test("iOS draft picker offers DSH thinking levels before a model is picked", async () => {
  const app = await open("./support/ios-model-picker-probe.tsx", { platform: "ios", width: 390, height: 844 });
  await app.waitFor("id:model-picker", { timeout: 15000 });
  await app.press("id:model-source-dsh");
  await app.waitFor("id:model-row-dsh-magpie-flash", { timeout: 15000 });
  await app.waitFor("id:thinking-level-high", { timeout: 15000 });
  expect(app.shows("text:Available after the first message")).toBe(false);
  expect(app.shows("text:Low")).toBe(true);
  expect(app.shows("text:Max")).toBe(true);

  await app.press("id:thinking-level-high");
  await app.waitFor("id:picked-model", { timeout: 15000 });
  expect(app.shows("text:DeepSeek Flash")).toBe(true);
  expect(app.shows("text:high")).toBe(true);
}, 90000);
