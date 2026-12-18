import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

/** Sending a prompt brings the transcript to its end: a reader scrolled up to an
 * older message still sees the row they just sent.
 *
 * Run with `scripts/test.sh tests/transcript-follow-end-ui.test.tsx --filter "sending jumps" --target macos`. */

type App = Awaited<ReturnType<typeof open>>;

const PROMPTS = [
  "First follow-end prompt",
  "Second follow-end prompt",
  "Third follow-end prompt",
  "Fourth follow-end prompt",
  "Fifth follow-end prompt",
];

function inTranscriptView(app: App, selector: string): boolean {
  const viewport = app.layout("id:transcript");
  const row = app.layout(selector);
  if (viewport === null || row === null || row.hidden || row.clipped) return false;
  return row.y >= viewport.y && row.y + row.height <= viewport.y + viewport.height;
}

async function sendAndSettle(app: App, prompt: string): Promise<void> {
  await app.type("id:composer-input", prompt);
  await app.submit("id:composer-input");
  await app.waitFor(`id:transcript >> text:${prompt}`, { timeout: 20000 });
  await app.waitFor("id:composer-stop", { timeout: 20000 });
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 20000 });
}

test("sending jumps the transcript to its end", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1100, height: 640, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await openLocalDraft(app);
  for (const prompt of PROMPTS) await sendAndSettle(app, prompt);

  /* Scroll away from the end until the latest prompt is out of view. */
  await app.scroll("id:transcript", -4000);
  await app.wait(400);
  const latestSelector = `id:transcript >> text:${PROMPTS[PROMPTS.length - 1]}`;
  expect(inTranscriptView(app, latestSelector)).toBe(false);
  await app.screenshot("shots/transcript-follow-end-before.png");

  await app.type("id:composer-input", "Sent from the top of history");
  await app.submit("id:composer-input");
  await app.waitUntil(
    () => inTranscriptView(app, "id:transcript >> text:Sent from the top of history"),
    { timeout: 20000 },
  );
  await app.screenshot("shots/transcript-follow-end-after.png");

  await app.waitFor("id:composer-stop", { timeout: 20000 });
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 20000 });
  await app.waitFor(`id:thread-sidebar >> text:${PROMPTS[0]}`, { timeout: 15000 });
  await app.rightClick(`id:thread-sidebar >> text:${PROMPTS[0]}`);
  await app.chooseMenuItem("Delete");
  await app.waitFor("id:delete-thread-dialog");
  await app.press("id:delete-thread-delete");
  await app.waitFor("id:delete-thread-dialog", { state: "gone", timeout: 15000 });
}, 120_000);
