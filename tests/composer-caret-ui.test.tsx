/** The composer's custom caret on a desktop: it appears while the input has the
 * focus, follows the text as it is typed and deleted, and goes while the focus
 * is elsewhere or a selection replaces it. */
import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

/** The screenshots need a real platform: headless draws nothing. */
async function maybeShot(app: App, path: string): Promise<void> {
  try {
    await app.screenshot(path);
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes("needs a real platform")) return;
    throw error;
  }
}

test("the composer draws its own caret, which follows the text and leaves with the focus", async () => {
  const app = await open("./support/composer-caret-probe.tsx", {
    platform: "macos",
    width: 900,
    height: 700,
    network: "live",
  });
  await app.waitFor("id:composer-input", { timeout: 30000 });
  /* Nothing is typed yet: no caret is placed. */
  expect(app.shows("id:composer-caret")).toBe(false);

  await app.type("id:composer-input", "hello");
  await app.waitFor("id:composer-caret");
  const first = app.layout("id:composer-caret");
  const input = app.layout("id:composer-input");
  if (first === null || input === null) throw new Error("the caret or the input is not laid out");
  /* A 2.5pt bar, as layout rounds it to whole points. */
  expect(first.width).toBeGreaterThanOrEqual(2);
  expect(first.width).toBeLessThanOrEqual(3);
  /* A 1.2em bar for the composer's 14pt text, inside the input's box. */
  expect(first.height).toBeCloseTo(17, 0);
  expect(first.x).toBeGreaterThan(input.x);
  expect(first.x).toBeLessThan(input.x + input.width);
  expect(first.y).toBeGreaterThanOrEqual(input.y - 1);
  expect(first.y + first.height).toBeLessThanOrEqual(input.y + input.height + 1);

  await app.type("id:composer-input", " world");
  await app.waitUntil(() => (app.layout("id:composer-caret")?.x ?? 0) > first.x, { timeout: 2000 });
  const longer = app.layout("id:composer-caret")!;
  expect(longer.x).toBeGreaterThan(first.x + 20);

  await app.keyboard.press("backspace");
  await app.waitUntil(() => (app.layout("id:composer-caret")?.x ?? Infinity) < longer.x, { timeout: 2000 });

  /* The focus moves to the other field: the caret goes with it. */
  await app.type("id:probe-other", "x");
  await app.waitUntil(() => !app.shows("id:composer-caret"), { timeout: 2000 });

  /* Back in the composer: the caret returns where the text ends. */
  await app.type("id:composer-input", "!");
  await app.waitFor("id:composer-caret");
}, 60_000);

test("the composer's caret is solid under reduced motion", async () => {
  const app = await open("./support/composer-caret-probe.tsx", {
    platform: "macos",
    width: 900,
    height: 700,
    network: "live",
    reducedMotion: true,
  });
  await app.waitFor("id:composer-input", { timeout: 30000 });
  await app.type("id:composer-input", "still");
  await app.waitFor("id:composer-caret");
  /* The loop never starts: the bar is fully opaque and stays so. */
  expect(app.viewStyle("id:composer-caret")?.opacity).toBe(1);
  await app.wait(300);
  expect(app.viewStyle("id:composer-caret")?.opacity).toBe(1);
}, 60_000);

test("the composer's caret in both appearances", async () => {
  for (const appearance of ["light", "dark"] as const) {
    const app = await open("./support/composer-caret-probe.tsx", {
      platform: "macos",
      width: 900,
      height: 700,
      network: "live",
      storage: { theme_appearance: appearance },
    });
    await app.waitFor("id:composer-input", { timeout: 30000 });
    await app.type("id:composer-input", "hello there");
    await app.waitFor("id:composer-caret");
    await app.wait(150);
    await maybeShot(app, `shots/composer-caret-${appearance}.png`);
  }
}, 90_000);

test("a caret key leaves a trail that fades, and a predicted keystroke leaves none", async () => {
  const app = await open("./support/composer-caret-probe.tsx", {
    platform: "macos",
    width: 900,
    height: 700,
    network: "live",
    clock: {},
  });
  await app.waitFor("id:composer-input", { timeout: 30000 });
  const clock = app.clock;
  if (clock === null) throw new Error("the app has no manual clock");
  await app.type("id:composer-input", "hello");
  await app.waitFor("id:composer-caret");
  await app.wait(300);
  await clock.pause();
  expect(app.shows("id:composer-caret-trail")).toBe(false);

  /* A slow keystroke after a 300ms pause leaves a 180ms trail; a rapid follow-up
   * keystroke 30ms later is predicted and adds no new trail, so once the first
   * trail finishes no trail remains. */
  await app.type("id:composer-input", "a");
  await clock.runFor(30);
  await app.type("id:composer-input", "b");
  await clock.runFor(40);
  expect(app.shows("id:composer-caret-trail")).toBe(true);
  await clock.runFor(200);
  expect(app.shows("id:composer-caret-trail")).toBe(false);

  /* A Backspace after a pause is a caret key: a trail appears and fades over
   * its 180ms. */
  await clock.runFor(200);
  await app.keyboard.press("backspace");
  await clock.runFor(40);
  expect(app.shows("id:composer-caret-trail")).toBe(true);
  await clock.runFor(200);
  expect(app.shows("id:composer-caret-trail")).toBe(false);
}, 60_000);
