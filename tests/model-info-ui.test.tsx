import { expect, open, test } from "nsh/test";

/** The model picker's info card: resting the pointer on a row floats the catalog's
 * whole row beside it — the untruncated name, the agent, the provider, the model
 * id and the thinking levels the route declares — and takes it away when the
 * pointer leaves.
 *
 * Run with `nsh test model-info-ui.test.tsx --target macos --display 2`. */

test("hovering a model row floats its full catalog information", async () => {
  const app = await open("./support/model-levels-probe.tsx", { platform: "macos", width: 900, height: 760 });
  await app.waitFor("id:model-picker");
  await app.waitFor("text:DeepSeek Flash");

  /* Nothing is floated until the pointer rests on a row. */
  expect(app.shows("id:model-info")).toBe(false);

  await app.hover("id:model-row-dsh-magpie-flash");
  await app.waitFor("id:model-info");
  await app.wait(200);
  expect(app.shows("id:model-info >> text:DeepSeek Flash")).toBe(true);
  expect(app.shows("id:model-info >> text:DeepSeek Harness")).toBe(true);
  expect(app.shows("id:model-info >> text:magpie")).toBe(true);
  expect(app.shows("id:model-info >> text:flash")).toBe(true);
  expect(app.shows("id:model-info >> text:Low · High · Max")).toBe(true);
  await app.screenshot("shots/model-info-1-declared.png");

  /* A route that declares none says so rather than keeping the previous row's
   * levels. */
  await app.hover("id:model-row-dsh-magpie-plain");
  await app.wait(450);
  expect(app.shows("id:model-info >> text:Plain Route")).toBe(true);
  expect(app.shows("id:model-info >> text:None")).toBe(true);
  expect(app.shows("id:model-info >> text:Low · High · Max")).toBe(false);

  /* An agent that reported no levels gets its own word, distinct from "none". */
  await app.press("id:model-source-pi");
  await app.waitFor("text:Pi Quiet");
  await app.hover("id:model-row-pi-pi-quiet");
  await app.wait(450);
  expect(app.shows("id:model-info >> text:Pi Quiet")).toBe(true);
  expect(app.shows("id:model-info >> text:Not reported")).toBe(true);
  await app.screenshot("shots/model-info-2-unknown.png");

  /* Leaving the row closes the card. */
  await app.hover("id:model-search");
  await app.wait(300);
  expect(app.shows("id:model-info")).toBe(false);
});
