import { expect, open, test } from "nsh/test";
import { startLocalTestThread } from "./support/test-new-thread";

/** The access permission control on the macOS host: the modes menu opened from
 * the model picker's footer and the composer's chip, and by the `composer.mode`
 * shortcut. Each row carries the mode's mark, its name and what choosing it does,
 * as the app's other menus do.
 *
 * The mode is the thread's: the daemon answers an agent's permission asks
 * according to the row, and `tests/workmode-ui.test.tsx` covers what that means
 * for a DeepSeek Harness thread. Pi enforces nothing, so what this checks is the
 * control a Pi thread offers. It opens the real app and creates a thread for the
 * picker, so run it against a state directory of its own and remove it afterwards:
 * `NEXO_STATE_DIR=$(mktemp -d) nsh test permissions-ui.test.tsx --target macos --display 2`. */
async function launch(storage?: Record<string, string>) {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
    storage,
  });
  await app.waitFor("id:composer-input");
  await app.waitFor("id:model-control", { timeout: 15000 });
  await app.wait(1000);
  return app;
}

/** A thread of its own, which the model picker needs to open at all. */
async function launchWithThread() {
  const app = await launch();
  await startLocalTestThread(app);
  await app.wait(500);
  await app.wait(500);
  return app;
}

/** T3 Code's modes, without `auto`: a provider's own review has no Pi equivalent. */
const MODES = ["supervised", "autoAcceptEdits", "fullAccess"];

function optionCount(app: Awaited<ReturnType<typeof launch>>): number {
  return MODES.filter((mode) => app.shows(`id:permission-option-${mode}`)).length;
}

test("the picker's footer opens the permission selector", async () => {
  const app = await launchWithThread();
  expect(app.accessibility("id:model-control")?.expanded).toBe(false);
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  expect(app.accessibility("id:model-control")?.expanded).toBe(true);
  await app.waitFor("id:picker-permissions");
  await app.wait(400);

  /* The footer names the mode the thread runs with, right-aligned under the
   * three columns, which is where T3 Code puts its permissions trigger. */
  expect(app.shows("label:Permissions: Full access")).toBe(true);
  await app.screenshot("shots/perm-1-picker-footer.png");

  await app.press("id:picker-permissions");
  await app.waitFor("id:picker-permissions-menu");
  /* The modes are the daemon's answer now, so the sheet fills when it arrives. */
  await app.waitFor("id:permission-option-supervised", { timeout: 15000 });
  await app.wait(250);
  expect(optionCount(app)).toBe(3);
  expect(app.shows("text:Permissions")).toBe(true);
  /* Every row carries its name and what choosing it does, as the app's other
   * menus do; the check marks the mode the thread runs. */
  expect(app.shows("text:Supervised")).toBe(true);
  expect(app.shows("text:Ask before commands and file changes.")).toBe(true);
  expect(app.shows("text:Auto-accept edits")).toBe(true);
  expect(app.shows("text:Full access")).toBe(true);
  expect(app.shows("text:Allow commands and edits without prompts.")).toBe(true);
  await app.screenshot("shots/perm-2-selector.png");

  /* Hovering moves the row highlight without picking it. */
  await app.hover("id:permission-option-supervised");
  await app.wait(250);
  await app.screenshot("shots/perm-3-preview.png");

  /* A pick closes the selector and leaves the picker open, its footer naming the
   * new mode. */
  await app.press("id:permission-option-supervised");
  await app.wait(250);
  expect(app.shows("id:picker-permissions-menu")).toBe(false);
  expect(app.shows("id:model-picker")).toBe(true);
  expect(app.shows("label:Permissions: Supervised")).toBe(true);

  /* The context strip carries the composer's standing mode control. */
  await app.keyboard.press("escape");
  await app.wait(250);
  expect(app.shows("id:model-picker")).toBe(false);
  expect(app.accessibility("id:model-control")?.expanded).toBe(false);
  expect(app.shows("id:permissions-control")).toBe(true);
  expect(app.shows("label:Permissions: Supervised")).toBe(true);
  await app.screenshot("shots/perm-4-composer-chip.png");

  /* The context strip keeps the current mode visible, including the default. */
  await app.press("id:permissions-control");
  await app.waitFor("id:permissions-menu");
  await app.press("id:permission-option-fullAccess");
  await app.wait(250);
  expect(app.shows("label:Permissions: Full access")).toBe(true);
});

test("the shortcut opens the selector against the composer", async () => {
  const app = await launch();
  /* The context strip names the mode even before the first thread exists. */
  expect(app.shows("id:permissions-control")).toBe(true);
  expect(app.shows("label:Permissions: Full access")).toBe(true);
  expect(app.accessibility("id:permissions-control")?.expanded).toBe(false);

  await app.keyboard.press("mod+shift+a");
  await app.waitFor("id:permissions-menu");
  expect(app.accessibility("id:permissions-control")?.expanded).toBe(true);
  await app.wait(250);
  expect(optionCount(app)).toBe(3);
  expect(app.shows("text:Allow commands and edits without prompts.")).toBe(true);
  await app.screenshot("shots/perm-5-shortcut.png");

  /* Up walks the rows from the mode the thread runs and stops at the first one;
   * Return takes the highlighted row. */
  await app.keyboard.press("up");
  await app.keyboard.press("up");
  await app.wait(200);
  await app.keyboard.press("enter");
  await app.wait(250);
  expect(app.shows("id:permissions-menu")).toBe(false);
  expect(app.accessibility("id:permissions-control")?.expanded).toBe(false);
  expect(app.shows("label:Permissions: Supervised")).toBe(true);
  await app.screenshot("shots/perm-6-shortcut-picked.png");

  /* The same key closes an open selector before it opens anything else. */
  await app.keyboard.press("mod+shift+a");
  await app.waitFor("id:permissions-menu");
  await app.keyboard.press("mod+shift+a");
  await app.wait(250);
  expect(app.shows("id:permissions-menu")).toBe(false);
});

test("Escape closes the selector before the picker under it", async () => {
  const app = await launchWithThread();
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("id:picker-permissions");
  await app.press("id:picker-permissions");
  await app.waitFor("id:picker-permissions-menu");

  /* One Escape leaves the selector, the next the picker: the top overlay is the
   * one the key closes. */
  await app.keyboard.press("escape");
  await app.wait(250);
  expect(app.shows("id:picker-permissions-menu")).toBe(false);
  expect(app.shows("id:model-picker")).toBe(true);

  await app.keyboard.press("escape");
  await app.wait(250);
  expect(app.shows("id:model-picker")).toBe(false);
});

test("the keys of the picker's selector pick a mode, not a model", async () => {
  const app = await launchWithThread();
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitFor("id:picker-permissions");
  await app.press("id:picker-permissions");
  await app.waitFor("id:picker-permissions-menu");

  /* Up moves to the mode beside the default; Return takes it and leaves the
   * picker open. Without the picker yielding its own Return, this would have
   * picked the model row under the cursor and closed the popover. */
  await app.keyboard.press("up");
  await app.wait(200);
  await app.keyboard.press("enter");
  await app.wait(250);
  expect(app.shows("id:picker-permissions-menu")).toBe(false);
  expect(app.shows("id:model-picker")).toBe(true);
  expect(app.shows("label:Permissions: Auto-accept edits")).toBe(true);
});

test("a picked work mode starts the next thread", async () => {
  const app = await launch();
  await startLocalTestThread(app);

  await app.keyboard.press("mod+shift+a");
  await app.waitFor("id:permissions-menu");
  await app.press("id:permission-option-supervised");
  await app.waitFor("id:permissions-control");
  await app.waitFor("label:Permissions: Supervised");

  const stored = JSON.parse(app.storage()["session_preference"] ?? "{}") as {
    workModes?: Record<string, string>;
  };
  expect(stored.workModes?.pi).toBe("supervised");

  await startLocalTestThread(app);
  await app.waitFor("id:permissions-control", { timeout: 15000 });
  expect(app.shows("label:Permissions: Supervised")).toBe(true);
  await app.screenshot("shots/perm-7-next-thread.png");
}, 120_000);

test("a stored work mode survives a relaunch", async () => {
  const app = await launch({
    session_preference: JSON.stringify({ workModes: { pi: "supervised" } }),
  });
  await startLocalTestThread(app);
  await app.waitFor("id:permissions-control", { timeout: 15000 });
  expect(app.shows("label:Permissions: Supervised")).toBe(true);
});
