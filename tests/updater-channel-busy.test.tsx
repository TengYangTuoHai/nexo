/** A channel switch made while a check is in flight is not dropped: the check in
 * flight belongs to the old channel, so a check for the chosen channel runs once
 * it settles. The stand-in delays the first reply so the probe's switch lands
 * while the first check is still busy.
 *
 *   scripts/test.sh tests/updater-channel-busy.test.tsx
 */
import { expect, open, test } from "nsh/test";

test("switching the update channel during a check queues a check for the new channel", async () => {
  const app = await open("./support/updater-channel-probe.tsx", {
    platform: "macos",
    modules: {
      "nsh/updater": {
        shellInfo: () => ({ version: "1.0.8", build: 8, nshVersion: "0.10.1", packages: false }),
        checkForUpdate: (options: { channel?: string } | null) => {
          const channel = options?.channel ?? "stable";
          const found = {
            version: channel === "preview" ? "9.9.9-preview" : "9.9.9",
            url: "https://example.test",
            canInstall: false,
            shell: false,
          };
          if (channel === "stable") {
            return new Promise((resolve) => setTimeout(() => resolve(found), 100));
          }
          return Promise.resolve(found);
        },
      },
    },
  });
  await app.waitFor("id:updater-channel-probe");
  await app.waitUntil(() => app.shows("text:idle|stable|stable|"), { timeout: 5000 });

  await app.press("id:updater-channel-start");
  // The first check answers from its own channel; the queued check then asks
  // the preview feed and its answer replaces it.
  await app.waitUntil(() => app.shows("text:available|preview|preview|9.9.9-preview"), { timeout: 5000 });
  app.dispose();
}, 60_000);
