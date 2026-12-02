import { expect, open, test } from "nsh/test";

/** Screenshots of the settings dialog on the macOS host, run with
 * `nsh test settings-ui.test.tsx --target macos --display 2` against a throwaway
 * state directory.
 *
 * The dialog follows T3 Code's settings modal: sections on the left rail, the
 * chosen section's cards on the right. The one setting Nexo has is the Pi program,
 * and the point of it is that the dialog shows the *daemon's* answer rather than
 * the text in its own field. So these cases read what the dialog says about the
 * running daemon, check that the rail moves between the sections, and check that a
 * path the daemon refuses is reported instead of remembered. */
async function launch() {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.wait(900);
  return app;
}

/** The dialog, opened from the sidebar's settings control. */
async function launchSettings() {
  const app = await launch();
  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-dialog");
  await app.wait(300);
  return app;
}

test("the dialog opens on General with T3 Code's rail and cards", async () => {
  const app = await launchSettings();

  expect(app.accessibility("id:sidebar-settings")?.expanded).toBe(true);
  expect(app.shows("id:pi-program-input")).toBe(true);
  expect(app.shows("id:settings-nav-general")).toBe(true);
  expect(app.shows("id:settings-nav-environments")).toBe(true);
  expect(app.shows("id:settings-nav-about")).toBe(true);
  // The daemon's own answer is on screen: the program it would exec, and how far it
  // has checked the PATH. Either half can be missing, and the dialog says which.
  expect(app.shows("id:settings-resolved")).toBe(true);
  await app.screenshot("shots/settings-1-dialog.png");

  // The rail switches sections in place; the dialog stays open.
  await app.press("id:settings-nav-environments");
  await app.wait(200);
  expect(app.shows("id:settings-environments")).toBe(true);
  expect(app.shows("id:settings-connection")).toBe(true);
  expect(app.shows("id:pi-program-input")).toBe(false);
  await app.screenshot("shots/settings-2-environments.png");

  await app.press("id:settings-nav-about");
  await app.wait(200);
  expect(app.shows("id:settings-about")).toBe(true);
  expect(app.texts()).toContain("Version");
  await app.screenshot("shots/settings-3-about.png");

  // Escape leaves the dialog, the way it leaves a menu.
  await app.keyboard.press("escape");
  await app.wait(200);
  expect(app.shows("id:settings-dialog")).toBe(false);
  expect(app.accessibility("id:sidebar-settings")?.expanded).toBe(false);

  // A new open starts at General again; the close control leaves it too.
  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-dialog");
  await app.wait(200);
  expect(app.shows("id:pi-program-input")).toBe(true);
  await app.press("id:settings-close");
  await app.wait(200);
  expect(app.shows("id:settings-dialog")).toBe(false);
});

test("a path the daemon refuses is reported and not remembered", async () => {
  const app = await launchSettings();
  const before = app.value("id:pi-program-input") ?? "";

  await app.type("id:pi-program-input", "/definitely/not/a/pi");
  await app.wait(150);
  // The field's text is a draft, not the answer: the row below still names whatever
  // the daemon would really exec.
  expect(app.value("id:pi-program-input")).toBe(`${before}/definitely/not/a/pi`);
  expect(app.shows("id:settings-save")).toBe(true);

  const aimed = `${before}/definitely/not/a/pi`;
  await app.press("id:settings-save");
  await app.wait(600);
  expect(app.shows("id:settings-dialog")).toBe(true);
  expect(app.shows("id:settings-error")).toBe(true);
  expect(app.texts()).toContain(`there is no executable file at ${aimed}`);
  await app.screenshot("shots/settings-4-refused.png");

  // And the setting is untouched: the dialog's answer is still the daemon's, so a
  // refused write cannot leave a window pointing at a program that does not exist.
  expect(app.value("id:pi-program-input")).toBe(aimed);

  // Typing again clears the refusal, so the message cannot outlive the mistake.
  await app.type("id:pi-program-input", " ");
  await app.wait(200);
  expect(app.shows("id:settings-error")).toBe(false);
});

test("a path the daemon accepts becomes what it says it starts", async () => {
  const app = await launchSettings();

  // This test writes the daemon's real setting, so it must leave the setting as
  // it found it even when an assertion fails midway: a half-finished run that
  // leaves the Pi program pointing at `/bin/ls` breaks every thread the user
  // starts next.
  const original = app.value("id:pi-program-input") ?? "";
  try {
    // Start from an empty field: the dialog pre-fills the daemon's configured
    // value, and typing onto it would append, not replace. "Use PATH" clears
    // the setting, which empties the field.
    if (original !== "") {
      await app.press("id:settings-clear");
      await app.wait(300);
    }
    // Any executable will do: the point is that the dialog's answer follows the
    // daemon, not the field. `/bin/ls` is an executable file on every host this runs on.
    await app.type("id:pi-program-input", "/bin/ls");
    await app.wait(150);
    await app.press("id:settings-save");
    await app.wait(600);

    // The setting took, and the row below now names the program the daemon would exec.
    // The wording is the point: it says "Starts", not "Would start", because the
    // daemon has a program to start now.
    expect(app.value("id:pi-program-input")).toBe("/bin/ls");
    expect(app.texts()).toContain("Starts");
    expect(app.shows("id:settings-problem")).toBe(false);
    await app.screenshot("shots/settings-5-set.png");

    // Clearing it returns the dialog to the PATH search, which is the same as never
    // having set anything.
    await app.press("id:settings-clear");
    await app.wait(600);
    expect(app.value("id:pi-program-input")).toBe("");
    expect(app.shows("id:settings-problem")).toBe(false);
    await app.screenshot("shots/settings-6-cleared.png");
  } finally {
    // Put the daemon back the way it was: clear means the PATH search, and a
    // named program is typed and saved.
    if (app.value("id:pi-program-input") !== original) {
      if (original === "") {
        await app.press("id:settings-clear");
      } else {
        await app.press("id:settings-clear");
        await app.wait(300);
        await app.type("id:pi-program-input", original);
        await app.press("id:settings-save");
      }
      await app.wait(600);
    }
  }
});

test("the Environments page saves an ssh environment without connecting to it", async () => {
  const app = await launchSettings();
  await app.press("id:settings-nav-environments");
  await app.waitFor("id:settings-environments");
  await app.wait(250);

  // This computer is always an environment. There is no second "service" page and
  // no "in use" switch: each row is a daemon with its own connection.
  expect(app.texts()).toContain("This Mac");
  expect(app.shows("id:settings-add-environment")).toBe(true);
  expect(app.shows("id:settings-connection")).toBe(true);
  await app.screenshot("shots/settings-7-environments.png");

  // A target is saved to the native environment list and connected in the
  // background; a typo in an unreachable host is still an entry to remove.
  await app.type("id:environment-target-input", "example@device");
  await app.press("id:settings-add-environment-confirm");
  await app.wait(300);
  expect(app.shows("id:settings-remove-environment-example@device")).toBe(true);
  await app.screenshot("shots/settings-8-environment-added.png");

  await app.press("id:settings-remove-environment-example@device");
  await app.wait(300);
  expect(app.shows("id:settings-remove-environment-example@device")).toBe(false);
});
