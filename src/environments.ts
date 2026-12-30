/** The environments this window can use, and the connection to each one.
 *
 * This computer is the environment `local`. A saved SSH target is another one;
 * both run the same daemon, so projects, threads and Pi settings are created on
 * the environment that owns them and commands are routed back to it. Nothing here
 * picks "the current environment": the environment is a property of the row or of
 * the draft being created.
 *
 * The native side owns the SSH tunnel and the remote token
 * (`nexo-core::remote`, `~/.nexo/environments.json`). This module owns the
 * DaemonClient for each environment, mirrors its connection state for the UI, and
 * feeds each client's snapshots and events into the shared projection tagged with
 * that environment's id.
 */

import { Bootstrap, RemoteEnvironments } from "nexo/native";
import { Storage, signal } from "nsh";
import { localDaemon } from "./platform";
import { t } from "nsh/i18n";
import { DaemonClient } from "./daemonClient";
import type { ConnectionState, Ticket } from "./daemonClient";
import { DaemonCommands } from "./daemonCommands";
import { applyEvents, applySnapshot, clearProjection } from "./daemonProjection";
import type { EnvironmentId } from "./threads";
import type { Snapshot, ThreadEvent, ResyncReason } from "./protocol";

/** This computer. Always present, never removable. */
export const LOCAL_ENVIRONMENT: EnvironmentId = "local";
/** The old single-environment selection. Read only to clear it after this model. */
export const ACTIVE_ENVIRONMENT_STORAGE_KEY = "active_environment";

/** How a tunnel is doing, as the native list reports it. */
export type ForwardState = "idle" | "connected";

/** What a remote connection reports while it prepares its daemon. */
export type EnvironmentStage =
  | "connecting"
  | "checking"
  | "downloading"
  | "installing"
  | "starting"
  | "forwarding";

/** One saved SSH or paired LAN HTTP environment. */
export type RemoteEnvironment = {
  /** How ssh reaches it: a `Host` from `~/.ssh/config`, `user@host`, or `http:<envId>`. */
  target: string;
  /** Which transport connects to this machine's daemon. */
  transport?: "ssh" | "http" | "relay";
  forward: ForwardState;
  /** The local loopback endpoint while its forward is up. */
  endpoint: string;
  /** What the rows call it. Empty reads as the target. */
  name: string;
  /** The named key this machine signs in with (a phone has no ssh config). */
  keyId: string;
  /** Another saved machine it is reached through. */
  via: string;
  /** Whether the machine already has a password saved, so the editor may keep it. */
  hasPassword: boolean;
  /** Whether the machine carries its own key from before the key list existed. */
  hasInlineKey: boolean;
  /** The host key it was trusted with, `SHA256:…`, empty until first contact. */
  hostKey: string;
  /** On a device without an ssh config, the machine the account names. */
  host?: string;
  port?: number;
  user?: string;
};

/** One Nexo host discovered on the local network via mDNS. */
export type DiscoveredLanHost = {
  environmentId: string;
  name: string;
  host: string;
  port: number;
  version: string;
  protocolVersion: number;
};

/** One named host in `~/.ssh/config`, offered when adding an environment. */
export type SshHost = {
  alias: string;
  aliases: string[];
  hostname: string;
  user: string;
};

/** What the window needs to draw an environment and route work to it. */
export type EnvironmentSession = {
  id: EnvironmentId;
  /** `null` for this computer. */
  target: string | null;
  label: string;
  status: ConnectionState;
  /** The daemon's own words about a failed connection, empty while it is fine. */
  error: string;
  /** The daemon's working directory on its machine. A thread with no project
   * starts there, and a remote environment never borrows this computer's path. */
  workingDirectory: string;
  /** Whether this environment has a checkout the window may register without being
   * asked. This computer does: it was launched in one. Another machine's daemon
   * reports its home directory, which is not a project the user chose. */
  implicitProject: boolean;
  /** The daemon preparation step while a remote connection is being made. Empty
   * whenever the environment is not connecting. */
  stage: EnvironmentStage | "";
  commands: DaemonCommands | null;
};

type EnvironmentAnswer = {
  ok?: boolean;
  code?: string;
  message?: string;
  endpoint?: string;
  ticket?: string;
  expiresInSeconds?: number;
  /** The row the save produced, which is a different id when its address moved. */
  target?: string;
  environments?: Array<{ target?: unknown; state?: unknown; endpoint?: unknown }>;
};

/** What the app wants to hear about, without this module knowing the app. */
export type EnvironmentHooks = {
  onSnapshot?: (id: EnvironmentId, snapshot: Snapshot) => void;
  onUpdate?: (id: EnvironmentId, events: ThreadEvent[]) => void;
  onState?: (id: EnvironmentId, state: ConnectionState, detail: string) => void;
  onStoreChanged?: (id: EnvironmentId) => void;
  onResync?: (id: EnvironmentId, reason: ResyncReason) => void;
};

const native = new RemoteEnvironments();
const bootstrap = new Bootstrap();

const saved = signal<RemoteEnvironment[]>([]);
const hosts = signal<SshHost[]>([]);
/** This computer's own environment, where the device runs a daemon. A phone
 * controls other machines and has none, so its map starts empty. */
const sessions = signal<Record<EnvironmentId, EnvironmentSession>>(
  localDaemon
    ? {
        [LOCAL_ENVIRONMENT]: {
          id: LOCAL_ENVIRONMENT,
          target: null,
          label: t("environment.thisMac"),
          status: "idle",
          error: "",
          workingDirectory: "",
          implicitProject: true,
          stage: "",
          commands: null,
        },
      }
    : {},
);
const busy = signal<string | null>(null);
const error = signal<string | null>(null);
const draft = signal("");
const discovered = signal<DiscoveredLanHost[]>([]);
const scanning = signal(false);
const lanErr = signal<string | null>(null);
let hooks: EnvironmentHooks = {};
const clients = new Map<EnvironmentId, DaemonClient>();
const generations = new Map<EnvironmentId, number>();
const retryTimers = new Map<EnvironmentId, ReturnType<typeof setTimeout>>();

/** Reconnect backoff bounds for remote environments (startup and post-live). */
export const ENVIRONMENT_RECONNECT_BASE_MS = 250;
export const ENVIRONMENT_RECONNECT_MAX_MS = 30_000;

/** Error codes that require user action rather than automatic retrying. */
const NON_RETRYABLE_CODES = new Set([
  "AUTH_REFUSED",
  "HOST_KEY_CHANGED",
  "HOST_KEY_REFUSED",
  "CANCELLED",
  "UNSUPPORTED",
  "ENVIRONMENT_REFUSED",
  "KEY_REFUSED",
  "BAD_STATE_DIR",
  "ENVIRONMENTS_UNREADABLE",
]);

/** OpenSSH stderr and protocol-version messages that will keep failing until fixed. */
const NON_RETRYABLE_MESSAGE_PATTERNS: ReadonlyArray<RegExp> = [
  /permission denied/i,
  /host key verification failed/i,
  /remote host identification has changed/i,
  /authentication failed/i,
  /bad configuration option/i,
  /no such identity/i,
  /unsupported daemon protocol/i,
];

/** A connection error carrying the native error code when one was reported. */
export class EnvironmentConnectError extends Error {
  readonly code: string;
  constructor(message: string, code = "REMOTE_FAILED") {
    super(message);
    this.code = code;
  }
}

/** Whether a failed connection attempt is likely transient (network/tunnel/daemon)
 * and worth retrying automatically, as opposed to an auth, host-key or config refusal. */
export function isRetryableEnvironmentError(error: unknown): boolean {
  if (error instanceof EnvironmentConnectError && NON_RETRYABLE_CODES.has(error.code)) {
    return false;
  }
  const message = error instanceof Error ? error.message : String(error);
  return !NON_RETRYABLE_MESSAGE_PATTERNS.some((pattern) => pattern.test(message));
}

/** Exponential backoff capped at `maxMs`, shared by startup and live reconnects. */
export function environmentReconnectDelayMs(
  attempt: number,
  baseMs = ENVIRONMENT_RECONNECT_BASE_MS,
  maxMs = ENVIRONMENT_RECONNECT_MAX_MS,
): number {
  return Math.min(baseMs * 2 ** Math.min(Math.max(0, attempt), 20), maxMs);
}

function clearRetryTimer(id: EnvironmentId): void {
  const timer = retryTimers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    retryTimers.delete(id);
  }
}

/** The app registers what it wants to do when an environment answers. */
export function setEnvironmentHooks(next: EnvironmentHooks): void {
  hooks = next;
}

function parse(text: string): EnvironmentAnswer {
  try {
    return JSON.parse(text) as EnvironmentAnswer;
  } catch {
    return { ok: false, code: "BAD_ANSWER", message: text };
  }
}

function forwardOf(row: {
  target?: unknown;
  transport?: unknown;
  state?: unknown;
  endpoint?: unknown;
  host?: unknown;
  port?: unknown;
  user?: unknown;
  name?: unknown;
  keyId?: unknown;
  via?: unknown;
  hasPassword?: unknown;
  hasInlineKey?: unknown;
  hostKey?: unknown;
}): RemoteEnvironment | null {
  if (typeof row.target !== "string" || row.target === "") return null;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const transport =
    row.transport === "http" || row.target.startsWith("http:")
      ? "http"
      : row.transport === "relay" || row.target.startsWith("relay:")
        ? "relay"
        : "ssh";
  return {
    target: row.target,
    transport,
    forward: row.state === "connected" ? "connected" : "idle",
    endpoint: typeof row.endpoint === "string" ? row.endpoint : "",
    name: text(row.name),
    keyId: text(row.keyId),
    via: text(row.via),
    hasPassword: row.hasPassword === true,
    hasInlineKey: row.hasInlineKey === true,
    hostKey: text(row.hostKey),
    host: typeof row.host === "string" ? row.host : undefined,
    port: typeof row.port === "number" ? row.port : undefined,
    user: typeof row.user === "string" ? row.user : undefined,
  };
}

/** What a machine's rows call it: its name, or its address. */
export function environmentLabelOf(row: RemoteEnvironment): string {
  return row.name === "" ? row.target : row.name;
}

function patchSession(id: EnvironmentId, patch: Partial<EnvironmentSession>): void {
  const current = sessions()[id];
  if (current === undefined) return;
  sessions.set({ ...sessions(), [id]: { ...current, ...patch } });
}


/** Saves a session entry for one saved target, keeping a live one's state. */
function ensureSession(target: string): EnvironmentSession {
  const current = sessions()[target];
  if (current !== undefined) return current;
  const next: EnvironmentSession = {
    id: target,
    target,
    label: target,
    status: "idle",
    error: "",
    workingDirectory: "",
    implicitProject: false,
    stage: "",
    commands: null,
  };
  sessions.set({ ...sessions(), [target]: next });
  return next;
}

/* ------------------------------------------------------------------- list ---- */

/** The saved remote environments, as the dialog draws them. */
export function remoteEnvironmentList(): RemoteEnvironment[] {
  return saved();
}

/** Every environment this window can use, This Mac first. */
export function environmentSessions(): EnvironmentSession[] {
  const all = sessions();
  return [all[LOCAL_ENVIRONMENT], ...saved().map((row) => all[row.target])]
    .filter((session): session is EnvironmentSession => session !== undefined);
}

/** One environment's session, or `null` when it is neither local nor saved. */
export function environmentSession(id: EnvironmentId): EnvironmentSession | null {
  return sessions()[id] ?? null;
}

/** The commands for one environment, `null` until its daemon answers. */
export function commandsForEnvironment(id: EnvironmentId): DaemonCommands | null {
  const session = sessions()[id];
  return session?.status === "live" ? session.commands : null;
}

/** Whether the environment has a live socket right now. */
export function environmentReady(id: EnvironmentId): boolean {
  return sessions()[id]?.status === "live";
}

/** Seeds or updates an environment session in UI probes without touching native storage. */
export function noteEnvironmentSessionForTest(
  id: EnvironmentId,
  status: ConnectionState,
  options: { label?: string; error?: string } = {},
): void {
  const label = options.label ?? sessions()[id]?.label ?? id;
  if (id !== LOCAL_ENVIRONMENT && !saved().some((row) => row.target === id)) {
    saved.set([
      ...saved(),
      {
        target: id,
        transport: id.startsWith("http:") ? "http" : id.startsWith("relay:") ? "relay" : "ssh",
        forward: status === "live" ? "connected" : "idle",
        endpoint: "",
        name: label,
        keyId: "",
        via: "",
        hasPassword: false,
        hasInlineKey: false,
        hostKey: "",
      },
    ]);
  }
  const existing = sessions()[id];
  sessions.set({
    ...sessions(),
    [id]: {
      id,
      target: id === LOCAL_ENVIRONMENT ? null : id,
      label,
      status,
      error: options.error ?? "",
      workingDirectory: existing?.workingDirectory ?? "",
      implicitProject: existing?.implicitProject ?? id === LOCAL_ENVIRONMENT,
      stage: "",
      commands: existing?.commands ?? null,
    },
  });
}

/** One saved machine, by its id, with the fields the editor needs. */
export function remoteEnvironment(target: string): RemoteEnvironment | null {
  return saved().find((row) => row.target === target) ?? null;
}

/** The named hosts in `~/.ssh/config`. */
export function sshHosts(): SshHost[] {
  return hosts();
}

/** Whether an add or remove is in flight, so its button cannot be pressed twice. */
export function environmentBusy(): string | null {
  return busy();
}

/** The native refusal, kept until the next add. */
export function environmentError(): string | null {
  return error();
}

/** The target being typed. */
export function environmentDraft(): string {
  return draft();
}

/** The text typed into the add field, which retires the refusal it is fixing. */
export function noteEnvironmentDraft(value: string): void {
  draft.set(value);
  error.set(null);
}

/** Re-reads the saved environments and the ssh config. Cheap: two small files. */
export function refreshEnvironments(): void {
  const answer = parse(native.list());
  if (!answer.ok) {
    error.set(answer.message ?? t("errors.environmentList"));
    return;
  }
  const rows = (answer.environments ?? [])
    .map(forwardOf)
    .filter((row): row is RemoteEnvironment => row !== null);
  saved.set(rows);
  for (const row of rows) {
    ensureSession(row.target);
    // The row's name is what every label uses; an address with no name stays
    // the address it always was.
    const label = environmentLabelOf(row);
    if (sessions()[row.target]?.label !== label) patchSession(row.target, { label });
  }
  // A target removed in another window loses its session and socket here too.
  for (const id of Object.keys(sessions())) {
    if (id === LOCAL_ENVIRONMENT) continue;
    if (!rows.some((row) => row.target === id)) void stopEnvironment(id);
  }
  try {
    const parsed = JSON.parse(native.hosts()) as unknown;
    hosts.set(
      Array.isArray(parsed)
        ? parsed
            .map((entry) => entry as Partial<SshHost>)
            .filter((entry): entry is SshHost => typeof entry.alias === "string" && entry.alias !== "")
            .map((entry) => ({
              alias: entry.alias,
              aliases: Array.isArray(entry.aliases) ? entry.aliases.filter((a) => typeof a === "string") : [],
              hostname: typeof entry.hostname === "string" ? entry.hostname : "",
              user: typeof entry.user === "string" ? entry.user : "",
            }))
        : [],
    );
  } catch {
    hosts.set([]);
  }
}

/** A fresh open of the dialog: the list and the ssh config, with the previous
 * open's draft and refusal gone. */
export function beginEnvironments(): void {
  draft.set("");
  error.set(null);
  busy.set(null);
  refreshEnvironments();
}

/** Saves one target, from an ssh config row or the field. */
export function addEnvironment(target: string): void {
  const named = target.trim();
  if (named === "" || busy() !== null) return;
  busy.set(named);
  error.set(null);
  const answer = parse(native.add(named));
  busy.set(null);
  if (!answer.ok) {
    error.set(answer.message ?? t("errors.couldNotAdd", { target: named }));
    return;
  }
  draft.set("");
  refreshEnvironments();
  ensureSession(named);
  void startEnvironment(named);
}

/** Forgets one environment and closes its socket and forward. */
export function removeEnvironment(target: string): void {
  if (busy() !== null) return;
  busy.set(target);
  error.set(null);
  const answer = parse(native.remove(target));
  busy.set(null);
  if (!answer.ok) {
    error.set(answer.message ?? t("errors.couldNotRemove", { target }));
    return;
  }
  void stopEnvironment(target);
  const next = { ...sessions() };
  delete next[target];
  sessions.set(next);
  clearProjection(target);
  refreshEnvironments();
}

/** A machine as the sheet edits it. `previous` names the row being edited, which
 * is empty for a new machine. A credential left empty keeps the saved one. */
export type MachineDraft = {
  name: string;
  host: string;
  port: number;
  user: string;
  password: string;
  privateKey: string;
  passphrase: string;
  /** The named key it signs in with, empty when it uses a password. */
  keyId: string;
  /** Another saved machine it is reached through, empty when it is direct. */
  via: string;
};

/** Saves a whole account — host, port, user and one secret — as a device without
 * an ssh config names a machine. The native side refuses what cannot connect and
 * says why; the list, the new session and its first connection follow. */
export function saveEnvironment(previous: string | null, account: MachineDraft): void {
  if (busy() !== null) return;
  busy.set(account.host);
  error.set(null);
  const answer = parse(native.saveAccount(previous ?? "", JSON.stringify(account)));
  busy.set(null);
  if (!answer.ok) {
    error.set(answer.message ?? t("errors.machineSave", { host: account.host }));
    return;
  }
  // The id is whatever the native side saved: changing the address changes it,
  // and the shell follows the machine to its new row rather than a second one.
  const target = typeof answer.target === "string" ? answer.target : "";
  draft.set("");
  refreshEnvironments();
  if (target !== "") {
    ensureSession(target);
    void startEnvironment(target);
  }
}

/** Forgets the host key a machine was trusted with. Its connection closes, so the
 * next look is a first contact again. */
export function forgetHostKey(target: string): void {
  if (busy() !== null) return;
  busy.set(target);
  error.set(null);
  const answer = parse(native.forgetHostKey(target));
  busy.set(null);
  if (!answer.ok) {
    error.set(answer.message ?? t("errors.keyForget", { target }));
    return;
  }
  refreshEnvironments();
}

/** Discovered Nexo hosts from the latest mDNS LAN scan. */
export function discoveredLanHosts(): DiscoveredLanHost[] {
  return discovered();
}

/** Whether an mDNS scan is currently running. */
export function lanScanning(): boolean {
  return scanning();
}

/** The latest LAN discovery or pairing error. */
export function lanError(): string | null {
  return lanErr();
}

export function clearLanError(): void {
  lanErr.set(null);
}

/** Scans the local network via mDNS for Nexo hosts advertising `_nexo._tcp.local.`. */
export async function scanLan(timeoutMs = 2_500): Promise<void> {
  if (scanning()) return;
  scanning.set(true);
  lanErr.set(null);
  try {
    const raw = await native.discoverLan(timeoutMs);
    const parsed = JSON.parse(raw) as {
      ok?: unknown;
      message?: unknown;
      hosts?: Array<{
        environmentId?: unknown;
        name?: unknown;
        host?: unknown;
        port?: unknown;
        version?: unknown;
        protocolVersion?: unknown;
      }>;
    };
    if (parsed.ok !== true) {
      lanErr.set(typeof parsed.message === "string" ? parsed.message : t("errors.lanScan"));
      return;
    }
    const hosts = Array.isArray(parsed.hosts)
      ? parsed.hosts
          .filter(
            (h): h is { environmentId: string; name?: unknown; host: string; port: number; version?: unknown; protocolVersion?: unknown } =>
              typeof h.environmentId === "string" &&
              typeof h.host === "string" &&
              typeof h.port === "number" &&
              h.port > 0,
          )
          .map((h) => ({
            environmentId: h.environmentId,
            name: typeof h.name === "string" && h.name !== "" ? h.name : h.host,
            host: h.host,
            port: h.port,
            version: typeof h.version === "string" ? h.version : "",
            protocolVersion: typeof h.protocolVersion === "number" ? h.protocolVersion : 1,
          }))
      : [];
    discovered.set(hosts);
  } catch (failure: unknown) {
    lanErr.set(failure instanceof Error ? failure.message : String(failure));
  } finally {
    scanning.set(false);
  }
}

/** Pairs with a LAN Nexo host over HTTP using a one-time pairing code. */
export async function pairLanHost(host: string, port: number, code: string, name: string): Promise<boolean> {
  if (busy() !== null) return false;
  busy.set(host);
  lanErr.set(null);
  error.set(null);
  try {
    const answer = parse(await native.pairHttp(host.trim(), Math.trunc(port), code.trim(), name.trim()));
    if (!answer.ok) {
      lanErr.set(answer.message ?? t("errors.lanPair", { host, port }));
      return false;
    }
    const target = typeof answer.target === "string" ? answer.target : "";
    refreshEnvironments();
    if (target !== "") {
      ensureSession(target);
      void startEnvironment(target);
    }
    return true;
  } catch (failure: unknown) {
    lanErr.set(failure instanceof Error ? failure.message : String(failure));
    return false;
  } finally {
    busy.set(null);
  }
}

/** Pairs with a Nexo host through an outbound relay tunnel using its relay URL and connect code. */
export async function pairRelayHost(relayUrl: string, code: string, name: string): Promise<boolean> {
  if (busy() !== null) return false;
  busy.set(relayUrl);
  lanErr.set(null);
  error.set(null);
  try {
    const answer = parse(await native.pairRelay(relayUrl.trim(), code.trim(), name.trim()));
    if (!answer.ok) {
      lanErr.set(answer.message ?? t("errors.relayPair"));
      return false;
    }
    const target = typeof answer.target === "string" ? answer.target : "";
    refreshEnvironments();
    if (target !== "") {
      ensureSession(target);
      void startEnvironment(target);
    }
    return true;
  } catch (failure: unknown) {
    lanErr.set(failure instanceof Error ? failure.message : String(failure));
    return false;
  } finally {
    busy.set(null);
  }
}

/* -------------------------------------------------------------- connecting ---- */

function setState(id: EnvironmentId, status: ConnectionState, detail = ""): void {
  patchSession(id, status === "connecting" ? { status, error: detail } : { status, error: detail, stage: "" });
  hooks.onState?.(id, status, detail);
}

const ENVIRONMENT_STAGES: ReadonlyArray<EnvironmentStage> = [
  "connecting",
  "checking",
  "downloading",
  "installing",
  "starting",
  "forwarding",
];

/** The local environment's directory is the one this window was launched in.
 * The daemon's own cwd is whatever it inherited when it was spawned, which a
 * reused daemon freezes long past the launch that created it — and comes back
 * as a junk project at "/". Falls back to the daemon's report only when the
 * launch directory itself is unknown. */
function localLaunchDirectory(target: string | null): string | null {
  if (target !== null) return null;
  const value = (JSON.parse(bootstrap.paths()) as { workingDirectory?: unknown }).workingDirectory;
  return typeof value === "string" && value !== "" ? value : null;
}

/** The filesystem root is not a checkout: a window launched from Finder has no
 * launch directory worth naming. Treat it as no directory at all. */
function isFilesystemRoot(path: string): boolean {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length === 0 || (parts.length === 1 && /^[A-Za-z]:$/.test(parts[0]));
}

function ensureWorkingDirectory(ensure: EnvironmentAnswer): string {
  const direct = (ensure as { workingDirectory?: unknown }).workingDirectory;
  if (typeof direct === "string") return direct;
  return (ensure as { daemon?: { readiness?: { workingDirectory?: string } } }).daemon?.readiness?.workingDirectory ?? "";
}

function environmentStage(value: string): EnvironmentStage | null {
  return (ENVIRONMENT_STAGES as ReadonlyArray<string>).includes(value) ? (value as EnvironmentStage) : null;
}

function ticketFor(id: EnvironmentId, target: string | null): () => Promise<Ticket> {
  return async () => {
    if (target === null) {
      const readiness = parse(await bootstrap.ensure());
      if (!readiness.ok) throw new Error(readiness.message ?? t("errors.startDaemon"));
      return ticketFromBootstrap();
    }
    const answer = parse(await native.ticket(target));
    if (!answer.ok || typeof answer.endpoint !== "string" || typeof answer.ticket !== "string") {
      throw new EnvironmentConnectError(answer.message ?? t("errors.noTicket", { target }), answer.code ?? "REMOTE_FAILED");
    }
    return { endpoint: answer.endpoint, ticket: answer.ticket };
  };
}

async function ticketFromBootstrap(): Promise<Ticket> {
  const answer = parse(await bootstrap.ticket());
  if (!answer.ok || typeof answer.endpoint !== "string" || typeof answer.ticket !== "string") {
    throw new Error(answer.message ?? t("errors.noTicketCode", { code: answer.code ?? t("common.unknown") }));
  }
  return { endpoint: answer.endpoint, ticket: answer.ticket };
}

function scheduleStartupReconnect(id: EnvironmentId, generation: number, attempt: number, detail: string): void {
  if (generation !== generations.get(id) || sessions()[id] === undefined) return;
  clearRetryTimer(id);
  const wait = environmentReconnectDelayMs(attempt);
  setState(id, "reconnecting", `${detail}; ${t("errors.retryingIn", { ms: wait })}`);
  const timer = setTimeout(() => {
    retryTimers.delete(id);
    if (generation !== generations.get(id) || sessions()[id] === undefined) return;
    void startEnvironment(id, attempt + 1);
  }, wait);
  retryTimers.set(id, timer);
}

/** Starts (or restarts) one environment's connection. Failures belong to that
 * environment: the others keep working, and the settings row shows its words. */
export async function startEnvironment(id: EnvironmentId, attempt = 0): Promise<void> {
  const target = id === LOCAL_ENVIRONMENT ? null : id;
  clearRetryTimer(id);
  const generation = (generations.get(id) ?? 0) + 1;
  generations.set(id, generation);
  await stopClient(id);

  const existing = sessions()[id];
  if (existing === undefined) return;
  patchSession(id, { error: "", commands: null, stage: target === null ? "" : "connecting" });
  setState(id, "connecting");

  const ensure =
    target === null
      ? parse(await bootstrap.ensure())
      : parse(
          await native.ensure(target, (value) => {
            if (generation !== generations.get(id)) return;
            const stage = environmentStage(value);
            if (stage !== null) patchSession(id, { stage });
          }),
        );
  if (generation !== generations.get(id)) return;
  if (!ensure.ok) {
    const failure = new EnvironmentConnectError(
      ensure.message ?? t("errors.couldNotReach", { label: existing.label }),
      ensure.code ?? "REMOTE_FAILED",
    );
    if (target !== null && isRetryableEnvironmentError(failure)) {
      scheduleStartupReconnect(id, generation, attempt, failure.message);
    } else {
      setState(id, "down", failure.message);
    }
    return;
  }

  const launchDirectory = localLaunchDirectory(target);
  const workingDirectory = launchDirectory ?? ensureWorkingDirectory(ensure);
  patchSession(id, { workingDirectory: isFilesystemRoot(workingDirectory) ? "" : workingDirectory });

  let commands: DaemonCommands | null = null;
  const client = new DaemonClient({
    ticket: ticketFor(id, target),
    reconnectBaseMs: ENVIRONMENT_RECONNECT_BASE_MS,
    reconnectMaxMs: ENVIRONMENT_RECONNECT_MAX_MS,
    shouldReconnect: target === null ? undefined : isRetryableEnvironmentError,
    onSnapshot: (snapshot) => {
      if (generation !== generations.get(id)) return;
      applySnapshot(snapshot, id);
      hooks.onSnapshot?.(id, snapshot);
    },
    onUpdate: (events: ThreadEvent[]) => {
      if (generation !== generations.get(id)) return;
      applyEvents(events, id);
      hooks.onUpdate?.(id, events);
    },
    onStoreChanged: () => {
      if (generation !== generations.get(id)) return;
      clearProjection(id);
      hooks.onStoreChanged?.(id);
    },
    onState: (state, detail) => {
      if (generation !== generations.get(id)) return;
      setState(id, state, state === "live" ? "" : detail);
    },
    onResync: (_subscriptionId, reason) => {
      if (generation !== generations.get(id)) return;
      patchSession(id, { error: t("errors.snapshotRequested", { reason }) });
      hooks.onResync?.(id, reason);
    },
  });
  commands = new DaemonCommands(client);
  clients.set(id, client);
  patchSession(id, { commands });
  try {
    await client.start();
    if (generation !== generations.get(id)) {
      await client.stop();
      return;
    }
    await client.subscribe(`shell:${id}`, { kind: "shell", projectId: null });
  } catch (failure: unknown) {
    if (generation !== generations.get(id)) return;
    await stopClient(id);
    const message = failure instanceof Error ? failure.message : String(failure);
    if (target !== null && isRetryableEnvironmentError(failure)) {
      scheduleStartupReconnect(id, generation, attempt, message);
    } else {
      setState(id, "down", message);
    }
  }
}

/** Starts This Mac and every saved environment, each independent of the others. */
export async function startAllEnvironments(): Promise<void> {
  refreshEnvironments();
  // The old model stored one active environment. It has no meaning now, and leaving
  // it behind would make a later launch look for a switch that no longer exists.
  void Storage.removeItem(ACTIVE_ENVIRONMENT_STORAGE_KEY).catch(() => undefined);
  const targets = [...(localDaemon ? [LOCAL_ENVIRONMENT] : []), ...saved().map((row) => row.target)];
  await Promise.all(targets.map((target) => startEnvironment(target)));
}

/** Stops one environment's socket. The remote daemon and its forward keep running:
 * the forward is process state and may be used again by the next connection. */
async function stopClient(id: EnvironmentId): Promise<void> {
  const client = clients.get(id);
  clients.delete(id);
  if (client !== null && client !== undefined) await client.stop().catch(() => undefined);
  if (sessions()[id] !== undefined) patchSession(id, { commands: null });
}

/** Stops one environment and forgets what it showed. */
export async function stopEnvironment(id: EnvironmentId): Promise<void> {
  clearRetryTimer(id);
  generations.set(id, (generations.get(id) ?? 0) + 1);
  await stopClient(id);
  if (id !== LOCAL_ENVIRONMENT) {
    clearProjection(id);
    hooks.onStoreChanged?.(id);
  }
  setState(id, "idle");
}

/** Asks an environment that went down (or is waiting to retry) to reconnect now. */
export async function retryEnvironment(id: EnvironmentId): Promise<void> {
  const session = sessions()[id];
  if (session === undefined) return;
  await startEnvironment(id, 0);
}

/** Closes every socket and every SSH forward this process owns, for window cleanup. */
export async function stopAllEnvironments(): Promise<void> {
  const ids = Object.keys(sessions());
  await Promise.all(ids.map((id) => stopEnvironment(id)));
  native.disconnectAll();
}
