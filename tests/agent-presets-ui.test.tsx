import { expect, open, test } from "nsh/test";
import {
  availableAgentPresets,
  defaultAgentPreset,
  noteAgentPresets,
  presetLabel,
  selectedAgentPreset,
} from "../src/agentPresets";

/** The work mode a harness session is composed from: its roster and the fold that
 * reads it, then the control the model picker's footer draws. */

test("the host's roster is what the selector draws, default and all", () => {
  noteAgentPresets({
    presets: [
      { id: "standard", name: "standard", isDefault: true },
      { id: "ptc", name: "ptc", description: "Tools as run_code programs" },
      { id: "broken-one", name: "Broken", broken: "no runtime" },
      "not a preset",
    ],
    selected: "ptc",
  });
  expect(availableAgentPresets().map((preset) => preset.id)).toEqual([
    "standard",
    "ptc",
    "broken-one",
  ]);
  expect(defaultAgentPreset()).toBe("standard");
  expect(selectedAgentPreset()).toBe("ptc");
  /* The host names its own presets; this profile repeats the id, so the window's
   * word for it is what a person reads. */
  expect(presetLabel("ptc")).toBe("PTC");
  expect(presetLabel("broken-one")).toBe("Broken");
});

test("an empty answer is no roster, not a stale one", () => {
  noteAgentPresets({ presets: [], selected: null, problem: "the host did not answer" });
  expect(availableAgentPresets()).toEqual([]);
  expect(selectedAgentPreset()).toBe(null);
});

test("the footer control opens the roster and reports the pick", async () => {
  const app = await open("./support/agent-presets-probe.tsx", { platform: "macos", width: 900, height: 700 });
  await app.waitFor("id:agent-preset");
  expect(app.texts()).toContain("Standard");
  await app.screenshot("shots/presets-control.png");

  await app.press("id:agent-preset");
  await app.waitFor("id:agent-presets-menu");
  expect(app.texts()).toContain("PTC");
  expect(app.texts()).toContain("Tools as run_code programs");
  /* The shipped compositions publish no description, so the window's own copy
   * fills the second line; every row explains itself. */
  for (const id of ["standard", "ptc", "minimal", "broken-one"]) {
    expect(app.shows(`id:agent-preset-description-${id}`)).toBe(true);
  }
  /* A composition the host marked broken shows its reason on the row and is not
   * a pick: pressing it leaves the roster open. */
  expect(app.texts()).toContain("no runtime");
  await app.press("id:agent-preset-option-broken-one");
  await app.wait(250);
  expect(app.shows("id:agent-presets-menu")).toBe(true);
  await app.screenshot("shots/presets-sheet.png");

  await app.press("id:agent-preset-option-ptc");
  await app.waitFor("id:agent-presets-menu", { state: "gone" });
  expect(app.texts()).toContain("PTC");
  expect(app.texts()).not.toContain("Standard");
});
