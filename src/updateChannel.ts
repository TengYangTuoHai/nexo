/** Which update channel this install follows.
 *
 * A channel is a name `nsh.json`'s `"updater": { "channels" }` maps to a manifest
 * URL, and `checkForUpdate({ channel })` reads that manifest instead of the
 * default one. The package says where each channel is; this module says which one
 * this install asked for. The split is deliberate: a window must not be able to
 * point itself at a feed the app has not declared, so an unknown name reaches
 * `checkForUpdate` as a refusal rather than as a URL.
 *
 * The choice is stored, not derived, because nothing else knows it: the installed
 * app carries the same manifests whichever channel it follows, so a build that lost
 * it would silently go back to stable — the failure a person on a preview notices
 * only when the next preview never arrives.
 */

import { Storage, signal } from "nsh";

/** The channel a release build follows: the app's own `"updater"` source. `null`
 * wherever a check asks for no channel, which is the same thing. */
export const STABLE_CHANNEL = "stable";

/** The one other name `nsh.json` declares. */
export const PREVIEW_CHANNEL = "preview";

export const UPDATE_CHANNEL_STORAGE_KEY = "update_channel";

/** The name a check passes, or `null` for the app's default source. */
export type UpdateChannel = typeof STABLE_CHANNEL | typeof PREVIEW_CHANNEL;

const chosen = signal<UpdateChannel>(STABLE_CHANNEL);

/** The channel this install follows. Read before the first check of a launch: a
 * preview build that checked the stable feed on its first frame would replace
 * itself with the release it came from. */
export function updateChannel(): UpdateChannel {
  return chosen();
}

/** Any stored word that is not one of the declared names reads as stable: a value
 * from a build whose channel this one does not declare is not a channel. */
function channelFrom(raw: string | null): UpdateChannel {
  return raw === PREVIEW_CHANNEL ? PREVIEW_CHANNEL : STABLE_CHANNEL;
}

/** The channel a previous window kept, once per launch. A read that fails leaves
 * stable: a missing preview is a quieter failure than an install that leaves the
 * channel it was told to follow. */
export async function readStoredChannel(): Promise<void> {
  try {
    chosen.set(channelFrom(await Storage.getItem(UPDATE_CHANNEL_STORAGE_KEY)));
  } catch {
    chosen.set(STABLE_CHANNEL);
  }
}

/** Follows `channel` from the next check on. Stable is stored as the absence of a
 * choice, so an install that never left the default has nothing to read back. */
export function rememberChannel(channel: UpdateChannel): void {
  chosen.set(channel);
  const written =
    channel === STABLE_CHANNEL
      ? Storage.removeItem(UPDATE_CHANNEL_STORAGE_KEY)
      : Storage.setItem(UPDATE_CHANNEL_STORAGE_KEY, channel);
  void written.catch(() => {
    /* A choice that could not be kept still applies to this run; the next launch
     * starts on stable and the person switches again. */
  });
}
