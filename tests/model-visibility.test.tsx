import { expect, open, test } from "nsh/test";

/** The models a person turned off (`src/modelVisibility.ts`), read through a probe
 * window seeded with what storage holds. The probe reports the hidden list and
 * what the pickers would offer, so a seed that names an agent this build does not
 * know, or a route two agents share, shows here. */
async function launch(storage: Record<string, string> = {}) {
  const app = await open("./support/model-visibility-probe.tsx", { platform: "macos", storage });
  await app.waitFor("id:probe");
  return app;
}

test("stored hidden models keep every known agent and drop a word it does not know", async () => {
  const app = await launch({
    model_visibility: JSON.stringify([
      { agent: "pi", provider: "openai", id: "gpt-5" },
      { agent: "agy", provider: "google", id: "agy-model" },
      { agent: "unknown", provider: "x", id: "bogus" },
    ]),
  });
  await app.waitUntil(() =>
    app.shows("text:pi/openai/gpt-5,agy/google/agy-model|pi/anthropic/claude-4,dsh/openai/gpt-5"),
  );
  expect(app.shows("text:bogus")).toBe(false);
  app.dispose();
});

test("a switch hides one agent's row and leaves another agent's same route offered", async () => {
  const app = await launch();
  await app.waitUntil(() => app.shows("text:none|pi/openai/gpt-5,pi/anthropic/claude-4,dsh/openai/gpt-5"));

  await app.press("id:hide-pi-gpt5");
  await app.waitUntil(() => app.shows("text:pi/openai/gpt-5|pi/anthropic/claude-4,dsh/openai/gpt-5"));

  // Turning it back on restores the row without a read.
  await app.press("id:show-pi-gpt5");
  await app.waitUntil(() => app.shows("text:none|pi/openai/gpt-5,pi/anthropic/claude-4,dsh/openai/gpt-5"));
  app.dispose();
});

test("select all, clear and invert act on the whole list", async () => {
  const app = await launch();
  await app.waitUntil(() => app.shows("text:none|pi/openai/gpt-5,pi/anthropic/claude-4,dsh/openai/gpt-5"));

  await app.press("id:hide-all");
  await app.waitUntil(() => app.shows("text:pi/openai/gpt-5,pi/anthropic/claude-4,dsh/openai/gpt-5|none"));

  await app.press("id:invert");
  await app.waitUntil(() => app.shows("text:none|pi/openai/gpt-5,pi/anthropic/claude-4,dsh/openai/gpt-5"));

  // Invert from a partial list: the hidden rows come back and the shown ones go.
  await app.press("id:hide-pi-gpt5");
  await app.waitUntil(() => app.shows("text:pi/openai/gpt-5|pi/anthropic/claude-4,dsh/openai/gpt-5"));
  await app.press("id:invert");
  await app.waitUntil(() =>
    app.shows("text:pi/anthropic/claude-4,dsh/openai/gpt-5|pi/openai/gpt-5"),
  );

  await app.press("id:show-all");
  await app.waitUntil(() => app.shows("text:none|pi/openai/gpt-5,pi/anthropic/claude-4,dsh/openai/gpt-5"));
  app.dispose();
});
