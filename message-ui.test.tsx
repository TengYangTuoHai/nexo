import { expect, open, test } from "nsh/test";
import { startLocalTestThread } from "./spike/test-new-thread";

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

async function launchThread(submit: "enter" | "button" = "enter") {
  const app = await launch();
  await startLocalTestThread(app, submit);
  await app.wait(600);
  return app;
}

const PROMPT = "List the files in this folder, then stop.";

test("our turn: the bubble, its stamp, and its copy button", async () => {
  const app = await launchThread();
  await app.type("id:composer-input", PROMPT);
  await app.keyboard.press("enter");
  /* The sidebar lists older threads under the same title, so the transcript is
   * where the bubble is looked for. */
  await app.waitFor(`id:transcript >> text:${PROMPT}`, { timeout: 15000 });

  /* The stamp and the copy button are on screen but transparent until the row is
   * under the pointer, as T3 Code's `ACTIONS_REVEAL_CLASS_NAME` has them. */
  expect(app.shows("label:Copy message")).toBe(true);
  await app.screenshot("shots/msg-1-turn.png");
  await app.hover(`id:transcript >> text:${PROMPT}`);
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
  /* The bubble reads the prompt as Markdown, so the code span's backticks are
   * syntax and not on the screen; the row is found by what it shows. */
  const firstShown = "Run exactly this one shell command, then say nothing at all: sleep 8.";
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
  await app.hover(`id:transcript >> text:${firstShown}`);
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
  /* Pi's clock and count put the response's rate in the same hover meta line. */
  expect(app.shows("text:10 tok/s")).toBe(true);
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
        !text.startsWith("Think"),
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
}, 120_000);

test(
  "tool calls join a step-process group that titles itself live",
  async () => {
  const app = await launchThread();
  /* The commands are named in prose, not in backticks: the bubble shows a
   * backticked command as its own code span, and this test counts those spans
   * to tell the call rows apart from the prompt. */
  const prompt = "Run exactly these two shell commands, one after the other: sleep 6 && ls, then pwd. Then stop.";
  await app.type("id:composer-input", prompt);
  await app.keyboard.press("enter");

  /* The call joins the group the moment the run enters it; the group stays
   * folded while it runs, so what is on screen is its header — the live title
   * with the call's own summary after it (DeepSeek Harness's live line). */
  await app.waitUntil(
    () => app.texts().some((text) => text.startsWith("Running commands · sleep 6 && ls")),
    { timeout: 30000 },
  );
  /* The call's own row is behind the fold, not on screen with it. */
  expect(app.count("text:Bash")).toBe(0);
  await app.screenshot("shots/msg-10-work-live.png");

  await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 120000 });
  await app.wait(400);
  /* The turn closed: its groups fold behind a row that says how long it took.
   * Like T3 Code, that fold starts closed, so the group headers and their rows
   * stay hidden until the reader opens it. */
  expect(app.shows("text:Completed in")).toBe(true);
  expect(app.shows("text:Ran commands")).toBe(false);
  /* The call's summary line is gone with the rows; what a tool printed is not
   * a row of the transcript either. */
  expect(app.count("text:sleep 6 && ls")).toBe(0);
  expect(app.texts().some((text) => text.includes("AGENTS.md"))).toBe(false);
  await app.screenshot("shots/msg-11-work-rows.png");

  await app.press("text:Completed in");
  await app.wait(300);
  expect(app.shows("text:Ran commands")).toBe(true);
  await app.screenshot("shots/msg-11b-fold-open.png");

  await app.press("text:Ran commands");
  await app.wait(300);
  expect(app.count("text:sleep 6 && ls")).toBe(1);
  expect(app.count("text:pwd")).toBe(1);
  await app.screenshot("shots/msg-11c-rows-open.png");
  },
  120_000,
);

test(
  "the work between two replies stays on screen while the turn runs",
  async () => {
    const app = await launchThread("button");
    /* The scripted Pi settles one step with prose and a call, waits, then writes
     * the answer. The settled step has no live row of its own, so its group is on
     * screen only if the open turn keeps it there. */
    await app.type("id:composer-input", "interleave this turn");
    await app.press("id:composer-send");
    await app.waitFor("id:composer-stop", { timeout: 15000 });
    await app.waitFor("text:Checking the files.", { timeout: 15000 });
    await app.waitFor("text:Ran commands", { timeout: 15000 });
    expect(app.shows("id:composer-stop")).toBe(true);
    await app.screenshot("shots/msg-17-mid-run-parts.png");

    await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 60000 });
    await app.wait(400);
    expect(app.shows("text:Files listed.")).toBe(true);
    await app.screenshot("shots/msg-18-settled-parts.png");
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
    /* The run is live (the composer shows its stop button). This model keeps
     * its reasoning to itself until the message lands, so the live state here
     * is the working row; the screenshot records it. */
    await app.waitFor("id:composer-stop", { timeout: 30000 });
    await app.wait(6000);
    await app.screenshot("shots/msg-15-thinking-live.png");

    /* This prompt sends the model on a real hunt through the repo, and a strong
     * model can stay hunting for minutes; the wait covers the whole run. */
    await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 300000 });
    await app.wait(400);
    /* Afterwards the turn is folded, as every closed turn is. Opening it shows
     * the group; a group that only thought is titled by its thought, and is
     * named "Think" as a whole, so its header is what opens it. */
    await app.press("text:Completed in");
    await app.wait(400);
    await app.press("label:Think");
    await app.wait(400);
    expect(app.shows("text:Think")).toBe(true);
    await app.screenshot("shots/msg-15b-thinking-fold.png");
    /* The row inside shows the word the header does not: pressing it opens the
     * whole thought under it. */
    const before = new Set(app.texts());
    await app.press("text:Think");
    await app.wait(400);
    expect(app.texts().some((text) => !before.has(text))).toBe(true);
    await app.screenshot("shots/msg-16-thinking-open.png");
  },
  420_000,
);

test(
  "a call opens to what it printed",
  async () => {
    const app = await launchThread();
    await app.type("id:composer-input", "Run exactly this one shell command, then say nothing at all: `ls`.");
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 120000 });
    await app.wait(400);
    /* Closed, the transcript is the fold, not the group header, the call's
     * rows, or its output. */
    expect(app.texts().some((text) => text.includes("AGENTS.md"))).toBe(false);
    await app.press("text:Completed in");
    await app.wait(300);
    await app.press("text:Ran commands");
    await app.wait(300);
    /* The row opens to the terminal card: the command over a `$`, and what it
     * printed under it. */
    await app.press("text:Bash >> nth=0");
    await app.wait(400);
    expect(app.texts().some((text) => text.includes("AGENTS.md"))).toBe(true);
    await app.screenshot("shots/msg-14-call-output.png");
    await app.press("text:Bash >> nth=0");
    await app.wait(400);
    expect(app.texts().some((text) => text.includes("AGENTS.md"))).toBe(false);
  },
  120_000,
);

test(
  "a closed turn folds its groups; opening them shows one row per call",
  async () => {
    const app = await launchThread();
    await app.type(
      "id:composer-input",
      "Call the shell tool twice in the same step, in parallel: `ls` and `pwd`. Then stop.",
    );
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 120000 });
    await app.wait(400);

    /* One turn, two calls: one closed fold row over the turn, and one group that
     * appears when the fold is opened. */
    expect(app.count("text:Completed in")).toBe(1);
    expect(app.shows("text:Ran commands")).toBe(false);
    await app.screenshot("shots/msg-12-work-group.png");

    /* Opening the fold puts the group in the list; closing it takes the group
     * back out. */
    await app.press("text:Completed in");
    await app.wait(300);
    expect(app.shows("text:Ran commands")).toBe(true);
    await app.press("text:Completed in");
    await app.wait(300);
    expect(app.shows("text:Ran commands")).toBe(false);
    await app.press("text:Completed in");
    await app.wait(300);
    expect(app.shows("text:Ran commands")).toBe(true);

    await app.press("text:Ran commands");
    await app.wait(300);
    /* Each call is a row of its own, with the tool's title at its head. */
    expect(app.count("text:Bash")).toBe(2);
    await app.screenshot("shots/msg-13-work-open.png");

    await app.press("text:Ran commands");
    await app.wait(300);
    expect(app.count("text:Bash")).toBe(0);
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
