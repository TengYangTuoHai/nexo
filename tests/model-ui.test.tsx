import { expect, open, test } from "nsh/test";
import { openLocalDraft, startLocalTestThread } from "./support/test-new-thread";
import { thinkingLevelLabel } from "../src/modelCatalog";

/** The model picker on the macOS host: T3 Code's `ProviderModelPicker` — an
 * anchored popover with a search, Pi's models, and the thinking levels of the
 * model the thread runs with.
 *
 * Run with `nsh test model-ui.test.tsx --target macos --display 2`. */
async function launch(storage: Record<string, string> = {}) {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live", storage });
  await app.waitFor("id:composer-input");
  /* Pi names its model in a `get_state` answer, so the trigger needs a moment
   * before it has a model to show. */
  await app.waitFor("id:model-control", { timeout: 15000 });
  await app.wait(1200);
  return app;
}

/** A thread of its own, so the trigger has a session's model to carry. The id,
 * not the label: a stored thread can be titled "New thread" itself. */
async function launchWithThread() {
  const app = await launch();
  await startLocalTestThread(app);
  await app.wait(800);
  return app;
}

test("a draft's catalog is warm before the picker is opened", async () => {
  const app = await launch({
    session_preference: JSON.stringify({
      agent: "pi",
      machines: { local: { model: { agent: "pi", provider: "fake", id: "fake-model", name: "Stored Model" } } },
    }),
  });
  await openLocalDraft(app);

  /* The closed control names the catalog's row rather than the remembered copy:
   * the Pi catalog was read while the draft was on screen, not on the press. */
  expect(app.shows("id:model-picker")).toBe(false);
  await app.waitUntil(() => app.shows("text:Fake Model"), { timeout: 30000 });
  await app.screenshot("shots/model-warm-before-open.png");

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  expect(app.shows("text:Loading models…")).toBe(false);
  expect(app.shows("text:Fake Model")).toBe(true);
  await app.screenshot("shots/model-warm-picker.png");
});

/** The models the list shows, in order: each row's name is followed by its
 * provider and its jump key. */
function listed(texts: string[]): string[] {
  const names: string[] = [];
  texts.forEach((text, at) => {
    if (text.startsWith("⌘")) names.push(texts[at - 2]);
  });
  return names;
}

/** Pi's level ids in T3 Code's words: the words the trigger can carry. */
const LEVEL_IDS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const levelWords = LEVEL_IDS.map(thinkingLevelLabel);
const levelId = (word: string): string => LEVEL_IDS.find((id) => thinkingLevelLabel(id) === word) ?? "";

/** The word the composer's model control carries after the model's name: the
 * thinking level, which is read off the trigger itself. The permissions chip used
 * to sit beside it in every mode; T3 Code shows that chip only when the mode
 * differs from the default, so the level is found from the end now. */
function triggerEffort(texts: string[]): string {
  for (let at = texts.length - 1; at >= 0; at -= 1) {
    if (levelWords.includes(texts[at])) return texts[at];
  }
  return "";
}

/** The model the composer's control names, just before its effort word. */
function triggerModel(texts: string[]): string {
  const effort = triggerEffort(texts);
  return effort === "" ? "" : texts[texts.lastIndexOf(effort) - 1];
}

test("the picker opens while its environment is still starting", async () => {
  /* The window's own control: a draft is the state the picker exists for, so
   * the press opens it even while the daemon is on its way — the morning a window
   * is opened is the one it is not. No waiting on the caller's clock. */
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:model-control", { timeout: 15000 });
  await app.press("id:model-control");
  await app.waitFor("id:model-picker", { timeout: 15000 });
  await app.keyboard.press("escape");
});

test("the picker opens against the composer's control", async () => {
  const app = await launchWithThread();
  await app.screenshot("shots/model-1-control.png");

  /* The trigger carries the model's own name, which Pi reports for this
   * thread's session — not a label the app invented. */
  expect(app.shows("text:Choose model")).toBe(false);
  expect(app.texts().some((text) => text.startsWith("Pi · "))).toBe(false);

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Thinking");
  await app.wait(400);
  await app.screenshot("shots/model-2-picker.png");

  /* Pi's catalog arrived over the event stream, so the list holds its models and
   * the search field is what filters them. */
  expect(app.count("id:model-search")).toBe(1);
  expect(app.shows("text:No models found")).toBe(false);
  expect(app.shows("text:Loading models…")).toBe(false);

  /* The arrows move the highlight T3 Code's way: the row under it takes
   * `bg-accent`, and the row it left goes back to the sheet. */
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.wait(200);
  await app.screenshot("shots/model-3-keyboard.png");

  await app.type("id:model-search", "zzzzz");
  await app.wait(250);
  expect(app.shows("text:No models found")).toBe(true);
  await app.screenshot("shots/model-4-no-match.png");

  /* The search filters the rows; clearing it brings Pi's list back. */
  for (let i = 0; i < "zzzzz".length; i += 1) await app.keyboard.press("backspace");
  await app.wait(250);
  expect(app.shows("text:No models found")).toBe(false);

  await app.keyboard.press("escape");
  await app.wait(250);
  expect(app.shows("id:model-picker")).toBe(false);

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.keyboard.press("escape");
  await app.wait(250);
  expect(app.shows("id:model-picker")).toBe(false);

  /* The picker's keys go with it: ⌘2 is T3 Code's jump key while it is open, and
   * must not switch a model once it is closed. */
  const before = app.texts().join("\n");
  await app.keyboard.press("mod+2");
  await app.wait(300);
  expect(app.texts().join("\n")).toBe(before);
});

test("the picker closes with the thread it was opened against", async () => {
  const app = await launchWithThread();
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.wait(300);
  /* A new thread is a new session: its model is Pi's to name, and the thinking
   * levels of the old one cannot carry over. */
  await startLocalTestThread(app);
  await app.wait(400);
  expect(app.shows("id:model-picker")).toBe(false);
  expect(app.shows("text:Thinking")).toBe(false);
  await app.screenshot("shots/model-5-new-thread.png");
});

test("a pick goes to Pi, and the thread shows what Pi answered", async () => {
  const app = await launchWithThread();
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Thinking");
  await app.wait(400);
  /* The thinking column names the same model the trigger does: both read the
   * thread's shell, so the name is on screen twice. */
  const current = app.texts()[app.texts().indexOf("Thinking") + 1];
  expect(current).toBeTruthy();
  expect(app.texts().filter((text) => text === current).length).toBeGreaterThanOrEqual(2);

  const rows = listed(app.texts());
  const other = rows.find((name) => name !== current);
  expect(other ?? null).not.toBeNull();

  await app.keyboard.press(`mod+${rows.indexOf(other!) + 1}`);
  await app.wait(700);
  await app.screenshot("shots/model-6-picked.png");

  /* The trigger and the thinking column both read the thread's shell, which
   * followed Pi's answer rather than a choice the app assumed. */
  expect(app.texts().filter((text) => text === other).length).toBeGreaterThanOrEqual(2);
  await app.keyboard.press("escape");
  await app.wait(250);
  expect(app.shows("text:" + other)).toBe(true);
  await app.screenshot("shots/model-7-trigger.png");

  /* Put the session back the way it was. */
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.type("id:model-search", current);
  await app.wait(300);
  await app.keyboard.press("enter");
  await app.wait(700);
  await app.keyboard.press("escape");
  await app.wait(250);
  expect(app.shows("text:" + current)).toBe(true);
});

test(
  "opening the picker puts the cursor on the thread's own model",
  async () => {
  const app = await launchWithThread();
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Thinking");
  await app.wait(400);
  const current = app.texts()[app.texts().indexOf("Thinking") + 1];
  expect(current).toBeTruthy();
  /* The thread's model is checked and scrolled into the eight-row window, so the
   * choice the user last made is what the picker opens on. */
  expect(app.shows("label:Current model")).toBe(true);
  await app.screenshot("shots/model-12-opened-on-current.png");

  /* Return picks the row under the cursor: the thread's own model, so nothing
   * about the session changes. */
  await app.keyboard.press("enter");
  await app.wait(700);
  await app.keyboard.press("escape");
  await app.wait(250);
  expect(triggerModel(app.texts())).toBe(current);
  },
  60_000,
);

test(
  "a new thread starts on the model and level the last picks left behind",
  async () => {
  const app = await launchWithThread();
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Thinking");
  await app.wait(400);
  const current = app.texts()[app.texts().indexOf("Thinking") + 1];
  const currentLevel = triggerEffort(app.texts());
  expect(current).toBeTruthy();
  expect(levelWords).toContain(currentLevel);
  const rows = listed(app.texts());
  const other = rows.find((name) => name !== current);
  expect(other ?? null).not.toBeNull();

  await app.keyboard.press(`mod+${rows.indexOf(other!) + 1}`);
  await app.wait(900);
  /* The levels belong to the model, so the column only has the new model's once
   * Pi has answered the switch. */
  const thinkingAt = app.texts().indexOf("Thinking");
  const chosenLevel =
    app.texts().slice(thinkingAt + 1).find((text) => levelWords.includes(text)) ?? null;
  expect(chosenLevel).not.toBeNull();
  await app.press(`id:model-picker >> text:${chosenLevel}`);
  await app.wait(700);
  expect(app.shows(`id:thinking-selected-${levelId(chosenLevel!)}`)).toBe(true);
  await app.keyboard.press("escape");
  await app.wait(250);
  expect(app.texts()).toContain(other!);
  /* Both picks are kept as this machine's preference, not just as this thread's
   * session. */
  const stored = JSON.parse(app.storage().session_preference) as {
    machines?: Record<string, { model?: { name?: string }; thinkingLevel?: string }>;
  };
  expect(stored.machines?.local?.model).toMatchObject({ name: other });
  expect(stored.machines?.local?.thinkingLevel).toBe(levelId(chosenLevel!));

  /* A new thread is a new session: Pi starts it on its configured model and
   * level, so the thread is put on the remembered ones when it opens — the
   * control already names them, and the first prompt runs them. */
  await startLocalTestThread(app);
  await app.wait(600);
  await app.waitFor(`text:${other}`, { timeout: 60000 });
  expect(triggerEffort(app.texts())).toBe(chosenLevel);
  await app.type("id:composer-input", "Reply with the single word ok.");
  await app.keyboard.press("enter");
  /* Both are on the session before the turn runs, so the control names them while
   * the run is still going. */
  await app.waitFor(`text:${other}`, { timeout: 60000 });
  await app.waitFor(`text:${chosenLevel}`, { timeout: 30000 });
  expect(app.texts()).toContain(other!);
  expect(triggerEffort(app.texts())).toBe(chosenLevel);
  await app.press("id:composer-stop");
  await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 60000 });

  /* Put the session and the preference back the way they were. */
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Thinking");
  await app.type("id:model-search", current);
  await app.wait(300);
  await app.keyboard.press("enter");
  await app.wait(1000);
  await app.press(`id:model-picker >> text:${currentLevel}`);
  await app.wait(700);
  await app.keyboard.press("escape");
  await app.wait(250);
  expect(triggerModel(app.texts())).toBe(current);
  },
  180_000,
);

test("the closed control names the thinking level the thread runs with", async () => {
  const app = await launchWithThread();

  /* Pi answers the level in `get_state`, so the control carries it before the
   * picker has ever been opened — T3 Code's effort suffix. */
  await app.waitFor("id:model-effort", { timeout: 15000 });
  const level = triggerEffort(app.texts());
  expect(levelWords).toContain(level);
  await app.screenshot("shots/model-8-closed-effort.png");

  /* T3 Code brightens the word with the control itself, so it reads as part of
   * the trigger rather than as a second label. */
  const resting = app.spanStyle(`text:${level}`).color;
  await app.hover("id:model-control");
  await app.wait(200);
  expect(app.spanStyle(`text:${level}`).color).not.toBe(resting);
  await app.screenshot("shots/model-9-hover-effort.png");

  /* A level picked in the column reaches the closed control through the thread's
   * shell, which followed Pi's answer rather than the press here. */
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Thinking");
  await app.wait(400);
  const other = app.texts().find((text) => levelWords.includes(text) && text !== level) ?? null;
  expect(other).not.toBeNull();
  await app.press(`text:${other}`);
  await app.wait(700);
  /* The column's check follows the level Pi accepted, not the one it showed when
   * the row was drawn. */
  expect(app.shows(`id:thinking-selected-${levelId(other!)}`)).toBe(true);
  expect(app.shows(`id:thinking-selected-${levelId(level)}`)).toBe(false);
  await app.screenshot("shots/model-11-level-checked.png");
  await app.keyboard.press("escape");
  await app.wait(300);
  expect(app.shows("id:model-picker")).toBe(false);
  expect(triggerEffort(app.texts())).toBe(other);
  await app.screenshot("shots/model-10-picked-effort.png");
});

test("a draft offers the model's levels before any thread exists", async () => {
  const app = await launch();

  /* A draft: the project is chosen, but no prompt has created a thread, so there is
   * no session to ask what a model supports. */
  await openLocalDraft(app);
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Thinking");

  /* The levels are the route's own declaration, which the daemon flattens out of
   * Pi's catalog row — so they are there with nothing running. */
  await app.press("id:model-picker >> text:Fake Model");
  await app.wait(600);
  expect(app.shows("text:Off")).toBe(true);
  expect(app.shows("text:Low")).toBe(true);
  expect(app.shows("text:High")).toBe(true);
  expect(app.shows("text:Available after the first message")).toBe(false);
  await app.screenshot("shots/model-13-draft-levels.png");

  /* The pick is the draft's: the column marks it and the closed control names it,
   * and the composer is still the draft's rather than a thread's. */
  await app.press("id:model-picker >> text:High");
  await app.wait(400);
  expect(app.shows("id:thinking-selected-high")).toBe(true);
  await app.keyboard.press("escape");
  await app.wait(300);
  expect(triggerEffort(app.texts())).toBe("High");
  expect(app.shows("text:or start without a project")).toBe(true);
  await app.screenshot("shots/model-14-draft-level-picked.png");

  /* A route that declares no levels says so, rather than keeping the levels of the
   * model the person just left. */
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.press("id:model-picker >> text:Third Model");
  await app.wait(500);
  expect(app.shows("text:This model offers no thinking levels")).toBe(true);
  expect(app.shows("text:High")).toBe(false);
  await app.screenshot("shots/model-15-draft-no-levels.png");
}, 90_000);

test("a draft can be pointed at Claude Code from the same rail", async () => {
  const app = await launch();
  await openLocalDraft(app);

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  /* A draft opens on its preferred agent. Storage starts empty, so only Pi's
   * models are offered even though the other agents have answered their probes. */
  await app.waitFor("text:Fake Model", { timeout: 30000 });
  expect(app.shows("text:Claude Sonnet")).toBe(false);
  await app.screenshot("shots/model-16a-draft-default-agent.png");

  /* The other agents are cached for a switch, so the same picker can move to
   * Claude Code when the person asks for it. */
  await app.waitFor("id:model-source-claude", { timeout: 30000 });
  await app.press("id:model-source-claude");
  await app.waitFor("text:Claude Sonnet");
  await app.screenshot("shots/model-16-claude-rail.png");

  await app.keyboard.press("enter");
  await app.wait(400);
  await app.keyboard.press("escape");
  await app.wait(300);
  /* The pick is the draft's agent: the closed control names Claude's model, and
   * the thread the next prompt creates runs it. */
  expect(app.shows("text:Claude Sonnet")).toBe(true);

  await app.type("id:composer-input", "Claude thread");
  await app.keyboard.press("enter");
  await app.waitFor("id:transcript >> text:Claude thread", { timeout: 60000 });
  await app.waitFor("id:transcript >> text:Scripted reply", { timeout: 60000 });
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 120000 });
  expect(app.shows("text:Scripted reply")).toBe(true);
  /* The run's end reaches the sidebar and the header before the turn's own row
   * does; the screenshot is of the settled thread, not of that gap. */
  await app.wait(2600);
  await app.screenshot("shots/model-17-claude-thread.png");

  await app.rightClick("id:thread-sidebar >> text:Claude thread");
  await app.chooseMenuItem("Delete");
  await app.waitFor("id:delete-thread-dialog");
  await app.press("id:delete-thread-delete");
  await app.waitFor("id:delete-thread-dialog", { state: "gone", timeout: 15000 });
}, 120_000);

test("a draft can star models and reopen the Favorites rail", async () => {
  const app = await launch();
  await openLocalDraft(app);

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Third Model", { timeout: 30000 });
  await app.waitFor("id:model-source-favorites");
  await app.wait(500);

  /* The star is a row control, not the row's pick: starring a model leaves the
   * composer on its current choice. */
  await app.press("label:Add to favorites >> nth=2");
  await app.wait(250);
  expect(JSON.parse(app.storage().model_favorites ?? "[]")).toEqual([
    { agent: "pi", provider: "other", id: "third-model", name: "Third Model", levels: [] },
  ]);
  await app.screenshot("shots/model-19-starred.png");

  await app.press("id:model-source-favorites");
  await app.wait(250);
  expect(app.shows("text:Third Model")).toBe(true);
  expect(app.shows("text:Fake Model")).toBe(false);
  await app.screenshot("shots/model-20-favorites-rail.png");

  await app.keyboard.press("escape");
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Third Model", { timeout: 30000 });
  await app.press("id:model-source-favorites");
  await app.wait(250);
  expect(app.shows("text:Third Model")).toBe(true);
  expect(app.shows("text:Fake Model")).toBe(false);
  await app.screenshot("shots/model-21-favorites-reopened.png");

  await app.keyboard.press("enter");
  await app.wait(400);
  await app.keyboard.press("escape");
  await app.wait(250);
  expect(app.shows("text:Third Model")).toBe(true);
  expect(JSON.parse(app.storage().session_preference ?? "{}").machines.local.model).toMatchObject({
    agent: "pi", provider: "other", id: "third-model",
  });

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.press("id:model-source-favorites");
  await app.waitFor("label:Remove from favorites");
  await app.press("label:Remove from favorites");
  await app.wait(250);
  expect(JSON.parse(app.storage().model_favorites ?? "[]")).toEqual([]);
  expect(app.shows("text:Fake Model")).toBe(false);
  await app.keyboard.press("escape");
}, 120_000);

test("the closed model control keeps the full model name and thinking level", async () => {
  const model = "DeepSeek V4.1 Flash 1017 · OpenCode Go";
  for (const appearance of ["light", "dark"] as const) {
    const app = await launch({
      theme_appearance: appearance,
      session_preference: JSON.stringify({
        agent: "pi",
        machines: {
          local: {
            model: {
              agent: "pi",
              provider: "opencode-go",
              id: "deepseek-v4-flash-1017",
              name: model,
            },
            thinkingLevel: "xhigh",
          },
        },
      }),
    });
    await openLocalDraft(app);

    /* A closed trigger names the whole catalog row, including the route an
     * agent appends after " · ", and the whole thinking-level word. Neither
     * is held to the old fixed width cap while the footer has room for it. */
    await app.waitFor(`text:${model}`, { timeout: 30000 });
    await app.waitFor("id:model-effort");
    expect(app.shows(`id:model-control >> text:${model}`)).toBe(true);
    expect(app.shows("text:Extra High")).toBe(true);

    const name = app.layout(`text:${model}`);
    const control = app.layout("id:model-control");
    if (name === null || control === null) throw new Error("the closed model control is not laid out");
    expect(name.width).toBeGreaterThan(168);
    expect(control.clipped).toBe(false);
    await app.screenshot(`shots/model-22-closed-full-name-${appearance}.png`);
  }
}, 90_000);
