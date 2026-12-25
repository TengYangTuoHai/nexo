/** Per-environment agent configuration mirrored from each connected daemon.
 *
 * Each daemon owns which adapted agents are enabled and what binary path each
 * agent launches from (`environment.agents` / `environment.setAgent`). Keeping
 * the mirror in a pure module lets Settings, the desktop and mobile model
 * pickers, draft preferences, and catalog prefetching all read one source of
 * truth without importing any UI layer.
 */

import { signal } from "nsh";
import { AGENT_KINDS } from "./agentKinds";
import type { AgentConfig, AgentKind, AgentSettings } from "./protocol";
import type { EnvironmentId } from "./threads";

/** Canonical display order of agents in pickers and Settings → Agents. */
export const AGENT_DISPLAY_ORDER: readonly AgentKind[] = [
  "pi",
  "ei",
  "dsh",
  "codex",
  "claude",
  "omp",
  "agy",
];

/** The default executable name searched on PATH for each agent, used for
 * binary-path placeholders. */
export const AGENT_DEFAULT_BINARY: Record<AgentKind, string> = {
  pi: "pi",
  ei: "ei",
  dsh: "dsh",
  codex: "codex",
  claude: "claude",
  omp: "omp",
  agy: "agy",
};

const settingsByEnvironment = signal<Record<EnvironmentId, AgentSettings>>({});

/** The daemon's latest multi-agent settings snapshot for `environmentId`, or
 * `null` before it has answered. */
export function agentSettingsFor(environmentId: EnvironmentId): AgentSettings | null {
  return settingsByEnvironment()[environmentId] ?? null;
}

/** One agent's entry on `environmentId`, or `null` before the daemon answers. */
export function agentConfigFor(
  environmentId: EnvironmentId,
  agent: AgentKind,
): AgentConfig | null {
  const snapshot = settingsByEnvironment()[environmentId];
  if (snapshot === undefined) return null;
  return snapshot.agents.find((entry) => entry.agent === agent) ?? null;
}

/** Whether `agent` is enabled on `environmentId`. Defaults to `true` before the
 * daemon answers (or when talking to an older daemon without `environment.agents`)
 * so startup and legacy remotes never hide agents unexpectedly. */
export function isAgentEnabled(environmentId: EnvironmentId, agent: AgentKind): boolean {
  const entry = agentConfigFor(environmentId, agent);
  return entry === null ? true : entry.enabled;
}

/** The enabled agents on `environmentId`, in `AGENT_DISPLAY_ORDER`. */
export function enabledAgentKinds(environmentId: EnvironmentId): AgentKind[] {
  const snapshot = settingsByEnvironment()[environmentId];
  if (snapshot === undefined) return [...AGENT_DISPLAY_ORDER];
  const enabled = new Map<AgentKind, boolean>();
  for (const entry of snapshot.agents) enabled.set(entry.agent, entry.enabled);
  return AGENT_DISPLAY_ORDER.filter((agent) => enabled.get(agent) ?? true);
}

/** Records a daemon's latest multi-agent settings snapshot. */
export function noteAgentSettings(environmentId: EnvironmentId, snapshot: AgentSettings): void {
  settingsByEnvironment.set({ ...settingsByEnvironment(), [environmentId]: snapshot });
}

/** Drops the cached snapshot for an environment whose store changed or disconnected. */
export function clearAgentSettings(environmentId: EnvironmentId): void {
  const current = settingsByEnvironment();
  if (!(environmentId in current)) return;
  const next = { ...current };
  delete next[environmentId];
  settingsByEnvironment.set(next);
}

/** Resets all mirrored agent settings (for isolated tests). */
export function resetAgentSettings(): void {
  settingsByEnvironment.set({});
}

/** Sanity check that every `AgentKind` has a display order entry. */
export const _ALL_AGENTS_ORDERED: readonly AgentKind[] = AGENT_KINDS;
