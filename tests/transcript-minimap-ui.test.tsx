/** The transcript minimap's hover preview and turn navigation: the probe covers
 * the rail, preview and selection in both appearances; the app test checks the
 * real transcript's rail reaches an earlier turn. */
import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

test("the minimap previews the hovered turn in light and dark and selects it", async () => {
  for (const appearance of ["light", "dark"] as const) {
    const app = await open("./support/transcript-minimap-probe.tsx", {
      platform: "macos",
      width: 1000,
      height: 520,
      colorScheme: appearance,
    });
    await app.waitFor("id:timeline-minimap-rail");
    expect(app.shows("id:timeline-minimap-mark-0")).toBe(true);
    expect(app.shows("id:timeline-minimap-mark-2")).toBe(true);

    await app.hover("id:timeline-minimap-rail");
    await app.waitFor("id:timeline-minimap-preview");
    expect(app.shows("id:timeline-minimap-preview >> text:Second prompt about the minimap preview")).toBe(true);
    expect(app.shows("id:timeline-minimap-preview >> text:The second answer explains what changed in the rail.")).toBe(true);
    await app.wait(250);
    await app.screenshot(`shots/transcript-minimap-${appearance}.png`);

    await app.press("id:timeline-minimap-rail", { position: { x: 10, y: 1 } });
    await app.waitFor("text:m1");
    app.dispose();
  }
});

type App = Awaited<ReturnType<typeof open>>;

const PROMPTS = [
  "First minimap prompt",
  "Second minimap prompt",
  "Third minimap prompt",
  "Fourth minimap prompt",
  "Fifth minimap prompt",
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

test("the transcript minimap previews and jumps to an earlier turn", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 640, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await openLocalDraft(app);
  for (const prompt of PROMPTS) await sendAndSettle(app, prompt);

  await app.waitFor("id:timeline-minimap-rail", { timeout: 15000 });
  expect(app.shows("id:timeline-minimap-mark-0")).toBe(true);
  expect(inTranscriptView(app, "id:transcript >> text:First minimap prompt")).toBe(false);

  await app.hover("id:timeline-minimap-rail");
  await app.waitFor("id:timeline-minimap-preview");
  expect(app.shows("id:timeline-minimap-preview >> text:Third minimap prompt")).toBe(true);
  await app.wait(300);
  await app.screenshot("shots/transcript-minimap-app.png");

  await app.press("id:timeline-minimap-rail", { position: { x: 10, y: 1 } });
  await app.waitUntil(
    () => inTranscriptView(app, "id:transcript >> text:First minimap prompt"),
    { timeout: 15000 },
  );

  await app.rightClick("id:thread-sidebar >> text:First minimap prompt");
  await app.chooseMenuItem("Delete");
  await app.waitFor("id:delete-thread-dialog");
  await app.press("id:delete-thread-delete");
  await app.waitFor("id:delete-thread-dialog", { state: "gone", timeout: 15000 });
}, 120_000);
