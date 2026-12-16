/** Dropping files from the file manager on the composer admits them the way the
 * paperclip does. Run with `scripts/test.sh tests/composer-drop-ui.test.tsx --target macos --display 2`. */
import { expect, open, test } from "nsh/test";

test("dropped files become draft attachments", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });

  /* A test's own module URL is an `asset:` URL; the drop step takes the local
   * `file:` URL of the same file. */
  const fileUrl = (relative: string) => `file://${new URL(relative, import.meta.url).pathname}`;
  const readme = fileUrl("../README.md");
  const icon = fileUrl("../assets/nexo-icon.png");
  await app.dropFiles("id:composer-card", [readme, icon]);
  await app.waitFor("id:composer-files", { timeout: 15000 });
  await app.waitFor("id:composer-images", { timeout: 15000 });
  expect(app.shows("id:draft-file-file-1")).toBe(true);
  expect(app.shows("id:draft-image-image-1")).toBe(true);
  expect(app.texts()).toContain("README.md");
  await app.screenshot("shots/composer-drop-attachments.png");
}, 60_000);
