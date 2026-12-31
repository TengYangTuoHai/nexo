/**
 * State coordinator for `SendFlight`: tracks a single in-flight message send
 * from the composer's text box to its user bubble in the transcript.
 *
 * Lifecycle for a normal send:
 * 1. `prepare(...)` runs when the local echo enters `submissionEchoes`, hiding
 *    the echo bubble (`opacity: 0`) so it lays out and reports its frame while
 *    the composer still holds the draft waiting on daemon admission.
 * 2. `alias(token, messageId, threadId)` runs on admission so the durable server
 *    row inherits the hidden/target ownership without flashing or aborting when
 *    the temporary local echo row unmounts.
 * 3. `launch(token, from)` runs in the exact turn `draft` clears, starting the
 *    native spring flight from `from` to the measured bubble and arming the
 *    safety timers (`450ms` find, `2000ms` cap).
 * 4. `land(id)` runs on spring settlement (or timeout / thread switch), removing
 *    the overlay and revealing the real bubble in the same synchronous turn.
 */

import { batch, signal, untracked } from "nsh";
import { motionAllowed } from "./motion";
import {
  isValidFlightRect,
  SEND_FLIGHT_CAP_MS,
  SEND_FLIGHT_FIND_MS,
  sendFlightEligible,
  sendFlightRectEqual,
} from "./sendFlightMotion";
import type { FlightCorners, FlightRect } from "./sendFlightMotion";

export type SendFlightPhase = "preparing" | "flying";

export interface SendFlightState {
  readonly id: number;
  readonly token: string;
  readonly phase: SendFlightPhase;
  readonly text: string;
  readonly threadId: string | null;
  readonly from: FlightRect;
  readonly keys: readonly string[];
  readonly excludeKeys: readonly string[] | null;
  readonly target: FlightRect | null;
  readonly corners: FlightCorners | null;
  readonly launchedAt: number | null;
}

export interface SendFlightTarget {
  readonly owner: string;
  readonly rect: FlightRect;
  readonly corners: FlightCorners | null;
}

export interface SendFlightPrepareOptions {
  token: string;
  text: string;
  from: FlightRect;
  threadId: string | null;
  key?: string;
  excludeKeys?: readonly string[];
}

export interface ComposerOriginProvider {
  getRect(): FlightRect | null;
  measureNow(): Promise<FlightRect | null>;
}

export interface SendFlightController {
  /** Reactive snapshot of the current flight (preparing or flying), or `null`.
   * Reads flight identity/phase/keys only — target updates live in `target()`
   * so reporting a bubble rect never re-runs row hiding or overlay mounting. */
  current(): SendFlightState | null;
  /** Reactive snapshot of the claimed bubble's measured rect and corners. */
  target(): SendFlightTarget | null;
  /** Begins hiding `key` (or claiming a matching new row) while waiting for the
   * composer to clear on admission. Returns the flight id, or `null` if ineligible. */
  prepare(options: SendFlightPrepareOptions): number | null;
  /** Promotes a flight when the daemon assigns a durable `messageId` (and
   * optionally creates a new `threadId`), so replacing the echo row preserves
   * both opacity hiding and target tracking seamlessly. */
  alias(token: string, messageId: string, threadId?: string | null): void;
  /** Starts the visible flight from `from` in the frame the composer clears. */
  launch(token: string, from?: FlightRect | null): boolean;
  /** Prepares and launches immediately in one batch (for tests or immediate clears). */
  startDirect(options: SendFlightPrepareOptions & { key: string }): number | null;
  /** Claims an unclaimed flight (e.g. a daemon-assigned steer row) if `key` is
   * new and its text matches the flight's text. */
  claim(key: string, text: string): boolean;
  /** Whether the user bubble for `key` should stay transparent (`opacity: 0`).
   * Pass `text` so a brand-new server message arriving over WebSocket a beat
   * before the RPC `accepted` callback aliases its id is hidden from frame 0. */
  hides(key: string, text?: string): boolean;
  /** Reports the latest surface-space frame of the claimed user bubble. */
  reportTarget(key: string, frame: FlightRect, corners?: FlightCorners): void;
  /** Called when a user bubble unmounts. Drops `key` if another aliased key
   * owns the flight; lands the flight if it was the last owned key. */
  vanished(key: string): void;
  /** Cancels a prepared or flying flight owned by `token` (e.g. RPC failed). */
  cancelByToken(token: string): void;
  /** Lands any flight that does not belong to `nextThreadId`. */
  landForThreadSwitch(nextThreadId: string | null): void;
  /** Lands the current flight (or only `id` if supplied), revealing its bubble. */
  land(id?: number): void;
  /** Bumped when the transcript scrolls while a flight is active so hidden
   * bubbles re-measure their `pagePosition`. */
  measureTick(): number;
  requestTargetMeasure(): void;
}

export function createSendFlight(
  options: {
    allowed?: () => boolean;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
  } = {},
): SendFlightController {
  const allowed = options.allowed ?? motionAllowed;
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));

  const state = signal<Omit<SendFlightState, "target" | "corners"> | null>(null);
  const targetState = signal<SendFlightTarget | null>(null);
  const measureTick = signal(0);
  let seq = 0;
  let findTimer: ReturnType<typeof setTimeout> | undefined;
  let capTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = () => {
    if (findTimer !== undefined) {
      clearTimer(findTimer);
      findTimer = undefined;
    }
    if (capTimer !== undefined) {
      clearTimer(capTimer);
      capTimer = undefined;
    }
  };

  const land = (id?: number) => {
    const current = state();
    if (current === null) return;
    if (id !== undefined && current.id !== id) return;
    clearTimers();
    batch(() => {
      state.set(null);
      targetState.set(null);
    });
  };

  const armTimers = (id: number) => {
    clearTimers();
    findTimer = setTimer(() => {
      findTimer = undefined;
      const current = state();
      if (current !== null && current.id === id && targetState() === null) {
        land(id);
      }
    }, SEND_FLIGHT_FIND_MS);
    capTimer = setTimer(() => {
      capTimer = undefined;
      land(id);
    }, SEND_FLIGHT_CAP_MS);
  };

  const prepare = (opts: SendFlightPrepareOptions): number | null => {
    if (!allowed() || !sendFlightEligible(opts.text) || !isValidFlightRect(opts.from)) {
      land();
      return null;
    }
    clearTimers();
    seq += 1;
    const id = seq;
    batch(() => {
      targetState.set(null);
      state.set({
        id,
        token: opts.token,
        phase: "preparing",
        text: opts.text,
        threadId: opts.threadId,
        from: opts.from,
        keys: opts.key !== undefined ? [opts.key] : [],
        excludeKeys: opts.excludeKeys ?? null,
        launchedAt: null,
      });
    });
    return id;
  };

  const launch = (token: string, from?: FlightRect | null): boolean => {
    const current = state();
    if (current === null || current.token !== token || current.phase !== "preparing") {
      return false;
    }
    const nextFrom = isValidFlightRect(from) ? from : current.from;
    state.set({
      ...current,
      phase: "flying",
      from: nextFrom,
      launchedAt: now(),
    });
    armTimers(current.id);
    return true;
  };

  return {
    current() {
      const current = state();
      if (current === null) return null;
      const tgt = untracked(targetState);
      return {
        ...current,
        target: tgt?.rect ?? null,
        corners: tgt?.corners ?? null,
      };
    },
    target() {
      return targetState();
    },
    prepare,
    alias(token, messageId, threadId) {
      const current = state();
      if (current === null || current.token !== token) return;
      const keys = current.keys.includes(messageId)
        ? current.keys
        : [...current.keys, messageId];
      const nextThread = threadId !== undefined ? threadId : current.threadId;
      if (keys === current.keys && nextThread === current.threadId) return;
      state.set({ ...current, keys, threadId: nextThread });
    },
    launch,
    startDirect(opts) {
      let id: number | null = null;
      batch(() => {
        id = prepare(opts);
        if (id !== null) launch(opts.token, opts.from);
      });
      return id;
    },
    claim(key, text) {
      const current = state();
      if (current === null || current.keys.length > 0 || current.text !== text) return false;
      if (current.excludeKeys !== null && current.excludeKeys.includes(key)) return false;
      state.set({ ...current, keys: [key] });
      return true;
    },
    hides(key, text) {
      const current = state();
      if (current === null) return false;
      if (current.keys.includes(key)) return true;
      return (
        text !== undefined &&
        current.text === text &&
        current.excludeKeys !== null &&
        !current.excludeKeys.includes(key)
      );
    },
    reportTarget(key, frame, corners) {
      const current = untracked(state);
      if (current === null || !isValidFlightRect(frame)) return;
      const owned =
        current.keys.includes(key) ||
        (current.excludeKeys !== null && !current.excludeKeys.includes(key));
      if (!owned) return;
      const prev = untracked(targetState);
      /* Once a durable server row has reported its frame, ignore reports from
       * the temporary local echo row so the two can never alternate frames. */
      if (
        prev !== null &&
        key.startsWith("local-submission:") &&
        !prev.owner.startsWith("local-submission:")
      ) {
        return;
      }
      const sameRect = sendFlightRectEqual(prev?.rect ?? null, frame);
      const nextCorners = corners ?? prev?.corners ?? null;
      const sameCorners =
        prev !== null &&
        prev.corners?.topRight === nextCorners?.topRight &&
        prev.corners?.bottomRight === nextCorners?.bottomRight;
      if (prev !== null && prev.owner === key && sameRect && sameCorners) return;
      targetState.set({
        owner: key,
        rect: frame,
        corners: nextCorners,
      });
    },
    vanished(key) {
      const current = state();
      if (current === null || current.phase !== "flying" || !current.keys.includes(key)) return;
      if (current.keys.length > 1) {
        state.set({ ...current, keys: current.keys.filter((entry) => entry !== key) });
        return;
      }
      land(current.id);
    },
    cancelByToken(token) {
      const current = state();
      if (current !== null && current.token === token) land(current.id);
    },
    landForThreadSwitch(nextThreadId) {
      const current = state();
      if (current !== null && current.threadId !== nextThreadId) land(current.id);
    },
    land,
    measureTick() {
      return measureTick();
    },
    requestTargetMeasure() {
      if (state() !== null) measureTick.update((tick) => tick + 1);
    },
  };
}

/** The app's shared send-flight instance. */
export const sendFlight = createSendFlight();

/** Active composer input origin provider: kept outside reactive signals so
 * layout updates in `<Composer>` never cause re-renders. */
let activeComposerOrigin: ComposerOriginProvider | null = null;

export function registerComposerOrigin(provider: ComposerOriginProvider): () => void {
  activeComposerOrigin = provider;
  return () => {
    if (activeComposerOrigin === provider) activeComposerOrigin = null;
  };
}

/** Synchronous cached rect of the composer's text box in surface coordinates. */
export function composerOriginSnapshot(): FlightRect | null {
  return activeComposerOrigin?.getRect() ?? null;
}

/** Returns the cached composer text-box rect, or measures it once if cold. */
export async function captureComposerOrigin(): Promise<FlightRect | null> {
  const provider = activeComposerOrigin;
  if (provider === null) return null;
  const cached = provider.getRect();
  if (isValidFlightRect(cached)) return cached;
  const fresh = await provider.measureNow().catch(() => null);
  return isValidFlightRect(fresh) ? fresh : null;
}
