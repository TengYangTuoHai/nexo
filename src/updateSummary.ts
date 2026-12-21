/** The About pages' update row: the state `src/updater.ts` holds, in the
 * interface's own words. Shared by the desktop dialog and the Android Settings
 * page so the two say the same thing about one flow. */

import { t } from "nsh/i18n";
import { android } from "./platform";
import { palette } from "./theme";
import { updateState } from "./updater";

/** What the update row says: the phase, and the version it is about when there
 * is one. A download without a size shows no percentage rather than one guessed
 * from what arrived. */
export function updateSummary(): string {
  const current = updateState();
  const version = current.version ?? "";
  switch (current.phase) {
    case "unavailable":
      return t("settings.update.unavailable");
    case "idle":
      return t("settings.update.idle");
    case "checking":
      return t("settings.update.checking");
    case "current":
      return t("settings.update.current");
    case "available":
      return t("settings.update.available", { version });
    case "downloading":
      if (current.total === null || current.total <= 0) {
        return t("settings.update.downloading", { version });
      }
      return t("settings.update.downloadingPercent", {
        version,
        percent: Math.min(100, Math.round((current.received / current.total) * 100)),
      });
    case "cancelled":
      return t("settings.update.cancelled");
    case "ready":
      return android
        ? t("settings.update.readyInstall", { version })
        : t("settings.update.ready", { version });
    case "permission":
      return t("settings.update.permission", { version });
    case "failed":
      return t("settings.update.failed", { message: current.message ?? t("common.unknown") });
  }
}

/** A check is worth offering when nothing is in flight: a download, a staged
 * release and a development build have nothing to ask. A cancelled download is not
 * in flight — stopping it deleted the partial file, so asking again starts over. */
export function updateCanCheck(): boolean {
  const phase = updateState().phase;
  return phase === "idle" || phase === "current" || phase === "cancelled" || phase === "failed";
}

/** The desktop state text's colour: a failure is the one the reader must notice,
 * and a release waiting for the quit is the one they are meant to act on. */
export function updateTone(): string {
  const phase = updateState().phase;
  if (phase === "failed") return palette.errorForeground;
  if (phase === "ready" || phase === "permission") return palette.updateForeground;
  return palette.mutedForeground;
}
