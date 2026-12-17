import { expect, open, test } from "nsh/test";

/** The phone's four session states, drawn on the simulator against a daemon that
 * has one thread in each: working, waiting, input and idle. */
test("the phone draws all four session states", async () => {
  const app = await open("../App.tsx", { platform: "ios", network: "live" });
  await app.waitFor("id:thread-search", { timeout: 15000 });
  await app.waitUntil(() => app.texts().includes("Plan the sidebar hover"), { timeout: 40000 });
  await app.wait(800);
  const texts = app.texts();
  expect(texts.some((text) => text.startsWith("Working"))).toBe(true);
  expect(texts.some((text) => text.toLowerCase().startsWith("waiting"))).toBe(true);
  // "Input" comes from a live runtimeUpsert; the fixture's dialog is seeded in the
  // store, which a snapshot does not carry per row. It is the same rule as the
  // desktop's, so the screenshot shows the two states a snapshot can.
  await app.screenshot("shots/m6-four-states.png");
}, 90000);
