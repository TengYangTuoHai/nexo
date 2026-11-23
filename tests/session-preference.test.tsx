import { open, test } from "nsh/test";

/** The session preference a launch reads back (`src/sessionPreference.ts`),
 * through a probe window seeded with what storage holds. Run with
 * `nsh test session-preference.test.tsx`. */
async function launch(storage: Record<string, string>) {
  const app = await open("./support/session-preference-probe.tsx", { platform: "macos", storage });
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
  await app.waitUntil(() => app.shows("text:openai/gpt-x/GPT X|high|pi:none,dsh:none,codex:none,claude:none,omp:none"));
});

test("a stored model without a name is named by its id", async () => {
  const app = await launch({
    session_preference: JSON.stringify({ model: { provider: "openai", id: "gpt-x" } }),
  });
  await app.waitUntil(() => app.shows("text:openai/gpt-x/gpt-x|none|pi:none,dsh:none,codex:none,claude:none,omp:none"));
});

test("a model an earlier build stored alone is still read", async () => {
  const app = await launch({
    model_preference: JSON.stringify({ provider: "openai", id: "gpt-x", name: "GPT X" }),
  });
  await app.waitUntil(() => app.shows("text:openai/gpt-x/GPT X|none|pi:none,dsh:none,codex:none,claude:none,omp:none"));
});

test("nothing usable in storage is no preference", async () => {
  const empty = await launch({});
  await empty.waitUntil(() => empty.shows("text:none|none|pi:none,dsh:none,codex:none,claude:none,omp:none"));
  const broken = await launch({ session_preference: "{not json" });
  await broken.waitUntil(() => broken.shows("text:none|none|pi:none,dsh:none,codex:none,claude:none,omp:none"));
  const wrong = await launch({ session_preference: JSON.stringify({ model: { provider: "openai" } }) });
  await wrong.waitUntil(() => wrong.shows("text:none|none|pi:none,dsh:none,codex:none,claude:none,omp:none"));
});

test("each agent's last work mode is read back separately", async () => {
  const app = await launch({
    session_preference: JSON.stringify({
      workModes: {
        pi: "supervised",
        codex: "read-only",
        omp: "write",
        unknown: "ignored",
      },
    }),
  });
  await app.waitUntil(() =>
    app.shows(
      "text:none|none|pi:supervised,dsh:none,codex:read-only,claude:none,omp:write",
    ),
  );
});
