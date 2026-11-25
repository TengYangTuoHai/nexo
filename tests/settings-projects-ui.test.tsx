import { expect, open, test } from "nsh/test";

/** The projects page: the rail entry, the rows it draws, and the one irreversible
 * action the page owns — removing a project.
 *
 * Runs as a pair with `settings-projects-setup.test.tsx`, against an isolated
 * state directory: the setup seeds one added project under the known id
 * `settings-projects-ui` (the window's own checkout is registered implicitly and
 * carries no Remove button), so the page shows two rows — the implicit one and
 * the seeded one. Removing the seeded one leaves only the implicit row.
 *
 * The app runs in the system's language, so the test asserts on ids and counts
 * rather than on English text.
 *
 * Run with `scripts/test.sh tests/settings-projects-setup.test.tsx --target linux`
 * and `scripts/test.sh tests/settings-projects-ui.test.tsx --target linux`. */
test("the projects page lists the window's projects and removes one", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitFor("id:composer-input");

  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-dialog");
  await app.press("id:settings-nav-projects");
  await app.wait(400);
  expect(app.shows("id:settings-projects")).toBe(true);

  // Two projects on screen: the implicit one (no Remove button) and the one the
  // setup seeded.
  expect(app.shows("id:settings-project-row-settings-projects-ui")).toBe(true);
  expect(app.enabled("id:settings-remove-project-settings-projects-ui")).toBe(true);
  await app.screenshot("shots/projects-1-list.png");

  // Removing asks before it touches anything.
  await app.press("id:settings-remove-project-settings-projects-ui");
  await app.waitFor("id:delete-project-dialog");
  await app.screenshot("shots/projects-2-confirm.png");
  await app.press("id:delete-project-delete");
  await app.wait(700);

  // The dialog is closed and the seeded project is gone from the page.
  expect(app.shows("id:delete-project-dialog")).toBe(false);
  expect(app.shows("id:settings-project-row-settings-projects-ui")).toBe(false);
  await app.screenshot("shots/projects-3-removed.png");
});
