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

/** A draft's Android model picker searches every agent's catalog when a query
 * is typed, labels each result with its agent, and closes on a model pick. */
test("Android draft model picker searches across agents and closes on pick", async () => {
  const app = await open("./support/android-model-picker-probe.tsx", { platform: "android", width: 412, height: 915 });
  await app.waitFor("id:model-picker", { timeout: 15000 });
  await app.waitFor("id:model-row-pi-pi-pi-fast", { timeout: 15000 });
  expect(app.shows("id:model-row-claude-anthropic-claude-sonnet")).toBe(false);

  await app.type("id:model-search", "Claude");
  await app.waitFor("id:model-row-claude-anthropic-claude-sonnet", { timeout: 15000 });
  expect(app.shows("text:Search results")).toBe(true);
  expect(app.shows("text:Claude Code")).toBe(true);
  await maybeShot(app, "shots/android-m3-model-picker-search.png");

  await app.press("id:model-row-claude-anthropic-claude-sonnet");
  await app.waitUntil(() => !app.shows("id:model-picker"), { timeout: 15000 });
  expect(app.shows("id:picked-model")).toBe(true);
  expect(app.shows("text:Claude Sonnet")).toBe(true);
}, 90000);

/** A draft with no model yet can choose DSH's thinking level straight from the
 * list, without sending a first message. Choosing the level picks the route the
 * level belongs to. */
test("Android draft picker offers DSH thinking levels before a model is picked", async () => {
  const app = await open("./support/android-model-picker-probe.tsx", { platform: "android", width: 412, height: 915 });
  await app.waitFor("id:model-picker", { timeout: 15000 });
  await app.press("id:model-source-dsh");
  await app.waitFor("id:model-row-dsh-magpie-flash", { timeout: 15000 });
  await app.waitFor("id:thinking-level-high", { timeout: 15000 });
  expect(app.shows("text:Available after the first message")).toBe(false);
  expect(app.shows("text:Low")).toBe(true);
  expect(app.shows("text:Max")).toBe(true);

  await app.press("id:thinking-level-high");
  await app.waitFor("text:DeepSeek Flash", { timeout: 15000 });
  expect(app.shows("id:picked-model")).toBe(true);
  expect(app.shows("text:high")).toBe(true);
}, 90000);

/** Android's permission page uses the shared M3 permission list, opens at the
 * medium detent, and closes the picker after a pick. */
test("Android draft model picker permission page selects and closes", async () => {
  const app = await open("./support/android-model-picker-probe.tsx", { platform: "android", width: 412, height: 915 });
  await app.waitFor("id:model-picker", { timeout: 15000 });
  await app.waitFor("id:picker-permissions", { timeout: 15000 });
  await app.press("id:picker-permissions");
  await app.waitFor("id:permissions-list", { timeout: 15000 });
  await app.waitFor("id:permission-option-supervised", { timeout: 15000 });
  expect(app.shows("id:permission-option-autoAcceptEdits")).toBe(true);
  expect(app.shows("id:permission-option-fullAccess")).toBe(true);
  await maybeShot(app, "shots/android-m3-permissions-subpage.png");

  await app.press("id:permission-option-supervised");
  await app.waitUntil(() => !app.shows("id:model-picker"), { timeout: 15000 });
  expect(app.texts()).toContain("supervised");
}, 90000);

/** The composer's Android permission entry draws the same M3 list as the model
 * picker and closes its sheet after a pick. */
test("Android composer permission menu uses the M3 list and closes on pick", async () => {
  const app = await open("./support/android-thread-probe.tsx", { platform: "android", width: 412, height: 915 });
  await app.waitFor("id:permissions-control", { timeout: 15000 });
  await app.press("id:permissions-control");
  await app.waitFor("id:permissions-menu", { timeout: 15000 });
  await app.waitFor("id:permission-option-default", { timeout: 15000 });
  expect(app.shows("id:permission-option-acceptEdits")).toBe(true);
  expect(app.shows("text:Auto-approve file edits.")).toBe(true);
  await app.press("id:permission-option-default");
  await app.waitUntil(() => !app.shows("id:permissions-menu"), { timeout: 15000 });
}, 90000);
