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
import { AndroidUpdater } from "nexo/native";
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
/** The Android updater's handle; only Android stages an APK. */
const androidNative = android ? new AndroidUpdater() : null;
/** The APK the last check downloaded and staged, on Android. */
let stagedApk: string | null = null;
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

type NativeResult = {
  ok?: boolean;
  code?: string;
  message?: string;
  path?: string;
  received?: number;
  size?: number;
};

function nativeResult(raw: string): NativeResult {
  try {
    return JSON.parse(raw) as NativeResult;
  } catch {
    return { ok: false, code: "BAD_NATIVE_REPLY", message: raw || "the Android updater answered nothing" };
  }
}

function nativeFailure(result: NativeResult): Error {
  const error = new Error(result.message ?? "the Android updater failed") as Error & { code?: string };
  if (result.code !== undefined) error.code = result.code;
  return error;
}

/** Downloads the update's APK into the app's private directory, streaming each
 * chunk to the native side so a tens-of-megabytes file never sits in the VM's
 * memory whole. The signed manifest has already named the URL; Android checks
 * the APK's signer when the installer runs. */
async function downloadAndroidApk(
  version: string,
  url: string,
  signal: AbortSignal,
  onProgress: (received: number, total: number | null) => void,
): Promise<string> {
  const native = androidNative;
  if (native === null) throw new Error("Android updates are unavailable on this platform");
  const begin = nativeResult(native.beginDownload(version));
  if (!begin.ok) throw nativeFailure(begin);
  const append = (chunk: Uint8Array): number => {
    const written = nativeResult(native.appendDownload(chunk));
    if (!written.ok) throw nativeFailure(written);
    return written.received ?? 0;
  };
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status} while downloading the update`);
    const header = response.headers.get("content-length");
    const declared = header === null ? Number.NaN : Number(header);
    const total = Number.isFinite(declared) && declared > 0 ? declared : null;
    onProgress(0, total);
    let received = 0;
    if (response.body !== null) {
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value !== undefined && value.byteLength > 0) {
            received = append(value);
            onProgress(received, total);
          }
        }
      } catch (error) {
        try {
          await reader.cancel();
        } catch {
          /* The stream is already winding down; the staging cleanup below is what matters. */
        }
        throw error;
      }
    } else {
      const bytes = new Uint8Array(await response.arrayBuffer());
      received = append(bytes);
      onProgress(received, total);
    }
    const finished = nativeResult(native.finishDownload());
    if (!finished.ok || finished.path === undefined) {
      throw nativeFailure(finished.ok ? { ok: false, message: "the Android updater staged no APK" } : finished);
    }
    return finished.path;
  } catch (error) {
    native.cancelDownload();
    throw error;
  }
}

/** Hands the staged APK to Android's installer. When the unknown-sources
 * permission is still missing, `openSettings` takes the person to the system
 * page; returning to the app resumes the install without reopening it. */
async function attemptAndroidInstall(openSettings: boolean): Promise<void> {
  const native = androidNative;
  if (native === null || stagedApk === null) return;
  const result = nativeResult(native.installApk(stagedApk));
  if (result.ok) {
    note({ phase: "ready", message: null });
    return;
  }
  if (result.code === "INSTALL_PERMISSION_REQUIRED") {
    note({ phase: "permission", message: null });
    if (openSettings) {
      const opened = nativeResult(native.openInstallSettings());
      if (!opened.ok) note({ phase: "permission", message: opened.message ?? null });
    }
    return;
  }
  note({ phase: "failed", message: result.message ?? "could not open the installer" });
}

/** Opens Android's "install unknown apps" page for Nexo. */
export function openAndroidInstallSettings(): void {
  if (!android || androidNative === null) return;
  const result = nativeResult(androidNative.openInstallSettings());
  if (!result.ok) note({ phase: "failed", message: result.message ?? "could not open the settings page" });
}

/**
 * Called when the app comes back to the foreground: if it was waiting for the
 * unknown-sources permission and the person granted it, open the installer.
 *
 * The caller is an effect watching the app's lifecycle, so the phase is read
 * untracked: this function writes the same state, and a resume that finds the
 * permission still missing writes "permission" again. An effect that read what
 * it writes would run itself again, and the runtime ends that as a potential
 * infinite loop — the failure a finished download showed instead of asking for
 * the permission.
 */
export function resumeAndroidUpdate(): void {
  if (!android) return;
  const phase = untracked(() => state().phase);
  if (phase !== "permission") return;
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
    if (android && !found.canInstall) {
      /* Android cannot replace its own bundle, so the app stages the APK the
       * signed manifest names and hands it to the system installer. */
      started = new AbortController();
      download = started;
      stagedApk = null;
      note({ phase: "downloading", version: found.version, url: found.url, received: 0, total: null });
      stagedApk = await downloadAndroidApk(
        found.version,
        found.url,
        started.signal,
        (received, total) => note({ received, total }),
      );
      note({ phase: "ready", version: found.version, url: found.url, received: 0, total: null, message: null });
      await attemptAndroidInstall(true);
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
    note({ phase: "downloading", version: found.version, url: found.url, received: 0, total: null });
    await downloadUpdate(
      ({ received, total }) => {
        note({ received, total: total ?? null });
      },
      { signal: started.signal },
    );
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
  if (android) androidNative?.cancelDownload();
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
    if (state().phase === "permission") {
      openAndroidInstallSettings();
      return;
    }
    if (state().phase !== "ready") return;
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
