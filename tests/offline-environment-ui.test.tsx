import { expect, open, test } from "nsh/test";

test("an offline remote thread shows a read-only notice when uncached and stays readable when cached", async () => {
  const app = await open("./support/offline-environment-probe.tsx");
  await app.waitFor("id:transcript-offline-empty");
  expect(app.shows("id:transcript-reconnect")).toBe(true);
  expect(app.shows("id:composer-offline-status")).toBe(true);
  expect(app.shows("id:composer-reconnect")).toBe(true);
  await app.screenshot("shots/offline-environment-empty.png");

  await app.press("id:load-cached-messages");
  await app.waitFor("Cached reply from before the disconnect");
  expect(app.shows("id:transcript-offline-empty")).toBe(false);
  expect(app.shows("id:composer-offline-status")).toBe(true);
  expect(app.shows("id:composer-reconnect")).toBe(true);
  await app.screenshot("shots/offline-environment-cached.png");
});
