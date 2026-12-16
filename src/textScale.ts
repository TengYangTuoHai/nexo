/**
 * The app's text size: the system's, or one the user pinned in settings, kept
 * across launches.
 *
 * The scale itself is nsh's: `setFontScale` re-lays every text that allows font
 * scaling, while lengths and `rem` stay as they are. Like the appearance and the
 * language, the pick is this window's preference and is stored under its own key;
 * the launch that restores it applies it once, before the first screen is drawn.
 *
 * The choices are a small set of steps rather than a continuous slider: each step
 * reflows the transcript and the composer, so a free value would make the window
 * jump while the pointer moves. The system's own text size stays one pick away.
 */

import { setFontScale, signal, Storage } from "nsh";

/** Following the system's text size, or one of the app's fixed steps. */
export type TextScaleChoice = "system" | "small" | "default" | "large";

/** The app's steps, as the factor `setFontScale` takes. */
const TEXT_SCALE_FACTORS: Record<Exclude<TextScaleChoice, "system">, number> = {
  small: 0.9,
  default: 1,
  large: 1.15,
};

/** The settings picker's order: following the system first, then the steps. */
export const TEXT_SCALE_CHOICES: ReadonlyArray<TextScaleChoice> = [
  "system",
  "small",
  "default",
  "large",
];

/** The key the pick is kept under, like the appearance's and the language's. */
export const TEXT_SCALE_STORAGE_KEY = "text_scale";

const textScale = signal<TextScaleChoice>("system");

export function appTextScale(): TextScaleChoice {
  return textScale();
}

/** Shows the app at `next` at once, without keeping it: the launch that restores
 * the kept choice uses this, so a failed write cannot change what is shown. */
function showTextScale(next: TextScaleChoice): void {
  textScale.set(next);
  setFontScale(next === "system" ? "system" : TEXT_SCALE_FACTORS[next]);
}

/** The user picked a text size. It is kept for the next launch; losing it is not
 * worth a message, since this window still shows what was picked. */
export function setAppTextScale(next: TextScaleChoice): void {
  showTextScale(next);
  void Storage.setItem(TEXT_SCALE_STORAGE_KEY, next).catch(() => {});
}

/** The text size a previous window was left in, applied once per launch. A
 * storage failure or an unreadable value leaves the system's text size, which is
 * what the app opens in. */
export async function restoreAppTextScale(): Promise<void> {
  try {
    const kept = await Storage.getItem(TEXT_SCALE_STORAGE_KEY);
    if (kept === "system" || kept === "small" || kept === "default" || kept === "large") showTextScale(kept);
  } catch {
    return;
  }
}
