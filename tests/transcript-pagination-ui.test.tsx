import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

const THREAD = "qa-main";
const LATEST = "text:Latest message 450";
const OLDEST = "text:History message 001";

async function checkTranscript(app: App, platform: "macos" | "ios") {
  await app.waitFor(LATEST, { timeout: 20000 });
  expect(app.shows("id:load-older-messages")).toBe(false);
  expect(app.shows("text:Transcript review")).toBe(true);
  expect(app.shows("id:turn-file-0")).toBe(true);
  expect(app.shows("id:turn-image-1")).toBe(true);
  expect(app.shows("id:turn-file-2")).toBe(true);
  expect(app.shows("text:Show full message")).toBe(true);
  await app.screenshot(`shots/message-flow-${platform}-collapsed.png`);
  await app.press("text:Show full message");
  await app.waitFor("text:End of the long prompt.");
  await app.screenshot(`shots/message-flow-${platform}-expanded.png`);
  await app.press("text:Show less");

  /* Expand the completed turn so its history rows are in the list, then scroll
   * toward the start to request each older page. A prepended page that changes
   * the turn's first row folds the turn again; reopen it and keep scrolling. */
  await app.press("text:Completed in");
  for (let attempt = 0; attempt < 16 && !app.shows(OLDEST); attempt += 1) {
    const history = app.texts().filter((text) => /^History message \d+$/.test(text));
    if (history.length <= 2) await app.press("text:Completed in");
    await app.scroll("id:transcript", -4000);
    await app.wait(200);
  }
  await app.waitFor(OLDEST, { timeout: 15000 });
  expect(app.shows(LATEST)).toBe(false);
  await app.screenshot(`shots/message-flow-${platform}-older.png`);
}

test("desktop transcript loads history while keeping the latest answer in view", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1100, height: 820, network: "live" });
  /* A launch opens on the draft lane, so the fixture's thread is taken from the
   * sidebar the way a person takes it, not handed over by the window. */
  await app.waitFor(`id:sidebar-thread-${THREAD}`, { timeout: 20000 });
  await app.press(`id:sidebar-thread-${THREAD}`);
  await checkTranscript(app, "macos");
}, 120_000);

test("phone transcript shows the saved conversation and loads earlier messages", async () => {
  const setup = await open("./support/phone-transcript-fixture.tsx", { platform: "ios" });
  await setup.press("text:Save fixture machine");
  await setup.waitUntil(() => setup.shows("text:Saved") || setup.shows("text:Already saved"));
  const createdMachine = setup.shows("text:Saved");
  try {
    const app = await open("../App.tsx", { platform: "ios", network: "live" });
    await app.waitFor("id:thread-search", { timeout: 20000 });
    await app.waitFor("text:Recovery QA", { timeout: 40000 });
    await app.press("text:Recovery QA");
    await checkTranscript(app, "ios");
  } finally {
    if (createdMachine) {
      const cleanup = await open("./support/phone-transcript-fixture.tsx", { platform: "ios" });
      await cleanup.press("text:Remove fixture machine");
      await cleanup.waitFor("text:Removed");
    }
  }
}, 180_000);
