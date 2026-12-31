/**
 * The agents' model catalogs, and the rules the model picker applies to them.
 *
 * A catalog belongs to an agent, not to a window: Pi keeps its configured models in
 * its own process, DeepSeek Harness keeps its provider routes in its host. What a
 * thread can run is therefore its agent's list, and which model a thread runs with
 * is the other half — that lives on the thread's shell (`src/threads.ts`). This
 * module mirrors what each agent reported and turns it into the rows, the agent
 * rail and the thinking levels the picker draws.
 *
 * Every agent can be known at once, because a composer whose thread does not exist
 * yet offers either one: the picker then shows every agent's providers, and the row
 * a person picks is what decides which agent the thread is created with. A thread
 * that exists asks only its own agent.
 *
 * An agent also answers twice — what the daemon kept from its last read, then the
 * live one — and only the second is the agent speaking. The kept rows fill the list
 * early and nothing else: they settle no read and never empty one.
 *
 * Whose answer the rows are is one daemon's: an agent is configured on a machine,
 * and the next machine runs its own. So the rows are this machine's until the
 * composer moves to another, which starts the list over rather than carrying a
 * model the new machine may not have.
 */

import { signal, untracked } from "nsh";
import { favoriteKey, modelFavorites } from "./modelFavorites";
import type { AgentKind } from "./protocol";

/** What the picker's rail can name: an agent, or the rail that holds the starred
 * models. A rail is a place to look, not a model source — the favorites rail is
 * not an agent, so it never reaches the catalog reads. */
export type RailKind = AgentKind | "favorites";

/** One model of one agent's catalog. Pi's `get_available_models` reports a name
 * and a route; the harness's `models/catalog` also names the efforts that
 * route declares, and the daemon passes them along as they are. */
export type CatalogModel = {
  /** Which agent runs this model. A thread's agent is fixed, so this is the row
   * that says which half of a draft's catalog a model came from. */
  agent: AgentKind;
  provider: string;
  id: string;
  name: string;
  /** The thinking levels this route declares, in the agent's own order — or null
   * when it said nothing about them. Every agent declares them in its catalog:
   * the harness as `reasoning.efforts`, Pi as each reasoning model's
   * `thinkingLevelMap`, which the daemon flattens into this field. That is how a
   * draft, which has no session to ask, can still offer the levels of the model it
   * would run. */
  levels: string[] | null;
};

/** What it takes to name a model: a catalog row, a thread's own model, or the copy
 * a draft remembered. Only a catalog row can carry the agent and the levels. */
export type ModelRef = {
  provider: string;
  id: string;
  agent?: AgentKind;
  levels?: string[] | null;
};

/** The order every agent's rows are shown in: the picker's rail, and the drafts
 * that offer every agent at once. */
const AGENT_ORDER: AgentKind[] = ["pi", "ei", "dsh", "codex", "claude", "omp", "agy"];

/** The empty catalog of each agent, so every reader sees the same shape. */
const NONE: Record<AgentKind, CatalogModel[]> = { pi: [], dsh: [], codex: [], claude: [], omp: [], ei: [], agy: [] };
const catalogs = signal<Record<AgentKind, CatalogModel[]>>(NONE);
/** No agent has a problem to report, the shape a fresh read starts from. */
const NO_PROBLEMS: Record<AgentKind, string | null> = { pi: null, dsh: null, codex: null, claude: null, omp: null, ei: null, agy: null };
/** Why an agent could not name its models — not installed, no profile, no
 * credentials. A problem is the agent's own words, shown where the models would be. */
const problems = signal<Record<AgentKind, string | null>>(NO_PROBLEMS);
/** The agents a catalog request is in flight for, so an empty list means loading,
 * not none. */
const fetching = signal<AgentKind[]>([]);
/** The thinking levels of the session's current route, in the agent's own order.
 * The daemon derives them from its independent catalog read and retains the
 * known current level when an older Pi omits its level map. */
const levels = signal<string[]>([]);
/** Bumped whenever the levels are cleared for a thread or model change, so an
 * answer that was asked for before the change is dropped instead of landing in
 * the new thread's or model's column. */
let levelsEpoch = 0;

/** Every model the window knows, from every agent, in the agents' own order. */
export function availableModels(): CatalogModel[] {
  const known = catalogs();
  return AGENT_ORDER.flatMap((agent) => known[agent]);
}

/** The models of one agent, or of every agent when `agent` is null — which is what
 * a draft's picker asks, and a thread's picker asks with its own agent. */
export function catalogModels(agent: AgentKind | null): CatalogModel[] {
  if (agent === null) return availableModels();
  return catalogs()[agent];
}

/** Catalog metadata supplies the display name; the selected route stays owned by
 * the session. A late catalog read never changes that route or its effort. */
export function catalogModelName(agent: AgentKind | null, model: (ModelRef & { name: string }) | null): string | null {
  if (model === null) return null;
  return catalogModels(agent).find((row) => row.provider === model.provider && row.id === model.id)?.name ?? model.name;
}

/** What an agent said when it could not name its models, if anything. */
export function catalogProblem(agent: AgentKind): string | null {
  return problems()[agent];
}

export function availableThinkingLevels(): string[] {
  return levels();
}

/** The levels a route declares, before any session runs it: the row the catalog
 * lists it as, else the copy a draft remembered when it picked. Null when the
 * agent omits the route's metadata, or when the row is not in the catalog. */
export function declaredLevels(model: ModelRef | null): string[] | null {
  if (model === null) return null;
  const row = availableModels().find(
    (entry) =>
      entry.provider === model.provider &&
      entry.id === model.id &&
      (model.agent === undefined || entry.agent === model.agent),
  );
  return row === undefined ? (model.levels ?? null) : row.levels;
}

/** Whether a catalog request is still running — for one agent when named, or
 * for any agent when omitted/null — which is what makes an empty list read as
 * "loading" rather than "nothing to show". */
export function catalogFetching(agent?: AgentKind | null): boolean {
  const active = fetching();
  if (agent === undefined || agent === null) return active.length > 0;
  return active.includes(agent);
}

export function setCatalogFetching(agent: AgentKind, active: boolean): void {
  /* Read untracked so callers running inside a prefetch effect never subscribe
   * that effect to `fetching()` and spin into a retry storm when a read ends. */
  const current = untracked(fetching);
  const next = active ? [...current.filter((entry) => entry !== agent), agent] : current.filter((entry) => entry !== agent);
  if (next.length === current.length && next.every((entry, index) => entry === current[index])) return;
  fetching.set(next.length === 0 ? [] : next);
}

/** Forgets every request in flight when the composer moves to another catalog
 * scope. The rows stay: a previous answer is still useful while the new scope is
 * read, but no old request may keep the new sheet saying it is loading. */
export function clearCatalogFetching(): void {
  if (untracked(fetching).length === 0) return;
  fetching.set([]);
}

/** A route's declared levels, as the agent spelled them; null when it named none,
 * which is what an agent that only answers per session means. */
function readLevels(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.filter((level): level is string => typeof level === "string" && level !== "");
}

/** A model an agent cannot be pointed at again — no provider or id — is not a row
 * the picker could act on. */
function readModels(agent: AgentKind, raw: unknown): CatalogModel[] {
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as { models?: unknown }).models;
  if (!Array.isArray(list)) return [];
  const next: CatalogModel[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const model = entry as { id?: unknown; name?: unknown; provider?: unknown; levels?: unknown };
    if (typeof model.id !== "string" || typeof model.provider !== "string") continue;
    next.push({
      agent,
      provider: model.provider,
      id: model.id,
      name: typeof model.name === "string" && model.name !== "" ? model.name : model.id,
      levels: readLevels(model.levels),
    });
  }
  return next;
}

/** Reads the agent's own problem out of a catalog answer. The daemon answers with
 * the models it has and why it has none, so a picker can say which agent is silent
 * rather than showing an empty sheet. */
function readProblem(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const problem = (raw as { problem?: unknown }).problem;
  return typeof problem === "string" && problem !== "" ? problem : null;
}

/** Folds one agent's `get_available_models`-shaped answer, replacing that agent's
 * list. An answer is the whole truth for its agent, so its rows cannot be appended
 * to an older list. */
export function noteAvailableModels(agent: AgentKind, raw: unknown): void {
  setCatalogFetching(agent, false);
  catalogs.set({ ...untracked(catalogs), [agent]: readModels(agent, raw) });
  problems.set({ ...untracked(problems), [agent]: readProblem(raw) });
}

/** Folds a `cacheOnly` answer: only the rows it carries, and only if it carries
 * some.
 *
 * A cache is a head start, not an answer. It does not settle the agent's read — the
 * live one is still on its way — and an empty cache leaves the list alone rather
 * than emptying it, so "nothing was kept" reads as "nothing yet" and the picker
 * keeps saying it is loading. */
export function noteCachedModels(agent: AgentKind, raw: unknown): void {
  const models = readModels(agent, raw);
  if (models.length === 0) return;
  catalogs.set({ ...untracked(catalogs), [agent]: models });
}

/** Forgets one agent's rows and problem, e.g. after its binary path changed or
 * it was disabled in Settings. */
export function clearAgentCatalog(agent: AgentKind): void {
  setCatalogFetching(agent, false);
  catalogs.set({ ...untracked(catalogs), [agent]: [] });
  problems.set({ ...untracked(problems), [agent]: null });
}

/** Forgets every agent's rows and problem. The catalogs are one daemon's answer
 * about the agents it runs, so a scope that moved to another daemon has nothing
 * here it may still show: another machine installs other agents, and a row kept
 * from it would name a model this machine cannot run. */
export function resetCatalogs(): void {
  catalogs.set(NONE);
  problems.set(NO_PROBLEMS);
}

/** The current thinking-levels epoch. A caller captures it before asking the
 * daemon and passes it back with the answer, so an answer for a thread or model
 * that has since moved on is dropped. */
export function thinkingLevelsEpoch(): number {
  return levelsEpoch;
}

/** Folds a `get_available_thinking_levels` response. Answers from an epoch that
 * has been cleared since they were asked are ignored. */
export function noteThinkingLevels(raw: unknown, epoch: number = levelsEpoch): void {
  if (epoch !== levelsEpoch) return;
  if (typeof raw !== "object" || raw === null) return;
  const list = (raw as { levels?: unknown }).levels;
  if (!Array.isArray(list)) return;
  levels.set(list.filter((level): level is string => typeof level === "string"));
}

/** Thinking levels follow the model, so a session that moved on has none known
 * until the agent answers again. */
export function clearThinkingLevels(): void {
  levelsEpoch += 1;
  levels.set([]);
}

/** One entry of the picker's rail: an agent whose models the catalog holds, or
 * the rail that holds the starred models.
 *
 * The rail groups by agent and stops there. A harness host names its own provider
 * groups — a dozen routes over two upstreams are still one agent's catalog — and a
 * provider is a row's own label, so a rail that split on it would draw the same
 * agent mark once per group. */
export type CatalogSource = { agent: RailKind };

/** The agents the catalog holds models for, in the order its models first name
 * them: the picker's rail. */
export function catalogSources(models: CatalogModel[]): CatalogSource[] {
  const seen: CatalogSource[] = [];
  for (const model of models) {
    if (!seen.some((entry) => entry.agent === model.agent)) seen.push({ agent: model.agent });
  }
  return seen;
}

/** A rail entry's key, stable across renders. */
export function sourceKey(source: CatalogSource): string {
  return source.agent;
}

/** Whether a row's provider label tells the person anything the rail does not:
 * only when the agent's catalog names more than one provider. Claude Code has
 * one provider for every row and Codex attributes every row to its host's
 * default, so both would say the same word down the list. */
export function providerLabelsShown(agent: AgentKind): boolean {
  const models = catalogModels(agent);
  const first = models[0];
  return first !== undefined && models.some((model) => model.provider !== first.provider);
}

/** T3 Code's search rule, kept simple: every token has to appear somewhere in the
 * model's own names, and an exact name match leads the list. */
export function filterModels(models: CatalogModel[], query: string): CatalogModel[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter((token) => token !== "");
  if (tokens.length === 0) return models;
  const matches = models.filter((model) => {
    const haystack = `${model.name} ${model.id} ${model.provider}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
  const trimmed = query.trim().toLowerCase();
  return matches.sort((a, b) => {
    const exact = Number(b.name.toLowerCase() === trimmed) - Number(a.name.toLowerCase() === trimmed);
    return exact;
  });
}

/** The rows a rail shows. Favorites lead on their own rail, keeping star order;
 * every other rail keeps the order its agent reported. */
export function railModels(models: CatalogModel[], rail: RailKind | null): CatalogModel[] {
  if (rail !== "favorites") return models;
  const ranked = new Map(modelFavorites().map((model, index) => [favoriteKey(model), index]));
  return models
    .filter((model) => ranked.has(favoriteKey(model)))
    .sort((left, right) => (ranked.get(favoriteKey(left)) ?? 0) - (ranked.get(favoriteKey(right)) ?? 0));
}

/** Pi's level ids as the picker labels them, in T3 Code's words. A harness host
 * names its own efforts, and those are shown as it named them. */
export function thinkingLevelLabel(level: string): string {
  switch (level) {
    case "off":
      return "Off";
    case "minimal":
      return "Minimal";
    case "low":
      return "Low";
    case "medium":
      return "Medium";
    case "high":
      return "High";
    case "xhigh":
      return "Extra High";
    case "max":
      return "Max";
    default:
      return level;
  }
}
