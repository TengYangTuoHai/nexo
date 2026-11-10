/**
 * The GUI's side of the daemon protocol: one connection, its handshake, its
 * request/response pairing and its subscriptions.
 *
 * It deliberately knows nothing about threads, transcripts or the sidebar. What
 * it owns is the connection's state: which subscriptions exist, the cursor each
 * one has reached, and what has to happen when the socket dies. Turning events
 * into app state is the caller's job — that is the whole point of the split, and
 * what lets the UI tests drive a fake transport instead of a socket.
 *
 * Two facts about nsh's WebSocket client shape the code below. `read()` has one
 * outstanding read and stops pulling from the network once 8 messages or 8 MiB
 * wait unread, so the read loop must stay sequential and must not await app work
 * between reads. And a connection belongs to the VM that made it: a hot reload
 * drops it, which is why reconnect is a normal path rather than an error case.
 */

import { connect } from "websocket";
import type { WebSocketConnection } from "websocket";
import { decodeServerFrame } from "./protocolCheck";
import type {
  ClientFrame,
  JsonValue,
  Method,
  ResyncReason,
  Response,
  Scope,
  Snapshot,
  ThreadEvent,
  Welcome,
} from "./protocol";

/** Where to connect and the single-use ticket that opens the WebSocket. */
export type Ticket = { endpoint: string; ticket: string };

/** Hands out a ticket. The app wires this to the native bootstrap, which trades
 * the daemon's token for a ticket; the token itself never reaches this file. */
export type TicketSource = () => Promise<Ticket>;

export type ConnectionState = "idle" | "connecting" | "live" | "reconnecting" | "down";

export type DaemonEvent = (event: ThreadEvent) => void;

/** A snapshot, handed over whole rather than as a stream of upserts. It answers
 * one scope at one position, and only the caller that owns the rows can decide
 * what that means — a thread scope replaces a transcript, a shell scope replaces
 * a list. Re-labelling its entities as events would invent sequences and epochs
 * the log never gave them. */
export type DaemonSnapshot = (snapshot: Snapshot) => void;

export type DaemonResync = (subscriptionId: string, reason: ResyncReason) => void;

export type DaemonStateChange = (state: ConnectionState, detail: string) => void;

/** Opens a socket. The app uses nsh's `websocket.connect`; a test can hand in
 * something that answers frames without a network, which is what lets the UI
 * tests drive the protocol deterministically. */
export type SocketOpener = (endpoint: string, ticket: string) => Promise<WebSocketConnection>;

/** How one request is sent.
 *
 * `commandId` is what makes an action idempotent: the daemon keeps a receipt per
 * id, so a caller that retries after an unanswered request can reuse it and get
 * the stored answer instead of running the action twice. Left out, each call
 * gets a fresh id, which is what a `retry: newCommand` failure asks for.
 *
 * `timeoutMs` bounds the wait for *this* request. The default is the right bound
 * for everything that answers promptly; a method the daemon waits on for minutes
 * (a worktree checkout) has to say so, or the client would report an unknown
 * outcome while the daemon is still working correctly. */
export type RequestOptions = { commandId?: string; timeoutMs?: number };

/** How often one subscription may be told to resync before the call gives up. A
 * refusal is answered by asking for a whole snapshot; a second refusal means the
 * store, not our position, is the problem. */
const MAX_RESYNC_ATTEMPTS = 2;

export interface DaemonClientOptions {
  ticket: TicketSource;
  /** Defaults to nsh's own WebSocket client. */
  open?: SocketOpener;
  onEvent?: DaemonEvent;
  onSnapshot?: DaemonSnapshot;
  onResync?: DaemonResync;
  onState?: DaemonStateChange;
  /** How long a request may wait for its answer. The daemon's own Pi timeout is
   * 30 s, so anything past that is the socket's fault, not Pi's. */
  requestTimeoutMs?: number;
  /** The first wait between attempts; each doubles it up to `reconnectMaxMs`. */
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

/** A call the daemon answered with a protocol error, or could not carry out. */
export class DaemonCallError extends Error {
  readonly code: string;
  readonly retry: string;
  readonly details?: JsonValue;

  constructor(response: Response) {
    const failure = response.error;
    super(failure ? failure.message : "the daemon refused the request");
    this.code = failure ? failure.code : "INTERNAL";
    this.retry = failure ? failure.retry : "never";
    this.details = failure ? failure.details : undefined;
  }
}

type Pending = {
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

/** A request whose answer never came.
 *
 * Its own type because the caller has to treat this differently from a failure:
 * the daemon may have reached Pi and not come back, so the action's outcome is
 * unknown and re-sending it is a guess. Everything else that can stop a request
 * from being answered — a closed socket, a write that failed — means the request
 * did not go out, which is a different decision. */
export class DaemonTimeout extends Error {}

type Subscription = {
  scope: Scope;
  /** The highest sequence this subscription has seen, sent back on reconnect so
   * the daemon replays only what was missed. */
  cursor: number | null;
  settled: boolean;
  /** Refusals in a row. A resync is answered by re-subscribing for a whole
   * snapshot; if that is refused again something is wrong with the store, not
   * with our position, and retrying forever would spin the socket. */
  resyncs: number;
  resolve: () => void;
  reject: (error: Error) => void;
};

export class DaemonClient {
  private readonly options: DaemonClientOptions;
  private connection: WebSocketConnection | null = null;
  private readonly requests = new Map<string, Pending>();
  private readonly subscriptions = new Map<string, Subscription>();
  private state: ConnectionState = "idle";
  private stopping = false;
  private attempt = 0;
  private nextId = 0;
  private writeTail: Promise<void> = Promise.resolve();

  constructor(options: DaemonClientOptions) {
    this.options = options;
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  /** Connects, shakes hands and starts reading. Resolves once the socket is live. */
  async start(): Promise<Welcome> {
    this.stopping = false;
    return this.open();
  }

  /** Closes the socket and stops reconnecting. Subscriptions are forgotten: a
   * later `start` re-subscribes from the cursors it still holds. */
  async stop(): Promise<void> {
    this.stopping = true;
    const connection = this.connection;
    this.connection = null;
    if (connection) {
      await connection.close(1000, "the window closed").catch(() => undefined);
      connection.dispose();
    }
    this.failPending(new Error("the daemon connection closed"));
    this.setState("down", "stopped");
  }

  /** Sends one request and waits for the answer with the same command id. */
  async request(
    method: Method,
    payload: JsonValue,
    options: RequestOptions = {},
  ): Promise<Response> {
    const id = options.commandId ?? this.newCommandId();
    const connection = this.connection;
    if (!connection) throw new Error("the daemon is not connected");

    const frame: ClientFrame = { kind: "request", request: { commandId: id, method, payload } };
    const wait = new Promise<Response>((resolve, reject) => {
      const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs();
      const timer = setTimeout(() => {
        this.requests.delete(id);
        // A missing answer is not a failed action: the daemon may have reached Pi
        // and not come back. The caller must treat it as an unknown outcome.
        reject(new DaemonTimeout(`no answer to ${method} within ${timeoutMs} ms`));
      }, timeoutMs);
      this.requests.set(id, { resolve, reject, timer });
    });

    await this.write(frame);
    return wait;
  }

  /** Opens a subscription and resolves once the daemon says it is synchronized:
   * the snapshot and any replay have been handed to `onEvent`. */
  subscribe(subscriptionId: string, scope: Scope): Promise<void> {
    const existing = this.subscriptions.get(subscriptionId);
    if (existing) return Promise.reject(new Error(`subscription ${subscriptionId} is already open`));

    let settle: () => void = () => undefined;
    let fail: (error: Error) => void = () => undefined;
    const ready = new Promise<void>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    this.subscriptions.set(subscriptionId, {
      scope,
      cursor: null,
      settled: false,
      resyncs: 0,
      resolve: settle,
      reject: fail,
    });

    if (!this.connection) {
      this.subscriptions.delete(subscriptionId);
      return Promise.reject(new Error("the daemon is not connected"));
    }
    return this.sendSubscribe(subscriptionId).then(() => ready);
  }

  unsubscribe(subscriptionId: string): void {
    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) return;
    subscription.reject(new Error("the subscription was cancelled"));
    this.subscriptions.delete(subscriptionId);
    if (this.connection) void this.write({ kind: "unsubscribe", subscriptionId }).catch(() => undefined);
  }

  /* ------------------------------------------------------------- internals ---- */

  private requestTimeoutMs(): number {
    return this.options.requestTimeoutMs ?? 30_000;
  }

  private newCommandId(): string {
    this.nextId += 1;
    return `${Date.now().toString(36)}-${this.nextId.toString(36)}`;
  }

  private setState(state: ConnectionState, detail: string): void {
    this.state = state;
    this.options.onState?.(state, detail);
  }

  /** One write, chained behind the previous one: frames must leave in the order
   * they were asked for, or a subscribe could overtake the request that made the
   * thread it watches. */
  private write(frame: ClientFrame): Promise<void> {
    const connection = this.connection;
    if (!connection) return Promise.reject(new Error("the daemon is not connected"));
    const text = JSON.stringify(frame);
    const next = this.writeTail.then(() => connection.write(text));
    this.writeTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async open(): Promise<Welcome> {
    this.setState("connecting", "asking for a ticket");
    const { endpoint, ticket } = await this.options.ticket();
    const connection = this.options.open
      ? await this.options.open(endpoint, ticket)
      : await connect(`ws://${endpoint}/ws?ticket=${encodeURIComponent(ticket)}`);
    this.connection = connection;
    this.writeTail = Promise.resolve();

    const greeted = new Promise<Welcome>((resolve, reject) => {
      this.welcome = { resolve, reject };
    });
    /* The reader starts before the hello is sent: the greeting is answered on the
     * same socket, so a reader that waited for it would be waiting for itself. */
    void this.readLoop(connection);
    await this.write({
      kind: "hello",
      hello: { protocolVersion: 1, clientVersion: "nexo-gui", capabilities: [] },
    });
    const welcome = await greeted;
    this.attempt = 0;
    this.setState("live", endpoint);
    return welcome;
  }

  private welcome: { resolve: (welcome: Welcome) => void; reject: (error: Error) => void } | null = null;

  private async readLoop(connection: WebSocketConnection): Promise<void> {
    let detail = "the socket ended";
    try {
      for (;;) {
        const message = await connection.read();
        if (message === null) {
          detail = `the daemon closed it (${connection.closeCode ?? 1006}: ${connection.closeReason ?? ""})`;
          break;
        }
        if (typeof message !== "string") {
          detail = "the daemon sent a binary frame";
          break;
        }
        this.handle(decodeServerFrame(message));
      }
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    if (this.connection !== connection) return;
    this.connection = null;
    connection.dispose();
    const greeted = this.welcome;
    this.welcome = null;
    if (greeted) {
      // Still handshaking: the caller of `open` sees this failure directly, and
      // retrying here would race a reconnect against a connect that has not
      // finished.
      greeted.reject(new Error(detail));
      return;
    }
    this.failPending(new Error(detail));
    for (const subscription of this.subscriptions.values()) subscription.settled = false;
    if (this.stopping) {
      this.setState("down", detail);
      return;
    }
    await this.reconnect(detail);
  }

  private async reconnect(detail: string): Promise<void> {
    const wait = Math.min(
      (this.options.reconnectBaseMs ?? 250) * 2 ** this.attempt,
      this.options.reconnectMaxMs ?? 4_000,
    );
    this.attempt += 1;
    this.setState("reconnecting", `${detail}; retrying in ${wait} ms`);
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (this.stopping) return;

    try {
      await this.open();
    } catch (error) {
      void this.reconnect(error instanceof Error ? error.message : String(error));
      return;
    }

    /* Every subscription comes back with the cursor it reached, so the daemon
     * replays only what the socket missed. A cursor it will not honour comes
     * back as resyncRequired, which the handler below turns into a fresh
     * subscription. */
    for (const [id, subscription] of this.subscriptions) {
      void this.sendSubscribe(id).catch((error: unknown) => {
        subscription.reject(error instanceof Error ? error : new Error(String(error)));
      });
    }
  }

  private sendSubscribe(subscriptionId: string): Promise<void> {
    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) return Promise.reject(new Error(`${subscriptionId} is gone`));
    return this.write({
      kind: "subscribe",
      subscribe: { subscriptionId, scope: subscription.scope, cursor: subscription.cursor },
    });
  }

  private handle(frame: import("./protocol").ServerFrame): void {
    switch (frame.kind) {
      case "welcome": {
        const pending = this.welcome;
        this.welcome = null;
        pending?.resolve(frame.welcome);
        break;
      }
      case "versionUnsupported": {
        const pending = this.welcome;
        this.welcome = null;
        pending?.reject(new Error(`the daemon refused protocol 1: ${frame.error.message}`));
        break;
      }
      case "response": {
        const pending = this.requests.get(frame.response.commandId);
        if (!pending) break;
        this.requests.delete(frame.response.commandId);
        clearTimeout(pending.timer);
        pending.resolve(frame.response);
        break;
      }
      case "snapshot": {
        const subscription = this.subscriptions.get(frame.snapshot.subscriptionId);
        if (!subscription) break;
        subscription.cursor = frame.snapshot.throughSeq;
        /* The whole snapshot goes to the caller as it arrived. Anything after it
         * comes as replay or live events, which the caller applies on top. */
        this.options.onSnapshot?.(frame.snapshot);
        break;
      }
      case "replay": {
        const subscription = this.subscriptions.get(frame.replay.subscriptionId);
        if (!subscription) break;
        subscription.cursor = frame.replay.throughSeq;
        for (const event of frame.replay.events) this.options.onEvent?.(event);
        break;
      }
      case "synchronized": {
        const subscription = this.subscriptions.get(frame.synchronized.subscriptionId);
        if (!subscription || subscription.settled) break;
        subscription.settled = true;
        subscription.resyncs = 0;
        subscription.cursor = frame.synchronized.throughSeq;
        subscription.resolve();
        break;
      }
      case "resyncRequired": {
        const subscription = this.subscriptions.get(frame.resyncRequired.subscriptionId);
        if (!subscription) break;
        /* The cursor is dropped on purpose: the next attempt asks for a whole
         * snapshot instead of replaying from a point the daemon will not honour.
         * The daemon has already dropped the subscription, so asking again is the
         * only way the caller's `subscribe` can still complete. */
        subscription.cursor = null;
        subscription.settled = false;
        this.options.onResync?.(frame.resyncRequired.subscriptionId, frame.resyncRequired.reason);
        subscription.resyncs += 1;
        if (subscription.resyncs > MAX_RESYNC_ATTEMPTS) {
          this.subscriptions.delete(frame.resyncRequired.subscriptionId);
          subscription.reject(
            new Error(`the daemon refused this subscription ${MAX_RESYNC_ATTEMPTS} times`),
          );
          break;
        }
        void this.sendSubscribe(frame.resyncRequired.subscriptionId).catch((error: unknown) => {
          subscription.reject(error instanceof Error ? error : new Error(String(error)));
        });
        break;
      }
      case "event": {
        const event = frame.event;
        for (const subscription of this.subscriptions.values()) {
          if (subscription.cursor === null || event.seq > subscription.cursor) {
            subscription.cursor = event.seq;
          }
        }
        this.options.onEvent?.(event);
        break;
      }
      case "pong":
        break;
    }
  }

  private failPending(error: Error): void {
    for (const pending of this.requests.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.requests.clear();
  }
}

/** Reads the bootstrap's JSON answer, or explains why there is no ticket.
 *
 * `ticket()` is a promise: buying one is a round trip to the daemon, and a
 * reconnect asks for a fresh ticket on every attempt, so none of it may sit on the
 * thread that draws the window. */
export async function ticketFromBootstrap(bootstrap: {
  ticket(): string | Promise<string>;
}): Promise<Ticket> {
  const answer = JSON.parse(await bootstrap.ticket()) as {
    ok?: boolean;
    code?: string;
    endpoint?: string;
    ticket?: string;
  };
  if (!answer.ok || !answer.endpoint || !answer.ticket) {
    throw new Error(`the daemon gave no ticket (${answer.code ?? "no answer"})`);
  }
  return { endpoint: answer.endpoint, ticket: answer.ticket };
}
