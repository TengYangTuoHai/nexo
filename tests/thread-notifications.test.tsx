/**
 * What a window announces about a thread, without a system to announce it to.
 *
 * The rules are pure over two looks at one row, which is the part worth pinning:
 * an arrival is not news, a question is announced once per question, and a failure
 * is not reported as a finished turn. The banner itself is the system's; the
 * notification id has to survive the app, so it is tested round-trip.
 */
import { describe, expect, test } from "nsh/test";
import {
  createThreadAnnouncer,
  notificationFor,
  notificationId,
  notificationText,
  parseNotificationId,
} from "../src/threadNotifications";
import type { ThreadObservation } from "../src/threadNotifications";

function observation(overrides: Partial<ThreadObservation> = {}): ThreadObservation {
  return {
    id: "t-1",
    status: "running",
    latestRunId: "run-1",
    completedAt: null,
    requestId: null,
    archived: false,
    ...overrides,
  };
}

describe("a thread transition becomes a notification", () => {
  test("the first look at a row announces nothing, however it looks", () => {
    // A window that opens on a thread already waiting is state, not an event.
    expect(notificationFor(null, observation({ status: "waiting", requestId: "dlg-1" }))).toBe(null);
    expect(notificationFor(null, observation({ status: "completed", completedAt: "2026-01-01T00:00:00.000Z" }))).toBe(null);
    expect(notificationFor(null, observation({ status: "failed" }))).toBe(null);
  });

  test("a run that finishes is announced once, not once per row update", () => {
    const running = observation();
    const completed = observation({ status: "completed", completedAt: "2026-01-01T00:00:01.000Z" });
    expect(notificationFor(running, completed)).toBe("completed");
    // A reconnect replays the same row; the timestamp says it is the same run.
    expect(notificationFor(completed, completed)).toBe(null);
    // The next run's completion is its own news.
    expect(
      notificationFor(
        completed,
        observation({ status: "completed", latestRunId: "run-2", completedAt: "2026-01-01T00:00:05.000Z" }),
      ),
    ).toBe("completed");
  });

  test("a blocked run is announced once, and a second question is announced", () => {
    // A background thread's shell subscription carries the run's state but not
    // the dialog id, so the status alone has to be enough.
    const running = observation();
    const waiting = observation({ status: "waiting" });
    expect(notificationFor(running, waiting)).toBe("input");
    expect(notificationFor(waiting, waiting)).toBe(null);
    // A thread the window has open also knows the question's id; a new id is a
    // new question even before the run has moved.
    const asking = observation({ status: "waiting", requestId: "dlg-1" });
    expect(notificationFor(asking, observation({ status: "waiting", requestId: "dlg-2" }))).toBe("input");
    // The same run asking again is announced again, once per question.
    expect(
      notificationFor(
        observation({ status: "running", latestRunId: "run-2" }),
        observation({ status: "waiting", latestRunId: "run-2" }),
      ),
    ).toBe("input");
    // Answering the question is not a notification of its own.
    expect(notificationFor(asking, observation())).toBe(null);
  });

  test("a failed or interrupted run is an error, not a finished turn", () => {
    expect(notificationFor(observation(), observation({ status: "failed" }))).toBe("error");
    expect(notificationFor(observation(), observation({ status: "interrupted" }))).toBe("error");
    // The daemon stamps the end of that run too; the failure is what happened.
    expect(
      notificationFor(
        observation(),
        observation({ status: "failed", completedAt: "2026-01-01T00:00:01.000Z" }),
      ),
    ).toBe("error");
    // The same failure replayed is not a second failure.
    expect(notificationFor(observation({ status: "failed" }), observation({ status: "failed" }))).toBe(null);
  });

  test("an archived thread stays quiet", () => {
    expect(notificationFor(observation(), observation({ status: "completed", archived: true }))).toBe(null);
    expect(notificationFor(observation(), observation({ status: "failed", archived: true }))).toBe(null);
    expect(
      notificationFor(observation(), observation({ status: "waiting", requestId: "dlg-1", archived: true })),
    ).toBe(null);
  });

  test("the banner names what happened and which thread", () => {
    expect(notificationText("completed", "Fix the login flow")).toEqual({
      title: "Thread completed",
      body: "Fix the login flow",
    });
    expect(notificationText("input", "Fix the login flow").title).toBe("Input needed");
    expect(notificationText("error", "Fix the login flow").title).toBe("Thread failed");
    expect(notificationText("completed", "  ").body).toBe("Untitled thread");
  });
});

describe("a notification id names the thread it opens", () => {
  test("it round-trips an environment, ssh targets included", () => {
    for (const environmentId of ["local", "me@build-box", "host:2222"]) {
      const id = notificationId(environmentId, "5f0f7f0e-0000-4000-8000-000000000001");
      expect(parseNotificationId(id)).toEqual({
        environmentId,
        threadId: "5f0f7f0e-0000-4000-8000-000000000001",
      });
    }
  });

  test("an id this app did not write is not a thread", () => {
    expect(parseNotificationId("someone-else:thread:1")).toBe(null);
    expect(parseNotificationId("nexo:thread:local")).toBe(null);
    expect(parseNotificationId("nexo:thread::thread")).toBe(null);
    expect(parseNotificationId("nexo:thread:%ZZ:thread")).toBe(null);
  });
});

type Announcement = [environmentId: string, threadId: string, kind: string];

function announcer(options: { watching?: (threadId: string) => boolean } = {}) {
  const announced: Announcement[] = [];
  return {
    announced,
    instance: createThreadAnnouncer({
      watching: options.watching ?? (() => false),
      announce: (environmentId, threadId, kind) => announced.push([environmentId, threadId, kind]),
    }),
  };
}

describe("the announcer decides what reaches the system", () => {
  test("only a change to a thread it already saw is announced", () => {
    const { instance, announced } = announcer();
    // The first look is the state of the world, however it looks.
    instance.observe("local", observation({ status: "waiting", requestId: "dlg-1" }), "Fix the login flow");
    instance.observe("local", observation({ status: "completed", completedAt: "2026-01-01T00:00:01.000Z" }), "Fix the login flow");
    expect(announced).toEqual([["local", "t-1", "completed"]]);
    // The same row again is a reconnect, not a second completion.
    instance.observe("local", observation({ status: "completed", completedAt: "2026-01-01T00:00:01.000Z" }), "Fix the login flow");
    expect(announced).toHaveLength(1);
  });

  test("a thread on screen is not announced", () => {
    const { instance, announced } = announcer({ watching: (threadId) => threadId === "t-1" });
    instance.observe("local", observation(), "Fix the login flow");
    instance.observe("local", observation({ status: "completed", completedAt: "2026-01-01T00:00:01.000Z" }), "Fix the login flow");
    expect(announced).toEqual([]);
  });

  test("a completion this window asked for is quiet, and the next run's is not", () => {
    const { instance, announced } = announcer();
    instance.observe("local", observation(), "Fix the login flow");
    instance.quiet("local", "t-1", "run-1");
    instance.observe("local", observation({ status: "completed", completedAt: "2026-01-01T00:00:01.000Z" }), "Fix the login flow");
    expect(announced).toEqual([]);

    // A later run is a new run: the stop was about the one before it.
    instance.observe("local", observation({ latestRunId: "run-2" }), "Fix the login flow");
    instance.observe(
      "local",
      observation({ status: "completed", latestRunId: "run-2", completedAt: "2026-01-01T00:00:09.000Z" }),
      "Fix the login flow",
    );
    expect(announced).toEqual([["local", "t-1", "completed"]]);
  });

  test("an interrupted run this window asked to stop does not announce a failure", () => {
    const { instance, announced } = announcer();
    instance.observe("local", observation(), "Fix the login flow");
    instance.quiet("local", "t-1", "run-1");
    instance.observe("local", observation({ status: "interrupted", completedAt: "2026-01-01T00:00:02.000Z" }), "Fix the login flow");
    expect(announced).toEqual([]);

    // A genuine failure on a later run still announces.
    instance.observe("local", observation({ latestRunId: "run-2" }), "Fix the login flow");
    instance.observe("local", observation({ status: "failed", latestRunId: "run-2" }), "Fix the login flow");
    expect(announced).toEqual([["local", "t-1", "error"]]);
  });
});
