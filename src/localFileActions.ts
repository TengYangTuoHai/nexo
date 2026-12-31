/** Desktop-local OS file actions (open in default app, reveal in Finder / File
 * Explorer / file manager) marshalled through `nexo-core` via `Bootstrap`.
 *
 * Remote environments and mobile devices cannot invoke the local desktop OS on a
 * remote host's path, so callers gate these actions on `canOpenLocally()`.
 */

import { Bootstrap } from "nexo/native";
import { platform } from "nsh";
import { t } from "nsh/i18n";
import { LOCAL_ENVIRONMENT } from "./environments";
import { mobile } from "./platform";
import type { EnvironmentId } from "./threads";

type NativeOutcome = { ok?: boolean; message?: string };

const bootstrap = new Bootstrap();

/** Whether a file belonging to `environmentId` lives on this desktop machine and
 * can be opened or revealed by the local operating system. */
export function canOpenLocally(environmentId: EnvironmentId | null): boolean {
  return !mobile && environmentId === LOCAL_ENVIRONMENT;
}

/** Localized label for revealing a file in the current desktop OS's file manager. */
export function revealFileLabel(): string {
  if (platform.os === "macos") return t("filePreview.revealInFinder");
  if (platform.os === "windows") return t("filePreview.revealInExplorer");
  return t("filePreview.revealInFileManager");
}

function parseOutcome(raw: string): NativeOutcome {
  try {
    return JSON.parse(raw) as NativeOutcome;
  } catch {
    return { ok: false, message: raw };
  }
}

export async function openLocalFile(path: string): Promise<void> {
  const result = parseOutcome(await bootstrap.openPath(path));
  if (result.ok !== true) {
    throw new Error(result.message || t("filePreview.openFailed"));
  }
}

export async function revealLocalFile(path: string): Promise<void> {
  const result = parseOutcome(await bootstrap.revealPath(path));
  if (result.ok !== true) {
    throw new Error(result.message || t("filePreview.revealFailed"));
  }
}
