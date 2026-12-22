/** Resuming an Android install waits for the app to come back to the foreground
 * (`src/mobile/android/Shell.tsx`'s lifecycle effect), and the resume runs the
 * update flow's own state writes. The effect must not read that state: an effect
 * that reads what it writes runs itself again, and while Android still lacks the
 * "install unknown apps" permission the resume writes "permission" on every run.
 * The runtime ends that as `potential infinite loop: an effect keeps changing
 * what it reads`, which a finished download reported instead of asking for the
 * permission.
 *
 *   scripts/test.sh tests/android-update-resume.test.tsx
 */
import { open, test } from "nsh/test";

test("the shell's resume effect does not wake on the update state it writes", async () => {
  const app = await open("./support/android-update-resume-probe.tsx", {
    platform: "android",
    modules: {
      "nsh/updater": {
        shellInfo: () => ({ version: "1.0.8", build: 8, nshVersion: "0.10.1", packages: false }),
        /* Nothing newer than this build: the check writes "checking" and then
         * "current", two states the flow goes through while the effect is in
         * front of the person. */
        checkForUpdate: () => null,
      },
    },
  });
  await app.waitFor("id:probe-resume-runs", { timeout: 15_000 });

  await app.press("id:probe-check");
  await app.waitFor("text:current", { timeout: 15_000 });

  /* One run, at mount. The check's writes did not bring the effect back: with a
   * resume that still finds the permission missing, a second run is a loop. */
  await app.waitUntil(() => app.shows("text:1"), { timeout: 15_000 });
  app.dispose();
}, 60_000);
