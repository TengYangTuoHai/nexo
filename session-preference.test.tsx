import { open, test } from "nsh/test";

/** The session preference a launch reads back (`src/sessionPreference.ts`),
 * through a probe window seeded with what storage holds. Run with
 * `nsh test session-preference.test.tsx`. */
async function launch(storage: Record<string, string>) {
  const app = await open("./spike/session-preference-probe.tsx", { platform: "macos", storage });
  await app.waitFor("id:probe");
  return app;
}

test("the stored model and level are what a new session starts from", async () => {
  const app = await launch({
    session_preference: JSON.stringify({
      model: { provider: "openai", id: "gpt-x", name: "GPT X" },
      thinkingLevel: "high",
    }),
  });
  await app.waitUntil(() => app.shows("text:openai/gpt-x/GPT X|high"));
});

test("a stored model without a name is named by its id", async () => {
  const app = await launch({
    session_preference: JSON.stringify({ model: { provider: "openai", id: "gpt-x" } }),
  });
  await app.waitUntil(() => app.shows("text:openai/gpt-x/gpt-x|none"));
});

test("a model an earlier build stored alone is still read", async () => {
  const app = await launch({
    model_preference: JSON.stringify({ provider: "openai", id: "gpt-x", name: "GPT X" }),
  });
  await app.waitUntil(() => app.shows("text:openai/gpt-x/GPT X|none"));
});

test("nothing usable in storage is no preference", async () => {
  const empty = await launch({});
  await empty.waitUntil(() => empty.shows("text:none|none"));
  const broken = await launch({ session_preference: "{not json" });
  await broken.waitUntil(() => broken.shows("text:none|none"));
  const wrong = await launch({ session_preference: JSON.stringify({ model: { provider: "openai" } }) });
  await wrong.waitUntil(() => wrong.shows("text:none|none"));
});
