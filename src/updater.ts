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

import { signal } from "nsh";
import { checkForUpdate, downloadUpdate, installAndRestart, installOnQuit, shellInfo } from "nsh/updater";

/** Where the flow is. `available` is a release this install cannot replace itself
 * with (a store build): the page offers its URL instead of downloading. */
export type UpdatePhase =
  | "unavailable"
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "downloading"
  | "ready"
  | "failed";

export type UpdateState = {
  phase: UpdatePhase;
  /** The version the last check offered. */
  version: string | null;
  /** Where that version can be had by hand. */
  url: string | null;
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
/** The startup check is once per launch, however often the app re-renders. */
let started = false;

function note(next: Partial<UpdateState>): void {
  state.set({ ...state(), ...next });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  note({ phase: "checking", message: null });
  try {
    const found = await checkForUpdate();
    if (found === null) {
      note({ phase: "current", version: null, url: null });
      return;
    }
    if (!found.canInstall) {
      note({ phase: "available", version: found.version, url: found.url });
      return;
    }
    note({ phase: "downloading", version: found.version, url: found.url, received: 0, total: null });
    await downloadUpdate(({ received, total }) => {
      note({ received, total: total ?? null });
    });
    // Staged now, swapped in when this process exits: a download that took a
    // minute must not ask the user to sit through it again.
    await installOnQuit();
    note({ phase: "ready", received: 0, total: null });
  } catch (error: unknown) {
    note({ phase: "failed", message: messageOf(error) });
  } finally {
    busy = false;
  }
}

/** The startup check: once per launch, and never in a development run. */
export function beginUpdateCheck(): void {
  if (started) return;
  started = true;
  void checkForUpdates();
}

/**
 * Installs the downloaded release now and restarts the app into it. The promise
 * settles only when that failed — a successful install quits this process — so
 * arriving here with an error means the app is still what it was.
 */
export async function installUpdateNow(): Promise<void> {
  if (state().phase !== "ready") return;
  try {
    await installAndRestart();
  } catch (error: unknown) {
    note({ phase: "failed", message: messageOf(error) });
  }
}
