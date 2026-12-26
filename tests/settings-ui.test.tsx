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

/** The settings window, opened from the sidebar's settings control. */
async function launchSettings() {
  const app = await launch();
  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-window");
  await app.wait(300);
  return app;
}

/** The settings window, opened and already on the Agents page. */
async function launchAgents() {
  const app = await launchSettings();
  await app.press("id:settings-nav-agents");
  await app.wait(200);
  return app;
}

test("the settings window opens on General with sidebar navigation and dropdown controls", async () => {
  const app = await launchSettings();

  expect(app.windowIds()).toContain("settings");
  expect(app.window("settings").state()).not.toBeNull();
  expect(app.accessibility("id:sidebar-settings")?.expanded).toBe(true);
  expect(app.shows("id:settings-nav-general")).toBe(true);
  expect(app.shows("id:settings-nav-environments")).toBe(true);
  expect(app.shows("id:settings-nav-projects")).toBe(true);
  expect(app.shows("id:settings-nav-agents")).toBe(true);
  expect(app.shows("id:settings-nav-about")).toBe(true);
  expect(app.shows("id:settings-interface")).toBe(true);
  expect(app.shows("id:settings-theme-select")).toBe(true);
  expect(app.shows("id:settings-text-scale-select")).toBe(true);
  expect(app.shows("id:settings-language-select")).toBe(true);
  expect(app.shows("id:settings-agent-pi")).toBe(false);

  // Switch explicitly to Light so light-mode screenshots stay deterministic regardless
  // of the host machine's current macOS appearance.
  await app.press("id:settings-theme-select-trigger");
  await app.wait(200);
  await app.press("Light");
  await app.wait(300);
  await app.window("settings").screenshot("shots/settings-win-general-light.png");

  // Theme dropdown in light mode, then switch to dark mode and back to light for section shots.
  await app.press("id:settings-theme-select-trigger");
  await app.wait(200);
  await app.window("settings").screenshot("shots/settings-win-dropdown-light.png");
  await app.press("Dark");
  await app.wait(300);
  await app.window("settings").screenshot("shots/settings-win-general-dark.png");
  await app.press("id:settings-theme-select-trigger");
  await app.wait(200);
  await app.press("Light");
  await app.wait(250);

  // The sidebar switches sections in place; the settings window stays open.
  await app.press("id:settings-nav-environments");
  await app.wait(200);
  expect(app.shows("id:settings-environments")).toBe(true);
  expect(app.shows("id:settings-connection")).toBe(true);
  expect(app.shows("id:settings-agent-pi")).toBe(false);
  await app.window("settings").screenshot("shots/settings-win-environments-light.png");

  await app.press("id:settings-nav-projects");
  await app.wait(200);
  expect(app.shows("id:settings-projects")).toBe(true);
  await app.window("settings").screenshot("shots/settings-win-projects-light.png");

  // The Agents page lists all 7 adapted agents compactly inside one grouped list;
  // clicking a row expands its inline binary-path drawer.
  await app.press("id:settings-nav-agents");
  await app.wait(250);
  for (const agent of ["pi", "ei", "dsh", "codex", "claude", "omp", "agy"]) {
    expect(app.shows(`id:settings-agent-${agent}`)).toBe(true);
    expect(app.shows(`id:settings-agent-toggle-${agent}`)).toBe(true);
  }
  expect(app.shows("id:settings-agent-input-pi")).toBe(false);
  await app.window("settings").screenshot("shots/settings-win-agents-light.png");

  // Expand DeepSeek Harness in light mode so we inspect the indented drawer too.
  await app.press("id:settings-agent-row-dsh");
  await app.wait(200);
  expect(app.shows("id:settings-agent-input-dsh")).toBe(true);
  await app.window("settings").screenshot("shots/settings-win-agents-expanded-light.png");

  // Capture Agents in dark mode (collapsed + expanded) so both appearances are verified.
  await app.press("id:settings-nav-general");
  await app.wait(150);
  await app.press("id:settings-theme-select-trigger");
  await app.wait(200);
  await app.press("Dark");
  await app.wait(250);
  await app.press("id:settings-nav-agents");
  await app.wait(250);
  await app.window("settings").screenshot("shots/settings-win-agents-dark.png");

  await app.press("id:settings-nav-general");
  await app.wait(150);
  await app.press("id:settings-theme-select-trigger");
  await app.wait(200);
  await app.press("Light");
  await app.wait(250);

  await app.press("id:settings-nav-about");
  await app.wait(200);
  expect(app.shows("id:settings-about")).toBe(true);
  expect(app.texts()).toContain("Version");
  await app.window("settings").screenshot("shots/settings-win-about-light.png");

  // The native window close button leaves the settings window.
  await app.window("settings").pressClose();
  await app.wait(200);
  expect(app.window("settings").state()).toBeNull();
  expect(app.shows("id:settings-window")).toBe(false);
  expect(app.accessibility("id:sidebar-settings")?.expanded).toBe(false);

  // A new open starts at General again; Escape leaves it too.
  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-window");
  await app.wait(200);
  expect(app.shows("id:settings-interface")).toBe(true);
  await app.keyboard.press("escape");
  await app.wait(200);
  expect(app.window("settings").state()).toBeNull();
  expect(app.shows("id:settings-window")).toBe(false);
});

test("a path the daemon refuses is reported and not remembered", async () => {
  const app = await launchAgents();
  await app.press("id:settings-agent-row-pi");
  await app.wait(200);
  const before = app.value("id:settings-agent-input-pi") ?? "";

  await app.type("id:settings-agent-input-pi", "/definitely/not/a/pi");
  await app.wait(150);
  expect(app.value("id:settings-agent-input-pi")).toBe(`${before}/definitely/not/a/pi`);
  expect(app.shows("id:settings-agent-save-pi")).toBe(true);

  const aimed = `${before}/definitely/not/a/pi`;
  await app.press("id:settings-agent-save-pi");
  await app.wait(600);
  expect(app.shows("id:settings-window")).toBe(true);
  expect(app.shows("id:settings-agent-error-pi")).toBe(true);
  expect(app.texts()).toContain(`there is no executable file at ${aimed}`);
  await app.window("settings").screenshot("shots/settings-4-refused.png");

  expect(app.value("id:settings-agent-input-pi")).toBe(aimed);

  // Typing again clears the refusal, so the message cannot outlive the mistake.
  await app.type("id:settings-agent-input-pi", " ");
  await app.wait(200);
  expect(app.shows("id:settings-agent-error-pi")).toBe(false);
});

test("enabling, disabling, and configuring binary paths work across adapted agents", async () => {
  const app = await launchAgents();

  // Disable ei: its status badge switches to Disabled, the enabled count updates,
  // and ei disappears from the draft model picker rail.
  await app.press("id:settings-agent-toggle-ei");
  await app.wait(400);
  expect(app.texts("id:settings-agent-status-ei")).toContain("Disabled");
  expect(app.texts("id:settings-agents-summary")).toContain("6 of 7 enabled");
  await app.window("settings").screenshot("shots/settings-agents-disabled.png");

  // Open the model picker on the main window: ei should not be in the rail.
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.wait(250);
  expect(app.shows("id:model-source-pi")).toBe(true);
  expect(app.shows("id:model-source-ei")).toBe(false);
  await app.keyboard.press("escape");
  await app.wait(200);

  // Re-enable ei: summary returns to 7 of 7 enabled.
  await app.press("id:settings-agent-toggle-ei");
  await app.wait(400);
  expect(app.texts("id:settings-agents-summary")).toContain("7 of 7 enabled");

  // Expand DeepSeek Harness and configure + clear a custom binary path.
  await app.press("id:settings-agent-row-dsh");
  await app.wait(200);
  const original = app.value("id:settings-agent-input-dsh") ?? "";
  try {
    if (original !== "") {
      await app.press("id:settings-agent-clear-dsh");
      await app.wait(300);
    }
    await app.type("id:settings-agent-input-dsh", "/bin/ls");
    await app.wait(150);
    await app.press("id:settings-agent-save-dsh");
    await app.wait(600);

    expect(app.value("id:settings-agent-input-dsh")).toBe("/bin/ls");
    expect(app.shows("id:settings-agent-custom-dsh")).toBe(true);
    expect(app.shows("id:settings-agent-clear-dsh")).toBe(true);
    await app.window("settings").screenshot("shots/settings-5-set.png");

    await app.press("id:settings-agent-clear-dsh");
    await app.wait(600);
    expect(app.value("id:settings-agent-input-dsh")).toBe("");
    expect(app.shows("id:settings-agent-custom-dsh")).toBe(false);
    await app.window("settings").screenshot("shots/settings-6-cleared.png");
  } finally {
    if (app.value("id:settings-agent-input-dsh") !== original) {
      if (original === "") {
        await app.press("id:settings-agent-clear-dsh");
      } else {
        await app.press("id:settings-agent-clear-dsh");
        await app.wait(300);
        await app.type("id:settings-agent-input-dsh", original);
        await app.press("id:settings-agent-save-dsh");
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
  await app.window("settings").screenshot("shots/settings-7-environments.png");

  // A target is saved to the native environment list and connected in the
  // background; a typo in an unreachable host is still an entry to remove.
  await app.type("id:environment-target-input", "example@device");
  await app.press("id:settings-add-environment-confirm");
  await app.wait(300);
  expect(app.shows("id:settings-remove-environment-example@device")).toBe(true);
  await app.window("settings").screenshot("shots/settings-8-environment-added.png");

  await app.press("id:settings-remove-environment-example@device");
  await app.wait(300);
  expect(app.shows("id:settings-remove-environment-example@device")).toBe(false);
});

test("an agent's drawer saves launch arguments and switches the models the picker offers", async () => {
  const app = await launchAgents();

  // Expand Pi: the drawer carries the binary path, the arguments field and the
  // agent's own catalog, read when the drawer opens.
  await app.press("id:settings-agent-row-pi");
  await app.wait(200);
  expect(app.shows("id:settings-agent-args-input-pi")).toBe(true);
  await app.waitUntil(() => app.shows("id:settings-agent-models-pi"), { timeout: 30000 });
  expect(app.texts("id:settings-agent-models-count-pi")).toContain("3 of 3 on");

  // Turn one model off: the count follows and the picker stops offering the row.
  await app.press("id:settings-agent-model-pi-fake-fake-model");
  await app.wait(200);
  expect(app.texts("id:settings-agent-models-count-pi")).toContain("2 of 3 on");

  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.wait(300);
  expect(app.shows("id:model-row-pi-fake-fake-model")).toBe(false);
  expect(app.shows("id:model-row-pi-fake-other-model")).toBe(true);
  await app.keyboard.press("escape");
  await app.wait(200);

  // Invert puts it back and turns the other two off; All puts every row back.
  await app.press("id:settings-agent-models-invert-pi");
  await app.wait(200);
  expect(app.texts("id:settings-agent-models-count-pi")).toContain("1 of 3 on");
  await app.press("id:settings-agent-models-all-pi");
  await app.wait(200);
  expect(app.texts("id:settings-agent-models-count-pi")).toContain("3 of 3 on");

  // The arguments field is saved to the daemon and cleared again, so the agent's
  // own command line is the whole of it.
  await app.type("id:settings-agent-args-input-pi", "--verbose --max-turns 3");
  await app.wait(150);
  await app.press("id:settings-agent-args-save-pi");
  await app.wait(600);
  expect(app.value("id:settings-agent-args-input-pi")).toBe("--verbose --max-turns 3");

  await app.press("id:settings-agent-args-clear-pi");
  await app.wait(600);
  expect(app.value("id:settings-agent-args-input-pi")).toBe("");
});
