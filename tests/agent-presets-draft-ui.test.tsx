/** A harness draft's work modes are the host's roster, not a side effect of the
 * cached model catalog. Reopening the picker must ask for them again, and a
 * picker opened on a Pi draft must get them when a harness model is picked.
 *
 *   scripts/test.sh tests/agent-presets-draft-ui.test.tsx --target macos --display 2
 */
import { expect, open, test } from "nsh/test";
import { openLocalDraft } from "./support/test-new-thread";

test("a DSH draft asks for its work modes when the picker opens and after a harness pick", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
  });
  await app.waitFor("id:composer-input");
  await app.waitFor("id:sidebar-new-thread", { timeout: 90_000 });
  await app.waitUntil(() => app.enabled("id:sidebar-new-thread"), { timeout: 60_000 });
  await openLocalDraft(app);

  /* The picker opens on the Pi draft, before a harness roster is needed. */
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.press("id:model-source-dsh");
  await app.waitFor("text:Fixture Model", { timeout: 30_000 });
  await app.keyboard.press("enter");

  /* Picking the harness model is what gives this draft a work mode: its roster
   * is asked for then, while the picker is still open. */
  await app.waitFor("id:picker-agent-preset", { timeout: 15_000 });
  await app.press("id:picker-agent-preset");
  await app.waitFor("id:agent-preset-option-standard", { timeout: 15_000 });
  expect(app.texts()).toContain("Standard");

  /* Close the roster and the picker, then open the DSH draft's picker again. It
   * clears the footer while it asks; the cached model catalog must not swallow
   * that ask. */
  await app.press("id:picker-agent-preset");
  await app.waitFor("id:agent-presets-menu", { state: "gone", timeout: 15_000 });
  if (app.shows("id:model-picker")) await app.keyboard.press("escape");
  await app.waitFor("id:model-picker", { state: "gone", timeout: 15_000 });

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("id:picker-agent-preset", { timeout: 15_000 });
  await app.press("id:picker-agent-preset");
  await app.waitFor("id:agent-preset-option-standard", { timeout: 15_000 });
  expect(app.texts()).toContain("Standard");
}, 180_000);
