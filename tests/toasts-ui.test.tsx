/** The window's toast notifications: command/connection failures, a refused
 * draft and a startup failure all use the one stack; desktop places it in the
 * bottom-right corner, and clearing the state clears its toast. */
import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

async function shot(app: App, path: string): Promise<void> {
  try {
    await app.screenshot(path);
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes("needs a real platform")) return;
    throw error;
  }
}

for (const appearance of ["light", "dark"] as const) {
  test(`window notifications are bottom-right toasts in the ${appearance} appearance`, async () => {
    const app = await open("./support/toasts-probe.tsx", {
      platform: "macos",
      width: 1000,
      height: 720,
      colorScheme: appearance,
    });
    await app.waitFor("id:probe");

    /* The old inline window bar is gone; the notification is the toast card. */
    await app.press("id:probe-connection");
    await app.waitFor("id:connection-error");
    expect(app.texts()).toContain("The server is busy; try again once it settles.");
    const toast = app.layout("id:connection-error");
    expect(toast).not.toBeNull();
    expect(toast!.x + toast!.width).toBeGreaterThan(960);
    expect(toast!.y + toast!.height).toBeGreaterThan(680);
    await app.wait(300);
    await shot(app, `shots/toast-connection-${appearance}.png`);

    /* The state's own clear removes the toast (its exit transition comes first). */
    await app.press("id:probe-connection-clear");
    await app.waitFor("id:connection-error", { state: "gone", timeout: 2000 });
    expect(app.texts()).not.toContain("The server is busy; try again once it settles.");

    /* A refused draft is a toast too, identified by the id its old inline
     * notice carried. Three characters over measures the over-limit wording. */
    await app.press("id:probe-draft");
    await app.waitFor("id:composer-notice");
    expect(app.texts()).toContain("Prompt is 3 characters over the 120,000-character limit. Shorten or split it before sending.");
    await app.wait(300);
    await shot(app, `shots/toast-composer-${appearance}.png`);
    await app.press("id:probe-draft-clear");
    await app.waitFor("id:composer-notice", { state: "gone", timeout: 2000 });

    /* A startup failure keeps its two next steps on the toast. */
    await app.press("id:probe-startup");
    await app.waitFor("id:startup-failure");
    expect(app.shows("id:startup-retry")).toBe(true);
    expect(app.shows("id:startup-copy-details")).toBe(true);
    await app.wait(300);
    await shot(app, `shots/toast-startup-${appearance}.png`);
    await app.press("id:probe-startup-clear");
    await app.waitFor("id:startup-failure", { state: "gone", timeout: 2000 });

    app.dispose();
  });
}

test("a toast's close button dismisses it while its state remains", async () => {
  const app = await open("./support/toasts-probe.tsx", { platform: "macos", width: 1000, height: 720 });
  await app.waitFor("id:probe");
  await app.press("id:probe-connection");
  await app.waitFor("id:connection-error");
  await app.press("id:connection-error >> id:toast-close");
  await app.waitFor("id:connection-error", { state: "gone", timeout: 2000 });
  app.dispose();
});

for (const device of [
  { name: "ios", platform: "ios" as const, width: 390, height: 844 },
  { name: "android", platform: "android" as const, width: 412, height: 915 },
]) {
  test(`a phone shows the same notification as a capsule across the width (${device.name})`, async () => {
    let app: App;
    try {
      app = await open("./support/toasts-probe.tsx", {
        platform: device.platform,
        width: device.width,
        height: device.height,
        colorScheme: "light",
      });
    } catch (error: unknown) {
      if (!(error instanceof Error) || !error.message.includes("unsupported on --target")) throw error;
      app = await open("./support/toasts-probe.tsx", { platform: device.platform, colorScheme: "light" });
    }
    await app.waitFor("id:probe");
    await app.press("id:probe-connection");
    await app.waitFor("id:connection-error");

    const viewport = app.layout("id:probe");
    const toast = app.layout("id:connection-error");
    expect(viewport).not.toBeNull();
    expect(toast).not.toBeNull();
    expect(toast!.x).toBeGreaterThanOrEqual(8);
    expect(toast!.x + toast!.width).toBeLessThanOrEqual(viewport!.width - 8);
    expect(toast!.width).toBeGreaterThan(viewport!.width - 40);
    expect(toast!.height).toBeGreaterThanOrEqual(44);
    /* Above the bottom composer's reach, not on top of the controls it covers. */
    expect(toast!.y + toast!.height).toBeLessThanOrEqual(viewport!.height - 90);
    await app.wait(300);
    await shot(app, `shots/toast-phone-${device.name}.png`);
    app.dispose();
  });
}

test("a toast with a timeout leaves after its time", async () => {
  const app = await open("./support/toasts-probe.tsx", {
    platform: "macos",
    width: 1000,
    height: 720,
    clock: {},
  });
  await app.waitFor("id:probe");
  await app.press("id:probe-timed");
  await app.waitFor("text:Copied");
  expect(app.texts()).toContain("The prompt is on the clipboard.");
  if (app.clock === null) throw new Error("the run has no clock to move");
  await app.clock.runFor(1500);
  await app.waitFor("text:Copied", { state: "gone", timeout: 2000 });
  app.dispose();
});
