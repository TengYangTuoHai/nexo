/** Classifies Markdown link destinations into external URLs, clickable files
 * (with optional line/range/column targets), or ignored non-file schemes.
 *
 * Pure over strings so unit tests cover every spelling agents emit:
 * `file:///path#L10-L20`, `src/app.ts#L42`, `src/app.ts:42:8`, `README.md:10`,
 * `~/notes.md`, Windows drive paths (`C:/foo/bar.ts:10`, `file:///C:/foo.ts`),
 * and percent-encoded paths.
 */

export type FileLineTarget = {
  /** 1-based start line, or `null` when the link names no line. */
  readonly line: number | null;
  /** 1-based inclusive end line (>= `line`), or `null` for a single line. */
  readonly endLine: number | null;
  /** 1-based column, or `null` when omitted. */
  readonly column: number | null;
};

export type ParsedFileLink = FileLineTarget & {
  readonly kind: "file";
  /** Decoded path to pass to the daemon (absolute, `~/…`, or workspace-relative). */
  readonly path: string;
};

export type ParsedMarkdownLink =
  | { readonly kind: "external"; readonly url: string }
  | ParsedFileLink
  | { readonly kind: "ignore" };

const EXTERNAL_SCHEME = /^(?:https?|mailto|tel):/i;
const NON_FILE_SCHEME =
  /^(?:javascript|data|vbscript|about|blob|ftp|ftps|ws|wss|ssh|sftp|nexo|vscode|cursor|obsidian|slack|discord|notion):/i;
const ANY_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Matches `#L10`, `#L10-L20`, `#L10-20`, `#L10C5`, `#L10C5-L20C8`, `#10`, `#10-20`. */
const FRAGMENT_LINES = /^L?(\d+)(?:C(\d+))?(?:-L?(\d+)(?:C\d+)?)?$/i;
/** Matches trailing `:10`, `:10:5`, `:10-20` on a path. */
const SUFFIX_LINES = /:(\d+)(?::(\d+)|-(\d+))?$/;

const EMPTY_LINES: FileLineTarget = { line: null, endLine: null, column: null };

function normalizeLines(
  rawLine: string | undefined,
  rawEndLine: string | undefined,
  rawColumn: string | undefined,
): FileLineTarget {
  if (rawLine === undefined) return EMPTY_LINES;
  const line = Number.parseInt(rawLine, 10);
  if (!Number.isSafeInteger(line) || line < 1) return EMPTY_LINES;
  const parsedEnd = rawEndLine === undefined ? null : Number.parseInt(rawEndLine, 10);
  const endLine =
    parsedEnd !== null && Number.isSafeInteger(parsedEnd) && parsedEnd >= line ? parsedEnd : null;
  const parsedCol = rawColumn === undefined ? null : Number.parseInt(rawColumn, 10);
  const column = parsedCol !== null && Number.isSafeInteger(parsedCol) && parsedCol >= 1 ? parsedCol : null;
  return { line, endLine, column };
}

function parseFragmentLines(fragment: string): FileLineTarget {
  const match = FRAGMENT_LINES.exec(fragment.trim());
  if (match === null) return EMPTY_LINES;
  return normalizeLines(match[1], match[3], match[2]);
}

function stripTrailingLineSuffix(path: string): { path: string; lines: FileLineTarget } {
  /* Skip a Windows drive prefix (`C:\` or `C:/`) so its colon is never read as a line suffix. */
  const prefixLen = WINDOWS_DRIVE.test(path) ? 2 : 0;
  const tail = path.slice(prefixLen);
  const match = SUFFIX_LINES.exec(tail);
  if (match === null) return { path, lines: EMPTY_LINES };
  const stripped = path.slice(0, prefixLen + match.index);
  if (stripped === "") return { path, lines: EMPTY_LINES };
  const lines = normalizeLines(match[1], match[3], match[2]);
  return lines.line === null ? { path, lines: EMPTY_LINES } : { path: stripped, lines };
}

function decodePath(raw: string, strict: boolean): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return strict ? null : raw;
  }
}

function isAbsoluteOrHomePath(path: string): boolean {
  return (
    path.startsWith("/") ||
    path.startsWith("\\\\") ||
    WINDOWS_DRIVE.test(path) ||
    path === "~" ||
    path.startsWith("~/") ||
    path.startsWith("~\\")
  );
}

/** Joins a relative file link against `baseDir` (for links clicked inside a
 * previewed Markdown file), leaving absolute and `~/` paths untouched. */
function resolveAgainstBase(path: string, baseDir: string | null | undefined): string {
  if (!baseDir || isAbsoluteOrHomePath(path)) return path;
  const sep = baseDir.includes("\\") && !baseDir.includes("/") ? "\\" : "/";
  const trimmedBase = baseDir.replace(/[\\/]+$/, "");
  return trimmedBase === "" ? path : `${trimmedBase}${sep}${path}`;
}

export function parseMarkdownLink(
  rawHref: string,
  baseDir?: string | null,
): ParsedMarkdownLink {
  const href = rawHref.trim();
  if (href === "" || href.startsWith("#")) return { kind: "ignore" };
  if (EXTERNAL_SCHEME.test(href)) return { kind: "external", url: href };
  if (NON_FILE_SCHEME.test(href)) return { kind: "ignore" };

  const hashIndex = href.indexOf("#");
  const withoutHash = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const fragment = hashIndex >= 0 ? href.slice(hashIndex + 1) : "";
  const queryIndex = withoutHash.indexOf("?");
  const beforeQuery = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;

  let lines = parseFragmentLines(fragment);
  let path: string | null = null;

  if (/^file:/i.test(beforeQuery)) {
    const rest = beforeQuery.slice(5);
    let rawPath: string;
    if (rest.startsWith("///")) {
      rawPath = rest.slice(2); // keep leading `/`
    } else if (/^\/\/localhost\//i.test(rest)) {
      rawPath = rest.slice("//localhost".length);
    } else if (rest.startsWith("//")) {
      // Non-local `file://host/...` URLs are not resolved on the daemon.
      return { kind: "ignore" };
    } else if (rest.startsWith("/")) {
      rawPath = rest;
    } else {
      return { kind: "ignore" };
    }
    const decoded = decodePath(rawPath, true);
    if (decoded === null || decoded === "") return { kind: "ignore" };
    path = /^\/[A-Za-z]:[\\/]/.test(decoded) ? decoded.slice(1) : decoded;
  } else {
    if (beforeQuery.startsWith("//") && !beforeQuery.startsWith("\\\\")) {
      return { kind: "ignore" };
    }
    const decoded = decodePath(beforeQuery, false);
    if (decoded === null || decoded === "") return { kind: "ignore" };
    path = decoded;
  }

  if (lines.line === null) {
    const split = stripTrailingLineSuffix(path);
    path = split.path;
    lines = split.lines;
  }

  if (path === "" || CONTROL_CHARS.test(path)) return { kind: "ignore" };

  /* Reject any remaining unknown URI scheme (e.g. `custom://foo`), while keeping
   * Windows drive paths (`C:/…`) and UNC shares (`\\server\…`). */
  if (!WINDOWS_DRIVE.test(path) && !path.startsWith("\\\\") && ANY_SCHEME.test(path)) {
    return { kind: "ignore" };
  }

  return {
    kind: "file",
    path: resolveAgainstBase(path, baseDir),
    line: lines.line,
    endLine: lines.endLine,
    column: lines.column,
  };
}

/** Whether `href` is a clickable file link (rather than a web URL or ignored scheme). */
export function isMarkdownFileLink(href: string): boolean {
  return parseMarkdownLink(href).kind === "file";
}
