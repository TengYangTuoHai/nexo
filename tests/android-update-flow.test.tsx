/** The Android update download and staging path (`src/updater.ts` and
 * `nexo-core::android_update`) with `checkForUpdate` stood in: the APK bytes
 * reach the native stager and an archive that is not an APK is refused before
 * it can be handed to the installer.
 *
 * The headless host has no Android package installer, so a valid APK ends at
 * the installer call's platform message; the download and staging before it
 * are the parts this covers.
 */
import { expect, open, test } from "nsh/test";

function modules() {
  return {
    "nsh/updater": {
      shellInfo: () => ({ version: "1.0.8", build: 8, nshVersion: "0.10.1", packages: false }),
      checkForUpdate: () => ({
        version: "1.0.9",
        url: "https://github.com/TengYangTuoHai/nexo/releases/download/v1.0.9-preview.1/Nexo-android-arm64-v8a.apk",
        canInstall: false,
        shell: false,
      }),
    },
  };
}

function network(body: string) {
  return {
    "GET https://github.com/TengYangTuoHai/nexo/releases/download/v1.0.9-preview.1/Nexo-android-arm64-v8a.apk": {
      status: 200,
      headers: { "content-length": `${body.length}` },
      body,
    },
  };
}

test("Android update streams an APK into native staging before the installer", async () => {
  const app = await open("./support/android-update-probe.tsx", {
    platform: "android",
    modules: modules(),
    network: network("PK\u0003\u0004nexo-apk-bytes"),
  });
  await app.waitFor("id:android-update-phase");
  await app.press("id:android-update-check");
  await app.waitUntil(() => app.shows("text:failed"), { timeout: 15_000 });
  /* The failure is the installer's platform message: the download, append and
   * ZIP check all succeeded and staged a real .apk. */
  expect(app.texts().some((text) => text.includes("APK installation is only available on Android"))).toBe(true);
  app.dispose();
}, 60_000);

test("Android update refuses a response that is not an APK", async () => {
  const app = await open("./support/android-update-probe.tsx", {
    platform: "android",
    modules: modules(),
    network: network("<html>not an apk</html>"),
  });
  await app.waitFor("id:android-update-phase");
  await app.press("id:android-update-check");
  await app.waitUntil(() => app.shows("text:failed"), { timeout: 15_000 });
  expect(app.texts().some((text) => text.includes("not an APK"))).toBe(true);
  app.dispose();
}, 60_000);
