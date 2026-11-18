import { cleanup, computed, effect, signal } from "nsh";
import { t } from "nsh/i18n";
import { commandsForThread, projects } from "./appModel";
import { projectedShell } from "./daemonProjection";
import type { DaemonCommands, WorkspaceChange, WorkspaceChangePatch, WorkspaceChanges } from "./daemonCommands";

type Scope = { threadId: string; checkout: string | null; commands: DaemonCommands | null };
export type WorkspaceRead<T> = { status: "loading" } | { status: "ready"; data: T } | { status: "error"; message: string };

export function workspaceChangeKey(file: WorkspaceChange): string {
  return `${file.kind}:${file.path}`;
}

export function createWorkspaceChanges(threadId: () => string | null) {
  const summary = signal<WorkspaceRead<WorkspaceChanges>>({ status: "loading" });
  const selected = signal<WorkspaceChange | null>(null);
  const patch = signal<WorkspaceRead<WorkspaceChangePatch>>({ status: "loading" });
  const files = computed(() => {
    const current = summary();
    return current.status === "ready" ? current.data.files : [];
  });
  const totals = computed(() => files().reduce((result, file) => {
    result.added += file.added ?? 0;
    result.removed += file.removed ?? 0;
    return result;
  }, { added: 0, removed: 0 }));
  let scope: Scope | null = null;
  let endedAt: string | null = null;
  let summaryQueued = false;
  let patchQueued = false;
  let reading = false;
  let disposed = false;

  function requestReads() {
    if (!reading) void Promise.resolve().then(read);
  }

  function refresh() {
    summaryQueued = true;
    requestReads();
  }

  function openFile(file: WorkspaceChange) {
    selected.set(file);
    patch.set({ status: "loading" });
    patchQueued = true;
    requestReads();
  }

  function closeFile() {
    selected.set(null);
    patchQueued = false;
  }

  async function read() {
    if (reading || disposed) return;
    reading = true;
    try {
      while (!disposed && (summaryQueued || patchQueued)) {
        const target = scope;
        if (summaryQueued) {
          summaryQueued = false;
          try {
            if (target?.commands == null) throw new Error(t("environment.isDisconnected"));
            const data = await target.commands.workspaceChanges(target.threadId);
            if (disposed || target !== scope || summaryQueued) continue;
            summary.set({ status: "ready", data });
            const file = selected();
            if (file !== null) {
              if (data.files.some((candidate) => workspaceChangeKey(candidate) === workspaceChangeKey(file))) {
                patchQueued = true;
              } else {
                closeFile();
              }
            }
          } catch (error) {
            if (disposed || target !== scope || summaryQueued) continue;
            closeFile();
            summary.set({ status: "error", message: error instanceof Error ? error.message : String(error) });
          }
          continue;
        }

        patchQueued = false;
        const file = selected();
        if (target?.commands == null || file === null) continue;
        patch.set({ status: "loading" });
        try {
          const data = await target.commands.workspaceChangePatch(target.threadId, file);
          if (!disposed && target === scope && file === selected() && !patchQueued && !summaryQueued) {
            patch.set({ status: "ready", data });
          }
        } catch (error) {
          if (!disposed && target === scope && file === selected() && !patchQueued && !summaryQueued) {
            patch.set({ status: "error", message: error instanceof Error ? error.message : String(error) });
          }
        }
      }
    } finally {
      reading = false;
    }
  }

  effect(() => {
    const id = threadId();
    const shell = id === null ? null : projectedShell(id);
    const commands = shell === null ? null : commandsForThread(id);
    const checkout = shell === null ? null : shell.worktreePath ?? projects()[shell.project]?.path ?? null;
    const nextEndedAt = shell?.runEndedAt ?? null;
    if (scope === null || id !== scope.threadId || checkout !== scope.checkout || commands !== scope.commands) {
      scope = id === null ? null : { threadId: id, checkout, commands };
      closeFile();
      summary.set({ status: "loading" });
      refresh();
    } else if (nextEndedAt !== null && nextEndedAt !== endedAt) {
      refresh();
    }
    endedAt = nextEndedAt;
  });
  cleanup(() => { disposed = true; });

  return { summary, files, totals, selected, patch, refresh, openFile, closeFile };
}
