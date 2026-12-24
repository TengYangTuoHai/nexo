/**
 * Background job log disclosure, stdin draft state, and job control commands.
 */

import { signal } from "nsh";
import { projectedJobs } from "../daemonProjection";
import { activeThreadId, liveBackgroundJobs } from "../threads";
import { commandsForThread, reportFailure } from "./errors";

/** Which background job's log is open, and the logs read so far. One at a time, and
 * read when opened: a log is not part of the row a subscription carries. */
export const expandedJob = signal<string | null>(null);
export const jobLogs = signal<Record<string, string>>({});
export const jobLogBusy = signal(false);
/** What a person typed into a running job's stdin, keyed by job id. */
export const jobInputs = signal<Record<string, string>>({});

export function setJobInput(jobId: string, value: string): void {
  jobInputs.set({ ...jobInputs(), [jobId]: value });
}

/** Opens one job's log, reading it the first time. */
export function toggleJobLog(jobId: string): void {
  if (expandedJob() === jobId) {
    expandedJob.set(null);
    return;
  }
  expandedJob.set(jobId);
  if (jobLogs()[jobId] !== undefined) return;
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
  jobLogBusy.set(true);
  void daemon
    .jobOutput(id, jobId)
    .then((answer) => {
      jobLogs.set({ ...jobLogs(), [jobId]: answer.output ?? "" });
    })
    .catch((error: unknown) => reportFailure("pi.jobOutput", error))
    .finally(() => jobLogBusy.set(false));
}

/** The background work the thread on screen is running now, newest first: the
 * jobs still doing something. A settled job is history, not work in progress, so
 * it does not appear in the header's background-tasks control — see
 * `liveBackgroundJobs`. */
export function backgroundJobsFor(loading: boolean): ReturnType<typeof projectedJobs> {
  const id = activeThreadId();
  return id === null || loading ? [] : liveBackgroundJobs(projectedJobs(id));
}

/** Answers a background job that is waiting on stdin. The job keeps running
 * after the write, so it stays in the list until the agent says it ended. */
export function sendJobInput(jobId: string, input: string, close = false): void {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
  void daemon
    .jobInput(id, jobId, input, close)
    .catch((error: unknown) => reportFailure("pi.jobInput", error));
}

/** Stops one background job. The list follows the agent, so this only asks. */
export function killBackgroundJob(jobId: string): void {
  const id = activeThreadId();
  const daemon = commandsForThread(id);
  if (id === null || daemon === null) return;
  void daemon
    .killJob(id, jobId)
    .catch((error: unknown) => reportFailure("pi.killJob", error));
}
