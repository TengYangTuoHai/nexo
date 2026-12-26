/** Which catalog models the pickers offer, kept in the app's storage.
 *
 * A catalog belongs to the agent and the machine it runs on: what it offers is
 * the agent's own configuration, and this window only mirrors it. Which of those
 * rows a person wants to see is theirs, like the favorites — turning a model off
 * removes it from the pickers without telling the agent anything, and turning it
 * back on needs no read.
 *
 * The list is what is *hidden*, not what is shown, so a model the agent starts
 * offering tomorrow appears in the picker without anyone having to switch it on.
 * A row is the agent, provider and model id together, for the same reason a
 * favorite is: two agents can name the same route, and hiding one of them must
 * not hide the other.
 */

import { Storage, signal } from "nsh";
import { isAgentKind } from "./agentKinds";
import type { AgentKind } from "./protocol";

export const MODEL_VISIBILITY_STORAGE_KEY = "model_visibility";

/** One model a person turned off, in the words the catalog names it. */
export type HiddenModel = {
  agent: AgentKind;
  provider: string;
  id: string;
};

const hidden = signal<HiddenModel[]>([]);

export function hiddenModelKey(model: HiddenModel): string {
  return `${model.agent}/${model.provider}/${model.id}`;
}

/** Every model turned off, in the order they were turned off. */
export function hiddenModels(): HiddenModel[] {
  return hidden();
}

export function isModelHidden(model: HiddenModel): boolean {
  const key = hiddenModelKey(model);
  return hidden().some((entry) => hiddenModelKey(entry) === key);
}

/** Writes the whole list once, so two toggles in one gesture cannot leave a
 * half-applied preference in storage. */
function store(next: HiddenModel[]): void {
  hidden.set(next);
  void Storage.setItem(MODEL_VISIBILITY_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
}

/** Turns one model off or back on. */
export function setModelHidden(model: HiddenModel, isHidden: boolean): void {
  const key = hiddenModelKey(model);
  const current = hidden();
  const already = current.some((entry) => hiddenModelKey(entry) === key);
  if (already === isHidden) return;
  store(
    isHidden
      ? [...current, { agent: model.agent, provider: model.provider, id: model.id }]
      : current.filter((entry) => hiddenModelKey(entry) !== key),
  );
}

/** Turns a whole group of models off or back on — what the list's Select all and
 * Invert do — as one write rather than one per row. */
export function setModelsHidden(models: ReadonlyArray<HiddenModel>, isHidden: boolean): void {
  const current = hidden();
  const keys = new Set(models.map(hiddenModelKey));
  const kept = current.filter((entry) => !keys.has(hiddenModelKey(entry)));
  const added = isHidden
    ? models.map((model) => ({ agent: model.agent, provider: model.provider, id: model.id }))
    : [];
  if (added.length === 0 && kept.length === current.length) return;
  store([...kept, ...added]);
}

/** Turns every model in `models` the other way round — the list's Invert — in one
 * write, so a long list cannot be left half inverted. */
export function invertModelsHidden(models: ReadonlyArray<HiddenModel>): void {
  if (models.length === 0) return;
  const current = hidden();
  const inGroup = new Set(models.map(hiddenModelKey));
  const off = new Set(current.map(hiddenModelKey));
  const kept = current.filter((entry) => !inGroup.has(hiddenModelKey(entry)));
  const added = models
    .filter((model) => !off.has(hiddenModelKey(model)))
    .map((model) => ({ agent: model.agent, provider: model.provider, id: model.id }));
  store([...kept, ...added]);
}

/** The rows of `models` the pickers offer: the catalog's own order, minus the
 * models a person turned off. A catalog stays the source of truth for what an
 * agent offers — this only decides what is drawn. */
export function visibleModels<T extends HiddenModel>(models: ReadonlyArray<T>): T[] {
  const off = new Set(hidden().map(hiddenModelKey));
  if (off.size === 0) return [...models];
  return models.filter((model) => !off.has(hiddenModelKey(model)));
}

/** Folds the stored list. A missing or malformed value reads as "nothing hidden",
 * so a bad write cannot empty every picker. */
export function noteStoredModelVisibility(raw: string | null): void {
  if (raw === null) return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const next: HiddenModel[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) continue;
      const row = entry as { agent?: unknown; provider?: unknown; id?: unknown };
      if (!isAgentKind(row.agent) || typeof row.provider !== "string" || typeof row.id !== "string") continue;
      const model = { agent: row.agent, provider: row.provider, id: row.id };
      const key = hiddenModelKey(model);
      if (seen.has(key)) continue;
      seen.add(key);
      next.push(model);
    }
    hidden.set(next);
  } catch {
    /* Text that is not a hidden-model list leaves every model offered. */
  }
}

/** Reads the stored list once, at startup. */
export async function readStoredModelVisibility(): Promise<void> {
  try {
    noteStoredModelVisibility(await Storage.getItem(MODEL_VISIBILITY_STORAGE_KEY));
  } catch {
    /* Storage being unreadable leaves every model offered, which is the default. */
  }
}

/** Forgets every hidden model (for isolated tests). */
export function resetModelVisibility(): void {
  hidden.set([]);
}
