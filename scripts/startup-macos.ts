import { expect, open } from "nsh/test";

/** A real native window: the driver initially withholds its helper, then supplies
 * it after the second failure screenshot. The same window must recover. */
export async function verifyStartup(entry: string, configuredPi: string): Promise<void> {
  const app = await open(entry, { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:startup-failure", { timeout: 15000 });
  expect(app.texts()).toContain("Nexo installation is incomplete");
  expect(app.texts().some((text) => text.includes("The background service is missing or cannot run"))).toBe(true);
  await app.screenshot("shots/startup-01-missing-helper.png");

  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-dialog");
  expect(app.accessibility("id:sidebar-settings")?.expanded).toBe(true);

  // The Pi program cannot be edited while its daemon is unreachable.
  await app.press("id:settings-nav-agents");
  await app.waitFor("id:settings-unavailable");
  expect(app.accessibility("id:pi-program-input")?.disabled).toBe(true);
  expect(app.shows("id:startup-failure")).toBe(true);

  // The startup problem and its diagnostics live on the Environments page.
  await app.press("id:settings-nav-environments");
  await app.waitFor("id:settings-environment-problem");
  await app.waitFor("id:settings-copy-details");
  expect(app.texts().some((text) => text.includes("The background service is missing or cannot run"))).toBe(true);
  expect(app.texts().includes("There is no daemon to read settings from.")).toBe(false);
  await app.press("id:settings-copy-details");
  expect(app.clipboard()?.includes("HELPER_NOT_FOUND: no helper binary; tried ")).toBe(true);
  expect(app.clipboard()?.includes("/bootstrap.log")).toBe(true);
  expect(app.clipboard()?.includes("NEXO_HELPER_PATH override: ")).toBe(true);
  expect(app.clipboard()?.includes("Running executable: ")).toBe(true);
  await app.screenshot("shots/startup-02-settings-unavailable.png");

  // Still missing: retry must show the same cause and keep the settings open.
  await app.press("id:settings-retry-local");
  await app.waitFor("id:startup-failure", { timeout: 15000 });
  await app.waitFor("id:settings-dialog");
  expect(app.shows("id:settings-environment-problem")).toBe(true);
  await app.screenshot("shots/startup-03-ready-to-repair.png");

  // The driver supplies a 0644 helper. Discovery must find it and staging must
  // restore execution without altering that source or restarting the window.
  await app.wait(800);
  await app.press("id:settings-retry-local");
  await app.waitFor("id:settings-retry-local", { state: "gone", timeout: 20000 });
  await app.press("id:settings-nav-agents");
  await app.waitFor("id:pi-program-input", { timeout: 20000 });
  await app.waitUntil(() => app.accessibility("id:pi-program-input")?.disabled === false, { timeout: 20000 });
  expect(app.shows("id:settings-unavailable")).toBe(false);
  expect(app.shows("id:startup-failure")).toBe(false);
  expect(app.shows("id:settings-dialog")).toBe(true);
  expect(app.value("id:pi-program-input")).toBe(configuredPi);
  await app.screenshot("shots/startup-04-recovered-settings.png");
}
