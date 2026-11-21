/** The choices a new session starts with, kept in the app's storage.
 *
 * A session's model, thinking level and work mode are the session's, not the
 * window's. Remembering the last picks and applying them to a new thread's first
 * prompt keeps the user from repeating them in every thread. The agent's row
 * stays the source of truth once the thread exists — this is only what a fresh
 * one starts from.
 */

import { Storage, signal } from "nsh";
import type { CatalogModel } from "./modelCatalog";
import type { AgentKind, WorkMode } from "./protocol";

export const SESSION_PREFERENCE_STORAGE_KEY = "session_preference";
/** The key an earlier build stored the model alone under. Read once, then
 * replaced by the one above on the next pick. */
export const LEGACY_MODEL_STORAGE_KEY = "model_preference";

type SessionPreference = {
  /** Which agent a thread the user has not opened yet should run. Kept here
   * because it is the same kind of decision as the model: what a new session
   * starts with, not what an existing one is. */
  agent: AgentKind;
  model: CatalogModel | null;
  thinkingLevel: string | null;
  /** The last mode picked for each agent. A mode id belongs to its agent, so a
   * Harness preset must not become one Pi or Codex is asked to run. */
  workModes: Partial<Record<AgentKind, WorkMode>>;
};

const NONE: SessionPreference = { agent: "pi", model: null, thinkingLevel: null, workModes: {} };
const preferred = signal<SessionPreference>(NONE);

/** The agent to start a new thread with. A stored word this build does not know
 * reads as Pi, which is what a window written before the choice existed means. */
export function preferredAgent(): AgentKind {
  return preferred().agent;
}

/** Keeps the agent the user just chose for the threads that follow. */
export function rememberAgent(agent: AgentKind): void {
  store({ ...preferred(), agent });
}

/** The model to start a new session with, `null` before one was picked or after
 * the stored one turned out not to exist in Pi's catalog any more. */
export function preferredModel(): CatalogModel | null {
  return preferred().model;
}

/** The thinking level to start a new session with, `null` before one was picked. */
export function preferredThinkingLevel(): string | null {
  return preferred().thinkingLevel;
}

/** The work mode a new session of this agent should start with, `null` before
 * the person has picked one. */
export function preferredWorkMode(agent: AgentKind): WorkMode | null {
  return preferred().workModes[agent] ?? null;
}

/** The agent a remembered value names. A word this build does not know reads as
 * Pi, which is what every older preference was. */
function agentFrom(raw: unknown): AgentKind {
  return raw === "dsh" || raw === "codex" || raw === "claude" || raw === "omp" ? raw : "pi";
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

function workModesFrom(raw: unknown): Partial<Record<AgentKind, WorkMode>> {
  if (typeof raw !== "object" || raw === null) return {};
  const stored = raw as Record<string, unknown>;
  const modes: Partial<Record<AgentKind, WorkMode>> = {};
  for (const agent of ["pi", "dsh", "codex", "claude", "omp"] as const) {
    const mode = stored[agent];
    if (typeof mode === "string" && mode.trim() !== "") modes[agent] = mode;
  }
  return modes;
}

/** The preference a previous window kept, once per launch. A read that fails, or
 * holds something that is not a model or a level word, leaves that half empty:
 * the next session simply starts on Pi's own default for it. */
export async function readStoredPreference(): Promise<void> {
  let next: SessionPreference = NONE;
  try {
    const raw = await Storage.getItem(SESSION_PREFERENCE_STORAGE_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw) as {
        agent?: unknown;
        model?: unknown;
        thinkingLevel?: unknown;
        workModes?: unknown;
      };
      next = {
        agent: agentFrom(parsed.agent),
        model: modelFrom(parsed.model),
        thinkingLevel: typeof parsed.thinkingLevel === "string" ? parsed.thinkingLevel : null,
        workModes: workModesFrom(parsed.workModes),
      };
    } else {
      /* A model stored alone by an earlier build is still the user's choice. */
      const legacy = await Storage.getItem(LEGACY_MODEL_STORAGE_KEY);
      if (legacy !== null) {
        next = {
          agent: "pi",
          model: modelFrom(JSON.parse(legacy)),
          thinkingLevel: null,
          workModes: {},
        };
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
    next.model === null
      && next.thinkingLevel === null
      && next.agent === "pi"
      && Object.keys(next.workModes).length === 0
      ? Storage.removeItem(SESSION_PREFERENCE_STORAGE_KEY)
      : Storage.setItem(SESSION_PREFERENCE_STORAGE_KEY, JSON.stringify(next));
  void written
    .then(() => Storage.removeItem(LEGACY_MODEL_STORAGE_KEY))
    .catch(() => {
      /* Losing a preference is not worth a message: the next session starts on
       * Pi's default and the next pick is remembered again. */
    });
}

/** Keeps the model the user just picked for the sessions that follow. */
export function rememberModel(model: CatalogModel): void {
  store({ ...preferred(), agent: model.agent, model });
}

/** Keeps the thinking level the user just picked for the sessions that follow. */
export function rememberThinkingLevel(level: string): void {
  store({ ...preferred(), thinkingLevel: level });
}

/** Keeps the work mode the user just picked for this agent's next session. */
export function rememberWorkMode(agent: AgentKind, mode: WorkMode): void {
  const value = mode.trim();
  if (value === "") return;
  store({ ...preferred(), workModes: { ...preferred().workModes, [agent]: value } });
}

/** Drops a model Pi would not accept, so the next session is not held up by one
 * this Pi no longer has. */
export function forgetModel(): void {
  store({ ...preferred(), model: null });
}

/** Drops a level the session's model would not accept, as the level belongs to
 * the model rather than to the app. */
export function forgetThinkingLevel(): void {
  store({ ...preferred(), thinkingLevel: null });
}
