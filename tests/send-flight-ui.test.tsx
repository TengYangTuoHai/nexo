/** UI tests for `SendFlight`: verifies that a sent plain-text prompt lifts off
 * from the composer, hides the real user bubble while flying, lands seamlessly
 * on spring settlement, and skips under reduced motion or Markdown formatting. */
import { expect, open, test } from "nsh/test";
import type { App, LayoutTreeNode } from "nsh/test";

async function maybeShot(app: App, path: string): Promise<void> {
  try {
    await app.screenshot(path);
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes("needs a real platform")) return;
    throw error;
  }
}

function findBubbleIds(nodes: readonly LayoutTreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (typeof node.testID === "string" && node.testID.startsWith("turn-bubble-")) {
      out.push(node.testID);
    }
    findBubbleIds(node.children, out);
  }
  return out;
}

async function launchDesktop(options: {
  appearance?: "light" | "dark";
  reducedMotion?: boolean;
  clock?: boolean;
} = {}): Promise<App> {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1120,
    height: 760,
    network: "live",
    ...(options.appearance ? { storage: { theme_appearance: options.appearance } } : {}),
    ...(options.reducedMotion ? { reducedMotion: true } : {}),
    ...(options.clock ? { clock: {} } : {}),
  });
  await app.waitFor("id:composer-input", { timeout: 30_000 });
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30_000 });
  await app.wait(300);
  return app;
}

async function seedExistingThread(app: App): Promise<void> {
  await app.type("id:composer-input", "Seed conversation");
  await app.waitFor("id:composer-send", { timeout: 15_000 });
  await app.press("id:composer-send");
  await app.waitFor("id:turn-user-text", { timeout: 30_000 });
  /* Wait for the seed flight and fake agent turn to settle so the composer is
   * docked at the bottom over a live transcript. */
  await app.waitUntil(
    () => !app.shows("id:send-flight-words") && app.shows("id:composer-send"),
    { timeout: 30_000 },
  );
  await app.wait(200);
}

test("sent plain words fly from the composer into their bubble and hand off cleanly", async () => {
  for (const appearance of ["light", "dark"] as const) {
    const app = await launchDesktop({ appearance, clock: true });
    const clock = app.clock;
    if (clock === null) throw new Error("manual clock unavailable");

    await seedExistingThread(app);
    const beforeBubbles = new Set(findBubbleIds(app.layoutTree()));

    await app.type("id:composer-input", "Where did we leave the release?");
    await app.waitFor("id:composer-send", { timeout: 15_000 });

    /* Pause the manual clock before pressing Send so the native spring does not
     * fast-forward to settlement inside `app.press`, letting us inspect the
     * live mid-flight frame and the landed handoff deterministically. */
    await clock.pause();
    await app.press("id:composer-send");

    /* Wait for the flight overlay to launch when the composer clears. */
    await app.waitFor("id:send-flight-words", { timeout: 15_000 });
    await clock.runFor(100);

    expect(app.shows("id:send-flight-words")).toBe(true);
    expect(app.shows("id:send-flight-pill")).toBe(true);

    const newBubbles = findBubbleIds(app.layoutTree()).filter((id) => !beforeBubbles.has(id));
    expect(newBubbles.length).toBeGreaterThan(0);
    const newestId = newBubbles[newBubbles.length - 1]!;
    expect(app.viewStyle(`id:${newestId}`)?.opacity).toBe(0);

    await maybeShot(app, `shots/send-flight-mid-${appearance}.png`);

    /* Advance past spring settlement: overlay leaves and real bubble takes over. */
    await clock.runFor(800);
    await app.waitUntil(() => !app.shows("id:send-flight-words"), { timeout: 5_000 });
    /* Let the post-landing `MessageActions` instant fade-in (120ms) finish too. */
    await clock.runFor(150);

    const finalBubbles = findBubbleIds(app.layoutTree()).filter((id) => !beforeBubbles.has(id));
    expect(finalBubbles.length).toBeGreaterThan(0);
    const landedId = finalBubbles[finalBubbles.length - 1]!;
    expect(app.viewStyle(`id:${landedId}`)?.opacity).toBe(1);
    const rowKey = landedId.slice("turn-bubble-".length);
    expect(app.viewStyle(`id:turn-actions-${rowKey}`)?.opacity).toBe(1);

    await maybeShot(app, `shots/send-flight-landed-${appearance}.png`);
  }
}, 120_000);

test("reduced motion skips the flight and shows the bubble at rest immediately", async () => {
  const app = await launchDesktop({ reducedMotion: true, clock: true });
  await seedExistingThread(app);
  const beforeBubbles = new Set(findBubbleIds(app.layoutTree()));

  await app.type("id:composer-input", "Instant bubble under reduced motion");
  await app.waitFor("id:composer-send", { timeout: 15_000 });
  await app.press("id:composer-send");

  await app.waitUntil(
    () => findBubbleIds(app.layoutTree()).some((id) => !beforeBubbles.has(id)),
    { timeout: 15_000 },
  );
  expect(app.shows("id:send-flight-words")).toBe(false);
  const newestId = findBubbleIds(app.layoutTree()).find((id) => !beforeBubbles.has(id))!;
  expect(app.viewStyle(`id:${newestId}`)?.opacity).toBe(1);
}, 90_000);

test("prompts with inline code skip the flight and render directly", async () => {
  const app = await launchDesktop({ clock: true });
  await seedExistingThread(app);
  const beforeBubbles = new Set(findBubbleIds(app.layoutTree()));

  await app.type("id:composer-input", "Check `git status` first");
  await app.waitFor("id:composer-send", { timeout: 15_000 });
  await app.press("id:composer-send");

  await app.waitUntil(
    () => findBubbleIds(app.layoutTree()).some((id) => !beforeBubbles.has(id)),
    { timeout: 15_000 },
  );
  expect(app.shows("id:send-flight-words")).toBe(false);
  const newestId = findBubbleIds(app.layoutTree()).find((id) => !beforeBubbles.has(id))!;
  expect(app.viewStyle(`id:${newestId}`)?.opacity).toBe(1);
}, 90_000);

test("iOS and Android thread panes fly sent words into their bubble and land cleanly", async () => {
  for (const mobilePlatform of ["ios", "android"] as const) {
    const app = await open("./support/mobile-send-flight-probe.tsx", {
      platform: mobilePlatform,
      width: 412,
      height: 844,
      network: "live",
      clock: {},
    });
    const clock = app.clock;
    if (clock === null) throw new Error("manual clock unavailable");
    await app.waitFor("id:composer-input", { timeout: 30_000 });
    await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30_000 });
    await app.wait(200);

    await seedExistingThread(app);
    const beforeBubbles = new Set(findBubbleIds(app.layoutTree()));

    await app.type("id:composer-input", "Flying on mobile");
    await app.waitFor("id:composer-send", { timeout: 15_000 });
    await clock.pause();
    await app.press("id:composer-send");

    await app.waitFor("id:send-flight-words", { timeout: 15_000 });
    await clock.runFor(100);
    expect(app.shows("id:send-flight-words")).toBe(true);
    expect(app.shows("id:send-flight-pill")).toBe(true);

    const newBubbles = findBubbleIds(app.layoutTree()).filter((id) => !beforeBubbles.has(id));
    expect(newBubbles.length).toBeGreaterThan(0);
    const newestId = newBubbles[newBubbles.length - 1]!;
    expect(app.viewStyle(`id:${newestId}`)?.opacity).toBe(0);

    await clock.runFor(950);
    await app.waitUntil(() => !app.shows("id:send-flight-words"), { timeout: 5_000 });
    const landedId = findBubbleIds(app.layoutTree()).filter((id) => !beforeBubbles.has(id)).pop()!;
    expect(app.viewStyle(`id:${landedId}`)?.opacity).toBe(1);
  }
}, 120_000);
