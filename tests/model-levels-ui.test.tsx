import { expect, open, test } from "nsh/test";

/** The thinking column of a draft's picker.
 *
 * A draft has no session, so the levels it can offer are the ones the catalog says
 * the route it would run declares: both agents name them there, the harness as
 * each route's efforts and Pi as each reasoning model's `thinkingLevelMap`. The
 * fixture is the catalog, so this checks the column's own rule rather than a
 * daemon's answer. Either way the pick is the draft's, reported to the composer the
 * picker is drawn against rather than written to a session that does not exist yet.
 *
 * Run with `nsh test model-levels-ui.test.tsx --target macos --display 2`. */

test("a draft offers the levels its route declares, and says when there are none", async () => {
  const app = await open("./support/model-levels-probe.tsx", { platform: "macos", width: 900, height: 760 });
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

  /* Pi declares each reasoning model's levels in its own catalog — the
   * `thinkingLevelMap` the daemon flattens into the row — so a Pi draft offers
   * them too rather than waiting for a session to exist. */
  await app.press("id:model-source-pi");
  await app.waitFor("text:Pi Fast");
  await app.press("text:Pi Fast");
  await app.wait(300);
  expect(app.shows("text:Low")).toBe(true);
  expect(app.shows("text:Max")).toBe(true);
  expect(app.shows("text:Available after the first message")).toBe(false);

  /* A route its agent said nothing about is the one the note is still for. */
  await app.press("text:Pi Quiet");
  await app.wait(300);
  expect(app.shows("text:Available after the first message")).toBe(true);
});

test("a draft with no model yet offers the levels of the route on screen", async () => {
  const app = await open("./support/model-levels-probe.tsx", { platform: "macos", width: 900, height: 760 });
  await app.waitFor("id:model-picker");
  await app.waitFor("text:DeepSeek Flash");

  await app.press("id:clear-model");
  await app.wait(200);
  expect(app.shows("id:route-cleared")).toBe(true);
  expect(app.shows("text:Low")).toBe(true);
  expect(app.shows("text:Max")).toBe(true);
  expect(app.shows("text:Available after the first message")).toBe(false);
  await app.screenshot("shots/model-draft-no-model-levels.png");

  /* The level belongs to the route, so choosing it also picks that route. */
  await app.press("text:High");
  await app.wait(200);
  expect(app.texts()).toContain("high");
});
