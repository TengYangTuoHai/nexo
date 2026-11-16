import { expect, open, test } from "nsh/test";

/** The thinking column of a draft's picker.
 *
 * A draft has no session, so the levels it can offer are the ones the catalog says
 * the route it would run declares: the harness names each route's efforts, and Pi
 * names a model's only for the session already running it. The fixture is the
 * catalog, so this checks the column's own rule rather than a daemon's answer.
 *
 * Run with `nsh test model-levels-ui.test.tsx --target macos --display 2`. */

test("a draft offers the levels its route declares, and says when there are none", async () => {
  const app = await open("./spike/model-levels-probe.tsx", { platform: "macos", width: 900, height: 760 });
  await app.waitFor("id:model-picker");
  await app.waitFor("text:DeepSeek Flash");

  /* The harness route declares low, high and max; the picker offers exactly those
   * and none of the "after the first message" note. */
  expect(app.shows("text:High")).toBe(true);
  expect(app.shows("text:Max")).toBe(true);
  expect(app.shows("text:Available after the first message")).toBe(false);
  await app.screenshot("shots/model-draft-levels.png");

  /* The pick is the draft's, reported to the composer the picker is drawn against
   * rather than written to a session that does not exist yet. */
  await app.press("text:High");
  await app.wait(250);
  expect(app.shows("id:level")).toBe(true);
  expect(app.texts()).toContain("high");

  /* A route that declares no levels says so, rather than keeping the levels of the
   * route the person just left. */
  await app.press("text:Plain Route");
  await app.wait(300);
  expect(app.shows("text:This model offers no thinking levels")).toBe(true);
  expect(app.shows("text:High")).toBe(false);
  await app.screenshot("shots/model-draft-no-levels.png");

  /* Pi names a model's levels only once a session runs it, so a Pi draft keeps the
   * note instead of a claim it cannot make. */
  await app.press("text:Pi Fast");
  await app.wait(300);
  expect(app.shows("text:Available after the first message")).toBe(true);
});
