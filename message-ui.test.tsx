import { expect, open, test } from "nsh/test";

/** Screenshots of the transcript's own turns on the macOS host, for eyeballing the
 * T3 Code `UserTimelineRow` alignment. Run with
 * `nsh test message-ui.test.tsx --target macos --display 2`. */
async function launch() {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 820 });
  await app.waitFor("id:composer-input");
  await app.wait(900);
  return app;
}

const PROMPT = "List the files in this folder, then stop.";

test("our turn: the bubble, its stamp, and its copy button", async () => {
  const app = await launch();
  await app.type("id:composer-input", PROMPT);
  await app.keyboard.press("enter");
  await app.waitFor(`text:${PROMPT}`, { timeout: 15000 });

  /* The stamp and the copy button are on screen but transparent until the row is
   * under the pointer, as T3 Code's `ACTIONS_REVEAL_CLASS_NAME` has them. */
  expect(app.shows("label:Copy message")).toBe(true);
  await app.screenshot("shots/msg-1-turn.png");
  await app.hover(`text:${PROMPT}`);
  await app.wait(400);
  await app.screenshot("shots/msg-2-turn-hover.png");

  await app.press("label:Copy message");
  await app.wait(200);
  expect(app.clipboard()).toBe(PROMPT);
  await app.screenshot("shots/msg-3-turn-copied.png");
});

test("a steer says so, once per run", async () => {
  const app = await launch();
  /* A run long enough to steer into. Two of our turns grouping — the pair's
   * corners tightening and the actions floating beside the first — needs a turn
   * that produced no message between them, which `timeline.test.ts` covers; here
   * Pi answers, so the marker is what this screenshot is for. */
  const first = "Run exactly this one shell command, then say nothing at all: `sleep 8`.";
  await app.type("id:composer-input", first);
  await app.keyboard.press("enter");
  await app.waitFor("id:composer-stop", { timeout: 15000 });

  await app.type("id:composer-input", "Also count them.");
  await app.keyboard.press("enter");
  await app.waitFor("id:turn-steer-marker", { timeout: 15000 });
  await app.wait(400);
  /* The transcript follows the end as it grows (T3 Code's `maintainScrollAtEnd`),
   * so the steer's own bubble is on screen, not below the fold. */
  expect(app.shows("text:Also count them.")).toBe(true);
  /* The first of the pair is the one whose actions float out to its left. */
  await app.hover(`text:${first}`);
  await app.wait(400);
  await app.screenshot("shots/msg-4-grouped-steer.png");
  /* A steer that follows another steer marks the run once, not twice. */
  expect(app.count("id:turn-steer-marker")).toBe(1);
});

test("the reply: prose on the canvas, and a working row while it runs", async () => {
  const app = await launch();
  const prompt = "Say one short sentence about this folder, then stop.";
  const before = new Set(app.texts());
  await app.type("id:composer-input", prompt);
  await app.keyboard.press("enter");

  /* T3 Code's working row: one line under the transcript while the run is going. */
  await app.waitFor("id:working-row", { timeout: 15000 });
  await app.screenshot("shots/msg-7-working.png");

  /* The reply streams into one row, which stays until the message ends. */
  await app.waitFor("id:assistant-text-streaming", { timeout: 30000 });
  /* The composer is back to its send button once the run settles. */
  await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 60000 });
  await app.wait(300);
  expect(app.shows("id:working-row")).toBe(false);
  expect(app.shows("id:assistant-text-streaming")).toBe(false);

  const reply = app
    .texts()
    .filter(
      (text) =>
        text !== prompt &&
        !before.has(text) &&
        !text.startsWith("Working") &&
        !text.startsWith("Running") &&
        !text.startsWith("Thinking"),
    )
    .sort((a, b) => b.length - a.length)[0];
  expect(reply).toBeTruthy();
  /* T3 Code's assistant prose: `text-sm` on the canvas — 14pt, no bubble. */
  expect(app.spanStyle(`text:${reply}`).fontSize).toBe(14);
  /* Its meta line — copy, then the stamp — belongs to the row and waits for hover. */
  expect(app.count("label:Copy message")).toBe(2);
  await app.screenshot("shots/msg-8-assistant.png");
  await app.hover(`text:${reply}`);
  await app.wait(400);
  await app.screenshot("shots/msg-9-assistant-hover.png");
});

test("a long prompt folds until asked to show it", async () => {
  const app = await launch();
  const long =
    "Describe how this repository is organised, and what each part is for. ".repeat(9);
  await app.type("id:composer-input", long);
  await app.keyboard.press("enter");
  await app.waitFor("label:Show full message", { timeout: 15000 });
  await app.screenshot("shots/msg-5-folded.png");

  await app.press("label:Show full message");
  await app.wait(300);
  expect(app.shows("label:Show less")).toBe(true);
  await app.screenshot("shots/msg-6-expanded.png");

  await app.press("label:Show less");
  await app.wait(300);
  expect(app.shows("label:Show full message")).toBe(true);
});
