/** The update flow's phases around a download (`src/updater.ts`), with
 * `nsh/updater` stood in: a headless run has no package to replace, and a
 * development run refuses to check at all.
 *
 * What is checked is the app's half of the flow. The framework's half — `signal`
 * cancelling the transfer, the partial file deleted, the next attempt starting over —
 * is `nsh/updater`'s documented behaviour and cannot be played back here: a stub is
 * handed the signal as an opaque object with no `addEventListener` or `aborted`, and
 * the test step waits for a stubbed call to settle, so a download is never observed
 * mid-flight. The stop is therefore wired to the framework's `AbortController` and
 * its answer read from the settled promise, and the phases around that promise are
 * what these cover. */
import { expect, open, test } from "nsh/test";

/** An installed app with something to replace: `shellInfo().version` is what decides
 * the flow runs at all. */
function modules(download: () => Promise<void>) {
  return {
    "nsh/updater": {
      shellInfo: () => ({ version: "0.9.0", build: 1, nshVersion: "0.9.0", packages: false }),
      checkForUpdate: () => ({ version: "0.10.0", url: "https://example.test", canInstall: true, shell: false }),
      downloadUpdate: download,
      installOnQuit: () => undefined,
    },
  };
}

async function launch(download: () => Promise<void>) {
  const app = await open("./support/updater-probe.tsx", { platform: "macos", clock: {}, modules: modules(download) });
  await app.waitFor("id:probe-phase");
  return app;
}

/** The manual clock `open` asked for, narrowed once so each step can move it. */
function clockOf(app: { clock: { runFor(ms: number): Promise<void> } | null }) {
  if (app.clock === null) throw new Error("the run has no clock to move");
  return app.clock;
}

/** The same stand-ins for a window that asks, from inside itself, to stop the
 * download it started. */
async function launchAutoStop(download: () => Promise<void>) {
  /* Real time, not the test clock: the effect that asks for the stop runs on the
   * app's clock, and the stood-in transfer's own timer runs beside it. */
  const app = await open("./support/updater-auto-stop-probe.tsx", { platform: "macos", modules: modules(download) });
  await app.waitFor("id:probe-phase");
  return app;
}

test("a download nobody stops is staged for the quit", async () => {
  const app = await launch(async () => undefined);
  await app.press("id:probe-check");
  await clockOf(app).runFor(100);
  await app.waitUntil(() => app.texts().includes("ready"));
  expect(app.texts().includes("cancelled")).toBe(false);
  app.dispose();
});

test("a failure nobody stopped is still a failure", async () => {
  const app = await launch(async () => Promise.reject(new Error("the archive did not match")));
  await app.press("id:probe-check");
  await clockOf(app).runFor(100);
  await app.waitUntil(() => app.texts().includes("failed"));
  /* The reason survives: a failed update is reported with what went wrong. */
  expect(app.texts().includes("the archive did not match")).toBe(true);
  expect(app.texts().includes("cancelled")).toBe(false);
  app.dispose();
});

test("asking to stop outside a download changes nothing", async () => {
  /* The page only offers the stop while a download runs, and the flow ignores the
   * ask otherwise: a stop that aborted the check in flight, or rewrote a finished
   * one, would report a person's click as a different event than the one they did. */
  const app = await launch(async () => undefined);
  await app.press("id:probe-cancel");
  await clockOf(app).runFor(100);
  expect(app.texts().includes("cancelled")).toBe(false);
  expect(app.texts().includes("idle")).toBe(true);

  await app.press("id:probe-check");
  await clockOf(app).runFor(100);
  await app.waitUntil(() => app.texts().includes("ready"));
  app.dispose();
});

test("a download the app asked to stop ends as stopped, not as a failure", async () => {
  /* The framework rejects an aborted transfer; what the flow has to get right is
   * reading that as the person's own stop rather than a fault to explain. */
  const app = await launchAutoStop(async () => {
    await new Promise((_resolve, reject) => {
      setTimeout(() => reject(new Error("the download was cancelled")), 300);
    });
  });
  await app.press("id:probe-check");
  await app.waitUntil(() => app.texts().includes("cancelled"), { timeout: 20_000 });
  /* A stop is an answer, so it carries no failure and no message to explain. */
  expect(app.texts().includes("failed")).toBe(false);
  expect(app.texts().includes("the download was cancelled")).toBe(false);
  app.dispose();
}, 60_000);
