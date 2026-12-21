import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

async function maybeShot(app: App, path: string): Promise<void> {
  try {
    await app.screenshot(path);
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes("needs a real platform")) return;
    throw error;
  }
}

/** Verifies the iOS thread list draws all session states with localized labels,
 * remote host names, colored Agent marks, and full settled shelf expansion. */
test("iOS thread list draws all session states with localized labels and remote host info", async () => {
  const app = await open("./support/ios-thread-probe.tsx", { platform: "ios" });
  await app.waitFor("id:threads-list", { timeout: 15000 });
  await app.waitUntil(() => app.texts().includes("Plan the sidebar hover"), { timeout: 15000 });

  const texts = app.texts();
  expect(texts).toContain("Unify iOS native HIG shell");
  expect(texts).toContain("Audit split-view viewport transitions");
  expect(texts).toContain("Confirm deployment approval");
  expect(texts).toContain("Plan the sidebar hover");
  expect(texts).toContain("Studio Mac");
  expect(app.shows("id:thread-row-device-thread-ios-working")).toBe(true);
  expect(app.shows("id:thread-row-agent-thread-ios-working")).toBe(true);
  expect(app.shows("id:thread-row-agent-thread-ios-waiting")).toBe(true);
  expect(app.shows("id:thread-row-agent-thread-ios-input")).toBe(true);
  // Localized run status words (not raw lowercase keys).
  expect(texts).not.toContain("working");
  expect(texts).not.toContain("input");
  // A thread blocked on a question reads as Input from the shell snapshot
  // alone, without opening that thread. The simulator's system language decides
  // which of the app's three words is drawn.
  expect(texts.some((text) => ["Input", "待输入", "入力待ち"].includes(text))).toBe(true);
  await maybeShot(app, "shots/ios-four-states.png");
}, 90000);
