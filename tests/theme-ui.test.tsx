/** The app's appearance: what the settings page's pick does to the window, that the
 * pick is kept for the next window, and that following the system hands the window
 * back to it.
 *
 * The palette itself lives in `nsh.json` `"theme"` (T3 Code's `index.css` roles), so
 * this reads a role that differs between the two appearances — muted text — to say
 * which appearance the window is drawn in. */
import { expect, open, test } from "nsh/test";

/** T3 Code's light `--muted-foreground` (zinc-500) and dark one (neutral-400), as a
 * span reports them. */
const LIGHT_MUTED = "#71717bff";
const DARK_MUTED = "#a1a1a1ff";

/** The line under the empty lane's headline, which no run or thread changes. */
const MUTED_LINE = "text:or start without a project";

async function launch(system: "light" | "dark", storage?: Record<string, string>) {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
    colorScheme: system,
    storage: storage ?? null,
  });
  await app.waitFor("id:composer-input");
  await app.wait(600);
  return app;
}

test("the appearance pick switches the window at once and is kept", async () => {
  const app = await launch("light");
  await app.screenshot("shots/theme-1-light.png");
  expect(app.spanStyle(MUTED_LINE).color).toBe(LIGHT_MUTED);

  /* T3 Code keeps its sections on the dialog's rail; Appearance is one of them. */
  await app.press("id:sidebar-settings");
  await app.wait(300);
  await app.press("id:settings-nav-appearance");
  await app.wait(300);
  expect(app.shows("id:settings-appearance-system")).toBe(true);
  /* The picked segment is the one lifted onto the card: its background is the
   * card's, the others are transparent. */
  expect(app.viewStyle("id:settings-appearance-system")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:settings-appearance-light")?.backgroundColor).toBeFalsy();
  await app.screenshot("shots/theme-2-settings-light.png");

  await app.press("id:settings-appearance-dark");
  await app.wait(400);
  expect(app.viewStyle("id:settings-appearance-dark")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:settings-appearance-system")?.backgroundColor).toBeFalsy();
  /* The whole window follows the pick, not only the dialog: the line behind it is
   * drawn in the dark theme's muted colour now. */
  expect(app.spanStyle(MUTED_LINE).color).toBe(DARK_MUTED);
  await app.screenshot("shots/theme-3-settings-dark.png");
  await app.wait(200);
  expect(app.storage()["theme_appearance"]).toBe("dark");

  /* Following the system again gives the light appearance back, since that is what
   * this run's system shows. */
  await app.press("id:settings-appearance-system");
  await app.wait(400);
  expect(app.viewStyle("id:settings-appearance-system")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:settings-appearance-dark")?.backgroundColor).toBeFalsy();
  expect(app.spanStyle(MUTED_LINE).color).toBe(LIGHT_MUTED);
  await app.screenshot("shots/theme-4-settings-system.png");
  await app.wait(200);
  expect(app.storage()["theme_appearance"]).toBe("system");

  app.dispose();
});

test("a kept pick outranks the system's appearance on the next launch", async () => {
  const app = await launch("light", { theme_appearance: "dark" });
  expect(app.spanStyle(MUTED_LINE).color).toBe(DARK_MUTED);
  app.dispose();
});

test("the text size pick scales the window at once and is kept", async () => {
  const app = await launch("light");
  const base = app.spanStyle(MUTED_LINE).fontSize;
  expect(base).toBeGreaterThan(0);

  await app.press("id:sidebar-settings");
  await app.wait(300);
  await app.press("id:settings-nav-appearance");
  await app.wait(300);
  expect(app.shows("id:settings-text-scale-system")).toBe(true);
  expect(app.viewStyle("id:settings-text-scale-system")?.backgroundColor).toBeTruthy();

  await app.press("id:settings-text-scale-large");
  await app.wait(400);
  expect(app.viewStyle("id:settings-text-scale-large")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:settings-text-scale-system")?.backgroundColor).toBeFalsy();
  expect(app.spanStyle(MUTED_LINE).fontSize).toBeGreaterThan(base);
  await app.screenshot("shots/theme-5-text-large.png");
  await app.wait(200);
  expect(app.storage()["text_scale"]).toBe("large");
  app.dispose();

  const kept = await launch("light", { text_scale: "large" });
  expect(kept.spanStyle(MUTED_LINE).fontSize).toBeGreaterThan(base);
  kept.dispose();

  const small = await launch("light", { text_scale: "small" });
  expect(small.spanStyle(MUTED_LINE).fontSize).toBeLessThan(base);
  small.dispose();
});
