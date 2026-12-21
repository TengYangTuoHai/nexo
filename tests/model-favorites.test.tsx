import { expect, open, test } from "nsh/test";

/** The favorites a launch reads back (`src/modelFavorites.ts`): every agent the
 * build knows survives storage, and a word it does not know is dropped. */
test("stored favorites keep every known agent, ei included", async () => {
  const app = await open("./support/model-favorites-probe.tsx", {
    platform: "macos",
    storage: {
      model_favorites: JSON.stringify([
        { agent: "ei", provider: "ei", id: "ei-model" },
        { agent: "agy", provider: "google", id: "agy-model" },
        { agent: "unknown", provider: "x", id: "bogus" },
      ]),
    },
  });
  await app.waitFor("id:probe");
  await app.waitUntil(() => app.shows("text:ei/ei/ei-model,agy/google/agy-model"), { timeout: 10000 });
  expect(app.shows("text:bogus")).toBe(false);
  app.dispose();
});
