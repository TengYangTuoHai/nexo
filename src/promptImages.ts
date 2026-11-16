/** Images a prompt carries: what a draft admits on a paste, how one file's bytes
 * become the prompt's copy, and how a stored copy is drawn again.
 *
 * One shape describes all three. Pi keeps a prompt's images as base64 bytes and a
 * media type (`ImageContent`), the daemon stores them the same way, and a draft's
 * file holds the same bytes — so a draft is admitted with what the request and the
 * row both take, and nothing is converted twice. */
import { t } from "nsh/i18n";
import type { PromptImage } from "./protocol";

/** An image in a composer's draft. The native paste event owns the file's bytes;
 * keeping the `File` avoids copying them until the prompt is sent. */
export type ComposerImage = {
  id: string;
  file: File;
  /** Where the draft draws it: an object URL for the file, which the draft owns
   * and [`releaseImages`] gives back. */
  preview: string;
};

/** Leave room for base64 expansion, the prompt, and the RPC envelope inside the
 * 8 MiB WebSocket and Pi record limits. The daemon enforces the same budget
 * (`MAX_PROMPT_IMAGES` / `MAX_PROMPT_IMAGE_BYTES` in `crates/nexo-proto`): its
 * copy is the one that decides, and this one only keeps a paste that cannot be
 * sent from being read at all. */
export const MAX_DRAFT_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_DRAFT_IMAGES = 8;

/** What Pi can decode. The daemon refuses the rest, and its list is the one that
 * decides; this one names the same four formats in the error the user sees. */
const SUPPORTED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** `btoa` takes one string, so a file's bytes go through it in slices: building
 * the whole character string first would hold the image three times over.
 *
 * A slice is a whole number of three-byte groups, because `btoa` pads every call
 * to a multiple of four characters. A slice that ended mid-group would leave
 * `=` inside the joined string, and a decoder stops there: Pi decodes a prompt's
 * image as one stream, so a 32 KiB slice boundary would cut it off at 32 KiB.
 * 32766 is 10922 groups, and small enough for `fromCharCode`'s argument list. */
const BASE64_CHUNK = 0x7ffe;

export type ImageIntake = {
  images: ComposerImage[];
  error: string | null;
};

/** Admit images synchronously, before a second paste can consume the same slots.
 * Non-image files are left to the input's normal paste behaviour. */
export function addPastedImages(
  current: readonly ComposerImage[],
  files: readonly File[],
  newId: () => string,
): ImageIntake {
  const images = [...current];
  let totalBytes = current.reduce((total, image) => total + image.file.size, 0);
  let error: string | null = null;
  for (const file of files) {
    if (!file.type.startsWith("image/")) continue;
    if (!SUPPORTED_IMAGE_TYPES.has(file.type)) {
      error = t("errors.imageType");
    } else if (file.size === 0) {
      error = t("errors.imageEmpty");
    } else if (images.length >= MAX_DRAFT_IMAGES) {
      error = t("composer.tooManyImages", { count: MAX_DRAFT_IMAGES });
    } else if (totalBytes + file.size > MAX_DRAFT_IMAGE_BYTES) {
      error = t("errors.imagesTotal");
    } else {
      images.push({ id: newId(), file, preview: URL.createObjectURL(file) });
      totalBytes += file.size;
    }
  }
  return { images, error };
}

/** Gives back the object URLs of images the draft no longer holds — one removed
 * by the user, or a whole draft that was sent or dropped. */
export function releaseImages(images: readonly ComposerImage[]): void {
  for (const image of images) URL.revokeObjectURL(image.preview);
}

/** The draft's images as a prompt carries them, in the order they were pasted. */
export async function promptImages(images: readonly ComposerImage[]): Promise<PromptImage[]> {
  return Promise.all(images.map((image) => readPromptImage(image.file)));
}

/** Reads one image's bytes: base64 and the media type Pi takes with a prompt. */
export async function readPromptImage(file: File): Promise<PromptImage> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { data: base64(bytes), mimeType: file.type };
}

function base64(bytes: Uint8Array): string {
  let encoded = "";
  for (let start = 0; start < bytes.length; start += BASE64_CHUNK) {
    encoded += btoa(String.fromCharCode(...bytes.subarray(start, start + BASE64_CHUNK)));
  }
  return encoded;
}

/** Where an image a prompt carries is drawn from: the bytes behind their media
 * type, which is what a `data:` URI is. */
export function imageSource(image: PromptImage): string {
  return `data:${image.mimeType};base64,${image.data}`;
}
