/** The choices a new session starts with, kept in the app's storage.
 *
 * A session's model, thinking level and work mode are the session's, not the
 * window's. Remembering the last picks and applying them to a new thread's first
 * prompt keeps the user from repeating them in every thread. The agent's row
 * stays the source of truth once the thread exists — this is only what a fresh
 * one starts from.
 *
 * A model is one agent's route in one machine's configuration: the machines this
 * window controls run their own agents, and a name that means a process on one may
 * mean another process, or nothing at all, on the next. So the model and its level
 * are remembered per machine, and a machine the person has not chosen on starts
 * from the agent's default rather than from a model picked somewhere else. Which
 * agent a new session runs stays one choice for the window: it is the harness the
 * person works with, and an agent a machine does not have says so in its catalog.
 */

import { Storage, signal } from "nsh";
import { AGENT_KINDS, isAgentKind } from "./agentKinds";
import { enabledAgentKinds, isAgentEnabled } from "./agentSettings";
import type { CatalogModel } from "./modelCatalog";
import type { AgentKind, WorkMode } from "./protocol";
import type { EnvironmentId } from "./threads";

export const SESSION_PREFERENCE_STORAGE_KEY = "session_preference";
/** The key an earlier build stored the model alone under. Read once, then
 * replaced by the one above on the next pick. */
export const LEGACY_MODEL_STORAGE_KEY = "model_preference";

/** What a new session on one machine starts with. */
type MachinePreference = {
  model: CatalogModel | null;
  thinkingLevel: string | null;
};

type SessionPreference = {
  /** Which agent a thread the user has not opened yet should run. Kept here
   * because it is the same kind of decision as the model: what a new session
   * starts with, not what an existing one is. */
  agent: AgentKind;
  /** Each machine's own pick, by environment. A machine with no entry starts on
   * its agent's default. */
  machines: Record<EnvironmentId, MachinePreference>;
  /** The last mode picked for each agent. A mode id belongs to its agent, so a
   * Harness preset must not become one Pi or Codex is asked to run. */
  workModes: Partial<Record<AgentKind, WorkMode>>;
};

/** Nothing picked on that machine, the shape every reader can count on. */
const NO_MACHINE: MachinePreference = { model: null, thinkingLevel: null };
const NONE: SessionPreference = { agent: "pi", machines: {}, workModes: {} };
const preferred = signal<SessionPreference>(NONE);

function machineOf(preference: SessionPreference, environment: EnvironmentId): MachinePreference {
  return preference.machines[environment] ?? NO_MACHINE;
}

/** The agent to start a new thread on this machine with: the agent whose model was
 * picked there, because a model names its own agent — the two cannot disagree. A
 * machine nothing was picked on runs the agent the window last chose.
 *
 * The stored word is read as Pi when this build does not know it, which is what a
 * window written before the choice existed means. */
export function preferredAgent(environment: EnvironmentId): AgentKind {
  const candidate = machineOf(preferred(), environment).model?.agent ?? preferred().agent;
  if (isAgentEnabled(environment, candidate)) return candidate;
  return enabledAgentKinds(environment)[0] ?? candidate;
}

/** Keeps the agent the user just chose, for the machines that have no model of
 * their own to name one. */
export function rememberAgent(agent: AgentKind): void {
  store({ ...preferred(), agent });
}

/** The model to start a new session on this machine with, `null` before one was
 * picked there, when its agent is currently disabled, or after the stored one
 * turned out not to exist in its catalog. */
export function preferredModel(environment: EnvironmentId): CatalogModel | null {
  const model = machineOf(preferred(), environment).model;
  if (model !== null && !isAgentEnabled(environment, model.agent)) return null;
  return model;
}

/** The thinking level to start a new session on this machine with, `null` before
 * one was picked there or when the remembered model's agent is disabled. */
export function preferredThinkingLevel(environment: EnvironmentId): string | null {
  const machine = machineOf(preferred(), environment);
  if (machine.model !== null && !isAgentEnabled(environment, machine.model.agent)) return null;
  return machine.thinkingLevel;
}

/** The work mode a new session of this agent should start with, `null` before
 * the person has picked one. */
export function preferredWorkMode(agent: AgentKind): WorkMode | null {
  return preferred().workModes[agent] ?? null;
}

/** The agent a remembered value names. A word this build does not know reads as
 * Pi, which is what every older preference was. */
function agentFrom(raw: unknown): AgentKind {
  return isAgentKind(raw) ? raw : "pi";
}

function modelFrom(raw: unknown): CatalogModel | null {
  if (typeof raw !== "object" || raw === null) return null;
  const model = raw as { provider?: unknown; id?: unknown; name?: unknown };
  if (typeof model.provider !== "string" || typeof model.id !== "string") return null;
  const levels = (model as { levels?: unknown }).levels;
  return {
    agent: agentFrom((model as { agent?: unknown }).agent),
    provider: model.provider,
    id: model.id,
    name: typeof model.name === "string" && model.name !== "" ? model.name : model.id,
    /* A remembered route keeps the levels it declared, so a draft can offer them
     * again before the catalog has answered. */
    levels: Array.isArray(levels)
      ? levels.filter((level): level is string => typeof level === "string")
      : null,
  };
}

function machineFrom(raw: unknown): MachinePreference {
  if (typeof raw !== "object" || raw === null) return NO_MACHINE;
  const stored = raw as { model?: unknown; thinkingLevel?: unknown };
  return {
    model: modelFrom(stored.model),
    thinkingLevel: typeof stored.thinkingLevel === "string" ? stored.thinkingLevel : null,
  };
}

/** Each machine's pick, dropping the ones that hold nothing: an empty entry would
 * claim the person had chosen on a machine where they had not. */
function machinesFrom(raw: unknown): Record<EnvironmentId, MachinePreference> {
  if (typeof raw !== "object" || raw === null) return {};
  const machines: Record<EnvironmentId, MachinePreference> = {};
  for (const [environment, entry] of Object.entries(raw as Record<string, unknown>)) {
    const machine = machineFrom(entry);
    if (machine.model === null && machine.thinkingLevel === null) continue;
    machines[environment] = machine;
  }
  return machines;
}

function workModesFrom(raw: unknown): Partial<Record<AgentKind, WorkMode>> {
  if (typeof raw !== "object" || raw === null) return {};
  const stored = raw as Record<string, unknown>;
  const modes: Partial<Record<AgentKind, WorkMode>> = {};
  for (const agent of AGENT_KINDS) {
    const mode = stored[agent];
    if (typeof mode === "string" && mode.trim() !== "") modes[agent] = mode;
  }
  return modes;
}

/** The preference a previous window kept, once per launch. A read that fails, or
 * holds something that is not a model or a level word, leaves that half empty:
 * the next session simply starts on the agent's own default for it.
 *
 * `thisMachine` names the machine a window that kept one preference for the whole
 * window ran on — a stored pick from before the machines were kept apart belongs
 * there. Every other machine starts from nothing, because a model remembered on
 * one machine may not exist on another. */
export async function readStoredPreference(thisMachine?: EnvironmentId): Promise<void> {
  let next: SessionPreference = NONE;
  try {
    const raw = await Storage.getItem(SESSION_PREFERENCE_STORAGE_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw) as {
        agent?: unknown;
        machines?: unknown;
        model?: unknown;
        thinkingLevel?: unknown;
        workModes?: unknown;
      };
      const machines = machinesFrom(parsed.machines);
      if (thisMachine !== undefined && (parsed.model !== undefined || parsed.thinkingLevel !== undefined)) {
        const older = machineFrom(parsed);
        if (older.model !== null || older.thinkingLevel !== null) {
          /* What the window keeps per machine wins over the one pick it used to
           * keep for all of them. */
          const kept = machines[thisMachine] ?? NO_MACHINE;
          machines[thisMachine] = {
            model: kept.model ?? older.model,
            thinkingLevel: kept.thinkingLevel ?? older.thinkingLevel,
          };
        }
      }
      next = {
        agent: agentFrom(parsed.agent),
        machines,
        workModes: workModesFrom(parsed.workModes),
      };
    } else {
      /* A model stored alone by an earlier build is still the user's choice —
       * on the machine that window ran on, which is this one. */
      const legacy = await Storage.getItem(LEGACY_MODEL_STORAGE_KEY);
      if (legacy !== null && thisMachine !== undefined) {
        const model = modelFrom(JSON.parse(legacy));
        if (model !== null) {
          next = {
            agent: "pi",
            machines: { [thisMachine]: { model, thinkingLevel: null } },
            workModes: {},
          };
        }
      }
    }
  } catch {
    /* Stored text that is not JSON reads as no preference. */
  }
  preferred.set(next);
}

function store(next: SessionPreference): void {
  preferred.set(next);
  const written =
    next.agent === "pi"
      && Object.keys(next.machines).length === 0
      && Object.keys(next.workModes).length === 0
      ? Storage.removeItem(SESSION_PREFERENCE_STORAGE_KEY)
      : Storage.setItem(SESSION_PREFERENCE_STORAGE_KEY, JSON.stringify(next));
  void written
    .then(() => Storage.removeItem(LEGACY_MODEL_STORAGE_KEY))
    .catch(() => {
      /* Losing a preference is not worth a message: the next session starts on
       * the agent's default and the next pick is remembered again. */
    });
}

/** Keeps one machine's half of the pick, leaving every other machine's alone. A
 * model also names the agent it belongs to, so picking one moves the agent the
 * threads that follow run. */
function storeMachine(environment: EnvironmentId, patch: Partial<MachinePreference>, agent?: AgentKind): void {
  const current = preferred();
  const machine = { ...machineOf(current, environment), ...patch };
  const machines = { ...current.machines };
  /* A machine with nothing left to remember has no entry: one holding two nulls
   * would claim the person had chosen there. */
  if (machine.model === null && machine.thinkingLevel === null) delete machines[environment];
  else machines[environment] = machine;
  store({ ...current, ...(agent === undefined ? {} : { agent }), machines });
}

/** Keeps the model the user just picked for this machine's sessions that follow. */
export function rememberModel(environment: EnvironmentId, model: CatalogModel): void {
  storeMachine(environment, { model }, model.agent);
}

/** Keeps the thinking level the user just picked for this machine's sessions. */
export function rememberThinkingLevel(environment: EnvironmentId, level: string): void {
  storeMachine(environment, { thinkingLevel: level });
}

/** Keeps the work mode the user just picked for this agent's next session. */
export function rememberWorkMode(agent: AgentKind, mode: WorkMode): void {
  const value = mode.trim();
  if (value === "") return;
  store({ ...preferred(), workModes: { ...preferred().workModes, [agent]: value } });
}

/** Drops a model the machine's agent would not accept, so the next session there
 * is not held up by one it no longer has. */
export function forgetModel(environment: EnvironmentId): void {
  storeMachine(environment, { model: null });
}

/** Drops a level the session's model would not accept, as the level belongs to
 * the model rather than to the app. */
export function forgetThinkingLevel(environment: EnvironmentId): void {
  storeMachine(environment, { thinkingLevel: null });
}
