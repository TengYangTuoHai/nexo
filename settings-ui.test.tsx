import { expect, open, test } from "nsh/test";

/** Screenshots of the settings panel on the macOS host, run with
 * `nsh test settings-ui.test.tsx --target macos --display 2` against a throwaway
 * state directory.
 *
 * The panel is the GUI's only way to say which Pi the daemon starts, and the whole
 * point of it is that it shows the *daemon's* answer rather than the text in its own
 * field. So these cases read what the panel says about the running daemon, and check
 * that a path the daemon refuses is reported instead of remembered. */
async function launch() {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");
  await app.wait(900);
  return app;
}

/** The panel, opened from the sidebar's control. */
async function launchSettings() {
  const app = await launch();
  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-panel");
  await app.wait(300);
  return app;
}

test("the panel shows what the daemon would start, not what the field says", async () => {
  const app = await launchSettings();

  expect(app.shows("id:pi-program-input")).toBe(true);
  // The daemon's own answer is on screen: the program it would exec, and how far it
  // has checked the PATH. Either half can be missing, and the panel says which.
  expect(app.shows("id:settings-resolved")).toBe(true);
  await app.screenshot("shots/settings-1-panel.png");

  // Escape leaves the panel before it does anything else, the way it leaves a menu.
  await app.keyboard.press("escape");
  await app.wait(200);
  expect(app.shows("id:settings-panel")).toBe(false);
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
  expect(app.shows("id:settings-panel")).toBe(true);
  expect(app.shows("id:settings-error")).toBe(true);
  expect(app.texts()).toContain(`there is no executable file at ${aimed}`);
  await app.screenshot("shots/settings-2-refused.png");

  // And the setting is untouched: the panel's answer is still the daemon's, so a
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
    // Start from an empty field: the panel pre-fills the daemon's configured
    // value, and typing onto it would append, not replace. "Use PATH" clears
    // the setting, which empties the field.
    if (original !== "") {
      await app.press("id:settings-clear");
      await app.wait(300);
    }
    // Any executable will do: the point is that the panel's answer follows the daemon,
    // not the field. `/bin/ls` is an executable file on every host this runs on.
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
    await app.screenshot("shots/settings-3-set.png");

    // Clearing it returns the panel to the PATH search, which is the same as never
    // having set anything.
    await app.press("id:settings-clear");
    await app.wait(600);
    expect(app.value("id:pi-program-input")).toBe("");
    expect(app.shows("id:settings-problem")).toBe(false);
    await app.screenshot("shots/settings-4-cleared.png");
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
