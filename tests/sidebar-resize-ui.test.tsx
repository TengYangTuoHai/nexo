import { expect, open, test } from "nsh/test";
import { SIDEBAR_MIN_WIDTH } from "../src/sidebarWidth";

/** The sidebar's edge on the macOS host: the band over the boundary, the widths a
 * drag can reach, and the width the next window opens at. It opens the real app, so
 * it runs against a state directory of its own — never the `~/.nexo` a person works
 * in, and never the real Pi:
 * `NEXO_STATE_DIR=$(mktemp -d) PI_BINARY=/usr/bin/true \
 *   nsh test sidebar-resize-ui.test.tsx --target macos --display 2`. */
async function launch(width = 1280, storage: Record<string, string> = {}) {
  const app = await open("../App.tsx", { platform: "macos", width, height: 820, network: "live", storage });
  await app.waitFor("id:thread-sidebar");
  await app.wait(700);
  return app;
}

/** The width the last drag left, as the app kept it. */
function keptWidth(app: Awaited<ReturnType<typeof launch>>): number {
  return Number(app.storage().sidebar_width);
}

test("the edge reveals itself under the pointer and drags the boundary", async () => {
  const app = await launch(1280, { sidebar_width: "360" });
  await app.screenshot("shots/rs-1-width.png");

  /* T3 Code's rail: nothing to grab until the pointer is on the boundary. */
  await app.hover("label:Resize sidebar");
  await app.wait(300);
  await app.screenshot("shots/rs-2-hover.png");

  /* The boundary follows the pointer one for one. */
  await app.drag("label:Resize sidebar", { x: 120 });
  await app.wait(300);
  expect(keptWidth(app)).toBe(480);
  await app.screenshot("shots/rs-3-wider.png");
});

test("a drag stops at the brand row's floor and at the width that leaves the lane its 40rem", async () => {
  const app = await launch(1280, { sidebar_width: "360" });

  /* T3 Code's floor is 13rem, raised to whatever the sidebar's brand row needs to
   * stay whole — however far past it the pointer goes. */
  await app.drag("label:Resize sidebar", { x: -900 });
  await app.wait(300);
  expect(keptWidth(app) > SIDEBAR_MIN_WIDTH).toBe(true);
  await app.screenshot("shots/rs-4-floor.png");

  /* The ceiling: of a 1280pt window, 640pt. The rest stays the chat lane's. */
  await app.drag("label:Resize sidebar", { x: 900 });
  await app.wait(300);
  expect(keptWidth(app)).toBe(640);
  await app.screenshot("shots/rs-5-ceiling.png");
});

test("a window opens at the width the last one left, and keeps it across a hide", async () => {
  const app = await launch(1280, { sidebar_width: "420" });
  await app.screenshot("shots/rs-6-restored.png");

  /* Hiding the sidebar and showing it again takes the width back: the width is
   * kept while it is away, not recomputed, as T3 Code's offcanvas collapse does. */
  await app.keyboard.press("mod+b");
  await app.wait(500);
  expect(app.shows("id:thread-sidebar")).toBe(false);
  await app.screenshot("shots/rs-7-hidden.png");
  await app.keyboard.press("mod+b");
  await app.wait(500);
  expect(app.shows("id:thread-sidebar")).toBe(true);
  expect(keptWidth(app)).toBe(420);
  await app.screenshot("shots/rs-8-shown.png");
});
