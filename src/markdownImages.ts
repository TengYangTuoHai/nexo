/** The pictures a reply's Markdown names by a path on the daemon's machine.
 *
 * A Markdown destination is usually something the view loads itself: an `https:`
 * URL, a `data:` URI, an imported `asset:/` file. A reply from an agent that took
 * a screenshot writes the file's path instead (`![shot](/…/shot.png)`), and nsh
 * will not load it: local media is read only under `capabilities.fs.read`, which
 * Nexo does not ask for — the window reads nothing from the disk, the daemon does.
 * So a path is fetched as bytes from the daemon, the way a tool call's picture
 * already is, and drawn from a `data:` URI (`threads.imageFile`).
 *
 * The destination travels as the reply wrote it. The daemon resolves a relative
 * one against the thread's workspace, which is the directory the agent ran in and
 * so the file a relative link means; a URL is never sent there.
 *
 * What is kept here is a bridge, not a source of truth. A mount asks again: a path
 * can be rewritten — an agent retaking a screenshot into the same file — and only
 * the daemon can say what the file holds now. An entry already here paints at once
 * while the fresh bytes travel, which is what keeps a row that scrolled out of the
 * list from coming back empty.
 */

import { signal } from "nsh";
import { activeEnvironmentId } from "./appModel";
import { commandsForEnvironment } from "./environments";
import { activeThreadId } from "./threads";
import type { EnvironmentId } from "./threads";

/** How many bytes of pictures one window keeps while it re-reads them. A
 * screenshot is around a megabyte, so this is a few screens of replies rather
 * than a whole thread. */
const BUDGET_BYTES = 32 * 1024 * 1024;

/** One picture the daemon read, as the view draws it. */
type Entry = {
  /** A `data:` URI of its bytes. */
  source: string;
  /** The decoded length, for the budget. */
  bytes: number;
  /** The size its header states, when the daemon could read it. */
  width: number | null;
  height: number | null;
};

/** One destination to read: the file as the reply wrote it, and who owns it. */
export type LocalImageTarget = {
  /** Its identity here: the environment, the thread and the destination. */
  readonly key: string;
  readonly environment: EnvironmentId;
  readonly thread: string;
  /** The path as the reply wrote it; the daemon resolves a relative one. */
  readonly path: string;
};

const entries = new Map<string, Entry>();
const failures = new Map<string, string>();
const inFlight = new Set<string>();
const revision = signal(0);

/** The file this Markdown destination names, or `null` for a destination the view
 * loads itself (and for a reply drawn where no thread is open, which has no
 * workspace to resolve a relative path against). */
export function localImageTarget(src: string): LocalImageTarget | null {
  const path = localPath(src);
  const thread = activeThreadId();
  if (path === null || thread === null) return null;
  const environment = activeEnvironmentId();
  return {
    key: `${environment}\u0000${thread}\u0000${path}`,
    environment,
    thread,
    path,
  };
}

/** The picture already read for this target, or `null`. */
export function markdownImageEntry(key: string): Entry | null {
  revision();
  return entries.get(key) ?? null;
}

/** Why this target has no picture, or `null`. A read that failed while an earlier
 * one is still drawn is not a reason to take that picture away. */
export function markdownImageFailure(key: string): string | null {
  revision();
  if (entries.has(key)) return null;
  return failures.get(key) ?? null;
}

/** Asks the daemon for this picture, unless that is already on its way.
 *
 * Called when the picture is drawn and when the connection comes back: a reply
 * that scrolled out of the list draws again on the way back, and painting the
 * bytes that are already here while the fresh read travels is what keeps that
 * from flashing. */
export function ensureMarkdownImage(target: LocalImageTarget): void {
  if (inFlight.has(target.key)) return;
  const daemon = commandsForEnvironment(target.environment);
  if (daemon === null) return;
  inFlight.add(target.key);
  void daemon
    .imageFile(target.thread, target.path)
    .then((image) => {
      const source = `data:${image.mimeType};base64,${image.data}`;
      const previous = entries.get(target.key);
      entries.set(target.key, {
        source,
        bytes: image.bytes,
        width: image.width,
        height: image.height,
      });
      failures.delete(target.key);
      trim();
      if (previous === undefined || previous.source !== source) {
        revision.update((value) => value + 1);
      }
    })
    .catch((error: unknown) => {
      failures.set(target.key, readFailure(error));
      revision.update((value) => value + 1);
    })
    .finally(() => {
      inFlight.delete(target.key);
    });
}

/** Keeps the pictures inside the byte budget, oldest first. */
function trim(): void {
  let total = 0;
  for (const entry of entries.values()) total += entry.bytes;
  for (const [key, entry] of entries) {
    if (total <= BUDGET_BYTES) break;
    entries.delete(key);
    total -= entry.bytes;
  }
}

/** The path a Markdown destination names, or `null` when it is a URL the view can
 * load itself.
 *
 * A destination may carry a fragment or a query (a viewer's suffix) and URL
 * escapes (a space written as `%20`): the file is the part before them, decoded.
 * A protocol-relative source (`//host/…`) is a URL, not the path it looks like. */
function localPath(value: string): string | null {
  let path = value.split(/[?#]/u)[0] ?? "";
  try {
    path = decodeURIComponent(path);
  } catch {
    return null; // Malformed escapes name no file.
  }
  if (path === "" || /[\u0000-\u001f\u007f]/u.test(path)) return null;
  // A Windows drive or a UNC share is a path even though it holds a colon.
  if (/^[A-Za-z]:[\\/]/u.test(path) || path.startsWith("\\\\")) return path;
  if (path.startsWith("//")) return null;
  // `https:`, `data:`, `asset:` and `file:` are the view's to load (or to fail).
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(path)) return null;
  return path;
}

/** Why a read failed, in the daemon's words when it gave any. */
export function readFailure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
