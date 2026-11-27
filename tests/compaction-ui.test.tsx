import { expect, open, test } from "nsh/test";

/**
 * The compaction marker in the real flow: the daemon's row where the agent said it
 * compacted, and the summary behind the disclosure. The fake Pi answers a prompt
 * that mentions "compact" with one `compaction_end`, so no provider is called.
 *
 * The window needs a project, and the fixture's Pi has to be the one in
 * `tests/support`, so seed a state of this run's own first:
 *
 *   STATE=$(mktemp -d /tmp/nexo-r3-qa-compaction-XXXX) &&
 *   cargo run -q -p nexo-daemon --example recovery-fixture -- "$STATE" --transcript &&
 *   rm -f "$STATE/workspace/.dialog" && cp tests/support/fake-pi "$STATE/pi" &&
 *   NEXO_STATE_DIR=$STATE scripts/test.sh tests/compaction-ui.test.tsx --target macos --display 2
 */

async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input", { timeout: 30000 });
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await app.wait(400);
  return app;
}

test("a compaction draws a marker, and its summary opens on demand", async () => {
  const app = await launch();
  await app.type("id:composer-input", "compact this context");
  await app.waitFor("id:composer-send", { timeout: 15000 });
  await app.press("id:composer-send");

  await app.waitFor("text:Context compacted", { timeout: 60000 });
  await app.wait(400);
  expect(app.shows("text:Compacted ~48210 tokens of context")).toBe(true);
  await app.screenshot("shots/compaction-1-marker.png");

  await app.press("text:Context compacted");
  await app.waitFor("text:Next: wire the marker.", { timeout: 15000 });
  await app.wait(300);
  await app.screenshot("shots/compaction-2-summary.png");
  expect(app.shows("text:Next: wire the marker.")).toBe(true);
}, 120_000);
