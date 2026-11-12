import { open, test } from "nsh/test";

/** The model preference a launch reads back (`src/modelPreference.ts`), through a
 * probe window seeded with what storage holds. Run with
 * `nsh test model-preference.test.tsx`. */
async function launch(storage: Record<string, string>) {
  const app = await open("./spike/model-preference-probe.tsx", { platform: "macos", storage });
  await app.waitFor("id:probe");
  return app;
}

test("the stored model is the one a new session starts from", async () => {
  const app = await launch({
    model_preference: JSON.stringify({ provider: "openai", id: "gpt-x", name: "GPT X" }),
  });
  await app.waitUntil(() => app.shows("text:openai/gpt-x/GPT X"));
});

test("a stored model without a name is named by its id", async () => {
  const app = await launch({ model_preference: JSON.stringify({ provider: "openai", id: "gpt-x" }) });
  await app.waitUntil(() => app.shows("text:openai/gpt-x/gpt-x"));
});

test("nothing usable in storage is no preference", async () => {
  const empty = await launch({});
  await empty.waitUntil(() => empty.shows("text:none"));
  const broken = await launch({ model_preference: "{not json" });
  await broken.waitUntil(() => broken.shows("text:none"));
  const wrong = await launch({ model_preference: JSON.stringify({ provider: "openai" }) });
  await wrong.waitUntil(() => wrong.shows("text:none"));
});
