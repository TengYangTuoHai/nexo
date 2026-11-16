/** The window's one thread subscription.
 *
 * A daemon client keys subscriptions by id, and `s-thread` names the slot the
 * thread on screen occupies: subscribing it twice is refused. The thread to
 * *unsubscribe* therefore cannot be found by its row. A thread created a moment ago
 * is subscribed before its shell row exists, and a row that another window deleted
 * is gone while this window's subscription is still there. The owner is remembered
 * when the subscription opens, and only the subscription itself says when it ends.
 *
 * The generation is how a refusal from an open that has already been replaced is
 * told from the current one's: switching threads unsubscribes the old subscription,
 * whose pending promise rejects as cancelled, and that is not an error about the
 * thread now on screen.
 */

import type { Scope } from "./protocol";

/** What the subscription needs from a daemon's command surface. */
export type SubscriptionClient = {
  subscribe(id: string, scope: Scope): Promise<void>;
  unsubscribe(id: string): void;
};

export class ThreadSubscription {
  private readonly id: string;
  private owner: SubscriptionClient | null = null;
  private generation = 0;

  constructor(id: string) {
    this.id = id;
  }

  /** The client that holds it now, when one does. */
  ownerClient(): SubscriptionClient | null {
    return this.owner;
  }

  heldBy(client: SubscriptionClient): boolean {
    return this.owner === client;
  }

  /** Ends the subscription wherever it is, including one of a client this window
   * has since stopped using. Doing nothing when there is none is the point: callers
   * close before opening instead of looking for what to close. */
  close(): void {
    this.generation += 1;
    const owner = this.owner;
    this.owner = null;
    owner?.unsubscribe(this.id);
  }

  /** Opens on `client`, replacing whatever was there. Rejects with the client's
   * own refusal when this open is still the current one; a refusal from an open
   * this class has already replaced is dropped, since it says nothing about what
   * the window is reading now. */
  open(client: SubscriptionClient, scope: Scope): Promise<void> {
    this.close();
    const generation = this.generation;
    this.owner = client;
    return client.subscribe(this.id, scope).catch((error: unknown) => {
      if (generation !== this.generation) return;
      this.owner = null;
      throw error;
    });
  }
}
