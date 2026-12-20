import { expect, open, test } from "nsh/test";

/** The model picker's three columns share one height so the model list fills
 * its column down to the bottom edge instead of stopping above the agent rail's
 * bottom. Switching between a long scrollable list, a short list and an empty
 * list must keep the picker height unchanged.
 *
 * Run with `scripts/test.sh tests/model-picker-height-ui.test.tsx --target macos --display 2`. */

test("the model list fills the picker height across long, short and empty catalogs", async () => {
  const app = await open("./support/model-picker-height-probe.tsx", {
    platform: "macos",
    width: 900,
    height: 760,
  });
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Gemini Helium");
  await app.wait(150);

  const picker = app.layout("id:model-picker");
  const list = app.layout("id:model-list");
  if (picker === null || list === null) {
    throw new Error("model picker or model list is not laid out");
  }

  /* The list reaches the picker's inner bottom edge (allowing the 1pt border). */
  expect(Math.abs(picker.y + picker.height - (list.y + list.height))).toBeLessThanOrEqual(2);
  /* The rail (8 * 44 = 352pt) plus 2pt border sets the height; the list gets all
   * of it minus the 44pt search row (308pt), well above the old 256pt ceiling. */
  expect(list.height).toBeGreaterThanOrEqual(306);
  await app.screenshot("shots/model-picker-height-many-light.png");

  /* A short catalog keeps the exact same picker height and list slot. */
  await app.press("id:model-source-claude");
  await app.waitFor("text:Sonnet");
  const shortPicker = app.layout("id:model-picker");
  const shortList = app.layout("id:model-list");
  if (shortPicker === null || shortList === null) {
    throw new Error("short picker or list is not laid out");
  }
  expect(Math.abs(shortPicker.height - picker.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(shortPicker.y + shortPicker.height - (shortList.y + shortList.height))).toBeLessThanOrEqual(2);
  await app.screenshot("shots/model-picker-height-short-light.png");

  /* An empty search state keeps the exact same picker height. */
  await app.type("id:model-search", "zzz-no-match");
  await app.waitFor("text:No models found");
  const emptyPicker = app.layout("id:model-picker");
  if (emptyPicker === null) throw new Error("empty picker is not laid out");
  expect(Math.abs(emptyPicker.height - picker.height)).toBeLessThanOrEqual(1);
  await app.screenshot("shots/model-picker-height-empty-light.png");
});

test("the model list fills the picker height in dark appearance", async () => {
  const app = await open("./support/model-picker-height-probe.tsx", {
    platform: "macos",
    width: 900,
    height: 760,
    storage: { theme_appearance: "dark" },
  });
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Gemini Helium");
  await app.wait(150);

  const picker = app.layout("id:model-picker");
  const list = app.layout("id:model-list");
  if (picker === null || list === null) {
    throw new Error("dark picker or list is not laid out");
  }
  expect(Math.abs(picker.y + picker.height - (list.y + list.height))).toBeLessThanOrEqual(2);
  expect(list.height).toBeGreaterThanOrEqual(306);
  await app.screenshot("shots/model-picker-height-many-dark.png");
});
