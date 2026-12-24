/**
 * The window's toast notifications: one store shared by the desktop shell and the
 * phone shell, behind `AppNotifications` in `src/notifications.tsx`.
 *
 * `nsh/base` owns the ordering, enter/exit lifecycle, timeouts and stacking.
 * The app keeps each toast's words, tone and callbacks here, keyed by the id the
 * manager is given: the manager's values remain JSON data.
 */

import { signal } from "nsh";
import { ToastManager } from "nsh/base";
import type { ToastEntry } from "nsh/base";
import { MOTION, duration } from "./motion";

/** What a toast is about; the icon and colour follow it. */
export type ToastKind = "error" | "warning" | "info" | "success";

/** One action on a toast, kept in app state rather than the manager's JSON value. */
export type ToastAction = {
  label: string;
  onPress: () => void;
  testID?: string;
};

export type ToastContent = {
  /** Stable identity: showing one with the same id replaces it as the newest toast. */
  id?: string;
  kind: ToastKind;
  title?: string;
  message: string;
  actions?: ToastAction[];
  /** Present time in milliseconds; `null` keeps it until dismissed or replaced. */
  timeout?: number | null;
  /** Accessibility/test identity when the manager's id is not the one a reader expects. */
  testID?: string;
  /** Called when the person explicitly dismisses the toast (close button, swipe, or Escape). */
  onDismiss?: () => void;
};

/** How many toasts the stack shows at once; older ones wait behind them. */
const LIMIT = 3;
/** How often the manager checks timeouts while any toast is mounted. */
const TICK = 50;
/** A notification dismissed by itself leaves time to read it. State-driven
 * failures pass `timeout: null` and stay until that state clears. */
const TIMEOUT: Record<ToastKind, number> = { error: 8000, warning: 8000, info: 5000, success: 5000 };

/** The same tempo the stack and its manager share, through reduced-motion. */
export function toastMotion() {
  return { duration: duration(MOTION.base), exitDuration: duration(MOTION.fast) };
}

const manager = new ToastManager(toastMotion());

/** The toasts the stack draws, oldest first. */
export const toastEntries = signal<ToastEntry[]>([]);
/** What each mounted toast says, by id. */
export const toastContents = signal<Record<string, ToastContent>>({});
/** Whether the pointer or a finger is holding the stack open; sources stay paused. */
export const toastExpanded = signal(false);

let counter = 0;
let ticker: ReturnType<typeof setInterval> | undefined;

function sync(): void {
  toastEntries.set(manager.visible(LIMIT));
}

function tick(): void {
  const advanced = manager.advance(toastExpanded());
  if (advanced.removed.length > 0) {
    const gone = new Set(advanced.removed.map((entry) => entry.id));
    toastContents.update((contents) => {
      const next = { ...contents };
      for (const id of gone) delete next[id];
      return next;
    });
  }
  if (advanced.changed) sync();
  if (manager.isEmpty()) stopToastClock();
}

export function startToastClock(): void {
  ticker ??= setInterval(tick, TICK);
}

export function stopToastClock(): void {
  if (ticker === undefined) return;
  clearInterval(ticker);
  ticker = undefined;
}

/** Shows `content` as the newest toast and returns its id. */
export function showToast(content: ToastContent): string {
  const id = content.id ?? `toast-${++counter}`;
  const timeout = content.timeout === undefined ? TIMEOUT[content.kind] : content.timeout;
  toastContents.update((contents) => ({ ...contents, [id]: content }));
  manager.push(id, id, { timeout });
  startToastClock();
  sync();
  return id;
}

/** Replaces what a mounted toast says without restarting its enter transition
 * or timeout. False when it is not mounted as a live toast. */
export function updateToast(id: string, content: ToastContent): boolean {
  const live = manager.entries().some((entry) => entry.id === id && entry.status !== "ending");
  if (!live) return false;
  toastContents.update((contents) => ({ ...contents, [id]: content }));
  return true;
}

/** Whether `id` is a live (not ending) toast. */
export function isToastActive(id: string): boolean {
  return manager.entries().some((entry) => entry.id === id && entry.status !== "ending");
}

/** Starts the exit transition of one toast, or of every toast without an id. */
export function dismissToast(id?: string): void {
  if (id === undefined) manager.dismissAll();
  else manager.dismiss(id);
  sync();
  if (!manager.isEmpty()) startToastClock();
}

/** Dismisses one toast in response to user input (close, swipe, Escape) and notifies its owner. */
export function userDismissToast(id: string): void {
  const onDismiss = toastContents()[id]?.onDismiss;
  dismissToast(id);
  onDismiss?.();
}
