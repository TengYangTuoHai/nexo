/**
 * Shared wall-clock ticker and relative timestamp formatting for thread timing.
 *
 * Pure leaf over `daemonProjection` and `threads`: ticks once per second while
 * any thread is working or in its exit grace, and every 30 seconds while idle.
 */

import { computed, effect, signal } from "nsh";
import {
  isThreadWorking,
  projectedMessages,
  projectedShell,
  projectedStreaming,
  projectedThreadIds,
} from "../daemonProjection";
import { activeThreadId } from "../threads";
import type { ThreadShell } from "../threads";
import { collectThreadSubagents, isSubagentRunning } from "../timeline";

/** Ticks so the working-exit grace and the row timestamps stay current. */
export const now = signal(Date.now());

/** Every thread's row, for the workspace choices that span threads. */
export function allShells(): ThreadShell[] {
  const shells: ThreadShell[] = [];
  for (const id of projectedThreadIds()) {
    const shell = projectedShell(id);
    if (shell !== null) shells.push(shell);
  }
  return shells;
}

/** Whether any thread is actively working, in its working-exit grace, or has a
 * running background subagent in the active conversation. */
export const hasLiveTiming = computed(() => {
  const at = now();
  if (allShells().some((shell) => isThreadWorking(shell, at))) return true;
  const threadId = activeThreadId();
  if (threadId === null) return false;
  const subagents = collectThreadSubagents(projectedMessages(threadId), projectedStreaming(threadId));
  return subagents.some(isSubagentRunning);
});

/** Ticks `now` every second while any thread is working or in exit grace, and
 * every 30 seconds while idle so relative timestamps stay current without waking
 * the UI once per second. */
export function startClockTicker(): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let wasLive = false;
  const clear = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
  effect(() => {
    if (stopped) return;
    const live = hasLiveTiming();
    if (live && !wasLive) {
      queueMicrotask(() => {
        if (!stopped) now.set(Date.now());
      });
    }
    wasLive = live;
    clear();
    timer = setInterval(() => {
      now.set(Date.now());
    }, live ? 1000 : 30_000);
    return clear;
  });
  return () => {
    stopped = true;
    clear();
  };
}

export function relativeTime(atMs: number): string {
  const minutes = Math.max(0, Math.round((now() - atMs) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}
