/**
 * Settings dialog visibility and daemon Pi program read/save state.
 *
 * Pure leaf over `daemonCommands`, `environments`, `permissions`, and
 * `settingsDialog`.
 */

import { signal } from "nsh";
import { t } from "nsh/i18n";
import { DaemonFailure } from "../daemonCommands";
import { commandsForEnvironment, environmentReady } from "../environments";
import { closePermissionsMenu } from "../permissions";
import {
  notePiProgram,
  notePiRefusal,
  notePiSaving,
  piDraft,
  piSaving,
  settingsEnvironmentId,
} from "../settingsDialog";

/** Whether the settings dialog is open. What the dialog *shows* lives with it
 * (`src/settingsDialog.tsx`): a dialog's content is its own reactive root, so a
 * value handed to it as a prop would be the one it opened with. */
export const settingsOpen = signal(false);

/** Opens the dialog from the sidebar's control, or closes it again.
 *
 * The read happens on open rather than at startup: the answer is a couple of `stat`
 * calls the daemon makes, not something worth doing before the transcript is on
 * screen, and a panel that opened with a stale path would show a program the daemon
 * had stopped using. */
export function openSettings() {
  if (settingsOpen()) {
    settingsOpen.set(false);
    return;
  }
  closePermissionsMenu();
  settingsOpen.set(true);
}

let settingsReadGeneration = 0;

/** Starts one read of Pi's program for settings, and returns its generation: a
 * response is shown only while it is still the newest read. */
export function beginSettingsRead(): number {
  return ++settingsReadGeneration;
}

/** Whether a response belongs to the newest settings read. */
export function settingsReadIsCurrent(generation: number): boolean {
  return generation === settingsReadGeneration;
}

/** Makes every response in flight stale, as closing the page does. */
export function invalidateSettingsReads(): void {
  ++settingsReadGeneration;
}

/** Names the Pi in the field, or clears the setting when the field is empty.
 *
 * The panel stays open on a refusal and shows the daemon's words: a rejected path is
 * something to fix and retry, and closing would throw away both the draft and the
 * reason. On success the panel redraws from the answer, which is the daemon saying
 * what it would exec now — not what this window typed into it. */
export function savePiProgram() {
  const environmentId = settingsEnvironmentId();
  const daemon = commandsForEnvironment(environmentId);
  if (daemon === null || !environmentReady(environmentId) || piSaving()) return;
  const generation = settingsReadGeneration;
  const named = piDraft().trim();
  notePiSaving(true);
  notePiRefusal(null);
  void daemon
    .setPiProgram(named === "" ? null : named)
    .then((program) => {
      if (generation === settingsReadGeneration) notePiProgram(program);
    })
    .catch((error: unknown) => {
      if (generation !== settingsReadGeneration) return;
      notePiRefusal(
        error instanceof DaemonFailure
          ? error.message
          : t("errors.methodFailed", { method: "environment.setPiProgram", detail: error instanceof Error ? error.message : String(error) }),
      );
    })
    .finally(() => {
      if (generation === settingsReadGeneration) notePiSaving(false);
    });
}
