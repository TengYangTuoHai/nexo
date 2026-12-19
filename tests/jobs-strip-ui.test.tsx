/** The background-work control at the header's right end, on a DeepSeek Harness
 * thread.
 *
 * Harness keeps every job its owner ever started on its roster, so a thread there
 * would stack one card per command it has run unless the strip asks for the work
 * still going. Only the host's own bash tool can make a job, so this drives the
 * real `dsh`: the draft is chosen in the model picker, and the turn comes from the
 * composer the way a person would type it.
 *
 * The job outlives the turn that started it by a few seconds, so the two states are
 * one run apart: on the strip while it prints, off it once the host settles it.
 *
 *   scripts/test.sh tests/jobs-strip-ui.test.tsx --target macos
 */
import { expect, open, test } from "nsh/test";

/* The route the harness reaches a model by. Any of its rows would do; this is the
 * one this machine's catalog names for the account. */
const HARNESS_MODEL = "DeepSeek V4.1 Flash 1017 · OpenCode Go";

test("a background job leaves the strip once it settles", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitUntil(() => app.enabled("id:sidebar-new-thread"), { timeout: 60_000 });
  await app.press("id:sidebar-new-thread");
  await app.waitFor("id:sidebar-new-thread-environment-local", { timeout: 30_000 });
  await app.press("id:sidebar-new-thread-environment-local");
  await app.waitFor("label:Search projects to start a thread in", { timeout: 30_000 });
  await app.keyboard.press("enter");
  await app.waitFor("id:sidebar-new-thread-dialog", { state: "gone", timeout: 30_000 });

  /* The draft's model is what decides the agent: a harness row makes the row the
   * first prompt writes a harness thread. */
  await app.waitFor("id:model-control", { timeout: 30_000 });
  await app.press("id:model-control");
  await app.waitFor("id:model-picker", { timeout: 30_000 });
  const offered = await app
    .waitFor(`id:model-picker >> text:${HARNESS_MODEL}`, { timeout: 30_000 })
    .then(() => true)
    .catch(() => false);
  if (!offered) {
    /* The catalog is the host's own, so a machine whose account names a different
     * route has nothing here to run a turn on. The strip's rule is what
     * `threads.test.tsx` pins; this run exists for the picture. */
    console.log("no harness route on this machine; nothing to check");
    return;
  }
  await app.press(`id:model-picker >> text:${HARNESS_MODEL}`);
  /* The row is the pick: the sheet stays open until it is dismissed. */
  await app.wait(600);
  await app.keyboard.press("escape");
  await app.waitFor("id:model-picker", { state: "gone", timeout: 15_000 });

  await app.type(
    "id:composer-input",
    "Start `for i in 1 2 3 4 5 6; do echo tick-$i; sleep 1; done` as a background job with the bash tool, then tell me its job id. Do not wait for it.",
  );
  await app.keyboard.press("enter");
  /* While it prints, the header carries it with a count badge, and pressing it
   * opens the panel with the action a person can take on it. */
  const showed = await app
    .waitFor("id:background-jobs", { timeout: 180_000 })
    .then(() => true)
    .catch(() => false);
  console.log(`running: control shown = ${showed}`);
  if (showed) {
    await app.press("id:background-jobs");
    await app.waitFor("id:background-jobs-panel", { timeout: 10_000 });
  }
  await app.wait(3000);
  await app.screenshot("shots/jobs-1-running.png");
  expect(showed).toBe(true);

  /* And once the host settles it, it is no longer work in progress: the control
   * goes with it, and nothing spins on its behalf. */
  const left = await app
    .waitFor("id:background-jobs", { state: "gone", timeout: 120_000 })
    .then(() => true)
    .catch(() => false);
  console.log(`settled: control gone = ${left}`);
  /* The host tells the model its job finished, which is a turn of its own: the
   * shot is taken with the whole conversation at rest. */
  await app.waitFor("id:composer-send", { timeout: 180_000 }).catch(() => {});
  await app.wait(3000);
  await app.screenshot("shots/jobs-2-settled.png");
  expect(left).toBe(true);
  expect(app.shows("id:background-jobs")).toBe(false);
}, 420_000);
