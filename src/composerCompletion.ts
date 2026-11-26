/** What the composer offers while a word is being typed.
 *
 * Three sigils, three lists: `/` for the commands the thread's agent advertises,
 * `$` for the skills among them, `@` for the paths the thread's checkout carries.
 * The command catalog is the agent's — Pi pushes its list at startup, a harness
 * host answers a call — so this module only mirrors what the daemon answered. The
 * checkout's paths arrive the same way: the module holds them, the app asks for
 * them once per thread.
 *
 * A pick completes the word rather than sending the line: the word becomes the
 * runnable form (a command line, or an `@path` mention) with the space its
 * arguments go after, and everything around it is left as it was. That is what
 * makes `@` usable inside a sentence.
 */

import { signal } from "nsh";

export type SlashCommand = {
  name: string;
  description: string;
  /** The agent's own word for the kind of command — Pi answers `extension`,
   * `prompt` or `skill` — or `null` when it does not say. */
  source: string | null;
};

export type CompletionKind = "command" | "skill" | "file";

/** The sigil the three lists hang off. A word starting with one of these is what
 * the composer is offering to complete. */
const SIGILS: Record<string, CompletionKind> = { "/": "command", "$": "skill", "@": "file" };

/** Pi names a skill command `skill:pdf-tools`; `$` offers the name without the
 * prefix, which is the part the person types. */
const SKILL_PREFIX = "skill:";

/** A word being typed, and where it sits in the draft. A pick replaces exactly
 * this span, so completing a mention mid-sentence leaves the rest alone. */
export type CompletionToken = {
  kind: CompletionKind;
  /** The text after the sigil, which is what the rows are filtered by. */
  query: string;
  start: number;
  end: number;
};

export type CompletionRow = {
  kind: CompletionKind;
  /** What tells one row from another, and what its test id carries. */
  id: string;
  /** What the row shows: the word as the draft will hold it. */
  label: string;
  /** The agent's description of a command, or nothing for a path. */
  detail: string;
  /** What replaces the typed word. */
  insert: string;
};

/** A checkout path, with the lowercase form kept beside it: a query is matched
 * against every path on every keystroke, and lowercasing it once is what keeps
 * that a scan rather than an allocation. */
export type CheckoutPath = { path: string; lower: string };

/** How many path rows a query keeps. A list longer than this is not read; the
 * person narrows it instead. */
const FILE_ROWS = 50;

const catalog = signal<SlashCommand[]>([]);
const checkoutFiles = signal<{ key: string; paths: readonly CheckoutPath[] } | null>(null);

export function availableCommands(): SlashCommand[] {
  return catalog();
}

/** The catalog of one thread is not another's: a harness command would be nonsense
 * in a Pi session, and the daemon answers per thread. */
export function clearCommands(): void {
  catalog.set([]);
}

/** Folds a `pi.availableCommands` answer: `{ commands: [{name, description, source}] }`. */
export function noteCommands(raw: unknown): void {
  if (typeof raw !== "object" || raw === null) return;
  const rows = (raw as { commands?: unknown }).commands;
  if (!Array.isArray(rows)) return;
  const next: SlashCommand[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const entry = row as { name?: unknown; description?: unknown; source?: unknown };
    if (typeof entry.name !== "string" || entry.name === "") continue;
    next.push({
      name: entry.name,
      description: typeof entry.description === "string" ? entry.description : "",
      source: typeof entry.source === "string" && entry.source !== "" ? entry.source : null,
    });
  }
  catalog.set(next);
}

/** Keeps the paths one thread's checkout holds, tagged with the key they were read
 * for, so a list read for one checkout is never offered for another. */
export function noteFiles(key: string, paths: readonly string[]): void {
  checkoutFiles.set({
    key,
    paths: paths.map((path) => ({ path, lower: path.toLowerCase() })),
  });
}

/** The paths read for `key`, or `null` while there are none. */
export function filesFor(key: string | null): readonly CheckoutPath[] | null {
  if (key === null) return null;
  const entry = checkoutFiles();
  return entry !== null && entry.key === key ? entry.paths : null;
}

/** The word the composer is offering to complete, or `null`.
 *
 * A `/` word only counts as the line's first word: `/tmp/x is broken` is a
 * sentence, and a list opening over it would offer commands nobody asked for. `@`
 * and `$` are mentions that sit inside a sentence, so they count wherever they are
 * typed. Whitespace ends a word on both sides — that is also the moment Return
 * must send rather than complete.
 */
export function completionToken(draft: string, caret: number = draft.length): CompletionToken | null {
  const end = Math.min(caret, draft.length);
  let start = end;
  while (start > 0 && !/\s/.test(draft[start - 1])) start--;
  if (start === end) return null;
  const kind = SIGILS[draft[start]];
  if (kind === undefined) return null;
  if (kind === "command" && draft.slice(0, start).trim() !== "") return null;
  return { kind, query: draft.slice(start + 1, end), start, end };
}

/** The rows a token matches, in the order the list shows them: the agent's own
 * order for commands, closest path first for files. */
export function completionRows(
  token: CompletionToken,
  files: readonly CheckoutPath[] | null,
): CompletionRow[] {
  switch (token.kind) {
    case "command":
      return matchingCommands(token.query, null).map(commandRow);
    case "skill":
      return matchingCommands(token.query, "skill").map(skillRow);
    case "file":
      return matchingPaths(files ?? [], token.query).map((path) => ({
        kind: "file" as const,
        id: path,
        label: `@${path}`,
        detail: "",
        insert: `@${path} `,
      }));
  }
}

/** The draft with one row picked: the word it completes, and nothing else. */
export function completedDraft(draft: string, token: CompletionToken, row: CompletionRow): string {
  return `${draft.slice(0, token.start)}${row.insert}${draft.slice(token.end)}`;
}

/** The commands a query matches, by name or description, in the agent's order.
 * `source` narrows the list to one kind of command. */
function matchingCommands(query: string, source: string | null): SlashCommand[] {
  const needle = query.trim().toLowerCase();
  return availableCommands().filter((command) => {
    if (source !== null && command.source !== source) return false;
    if (needle === "") return true;
    return `${command.name} ${command.description}`.toLowerCase().includes(needle);
  });
}

function commandRow(command: SlashCommand): CompletionRow {
  return {
    kind: "command",
    id: command.name,
    label: `/${command.name}`,
    detail: command.description,
    insert: `/${command.name} `,
  };
}

/** A skill is run by the command line the agent named it with — `$` only spares
 * typing `skill:` — so the row shows the word being typed and inserts the
 * runnable one. */
function skillRow(command: SlashCommand): CompletionRow {
  const name = command.name.startsWith(SKILL_PREFIX)
    ? command.name.slice(SKILL_PREFIX.length)
    : command.name;
  return {
    kind: "skill",
    id: name,
    label: `$${name}`,
    detail: command.description,
    insert: `/${command.name} `,
  };
}

/** Paths whose name matches, closest first: a file whose own name starts with the
 * query beats one that only contains it somewhere in the directory above.
 *
 * The scan is one pass over the paths the daemon sent, which it has already
 * capped, and it keeps the matches rather than the first ones it finds: a
 * checkout's best match is not its alphabetically first one. */
function matchingPaths(files: readonly CheckoutPath[], query: string): string[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return files.slice(0, FILE_ROWS).map((file) => file.path);
  const ranked: { path: string; rank: number }[] = [];
  for (const file of files) {
    const rank = pathRank(file, needle);
    if (rank >= 0) ranked.push({ path: file.path, rank });
  }
  ranked.sort((left, right) => left.rank - right.rank || (left.path < right.path ? -1 : 1));
  return ranked.slice(0, FILE_ROWS).map((row) => row.path);
}

function pathRank(file: CheckoutPath, needle: string): number {
  if (file.lower.startsWith(needle)) return 0;
  const base = file.lower.slice(file.lower.lastIndexOf("/") + 1);
  if (base.startsWith(needle)) return 1;
  if (file.lower.includes(`/${needle}`)) return 2;
  if (file.lower.includes(needle)) return 3;
  return -1;
}
