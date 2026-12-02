import { expect, open, test } from "nsh/test";
import { openLocalDraft, startLocalTestThread } from "./support/test-new-thread";

type AccessibilityNode = NonNullable<ReturnType<Awaited<ReturnType<typeof open>>["accessibility"]>>;

/** The first accessible view whose name contains `name` and whose expanded state
 * this UI set, so a text child cannot stand in for its disclosure. */
function disclosure(app: Awaited<ReturnType<typeof open>>, name: string): AccessibilityNode | null {
  const visit = (node: AccessibilityNode): AccessibilityNode | null => {
    if (node.name.includes(name) && node.expanded !== undefined && node.expanded !== null) return node;
    for (const child of node.children) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  const root = app.accessibility();
  return root === null ? null : visit(root);
}

async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await startLocalTestThread(app, "button");
  return app;
}

test("assistant prose streams on the canvas and keeps its closing actions", async () => {
  const app = await launch();
  const prompt = "stream one short sentence about this folder, then stop.";
  await app.type("id:composer-input", prompt);
  await app.press("id:composer-send");

  await app.waitFor("id:working-row", { timeout: 15000 });
  await app.waitFor("id:assistant-text-streaming", { timeout: 30000 });
  await app.waitFor("id:assistant-streaming-caret", { timeout: 15000 });
  await app.screenshot("shots/assistant-1-streaming.png");
  await app.wait(300);
  await app.screenshot("shots/assistant-1b-streaming-pulse.png");

  await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 60000 });
  await app.waitFor("id:working-row", { state: "gone", timeout: 15000 });
  expect(app.shows("id:assistant-text-streaming")).toBe(false);
  expect(app.shows("id:assistant-streaming-caret")).toBe(false);
  expect(app.shows("text:Streamed reply")).toBe(true);
  expect(app.count("text:10 tok/s")).toBeGreaterThanOrEqual(2);
  await app.screenshot("shots/assistant-2-settled.png");

  await app.hover("text:Streamed reply");
  await app.wait(300);
  expect(app.shows("label:Copy reply")).toBe(true);
  await app.screenshot("shots/assistant-3-hover.png");
}, 120_000);

test("completed prose and admitted steering follow the DSH transcript", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 900, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await openLocalDraft(app);
  const prompt = "interleave this turn";
  await app.type("id:composer-input", prompt);
  await app.press("id:composer-send");
  await app.waitFor("text:Files listed.", { timeout: 30000 });
  await app.waitFor("id:working-row", { state: "gone" });
  expect(app.shows("text:Checking the files.")).toBe(false);
  expect(app.shows("label:Think")).toBe(false);
  expect(app.shows("label:Bash")).toBe(false);
  await app.screenshot("shots/dsh-prose-folded.png");
  await app.press("text:Completed in");
  await app.waitFor("text:Checking the files.");
  expect(app.shows("label:Think")).toBe(true);
  expect(app.shows("label:Bash")).toBe(true);
  expect(app.shows("text:Files listed.")).toBe(true);
  await app.screenshot("shots/dsh-prose-expanded.png");
  await app.press("text:Completed in");
  await app.waitFor("text:Checking the files.", { state: "gone" });
  expect(app.shows("text:Files listed.")).toBe(true);

  await app.type("id:composer-input", "interleave with steering");
  await app.press("id:composer-send");
  await app.waitFor("label:Bash", { timeout: 15000 });
  await app.type("id:composer-input", "Count the entries too.");
  await app.keyboard.press("enter");
  await app.waitFor("id:turn-steer-marker");
  expect(app.shows("id:working-row")).toBe(true);
  await app.screenshot("shots/dsh-steer-pending.png");
  await app.waitFor("text:Counting the entries.", { timeout: 15000 });
  await app.waitFor("id:working-row", { state: "gone" });
  expect(app.count("label:Bash")).toBe(2);
  await app.hover("text:Counting the entries.");
  await app.wait(250);
  expect(app.shows("label:Copy reply")).toBe(true);
  await app.screenshot("shots/dsh-steer-completed.png");

  await app.waitFor(`id:thread-sidebar >> text:${prompt}`, { timeout: 15000 });
  await app.rightClick(`id:thread-sidebar >> text:${prompt}`);
  await app.chooseMenuItem("Delete");
  await app.press("id:delete-thread-delete");
  await app.waitFor(`id:thread-sidebar >> text:${prompt}`, { state: "gone" });
}, 90_000);

test("consecutive command steps share one collapsed group", async () => {
  const app = await open("../App.tsx", {
    platform: "macos", width: 1280, height: 900, network: "live", storage: { theme_appearance: "dark" },
  });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await openLocalDraft(app);
  const prompt = "inspect the workspace cache";
  const summary = "label:Ran 6 commands";
  const answer = "text:Using the workspace cache.";
  await app.type("id:composer-input", prompt);
  await app.press("id:composer-send");
  try {
    await app.waitFor(answer, { timeout: 30000 });
    expect(app.shows("id:working-row")).toBe(true);
    expect(app.count(summary)).toBe(1);
    expect(app.count("label:Think")).toBe(0);
    expect(app.count("label:Bash")).toBe(0);
    await app.screenshot("shots/command-group-running.png");
    await app.waitFor("id:working-row", { state: "gone", timeout: 15000 });
    expect(app.shows(summary)).toBe(false);
    expect(app.shows(answer)).toBe(true);
    await app.screenshot("shots/command-group-turn-folded.png");

    await app.press("text:Completed in");
    await app.waitFor(summary);
    expect(app.count("label:Bash")).toBe(0);
    await app.press(summary);
    expect(app.count("label:Bash")).toBe(6);
    expect(app.count("label:Think")).toBe(5);
    await app.screenshot("shots/command-group-expanded.png");
    await app.press(summary);
    expect(app.count("label:Bash")).toBe(0);
    expect(app.shows(answer)).toBe(true);
  } finally {
    const thread = `id:thread-sidebar >> text:${prompt}`;
    await app.waitFor("id:working-row", { state: "gone", timeout: 15000 });
    await app.waitFor(thread, { timeout: 15000 });
    await app.rightClick(thread);
    await app.chooseMenuItem("Delete");
    await app.press("id:delete-thread-delete");
    await app.waitFor(thread, { state: "gone" });
  }
}, 90_000);

test("thinking and a tool call fold behind the completed turn", async () => {
  const app = await launch();
  await app.type("id:composer-input", "interleave this turn");
  await app.press("id:composer-send");

  await app.waitFor("id:composer-stop", { timeout: 15000 });
  await app.waitFor("text:Checking the files.", { timeout: 15000 });
  await app.screenshot("shots/assistant-4-process-live.png");

  await app.waitUntil(() => app.shows("id:composer-send"), { timeout: 60000 });
  await app.waitFor("id:working-row", { state: "gone", timeout: 15000 });
  await app.wait(400);
  expect(app.shows("text:Files listed.")).toBe(true);
  expect(app.shows("text:Completed in")).toBe(true);
  expect(disclosure(app, "Completed in")?.expanded).toBe(false);
  await app.screenshot("shots/assistant-5-folded.png");

  await app.press("text:Completed in");
  await app.wait(300);
  expect(disclosure(app, "Completed in")?.expanded).toBe(true);
  await app.screenshot("shots/assistant-6-fold-open.png");

  expect(disclosure(app, "Think")?.expanded).toBe(false);
  await app.press("label:Think");
  await app.wait(300);
  expect(disclosure(app, "Think")?.expanded).toBe(true);
  await app.screenshot("shots/assistant-7-think-open.png");

  expect(disclosure(app, "Bash")?.expanded).toBe(false);
  await app.press("label:Bash");
  await app.wait(300);
  expect(disclosure(app, "Bash")?.expanded).toBe(true);
  expect(app.texts().some((text) => text.includes("AGENTS.md"))).toBe(true);
  await app.screenshot("shots/assistant-8-tool-open.png");
}, 120_000);
