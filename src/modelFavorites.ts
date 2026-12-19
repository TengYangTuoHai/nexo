/** The models a person stars, kept in the app's storage.
 *
 * Favorites are a picker preference rather than a session's state: they decide
 * which rows lead and which rail collects them, never which model a thread runs.
 * A row is the agent, provider and model id together, since two agents can name
 * the same route. The stored order is the order in which models were starred, so
 * the Favorites rail keeps the person's sequence without extra ordering state.
 */

import { Storage, signal } from "nsh";
import type { AgentKind } from "./protocol";

export const MODEL_FAVORITES_STORAGE_KEY = "model_favorites";

export type ModelFavorite = {
  agent: AgentKind;
  provider: string;
  id: string;
};

const favorites = signal<ModelFavorite[]>([]);

function isAgent(raw: unknown): raw is AgentKind {
  return raw === "pi" || raw === "dsh" || raw === "codex" || raw === "claude" || raw === "omp" || raw === "agy";
}

export function favoriteKey(model: ModelFavorite): string {
  return `${model.agent}/${model.provider}/${model.id}`;
}

/** The stored favorites in star order. */
export function modelFavorites(): ModelFavorite[] {
  return favorites();
}

export function isFavorite(model: ModelFavorite): boolean {
  const key = favoriteKey(model);
  return favorites().some((entry) => favoriteKey(entry) === key);
}

/** Stars or unstars one model, reporting its resulting state. A missing or
 * malformed saved value reads as an empty list, so a bad write cannot make the
 * picker lose the models it does know. */
export function toggleFavorite(model: ModelFavorite): boolean {
  const key = favoriteKey(model);
  const current = favorites();
  const next = current.some((entry) => favoriteKey(entry) === key)
    ? current.filter((entry) => favoriteKey(entry) !== key)
    : [...current, model];
  favorites.set(next);
  void Storage.setItem(MODEL_FAVORITES_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
  return next.some((entry) => favoriteKey(entry) === key);
}

export async function readStoredFavorites(): Promise<void> {
  try {
    const raw = await Storage.getItem(MODEL_FAVORITES_STORAGE_KEY);
    if (raw === null) return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const next: ModelFavorite[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) continue;
      const row = entry as { agent?: unknown; provider?: unknown; id?: unknown };
      if (!isAgent(row.agent) || typeof row.provider !== "string" || typeof row.id !== "string") continue;
      const model = { agent: row.agent, provider: row.provider, id: row.id };
      const key = favoriteKey(model);
      if (seen.has(key)) continue;
      seen.add(key);
      next.push(model);
    }
    favorites.set(next);
  } catch {
    /* Text that is not a favorite list leaves the picker with no favorites. */
  }
}
