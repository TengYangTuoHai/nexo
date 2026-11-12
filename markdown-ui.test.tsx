/** The message flow's Markdown, on the macOS host. Run with
 * `nsh test markdown-ui.test.tsx --target macos --display 2`. */
import { expect, open, test } from "nsh/test";

/* One daemon serves every window a test file opens, so a window starts on the
 * thread the daemon lists first. Each test takes a thread of its own through
 * `New thread` and hands it back when it is done: what it wrote is a test
 * artifact, not a session. */
async function launchThread() {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.wait(900);
  await app.press("id:sidebar-new-thread");
  await app.wait(600);
  if (app.shows("id:sidebar-new-thread-dialog")) {
    await app.press("id:sidebar-new-thread-dialog >> text:nexo-nsh");
    await app.wait(600);
  }
  return app;
}

/* What a test here writes stays in the daemon after its window closes. Hand it
 * back when the run is over — the rows live there, so only its `threads.delete`
 * really takes them away:

 * ```text
 * nsh test spike/daemon-cleanup.test.tsx
 * ```
 */

/** Put `text` in the composer as one block. Typing it would not do: the editor
 * submits on Enter, so a multi-line prompt would go out a line at a time. */
async function setDraft(app: Awaited<ReturnType<typeof launchThread>>, text: string) {
  await app.paste("id:composer-input", { text });
  await app.wait(200);
}

const MARKDOWN = [
  "## Two ways to check this",
  "",
  "- run the `npm test` command",
  "- read the **release notes** first",
  "",
  "```sh",
  "ls -la",
  "```",
].join("\n");

test("our turn reads as markdown", async () => {
  const app = await launchThread();
  await setDraft(app, MARKDOWN);
  await app.keyboard.press("enter");
  await app.waitFor("id:transcript >> text:Two ways to check this", { timeout: 15000 });
  await app.wait(400);

  /* T3 Code's `.chat-markdown h2`: 18pt at 600 weight in the full foreground, a
   * block of its own — the line after it is not part of it. */
  const heading = app.spanStyle("id:transcript >> text:Two ways to check this >> nth=0");
  expect(heading.fontSize).toBe(18);
  expect(heading.fontWeight).toBe(600);
  expect(heading.color).toBe("#f5f5f5ff");

  /* Inline code is the smaller monospace span on a tinted box; the prose stays
   * 14pt; strong text is bolder than the sentence around it. */
  const code = app.spanStyle("id:transcript >> text:npm test");
  expect(code.fontSize).toBeGreaterThanOrEqual(11.89);
  expect(code.fontSize).toBeLessThanOrEqual(11.91);
  expect(code.backgroundColor).toBe("#f5f5f51a");
  expect(app.spanStyle("id:transcript >> text:release notes").fontWeight).toBe(700);
  expect(app.spanStyle("id:transcript >> text:run the npm test command").fontSize).toBe(14);

  /* A list carries its own markers, and a fence becomes a block of code rather
   * than a paragraph of prose. */
  expect(app.count("id:transcript >> text:•")).toBe(2);
  expect(app.shows("id:transcript >> text:ls -la")).toBe(true);
  await app.screenshot("shots/md-1-prompt.png");
}, 120_000);

test("the reply reads as markdown", async () => {
  const app = await launchThread();
  const before = new Set(app.texts());
  const prompt = [
    "Answer in Markdown, and add nothing else:",
    "",
    "- a level-two heading whose text is Reading list",
    "- a bullet list of exactly two items",
    "- one sentence with the word green in bold",
  ].join("\n");
  await setDraft(app, prompt);
  await app.keyboard.press("enter");
  await app.waitFor("id:composer-stop", { timeout: 15000 });
  await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 120000 });
  await app.wait(500);

  /* The reply is read the way our own turn is: its prose sits at the
   * transcript's 14pt, and the markup it was written with is not on the screen.
   * Which blocks the model chose is its own, so the screenshot is the record of
   * the shapes and these checks only pin the body and the missing syntax. */
  const reply = app
    .texts()
    .filter(
      (text) =>
        !before.has(text) &&
        !text.startsWith("Working") &&
        !text.startsWith("Running") &&
        !text.startsWith("Completed") &&
        !text.startsWith("Analysis") &&
        !text.startsWith("Answer in Markdown"),
    )
    .sort((a, b) => b.length - a.length)[0];
  expect(reply).toBeTruthy();
  expect(app.spanStyle(`id:transcript >> text:${reply} >> nth=0`).fontSize).toBe(14);
  expect(reply.includes("**")).toBe(false);
  expect(reply.includes("## ")).toBe(false);
  await app.screenshot("shots/md-2-reply.png");
}, 180_000);

test("a long prompt folds at its eighth line", async () => {
  const app = await launchThread();
  const lines = Array.from(
    { length: 12 },
    (_, index) => `line ${index + 1} of a prompt long enough that it folds`,
  );
  await setDraft(app, lines.join("\n"));
  await app.keyboard.press("enter");
  /* The bubble holds the prompt as one text: its lines arrive together, so the
   * fold is read from that text rather than from a selector per line. */
  const body = () =>
    app.texts().find((text) => text.startsWith("line 1 of a prompt long enough that it folds"));
  await app.waitUntil(() => body() !== undefined, { timeout: 15000 });
  await app.wait(400);

  /* The fold cuts the text, not a box around it: what a reader sees is the
   * eight lines T3 Code's `max-h-44` was sized for, and the rest waits behind
   * `Show full message`. */
  expect(body()).toContain("line 8 of a prompt");
  expect(body()).not.toContain("line 9 of a prompt");
  expect(app.shows("text:Show full message")).toBe(true);
  await app.screenshot("shots/md-3-fold.png");

  await app.press("text:Show full message");
  await app.waitUntil(() => (body() ?? "").includes("line 12 of a prompt"), { timeout: 10000 });
  expect(app.shows("text:Show less")).toBe(true);
  await app.screenshot("shots/md-4-expanded.png");
}, 120_000);
