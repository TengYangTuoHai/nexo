import { describe, expect, test } from "nsh/test";
import {
  branchNameFromPrompt,
  buildTemporaryBranchName,
  formatWorktreePathForDisplay,
  isTemporaryBranch,
  orphanedWorktreePath,
  resolveEffectiveEnvMode,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
  resolvePreviousWorktreeLabel,
  resolvePreviousWorktreeSeed,
  sanitizeBranchFragment,
  setupBlocksSend,
  setupHeaderLabel,
  setupSnapshotFromEvent,
  setupStageLabel,
} from "./src/workspace";

describe("workspace choice", () => {
  test("a thread already in a worktree is not choosing a new one", () => {
    expect(
      resolveEffectiveEnvMode({ worktreePath: "/wt/alpha", draftEnvMode: "worktree" }),
    ).toBe("local");
  });
  test("a draft aiming at a new worktree says so, and so does one being prepared", () => {
    expect(resolveEffectiveEnvMode({ worktreePath: null, draftEnvMode: "worktree" })).toBe(
      "worktree",
    );
    expect(
      resolveEffectiveEnvMode({ worktreePath: null, draftEnvMode: "local", preparingWorktree: true }),
    ).toBe("worktree");
  });
  test("the labels are T3 Code's, and a locked row names the checkout", () => {
    expect(resolveEnvModeLabel("worktree")).toBe("New worktree");
    expect(resolveEnvModeLabel("local")).toBe("Current checkout");
    expect(resolveLockedWorkspaceLabel("/wt/alpha", "local")).toBe("Worktree");
    expect(resolveLockedWorkspaceLabel(null, "worktree")).toBe("New worktree");
  });
  test("reusing a worktree offers the most recent one that is not the current", () => {
    const seed = resolvePreviousWorktreeSeed(
      [
        { branch: "old", worktreePath: "/wt/old", updatedAt: "2026-01-01T00:00:00.000Z" },
        { branch: "new", worktreePath: "/wt/new", updatedAt: "2026-01-05T00:00:00.000Z" },
        { branch: "here", worktreePath: "/wt/here", updatedAt: "2026-01-09T00:00:00.000Z" },
        { branch: null, worktreePath: null, updatedAt: "2026-01-10T00:00:00.000Z" },
      ],
      "/wt/here",
    );
    expect(seed).toEqual({ branch: "new", worktreePath: "/wt/new" });
    expect(resolvePreviousWorktreeLabel(seed!)).toBe("Previous worktree (new)");
    expect(resolvePreviousWorktreeSeed([], null)).toBeNull();
  });
  test("a long branch name keeps the row to one line", () => {
    const label = resolvePreviousWorktreeLabel({
      branch: "nexo/say-the-word-pineapple-and-nothing-else-5",
      worktreePath: "/wt/x",
    });
    expect(label).toBe("Previous worktree (nexo/say-the-word-pineapple…)");
  });
});

describe("branch naming", () => {
  test("a temporary branch is a placeholder, and reads as one", () => {
    const name = buildTemporaryBranchName("DEADBEEFCAFE");
    expect(name).toBe("nexo/deadbeef");
    expect(isTemporaryBranch(name)).toBe(true);
    expect(isTemporaryBranch("nexo/fix-login")).toBe(false);
  });
  test("a prompt slugs to a branch, and a taken name is suffixed", () => {
    expect(sanitizeBranchFragment("  Fix the Login ⚡ Form  ")).toBe("fix-the-login-form");
    expect(branchNameFromPrompt("Fix the login form", [])).toBe("nexo/fix-the-login-form");
    expect(branchNameFromPrompt("Fix the login form", ["nexo/fix-the-login-form"])).toBe(
      "nexo/fix-the-login-form-2",
    );
    expect(branchNameFromPrompt("⚡⚡", [])).toBe("nexo/thread");
  });
  test("a slug stays a usable ref name", () => {
    const name = branchNameFromPrompt("a".repeat(120), []);
    expect(name.length).toBeLessThanOrEqual("nexo/".length + 40);
    expect(name).not.toMatch(/-$/);
  });
});

describe("worktree lifecycle", () => {
  test("only the last thread on a path makes it an orphan", () => {
    expect(
      orphanedWorktreePath(
        [
          { id: "a", worktreePath: "/wt/alpha" },
          { id: "b", worktreePath: "/wt/alpha/" },
        ],
        "a",
      ),
    ).toBeNull();
    expect(orphanedWorktreePath([{ id: "a", worktreePath: "/wt/alpha" }], "a")).toBe("/wt/alpha");
    expect(orphanedWorktreePath([{ id: "a", worktreePath: null }], "a")).toBeNull();
  });
  test("a menu names the checkout's folder, not the managed chain", () => {
    expect(formatWorktreePathForDisplay("/home/me/.nexo/worktrees/repo/fix-1a2b/")).toBe("fix-1a2b");
  });
});

describe("setup progress", () => {
  /* The shape the native layer publishes: one whole snapshot per stage change. */
  const event = (phase: string, stages: Array<[string, string]>) => ({
    type: "worktree_setup",
    threadId: "t-1",
    sequence: 3,
    phase,
    startedAtMs: 1_000,
    endedAtMs: phase === "running" ? null : 2_000,
    branch: "nexo/fix-login",
    baseRef: "main",
    worktreePath: phase === "running" ? null : "/wt/fix",
    stages: stages.map(([id, status]) => ({ id, status, detail: null })),
    error: null,
  });

  test("a snapshot keeps every stage it carried", () => {
    const snapshot = setupSnapshotFromEvent(
      event("running", [["fetch", "done"], ["checkout", "running"], ["agent", "pending"]]),
    )!;
    expect(snapshot.stages.map((stage) => stage.status)).toEqual(["done", "running", "pending"]);
    expect(snapshot.worktreePath).toBeNull();
    expect(setupStageLabel("checkout")).toBe("Check out files");
  });
  test("an unrelated event is not a setup snapshot", () => {
    expect(setupSnapshotFromEvent({ type: "queue_update" })).toBeNull();
    expect(setupSnapshotFromEvent({ type: "worktree_setup", threadId: "" })).toBeNull();
  });
  test("a send waits until the agent stage starts, then queues behind it", () => {
    const early = setupSnapshotFromEvent(
      event("running", [["fetch", "done"], ["checkout", "running"], ["agent", "pending"]]),
    )!;
    const late = setupSnapshotFromEvent(
      event("running", [["fetch", "done"], ["checkout", "done"], ["agent", "running"]]),
    )!;
    expect(setupBlocksSend(early)).toBe(true);
    expect(setupBlocksSend(late)).toBe(false);
    expect(setupBlocksSend(null)).toBe(false);
  });
  test("a finished setup with a failed stage is still ready", () => {
    const done = setupSnapshotFromEvent(
      event("done", [["fetch", "warning"], ["checkout", "done"], ["agent", "done"]]),
    )!;
    expect(setupHeaderLabel(done)).toBe("Worktree ready");
    const failedStage = setupSnapshotFromEvent(
      event("done", [["fetch", "failed"], ["checkout", "done"], ["agent", "done"]]),
    )!;
    expect(setupHeaderLabel(failedStage)).toBe("Worktree ready, setup failed");
    expect(setupHeaderLabel(setupSnapshotFromEvent(event("failed", []))!)).toBe(
      "Worktree setup failed",
    );
  });
});
