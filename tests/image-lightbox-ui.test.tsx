/** The transcript's picture lightbox: one frame centred on the screen with the
 * picture inside it, and a press anywhere off the picture closing it. Headless
 * runs the shape at four screen sizes; a real platform runs it once, filling the
 * device's own screen — which is also what the screenshots show. */
import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

const PROBE = "./support/image-lightbox-probe.tsx";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Opens the probe at a screen size. A real run answers for what its platform
 * cannot give: another platform (`skip`), or a phone's own screen (`device`). */
async function openAt(
  platform: "ios" | "android" | "macos",
  width: number,
  height: number,
): Promise<{ kind: "open"; app: App } | { kind: "skip" } | { kind: "device" }> {
  try {
    return { kind: "open", app: await open(PROBE, { platform, width, height }) };
  } catch (error: unknown) {
    const why = message(error);
    if (!why.includes("unsupported on --target")) throw error;
    return { kind: why.includes("`platform`") ? "skip" : "device" };
  }
}

async function settled(app: App): Promise<App> {
  await app.waitFor("id:image-lightbox-image", { timeout: 15000 });
  /* The frame the picture fits into is measured through a layout pass, and a
   * real host only paints the picture after decoding it; let both settle. */
  await app.wait(1500);
  return app;
}

function rect(app: App, selector: string) {
  const box = app.layout(selector);
  if (box === null) throw new Error(`${selector} is not laid out`);
  return box;
}

test("the picture sits centred in its frame on a phone, a tablet and a desktop", async () => {
  const screens = [
    { platform: "ios", width: 390, height: 844, name: "phone" },
    { platform: "ios", width: 1024, height: 1366, name: "tablet" },
    { platform: "android", width: 412, height: 915, name: "android" },
    { platform: "macos", width: 1100, height: 820, name: "desktop" },
  ] as const;

  const opened: { app: App; name: string; sized: boolean }[] = [];
  for (const screen of screens) {
    const attempt = await openAt(screen.platform, screen.width, screen.height);
    if (attempt.kind === "skip") continue;
    if (attempt.kind === "device") {
      /* This run is on one real device: its shape is the device's own, so it is
       * checked and shot once, at that size. */
      opened.push({ app: await settled(await open(PROBE)), name: "device", sized: false });
      break;
    }
    opened.push({ app: await settled(attempt.app), name: screen.name, sized: true });
  }

  for (const { app, name, sized } of opened) {
    const surface = rect(app, "id:image-lightbox-surface");
    const picture = rect(app, "id:image-lightbox-image");

    /* The picture keeps its own square ratio, scaled into the frame the
     * lightbox keeps for it, and centred in that frame. */
    expect(Math.abs(picture.width / picture.height - 1)).toBeLessThan(0.02);
    expect(Math.abs(picture.x + picture.width / 2 - (surface.x + surface.width / 2))).toBeLessThanOrEqual(1);
    /* A device's frame is the safe area's, which sits lower from the top than
     * from the bottom; headless has no insets, so there it is dead centre. */
    expect(Math.abs(picture.y + picture.height / 2 - (surface.y + surface.height / 2))).toBeLessThanOrEqual(
      sized ? 1 : 40,
    );

    /* It stays inside the frame, with the margins the lightbox keeps. */
    expect(picture.x).toBeGreaterThan(surface.x);
    expect(picture.y).toBeGreaterThan(surface.y);
    expect(picture.x + picture.width).toBeLessThan(surface.x + surface.width);
    expect(picture.y + picture.height).toBeLessThan(surface.y + surface.height);

    try {
      await app.screenshot(`shots/image-lightbox-${name}.png`);
    } catch (error: unknown) {
      if (!message(error).includes("needs a real platform")) throw error;
    }
    app.dispose();
  }
});

test("a press off the picture closes the lightbox, a press on it does not", async () => {
  for (const screen of [
    { platform: "ios", width: 390, height: 844 },
    { platform: "macos", width: 1100, height: 820 },
  ] as const) {
    const attempt = await openAt(screen.platform, screen.width, screen.height);
    if (attempt.kind === "skip") continue;
    const app = await settled(
      attempt.kind === "open" ? attempt.app : (await open(PROBE)),
    );

    /* Pressing the enlarged picture is not dismissing it: the whole point of
     * the lightbox is looking at it. */
    await app.press("id:image-lightbox-image");
    await app.wait(200);
    expect(app.shows("id:image-lightbox")).toBe(true);

    /* Anything the picture does not cover — the letterbox beside it, the scrim
     * around it — is a way out. */
    await app.press("id:image-lightbox-surface", { position: { x: 4, y: 4 } });
    await app.waitFor("id:image-lightbox", { state: "gone", timeout: 5000 });
    app.dispose();
  }
});
