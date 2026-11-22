/** Files a prompt carries: what a draft admits, and how one becomes the bytes
 * the daemon writes beside the thread. */

import { t } from "nsh/i18n";
import { base64FromBytes } from "./fileBytes";
import type { PromptFile } from "./protocol";

export type ComposerFile = {
  id: string;
  file: File;
  name: string;
  size: number;
  type: string;
};

export const MAX_DRAFT_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_DRAFT_FILES = 8;
/** Images and files share the daemon's one frame budget. */
export const MAX_DRAFT_ATTACHMENT_BYTES = 4 * 1024 * 1024;

export type FileIntake = {
  files: ComposerFile[];
  error: string | null;
};

/** Admit non-image files synchronously, before a second paste can consume the
 * same slots. Images are the image intake's. */
export function addPastedFiles(
  current: readonly ComposerFile[],
  files: readonly File[],
  newId: () => string,
): FileIntake {
  const admitted = [...current];
  let totalBytes = current.reduce((total, file) => total + file.size, 0);
  let error: string | null = null;
  for (const file of files) {
    if (file.type.startsWith("image/")) continue;
    if (file.size === 0) {
      error = t("errors.fileEmpty");
    } else if (admitted.length >= MAX_DRAFT_FILES) {
      error = t("composer.tooManyFiles", { count: MAX_DRAFT_FILES });
    } else if (totalBytes + file.size > MAX_DRAFT_FILE_BYTES) {
      error = t("errors.filesTotal");
    } else {
      admitted.push({
        id: newId(),
        file,
        name: file.name,
        size: file.size,
        type: file.type || "application/octet-stream",
      });
      totalBytes += file.size;
    }
  }
  return { files: admitted, error };
}

/** The draft's files as the daemon's prompt takes them. */
export async function promptFiles(files: readonly ComposerFile[]): Promise<PromptFile[]> {
  return Promise.all(files.map(readPromptFile));
}

export async function readPromptFile(file: ComposerFile): Promise<PromptFile> {
  const bytes = new Uint8Array(await file.file.arrayBuffer());
  return { name: file.name, mimeType: file.type, data: base64FromBytes(bytes) };
}
