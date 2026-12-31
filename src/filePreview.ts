/** Single source of truth for the in-app Markdown file preview.
 *
 * Clicking a file link anywhere in `MarkdownBody` publishes a `FilePreviewTarget`
 * here. Desktop (`App.tsx`) opens its right workspace panel in response; iOS and
 * Android (`shellLifecycle.ts`) push the native preview page onto their `NavStack`.
 * Keeping the target here avoids circular dependencies between Markdown rendering
 * and the platform shells while keeping one state owner for all targets.
 */

import { cleanup, computed, effect, signal } from "nsh";
import { t } from "nsh/i18n";
import { activeEnvironmentId, commandsForThread } from "./appModel";
import { projectedShell } from "./daemonProjection";
import type { FileLineTarget } from "./markdownLinks";
import type { ThreadFile } from "./protocol";
import { activeThreadId } from "./threads";
import type { EnvironmentId } from "./threads";
import { showToast } from "./toasts";
import type { DaemonCommands } from "./daemonCommands";

export type FilePreviewTarget = FileLineTarget & {
  readonly threadId: string;
  readonly environmentId: EnvironmentId;
  /** The path as parsed from the Markdown link; the daemon resolves relative / `~/` paths. */
  readonly rawPath: string;
  /** Monotonic sequence so clicking the same link or a new line target re-opens and re-scrolls. */
  readonly seq: number;
};

export type FilePreviewRead =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly file: ThreadFile }
  | { readonly status: "error"; readonly message: string };

let nextSeq = 0;
const openListeners = new Set<(target: FilePreviewTarget) => void>();

/** Currently previewed file target, or `null` when closed. */
export const filePreviewTarget = signal<FilePreviewTarget | null>(null);

/** The preview target scoped to the currently active thread, automatically
 * clearing whenever the user switches to another thread without an effect write. */
export const activeFilePreviewTarget = computed<FilePreviewTarget | null>(() => {
  const current = filePreviewTarget();
  const threadId = activeThreadId();
  return current !== null && current.threadId === threadId ? current : null;
});

/** Subscribes to explicit file-preview open requests (fired from the click
 * handler rather than a reactive effect, keeping shell state updates out of
 * effect passes). Returns an unsubscribe function. */
export function onFilePreviewOpen(listener: (target: FilePreviewTarget) => void): () => void {
  openListeners.add(listener);
  return () => {
    openListeners.delete(listener);
  };
}

/** Opens the in-app file preview for a clicked Markdown file link in the active thread. */
export function openMarkdownFilePreview(input: FileLineTarget & { path: string }): boolean {
  const threadId = activeThreadId();
  if (threadId === null) {
    showToast({ kind: "warning", message: t("filePreview.noThread") });
    return false;
  }
  const shell = projectedShell(threadId);
  const environmentId = shell?.environmentId ?? activeEnvironmentId();
  const next: FilePreviewTarget = {
    threadId,
    environmentId,
    rawPath: input.path,
    line: input.line,
    endLine: input.endLine,
    column: input.column,
    seq: ++nextSeq,
  };
  filePreviewTarget.set(next);
  for (const listener of openListeners) listener(next);
  return true;
}

/** Closes the active file preview. */
export function closeFilePreview(): void {
  filePreviewTarget.set(null);
}

export function fileBasename(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, "");
  if (cleaned === "") return path;
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned;
}

export function fileDirectory(path: string): string | null {
  const cleaned = path.replace(/[\\/]+$/, "");
  const slash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  if (slash < 0) return null;
  if (slash === 0) return "/";
  return cleaned.slice(0, slash);
}

export function isMarkdownFilePath(path: string): boolean {
  return /\.(?:md|markdown|mdx)$/i.test(path);
}

export function formatFileBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KiB`;
  return `${Math.round(bytes / (1024 * 102.4)) / 10} MiB`;
}

export function formatLineRange(target: FileLineTarget): string {
  if (target.line === null) return "";
  if (target.endLine !== null && target.endLine > target.line) {
    return `L${target.line}–L${target.endLine}`;
  }
  return target.column !== null ? `L${target.line}:${target.column}` : `L${target.line}`;
}

/** Clamps a 1-based line target into 0-based inclusive line bounds of `text`. */
export function clampLineRange(
  text: string,
  target: FileLineTarget,
): { startLine: number; endLine: number; column: number } | null {
  if (target.line === null) return null;
  const lineCount = text === "" ? 1 : text.split("\n").length;
  const startLine = Math.max(0, Math.min(lineCount - 1, target.line - 1));
  const rawEnd = target.endLine !== null ? target.endLine - 1 : startLine;
  const endLine = Math.max(startLine, Math.min(lineCount - 1, rawEnd));
  const column = Math.max(0, (target.column ?? 1) - 1);
  return { startLine, endLine, column };
}

type ReadScope = {
  readonly key: string;
  readonly threadId: string;
  readonly rawPath: string;
  readonly commands: DaemonCommands | null;
};

/** Manages daemon reads for the active `FilePreviewTarget`, guarding against
 * stale out-of-order responses and keeping loaded text visible while refreshing. */
export function createFilePreviewState(target: () => FilePreviewTarget | null) {
  const loaded = signal<{ readonly key: string; readonly result: FilePreviewRead } | null>(null);
  const scopeKey = computed(() => {
    const current = target();
    return current === null
      ? null
      : `${current.environmentId}\u0000${current.threadId}\u0000${current.rawPath}`;
  });
  const state = computed<FilePreviewRead>(() => {
    const key = scopeKey();
    const entry = loaded();
    if (key !== null && entry !== null && entry.key === key) return entry.result;
    return { status: "loading" };
  });
  let scope: ReadScope | null = null;
  let queued = false;
  let reading = false;
  let disposed = false;

  function requestRead() {
    if (!reading) void Promise.resolve().then(run);
  }

  function refresh() {
    if (scope === null) return;
    queued = true;
    requestRead();
  }

  async function run() {
    if (reading || disposed) return;
    reading = true;
    try {
      while (!disposed && queued) {
        queued = false;
        const current = scope;
        if (current === null) continue;
        try {
          if (current.commands === null) {
            throw new Error(t("environment.isDisconnected"));
          }
          const file = await current.commands.readFile(current.threadId, current.rawPath);
          if (disposed || current !== scope || queued) continue;
          loaded.set({ key: current.key, result: { status: "ready", file } });
        } catch (error) {
          if (disposed || current !== scope || queued) continue;
          loaded.set({
            key: current.key,
            result: {
              status: "error",
              message: error instanceof Error ? error.message : String(error),
            },
          });
        }
      }
    } finally {
      reading = false;
    }
  }

  effect(() => {
    const current = target();
    if (current === null) {
      scope = null;
      queued = false;
      return;
    }
    const commands = commandsForThread(current.threadId);
    const key = `${current.environmentId}\u0000${current.threadId}\u0000${current.rawPath}`;
    if (scope === null || scope.key !== key || scope.commands !== commands) {
      scope = { key, threadId: current.threadId, rawPath: current.rawPath, commands };
    }
    // Re-clicking the same file (e.g. a different `#L` line) keeps the loaded
    // buffer in view while quietly refreshing in case the agent edited it.
    refresh();
  });

  cleanup(() => {
    disposed = true;
  });

  return { state, refresh };
}
