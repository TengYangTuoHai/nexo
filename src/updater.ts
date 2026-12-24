/**
 * The app's own update: what the last check found, and what this window did about
 * it.
 *
 * The rules are `nsh/updater`'s — `nsh.json`'s `"updater"` says where releases
 * are, the manifest is signed and the archive is checked against it before
 * anything is replaced. This module is the one flow the window runs: a check at
 * startup, and the same check from Settings; a version newer than the installed
 * one is downloaded in the background and left to install as the app quits, so
 * quitting is all the user has to do. Nothing here draws: the settings page says
 * what the state is in the app's own words.
 *
 * A run with no update configuration — `nsh run`, `nsh test`, the web — has no
 * installed app to replace and no source to ask, so it never checks; the state
 * says so instead of reporting "up to date", which would claim something it did
 * not verify. `shellInfo().version` answers exactly that: the framework fills it
 * from the update configuration the package carries, so it is `null` precisely
 * where a check could do nothing.
 */

import { signal, untracked } from "nsh";
import { checkForUpdate, downloadUpdate, installAndRestart, installOnQuit, shellInfo } from "nsh/updater";
import { STABLE_CHANNEL, readStoredChannel, rememberChannel, updateChannel } from "./updateChannel";
import { android } from "./platform";

/** Where the flow is. `available` is a release this install cannot replace itself
 * with (a store build): the page offers its URL instead of downloading. */
export type UpdatePhase =
  | "unavailable"
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "downloading"
  | "cancelled"
  | "ready"
  | "permission"
  | "failed";

export type UpdateState = {
  phase: UpdatePhase;
  /** The version the last check offered. */
  version: string | null;
  /** Where that version can be had by hand. */
  url: string | null;
  /** The channel the check that produced this state ran on. */
  channel: string;
  /** Bytes of the archive received, and its size when the manifest said it. */
  received: number;
  total: number | null;
  /** Why the last check or install did not finish. */
  message: string | null;
};

/** This run has no update source: a development host, or the web. */
const UPDATES_UNAVAILABLE = shellInfo().version === null;

const state = signal<UpdateState>({
  phase: UPDATES_UNAVAILABLE ? "unavailable" : "idle",
  version: null,
  url: null,
  channel: STABLE_CHANNEL,
  received: 0,
  total: null,
  message: null,
});

export function updateState(): UpdateState {
  return state();
}

/** One check at a time: the framework refuses a second operation anyway, and a
 * second run would only report that refusal as a failure. */
let busy = false;
/** A channel switch arrived while a check or download was running. It is run
 * once that operation settles, so the new channel is actually checked. */
let recheckRequested = false;
/** The startup check is once per launch, however often the app re-renders. */
let started = false;
/** Whether returning to the foreground should retry `installAndRestart()` once
 * after Android opened the "install unknown apps" settings page. Cleared as
 * soon as that resume attempt runs, so declining the permission and pressing
 * Back does not immediately bounce back into system settings. */
let retryAndroidAfterSettings = false;
/** The download in flight, so the page can stop it. `nsh/updater` answers an abort
 * with an `AbortError` and deletes the partial file, so the next check starts the
 * transfer over rather than resuming a half-file the user asked to discard. */
let download: AbortController | null = null;

function note(next: Partial<UpdateState>): void {
  state.set({ ...state(), ...next });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPermissionRequired(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "code" in error) {
    if ((error as { code?: unknown }).code === "ERR_NSH_UPDATE_PERMISSION_REQUIRED") return true;
  }
  // Fake module bridges and some host error paths drop custom properties on
  // thrown Error objects and keep the code only in the message text.
  return messageOf(error).includes("ERR_NSH_UPDATE_PERMISSION_REQUIRED");
}

/** Hands the verified APK downloaded by `nsh/updater` to Android's installer.
 * When the unknown-sources permission is missing, `nsh/updater` opens the
 * system settings page and rejects with `ERR_NSH_UPDATE_PERMISSION_REQUIRED`;
 * returning to the app retries once without re-opening settings in a loop. */
async function attemptAndroidInstall(allowResumeRetry: boolean): Promise<void> {
  try {
    await installAndRestart();
    retryAndroidAfterSettings = false;
    note({ phase: "ready", message: null });
  } catch (error: unknown) {
    if (isPermissionRequired(error)) {
      retryAndroidAfterSettings = allowResumeRetry;
      note({ phase: "permission", message: null });
      return;
    }
    retryAndroidAfterSettings = false;
    note({ phase: "failed", message: messageOf(error) });
  }
}

/**
 * Called when the app comes back to the foreground: if it just sent the person
 * to Android's unknown-sources settings page, try handing the already-verified
 * APK to the installer once.
 *
 * The caller is an effect watching the app's lifecycle, so the phase is read
 * untracked: this function writes the same state, and a resume that finds the
 * permission still missing writes "permission" again. An effect that read what
 * it writes would run itself again, and the runtime ends that as a potential
 * infinite loop.
 */
export function resumeAndroidUpdate(): void {
  if (!android || !retryAndroidAfterSettings) return;
  const phase = untracked(() => state().phase);
  if (phase !== "permission") return;
  retryAndroidAfterSettings = false;
  void attemptAndroidInstall(false);
}

/** What a check passes: the channel this install follows, or nothing for the
 * app's own source. `null` rather than a name keeps the default check exactly what
 * it was before channels existed, so an install on stable asks the same URL. */
function channelOptions(): { channel: string } | null {
  const channel = updateChannel();
  return channel === STABLE_CHANNEL ? null : { channel };
}

/**
 * Checks for a newer release and brings it as far as it goes without the user:
 * downloaded, then waiting for the app to quit. Safe to call again — a check
 * that failed asks the framework again, and a downloaded archive stays where it
 * is until it is installed.
 */
export async function checkForUpdates(): Promise<void> {
  if (UPDATES_UNAVAILABLE || busy) return;
  busy = true;
  /* The download this run started, kept in a local as well as in `download`: the
   * catch below asks it whether the stop came from this window, and the promise has
   * no reason to still hold a controller by then. */
  let started: AbortController | null = null;
  /* The channel is recorded with the check that used it: the page reports what
   * this state is about, and a check that ran before the person switched must not
   * be described as the new channel's. */
  note({ phase: "checking", message: null, channel: updateChannel() });
  try {
    const found = await checkForUpdate(channelOptions());
    if (found === null) {
      note({ phase: "current", version: null, url: null });
      return;
    }
    if (!found.canInstall) {
      note({ phase: "available", version: found.version, url: found.url });
      return;
    }
    /* The controller is in place before the phase says a download is running: a
     * stop asked as soon as it reads "downloading" has to find something to abort,
     * and an ask that found nothing would be silently ignored. */
    started = new AbortController();
    download = started;
    retryAndroidAfterSettings = false;
    note({ phase: "downloading", version: found.version, url: found.url, received: 0, total: null });
    await downloadUpdate(
      ({ received, total }) => {
        note({ received, total: total ?? null });
      },
      { signal: started.signal },
    );
    if (android) {
      // Android cannot swap itself on quit: hand the verified APK to the system
      // installer now.
      note({ phase: "ready", version: found.version, url: found.url, received: 0, total: null, message: null });
      await attemptAndroidInstall(true);
      return;
    }
    // Staged now, swapped in when this process exits: a download that took a
    // minute must not ask the user to sit through it again.
    await installOnQuit();
    note({ phase: "ready", received: 0, total: null });
  } catch (error: unknown) {
    /* Stopping is an answer, not a fault, and the framework's error cannot say
     * which it was: what comes back keeps its message and loses its name. The
     * controller this run made is the one thing that knows. */
    if (started?.signal.aborted === true) {
      note({ phase: "cancelled", received: 0, total: null, message: null });
    } else {
      note({ phase: "failed", message: messageOf(error) });
    }
  } finally {
    download = null;
    busy = false;
    if (recheckRequested) {
      recheckRequested = false;
      void checkForUpdates();
    }
  }
}

/** Stops the download in flight, if there is one. The framework winds the transfer
 * down on its own, so this only asks; the state moves when the check's promise
 * settles. */
export function cancelUpdateDownload(): void {
  if (state().phase !== "downloading") return;
  download?.abort();
}

/** The channel this install follows, for the page's switch. */
export function currentChannel(): string {
  return updateChannel();
}

/** Follows `channel` from the next check on, and checks now: the switch says where
 * a check looks, and a page still reporting the other feed's answer would look
 * broken. An update already downloaded is kept — it is a newer version this install
 * was offered, and the switch changes where the next check looks, not what this one
 * found. */
export function setChannel(channel: "stable" | "preview"): void {
  rememberChannel(channel);
  if (busy) {
    // The check in flight belongs to the previous channel. Queue one for the
    // chosen channel rather than dropping the switch on the floor.
    recheckRequested = true;
    return;
  }
  void checkForUpdates();
}

/** The startup check: once per launch, and never in a development run.
 *
 * The stored channel is read first, and the check waits for it: a preview install
 * that checked the stable feed on its first frame would offer itself the release it
 * came from, and install it on the way out. */
export function beginUpdateCheck(): void {
  if (started) return;
  started = true;
  void readStoredChannel().then(checkForUpdates);
}

/**
 * Installs the downloaded release now and restarts the app into it. The promise
 * settles only when that failed — a successful install quits this process — so
 * arriving here with an error means the app is still what it was.
 */
export async function installUpdateNow(): Promise<void> {
  if (android) {
    if (state().phase !== "ready" && state().phase !== "permission") return;
    await attemptAndroidInstall(true);
    return;
  }
  if (state().phase !== "ready") return;
  try {
    await installAndRestart();
  } catch (error: unknown) {
    note({ phase: "failed", message: messageOf(error) });
  }
}
