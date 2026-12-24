import { expect, test } from "nsh/test";
import {
  activeFrom,
  activeThreadId,
  archivedFrom,
  dismissDoneMark,
  dismissWatchedDoneMark,
  doneMarkVisible,
  hasDefaultThreadTitle,
  hasRunInFlight,
  isDone,
  isSettled,
  isThreadWorking,
  lastActivityMs,
  liveBackgroundJobs,
  pinnedFrom,
  setActiveThread,
  sidebarRunStatus,
  archiveActionAllowed,
  settledFrom,
  workingFrom,
  WORKING_EXIT_GRACE_MS,
} from "../src/threads";
import type { ThreadShell } from "../src/threads";
import type { Job } from "../src/protocol";

/** A sidebar row, as the daemon's projection hands one over. Only the fields these
 * rules read are worth spelling out; the rest are what a row always carries. */
function shell(overrides: Partial<ThreadShell> = {}): ThreadShell {
  return {
    environmentId: "local",
    id: "t-1",
    title: "A thread",
    agent: "pi",
    workMode: "fullAccess",
    project: "nexo",
    branch: null,
    worktreePath: null,
    sessionFile: null,
    sessionId: null,
    model: null,
    thinkingLevel: null,
    status: "idle",
    activityRunStatus: null,
    activityRunStartedAt: null,
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    runEndedAt: null,
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserAuthoredMessageAt: null,
    itemCount: 0,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2023-11-14T22:12:20.000Z",
    updatedAt: "2023-11-14T22:13:20.000Z",
    ...overrides,
  };
}

const T0 = Date.parse("2023-11-14T22:13:20.000Z");
const SECOND = 1_000;

test("only a started turn is in flight to steer into", () => {
  /* The first prompt passes through preparing, starting and queued before the
   * agent's agent_start; a second prompt in that window is a new turn, so the
   * composer must not offer steer until the turn is actually running. */
  expect(hasRunInFlight(shell({ activityRunStatus: "preparing" }))).toBe(false);
  expect(hasRunInFlight(shell({ activityRunStatus: "starting" }))).toBe(false);
  expect(hasRunInFlight(shell({ activityRunStatus: "queued" }))).toBe(false);
  expect(hasRunInFlight(shell({ activityRunStatus: "running" }))).toBe(true);
  expect(hasRunInFlight(shell({ activityRunStatus: "waiting" }))).toBe(true);
  expect(hasRunInFlight(shell())).toBe(false);
});

test("working is derived from the run, and survives the exit grace", () => {
  const running = shell({ activityRunStatus: "running" });
  expect(isThreadWorking(running, T0)).toBe(true);

  /* A run that just ended still reads as working, so the row does not flicker out
   * of Working and back in when Pi's continuation starts a moment later. */
  const ended = shell({ runEndedAt: new Date(T0).toISOString() });
  expect(isThreadWorking(ended, T0 + WORKING_EXIT_GRACE_MS - 1)).toBe(true);
  expect(isThreadWorking(ended, T0 + WORKING_EXIT_GRACE_MS + 1)).toBe(false);
  expect(isThreadWorking(shell(), T0 + 10_000)).toBe(false);
});

test("a preparation failure leaves Working immediately", () => {
  const failed = shell({ status: "failed", latestRunStartedAt: null,
    runEndedAt: new Date(T0).toISOString() });
  expect(isThreadWorking(failed, T0 + 1)).toBe(false);
  expect(sidebarRunStatus(failed, T0 + 1)).toBe(null);
});

test("a thread blocked on a person is not working", () => {
  const blocked = shell({
    status: "waiting",
    activityRunStatus: "waiting",
    pendingRuntimeRequest: {
      id: "req-1",
      kind: "confirm",
      title: "Allow?",
      message: null,
      placeholder: null,
      prefill: null,
      options: [],
      questions: [],
      expiresAt: null,
      createdAt: new Date(T0).toISOString(),
    },
  });
  expect(isThreadWorking(blocked, T0)).toBe(false);
  /* And it is not idle either: the shelves have to leave it where it is. */
  expect(workingFrom([blocked], T0).map((row) => row.id)).toEqual([]);
  expect(activeFrom([blocked], T0).map((row) => row.id)).toEqual(["t-1"]);
});

test("a row leads with the run it has in flight, and the time otherwise", () => {
  /* T3 Code's `topStatus`: the state a run is in before it ends, with the time it
   * began, so a working row is not read as "last touched a minute ago". */
  const started = new Date(T0 - 65_000).toISOString();
  const running = shell({ activityRunStatus: "running", activityRunStartedAt: started });
  expect(sidebarRunStatus(running, T0)).toEqual({ label: "working", tone: "working", startedAtMs: T0 - 65_000 });

  /* Each state says which it is, and which of them the person has to answer. A
   * prompt accepted before the agent's `agent_start` reads as working, not as a
   * second waiting state after a send. */
  expect(sidebarRunStatus(shell({ activityRunStatus: "preparing" }), T0)?.label).toBe("preparing");
  expect(sidebarRunStatus(shell({ activityRunStatus: "queued" }), T0)).toEqual({
    label: "working", tone: "working", startedAtMs: null,
  });
  expect(sidebarRunStatus(shell({ activityRunStatus: "waiting" }), T0)?.tone).toBe("waiting");

  /* A thread blocked on the user is not working, and that is exactly why it leads
   * with "Input": it is the row that needs an answer. */
  const blocked = shell({
    activityRunStatus: "waiting",
    pendingRuntimeRequest: {
      id: "req-1", kind: "confirm", title: "Allow?", message: null, placeholder: null,
      prefill: null, options: [], questions: [], expiresAt: null, createdAt: started,
    },
  });
  expect(sidebarRunStatus(blocked, T0)?.label).toBe("input");

  /* A run that ended keeps its label through the grace, then the row is its own
   * time again. */
  const ended = shell({ runEndedAt: new Date(T0).toISOString(), activityRunStartedAt: started });
  expect(sidebarRunStatus(ended, T0)?.label).toBe("working");
  expect(sidebarRunStatus(ended, T0 + WORKING_EXIT_GRACE_MS + 1)).toBeNull();
  expect(sidebarRunStatus(shell(), T0)).toBeNull();
});

test("settled is an explicit override, and it beats the working grace", () => {
  const row = shell({
    settledOverride: "settled",
    settledAt: new Date(T0).toISOString(),
    runEndedAt: new Date(T0).toISOString(),
  });
  expect(isSettled(row)).toBe(true);
  /* The run only just ended, so the grace would otherwise put it in Working. */
  expect(isThreadWorking(row, T0 + 1_000)).toBe(true);
  expect(workingFrom([row], T0 + 1_000).map((row2) => row2.id)).toEqual([]);
  expect(settledFrom([row]).listed.map((row2) => row2.id)).toEqual(["t-1"]);
  expect(activeFrom([row], T0).map((row2) => row2.id)).toEqual([]);
  expect(isSettled(shell({ settledOverride: "active" }))).toBe(false);
});

test("the shelves sort by the turn that matters, not by the row's clock", () => {
  /* A thread's `updatedAt` moves for reasons that are not a turn — a rename, a
   * model change. The order is by when its last prompt went out, so a thread does
   * not jump up the list for something the person did not send. */
  const older = shell({
    id: "t-old",
    runEndedAt: new Date(T0 - 10 * 60_000).toISOString(),
    latestUserAuthoredMessageAt: new Date(T0 - 60_000).toISOString(),
    updatedAt: new Date(T0).toISOString(),
  });
  const newer = shell({
    id: "t-new",
    runEndedAt: new Date(T0 - 10 * 60_000).toISOString(),
    latestUserAuthoredMessageAt: new Date(T0 - 30_000).toISOString(),
    updatedAt: new Date(T0 - 90_000).toISOString(),
  });
  expect(activeFrom([older, newer], T0).map((row) => row.id)).toEqual(["t-new", "t-old"]);
  /* The Working shelf sorts the same way, so the two shelves read as one order. */
  const busy = [older, newer].map((row) => ({ ...row, activityRunStatus: "running" as const }));
  expect(workingFrom(busy, T0).map((row) => row.id)).toEqual(["t-new", "t-old"]);
});

test("the Settled shelf lists the recent ones and counts the rest", () => {
  const rows = [0, 1, 2].map((index) =>
    shell({
      id: `t-${index}`,
      settledOverride: "settled",
      settledAt: new Date(T0 - index * 60_000).toISOString(),
    }),
  );
  const shelf = settledFrom(rows, 2);
  expect(shelf.listed.map((row) => row.id)).toEqual(["t-0", "t-1"]);
  expect(shelf.olderCount).toBe(1);
  expect(settledFrom([shell()]).listed).toEqual([]);
});

test("the Archived shelf lists the recent ones and counts the rest", () => {
  const rows = [0, 1, 2].map((index) =>
    shell({ id: `t-${index}`, archivedAt: new Date(T0 - index * 60_000).toISOString() }),
  );
  const shelf = archivedFrom(rows, 2);
  expect(shelf.listed.map((row) => row.id)).toEqual(["t-0", "t-1"]);
  expect(shelf.olderCount).toBe(1);
  /* A row that was never archived is in no archived shelf at all. */
  expect(archivedFrom([shell()]).listed).toEqual([]);
});

test("pins come from the row, and only the pinned ones are pulled out", () => {
  const pinned = shell({ id: "t-2", pinnedAt: new Date(T0).toISOString() });
  expect(pinnedFrom([shell(), pinned]).map((row) => row.id)).toEqual(["t-2"]);
});

test("last activity is the newest of everything a person did", () => {
  const row = shell({
    createdAt: new Date(T0 - 3 * 60_000).toISOString(),
    latestRunRequestedAt: new Date(T0 - 2 * 60_000).toISOString(),
    latestRunStartedAt: new Date(T0 - 60_000).toISOString(),
    latestRunCompletedAt: new Date(T0).toISOString(),
    updatedAt: new Date(T0 - 90_000).toISOString(),
  });
  expect(lastActivityMs(row)).toBe(T0);
  /* A row with no runs at all still says when it was made. */
  expect(lastActivityMs(shell())).toBe(T0);
});

test("the placeholder title is the daemon's literal, not a translated label", () => {
  expect(hasDefaultThreadTitle("New thread")).toBe(true);
  /* A thread someone named in another language is a real title, not a placeholder. */
  expect(hasDefaultThreadTitle("新线程")).toBe(false);
  expect(hasDefaultThreadTitle("Fix the tests")).toBe(false);
});

test("which thread a window is looking at is the window's own", () => {
  setActiveThread("t-1");
  expect(activeThreadId()).toBe("t-1");
  setActiveThread(null);
  expect(activeThreadId()).toBeNull();
});

/** One background job, as the daemon hands it over. */
function job(id: string, status: Job["status"]): Job {
  return {
    id,
    threadId: "t-1",
    label: `job ${id}`,
    kind: "bash",
    status,
    detail: null,
    output: null,
    startedAtMs: T0,
    completedAtMs: status === "running" || status === "stopping" ? null : T0 + SECOND,
    throughSeq: 1,
  };
}

test("only the background work still going gets a card above the composer", () => {
  /* A host may keep listing a job after it settles — Harness keeps every job its
   * owner ever started — so the roster is not the list of work in progress. A
   * settled job's card would spin a spinner for a process that is gone. */
  const roster = [
    job("a", "completed"),
    job("b", "running"),
    job("c", "failed"),
    job("d", "stopping"),
    job("e", "killed"),
  ];
  expect(liveBackgroundJobs(roster).map((row) => row.id)).toEqual(["b", "d"]);
  expect(liveBackgroundJobs([])).toEqual([]);
  expect(liveBackgroundJobs([job("f", "completed")])).toEqual([]);
});

test("a completed run leaves the done mark, and clicking the session dismisses it", () => {
  const done = shell({
    id: "t-done",
    status: "completed",
    latestRunCompletedAt: new Date(T0).toISOString(),
  });
  expect(isDone(done)).toBe(true);
  expect(doneMarkVisible(done)).toBe(true);

  /* Clicking the session dismisses the mark; the completion it dismissed is
   * what is kept, so a later run's completion shows the mark again. */
  dismissDoneMark(done);
  expect(doneMarkVisible(done)).toBe(false);
  const followed = shell({
    id: "t-done",
    status: "completed",
    latestRunCompletedAt: new Date(T0 + 5_000).toISOString(),
  });
  expect(doneMarkVisible(followed)).toBe(true);

  /* Only a run that ended as completed leaves the mark, and settled or archived
   * rows say their own thing. */
  expect(isDone(shell())).toBe(false);
  expect(isDone(shell({ status: "completed", latestRunCompletedAt: null }))).toBe(false);
  expect(isDone(shell({ status: "completed", latestRunCompletedAt: new Date(T0).toISOString(), settledOverride: "settled" }))).toBe(false);
  expect(isDone(shell({ status: "completed", latestRunCompletedAt: new Date(T0).toISOString(), archivedAt: new Date(T0).toISOString() }))).toBe(false);
});

test("a done mark on the thread the active window is looking at is read", () => {
  const watched = shell({
    id: "t-watched",
    status: "completed",
    latestRunCompletedAt: new Date(T0).toISOString(),
  });
  const other = shell({
    id: "t-other",
    status: "completed",
    latestRunCompletedAt: new Date(T0).toISOString(),
  });
  setActiveThread("t-watched");

  /* A background window, or a thread that is not on screen, keeps the mark. */
  dismissWatchedDoneMark(watched, false);
  dismissWatchedDoneMark(other, true);
  expect(doneMarkVisible(watched)).toBe(true);
  expect(doneMarkVisible(other)).toBe(true);

  /* The active window looking at the completed thread reads it at once. */
  dismissWatchedDoneMark(watched, true);
  expect(doneMarkVisible(watched)).toBe(false);
  setActiveThread(null);
});

test("archiving is not offered for a working thread, and unarchiving is always offered", () => {
  expect(archiveActionAllowed(shell(), false)).toBe(true);
  expect(archiveActionAllowed(shell(), true)).toBe(false);
  const archived = shell({ archivedAt: new Date(T0).toISOString() });
  expect(archiveActionAllowed(archived, false)).toBe(true);
  expect(archiveActionAllowed(archived, true)).toBe(true);
});
