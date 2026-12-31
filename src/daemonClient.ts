/** Connection lifetime, command attempts and subscription cursors. Entity state
 * belongs to daemonProjection; this module advances a cursor only after its
 * complete view/update has been accepted there. */
import { connect } from "websocket";
import type { WebSocketConnection } from "websocket";
import { randomUUID } from "crypto";
import { checkReceipt, decodeServerFrame } from "./protocolCheck";
import { ACTION_METHODS, PROTOCOL_VERSION } from "./protocol";
import type { ClientFrame, JsonValue, Method, ResyncReason, Response, Scope,
  ServerFrame, Snapshot, SubmissionAccepted, ThreadEvent, Welcome } from "./protocol";

export type Ticket = { endpoint: string; ticket: string };
export type TicketSource = () => Promise<Ticket>;
export type ConnectionState = "idle" | "connecting" | "live" | "reconnecting" | "down";
export type DaemonEvent = (event: ThreadEvent) => void;
export type DaemonSnapshot = (snapshot: Snapshot) => void;
export type DaemonResync = (subscriptionId: string, reason: ResyncReason) => void;
export type DaemonStateChange = (state: ConnectionState, detail: string) => void;
export type SocketOpener = (endpoint: string, ticket: string) => Promise<WebSocketConnection>;
export type RequestOptions = {
  commandId?: string;
  timeoutMs?: number;
  /** Durable admission, before preparation. The final response still owns the request. */
  onAccepted?: (accepted: SubmissionAccepted) => void;
};
export interface DaemonClientOptions {
  ticket: TicketSource;
  open?: SocketOpener;
  onEvent?: DaemonEvent;
  onUpdate?: (events: ThreadEvent[]) => void;
  onSnapshot?: DaemonSnapshot;
  onStoreChanged?: () => void;
  onResync?: DaemonResync;
  onState?: DaemonStateChange;
  requestTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  /** Whether a failed reconnect attempt should keep retrying. Defaults to true. */
  shouldReconnect?: (error: Error) => boolean;
}

export class DaemonCallError extends Error {
  readonly code: string;
  readonly retry: string;
  readonly details?: JsonValue;
  constructor(response: Response) {
    super(response.error?.message ?? "the daemon refused the request");
    this.code = response.error?.code ?? "INTERNAL";
    this.retry = response.error?.retry ?? "never";
    this.details = response.error?.details;
  }
}
/** Once a write starts, a failed socket cannot establish whether it was received. */
export class DaemonOutcomeUnknown extends Error {
  constructor(message: string, readonly commandId: string) { super(message); }
}
export class DaemonTimeout extends DaemonOutcomeUnknown {
  constructor(message: string, commandId = "") { super(message, commandId); }
}
/** Refused locally before writing because the remote daemon's `welcome` did not
 * advertise the capability required for this method. */
export class DaemonUnsupportedCapability extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DaemonUnsupportedCapability";
  }
}

type Pending = {
  requestId: string;
  commandId: string;
  method: Method;
  payload: JsonValue;
  mutation: boolean;
  sent: boolean;
  storeId: string;
  accepted: boolean;
  onAccepted?: (accepted: SubmissionAccepted) => void;
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
type Subscription = {
  id: string;
  wireId: string;
  scope: Scope;
  cursor: number | null;
  synchronized: boolean;
  resyncs: number;
  /** Sockets lost before this subscription ever got its first view. */
  drops: number;
  resolve: () => void;
  reject: (error: Error) => void;
};
const asError = (error: unknown): Error => error instanceof Error ? error : new Error(String(error));

/** How often a live socket proves both directions still reach the other side.
 * The daemon's own WebSocket ping is answered by the native client without the
 * window, so it cannot show that this window's read loop and write chain still
 * move; a protocol ping comes through both and is answered by the window. */
const HEARTBEAT_INTERVAL_MS = 30_000;
/** How long a heartbeat may go unanswered before its socket is replaced. A
 * request timeout alone cannot tell a slow daemon from a wedged connection: a
 * daemon busy with a query still answers pings, a wedged socket does not. */
const HEARTBEAT_TIMEOUT_MS = 10_000;
/** How many sockets one subscription may lose before it has ever been given a
 * view. A daemon that answers a subscription by refusing the frame drops the
 * socket, and the reconnect asks for the same view again; after this many, the
 * answer is not coming and the person is told so instead of watching a spinner. */
const MAX_SUBSCRIPTION_DROPS = 2;

const ACTION_METHOD_SET: ReadonlySet<Method> = new Set(ACTION_METHODS);

type CapabilityRequirement = { readonly capability: string; readonly message: string };
const METHOD_CAPABILITIES: Partial<Record<Method, CapabilityRequirement>> = {
  "projects.browse": {
    capability: "projectBrowse",
    message: "This environment's daemon needs an update to browse folders.",
  },
  "projects.repository": {
    capability: "projectRepository",
    message: "This environment's daemon does not report repository identity.",
  },
  "workspace.changes": {
    capability: "workspaceChanges",
    message: "This environment's daemon needs an update to show workspace changes.",
  },
  "workspace.changePatch": {
    capability: "workspaceChanges",
    message: "This environment's daemon needs an update to show workspace changes.",
  },
  "workspace.files": {
    capability: "workspaceFiles",
    message: "This environment's daemon needs an update to offer workspace files.",
  },
  "projects.scripts": {
    capability: "projectScripts",
    message: "This environment's daemon needs an update to run project scripts.",
  },
  "projects.saveScripts": {
    capability: "projectScripts",
    message: "This environment's daemon needs an update to run project scripts.",
  },
  "workspace.runScript": {
    capability: "projectScripts",
    message: "This environment's daemon needs an update to run project scripts.",
  },
  "threads.searchMessages": {
    capability: "messageSearch",
    message: "This environment's daemon needs an update to search messages.",
  },
  "threads.searchMessage": {
    capability: "messageSearch",
    message: "This environment's daemon needs an update to search messages.",
  },
  "threads.imageFile": {
    capability: "imageFiles",
    message: "This environment's daemon needs an update to show images by path.",
  },
  "threads.readFile": {
    capability: "readFiles",
    message: "This environment's daemon needs an update to preview files by path.",
  },
  "usage.list": {
    capability: "usageHistory",
    message: "This environment's daemon needs an update to show usage.",
  },
  "workspace.deliveryStatus": {
    capability: "gitDelivery",
    message: "This environment's daemon needs an update for Git delivery.",
  },
  "workspace.commit": {
    capability: "gitDelivery",
    message: "This environment's daemon needs an update for Git delivery.",
  },
  "workspace.push": {
    capability: "gitDelivery",
    message: "This environment's daemon needs an update for Git delivery.",
  },
  "workspace.pullRequest": {
    capability: "gitDelivery",
    message: "This environment's daemon needs an update for Git delivery.",
  },
  "threads.submit": {
    capability: "submissionProgress",
    message: "This environment's daemon needs an update to submit messages.",
  },
  "environment.agents": {
    capability: "agentSettings",
    message: "This environment's daemon needs an update to configure agents.",
  },
  "environment.setAgent": {
    capability: "agentSettings",
    message: "This environment's daemon needs an update to configure agents.",
  },
};

/** Whether a payload names a thread. The agent catalog is the one method whose
 * payload either names one or asks about an agent that has none. */
function namesThread(payload: JsonValue): boolean {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return false;
  const threadId = (payload as Record<string, unknown>).threadId;
  return typeof threadId === "string" && threadId !== "";
}

export class DaemonClient {
  private connection: WebSocketConnection | null = null;
  private readonly requests = new Map<string, Pending>();
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly wireSubscriptions = new Map<string, Subscription>();
  private state: ConnectionState = "idle";
  private generation = 0;
  private storeId: string | null = null;
  private capabilities = new Set<string>();
  private writeTail: Promise<void> = Promise.resolve();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private receiptTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatDeadline: ReturnType<typeof setTimeout> | null = null;
  private heartbeatAtMs: number | null = null;
  private welcome: { resolve: (value: Welcome) => void; reject: (error: Error) => void } | null = null;

  constructor(private readonly options: DaemonClientOptions) {}
  get connectionState(): ConnectionState { return this.state; }
  supports(capability: string): boolean { return this.capabilities.has(capability); }

  private capabilityError(method: Method, payload: JsonValue): string | null {
    // Older daemons close the socket on an unknown method. Check their greeting
    // before sending so an out-of-date remote does not lose its connection.
    const required = METHOD_CAPABILITIES[method];
    if (required !== undefined && !this.capabilities.has(required.capability)) {
      return required.message;
    }
    /* A threadless catalog read is a later shape of the same method: a daemon
     * that predates it answers as if no thread had been named. */
    if (method === "pi.availableModels" && !namesThread(payload) && !this.capabilities.has("agentCatalog")) {
      return "This environment's daemon needs an update to list an agent's models.";
    }
    if (method.startsWith("terminal.") && !this.capabilities.has("terminal")) {
      return "This environment's daemon needs an update to open terminals.";
    }
    return null;
  }

  private clearReceiptTimer(): void {
    if (this.receiptTimer !== null) {
      clearTimeout(this.receiptTimer);
      this.receiptTimer = null;
    }
  }

  async start(): Promise<Welcome> {
    if (this.state !== "idle" && this.state !== "down") throw new Error("the connection is already started");
    const generation = ++this.generation;
    try { return await this.open(generation); }
    catch (error) { if (generation === this.generation) this.setState("down", asError(error).message); throw error; }
  }

  async stop(): Promise<void> {
    ++this.generation;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearReceiptTimer();
    this.stopHeartbeat();
    this.welcome?.reject(new Error("the connection was stopped"));
    this.welcome = null;
    for (const pending of this.requests.values()) this.finish(pending, this.lost(pending, "the connection was stopped"));
    for (const subscription of this.subscriptions.values()) subscription.reject(new Error("the subscription was cancelled"));
    this.subscriptions.clear();
    this.wireSubscriptions.clear();
    const connection = this.connection;
    this.connection = null;
    this.setState("down", "stopped");
    if (connection) {
      await connection.close(1000, "the window closed").catch(() => undefined);
      connection.dispose();
    }
  }

  request(method: Method, payload: JsonValue, options: RequestOptions = {}): Promise<Response> {
    if (!this.connection || this.state !== "live") return Promise.reject(new Error("the daemon is not connected"));
    const capabilityError = this.capabilityError(method, payload);
    if (capabilityError !== null) return Promise.reject(new DaemonUnsupportedCapability(capabilityError));
    if (this.requests.size >= 128) return Promise.reject(new Error("too many pending daemon requests"));
    const commandId = options.commandId ?? randomUUID();
    const requestId = randomUUID();
    return new Promise<Response>((resolve, reject) => {
      const timeoutMs = options.timeoutMs ?? this.options.requestTimeoutMs ?? 30_000;
      const pending: Pending = {
        requestId, commandId, method, payload, mutation: ACTION_METHOD_SET.has(method),
        sent: false, storeId: this.storeId!, accepted: false, onAccepted: options.onAccepted, resolve, reject,
        timer: setTimeout(() => {
          this.finish(pending, pending.mutation && pending.sent
            ? new DaemonTimeout(`no answer to ${method} within ${timeoutMs} ms`, commandId)
            : new Error(`no answer to ${method} within ${timeoutMs} ms`));
          /* A timeout may mean this socket stopped moving frames while its
           * native pings still flow. Ask it to prove itself now rather than
           * waiting for the next scheduled heartbeat; a healthy daemon answers
           * in milliseconds and a wedged one is replaced. */
          this.probeHeartbeat();
        }, timeoutMs),
      };
      this.requests.set(requestId, pending);
      this.sendAttempt(pending);
    });
  }

  private sendAttempt(pending: Pending): void {
    const connection = this.connection;
    void this.write({ kind: "request", request: {
      requestId: pending.requestId, commandId: pending.commandId, method: pending.method, payload: pending.payload,
    } }, () => {
      if (this.requests.get(pending.requestId) !== pending) throw new Error("request already ended");
      pending.sent = true;
    }).catch(error => {
      // A rejection from a socket this connection replaced belongs to the old
      // socket: tearing down the replacement would turn one failure into a loop.
      if (this.connection !== connection) return;
      // A transport rejection after entering write is ambiguous. Keep the action
      // pending for receipt reconciliation; never turn it into a fresh action.
      if (!pending.sent || !pending.mutation) this.finish(pending, asError(error));
      else if (connection !== null) this.dropConnection(connection, asError(error).message);
    });
  }

  subscribe(id: string, scope: Scope): Promise<void> {
    if (this.subscriptions.has(id)) return Promise.reject(new Error(`subscription ${id} is already open`));
    if (!this.connection || this.state !== "live") return Promise.reject(new Error("the daemon is not connected"));
    return new Promise<void>((resolve, reject) => {
      const subscription: Subscription = { id, wireId: "", scope, cursor: null,
        synchronized: false, resyncs: 0, drops: 0, resolve, reject };
      this.subscriptions.set(id, subscription);
      void this.sendSubscribe(subscription).catch(error => {
        this.unsubscribe(id);
        reject(asError(error));
      });
    });
  }

  unsubscribe(id: string): void {
    const subscription = this.subscriptions.get(id);
    if (!subscription) return;
    subscription.reject(new Error("the subscription was cancelled"));
    this.subscriptions.delete(id);
    this.wireSubscriptions.delete(subscription.wireId);
    if (this.connection) void this.write({ kind: "unsubscribe", subscriptionId: subscription.wireId }).catch(() => undefined);
  }

  private setState(state: ConnectionState, detail: string): void {
    this.state = state;
    this.options.onState?.(state, detail);
  }

  /** Arms the next proof that this socket still moves a frame each way. */
  private startHeartbeat(connection: WebSocketConnection): void {
    this.stopHeartbeat();
    if (this.connection !== connection || this.state !== "live") return;
    this.scheduleHeartbeat(connection);
  }

  private scheduleHeartbeat(connection: WebSocketConnection): void {
    this.heartbeatTimer = setTimeout(
      () => this.sendHeartbeat(connection),
      this.options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS,
    );
  }

  private sendHeartbeat(connection: WebSocketConnection): void {
    this.heartbeatTimer = null;
    if (this.connection !== connection || this.state !== "live" || this.heartbeatAtMs !== null) return;
    const atMs = Date.now();
    const timeoutMs = this.options.heartbeatTimeoutMs ?? HEARTBEAT_TIMEOUT_MS;
    this.heartbeatAtMs = atMs;
    this.heartbeatDeadline = setTimeout(() => {
      this.heartbeatDeadline = null;
      if (this.heartbeatAtMs !== atMs) return;
      this.heartbeatAtMs = null;
      if (this.connection !== connection || this.state !== "live") return;
      this.dropConnection(connection, `the daemon did not answer a heartbeat within ${timeoutMs} ms`);
    }, timeoutMs);
    /* The probe shares the serialized write path with every request. Its write
     * settling is not the answer — a pong through the read loop is — so a stuck
     * write chain still expires this deadline. */
    void this.write({ kind: "ping", atMs }).catch(() => undefined);
  }

  /** Probes immediately when a request times out and no heartbeat is in flight,
   * so a wedged socket is replaced without waiting a whole interval. */
  private probeHeartbeat(): void {
    const connection = this.connection;
    if (connection === null || this.state !== "live" || this.heartbeatAtMs !== null) return;
    if (this.heartbeatTimer !== null) clearTimeout(this.heartbeatTimer);
    this.sendHeartbeat(connection);
  }

  private notePong(atMs: number): void {
    if (this.heartbeatAtMs !== atMs) return;
    this.heartbeatAtMs = null;
    if (this.heartbeatDeadline !== null) clearTimeout(this.heartbeatDeadline);
    this.heartbeatDeadline = null;
    const connection = this.connection;
    if (connection !== null && this.state === "live") this.scheduleHeartbeat(connection);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) clearTimeout(this.heartbeatTimer);
    if (this.heartbeatDeadline !== null) clearTimeout(this.heartbeatDeadline);
    this.heartbeatTimer = null;
    this.heartbeatDeadline = null;
    this.heartbeatAtMs = null;
  }

  private write(frame: ClientFrame, starting?: () => void): Promise<void> {
    const connection = this.connection;
    if (!connection) return Promise.reject(new Error("the daemon is not connected"));
    const text = JSON.stringify(frame);
    const next = this.writeTail.then(() => {
      if (this.connection !== connection) throw new Error("the connection was replaced");
      starting?.();
      return connection.write(text);
    });
    this.writeTail = next.catch(() => undefined);
    return next;
  }

  private async open(generation: number): Promise<Welcome> {
    this.stopHeartbeat();
    this.setState("connecting", "asking for a ticket");
    const { endpoint, ticket } = await this.options.ticket();
    if (generation !== this.generation) throw new Error("connection cancelled while obtaining a ticket");
    const connection = this.options.open
      ? await this.options.open(endpoint, ticket)
      : await connect(`ws://${endpoint}/ws?ticket=${encodeURIComponent(ticket)}`);
    if (generation !== this.generation) {
      connection.dispose();
      throw new Error("connection cancelled while opening a socket");
    }
    this.connection = connection;
    this.writeTail = Promise.resolve();
    let timer: ReturnType<typeof setTimeout>;
    let handshake: NonNullable<typeof this.welcome>;
    const greeted = new Promise<Welcome>((resolve, reject) => {
      this.welcome = handshake = { resolve, reject };
      timer = setTimeout(() => reject(new Error("the daemon handshake timed out")), 8_000);
    });
    void this.readLoop(connection, generation);
    // Handle both failures without leaving a rejected welcome promise unobserved.
    try {
      const [, welcome] = await Promise.all([
        this.write({ kind: "hello", hello: { protocolVersion: PROTOCOL_VERSION, clientVersion: "nexo-gui", capabilities: ["submissionProgress"] } }),
        greeted,
      ]);
      if (generation !== this.generation || this.connection !== connection) throw new Error("connection cancelled during handshake");
      if (welcome.protocolVersion !== PROTOCOL_VERSION) throw new Error("unsupported daemon protocol");
      if (this.storeId !== null && this.storeId !== welcome.store.storeId) {
        for (const subscription of this.subscriptions.values()) subscription.cursor = null;
        this.options.onStoreChanged?.();
        for (const pending of this.requests.values()) this.finish(pending, this.lost(pending, "the daemon store changed"));
      }
      this.storeId = welcome.store.storeId;
      this.capabilities = new Set(welcome.capabilities);
      this.setState("live", endpoint);
      this.startHeartbeat(connection);
      return welcome;
    } catch (error) {
      if (this.connection === connection) this.connection = null;
      connection.dispose();
      throw error;
    } finally {
      clearTimeout(timer!);
      if (this.welcome === handshake!) this.welcome = null;
    }
  }

  private async readLoop(connection: WebSocketConnection, generation: number): Promise<void> {
    let detail = "the socket ended";
    try {
      for (;;) {
        const message = await connection.read();
        if (this.connection !== connection || generation !== this.generation) return;
        if (message === null) break;
        if (typeof message !== "string") throw new Error("the daemon sent a binary frame");
        this.handle(decodeServerFrame(message));
      }
    } catch (error) { detail = asError(error).message; }
    if (generation !== this.generation) return;
    this.dropConnection(connection, detail);
  }

  /** Ends one live socket and starts the reconnect, whether the read loop
   * failed or a heartbeat went unanswered. The old read loop may never settle;
   * this is what replaces a connection whose socket is silently stuck. */
  private dropConnection(connection: WebSocketConnection, detail: string): void {
    if (this.connection !== connection) return;
    this.connection = null;
    this.clearReceiptTimer();
    this.stopHeartbeat();
    connection.dispose();
    if (this.welcome) { this.welcome.reject(new Error(detail)); return; }
    for (const pending of this.requests.values()) {
      if (!pending.mutation || !pending.sent) this.finish(pending, this.lost(pending, detail));
    }
    for (const subscription of this.subscriptions.values()) {
      subscription.synchronized = false;
      /* A socket that ended before this subscription's first view is not a resume:
       * nothing was read, so reconnecting asks for the whole thing again. Counting
       * those is what tells "the daemon keeps refusing this view" apart from "a link
       * wobbled once". */
      if (subscription.cursor === null) subscription.drops += 1;
    }
    this.scheduleReconnect(this.generation, 0, detail);
  }

  private scheduleReconnect(generation: number, attempt: number, detail: string, failure?: Error): void {
    if (generation !== this.generation) return;
    if (failure !== undefined && this.options.shouldReconnect !== undefined && !this.options.shouldReconnect(failure)) {
      this.clearReceiptTimer();
      for (const pending of this.requests.values()) {
        this.finish(pending, this.lost(pending, failure.message));
      }
      for (const subscription of this.subscriptions.values()) {
        subscription.reject(failure);
      }
      this.subscriptions.clear();
      this.wireSubscriptions.clear();
      this.setState("down", failure.message);
      return;
    }
    const max = this.options.reconnectMaxMs ?? 30_000;
    const base = Math.min((this.options.reconnectBaseMs ?? 250) * 2 ** Math.min(attempt, 20), max);
    const wait = Math.min(Math.round(base * (0.8 + Math.random() * 0.4)), max);
    this.setState("reconnecting", `${detail}; retrying in ${wait} ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (generation !== this.generation) return;
      void this.open(generation).then(() => {
        for (const subscription of this.subscriptions.values()) {
          if (subscription.drops > MAX_SUBSCRIPTION_DROPS) {
            subscription.reject(new Error(
              "the daemon dropped the connection before this view could be read",
            ));
            this.unsubscribe(subscription.id);
            continue;
          }
          void this.sendSubscribe(subscription).catch(error => subscription.reject(asError(error)));
        }
        void this.reconcile(generation);
      }).catch(error => {
        const nextError = asError(error);
        this.scheduleReconnect(generation, attempt + 1, nextError.message, nextError);
      });
    }, wait);
  }

  private sendSubscribe(subscription: Subscription): Promise<void> {
    if (subscription.wireId) {
      this.wireSubscriptions.delete(subscription.wireId);
      void this.write({ kind: "unsubscribe", subscriptionId: subscription.wireId }).catch(() => undefined);
    }
    subscription.wireId = randomUUID();
    subscription.synchronized = false;
    this.wireSubscriptions.set(subscription.wireId, subscription);
    return this.write({ kind: "subscribe", subscribe: {
      subscriptionId: subscription.wireId, scope: subscription.scope,
      storeId: this.storeId, cursor: subscription.cursor,
    } });
  }

  private apply(events: ThreadEvent[]): void {
    if (this.options.onUpdate) this.options.onUpdate(events);
    else for (const event of events) this.options.onEvent?.(event);
  }

  private handle(frame: ServerFrame): void {
    switch (frame.kind) {
      case "welcome": this.welcome?.resolve(frame.welcome); return;
      case "versionUnsupported": this.welcome?.reject(new Error(frame.error.message)); return;
      case "accepted": {
        const accepted = frame.accepted;
        const pending = this.requests.get(accepted.requestId);
        if (pending?.method === "threads.submit" && pending.sent && !pending.accepted
            && pending.commandId === accepted.commandId) {
          pending.accepted = true;
          // An observer cannot change whether a durable command gets reconciled.
          try { pending.onAccepted?.(accepted); } catch { /* Keep waiting for the final response. */ }
        }
        return;
      }
      case "response": {
        const pending = this.requests.get(frame.response.requestId);
        if (pending && pending.commandId === frame.response.commandId) this.finish(pending, frame.response);
        return;
      }
      case "pong": this.notePong(frame.atMs); return;
    }
    const view = frame.kind === "snapshot" ? frame.snapshot : frame.kind === "replay" ? frame.replay
      : frame.kind === "update" ? frame.update : frame.kind === "synchronized" ? frame.synchronized : frame.resyncRequired;
    const subscription = this.wireSubscriptions.get(view.subscriptionId);
    if (!subscription || view.storeId !== this.storeId) return;
    switch (frame.kind) {
      case "snapshot":
        this.options.onSnapshot?.(frame.snapshot);
        subscription.cursor = frame.snapshot.throughSeq;
        break;
      case "replay":
        if (subscription.cursor === null || frame.replay.fromSeq !== subscription.cursor || frame.replay.truncated)
          throw new Error("the daemon replay does not continue this subscription");
        this.apply(frame.replay.events);
        subscription.cursor = frame.replay.throughSeq;
        break;
      case "update":
        if (!subscription.synchronized || subscription.cursor === null) throw new Error("live update before initialization");
        if (frame.update.throughSeq <= subscription.cursor) break;
        this.apply(frame.update.events.filter(event => event.seq > subscription.cursor!));
        subscription.cursor = frame.update.throughSeq;
        break;
      case "synchronized":
        if (subscription.cursor !== frame.synchronized.throughSeq) throw new Error("synchronization does not match the applied view");
        subscription.synchronized = true;
        subscription.resyncs = 0;
        subscription.drops = 0;
        subscription.resolve();
        break;
      case "resyncRequired":
        subscription.cursor = null;
        subscription.synchronized = false;
        this.options.onResync?.(subscription.id, frame.resyncRequired.reason);
        if (++subscription.resyncs > 2) {
          subscription.reject(new Error("the daemon repeatedly refused this subscription"));
          this.unsubscribe(subscription.id);
        } else void this.sendSubscribe(subscription).catch(error => subscription.reject(asError(error)));
        break;
    }
  }

  /** Read receipts before considering a retry. Only received is provably before
   * side effects; dispatching remains attached, and unknown is never resent. */
  private async reconcile(generation: number, connection = this.connection): Promise<void> {
    for (const pending of Array.from(this.requests.values()).filter(p => p.mutation && p.sent)) {
      if (generation !== this.generation || this.connection !== connection || this.state !== "live") return;
      if (this.requests.get(pending.requestId) !== pending) continue;
      try {
        const answer = await this.request("commands.get", { commandId: pending.commandId });
        if (this.requests.get(pending.requestId) !== pending) continue;
        if (!answer.ok) continue;
        if (answer.data === null) {
          this.finish(pending, this.lost(pending, "the daemon has no receipt for the sent action"));
          continue;
        }
        const receipt = checkReceipt(answer.data);
        if (receipt.commandId !== pending.commandId || receipt.method !== pending.method)
          throw new Error("receipt does not match the action");
        if (receipt.state === "unknown") this.finish(pending, this.lost(pending, "the daemon cannot establish the action's outcome"));
        else if (receipt.response) this.finish(pending, { ...receipt.response, requestId: pending.requestId });
        else if (receipt.state === "received" && !pending.accepted) {
          this.requests.delete(pending.requestId);
          pending.requestId = randomUUID();
          this.requests.set(pending.requestId, pending);
          this.sendAttempt(pending);
        }
      } catch { /* Disconnect/timeouts leave the original action's deadline intact. */ }
    }
    if (generation === this.generation && this.connection === connection && this.state === "live" && Array.from(this.requests.values()).some(p => p.mutation && p.sent)) {
      this.clearReceiptTimer();
      this.receiptTimer = setTimeout(() => {
        this.receiptTimer = null;
        void this.reconcile(generation, connection);
      }, 250);
    }
  }

  private lost(pending: Pending, detail: string): Error {
    return pending.mutation && pending.sent ? new DaemonOutcomeUnknown(detail, pending.commandId) : new Error(detail);
  }
  private finish(pending: Pending, result: Error | Response): void {
    if (this.requests.get(pending.requestId) !== pending) return;
    this.requests.delete(pending.requestId);
    clearTimeout(pending.timer);
    if (result instanceof Error) pending.reject(result); else pending.resolve(result);
  }
}

/** Native bootstrap owns credentials; the GUI receives only a one-use ticket. */
export async function ticketFromBootstrap(bootstrap: { ticket(): string | Promise<string> }): Promise<Ticket> {
  const answer = JSON.parse(await bootstrap.ticket()) as { ok?: boolean; code?: string; endpoint?: string; ticket?: string };
  if (!answer.ok || !answer.endpoint || !answer.ticket) throw new Error(`the daemon gave no ticket (${answer.code ?? "no answer"})`);
  return { endpoint: answer.endpoint, ticket: answer.ticket };
}
