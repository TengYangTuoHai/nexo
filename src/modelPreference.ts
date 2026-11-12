/** The model the user picked last, kept in the app's own storage.
 *
 * Pi's model belongs to a session, not to the app: a new session starts on
 * whatever `pi` is configured with. Remembering the last pick and applying it
 * before a new session's first prompt keeps the choice the user made instead of
 * making them repeat it in every thread. Pi stays the source of truth for what a
 * session runs with — this is only the preference a fresh one starts from.
 */

import { Storage, signal } from "nsh";
import type { PiModel } from "./modelCatalog";

export const MODEL_PREFERENCE_STORAGE_KEY = "model_preference";

const preferred = signal<PiModel | null>(null);

/** The model to start a new session with, `null` before one was picked or after
 * the stored one turned out not to exist in Pi's catalog any more. */
export function preferredModel(): PiModel | null {
  return preferred();
}

/** The preference a previous window kept, once per launch. A read that fails, or
 * holds something that is not a model, leaves none: the next session simply
 * starts on Pi's own default. */
export async function readStoredModel(): Promise<void> {
  try {
    const raw = await Storage.getItem(MODEL_PREFERENCE_STORAGE_KEY);
    if (raw === null) return;
    const parsed = JSON.parse(raw) as { provider?: unknown; id?: unknown; name?: unknown };
    if (typeof parsed.provider !== "string" || typeof parsed.id !== "string") return;
    preferred.set({
      provider: parsed.provider,
      id: parsed.id,
      name: typeof parsed.name === "string" && parsed.name !== "" ? parsed.name : parsed.id,
    });
  } catch {
    /* Stored text that is not JSON reads as no preference. */
  }
}

/** Keeps the model the user just picked for the sessions that follow. */
export function rememberModel(model: PiModel): void {
  preferred.set(model);
  void Storage.setItem(MODEL_PREFERENCE_STORAGE_KEY, JSON.stringify(model)).catch(() => {});
}

/** Drops a preference Pi would not accept, so the next session is not held up by
 * a model this Pi no longer has. */
export function forgetModel(): void {
  preferred.set(null);
  void Storage.removeItem(MODEL_PREFERENCE_STORAGE_KEY).catch(() => {});
}
