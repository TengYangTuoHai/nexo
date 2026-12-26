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

function rect(app: App, selector: string) {
  const box = app.layout(selector);
  if (box === null) throw new Error(`${selector} is not laid out`);
  return box;
}

test("a phone's composer is one pill line until the draft needs a second", async () => {
  for (const platform of ["ios", "android"] as const) {
    const app = await open("./support/composer-compact-probe.tsx", {
      platform,
      network: "live",
    });
    await app.waitFor("id:composer-input", { timeout: 60000 });
    await app.wait(500);

    const card = rect(app, "id:composer-card");
    const attach = rect(app, "id:composer-attach");
    const input = rect(app, "id:composer-input");
    const model = rect(app, "id:model-control");
    const logo = rect(app, "id:model-logo");
    const send = rect(app, "id:composer-send");
    expect(card.height).toBeLessThanOrEqual(52);
    /* The input is the card's own field: its frame spans the row in both
     * states, so the row can morph under a dictation without resizing it. The
     * controls sit over its ends and the text is inset past them. */
    expect(Math.abs(input.width - card.width)).toBeLessThanOrEqual(2);
    expect(attach.x).toBeGreaterThanOrEqual(card.x);
    expect(attach.x + attach.width).toBeLessThanOrEqual(model.x + 1);
    expect(model.x + model.width).toBeLessThanOrEqual(send.x + 1);
    if (platform === "android") {
      expect(send.x - (model.x + model.width)).toBeGreaterThanOrEqual(5);
    }
    expect(send.x + send.width).toBeLessThanOrEqual(card.x + card.width + 1);
    /* Android's compact agent circle carries right padding, leaving a visible
     * gutter between it and the action. */
    expect(send.x - (logo.x + logo.width)).toBeGreaterThanOrEqual(5.5);
    /* One line of text, centered in the pill by the row around it. */
    expect(input.height).toBeLessThanOrEqual(24);
    expect(Math.abs((input.y + input.height / 2) - (card.y + card.height / 2))).toBeLessThanOrEqual(1);
    expect(Math.abs((attach.y + attach.height / 2) - (input.y + input.height / 2))).toBeLessThanOrEqual(2);
    expect(Math.abs((model.y + model.height / 2) - (input.y + input.height / 2))).toBeLessThanOrEqual(2);
    expect(Math.abs((send.y + send.height / 2) - (input.y + input.height / 2))).toBeLessThanOrEqual(2);
    await maybeShot(app, `shots/composer-compact-${platform}.png`);

    /* Wrapping to a second line restores the card: the input takes the card's
     * width on its own row, the controls drop to the footer under it. */
    await app.type("id:composer-input", "A draft long enough to wrap over more than one line of the narrow composer row.");
    await app.wait(400);
    const grown = rect(app, "id:composer-card");
    const grownInput = rect(app, "id:composer-input");
    const grownAttach = rect(app, "id:composer-attach");
    expect(grown.height).toBeGreaterThan(card.height + 20);
    expect(grownInput.y + grownInput.height).toBeLessThanOrEqual(grownAttach.y + 1);
    expect(Math.abs(grownInput.width - input.width)).toBeLessThanOrEqual(1);
    expect(grownInput.height).toBeGreaterThan(input.height);
    await maybeShot(app, `shots/composer-compact-${platform}-grown.png`);

    /* Deleting back to one line returns to the pill. */
    const typed = app.value("id:composer-input") ?? "";
    for (let i = 0; i < typed.length; i += 1) await app.keyboard.press("backspace");
    await app.wait(400);
    expect(app.shows("id:composer-input")).toBe(true);
    const back = rect(app, "id:composer-card");
    expect(back.height).toBeLessThanOrEqual(52);
  }
}, 120_000);
