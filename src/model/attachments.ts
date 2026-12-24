/**
 * Composer draft image and file intake, file picker, drag-drop, removal, and
 * release helpers.
 */

import { Picker } from "nsh";
import { readFile, stat } from "fs/promises";
import { t } from "nsh/i18n";
import {
  addPastedFiles,
  MAX_DRAFT_FILE_BYTES,
  MAX_DRAFT_FILES,
} from "../promptFiles";
import type { ComposerFile } from "../promptFiles";
import {
  addPastedImages,
  MAX_DRAFT_IMAGES,
  releaseImages,
} from "../promptImages";
import type { ComposerImage } from "../promptImages";
import {
  bumpComposerRevision,
  draftFileError,
  draftFiles,
  draftImageError,
  draftImages,
  nextDraftFileKey,
  nextDraftImageKey,
} from "./composerDrafts";

/** Takes the images a paste or the picker brought. Files that are not images are
 * left to the input, so a paste of text and a picture still puts its text in. */
export function admitDraftImages(files: readonly File[]) {
  if (files.length === 0) return;
  const intake = addPastedImages(draftImages(), files, nextDraftImageKey);
  bumpComposerRevision();
  draftImages.set(intake.images);
  draftImageError.set(intake.error);
}

/** Opens the system's image picker: the paperclip's own way in, beside a paste. */
export function pickDraftImages() {
  void Picker.pickImages({ multiple: true, limit: MAX_DRAFT_IMAGES })
    .then((picked) => admitDraftImages(picked.map((entry) => entry.file)))
    .catch((error: unknown) => {
      draftImageError.set(error instanceof Error ? error.message : String(error));
    });
}

/** Takes the files a paste or the picker brought. Images stay with the image
 * intake, which owns their previews and formats. */
export function admitDraftFiles(files: readonly File[]) {
  if (files.length === 0) return;
  const intake = addPastedFiles(draftFiles(), files, nextDraftFileKey);
  bumpComposerRevision();
  draftFiles.set(intake.files);
  draftFileError.set(intake.error);
}

/** A dropped or pasted-from-the-file-manager file arrives as a `file:` URL on
 * the desktops. The drop or paste grants that path to the app, so `fs` reads it
 * without a broader grant; the web delivers read `File`s instead. */
const DROPPED_FILE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  json: "application/json",
  md: "text/markdown",
  txt: "text/plain",
};

function droppedFileType(name: string, mime: string): string {
  if (mime !== "") return mime;
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "";
  return DROPPED_FILE_TYPES[name.slice(dot + 1).toLowerCase()] ?? "";
}

function filePathFromUri(uri: string): string | null {
  if (!uri.startsWith("file:")) return null;
  try {
    const path = decodeURIComponent(new URL(uri).pathname);
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
  } catch {
    return null;
  }
}

export type DroppedAttachments = {
  uris: readonly string[];
  mimeTypes?: readonly string[];
  files?: readonly { file: File | null; type: string; status: "read" | "tooLarge" }[];
};

/** Takes the files a drag from the file manager dropped on the composer (or a
 * paste of copied files, which offers the same URLs): images keep their own
 * intake and everything else becomes a file card. */
export async function admitDroppedAttachments(dropped: DroppedAttachments): Promise<void> {
  const files: File[] = [];
  let error: string | null = null;
  for (const entry of dropped.files ?? []) {
    if (entry.status === "tooLarge") {
      error = t("errors.fileTooLarge");
    } else if (entry.file !== null) {
      files.push(entry.file);
    }
  }
  for (let index = 0; index < dropped.uris.length; index += 1) {
    const path = filePathFromUri(dropped.uris[index]);
    if (path === null) continue;
    try {
      const info = await stat(path);
      if (!info.isFile()) continue;
      if (info.size > MAX_DRAFT_FILE_BYTES) {
        error = t("errors.fileTooLarge");
        continue;
      }
      const name = path.split(/[\\/]/).filter((part) => part !== "").pop() ?? "file";
      const bytes = await readFile(path);
      files.push(new File([bytes], name, { type: droppedFileType(name, dropped.mimeTypes?.[index] ?? "") }));
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
  }
  if (files.length > 0) {
    admitDraftImages(files);
    admitDraftFiles(files);
  }
  if (error !== null) draftFileError.set(error);
}

/** The paperclip's way in for every file kind: images keep their own intake,
 * everything else becomes a file card. */
export function pickDraftAttachments() {
  void Picker.pickFiles({ multiple: true, limit: MAX_DRAFT_FILES + MAX_DRAFT_IMAGES, maxSize: MAX_DRAFT_FILE_BYTES })
    .then((picked) => {
      const files = picked
        .map((entry) => entry.file)
        .filter((file): file is File => file !== null);
      admitDraftImages(files);
      admitDraftFiles(files);
      if (picked.some((entry) => entry.status === "tooLarge")) {
        draftFileError.set(t("errors.fileTooLarge"));
      }
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      draftImageError.set(message);
      draftFileError.set(message);
    });
}

/** Removes one image from the draft, giving back the preview it held. */
export function removeDraftImage(id: string) {
  const image = draftImages().find((entry) => entry.id === id);
  if (image === undefined) return;
  bumpComposerRevision();
  releaseImages([image]);
  draftImages.set(draftImages().filter((entry) => entry !== image));
  draftImageError.set(null);
}

export function removeDraftFile(id: string) {
  const file = draftFiles().find((entry) => entry.id === id);
  if (file === undefined) return;
  bumpComposerRevision();
  draftFiles.set(draftFiles().filter((entry) => entry !== file));
  draftFileError.set(null);
}

/** Lets the draft go of the images it is done with: they were sent, or the draft
 * they were in was replaced. One pasted since the send stays. */
export function dropDraftImages(dropped: readonly ComposerImage[]) {
  if (dropped.length === 0) return;
  const ids = new Set(dropped.map((image) => image.id));
  releaseImages(dropped);
  draftImages.set(draftImages().filter((image) => !ids.has(image.id)));
  draftImageError.set(null);
}

export function dropDraftFiles(dropped: readonly ComposerFile[]) {
  if (dropped.length === 0) return;
  const ids = new Set(dropped.map((file) => file.id));
  draftFiles.set(draftFiles().filter((file) => !ids.has(file.id)));
  draftFileError.set(null);
}
