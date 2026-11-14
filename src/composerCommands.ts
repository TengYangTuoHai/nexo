/** The composer's `/` list: the commands the thread's agent advertises.
 *
 * A command belongs to the agent. Pi pushes its list at startup; a DeepSeek
 * Harness host names its own (`/permission`, `/model`, whatever a profile adds).
 * This module only mirrors what the daemon answered and applies the one rule the
 * composer needs: when a draft is a command *word* and nothing else.
 */

import { signal } from "nsh";

export type SlashCommand = {
  name: string;
  description: string;
};

const catalog = signal<SlashCommand[]>([]);

export function availableCommands(): SlashCommand[] {
  return catalog();
}

/** The catalog of one thread is not another's: a harness command would be nonsense
 * in a Pi session, and the daemon answers per thread. */
export function clearCommands(): void {
  catalog.set([]);
}

/** Folds a `pi.availableCommands` answer: `{ commands: [{name, description}] }`. */
export function noteCommands(raw: unknown): void {
  if (typeof raw !== "object" || raw === null) return;
  const rows = (raw as { commands?: unknown }).commands;
  if (!Array.isArray(rows)) return;
  const next: SlashCommand[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const entry = row as { name?: unknown; description?: unknown };
    if (typeof entry.name !== "string" || entry.name === "") continue;
    next.push({
      name: entry.name,
      description: typeof entry.description === "string" ? entry.description : "",
    });
  }
  catalog.set(next);
}

/** The command word a draft is still typing, or `null`.
 *
 * `/` alone is the empty query — the list opens. As soon as whitespace follows the
 * word the line has arguments, so it is no longer being typed and the list gets out
 * of the way; that is also the moment Return must send rather than complete.
 */
export function commandQuery(draft: string): string | null {
  const text = draft.trimStart();
  if (!text.startsWith("/")) return null;
  const rest = text.slice(1);
  if (/\s/.test(rest)) return null;
  return rest;
}

/** The rows a query matches, by name or description, in the agent's order. */
export function filterCommands(query: string): SlashCommand[] {
  const needle = query.trim().toLowerCase();
  const rows = availableCommands();
  if (needle === "") return rows;
  return rows.filter((command) =>
    `${command.name} ${command.description}`.toLowerCase().includes(needle),
  );
}

/** A draft that runs one command, ready for the arguments. */
export function completedDraft(name: string): string {
  return `/${name} `;
}
