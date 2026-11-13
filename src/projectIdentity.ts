/**
 * A project's mark in the sidebar: the two letters its name gives, and the colour
 * that name hashes to.
 *
 * T3 Code derives both (`deriveProjectIdentity`, `projectIconColors`), and hashes
 * rather than stores them: a project added in one window is coloured the same in
 * every other without the daemon carrying a colour nobody chose. The palette is T3
 * Code's, at the weight its dark sidebar draws (`text-*-400`).
 */

/** T3 Code's `PROJECT_ICON_COLORS`, in its order: `gray`, `red`, … `rose`. */
const PALETTE = [
  "#9ca3af",
  "#f87171",
  "#fb923c",
  "#fbbf24",
  "#facc15",
  "#a3e635",
  "#4ade80",
  "#34d399",
  "#2dd4bf",
  "#22d3ee",
  "#38bdf8",
  "#60a5fa",
  "#818cf8",
  "#a78bfa",
  "#c084fc",
  "#e879f9",
  "#f472b6",
  "#fb7185",
] as const;

export type ProjectMark = {
  /** One or two letters, upper case. */
  monogram: string;
  /** The palette colour, as the letters are written. */
  color: string;
  /** The same colour at 14% — the tile behind them, as T3 Code draws it. */
  tint: string;
};

/** T3 Code's monogram: the first letter, then the first digit the name has, else
 * the first letter of its last word, else its last letter. */
function monogramOf(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  const firstWord = words[0];
  if (firstWord === undefined) return "PR";
  const glyphs = Array.from(firstWord);
  const first = glyphs[0] ?? "P";
  const second =
    glyphs.slice(1).find((glyph) => /\p{N}/u.test(glyph)) ??
    (words.length > 1 ? Array.from(words[words.length - 1] ?? "")[0] : glyphs[glyphs.length - 1]) ??
    first;
  return Array.from(`${first}${second}`.toUpperCase()).slice(0, 2).join("");
}

/** T3 Code's colour hash: `index = index * 31 + codePoint`, over the lower-cased
 * name, so the same project keeps its colour and two windows agree. */
function colorOf(name: string): string {
  let index = 0;
  for (const glyph of name || "project") {
    index = (index * 31 + (glyph.codePointAt(0) ?? 0)) % PALETTE.length;
  }
  return PALETTE[index] ?? PALETTE[0];
}

function tintOf(hex: string, alpha: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 0xff}, ${(value >> 8) & 0xff}, ${value & 0xff}, ${alpha})`;
}

export function projectMark(projectName: string): ProjectMark {
  const name = projectName.normalize("NFKC").trim();
  const color = colorOf(name.toLocaleLowerCase("en-US"));
  return { monogram: monogramOf(name), color, tint: tintOf(color, 0.14) };
}
