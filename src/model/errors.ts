/**
 * Shared command error signal, failure reporting, and thread-to-daemon lookup.
 *
 * Pure leaf over `daemonCommands`, `daemonProjection`, and `environments`, so
 * domain modules can report failures without importing `src/appModel.ts`.
 */

import { signal } from "nsh";
import { t } from "nsh/i18n";
import { DaemonCommands, DaemonFailure } from "../daemonCommands";
import { projectedShell } from "../daemonProjection";
import { commandsForEnvironment } from "../environments";

/** One command failure, shown until the next action clears it. It is the window's
 * own error, unlike an environment's connection error, which belongs to the row. */
export const connectionError = signal("");

/** The commands for a thread, chosen by the daemon that owns its row. */
export function commandsForThread(id: string | null): DaemonCommands | null {
  if (id === null) return null;
  const shell = projectedShell(id);
  return shell === null ? null : commandsForEnvironment(shell.environmentId);
}

/* What a failed command means for the window. The daemon's message is written for
 * a person, so it is shown rather than replaced; the two cases where the code
 * changes what the app does are named here rather than at every call site. */
export function reportFailure(method: string, error: unknown): void {
  if (error instanceof DaemonFailure) {
    /* A thread with no process has nothing to abort and no queue to clear. That is
     * an answer, not a fault to show, and Esc is the key that hits it most often. */
    if (error.code === "RUNTIME_GONE" && (method === "pi.abort" || method === "pi.clearQueue")) {
      return;
    }
    connectionError.set(error.message);
    return;
  }
  const detail = error instanceof Error ? error.message : String(error);
  connectionError.set(t("errors.methodFailed", { method, detail }));
}
