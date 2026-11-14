/**
 * The app's language: the one the system asks for, or one the user pinned in
 * settings, kept across launches.
 *
 * The text itself lives in `locales/`: `en.json`, `zh.json` and `ja.json`, in
 * rust-i18n's format, which nsh bundles into the app and `t` reads. A key a
 * language lacks comes from English, and so does every text when the system
 * speaks a language the app has none of — `t` follows the user's preferred
 * languages and falls back to English, so neither `locale()` nor this module has
 * to decide that. `setLocale` is what makes a pick reach the views: `t` reads
 * the language, so every text follows without a reload.
 */

import { Storage, signal } from "nsh";
import { setLocale } from "nsh/i18n";

/** Following the system's language, or one of the languages `locales/` has. The
 * tag is what `setLocale` takes: `zh` names the simplified Chinese text,
 * which the system's `zh-TW` and `zh-HK` users read as the closest the
 * app has. */
export type AppLanguage = "system" | "en" | "zh" | "ja";

/** The language key, as the sidebar's width and the appearance are kept. */
export const LANGUAGE_STORAGE_KEY = "language";

/** The languages the app has text for, each named in its own language, which is
 * how a language picker reads anywhere. */
const LANGUAGE_NAMES: ReadonlyArray<{ id: Exclude<AppLanguage, "system">; name: string }> = [
  { id: "en", name: "English" },
  { id: "zh", name: "简体中文" },
  { id: "ja", name: "日本語" },
];

/** The picker's order: following the system, then the languages the app has. */
export const LANGUAGE_CHOICES: ReadonlyArray<AppLanguage> = [
  "system",
  ...LANGUAGE_NAMES.map((language) => language.id),
];

/** What the picker calls a language, in that language. */
export function languageName(id: AppLanguage): string | null {
  return LANGUAGE_NAMES.find((language) => language.id === id)?.name ?? null;
}

/** What the user picked. `system` shows the first of the system's languages the
 * app has, else English. */
const language = signal<AppLanguage>("system");

export function appLanguage(): AppLanguage {
  return language();
}

/** Shows the app in `next` at once, without keeping it: the launch that restores
 * the kept choice uses this, so a failed write cannot change what is shown. */
function showLanguage(next: AppLanguage): void {
  language.set(next);
  setLocale(next === "system" ? null : next);
}

/** The user picked a language. It is kept for the next launch; losing it is not
 * worth a message, since this window still shows what was picked. */
export function setAppLanguage(next: AppLanguage): void {
  showLanguage(next);
  void Storage.setItem(LANGUAGE_STORAGE_KEY, next).catch(() => {});
}

/** The language a previous window was left in, applied once per launch. A storage
 * failure or an unreadable value leaves the system's language, which is what the
 * app opens in. */
export async function restoreAppLanguage(): Promise<void> {
  try {
    const kept = await Storage.getItem(LANGUAGE_STORAGE_KEY);
    if (kept === "system" || kept === "en" || kept === "zh" || kept === "ja") showLanguage(kept);
  } catch {
    return;
  }
}
