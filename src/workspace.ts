/**
 * Where a thread runs: the project's own checkout, or a managed git worktree.
 * Modelled on T3 Code, which keeps this on the thread (`worktreePath` + `branch`)
 * and derives the composer's choice from it, rather than storing a mode that can
 * disagree with reality. The naming, labelling and orphan rules here are pure so
 * they can be tested without a renderer or a repository.
 */

/** What the composer's workspace control offers for the next turn. */
export type EnvMode = "local" | "worktree";

export type SetupStageStatus =
  | "pending"
  | "running"
  | "done"
  | "skipped"
  | "warning"
  | "failed";

/** A stage's id is an open string: which stages a setup runs is the workspace
 * service's decision, not the wire's, so a label has to survive one this file
 * has never heard of. */
export type SetupStage = { id: string; status: SetupStageStatus; detail: string | null };

export type SetupPhase = "running" | "done" | "failed";

/** One whole snapshot of a worktree setup, as the native layer republishes it. */
export type SetupSnapshot = {
  threadId: string;
  phase: SetupPhase;
  startedAtMs: number;
  endedAtMs: number | null;
  branch: string | null;
  baseRef: string | null;
  worktreePath: string | null;
  stages: SetupStage[];
  error: string | null;
  sequence: number;
};

/** The same snapshot from the daemon's protocol rather than the in-process
 * native event. The two carry the same fields; only the reading differs, and the
 * card below should not care which route it arrived on. */
export function setupSnapshotFromProtocol(setup: {
  threadId: string;
  sequence: number;
  phase: SetupPhase;
  startedAtMs: number;
  endedAtMs: number | null;
  branch: string;
  baseRef: string;
  worktreePath: string | null;
  stages: Array<{ id: string; status: SetupStageStatus; detail: string | null }>;
  error: string | null;
}): SetupSnapshot {
  return {
    threadId: setup.threadId,
    phase: setup.phase,
    startedAtMs: setup.startedAtMs,
    endedAtMs: setup.endedAtMs,
    branch: setup.branch,
    baseRef: setup.baseRef,
    worktreePath: setup.worktreePath,
    stages: setup.stages.map((stage) => ({
      id: stage.id,
      status: stage.status,
      detail: stage.detail,
    })),
    error: setup.error,
    sequence: setup.sequence,
  };
}

export function setupStageLabel(id: string): string {
  switch (id) {
    case "fetch":
      return "Fetch base branch";
    case "checkout":
      return "Check out files";
    case "submodules":
      return "Init submodules";
    case "setup-script":
      return "Run setup script";
    case "agent":
      return "Start agent";
    default:
      return id;
  }
}

/** Reads a `worktree_setup` event from the native layer; null for anything else. */
export function setupSnapshotFromEvent(event: Record<string, unknown>): SetupSnapshot | null {
  if (event.type !== "worktree_setup") return null;
  const phase = event.phase as SetupPhase;
  if (phase !== "running" && phase !== "done" && phase !== "failed") {
    return null;
  }
  const threadId = typeof event.threadId === "string" ? event.threadId : "";
  if (threadId === "") return null;
  const stages = Array.isArray(event.stages)
    ? (event.stages as Array<Record<string, unknown>>).map((row) => ({
        id: typeof row.id === "string" ? row.id : "checkout",
        status: (typeof row.status === "string"
          ? row.status
          : "pending") as SetupStageStatus,
        detail: typeof row.detail === "string" ? row.detail : null,
      }))
    : [];
  return {
    threadId,
    phase,
    startedAtMs: Number(event.startedAtMs ?? 0),
    endedAtMs: typeof event.endedAtMs === "number" ? event.endedAtMs : null,
    branch: typeof event.branch === "string" ? event.branch : null,
    baseRef: typeof event.baseRef === "string" ? event.baseRef : null,
    worktreePath: typeof event.worktreePath === "string" ? event.worktreePath : null,
    stages,
    error: typeof event.error === "string" ? event.error : null,
    sequence: Number(event.sequence ?? 0),
  };
}

/** T3 Code's card header: a finished setup with a failed stage is still ready. */
export function setupHeaderLabel(snapshot: SetupSnapshot): string {
  switch (snapshot.phase) {
    case "running":
      return "Setting up worktree…";
    case "done":
      return snapshot.stages.some((stage) => stage.status === "failed")
        ? "Worktree ready, setup failed"
        : "Worktree ready";
    case "failed":
      return "Worktree setup failed";
  }
}

/**
 * T3 Code's `blocksSend`: a setup holds the send until the agent stage starts;
 * after that a send queues behind the remaining scripts instead of waiting.
 */
export function setupBlocksSend(snapshot: SetupSnapshot | null): boolean {
  if (snapshot === null) return false;
  if (snapshot.phase !== "running") return false;
  const agent = snapshot.stages.find((stage) => stage.id === "agent");
  return agent === undefined || agent.status === "pending";
}

/* ------------------------------------------------------------ labelling ---- */

export function resolveEnvModeLabel(mode: EnvMode): string {
  return mode === "worktree" ? "New worktree" : "Current checkout";
}

export function resolveCurrentWorkspaceLabel(worktreePath: string | null): string {
  return worktreePath ? "Current worktree" : resolveEnvModeLabel("local");
}

export function resolveLockedWorkspaceLabel(
  worktreePath: string | null,
  effectiveEnvMode: EnvMode,
): string {
  if (worktreePath) return "Worktree";
  return effectiveEnvMode === "worktree" ? resolveEnvModeLabel("worktree") : "Local checkout";
}

/**
 * The mode to show: a thread already in a worktree is in one, whatever the
 * draft says; only a thread without a checkout can be aiming at a new one.
 */
export function resolveEffectiveEnvMode(input: {
  worktreePath: string | null;
  draftEnvMode: EnvMode | undefined;
  preparingWorktree?: boolean;
}): EnvMode {
  if (input.worktreePath !== null) return "local";
  if (input.preparingWorktree) return "worktree";
  return input.draftEnvMode === "worktree" ? "worktree" : "local";
}

/** A workspace already in use by another thread, offered for reuse. */
export type PreviousWorktreeSeed = { branch: string | null; worktreePath: string };

export function resolvePreviousWorktreeSeed(
  threads: ReadonlyArray<{
    branch: string | null;
    worktreePath: string | null;
    updatedAt: string;
  }>,
  currentWorktreePath: string | null,
): PreviousWorktreeSeed | null {
  let latest: { branch: string | null; worktreePath: string; updatedAt: number } | null = null;
  for (const thread of threads) {
    if (!thread.worktreePath || thread.worktreePath === currentWorktreePath) continue;
    const updatedAt = Date.parse(thread.updatedAt);
    if (!Number.isFinite(updatedAt)) continue;
    if (latest === null || updatedAt > latest.updatedAt) {
      latest = { branch: thread.branch, worktreePath: thread.worktreePath, updatedAt };
    }
  }
  return latest === null ? null : { branch: latest.branch, worktreePath: latest.worktreePath };
}

export function resolvePreviousWorktreeLabel(seed: PreviousWorktreeSeed): string {
  if (seed.branch === null) return "Previous worktree";
  /* A long branch name should not turn one menu row into three lines. */
  const branch =
    seed.branch.length > 28 ? `${seed.branch.slice(0, 27).replace(/[-/]$/, "")}…` : seed.branch;
  return `Previous worktree (${branch})`;
}

/* --------------------------------------------------------------- naming ---- */

/** T3 Code's `t3/<hex8>`: a placeholder branch, renamed once the work has a name. */
export const BRANCH_PREFIX = "nexo";

export function buildTemporaryBranchName(randomHex: string): string {
  const token = randomHex
    .toLowerCase()
    .replace(/[^0-9a-f]/g, "")
    .slice(0, 8);
  return `${BRANCH_PREFIX}/${token || "00000000"}`;
}

const TEMPORARY_BRANCH_PATTERN = /^nexo[-/][0-9a-f]{8}$/;

export function isTemporaryBranch(refName: string): boolean {
  return TEMPORARY_BRANCH_PATTERN.test(refName.trim().toLowerCase());
}

export function sanitizeBranchFragment(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

/**
 * A branch name for the work, from its first prompt. T3 Code asks a model for
 * this; nexo has no such call yet, so it slugs the prompt and keeps the name
 * unique against the branches that already exist.
 */
export function branchNameFromPrompt(prompt: string, taken: ReadonlyArray<string>): string {
  const slug = sanitizeBranchFragment(prompt);
  const base = `${BRANCH_PREFIX}/${slug || "thread"}`;
  if (!taken.includes(base)) return base;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!taken.includes(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/* ------------------------------------------------------------- lifecycle --- */

/**
 * T3 Code's orphan rule: deleting a thread removes its checkout only when no
 * other thread is on the same path, compared with any trailing slash stripped.
 */
export function orphanedWorktreePath(
  threads: ReadonlyArray<{ id: string; worktreePath: string | null }>,
  threadId: string,
): string | null {
  const target = threads.find((thread) => thread.id === threadId);
  const path = target?.worktreePath?.trim();
  if (!path) return null;
  const key = path.replace(/\/+$/, "");
  const shared = threads.some(
    (thread) =>
      thread.id !== threadId &&
      thread.worktreePath !== null &&
      thread.worktreePath.replace(/\/+$/, "") === key,
  );
  return shared ? null : path;
}

/** A path in a menu: the checkout's own folder, not the whole managed chain. */
export function formatWorktreePathForDisplay(worktreePath: string): string {
  const trimmed = worktreePath.trim().replace(/\/+$/, "");
  const last = trimmed.split(/[\\/]/).pop() ?? "";
  return last.length > 0 ? last : trimmed;
}
