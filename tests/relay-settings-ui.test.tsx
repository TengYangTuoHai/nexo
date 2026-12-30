import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

async function maybeShot(app: App, path: string): Promise<void> {
  try {
    await app.screenshot(path);
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes("needs a real platform")) return;
    throw error;
  }
}

test("Environments settings shows the relay controls", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
  });
  await app.waitFor("id:composer-input", { timeout: 15000 });
  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-window", { timeout: 15000 });
  await app.press("id:settings-nav-environments");
  await app.waitFor("id:settings-relay-section", { timeout: 15000 });
  expect(app.shows("id:settings-relay-toggle")).toBe(true);
  expect(app.shows("id:settings-relay-url")).toBe(true);
  expect(app.shows("id:settings-relay-key")).toBe(true);
  expect(app.shows("id:settings-relay-import-alma")).toBe(true);
  expect(app.shows("id:settings-relay-refresh")).toBe(true);
  /* With no relay server saved the switch cannot open the tunnel, and the row
   * names the step instead of letting the press fail on the daemon. */
  expect(app.shows("id:settings-relay-needs-server")).toBe(true);
  expect(app.enabled("id:settings-relay-toggle")).toBe(false);
  await app.scroll("id:settings-relay-section", 900);
  await app.wait(300);
  await maybeShot(app, "shots/relay-settings-ui.png");

  // A refusal reads as the sentence the daemon sent, not as an HTTP status line
  // with the JSON body around it.
  await app.type("id:settings-relay-url", "ftp://relay.example.com");
  await app.wait(200);
  await app.press("id:settings-relay-toggle");
  await app.waitUntil(() => app.shows("id:settings-relay-error"), { timeout: 15000 });
  expect(app.texts().some((text) => text.includes("relay URL needs http:// or https://"))).toBe(true);
  await app.clear("id:settings-relay-url");
  await app.wait(200);

  // The registration key is optional: saving one offers to remove it again, and
  // removing it leaves the row as it was.
  await app.type("id:settings-relay-key", "test-key");
  await app.wait(200);
  await app.press("id:settings-relay-key-save");
  await app.waitUntil(() => app.shows("id:settings-relay-key-remove"), { timeout: 15000 });
  await app.press("id:settings-relay-key-remove");
  await app.waitUntil(() => !app.shows("id:settings-relay-key-remove"), { timeout: 15000 });

  // A typed address is enough: the switch comes alive and saves it as it dials,
  // so the connect code and the pairing link the phone scans appear after one
  // press rather than after a separate save.
  await app.type("id:settings-relay-url", "http://127.0.0.1:1");
  await app.wait(200);
  expect(app.shows("id:settings-relay-needs-server")).toBe(false);
  expect(app.enabled("id:settings-relay-toggle")).toBe(true);
  await app.press("id:settings-relay-toggle");
  await app.waitUntil(() => app.shows("id:settings-relay-code"), { timeout: 15000 });
  expect(app.shows("id:settings-relay-link")).toBe(true);
  expect(app.shows("id:settings-relay-copy-code")).toBe(true);
  expect(app.shows("id:settings-relay-copy-link")).toBe(true);
  expect(app.enabled("id:settings-relay-copy-code")).toBe(true);
  expect(app.enabled("id:settings-relay-copy-link")).toBe(true);
  expect(app.texts().some((text) => text.includes("nexo://pair?relay="))).toBe(true);
  /* The link is also drawn as a QR picture for the phone to scan. */
  await app.waitUntil(() => app.shows("id:settings-relay-qr"), { timeout: 15000 });
  await app.scroll("id:settings-relay-code", 500);
  await app.wait(300);
  await maybeShot(app, "shots/relay-settings-enabled.png");
  await app.press("id:settings-relay-copy-code");
  await app.waitUntil(() => app.texts("id:settings-relay-copy-code").includes("Copied"), { timeout: 5000 });
  await app.press("id:settings-relay-toggle");
  await app.wait(300);
}, 90000);
