/** The Android update flow (`src/updater.ts`) on `nsh/updater` 0.11+: verified
 * APK updates download through `downloadUpdate` and launch the system installer
 * via `installAndRestart`, store/link-only entries stay on `available`, and a
 * missing install permission retries once on foreground resume.
 */
import { expect, open, test } from "nsh/test";

function apkUrl() {
  return "https://github.com/TengYangTuoHai/nexo/releases/download/v1.1.1/Nexo-1.1.1-android.apk";
}

test("Android update downloads via nsh/updater and launches installAndRestart", async () => {
  let downloads = 0;
  let installs = 0;
  const app = await open("./support/android-update-probe.tsx", {
    platform: "android",
    modules: {
      "nsh/updater": {
        shellInfo: () => ({ version: "1.1.0", build: 9, nshVersion: "0.11.0", packages: false }),
        checkForUpdate: () => ({
          version: "1.1.1",
          url: apkUrl(),
          canInstall: true,
          shell: false,
        }),
        downloadUpdate: async (onProgress?: (p: { received: number; total?: number | null }) => void) => {
          downloads += 1;
          onProgress?.({ received: 50, total: 100 });
          onProgress?.({ received: 100, total: 100 });
        },
        installAndRestart: async () => {
          installs += 1;
        },
      },
    },
  });
  await app.waitFor("id:android-update-phase");
  await app.press("id:android-update-check");
  await app.waitUntil(() => app.shows("text:ready"), { timeout: 15_000 });
  expect(downloads).toBe(1);
  expect(installs).toBe(1);
  app.dispose();
}, 60_000);

test("Android update waits on permission and retries once on foreground resume", async () => {
  let installs = 0;
  const app = await open("./support/android-update-probe.tsx", {
    platform: "android",
    modules: {
      "nsh/updater": {
        shellInfo: () => ({ version: "1.1.0", build: 9, nshVersion: "0.11.0", packages: false }),
        checkForUpdate: () => ({
          version: "1.1.1",
          url: apkUrl(),
          canInstall: true,
          shell: false,
        }),
        downloadUpdate: async () => {},
        installAndRestart: async () => {
          installs += 1;
          const err = new Error("ERR_NSH_UPDATE_PERMISSION_REQUIRED: grant install unknown apps") as Error & { code?: string };
          err.code = "ERR_NSH_UPDATE_PERMISSION_REQUIRED";
          throw err;
        },
      },
    },
  });
  await app.waitFor("id:android-update-phase");
  await app.press("id:android-update-check");
  await app.waitUntil(() => app.shows("text:permission"), { timeout: 15_000 });
  expect(installs).toBe(1);

  await app.press("id:android-update-resume");
  await app.waitUntil(() => installs === 2, { timeout: 15_000 });
  // A second resume while still lacking permission must not bounce back into settings.
  await app.press("id:android-update-resume");
  await app.wait(100);
  expect(installs).toBe(2);
  app.dispose();
}, 60_000);

test("Android update keeps link-only releases in available phase", async () => {
  let downloads = 0;
  const app = await open("./support/android-update-probe.tsx", {
    platform: "android",
    modules: {
      "nsh/updater": {
        shellInfo: () => ({ version: "1.1.0", build: 9, nshVersion: "0.11.0", packages: false }),
        checkForUpdate: () => ({
          version: "1.1.1",
          url: apkUrl(),
          canInstall: false,
          shell: false,
        }),
        downloadUpdate: async () => {
          downloads += 1;
        },
      },
    },
  });
  await app.waitFor("id:android-update-phase");
  await app.press("id:android-update-check");
  await app.waitUntil(() => app.shows("text:available"), { timeout: 15_000 });
  expect(downloads).toBe(0);
  app.dispose();
}, 60_000);
