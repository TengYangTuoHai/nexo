/**
 * The connection layer over a fake socket: no daemon, no network.
 *
 * `nsh test`'s headless VM is not allowed to open a real socket, so the review's
 * "deterministic UI tests with an injectable transport" is what this file is for.
 * It checks the three things the projection layer depends on and that a real-socket
 * test can only check by waiting: a snapshot arrives whole, a refused resume is
 * answered by asking again, and a request that never gets an answer is reported as
 * an unknown outcome rather than a failed one.
 */
import { describe, expect, test } from "nsh/test";
import { DaemonClient } from "./src/daemonClient";
import type { ClientFrame, ServerFrame, Snapshot } from "./src/protocol";
import { PROTOCOL_FIXTURES } from "./src/protocolFixtures";

/** One end of a socket the test drives by hand. */
class FakeSocket {
  /** Frames the client has sent, in order. */
  readonly sent: ClientFrame[] = [];
  private queue: string[] = [];
  private waiting: ((value: string | null) => void)[] = [];
  private failed: Error | null = null;
  closed = false;

  write(data: string): Promise<void> {
    if (this.closed) return Promise.reject(new Error("ERR_SOCKET_CLOSED"));
    this.sent.push(JSON.parse(data) as ClientFrame);
    return Promise.resolve();
  }

  read(): Promise<string | null> {
    if (this.failed) return Promise.reject(this.failed);
    const next = this.queue.shift();
    if (next !== undefined) return Promise.resolve(next);
    if (this.closed) return Promise.resolve(null);
    return new Promise<string | null>((resolve) => this.waiting.push(resolve));
  }

  close(): Promise<void> {
    this.closed = true;
    this.answer();
    return Promise.resolve();
  }

  get closeCode(): number | null {
    return this.closed ? 1006 : null;
  }

  get closeReason(): string | null {
    return this.closed ? "fake socket ended" : null;
  }

  dispose(): void {
    this.closed = true;
  }

  /** Queues one server frame, delivering it if a read is already waiting. */
  give(frame: ServerFrame | Record<string, unknown>): void {
    this.queue.push(JSON.stringify(frame));
    this.answer();
  }

  /** Ends the socket the way a dead daemon does: no close frame, a failed read. */
  fail(why: string): void {
    this.failed = new Error(why);
    this.answer();
  }

  private answer(): void {
    const waiting = this.waiting.shift();
    if (!waiting) return;
    if (this.failed) waiting(null);
    else if (this.closed) waiting(null);
    else waiting(this.queue.shift() ?? null);
  }
}

const welcome = PROTOCOL_FIXTURES["welcome"] as Record<string, unknown>;
const shellSnapshot = (PROTOCOL_FIXTURES["frame-snapshot-shell"] as { snapshot: Snapshot }).snapshot;
const threadSnapshot = (PROTOCOL_FIXTURES["frame-snapshot-thread"] as { snapshot: Snapshot }).snapshot;

/** A client wired to a socket the test holds, already past the handshake. */
async function connected(
  options: Partial<Parameters<typeof makeClient>[0]> = {},
): Promise<{ client: DaemonClient; socket: FakeSocket }> {
  const made = makeClient(options);
  const client = made.client;
  const opened = client.start();
  await flush();
  made.socket.give({ kind: "welcome", welcome });
  await opened;
  return { client, socket: made.socket };
}

function makeClient(options: Record<string, unknown> = {}): {
  client: DaemonClient;
  socket: FakeSocket;
} {
  const socket = new FakeSocket();
  const client = new DaemonClient({
    ticket: async () => ({ endpoint: "127.0.0.1:1", ticket: "t" }),
    open: async () => socket as never,
    ...options,
  });
  return { client, socket };
}

/** Lets the client's read loop take whatever is queued. */
async function flush(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("the connection layer over an injected transport", () => {
  test("a snapshot reaches the caller whole, not as invented events", async () => {
    const seen: Snapshot[] = [];
    const events: unknown[] = [];
    const { client, socket } = await connected({
      onSnapshot: (snapshot: Snapshot) => seen.push(snapshot),
      onEvent: (event: unknown) => events.push(event),
    });

    const subscribed = client.subscribe("s-shell", { kind: "shell", projectId: null });
    await flush();
    /* A thread subscription's answer carries the transcript, queue and runtime.
     * The fixture names its own subscription; a frame for a subscription the
     * client does not have is dropped, so the id has to match. */
    const snapshot = { ...threadSnapshot, subscriptionId: "s-shell" };
    socket.give({ kind: "snapshot", snapshot });
    socket.give({
      kind: "synchronized",
      synchronized: { subscriptionId: "s-shell", throughSeq: 12, storeId: "store-7f3a2c" },
    });
    await subscribed;

    expect(seen.length).toBe(1);
    /* The transcript, queue and runtime arrive for the caller to interpret; the
     * client must not re-label them as log events it never saw. */
    expect(seen[0].transcript?.messages.map((message) => message.id)).toEqual(["m-1", "m-2"]);
    expect(seen[0].transcript?.calls.map((call) => call.id)).toEqual(["toolu_01AbCdEf"]);
    expect(seen[0].queue?.steering.length).toBe(1);
    expect(seen[0].runtime?.state).toBe("running");
    expect(events.length).toBe(0);
    await client.stop();
  });

  test("a refused resume asks for a snapshot again instead of hanging", async () => {
    const resyncs: string[] = [];
    const { client, socket } = await connected({
      onResync: (_id: string, reason: string) => resyncs.push(reason),
    });

    const subscribed = client.subscribe("s-thread", { kind: "thread", threadId: "t-1" });
    await flush();
    socket.give({
      kind: "resyncRequired",
      resyncRequired: {
        subscriptionId: "s-thread",
        reason: "gapTooWide",
        oldestSeq: 1,
        newestSeq: 400,
        storeId: "store-7f3a2c",
      },
    });
    await flush();

    /* The daemon dropped the subscription, so the only way `subscribe` can still
     * finish is for the client to ask again with no cursor. */
    const asks = socket.sent.filter((frame) => frame.kind === "subscribe");
    expect(asks.length).toBe(2);
    expect(resyncs).toEqual(["gapTooWide"]);
    const retry = asks[1] as { subscribe: { cursor: number | null } };
    expect(retry.subscribe.cursor).toBeNull();

    socket.give({ kind: "snapshot", snapshot: shellSnapshot });
    socket.give({
      kind: "synchronized",
      synchronized: { subscriptionId: "s-thread", throughSeq: 12, storeId: "store-7f3a2c" },
    });
    await subscribed;
    await client.stop();
  });

  test("a second refusal fails the subscription instead of retrying forever", async () => {
    const { client, socket } = await connected();
    let failure = "";
    void client
      .subscribe("s-shell", { kind: "shell", projectId: null })
      .catch((error: unknown) => {
        failure = error instanceof Error ? error.message : String(error);
      });
    await flush();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      socket.give({
        kind: "resyncRequired",
        resyncRequired: {
          subscriptionId: "s-shell",
          reason: "storeReplaced",
          oldestSeq: 1,
          newestSeq: 1,
          storeId: "other-store",
        },
      });
      await flush();
    }
    expect(failure).toContain("refused this subscription");
    const asks = socket.sent.filter((frame) => frame.kind === "subscribe");
    expect(asks.length).toBe(3);
    await client.stop();
  });

  test("a request with no answer is an unknown outcome, not a silent hang", async () => {
    const { client, socket } = await connected({ requestTimeoutMs: 20 });
    const answer = client.request("pi.send", { threadId: "t-1", message: "hello" });
    await flush();
    const asked = socket.sent.find((frame) => frame.kind === "request");
    expect(asked).toBeTruthy();

    let message = "";
    await answer.catch((error: unknown) => {
      message = error instanceof Error ? error.message : String(error);
    });
    expect(message).toContain("no answer to pi.send");

    /* An answer that comes after the timeout must not be mistaken for a second
     * reply to anything else. */
    const commandId = (asked as { request: { commandId: string } }).request.commandId;
    socket.give({
      kind: "response",
      response: { commandId, ok: true, data: { accepted: true }, error: null },
    });
    await flush();
    await client.stop();
  });

  test("frames must leave in the order they were asked for", async () => {
    const { client, socket } = await connected();
    /* Nobody answers this one: `stop` rejects it, which is the point of the next
     * case, so here it only has to not escape as an unhandled rejection. */
    void client
      .request("threads.create", { title: "first" })
      .catch(() => undefined);
    void client
      .subscribe("s-shell", { kind: "shell", projectId: null })
      .catch(() => undefined);
    await flush();
    const order = socket.sent.map((frame) => frame.kind);
    expect(order).toEqual(["hello", "request", "subscribe"]);
    await client.stop();
  });
});
