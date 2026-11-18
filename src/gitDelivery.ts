import { cleanup, computed, effect, signal } from "nsh";
import { t } from "nsh/i18n";
import { commandsForThread, projects } from "./appModel";
import { projectedShell } from "./daemonProjection";
import type { DaemonCommands, GitDeliveryStatus, GitPullRequest, WorkspaceChange } from "./daemonCommands";

type Scope = { id: string; commands: DaemonCommands | null; checkout: string | null };
type Operation = "status" | "commit" | "push" | "pr";

export function createGitDelivery(threadId: () => string | null, changes: () => readonly WorkspaceChange[], refreshChanges: () => void) {
  const status = signal<GitDeliveryStatus | null>(null);
  const selected = signal<ReadonlySet<string>>(new Set());
  const message = signal("");
  const busy = signal<Operation | null>(null);
  const error = signal("");
  const output = signal("");
  const pullRequest = signal<GitPullRequest | null | undefined>(undefined);
  const confirmingPush = signal(false);
  const files = computed(() => {
    const paths = new Map<string, { path: string; staged: boolean; unstaged: boolean; untracked: boolean }>();
    for (const file of changes()) {
      const row = paths.get(file.path) ?? { path: file.path, staged: false, unstaged: false, untracked: false };
      row[file.kind] = true;
      paths.set(file.path, row);
    }
    return Array.from(paths.values());
  });
  const canWrite = computed(() => {
    const id = threadId();
    const shell = id === null ? null : projectedShell(id);
    return shell !== null && shell.activityRunStatus === null && shell.archivedAt === null && busy() === null;
  });
  const commitReason = computed(() => {
    const picks = selected();
    if (files().some((row) => row.staged && row.unstaged && picks.has(row.path))) return t("gitDelivery.mixed");
    return "";
  });
  let scope: Scope | null = null;
  let generation = 0;

  async function perform(
    operation: Operation,
    action: (target: { id: string; commands: DaemonCommands }, current: () => boolean) => Promise<void>,
    refresh = false,
  ) {
    const revision = ++generation;
    const current = () => revision === generation;
    busy.set(operation);
    error.set("");
    try {
      if (scope?.commands == null) throw new Error(t("environment.isDisconnected"));
      await action({ id: scope.id, commands: scope.commands }, current);
    } catch (problem) {
      if (current()) error.set(problem instanceof Error ? problem.message : String(problem));
    } finally {
      if (current()) {
        busy.set(null);
        if (refresh) refreshChanges();
      }
    }
  }

  function reload() {
    selected.set(new Set());
    confirmingPush.set(false);
    pullRequest.set(undefined);
    void perform("status", async (target, current) => {
      const answer = await target.commands.gitDeliveryStatus(target.id);
      if (current()) status.set(answer);
    });
  }

  effect(() => {
    const id = threadId();
    const shell = id === null ? null : projectedShell(id);
    const commands = commandsForThread(id);
    const checkout = shell === null ? null : shell.worktreePath ?? projects()[shell.project]?.path ?? null;
    if (scope !== null && scope.id === id && scope.commands === commands && scope.checkout === checkout) return;
    scope = id === null ? null : { id, commands, checkout };
    status.set(null);
    message.set("");
    output.set("");
    reload();
  });
  cleanup(() => { generation++; });

  function toggle(path: string) {
    const paths = new Set(selected());
    if (paths.has(path)) paths.delete(path);
    else paths.add(path);
    selected.set(paths);
  }

  function commit() {
    const reviewed = status();
    if (reviewed === null || !canWrite() || commitReason() !== "" || message().trim() === "") return;
    const paths = files().filter((row) => selected().has(row.path)).map((row) => row.path);
    if (paths.length === 0) return;
    const text = message();
    void perform("commit", async (target, current) => {
      const result = await target.commands.commitWorkspace(target.id, paths, text, reviewed);
      if (current()) {
        status.set({ ...reviewed, head: result.head });
        selected.set(new Set());
        message.set("");
        output.set(result.output);
      }
    }, true);
  }

  function push() {
    const reviewed = status();
    if (!confirmingPush() || reviewed === null || reviewed.branch === null || reviewed.remote === null || reviewed.head === "" || !canWrite()) return;
    confirmingPush.set(false);
    void perform("push", async (target, current) => {
      const result = await target.commands.pushWorkspace(target.id, reviewed);
      if (current()) output.set(result);
      const updated = await target.commands.gitDeliveryStatus(target.id);
      if (current()) status.set(updated);
    });
  }

  function checkPullRequest() {
    const branch = status()?.branch;
    if (branch == null || busy() !== null) return;
    pullRequest.set(undefined);
    void perform("pr", async (target, current) => {
      const result = await target.commands.workspacePullRequest(target.id, branch);
      if (current()) pullRequest.set(result);
    });
  }

  return { status, files, selected, message, canWrite, commitReason, busy, error, output, pullRequest, confirmingPush, toggle, reload, commit, push, checkPullRequest };
}
