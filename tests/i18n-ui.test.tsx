/** The app's language: the system's while none is picked, the picked one across
 * launches, and English when the system speaks a language the app has no text for.
 *
 * The text comes from `locales/` (nsh's i18n), and `t` follows `setLocale`, so a
 * pick reaches every view at once. The assertions read words the sidebar and the
 * settings rail carry, not test ids alone: a language that only switched ids would
 * pass a weaker test while the window stayed English.
 */
import { App, expect, open, test } from "nsh/test";

/** The words each language gives the same places. */
const WORDS = {
  en: { newThread: "New thread", settings: "Settings", general: "General", language: "Language" },
  zh: { newThread: "新线程", settings: "设置", general: "通用", language: "语言" },
  ja: { newThread: "新しいスレッド", settings: "設定", general: "一般", language: "言語" },
};

async function launch(languages: string[], storage?: Record<string, string>) {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
    localeSettings: { languages },
    storage: storage ?? null,
  });
  await app.waitFor("id:composer-input");
  await app.wait(700);
  return app;
}

/** The window in its language: the sidebar's controls, and the settings rail and
 * page it opens on. A thread the shared test state already has hides nothing here,
 * which is why the empty lane is not what these read. */
async function expectLanguage(app: App, words: typeof WORDS.en, shot: string) {
  expect(app.shows(`label:${words.newThread}`)).toBe(true);
  expect(app.shows(`label:${words.settings}`)).toBe(true);
  await app.screenshot(`shots/${shot}-window.png`);
  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-dialog");
  await app.wait(300);
  expect(app.shows(`text:${words.general}`)).toBe(true);
  expect(app.shows(`text:${words.language}`)).toBe(true);
  await app.screenshot(`shots/${shot}-settings.png`);
}

test("the system's language is the app's, per locale", async () => {
  const chinese = await launch(["zh-CN", "en-US"]);
  await expectLanguage(chinese, WORDS.zh, "i18n-1-chinese");
  chinese.dispose();

  const japanese = await launch(["ja-JP", "en-US"]);
  await expectLanguage(japanese, WORDS.ja, "i18n-2-japanese");
  japanese.dispose();
});

test("a language the app has no text for reads English", async () => {
  const app = await launch(["fr-FR", "de-DE"]);
  await expectLanguage(app, WORDS.en, "i18n-3-unsupported-english");
  app.dispose();
});

test("a pick in settings switches the window at once and is kept", async () => {
  const app = await launch(["fr-FR"]);
  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-dialog");
  await app.wait(300);
  /* The page's own words are English until the pick, which is what the system
   * asked for. */
  expect(app.shows(`text:${WORDS.en.settings}`)).toBe(true);

  await app.press("id:settings-language-zh");
  await app.wait(300);
  /* The picked segment carries the card's background; the others are bare. */
  expect(app.viewStyle("id:settings-language-zh")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:settings-language-system")?.backgroundColor).toBeFalsy();
  expect(app.shows(`text:${WORDS.zh.general}`)).toBe(true);
  await app.screenshot("shots/i18n-4-settings-chinese.png");

  await app.press("id:settings-language-ja");
  await app.wait(300);
  expect(app.viewStyle("id:settings-language-ja")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:settings-language-zh")?.backgroundColor).toBeFalsy();
  expect(app.shows(`text:${WORDS.ja.general}`)).toBe(true);
  /* A language names itself in its own language, whichever the UI shows. */
  expect(app.shows("text:简体中文")).toBe(true);
  expect(app.shows("text:English")).toBe(true);
  await app.screenshot("shots/i18n-5-settings-japanese.png");
  await app.wait(200);
  expect(app.storage()["language"]).toBe("ja");

  /* Following the system again hands the window back to it, which here is a
   * language the app has no text for: English. */
  await app.press("id:settings-language-system");
  await app.wait(300);
  expect(app.viewStyle("id:settings-language-system")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:settings-language-ja")?.backgroundColor).toBeFalsy();
  expect(app.shows(`text:${WORDS.en.general}`)).toBe(true);
  expect(app.storage()["language"]).toBe("system");
  app.dispose();
});

test("a kept pick outranks the system's language on the next launch", async () => {
  const app = await launch(["ja-JP"], { language: "zh" });
  expect(app.shows(`label:${WORDS.zh.newThread}`)).toBe(true);
  expect(app.shows(`label:${WORDS.ja.newThread}`)).toBe(false);
  app.dispose();
});
