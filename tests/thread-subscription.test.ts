import { expect, test } from "nsh/test";
import { ThreadSubscription } from "../src/threadSubscription";
import type { SubscriptionClient } from "../src/threadSubscription";

/** A fake daemon's subscription surface: every call is recorded, and every
 * subscribe waits for the test to answer it, so replacement can be observed while
 * an open is still in flight. */
function client(name: string, calls: string[]) {
  const answers: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const surface: SubscriptionClient = {
    subscribe(id) {
      calls.push(`${name}:subscribe:${id}`);
      return new Promise<void>((resolve, reject) => answers.push({ resolve, reject }));
    },
    unsubscribe(id) {
      calls.push(`${name}:unsubscribe:${id}`);
    },
  };
  return { surface, answers };
}

const SCOPE = { kind: "thread" as const, threadId: "t-1" };

test("opening elsewhere ends the old subscription, wherever it lives", () => {
  const calls: string[] = [];
  const first = client("first", calls);
  const second = client("second", calls);
  const subscription = new ThreadSubscription("s-thread");

  void subscription.open(first.surface, SCOPE);
  expect(subscription.heldBy(first.surface)).toBe(true);

  /* The first thread's row is not part of this decision: a thread that was just
   * created has no row yet, and one deleted in another window has none any more. */
  void subscription.open(second.surface, SCOPE);
  expect(calls).toEqual([
    "first:subscribe:s-thread",
    "first:unsubscribe:s-thread",
    "second:subscribe:s-thread",
  ]);
  expect(subscription.heldBy(first.surface)).toBe(false);
  expect(subscription.heldBy(second.surface)).toBe(true);
});

test("reopening on the same client replaces the subscription instead of colliding", async () => {
  const calls: string[] = [];
  const only = client("only", calls);
  const subscription = new ThreadSubscription("s-thread");

  const opening = subscription.open(only.surface, SCOPE);
  only.answers[0].resolve();
  await opening;
  const again = subscription.open(only.surface, SCOPE);
  only.answers[1].resolve();
  await again;

  expect(calls).toEqual([
    "only:subscribe:s-thread",
    "only:unsubscribe:s-thread",
    "only:subscribe:s-thread",
  ]);
});

test("a refusal from an open that was replaced says nothing about the current one", async () => {
  const calls: string[] = [];
  const first = client("first", calls);
  const second = client("second", calls);
  const subscription = new ThreadSubscription("s-thread");

  const abandoned = subscription.open(first.surface, SCOPE);
  const current = subscription.open(second.surface, SCOPE);
  first.answers[0].reject(new Error("subscription s-thread is already open"));

  /* The replaced open ends quietly: the window is reading the second thread, and
   * a banner about the first would be its failure. */
  await expect(abandoned).resolves.toBe(undefined);
  expect(subscription.heldBy(second.surface)).toBe(true);

  second.answers[0].resolve();
  await current;
});

test("the current open's refusal is reported, and leaves nothing subscribed", async () => {
  const calls: string[] = [];
  const failing = client("failing", calls);
  const next = client("next", calls);
  const subscription = new ThreadSubscription("s-thread");

  const opening = subscription.open(failing.surface, SCOPE);
  failing.answers[0].reject(new Error("the daemon is not connected"));
  await expect(opening).rejects.toThrow("the daemon is not connected");
  expect(subscription.ownerClient()).toBe(null);

  /* Nothing is left to close, so the next open goes straight through. */
  const retry = subscription.open(next.surface, SCOPE);
  next.answers[0].resolve();
  await retry;
  expect(calls).toEqual([
    "failing:subscribe:s-thread",
    "next:subscribe:s-thread",
  ]);
});

test("closing once ends the subscription once, and a later open starts clean", () => {
  const calls: string[] = [];
  const only = client("only", calls);
  const subscription = new ThreadSubscription("s-thread");

  void subscription.open(only.surface, SCOPE);
  subscription.close();
  subscription.close();
  expect(calls).toEqual([
    "only:subscribe:s-thread",
    "only:unsubscribe:s-thread",
  ]);
  expect(subscription.ownerClient()).toBe(null);

  void subscription.open(only.surface, SCOPE);
  expect(calls).toEqual([
    "only:subscribe:s-thread",
    "only:unsubscribe:s-thread",
    "only:subscribe:s-thread",
  ]);
});
