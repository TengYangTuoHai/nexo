/** The update channel a launch reads back (`src/updateChannel.ts`), through a probe
 * window seeded with what storage holds.
 *
 * What is checked is the pair that decides which feed an install asks: the channel
 * it follows, and the name a check would pass to `checkForUpdate`. A build that read
 * the storage but kept asking the default feed would show "preview|latest", which is
 * the failure nobody notices until the next preview never arrives.
 *
 *   scripts/test.sh tests/update-channel.test.tsx --target macos
 */
import { open, test } from "nsh/test";

async function launch(storage: Record<string, string>) {
  const app = await open("./support/update-channel-probe.tsx", { platform: "macos", storage });
  await app.waitFor("id:probe");
  return app;
}

test("nothing stored follows the release feed", async () => {
  const app = await launch({});
  await app.waitFor("text:stable|latest");
});

test("a stored preview follows the preview feed", async () => {
  const app = await launch({ update_channel: "preview" });
  await app.waitFor("text:preview|preview");
});

test("a word this build does not declare reads as the release feed", async () => {
  /* A build from before the channel existed, or one whose package names other
   * channels: either way it must not point itself at a feed nobody declared, where
   * `checkForUpdate` would refuse the name and the page would report a broken
   * install. */
  const app = await launch({ update_channel: "beta" });
  await app.waitFor("text:stable|latest");
});

test("switching channels keeps the choice for the next launch", async () => {
  const app = await launch({});
  await app.waitFor("text:stable|latest");
  await app.press("id:probe-switch");
  await app.waitUntil(() => app.shows("text:preview|preview"));
  /* The stored word is what the next launch reads: a switch that applied to this
   * window alone would leave the install on the feed it came from. */
  await app.waitUntil(() => app.storage().update_channel === "preview");
});

test("switching back leaves nothing stored", async () => {
  const app = await launch({ update_channel: "preview" });
  await app.waitFor("text:preview|preview");
  await app.press("id:probe-switch");
  await app.waitUntil(() => app.shows("text:stable|latest"));
  /* The default is the absence of a choice, so an install that never left it has
   * nothing to read back — and nothing to go stale. */
  await app.waitUntil(() => app.storage().update_channel === undefined);
});
