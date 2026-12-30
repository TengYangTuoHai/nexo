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
import { DaemonClient, DaemonOutcomeUnknown } from "../src/daemonClient";
import {
  EnvironmentConnectError,
  environmentReconnectDelayMs,
  isRetryableEnvironmentError,
} from "../src/environments";
import type { ClientFrame, JsonValue, ServerFrame, Snapshot, Welcome } from "../src/protocol";
import { PROTOCOL_FIXTURES } from "../src/protocolFixtures";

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
    this.answer();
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

/** A socket whose next write hangs, the way a wedged WebSocket client write
 * promise hangs while its socket's ping/pong keeps moving. */
class StallingSocket extends FakeSocket {
  stall = false;
  held: { reject: (error: Error) => void } | null = null;

  override write(data: string): Promise<void> {
    if (!this.stall) return super.write(data);
    this.stall = false;
    return new Promise<void>((_resolve, reject) => {
      this.held = { reject };
    });
  }
}

const baseWelcome = PROTOCOL_FIXTURES["welcome"] as Welcome;
const welcome = { ...baseWelcome, capabilities: [...baseWelcome.capabilities, "submissionProgress"] };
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

/** Polls a short-lived condition so a real timer has its chance without a fixed
 * sleep long enough to hide a race. */
async function waitUntil(ready: () => boolean, limitMs = 500): Promise<boolean> {
  const until = Date.now() + limitMs;
  while (Date.now() < until) {
    if (ready()) return true;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  return ready();
}

describe("the connection layer over an injected transport", () => {
  test("an older daemon stays connected when the terminal is unavailable", async () => {
    const { client, socket } = await connected();
    expect(client.supports("terminal")).toBe(false);
    await expect(client.request("terminal.list", { threadId: "t1" })).rejects.toThrow("needs an update");
    expect(socket.sent.filter((frame) => frame.kind === "request")).toEqual([]);
    expect(client.connectionState).toBe("live");
    await client.stop();
  });

  test("an older daemon is not asked for an agent's catalog without a thread", async () => {
    const { client, socket } = await connected();
    expect(client.supports("agentCatalog")).toBe(false);
    const payloads: Array<Record<string, JsonValue>> = [
      { agent: "pi", workspace: "/work/app" },
      { agent: "dsh", cacheOnly: true },
    ];
    for (const payload of payloads) {
      const error = await client.request("pi.availableModels", payload)
        .then(() => { throw new Error("the request was answered"); }, (error: unknown) => error as Error);
      expect(error.message).toContain("needs an update to list an agent's models");
    }
    expect(socket.sent.filter((frame) => frame.kind === "request")).toEqual([]);
    expect(client.connectionState).toBe("live");
    /* A thread's own catalog is the shape this daemon does answer. */
    const answer = client.request("pi.availableModels", { threadId: "t1" });
    await flush();
    const action = lastRequest(socket, "pi.availableModels");
    socket.give({ kind: "response", response: { requestId: action.requestId, commandId: action.commandId,
      ok: true, data: { threadId: "t1", data: { models: [] } }, error: null } });
    expect((await answer).ok).toBe(true);
    await client.stop();
  });

  test("an older daemon is not sent a directory browsing method it cannot decode", async () => {
    const { client, socket } = await connected();
    let message = "";
    await client.request("projects.browse", { path: "~" }).catch((error: unknown) => {
      message = error instanceof Error ? error.message : String(error);
    });
    expect(message).toContain("needs an update");
    expect(socket.sent.filter((frame) => frame.kind === "request").length).toBe(0);
    expect(client.connectionState).toBe("live");
    await client.stop();
  });
  test("an older daemon is not sent the repository identity method", async () => {
    const { client, socket } = await connected();
    let message = "";
    await client.request("projects.repository", { projectId: "p" }).catch((error: unknown) => {
      message = error instanceof Error ? error.message : String(error);
    });
    expect(message).toContain("does not report repository identity");
    expect(socket.sent.filter((frame) => frame.kind === "request").length).toBe(0);
    expect(client.connectionState).toBe("live");
    await client.stop();
  });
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
    const snapshot = { ...threadSnapshot, subscriptionId: lastSubscription(socket) };
    socket.give({ kind: "snapshot", snapshot });
    socket.give({
      kind: "synchronized",
      synchronized: { subscriptionId: lastSubscription(socket), throughSeq: 12, storeId: "store-7f3a2c" },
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
        subscriptionId: lastSubscription(socket),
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

    socket.give({ kind: "snapshot", snapshot: { ...shellSnapshot, subscriptionId: lastSubscription(socket) } });
    socket.give({
      kind: "synchronized",
      synchronized: { subscriptionId: lastSubscription(socket), throughSeq: 12, storeId: "store-7f3a2c" },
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
          subscriptionId: lastSubscription(socket),
          reason: "storeReplaced",
          oldestSeq: 1,
          newestSeq: 1,
          storeId: "store-7f3a2c",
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
      response: { requestId: (asked as { request: { requestId: string } }).request.requestId, commandId, ok: true, data: { accepted: true }, error: null },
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

describe("durable submission admission", () => {
  test("accepted matches both attempt identities once and never resolves the request", async () => {
    const { client, socket } = await connected();
    const admissions: string[] = [];
    let resolved = false;
    const result = client.request("threads.submit", { text: "hello" }, {
      onAccepted: accepted => { admissions.push(accepted.threadId); },
    }).then(answer => { resolved = true; return answer; });
    await flush();
    const action = lastRequest(socket, "threads.submit");
    const accepted = { requestId: action.requestId, commandId: action.commandId, threadId: "t-new", runId: "run", messageId: "message" };
    socket.give({ kind: "accepted", accepted: { ...accepted, commandId: "another-command" } });
    socket.give({ kind: "accepted", accepted: { ...accepted, requestId: "old-attempt" } });
    await flush();
    expect(admissions).toEqual([]);
    socket.give({ kind: "accepted", accepted });
    socket.give({ kind: "accepted", accepted });
    await flush();
    expect(admissions).toEqual(["t-new"]);
    expect(resolved).toBe(false);
    socket.give({ kind: "response", response: { requestId: action.requestId, commandId: action.commandId, ok: true,
      data: { threadId: "t-new", runId: "run", messageId: "message", disposition: "queued" }, error: null } });
    expect((await result).data).toEqual({ threadId: "t-new", runId: "run", messageId: "message", disposition: "queued" });
    socket.give({ kind: "accepted", accepted });
    await flush();
    expect(admissions).toEqual(["t-new"]);
    await client.stop();
  });

  test("an admission observer cannot break the connection or final response", async () => {
    const { client, socket } = await connected();
    const result = client.request("threads.submit", { text: "hello" }, { onAccepted: () => { throw new Error("view disposed"); } });
    await flush();
    const action = lastRequest(socket, "threads.submit");
    socket.give({ kind: "accepted", accepted: { requestId: action.requestId, commandId: action.commandId, threadId: "t", runId: "run", messageId: "m" } });
    await flush();
    expect(client.connectionState).toBe("live");
    socket.give({ kind: "response", response: { requestId: action.requestId, commandId: action.commandId, ok: true, data: "done", error: null } });
    expect((await result).data).toBe("done");
    await client.stop();
  });

  test("an older daemon is rejected locally before an unknown method can close its socket", async () => {
    const { client, socket } = makeClient();
    const starting = client.start(); await flush();
    socket.give({ kind: "welcome", welcome: { ...baseWelcome, capabilities: [] } });
    await starting;
    for (const method of [
      "threads.submit", "workspace.changes", "workspace.changePatch", "projects.scripts", "projects.saveScripts",
      "workspace.runScript", "threads.searchMessages", "threads.searchMessage", "workspace.deliveryStatus",
      "workspace.commit", "workspace.push", "workspace.pullRequest",
    ] as const) {
      const error = await client.request(method, {}).catch(error => error);
      expect(error instanceof Error).toBe(true);
      expect(error.message).toContain("needs an update");
    }
    expect(socket.sent.filter(frame => frame.kind === "request").length).toBe(0);
    expect(client.connectionState).toBe("live");
    await client.stop();
  });

  for (const admitBeforeDisconnect of [true, false]) {
    test(`a ${admitBeforeDisconnect ? "received" : "lost"} accepted frame preserves receipt recovery without resubmitting`, async () => {
      const { client, sockets } = await reconnecting();
      let admissions = 0;
      let resolved = false;
      const result = client.request("threads.submit", { text: "once" }, { onAccepted: () => { admissions++; } })
        .then(answer => { resolved = true; return answer; });
      await flush();
      const action = lastRequest(sockets[0], "threads.submit");
      const accepted = { requestId: action.requestId, commandId: action.commandId, threadId: "t-created", runId: "run", messageId: "m" };
      if (admitBeforeDisconnect) sockets[0].give({ kind: "accepted", accepted });
      await flush();
      expect(resolved).toBe(false);
      sockets[0].fail("final response lost"); await flush(); await flush();
      const query = lastRequest(sockets[1], "commands.get");
      if (admitBeforeDisconnect) sockets[1].give({ kind: "accepted", accepted });
      const data = { threadId: "t-created", runId: "run", messageId: "m", disposition: "queued" };
      sockets[1].give({ kind: "response", response: {
        requestId: query.requestId, commandId: query.commandId, ok: true, error: null,
        data: { commandId: action.commandId, threadId: "t-created", method: "threads.submit", state: "completed", createdAtMs: 1, updatedAtMs: 2,
          response: { requestId: action.requestId, commandId: action.commandId, ok: true, data, error: null } },
      } });
      expect((await result).data).toEqual(data);
      expect(admissions).toBe(admitBeforeDisconnect ? 1 : 0);
      expect(sockets[1].sent.filter(frame => frame.kind === "request" && frame.request.method === "threads.submit").length).toBe(0);
      await client.stop();
    });
  }
});

function lastRequest(socket: FakeSocket, method: string) {
  const frame = socket.sent.filter(frame => frame.kind === "request" && frame.request.method === method).at(-1);
  if (frame?.kind !== "request") throw new Error(`no ${method} request`);
  return frame.request;
}

function lastSubscription(socket: FakeSocket): string {
  const frame = socket.sent.filter(frame => frame.kind === "subscribe").at(-1);
  if (frame?.kind !== "subscribe") throw new Error("no subscription");
  return frame.subscribe.subscriptionId;
}

async function reconnecting(options: Record<string, unknown> = {}): Promise<{ client: DaemonClient; sockets: FakeSocket[] }> {
  const sockets: FakeSocket[] = [];
  const client = new DaemonClient({
    ticket: async () => ({ endpoint: "127.0.0.1:1", ticket: "t" }),
    open: async () => {
      const socket = new FakeSocket(); sockets.push(socket);
      socket.give({ kind: "welcome", welcome });
      return socket as never;
    },
    reconnectBaseMs: 0, reconnectMaxMs: 0, ...options,
  });
  await client.start();
  return { client, sockets };
}
function initialize(socket: FakeSocket, snapshot: Snapshot, wireId = lastSubscription(socket)): void {
  socket.give({ kind: "snapshot", snapshot: { ...snapshot, subscriptionId: wireId } });
  socket.give({ kind: "synchronized", synchronized: { subscriptionId: wireId, throughSeq: snapshot.throughSeq, storeId: snapshot.storeId } });
}

describe("recovery boundaries", () => {
  test("a view the daemon keeps dropping becomes an error, not a spinner", async () => {
    const { client, sockets } = await reconnecting();
    const read = client.subscribe("s-thread", { kind: "thread", threadId: "t-1" });
    const failure = read.then(() => null, (error: unknown) => error as Error);
    await flush();
    /* Every connection greets, is asked for the view, and dies before answering it:
     * that is what a real daemon does when the frame it built is over the bound. A
     * reconnect is the right answer once; asking forever is the spinner that never
     * ends, so the read has to become an error the window can say out loud. */
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await waitUntil(() => sockets.length >= attempt);
      const socket = sockets[attempt - 1];
      await waitUntil(() => socket.sent.some(frame => frame.kind === "subscribe"));
      socket.fail("frame over the bound");
      await flush();
    }

    const error = await failure;
    expect(error?.message).toContain("dropped the connection");
    expect(sockets.at(-1)!.sent.filter(frame => frame.kind === "subscribe").length).toBe(0);
    await client.stop();
  });

  test("replacing the store invalidates every baseline and preserves an action's unknown outcome", async () => {
    const sockets: FakeSocket[] = [];
    let invalidated = 0;
    const client = new DaemonClient({
      ticket: async () => ({ endpoint: "127.0.0.1:1", ticket: "t" }),
      open: async () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        const greeting = JSON.parse(JSON.stringify(welcome));
        if (sockets.length > 1) greeting.store.storeId = "replacement-store";
        socket.give({ kind: "welcome", welcome: greeting });
        return socket as never;
      },
      reconnectBaseMs: 0, reconnectMaxMs: 0,
      onStoreChanged: () => { invalidated++; },
    });
    await client.start();
    const ready = client.subscribe("shell", { kind: "shell", projectId: null });
    await flush();
    initialize(sockets[0], shellSnapshot);
    await ready;
    const pending = client.request("threads.create", { title: "uncertain" }, { commandId: "original" }).catch(error => error);
    await flush();
    sockets[0].fail("store replaced");
    await flush(); await flush();
    const failure = await pending;
    expect(invalidated).toBe(1);
    expect(failure instanceof DaemonOutcomeUnknown).toBe(true);
    expect(failure.commandId).toBe("original");
    const resumed = sockets[1].sent.find(frame => frame.kind === "subscribe");
    expect(resumed?.kind === "subscribe" ? resumed.subscribe.cursor : "missing").toBeNull();
    expect(sockets[1].sent.filter(frame => frame.kind === "request").length).toBe(0);
    await client.stop();
  });

  test("only a received receipt permits resending the same command under a new attempt id", async () => {
    const { client, sockets } = await reconnecting();
    const result = client.request("threads.create", { title: "once" });
    await flush();
    const action = sockets[0].sent.find(frame => frame.kind === "request");
    if (action?.kind !== "request") throw new Error("no action");
    sockets[0].fail("reply lost");
    await flush(); await flush();
    const query = sockets[1].sent.find(frame => frame.kind === "request");
    if (query?.kind !== "request") throw new Error("no query");
    sockets[1].give({ kind: "response", response: {
      requestId: query.request.requestId, commandId: query.request.commandId, ok: true, error: null,
      data: { commandId: action.request.commandId, threadId: null, method: "threads.create", state: "received", createdAtMs: 1, updatedAtMs: 1, response: null },
    } });
    await flush();
    const retry = sockets[1].sent.find(frame => frame.kind === "request" && frame.request.method === "threads.create");
    if (retry?.kind !== "request") throw new Error("received action was not retried");
    expect(retry.request.commandId).toBe(action.request.commandId);
    expect(retry.request.requestId === action.request.requestId).toBe(false);
    sockets[1].give({ kind: "response", response: {
      requestId: retry.request.requestId, commandId: retry.request.commandId, ok: true, data: { threadId: "once" }, error: null,
    } });
    expect((await result).data).toEqual({ threadId: "once" });
    await client.stop();
  });

  test("stop cancels a ticket still being obtained without opening a socket", async () => {
    let deliver!: (ticket: { endpoint: string; ticket: string }) => void;
    let opens = 0;
    const client = new DaemonClient({
      ticket: () => new Promise(resolve => { deliver = resolve; }),
      open: async () => { opens++; return new FakeSocket() as never; },
    });
    const starting = client.start().then(() => "opened", () => "cancelled");
    await client.stop();
    deliver({ endpoint: "unused", ticket: "unused" });
    expect(await starting).toBe("cancelled");
    expect(opens).toBe(0);
    expect(client.connectionState).toBe("down");
  });

  test("a live update advances only its own subscription, and old generations cannot apply", async () => {
    const applied: number[] = [];
    const { client, sockets } = await reconnecting({ onUpdate: (events: { seq: number }[]) => applied.push(...events.map(e => e.seq)) });
    const first = sockets[0];
    const shellReady = client.subscribe("shell", { kind: "shell", projectId: null });
    await flush(); const shellId = lastSubscription(first);
    initialize(first, { ...shellSnapshot, throughSeq: 10 }, shellId); await shellReady;
    const threadReady = client.subscribe("thread", { kind: "thread", threadId: "t-1" });
    await flush(); const threadId = lastSubscription(first);
    initialize(first, { ...threadSnapshot, throughSeq: 12 }, threadId); await threadReady;
    const fixture = PROTOCOL_FIXTURES["frame-event-message-upsert"] as { update: import("../src/protocol").Update };
    first.give({ kind: "update", update: { ...fixture.update, subscriptionId: threadId, throughSeq: 20, events: [{ ...fixture.update.events[0], seq: 20 }] } });
    await flush(); first.fail("lost"); await flush(); await flush();
    const second = sockets[1];
    const requests = second.sent.filter(frame => frame.kind === "subscribe");
    expect(requests.map(frame => frame.kind === "subscribe" ? frame.subscribe.cursor : null)).toEqual([10, 20]);
    second.give({ kind: "update", update: { ...fixture.update, subscriptionId: threadId, throughSeq: 21, events: [{ ...fixture.update.events[0], seq: 21 }] } });
    await flush(); expect(applied).toEqual([20]);
    await client.stop();
  });

  test("an application failure never acknowledges the unapplied snapshot", async () => {
    const { client, sockets } = await reconnecting({ onSnapshot: () => { throw new Error("cannot apply"); } });
    const waiting = client.subscribe("thread", { kind: "thread", threadId: "t-1" }).catch(() => undefined);
    await flush(); initialize(sockets[0], threadSnapshot);
    await flush(); await flush();
    const resumed = sockets[1].sent.find(frame => frame.kind === "subscribe");
    expect(resumed?.kind === "subscribe" ? resumed.subscribe.cursor : "missing").toBeNull();
    await client.stop(); await waiting;
  });

  test("a disconnected mutation is resolved by its receipt without executing it again", async () => {
    const { client, sockets } = await reconnecting();
    const answer = client.request("threads.create", { title: "once" });
    await flush();
    const action = sockets[0].sent.find(frame => frame.kind === "request");
    if (action?.kind !== "request") throw new Error("no action");
    sockets[0].fail("reply lost"); await flush(); await flush();
    const query = sockets[1].sent.find(frame => frame.kind === "request");
    if (query?.kind !== "request") throw new Error("no receipt query");
    expect(query.request.method).toBe("commands.get");
    sockets[1].give({ kind: "response", response: {
      requestId: query.request.requestId, commandId: query.request.commandId, ok: true, error: null,
      data: { commandId: action.request.commandId, threadId: "t-created", method: "threads.create", state: "completed", createdAtMs: 1, updatedAtMs: 2,
        response: { requestId: action.request.requestId, commandId: action.request.commandId, ok: true, error: null, data: { threadId: "t-created" } } },
    } });
    expect((await answer).data).toEqual({ threadId: "t-created" });
    expect(sockets[1].sent.filter(frame => frame.kind === "request" && frame.request.method === "threads.create").length).toBe(0);
    await client.stop();
  });

  test("two attempts of one action have independent response identities", async () => {
    const { client, socket } = await connected();
    const one = client.request("threads.create", { title: "same" }, { commandId: "stable" });
    const two = client.request("threads.create", { title: "same" }, { commandId: "stable" });
    await flush();
    const requests = socket.sent.filter(frame => frame.kind === "request");
    expect(requests.length).toBe(2);
    if (requests[0].kind !== "request" || requests[1].kind !== "request") throw new Error("no requests");
    expect(requests[0].request.requestId === requests[1].request.requestId).toBe(false);
    for (const frame of requests.reverse()) if (frame.kind === "request") socket.give({ kind: "response", response: { requestId: frame.request.requestId, commandId: "stable", ok: true, data: "done", error: null } });
    expect((await one).data).toBe("done"); expect((await two).data).toBe("done");
    await client.stop();
  });

  test("stopping after a write preserves the unknown outcome and command identity", async () => {
    const { client, socket } = await connected();
    const pending = client.request("pi.send", { threadId: "t-1", message: "hello" }).catch(error => error);
    await flush(); await client.stop();
    const error = await pending;
    expect(error instanceof DaemonOutcomeUnknown).toBe(true);
    const sent = socket.sent.find(frame => frame.kind === "request");
    expect(error.commandId).toBe(sent?.kind === "request" ? sent.request.commandId : "missing");
  });
});

describe("heartbeat self-healing", () => {
  test("an unanswered heartbeat replaces the socket and resubscribes", async () => {
    const states: [string, string][] = [];
    const { client, sockets } = await reconnecting({
      heartbeatIntervalMs: 25,
      heartbeatTimeoutMs: 10,
      onState: (state: string, detail: string) => states.push([state, detail]),
    });
    const ready = client.subscribe("shell", { kind: "shell", projectId: null });
    await flush();
    initialize(sockets[0], { ...shellSnapshot, throughSeq: 12 }, lastSubscription(sockets[0]));
    await ready;
    expect(await waitUntil(() => sockets[0].sent.some(frame => frame.kind === "ping"), 300)).toBe(true);
    expect(await waitUntil(() => sockets.length === 2 && client.connectionState === "live", 400)).toBe(true);
    expect(sockets[0].closed).toBe(true);
    const resumed = sockets[1].sent.find(frame => frame.kind === "subscribe");
    expect(resumed?.kind === "subscribe" ? resumed.subscribe.cursor : "missing").toBe(12);
    expect(states.some(([state, detail]) => state === "reconnecting" && detail.includes("heartbeat"))).toBe(true);
    await client.stop();
  });

  test("a timed-out request probes the socket and replaces it when no pong comes", async () => {
    const { client, sockets } = await reconnecting({
      requestTimeoutMs: 10,
      heartbeatIntervalMs: 60_000,
      heartbeatTimeoutMs: 15,
    });
    const failure = await client.request("threads.list", {}).catch(error => error);
    expect(failure instanceof Error && failure.message.includes("no answer to threads.list within 10 ms")).toBe(true);
    expect(await waitUntil(() => sockets[0].sent.some(frame => frame.kind === "ping"), 200)).toBe(true);
    expect(await waitUntil(() => sockets.length === 2 && client.connectionState === "live", 400)).toBe(true);
    await client.stop();
  });

  test("an answered probe keeps a connection whose request was only slow", async () => {
    const { client, sockets } = await reconnecting({
      requestTimeoutMs: 10,
      heartbeatIntervalMs: 60_000,
      heartbeatTimeoutMs: 80,
    });
    const failure = await client.request("threads.list", {}).catch(error => error);
    expect(failure instanceof Error && failure.message.includes("no answer to threads.list within 10 ms")).toBe(true);
    expect(await waitUntil(() => sockets[0].sent.some(frame => frame.kind === "ping"), 200)).toBe(true);
    const ping = sockets[0].sent.find(frame => frame.kind === "ping");
    if (ping?.kind !== "ping") throw new Error("no heartbeat ping");
    sockets[0].give({ kind: "pong", atMs: ping.atMs });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(sockets.length).toBe(1);
    expect(client.connectionState).toBe("live");
    await client.stop();
  });

  test("a write that never settles expires its heartbeat and reconnects", async () => {
    const sockets: StallingSocket[] = [];
    const client = new DaemonClient({
      ticket: async () => ({ endpoint: "127.0.0.1:1", ticket: "t" }),
      open: async () => {
        const socket = new StallingSocket();
        sockets.push(socket);
        socket.give({ kind: "welcome", welcome });
        return socket as never;
      },
      reconnectBaseMs: 0, reconnectMaxMs: 0,
      heartbeatIntervalMs: 15, heartbeatTimeoutMs: 15,
    });
    await client.start();
    sockets[0].stall = true;
    const failure = await client.request("threads.list", {}).catch(error => error);
    expect(failure instanceof Error && failure.message.includes("did not answer a heartbeat")).toBe(true);
    expect(await waitUntil(() => sockets.length === 2 && client.connectionState === "live", 400)).toBe(true);
    /* The replacement socket carries a request; the stuck write chain is gone. */
    const listed = client.request("threads.list", {});
    await flush();
    const after = sockets[1].sent.find(frame => frame.kind === "request");
    if (after?.kind !== "request") throw new Error("no request on the replacement socket");
    sockets[1].give({ kind: "response", response: {
      requestId: after.request.requestId, commandId: after.request.commandId, ok: true, data: "ok", error: null,
    } });
    expect((await listed).data).toBe("ok");
    await client.stop();
  });

  test("an old socket's late write failure does not tear down its replacement", async () => {
    const sockets: StallingSocket[] = [];
    const client = new DaemonClient({
      ticket: async () => ({ endpoint: "127.0.0.1:1", ticket: "t" }),
      open: async () => {
        const socket = new StallingSocket();
        sockets.push(socket);
        socket.give({ kind: "welcome", welcome });
        return socket as never;
      },
      reconnectBaseMs: 0, reconnectMaxMs: 0,
    });
    await client.start();
    sockets[0].stall = true;
    const pending = client.request("threads.create", { title: "once" }).catch(error => error);
    await flush();
    expect(sockets[0].held).not.toBe(null);
    sockets[0].fail("reply lost");
    await flush(); await flush();
    expect(sockets.length).toBe(2);
    expect(client.connectionState).toBe("live");
    sockets[0].held?.reject(new Error("the old socket write failed"));
    await flush(); await flush();
    expect(sockets[1].closed).toBe(false);
    expect(sockets.length).toBe(2);
    expect(client.connectionState).toBe("live");
    await client.stop();
    await pending;
  });

  test("shouldReconnect stops retrying and enters down on a non-retryable failure", async () => {
    let tickets = 0;
    const states: Array<[string, string]> = [];
    const socket = new FakeSocket();
    socket.give({ kind: "welcome", welcome });
    const client = new DaemonClient({
      ticket: async () => {
        tickets += 1;
        if (tickets === 1) return { endpoint: "127.0.0.1:1", ticket: "t" };
        throw new EnvironmentConnectError("the host refused the password", "AUTH_REFUSED");
      },
      open: async () => socket as never,
      shouldReconnect: isRetryableEnvironmentError,
      onState: (state, detail) => states.push([state, detail]),
      reconnectBaseMs: 0, reconnectMaxMs: 0,
    });
    await client.start();
    socket.fail("connection dropped");
    await flush(); await flush(); await flush();
    expect(tickets).toBe(2);
    expect(client.connectionState).toBe("down");
    expect(states[states.length - 1]?.[0]).toBe("down");
    expect(states[states.length - 1]?.[1]).toContain("refused the password");
    await client.stop();
  });

  test("environment error classification and reconnect backoff cap", () => {
    expect(isRetryableEnvironmentError(new EnvironmentConnectError("bad password", "AUTH_REFUSED"))).toBe(false);
    expect(isRetryableEnvironmentError(new EnvironmentConnectError("key changed", "HOST_KEY_CHANGED"))).toBe(false);
    expect(isRetryableEnvironmentError(new EnvironmentConnectError("untrusted", "HOST_KEY_REFUSED"))).toBe(false);
    expect(isRetryableEnvironmentError(new EnvironmentConnectError("cancelled", "CANCELLED"))).toBe(false);
    expect(isRetryableEnvironmentError(new Error("Permission denied (publickey)."))).toBe(false);
    expect(isRetryableEnvironmentError(new Error("Host key verification failed."))).toBe(false);
    expect(isRetryableEnvironmentError(new Error("unsupported daemon protocol"))).toBe(false);

    expect(isRetryableEnvironmentError(new EnvironmentConnectError("connection timed out", "REMOTE_FAILED"))).toBe(true);
    expect(isRetryableEnvironmentError(new Error("ssh: connect to host box port 22: Network is unreachable"))).toBe(true);
    expect(isRetryableEnvironmentError(new Error("the daemon at box refused its ticket: connection refused"))).toBe(true);

    expect(environmentReconnectDelayMs(0)).toBe(250);
    expect(environmentReconnectDelayMs(3)).toBe(2_000);
    expect(environmentReconnectDelayMs(10)).toBe(30_000);
  });

  test("environment.agents is gated by agentSettings capability and non-retryable failure fails pending mutations fast", async () => {
    let tickets = 0;
    const socket = new FakeSocket();
    socket.give({ kind: "welcome", welcome: { ...welcome, capabilities: ["snapshot", "resume"] } });
    const client = new DaemonClient({
      ticket: async () => {
        tickets += 1;
        if (tickets === 1) return { endpoint: "127.0.0.1:1", ticket: "t" };
        throw new EnvironmentConnectError("auth revoked", "AUTH_REFUSED");
      },
      open: async () => socket as never,
      shouldReconnect: isRetryableEnvironmentError,
      reconnectBaseMs: 0,
      reconnectMaxMs: 0,
      requestTimeoutMs: 60_000,
    });
    await client.start();

    // 1. Without `agentSettings`, the request fails locally before writing anything.
    const sentBefore = socket.sent.length;
    let capErr: unknown = null;
    try {
      await client.request("environment.agents", {});
    } catch (error) {
      capErr = error;
    }
    expect(socket.sent.length).toBe(sentBefore);
    expect(capErr instanceof Error).toBe(true);
    expect((capErr as Error).name).toBe("DaemonUnsupportedCapability");

    // 2. An in-flight mutation fails immediately (rather than hanging 60s) when
    //    reconnect aborts with a non-retryable error.
    const mutation = client.request("threads.rename", { threadId: "t-1", title: "X" });
    await flush();
    socket.fail("connection dropped");
    let mutationErr: unknown = null;
    try {
      await mutation;
    } catch (error) {
      mutationErr = error;
    }
    expect(mutationErr instanceof Error).toBe(true);
    expect(client.connectionState).toBe("down");
    await client.stop();
  });
});
