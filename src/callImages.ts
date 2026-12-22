/** The bytes behind the pictures a tool call reported.
 *
 * A call's details name a file the daemon wrote beside its thread, so a transcript
 * page, a live update and a replay stay small — a screenshot is a megabyte, and
 * every frame that mentioned the call used to carry it. The row asks for one when
 * it is drawn, and the answer becomes a data URI the image view already knows how
 * to show.
 *
 * The cache is scoped by environment and thread as well as by reference, and its
 * invalidation rule is the reference itself: a reference is the SHA-256 of the
 * bytes, so the same name can never stand for different pixels. Nothing here has
 * to be dropped when a thread is deleted — the entries are only reached through
 * rows that no longer exist — and the byte budget is what bounds a window that
 * scrolls through a long, image-heavy transcript.
 */

import { signal } from "nsh";
import type { EnvironmentId } from "./threads";
import { commandsForEnvironment } from "./environments";

/** How many bytes of decoded images one window keeps. A screenshot is ~1 MB, so
 * this is a few screens' worth of pictures rather than a whole thread's. */
const CACHE_BYTES = 32 * 1024 * 1024;

type Entry = { source: string; bytes: number };

const sources = new Map<string, Entry>();
const inFlight = new Set<string>();
const failures = new Map<string, string>();
const revision = signal(0);

/** A key for one picture: the thread it belongs to, and the reference itself. */
export function callImageKey(environment: EnvironmentId, threadId: string, ref: string): string {
  return `${environment}\u0000${threadId}\u0000${ref}`;
}

/** The data URI for this picture, or `null` until it arrives. */
export function callImageSource(key: string): string | null {
  revision();
  return sources.get(key)?.source ?? null;
}

/** Why this picture could not be fetched, or `null`. A refusal is shown the way a
 * broken image is: the box says retry, and pressing it asks again. */
export function callImageFailure(key: string): string | null {
  revision();
  return failures.get(key) ?? null;
}

/** Asks for one picture if it is not here and not already on its way. Called from
 * the row that draws it, so a picture is fetched when it is on screen and not
 * before. */
export function ensureCallImage(
  key: string,
  environment: EnvironmentId,
  threadId: string,
  ref: string,
): void {
  if (sources.has(key) || inFlight.has(key) || failures.has(key)) return;
  const daemon = commandsForEnvironment(environment);
  if (daemon === null) return;
  inFlight.add(key);
  void daemon
    .callImage(threadId, ref)
    .then((image) => rememberCallImage(key, `data:${image.mimeType};base64,${image.data}`, image.bytes))
    .catch((error: unknown) => {
      failures.set(key, error instanceof Error ? error.message : String(error));
      revision.update((value) => value + 1);
    })
    .finally(() => inFlight.delete(key));
}

/** Puts a picture in the cache. This is how a fetch lands, and how a view with
 * the bytes already in hand (a test probe, say) draws one without a daemon. */
export function rememberCallImage(key: string, source: string, bytes: number): void {
  sources.set(key, { source, bytes });
  trim();
  revision.update((value) => value + 1);
}

/** Forgets a refused picture so the next press asks again. */
export function retryCallImage(key: string): void {
  failures.delete(key);
  revision.update((value) => value + 1);
}

/** Keeps the cache inside its byte budget, oldest entries first. */
function trim(): void {
  let total = 0;
  for (const entry of sources.values()) total += entry.bytes;
  for (const [key, entry] of sources) {
    if (total <= CACHE_BYTES) break;
    sources.delete(key);
    total -= entry.bytes;
  }
}
