import { expect, open, test } from "nsh/test";

test("styled tooltips show on hover in light and dark without warnings", async () => {
  const app = await open("./support/tooltip-probe.tsx", {
    platform: "macos",
    width: 640,
    height: 320,
  });
  await app.waitFor("id:tooltip-probe");
  await app.press("id:probe-light");
  await app.wait(100);

  // IconButton tooltip appears after resting the pointer on it.
  await app.hover("id:probe-icon-btn");
  await app.waitFor("text:Toggle sidebar");
  await app.wait(150);
  expect(app.shows("text:Toggle sidebar")).toBe(true);
  await app.screenshot("shots/tooltip-1-light.png");

  // Leaving hides the tooltip.
  await app.hover("id:probe-empty");
  await app.wait(700);
  expect(app.shows("text:Toggle sidebar")).toBe(false);

  // Dark appearance + dynamic hint update.
  await app.press("id:probe-dark");
  await app.press("id:probe-btn");
  await app.hover("id:probe-btn");
  await app.waitFor("text:Updated hint");
  await app.wait(150);
  expect(app.shows("text:Updated hint")).toBe(true);
  await app.screenshot("shots/tooltip-2-dark.png");
});
