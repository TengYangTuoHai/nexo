/**
 * The app's theme: the appearance the user picked, kept across launches, and the
 * palette the UI reads.
 *
 * The palettes themselves live in `nsh.json` `"theme"`, taken from T3 Code's
 * `apps/web/src/index.css`: the same roles (canvas, card, border, muted
 * foreground, sidebar rows, message and code surfaces, diff tints) with the same
 * light and dark values, so classes naming a token (`bg-background`,
 * `text-muted-foreground`) and nsh's own components follow the appearance with no
 * code of ours in between.
 *
 * The palette below is read through getters rather than held as constants: a
 * `token()` read resolves the theme of the appearance shown, so a module-scope
 * constant would keep the palette it was created with. Reading `palette.foreground`
 * inside a style expression is what makes light and dark reach the UI.
 */

import { setColorScheme, signal, Storage, token } from "nsh";

/** T3 Code's `ThemePreferenceMode`: the system's appearance, or one the user chose. */
export type ThemeAppearance = "system" | "light" | "dark";

/** T3 Code keeps the mode under `t3code:theme-appearance-mode`; this app keeps its
 * storage keys short, as it does for the sidebar's width. */
export const THEME_APPEARANCE_STORAGE_KEY = "theme_appearance";

/** The order T3 Code's appearance picker offers: following the system first, then
 * the two the user can pin. The picker's words are the UI's (`settings.theme.*`),
 * so each appearance has a stable id here and a name where it is shown. */
export const THEME_APPEARANCES: ReadonlyArray<ThemeAppearance> = ["system", "light", "dark"];

/** What the user picked. The theme shown follows it; the system only decides the
 * appearance while it is `system`. */
const appearance = signal<ThemeAppearance>("system");

export function themeAppearance(): ThemeAppearance {
  return appearance();
}

/** Shows the app in `next` at once, without keeping it: the launch that restores
 * the kept choice uses this, so a failed write cannot change what is shown. */
function showAppearance(next: ThemeAppearance): void {
  appearance.set(next);
  setColorScheme(next);
}

/** The user picked an appearance. It is kept for the next launch; losing it is not
 * worth a message, since this window still shows what was picked.
 *
 * A pick is written even when it is the appearance already shown: picking Dark
 * while the system is dark pins the window to Dark, which is the difference
 * between following the system and not. */
export function setThemeAppearance(next: ThemeAppearance): void {
  showAppearance(next);
  void Storage.setItem(THEME_APPEARANCE_STORAGE_KEY, next).catch(() => {});
}

/** The appearance a previous window was left in, applied once per launch. A
 * storage failure or an unreadable value leaves the system's appearance, which is
 * what the app opens in. */
export async function restoreThemeAppearance(): Promise<void> {
  try {
    const kept = await Storage.getItem(THEME_APPEARANCE_STORAGE_KEY);
    if (kept === "light" || kept === "dark" || kept === "system") showAppearance(kept);
  } catch {
    return;
  }
}

/**
 * The palette, by T3 Code's role names. `nsh.json` holds the values; this is the
 * vocabulary the UI reads, one getter per role.
 */
export const palette = {
  get background() { return token("background"); },
  get groupedSurface() { return token("grouped-surface"); },
  get foreground() { return token("foreground"); },
  get card() { return token("card"); },
  get popover() { return token("popover"); },
  get primary() { return token("primary"); },
  get primaryForeground() { return token("primary-foreground"); },
  get muted() { return token("muted"); },
  get mutedForeground() { return token("muted-foreground"); },
  get accent() { return token("accent"); },
  get destructive() { return token("destructive"); },
  get border() { return token("border"); },
  get input() { return token("input"); },
  get ring() { return token("ring"); },

  /** The composer's custom caret: the primary colour, shifted in OKLCH in the
   * light appearance so it reads as a caret on white, and its trail. */
  get caret() { return token("caret"); },
  get caretTrail() { return token("caret-trail"); },

  get sidebar() { return token("sidebar"); },
  get sidebarForeground() { return token("sidebar-foreground"); },
  get sidebarMutedForeground() { return token("sidebar-muted-foreground"); },
  get sidebarBorder() { return token("sidebar-border"); },
  get sidebarRowHover() { return token("sidebar-row-hover"); },
  get sidebarRowActive() { return token("sidebar-row-active"); },

  get secondaryLabel() { return token("secondary-label"); },
  get iconMuted() { return token("icon-muted"); },
  get placeholder() { return token("placeholder"); },

  get error() { return token("error"); },
  get errorForeground() { return token("error-foreground"); },
  get errorSurface() { return token("error-surface"); },
  get warning() { return token("warning"); },
  get infoForeground() { return token("info-foreground"); },
  get success() { return token("success"); },
  get update() { return token("update"); },
  get updateForeground() { return token("update-foreground"); },

  get messageSurface() { return token("message-surface"); },
  get codeBackground() { return token("code-background"); },
  get codeHeader() { return token("code-header"); },

  get diffAdditionSurface() { return token("diff-addition-surface"); },
  get diffDeletionSurface() { return token("diff-deletion-surface"); },

  get scrim() { return token("scrim"); },
  get shadow() { return token("shadow"); },
  get glass() { return token("glass"); },
  get glint() { return token("glint"); },

  /* A control drawn on top of a picture (an attachment's remove chip) keeps the
   * same fill in both appearances: it is read against the image, not the window.
   * `nsh.json` says so by giving the two appearances the same value. */
  get mediaOverlay() { return token("media-overlay"); },
  get mediaOverlayHover() { return token("media-overlay-hover"); },
  get mediaOverlayForeground() { return token("media-overlay-foreground"); },

  /** A switch's knob and its edge, lifted above whichever track it rides. */
  get switchThumb() { return token("switch-thumb"); },
  get switchThumbShadow() { return token("switch-thumb-shadow"); },

  /** Text over a color the app does not theme — an agent's brand mark, a
   * selected tile filled with its own hue. */
  get onData() { return token("on-data"); },

  /** Which build this is. A channel's color, not a state's: a development build
   * and a released one are the same app, so these say which package landed. */
  get development() { return token("development"); },
  get release() { return token("release"); },

  /** Data series and charts: five categorical hues, two more for agents with a
   * brand hue of their own, and the empty cell a heatmap shows for no usage.
   * Mixed in both modes against `card`, so charts follow the appearance. */
  get chart1() { return token("chart-1"); },
  get chart2() { return token("chart-2"); },
  get chart3() { return token("chart-3"); },
  get chart4() { return token("chart-4"); },
  get chart5() { return token("chart-5"); },
  get chart6() { return token("chart-6"); },
  get chart7() { return token("chart-7"); },
  get chartEmpty() { return token("chart-empty"); },
};

/**
 * Android Material 3 tonal surface and container roles. Held alongside the
 * desktop/iOS palette in `nsh.json` so Android uses true charcoal dark surfaces
 * and tonal elevation containers without altering macOS or iOS.
 */
export const m3 = {
  get surface() { return token("m3-surface"); },
  get surfaceContainerLowest() { return token("m3-surface-container-lowest"); },
  get surfaceContainerLow() { return token("m3-surface-container-low"); },
  get surfaceContainer() { return token("m3-surface-container"); },
  get surfaceContainerHigh() { return token("m3-surface-container-high"); },
  get surfaceContainerHighest() { return token("m3-surface-container-highest"); },
  get onSurface() { return token("m3-on-surface"); },
  get onSurfaceVariant() { return token("m3-on-surface-variant"); },
  get primary() { return token("m3-primary"); },
  get onPrimary() { return token("m3-on-primary"); },
  get primaryContainer() { return token("m3-primary-container"); },
  get onPrimaryContainer() { return token("m3-on-primary-container"); },
  get secondaryContainer() { return token("m3-secondary-container"); },
  get onSecondaryContainer() { return token("m3-on-secondary-container"); },
  get outline() { return token("m3-outline"); },
  get outlineVariant() { return token("m3-outline-variant"); },
  get error() { return token("m3-error"); },
  get onError() { return token("m3-on-error"); },
  get errorContainer() { return token("m3-error-container"); },
  get onErrorContainer() { return token("m3-on-error-container"); },
  get ripple() { return token("m3-ripple"); },
};

/**
 * Apple UIKit system surface, fill, label and tint roles for iOS / iPadOS.
 * Held alongside desktop and Android M3 palettes in `nsh.json` so iOS uses
 * true `#f2f2f7` / `#ffffff` light and `#000000` / `#1c1c1e` dark inset-grouped
 * contrast without wireframe borders or altering macOS / Android.
 */
export const iosTheme = {
  get groupedBg() { return token("ios-grouped-bg"); },
  get card() { return token("ios-card"); },
  get elevated() { return token("ios-elevated"); },
  get fill() { return token("ios-fill"); },
  get fillSecondary() { return token("ios-fill-secondary"); },
  get separator() { return token("ios-separator"); },
  get label() { return token("ios-label"); },
  get secondaryLabel() { return token("ios-secondary-label"); },
  get tertiaryLabel() { return token("ios-tertiary-label"); },
  get accent() { return token("ios-accent"); },
  get accentTint() { return token("ios-accent-tint"); },
  get destructive() { return token("ios-destructive"); },
  get destructiveTint() { return token("ios-destructive-tint"); },
  get composerBg() { return token("ios-composer-bg"); },
  get composerBorder() { return token("ios-composer-border"); },
  get segmentThumb() { return token("ios-segment-thumb"); },
};

/**
 * `color` with its alpha scaled by `alpha` (0–1). A token resolves to `#rrggbbaa`,
 * so a role that needs a fainter tint than its token carries — T3 Code's
 * `bg-input/40` behind a segmented control, a focus ring, a fade — is mixed down
 * here rather than declared again in `nsh.json`.
 */
export function withAlpha(color: string, alpha: number): string {
  const hex = color.slice(1);
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);
  const own = hex.length >= 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
  const mixed = Math.round(own * alpha * 100) / 100;
  return `rgba(${red},${green},${blue},${mixed})`;
}
