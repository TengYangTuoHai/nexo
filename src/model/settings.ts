/**
 * Settings window visibility and daemon multi-agent configuration actions.
 *
 * Pure leaf over `daemonCommands`, `environments`, `permissions`, `agentSettings`,
 * and `settingsWindow`.
 */

import { signal } from "nsh";
import { isAvailable, Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { noteAgentSettings } from "../agentSettings";
import { DaemonFailure } from "../daemonCommands";
import { commandsForEnvironment, environmentReady } from "../environments";
import { closePermissionsMenu } from "../permissions";
import type { AgentKind } from "../protocol";
import type { EnvironmentId } from "../threads";
import {
  agentBinaryDraft,
  agentSaving,
  beginAgentsRead,
  noteAgentBinaryDraft,
  noteAgentRefusal,
  noteAgentSaving,
  noteAgentsLoadError,
  noteAgentsUnsupported,
  noteSettingsAgents,
  settingsEnvironmentId,
} from "../settingsWindow";

/** Whether the settings window is open. What the window *shows* lives with it
 * (`src/settingsWindow.tsx`): a separate window's content is its own reactive root,
 * so a value handed to it as a prop would be the one it opened with. */
export const settingsOpen = signal(false);

let onAgentSettingsMutated: ((environmentId: EnvironmentId, agent: AgentKind) => void) | null = null;

/** Registers a callback invoked after an agent setting is updated on a daemon
 * so the model catalog can drop stale entries for that agent. */
export function setOnAgentSettingsMutated(
  listener: ((environmentId: EnvironmentId, agent: AgentKind) => void) | null,
): void {
  onAgentSettingsMutated = listener;
}

/** Opens the settings window from the sidebar's control or menu, or focuses it
 * if it is already open. */
export function openSettings() {
  closePermissionsMenu();
  if (settingsOpen()) {
    if (isAvailable) Window.get("settings")?.focus();
    return;
  }
  settingsOpen.set(true);
}

let settingsReadGeneration = 0;

/** Starts one read of agent settings for the settings window, returning its
 * generation so stale answers from an earlier open or environment are ignored. */
export function beginSettingsRead(): number {
  return ++settingsReadGeneration;
}

/** Whether a response belongs to the newest settings read. */
export function settingsReadIsCurrent(generation: number): boolean {
  return generation === settingsReadGeneration;
}

/** Makes every response in flight stale, as closing the window does. */
export function invalidateSettingsReads(): void {
  ++settingsReadGeneration;
}

/** Reads every adapted agent's configuration from `environmentId` for the
 * Settings → Agents page. */
export function refreshSettingsAgents(environmentId: EnvironmentId, generation: number): void {
  const daemon = commandsForEnvironment(environmentId);
  if (daemon === null || !environmentReady(environmentId)) return;
  if (!daemon.supportsAgentSettings()) {
    noteAgentsUnsupported(true);
    return;
  }
  beginAgentsRead();
  void daemon
    .agentSettings()
    .then((snapshot) => {
      if (!settingsReadIsCurrent(generation)) return;
      noteAgentSettings(environmentId, snapshot);
      noteSettingsAgents(snapshot);
    })
    .catch((error: unknown) => {
      if (!settingsReadIsCurrent(generation)) return;
      if (
        error instanceof DaemonFailure &&
        (error.code === "UNSUPPORTED_CAPABILITY" || error.code === "UNKNOWN_METHOD")
      ) {
        noteAgentsUnsupported(true);
        return;
      }
      noteAgentsLoadError(error instanceof Error ? error.message : String(error));
    });
}

/** Enables or disables one agent on the currently selected Settings environment. */
export function toggleAgentEnabled(agent: AgentKind, enabled: boolean): void {
  const environmentId = settingsEnvironmentId();
  const daemon = commandsForEnvironment(environmentId);
  if (daemon === null || !environmentReady(environmentId) || agentSaving(agent)) return;
  const generation = settingsReadGeneration;
  noteAgentSaving(agent, true);
  noteAgentRefusal(agent, null);
  void daemon
    .setAgent(agent, { enabled })
    .then((snapshot) => {
      noteAgentSettings(environmentId, snapshot);
      onAgentSettingsMutated?.(environmentId, agent);
      if (generation === settingsReadGeneration) noteSettingsAgents(snapshot, agent);
    })
    .catch((error: unknown) => {
      if (generation !== settingsReadGeneration) return;
      noteAgentRefusal(
        agent,
        error instanceof DaemonFailure
          ? error.message
          : t("errors.methodFailed", {
              method: "environment.setAgent",
              detail: error instanceof Error ? error.message : String(error),
            }),
      );
    })
    .finally(() => {
      if (generation === settingsReadGeneration) noteAgentSaving(agent, false);
    });
}

/** Saves the binary path typed for `agent` (or clears it when empty). */
export function saveAgentBinaryPath(agent: AgentKind): void {
  const environmentId = settingsEnvironmentId();
  const daemon = commandsForEnvironment(environmentId);
  if (daemon === null || !environmentReady(environmentId) || agentSaving(agent)) return;
  const generation = settingsReadGeneration;
  const named = agentBinaryDraft(agent).trim();
  noteAgentSaving(agent, true);
  noteAgentRefusal(agent, null);
  void daemon
    .setAgent(agent, { binaryPath: named === "" ? null : named })
    .then((snapshot) => {
      noteAgentSettings(environmentId, snapshot);
      onAgentSettingsMutated?.(environmentId, agent);
      if (generation === settingsReadGeneration) noteSettingsAgents(snapshot, agent);
    })
    .catch((error: unknown) => {
      if (generation !== settingsReadGeneration) return;
      noteAgentRefusal(
        agent,
        error instanceof DaemonFailure
          ? error.message
          : t("errors.methodFailed", {
              method: "environment.setAgent",
              detail: error instanceof Error ? error.message : String(error),
            }),
      );
    })
    .finally(() => {
      if (generation === settingsReadGeneration) noteAgentSaving(agent, false);
    });
}

/** Clears the configured binary path for `agent` so the daemon resolves it from PATH. */
export function clearAgentBinaryPath(agent: AgentKind): void {
  noteAgentBinaryDraft(agent, "");
  saveAgentBinaryPath(agent);
}
