import { open, test } from "nsh/test";

/** The session preference a launch reads back (`src/sessionPreference.ts`),
 * through a probe window seeded with what storage holds. The probe asks for the
 * machine the window launches on and for a saved one, so a pick that travelled
 * between machines would show here. Run with
 * `nsh test session-preference.test.tsx`. */
async function launch(storage: Record<string, string>) {
  const app = await open("./support/session-preference-probe.tsx", { platform: "macos", storage });
  await app.waitFor("id:probe");
  return app;
}

/** Nothing picked anywhere, no agent to name, and no agent's mode. */
const NOTHING = "none|none|none|none|pi/pi|pi:none,dsh:none,codex:none,claude:none,omp:none,ei:none,agy:none";

test("each machine starts from its own pick, never another machine's", async () => {
  const app = await launch({
    session_preference: JSON.stringify({
      machines: {
        local: { model: { agent: "pi", provider: "openai", id: "gpt-x", name: "GPT X" }, thinkingLevel: "high" },
        "server-a": { model: { agent: "codex", provider: "openai", id: "gpt-5", name: "GPT 5" }, thinkingLevel: "low" },
      },
    }),
  });
  await app.waitUntil(() =>
    app.shows("text:openai/gpt-x/GPT X|high|openai/gpt-5/GPT 5|low|pi/codex|pi:none,dsh:none,codex:none,claude:none,omp:none,ei:none,agy:none"),
  );
});

test("a machine nothing was picked on starts from nothing", async () => {
  const app = await launch({
    session_preference: JSON.stringify({
      /* The window's last agent is the fallback for the machine with no model. */
      agent: "codex",
      machines: { "server-a": { model: { agent: "dsh", provider: "magpie", id: "flash", name: "Flash" } } },
    }),
  });
  await app.waitUntil(() =>
    app.shows("text:none|none|magpie/flash/Flash|none|codex/dsh|pi:none,dsh:none,codex:none,claude:none,omp:none,ei:none,agy:none"),
  );
});

test("an ei pick and a window-level ei agent are restored as ei", async () => {
  const app = await launch({
    session_preference: JSON.stringify({
      agent: "ei",
      machines: { "server-a": { model: { agent: "ei", provider: "ei", id: "ei-1", name: "ei One" } } },
    }),
  });
  await app.waitUntil(() =>
    app.shows("text:none|none|ei/ei-1/ei One|none|ei/ei|pi:none,dsh:none,codex:none,claude:none,omp:none,ei:none,agy:none"),
  );
});

test("a stored model without a name is named by its id", async () => {
  const app = await launch({
    session_preference: JSON.stringify({ machines: { local: { model: { provider: "openai", id: "gpt-x" } } } }),
  });
  await app.waitUntil(() =>
    app.shows("text:openai/gpt-x/gpt-x|none|none|none|pi/pi|pi:none,dsh:none,codex:none,claude:none,omp:none,ei:none,agy:none"),
  );
});

test("a window that kept one pick keeps it on the machine it ran on", async () => {
  /* The shape before the machines were kept apart: one model for the whole
   * window, which was the machine it ran on — this one. The saved machine starts
   * from nothing rather than from this one's model. */
  const app = await launch({
    session_preference: JSON.stringify({
      model: { provider: "openai", id: "gpt-x", name: "GPT X" },
      thinkingLevel: "high",
    }),
  });
  await app.waitUntil(() =>
    app.shows("text:openai/gpt-x/GPT X|high|none|none|pi/pi|pi:none,dsh:none,codex:none,claude:none,omp:none,ei:none,agy:none"),
  );
});

test("a model an earlier build stored alone is still read", async () => {
  const app = await launch({
    model_preference: JSON.stringify({ provider: "openai", id: "gpt-x", name: "GPT X" }),
  });
  await app.waitUntil(() =>
    app.shows("text:openai/gpt-x/GPT X|none|none|none|pi/pi|pi:none,dsh:none,codex:none,claude:none,omp:none,ei:none,agy:none"),
  );
});

test("nothing usable in storage is no preference", async () => {
  const empty = await launch({});
  await empty.waitUntil(() => empty.shows(`text:${NOTHING}`));
  const broken = await launch({ session_preference: "{not json" });
  await broken.waitUntil(() => broken.shows(`text:${NOTHING}`));
  const wrong = await launch({ session_preference: JSON.stringify({ machines: { local: { model: { provider: "openai" } } } }) });
  await wrong.waitUntil(() => wrong.shows(`text:${NOTHING}`));
});

test("each agent's last work mode is read back separately", async () => {
  const app = await launch({
    session_preference: JSON.stringify({
      workModes: {
        pi: "supervised",
        codex: "read-only",
        omp: "write",
        ei: "fullAccess",
        unknown: "ignored",
      },
    }),
  });
  await app.waitUntil(() =>
    app.shows(
      "text:none|none|none|none|pi/pi|pi:supervised,dsh:none,codex:read-only,claude:none,omp:write,ei:fullAccess,agy:none",
    ),
  );
});
