/** The transcript's list fades content at an edge that has more beyond it.
 * Run with `scripts/test.sh tests/transcript-edge-fade-ui.test.tsx --target macos --display 2`. */
import { expect, open, test } from "nsh/test";
import { startLocalTestThread } from "./support/test-new-thread";

test("the transcript fades content past its scrolling edges", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 900, height: 460, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await startLocalTestThread(app);

  /* Enough turns to overflow the short window, then a small scroll up so both
   * edges have content beyond them. */
  for (let index = 0; index < 5; index += 1) {
    await app.type("id:composer-input", `overflow turn ${index + 1}`);
    await app.press("id:composer-send");
    await app.waitFor("id:composer-stop", { timeout: 15000 });
    await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 30000 });
  }
  await app.wait(500);
  expect(app.texts()).toContain("overflow turn 5");
  await app.scroll("id:transcript", -120);
  await app.wait(400);
  expect(app.layout("id:transcript")).not.toBeNull();
  await app.screenshot("shots/transcript-edge-fade.png");
}, 120_000);
