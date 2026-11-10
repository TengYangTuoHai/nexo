/**
 * Pi's model catalog, and the rules the model picker applies to it.
 *
 * The catalog belongs to the Pi process, not to a thread: one `pi --mode rpc`
 * answers for the thread on screen, and its configured models are the same for
 * every thread. Which model a thread runs with is the other half, and lives on
 * the thread's shell (`src/threads.ts`), so switching threads cannot show another
 * thread's model. This module only mirrors what Pi reported and turns it into the
 * rows, the provider rail and the thinking levels the picker draws.
 */

import { signal } from "nsh";

/** One model of Pi's catalog, as `get_available_models` reports it. Pi's `Model`
 * object carries costs and a context window too; the picker shows none of that. */
export type PiModel = {
  provider: string;
  id: string;
  name: string;
};

const catalog = signal<PiModel[]>([]);
/** The thinking levels the current model supports, in Pi's own order. */
const levels = signal<string[]>([]);
/** A catalog request is in flight, so an empty list means loading, not none. */
const fetching = signal(false);

export function availableModels(): PiModel[] {
  return catalog();
}

export function availableThinkingLevels(): string[] {
  return levels();
}

export function catalogFetching(): boolean {
  return fetching();
}

export function setCatalogFetching(active: boolean): void {
  fetching.set(active);
}

/** Folds a `get_available_models` response, whose data is `{ models: [...] }`.
 * A model Pi cannot be pointed at again — no provider or id — is not a row the
 * picker could act on. */
export function noteAvailableModels(raw: unknown): void {
  fetching.set(false);
  if (typeof raw !== "object" || raw === null) return;
  const list = (raw as { models?: unknown }).models;
  if (!Array.isArray(list)) return;
  const next: PiModel[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const model = entry as { id?: unknown; name?: unknown; provider?: unknown };
    if (typeof model.id !== "string" || typeof model.provider !== "string") continue;
    next.push({
      provider: model.provider,
      id: model.id,
      name: typeof model.name === "string" && model.name !== "" ? model.name : model.id,
    });
  }
  catalog.set(next);
}

/** Folds a `get_available_thinking_levels` response. */
export function noteThinkingLevels(raw: unknown): void {
  if (typeof raw !== "object" || raw === null) return;
  const list = (raw as { levels?: unknown }).levels;
  if (!Array.isArray(list)) return;
  levels.set(list.filter((level): level is string => typeof level === "string"));
}

/** Thinking levels follow the model, so a session that moved on has none known
 * until Pi answers again. */
export function clearThinkingLevels(): void {
  levels.set([]);
}

/** The providers the catalog holds, in the order its models first name them:
 * the picker's rail. */
export function modelProviders(models: PiModel[]): string[] {
  const seen: string[] = [];
  for (const model of models) if (!seen.includes(model.provider)) seen.push(model.provider);
  return seen;
}

/** T3 Code's search rule, kept simple: every token has to appear somewhere in
 * the model's own names, and an exact name match leads the list. */
export function filterModels(models: PiModel[], query: string): PiModel[] {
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

/** Pi's level ids as the picker labels them, in T3 Code's words. */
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
