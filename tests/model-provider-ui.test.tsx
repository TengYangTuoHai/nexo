import { expect, open, test } from "nsh/test";

/** The provider label a model row carries: only when its agent's catalog names
 * more than one provider. Claude Code's fixed "claude", Codex's default provider
 * and a single-provider harness rail all repeat the same word down the list, so
 * those rails leave it out; Pi's several providers keep it.
 *
 * Run with `nsh test model-provider-ui.test.tsx --target macos --display 2`. */

test("the provider label is drawn only when the agent's rows name more than one", async () => {
  const app = await open("./support/model-provider-probe.tsx", { platform: "macos", width: 900, height: 760 });
  await app.waitFor("id:model-picker");
  await app.waitFor("text:Sonnet");

  /* Claude Code: every row's provider is the fixed "claude". */
  expect(app.shows("text:claude")).toBe(false);
  await app.screenshot("shots/model-provider-hidden-claude.png");

  /* Codex attributes every row to its host's default provider. */
  await app.press("id:model-source-codex");
  await app.waitFor("text:GPT One");
  expect(app.shows("text:codex")).toBe(false);

  /* A harness with one provider hides it too; the same word repeats. */
  await app.press("id:model-source-dsh");
  await app.waitFor("text:DeepSeek Flash");
  expect(app.shows("text:magpie")).toBe(false);
  await app.screenshot("shots/model-provider-hidden-magpie.png");

  /* Pi names two providers, so its rows keep the label. */
  await app.press("id:model-source-pi");
  await app.waitFor("text:Pi One");
  expect(app.shows("text:alpha")).toBe(true);
  expect(app.shows("text:beta")).toBe(true);
  await app.screenshot("shots/model-provider-shown-pi.png");
});
