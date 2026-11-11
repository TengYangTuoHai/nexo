import { expect, open, test } from "nsh/test";

/** Screenshots of the transcript's own turns on the macOS host, for eyeballing the
 * T3 Code `UserTimelineRow` alignment. Run with
 * `nsh test message-ui.test.tsx --target macos --display 2`. */
/* One daemon serves every window a test file opens, so a window starts on the
 * thread the daemon lists first. A test that reads the transcript therefore asks
 * for a thread of its own first: `New thread` is what a person would press, and it
 * is the only way to be sure what follows is this test's turn and not one left
 * behind by the test before it. */
async function launch() {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.wait(900);
  return app;
}

async function launchThread() {
  const app = await launch();
  await app.press("id:sidebar-new-thread");
  await app.wait(600);
  return app;
}

const PROMPT = "List the files in this folder, then stop.";

test("our turn: the bubble, its stamp, and its copy button", async () => {
  const app = await launchThread();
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

test(
  "a steer says so, once per run",
  async () => {
  const app = await launchThread();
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
  },
  120_000,
);

test("the reply: prose on the canvas, and a working row while it runs", async () => {
  const app = await launchThread();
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
  /* Its meta line — copy, then the stamp — belongs to the row and waits for hover.
   * How many rows carry one depends on how many rows Pi wrote for this turn, so
   * what is pinned is that the reply's row added its own: at least the turn's row
   * and this one. */
  expect(app.count("label:Copy message")).toBeGreaterThanOrEqual(2);
  await app.screenshot("shots/msg-8-assistant.png");
  await app.hover(`text:${reply}`);
  await app.wait(400);
  await app.screenshot("shots/msg-9-assistant-hover.png");
});

test(
  "tool calls read as work rows",
  async () => {
  const app = await launchThread();
  const prompt =
    "Run exactly these two shell commands, one after the other: `sleep 6 && ls`, then `pwd`. Then stop.";
  await app.type("id:composer-input", prompt);
  await app.keyboard.press("enter");

  /* While the run is inside a call, its work line shimmers. Pi publishes the row
   * that asked for a call and starts the call in the same breath, so the window is
   * only as long as the tool itself takes — `sleep 6` is what makes it observable. */
  await app.waitFor("id:work:streaming", { timeout: 30000 });
  await app.screenshot("shots/msg-10-work-live.png");

  await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 120000 });
  await app.wait(400);
  /* Each call is a line of its own, named by what it was on — the command, not
   * what it printed. */
  expect(app.shows("text:sleep 6 && ls")).toBe(true);
  expect(app.shows("text:pwd")).toBe(true);
  /* What a tool printed is not a row of the transcript. */
  expect(app.texts().some((text) => text.includes("AGENTS.md"))).toBe(false);
  await app.screenshot("shots/msg-11-work-rows.png");
  },
  120_000,
);

test(
  "what it thinks is a line, while it thinks and afterwards",
  async () => {
    const app = await launchThread();
    await app.type(
      "id:composer-input",
      "Think it through before acting: which one file tells you how many tests this repository has? Read it, then answer with the number.",
    );
    await app.keyboard.press("enter");
    /* While it thinks, the line says what it is thinking about. */
    await app.waitFor("id:thinking-row", { timeout: 60000 });
    await app.screenshot("shots/msg-15-thinking-live.png");

    await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 120000 });
    await app.wait(400);
    /* Afterwards the thought is a row of its own, before what it said. */
    expect(app.shows("text:Thought")).toBe(true);
    const before = new Set(app.texts());
    await app.press("label:Thought >> nth=0");
    await app.wait(400);
    expect(app.texts().some((text) => !before.has(text))).toBe(true);
    await app.screenshot("shots/msg-16-thinking-open.png");
  },
  180_000,
);

test(
  "a call opens to what it printed",
  async () => {
    const app = await launchThread();
    await app.type("id:composer-input", "Run exactly this one shell command, then say nothing at all: `ls`.");
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 120000 });
    await app.wait(400);
    /* Closed, the transcript is the call, not its output. */
    expect(app.texts().some((text) => text.includes("AGENTS.md"))).toBe(false);
    await app.press("label:ls");
    await app.wait(400);
    expect(app.texts().some((text) => text.includes("AGENTS.md"))).toBe(true);
    await app.screenshot("shots/msg-14-call-output.png");
    await app.press("label:ls");
    await app.wait(400);
    expect(app.texts().some((text) => text.includes("AGENTS.md"))).toBe(false);
  },
  120_000,
);

test(
  "a group of calls says what the run did, and opens to them",
  async () => {
    const app = await launchThread();
    await app.type(
      "id:composer-input",
      "Call the shell tool twice in the same step, in parallel: `ls` and `pwd`. Then stop.",
    );
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 120000 });
    await app.wait(400);

    /* More than one call in one message is one line, in T3 Code's words. */
    expect(app.shows("text:Ran 2 commands")).toBe(true);
    await app.screenshot("shots/msg-12-work-group.png");

    await app.press("label:Ran 2 commands");
    await app.wait(300);
    expect(app.shows("text:ls")).toBe(true);
    expect(app.shows("text:pwd")).toBe(true);
    await app.screenshot("shots/msg-13-work-open.png");

    await app.press("label:Ran 2 commands");
    await app.wait(300);
    expect(app.shows("text:pwd")).toBe(false);
  },
  120_000,
);

test("a long prompt folds until asked to show it", async () => {
  const app = await launchThread();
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
