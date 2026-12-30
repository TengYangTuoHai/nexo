/**
 * The system's notifications for what a thread's run did.
 *
 * A person who sends a prompt and switches away is waiting on three things: the
 * turn finished, Pi is blocked on a question, or the run failed. The daemon owns
 * all three as states of a thread row, so this module does not watch Pi: it listens
 * to the projection's shell changes (`onShellChange`) and turns a change into the
 * system's banner.
 *
 * The rules that decide *when* to announce are `createThreadAnnouncer`, which keeps
 * only what it has already seen; the system calls are `startThreadNotifications`,
 * which owns the permission, the banner and the press. Splitting them there is what
 * makes the rules testable without a system to announce to.
 *
 * Two rules shape what is announced:
 *   - only a change is news. A row the window first sees already completed or
 *     already waiting is the state of the world, not something that just happened,
 *     so a thread list that arrives on launch announces nothing;
 *   - the thread on screen, in a window the person is looking at, is not announced.
 *     The dialog is already in front of them.
 *
 * What is announced is a system notification, so `nsh.json` grants the
 * `notifications` capability. Whether the system shows it (permission, Focus) is
 * the system's answer, not this module's.
 */

import { t } from "nsh/i18n";
import { cleanup, lifecycle, Notifications } from "nsh";
import type { NotificationPermission } from "nsh";
import { onShellChange, projectedShell } from "./daemonProjection";
import type { EnvironmentId, ThreadShell, ThreadStatus } from "./threads";
import { activeThreadId } from "./threads";

/** What a person is being told about a thread. */
export type ThreadNotification = "completed" | "input" | "error";

/** The part of a thread row these rules read. Kept separate from `ThreadShell` so
 * a test can state one observation without building a whole row. */
export type ThreadObservation = {
  id: string;
  status: ThreadStatus;
  /** The run the row is about; a failure is news once per run. */
  latestRunId: string | null;
  /** When that run finished, null while it has not. */
  completedAt: string | null;
  /** The question Pi is blocked on, if any. */
  requestId: string | null;
  /** Archived threads are out of the list, so nothing about them is announced. */
  archived: boolean;
};

export function observationOf(shell: ThreadShell): ThreadObservation {
  return {
    id: shell.id,
    status: shell.status,
    latestRunId: shell.latestRunId,
    completedAt: shell.latestRunCompletedAt,
    requestId: shell.pendingRuntimeRequest?.id ?? null,
    archived: shell.archivedAt !== null,
  };
}

function isFailure(status: ThreadStatus): boolean {
  return status === "failed" || status === "interrupted";
}

/** What changed between two looks at one thread, if it is worth a banner.
 *
 * The order matters: a question arrives with the run paused, so it is not also a
 * completion; a failure is reported as a failure rather than as the end of a turn. */
export function notificationFor(
  previous: ThreadObservation | null,
  next: ThreadObservation,
): ThreadNotification | null {
  if (previous === null || next.archived) return null;
  // A blocked run is the daemon's own answer: it is `waiting` exactly while a
  // question is open. The dialog's id is reported too when the window holds the
  // runtime row (the thread on screen does, a background one does not), so it can
  // only ever sharpen the rule, never be required by it.
  if (next.status === "waiting") {
    const startedWaiting = previous.status !== "waiting" || previous.latestRunId !== next.latestRunId;
    const askedAgain = next.requestId !== null && next.requestId !== previous.requestId;
    if (startedWaiting || askedAgain) return "input";
  }
  if (isFailure(next.status) && (next.status !== previous.status || next.latestRunId !== previous.latestRunId)) {
    return "error";
  }
  if (next.status === "completed" && next.completedAt !== null && next.completedAt !== previous.completedAt) {
    return "completed";
  }
  return null;
}

/** The banner's words. The title says what happened; the body is the thread, which
 * is what a person recognises in a notification centre. */
export function notificationText(
  kind: ThreadNotification,
  title: string,
): { title: string; body: string } {
  const body = title.trim() === "" ? t("notifications.untitled") : title;
  switch (kind) {
    case "completed": return { title: t("notifications.completed"), body };
    case "input": return { title: t("notifications.input"), body };
    case "error": return { title: t("notifications.failed"), body };
  }
}

/** The system's name for a thread's banner. It survives the app: a press can start
 * a new window, so the thread has to be recoverable from the id alone. */
export function notificationId(environmentId: EnvironmentId, threadId: string): string {
  return `nexo:thread:${encodeURIComponent(environmentId)}:${threadId}`;
}

export function parseNotificationId(id: string): { environmentId: EnvironmentId; threadId: string } | null {
  const prefix = "nexo:thread:";
  if (!id.startsWith(prefix)) return null;
  const rest = id.slice(prefix.length);
  const split = rest.indexOf(":");
  if (split < 0) return null;
  try {
    const environmentId = decodeURIComponent(rest.slice(0, split));
    const threadId = rest.slice(split + 1);
    if (environmentId === "" || threadId === "") return null;
    return { environmentId, threadId };
  } catch {
    return null;
  }
}

const keyOf = (environmentId: EnvironmentId, threadId: string): string => `${environmentId}\u0000${threadId}`;

/** Decides which row changes are worth announcing. One per window. */
export type ThreadAnnouncer = {
  /** One look at a thread, as the projection just reported it. */
  observe(environmentId: EnvironmentId, next: ThreadObservation, title: string): void;
  /** The run this window asked to stop, so its completion stays quiet. */
  quiet(environmentId: EnvironmentId, threadId: string, runId: string | null): void;
};

/**
 * The announcement rules, with the system and the window kept as ports.
 *
 * `announce` is called once per piece of news — not once per row update — and
 * `watching` says whether the person is looking at a thread already, in which case
 * there is nothing to tell them.
 */
export function createThreadAnnouncer(options: {
  announce: (environmentId: EnvironmentId, threadId: string, kind: ThreadNotification, title: string) => void;
  watching: (threadId: string) => boolean;
}): ThreadAnnouncer {
  /** What each thread last said. A row the window has never seen is an arrival:
   * whatever it already reports happened before this window was watching. */
  const seen = new Map<string, ThreadObservation>();
  /** Runs this window asked to stop. A completion they produce is not news: the
   * person pressed the stop button themselves. The run's id is kept, so a later
   * run finishing is announced as usual. */
  const stopped = new Map<string, string | null>();

  return {
    observe(environmentId, next, title) {
      const key = keyOf(environmentId, next.id);
      const prior = seen.get(key) ?? null;
      seen.set(key, next);
      const stoppedRun = stopped.get(key);
      if (stoppedRun !== undefined && stoppedRun !== next.latestRunId) stopped.delete(key);

      const kind = notificationFor(prior, next);
      if (kind === null) return;
      if (
        stoppedRun !== undefined &&
        stoppedRun === next.latestRunId &&
        (kind === "completed" || (kind === "error" && next.status === "interrupted"))
      ) {
        stopped.delete(key);
        return;
      }
      if (options.watching(next.id)) return;
      options.announce(environmentId, next.id, kind, title);
    },
    quiet(environmentId, threadId, runId) {
      stopped.set(keyOf(environmentId, threadId), runId);
    },
  };
}

/** The system's answer for this window's lifetime; a settings change reaches a new
 * window, and asking on every banner would be a native round trip with no new
 * answer. */
let permission: NotificationPermission | null = null;

/** The system side of this module. */
const channel = {
  async allowed(): Promise<boolean> {
    if (permission === "granted") return true;
    if (permission === "denied" || permission === "unavailable") return false;
    try {
      permission = await Notifications.permission();
      // `default` means the person has not been asked. Asking is the only way to
      // find out, and not asking leaves a capability nobody can turn on.
      if (permission === "default") permission = await Notifications.requestPermission();
    } catch {
      // The capability is missing, or this platform or build has no notifications.
      permission = "unavailable";
    }
    return permission === "granted";
  },
  show: (options: { id: string; title: string; body?: string | null }) =>
    Notifications.show(options).catch(() => undefined),
  close: (id: string) => Notifications.close(id).catch(() => undefined),
  onPress(listener: (id: string) => void): () => void {
    try {
      return Notifications.on("press", (press) => listener(press.id));
    } catch {
      return () => {};
    }
  },
};

let running: ThreadAnnouncer | null = null;
let stopNotifications: (() => void) | null = null;

/**
 * Starts announcing this window's thread changes, and keeps doing it until the
 * window goes away.
 *
 * `open` is what a press does: it names the thread to show, and the window decides
 * whether that thread's environment is connected yet.
 */
export function startThreadNotifications(
  open: (environmentId: EnvironmentId, threadId: string) => void,
): void {
  if (stopNotifications !== null) return;

  running = createThreadAnnouncer({
    watching: (threadId) => lifecycle() === "active" && activeThreadId() === threadId,
    announce: (environmentId, threadId, kind, title) => {
      const text = notificationText(kind, title);
      void channel.allowed().then((granted) => {
        if (!granted) return;
        void channel.show({
          id: notificationId(environmentId, threadId),
          title: text.title,
          body: text.body,
        });
      });
    },
  });
  const announcer = running;

  const stopListening = onShellChange((environmentId, shell) => {
    announcer.observe(environmentId, observationOf(shell), shell.title);
  });
  const stopPress = channel.onPress((id) => {
    const target = parseNotificationId(id);
    if (target === null) return;
    void channel.close(id);
    open(target.environmentId, target.threadId);
  });

  stopNotifications = () => {
    stopListening();
    stopPress();
    running = null;
    stopNotifications = null;
  };
  cleanup(stopNotifications);
}

/** Says this window stopped the thread's run, so the completion it is about to
 * report is not announced. */
export function quietThreadNotification(threadId: string): void {
  const shell = projectedShell(threadId);
  if (shell === null) return;
  running?.quiet(shell.environmentId, threadId, shell.latestRunId);
}

/** Removes a thread's banner: the person is looking at the thread, so there is
 * nothing left to tell them. */
export function dismissThreadNotification(environmentId: EnvironmentId, threadId: string): void {
  void channel.close(notificationId(environmentId, threadId));
}
