// The client's side of the protocol: read a frame, and either get a typed value
// or a refusal that says where the value went wrong.
//
// The generated `protocol.ts` types are compile-time only — a WebSocket hands over
// text, and a daemon on another version can send anything. So every value crossing
// the boundary is checked here before the UI sees it. The checks are deliberately
// strict: a missing key, a sequence outside the safe integer range, or a kind this
// client does not know is a refusal, never a silent `undefined`. A client that
// guessed would render a thread that does not exist.
//
// A refusal carries a code and a path (`snapshot.transcript.messages[1].content`),
// because the UI's only sane response is "this connection is not usable" and the
// log has to say which value said so.

import type {
  Call,
  CallState,
  ClientFrame,
  CommandReceipt,
  AskOption,
  AskQuestion,
  ContentBlock,
  Dialog,
  DialogKind,
  Error as ProtocolErrorBody,
  ErrorCode,
  EventBody,
  Hello,
  ImageFile,
  JsonValue,
  LatestMessage,
  Message,
  MessageContent,
  MessageRole,
  Method,
  Model,
  PromptIntent,
  Project,
  Queue,
  Usage,
  Job,
  QueuedPrompt,
  ReceiptState,
  Request,
  Response,
  Retry,
  Run,
  RunStatus,
  StoredFile,
  Runtime,
  ThreadStatus,
  RuntimeState,
  Scope,
  ServerFrame,
  SubmissionAccepted,
  Synchronized,
  ResyncReason,
  ResyncRequired,
  Replay,
  Snapshot,
  CallImage,
  StoreInfo,
  Subscribe,
  ThreadEvent,
  ThreadFile,
  ThreadFileKind,
  Update,
  ThreadPage,
  ThreadShell,
  TranscriptPage,
  TodoItem,
  TodoList,
  TodoStatus,
  Welcome,
  SetupPhase,
  SetupStage,
  SetupStageStatus,
  WorktreeSetup,
  PathSource,
  PiProgram,
  AgentConfig,
  AgentSettings,
} from "./protocol";

/** The method table, as the wire spells it. Kept here so a decode can refuse a
 * name it was never told about without importing the generated constant. */
export const METHODS: readonly Method[] = [
  "commands.get",
  "threads.submit",
  "pi.send",
  "pi.steer",
  "pi.followUp",
  "pi.queueSteer",
  "pi.clearQueue",
  "pi.answerDialog",
  "pi.abort",
  "pi.newSession",
  "pi.switchSession",
  "pi.setSessionName",
  "pi.setModel",
  "pi.availableModels",
  "pi.setThinkingLevel",
  "pi.availableThinkingLevels",
  "pi.availableWorkModes",
  "pi.availableAgentPresets",
  "pi.setAgentPreset",
  "pi.availableCommands",
  "pi.killJob",
  "pi.availableSessions",
  "pi.forkSession",
  "pi.jobOutput",
  "pi.jobInput",
  "pi.harnessCredentials",
  "pi.setHarnessCredential",
  "pi.clearHarnessCredential",
  "pi.refreshState",
  "pi.getMessages",
  "threads.list",
  "threads.create",
  "threads.rename",
  "threads.settle",
  "threads.unsettle",
  "threads.replaceQueue",
  "threads.archive",
  "threads.unarchive",
  "threads.delete",
  "threads.pin",
  "threads.setWorkMode",
  "threads.messages",
  "threads.image",
  "threads.imageFile",
  "threads.readFile",
  "threads.searchMessages",
  "threads.searchMessage",
  "usage.list",
  "projects.register",
  "projects.list",
  "projects.browse",
  "projects.repository",
  "projects.scripts",
  "projects.saveScripts",
  "projects.delete",
  "workspace.probe",
  "workspace.branches",
  "workspace.changes",
  "workspace.files",
  "workspace.changePatch",
  "workspace.runScript",
  "workspace.deliveryStatus",
  "workspace.commit",
  "workspace.push",
  "workspace.pullRequest",
  "workspace.createWorktree",
  "workspace.removeWorktree",
  "workspace.attachWorktree",
  "terminal.list",
  "terminal.open",
  "terminal.read",
  "terminal.write",
  "terminal.resize",
  "terminal.close",
  "subscribe.shell",
  "subscribe.thread",
  "subscribe.cancel",
  "environment.info",
  "environment.ping",
  "environment.piProgram",
  "environment.setPiProgram",
  "environment.agents",
  "environment.setAgent",
];

/** The largest integer JavaScript represents exactly; a sequence past it is a
 * protocol error, not a rounding. */
export const MAX_SAFE_SEQ = 9007199254740991;

export class ProtocolViolation extends Error {
  constructor(
    readonly code: ViolationCode,
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = "ProtocolViolation";
  }
}

export type ViolationCode =
  /** The value is the wrong shape for its kind. */
  | "PROTOCOL_BAD_VALUE"
  /** A kind or method this protocol version does not define. */
  | "PROTOCOL_UNKNOWN_KIND"
  /** A sequence number JavaScript could not hold exactly. */
  | "PROTOCOL_SEQ_OUT_OF_RANGE";

function fail(path: string, what: string, code: ViolationCode = "PROTOCOL_BAD_VALUE"): never {
  throw new ProtocolViolation(code, path, `expected ${what}`);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(path, "an object");
  }
  return value as Record<string, unknown>;
}

function fieldPath(path: string, key: string): string {
  return `${path}.${key}`;
}

/** A key that must be there — `null` allowed, absence not. */
function field(object: Record<string, unknown>, key: string, path: string): unknown {
  if (!(key in object)) fail(fieldPath(path, key), "the key to be present");
  return object[key];
}

function string(value: unknown, path: string): string {
  if (typeof value !== "string") fail(path, "a string");
  return value;
}

function requiredString(object: Record<string, unknown>, key: string, path: string): string {
  const value = field(object, key, path);
  if (typeof value !== "string") fail(fieldPath(path, key), "a string");
  return value;
}

/** A string whose key may be absent, which means the value the Rust side defaults
 * to: a row written before the field existed still has to parse. */
function defaultedString(
  object: Record<string, unknown>,
  key: string,
  path: string,
  fallback: string,
): string {
  if (!(key in object)) return fallback;
  const value = object[key];
  if (value === null) return fallback;
  if (typeof value !== "string") fail(fieldPath(path, key), "a string");
  return value;
}

function optionalString(object: Record<string, unknown>, key: string, path: string): string | null {
  const value = field(object, key, path);
  if (value === null) return null;
  if (typeof value !== "string") fail(fieldPath(path, key), "a string");
  return value;
}

/** An optional string whose key may be omitted by older daemons (`#[serde(default)]`). */
function defaultedOptionalString(
  object: Record<string, unknown>,
  key: string,
  path: string,
): string | null {
  if (!(key in object)) return null;
  return optionalString(object, key, path);
}

/** An array whose key may be omitted or `null` in older protocol-v1 payloads (`#[serde(default)]`). */
function defaultedList<T>(
  object: Record<string, unknown>,
  key: string,
  path: string,
  item: (value: unknown, path: string) => T,
): T[] {
  if (!(key in object)) return [];
  const value = object[key];
  if (value === null) return [];
  return list(value, fieldPath(path, key), item);
}

/** A boolean whose key may be absent, which means the default the Rust side uses.
 *
 * The event log keeps whole payloads, so an event written before a field existed
 * still has to be replayable. That is the only reason a key may be missing here;
 * a value that is present and the wrong type is still a refusal. */
function optionalBoolean(
  object: Record<string, unknown>,
  key: string,
  path: string,
  fallback: boolean,
): boolean {
  if (!(key in object)) return fallback;
  const value = object[key];
  if (typeof value !== "boolean") fail(fieldPath(path, key), "a boolean");
  return value;
}

function boolean(object: Record<string, unknown>, key: string, path: string): boolean {
  const value = field(object, key, path);
  if (typeof value !== "boolean") fail(fieldPath(path, key), "a boolean");
  return value;
}

function number(object: Record<string, unknown>, key: string, path: string): number {
  const value = field(object, key, path);
  if (typeof value !== "number" || !Number.isFinite(value)) fail(fieldPath(path, key), "a finite number");
  return value;
}

function optionalNumber(object: Record<string, unknown>, key: string, path: string): number | null {
  const value = field(object, key, path);
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) fail(fieldPath(path, key), "a finite number");
  return value;
}

/** A number whose key may be absent, which means the null the Rust side defaults
 * to: a row written before the field existed still has to parse. */
function defaultedNumber(object: Record<string, unknown>, key: string, path: string): number | null {
  if (!(key in object)) return null;
  return optionalNumber(object, key, path);
}

/** A sequence number: a whole, non-negative integer JavaScript holds exactly. */
export function sequence(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    fail(path, "an integer JavaScript can hold exactly", "PROTOCOL_SEQ_OUT_OF_RANGE");
  }
  if (value < 0 || value > MAX_SAFE_SEQ) {
    fail(path, `a sequence between 0 and ${MAX_SAFE_SEQ}`, "PROTOCOL_SEQ_OUT_OF_RANGE");
  }
  return value;
}

function sequenceField(object: Record<string, unknown>, key: string, path: string): number {
  const value = field(object, key, path);
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    fail(fieldPath(path, key), "an integer JavaScript can hold exactly", "PROTOCOL_SEQ_OUT_OF_RANGE");
  }
  if (value < 0 || value > MAX_SAFE_SEQ) {
    fail(fieldPath(path, key), `a sequence between 0 and ${MAX_SAFE_SEQ}`, "PROTOCOL_SEQ_OUT_OF_RANGE");
  }
  return value;
}

function optionalSequence(object: Record<string, unknown>, key: string, path: string): number | null {
  const value = field(object, key, path);
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    fail(fieldPath(path, key), "an integer JavaScript can hold exactly", "PROTOCOL_SEQ_OUT_OF_RANGE");
  }
  if (value < 0 || value > MAX_SAFE_SEQ) {
    fail(fieldPath(path, key), `a sequence between 0 and ${MAX_SAFE_SEQ}`, "PROTOCOL_SEQ_OUT_OF_RANGE");
  }
  return value;
}

type EnumSpec<T extends string> = {
  readonly set: ReadonlySet<string>;
  readonly expected: string;
  readonly _type?: T;
};

function makeEnum<T extends string>(allowed: readonly T[]): EnumSpec<T> {
  return {
    set: new Set<string>(allowed),
    expected: allowed.join(", "),
  };
}

function enumValue<T extends string>(
  value: unknown,
  spec: EnumSpec<T>,
  path: string,
): T {
  const text = string(value, path);
  if (!spec.set.has(text)) {
    fail(path, `one of ${spec.expected}, got ${JSON.stringify(text)}`, "PROTOCOL_UNKNOWN_KIND");
  }
  return text as T;
}

function enumField<T extends string>(
  object: Record<string, unknown>,
  key: string,
  path: string,
  spec: EnumSpec<T>,
): T {
  const value = field(object, key, path);
  if (typeof value !== "string") fail(fieldPath(path, key), "a string");
  if (!spec.set.has(value)) {
    fail(fieldPath(path, key), `one of ${spec.expected}, got ${JSON.stringify(value)}`, "PROTOCOL_UNKNOWN_KIND");
  }
  return value as T;
}

function defaultedEnumField<T extends string>(
  object: Record<string, unknown>,
  key: string,
  path: string,
  fallback: string,
  spec: EnumSpec<T>,
): T {
  const value = defaultedString(object, key, path, fallback);
  if (!spec.set.has(value)) {
    fail(fieldPath(path, key), `one of ${spec.expected}, got ${JSON.stringify(value)}`, "PROTOCOL_UNKNOWN_KIND");
  }
  return value as T;
}

function optionalEnumField<T extends string>(
  object: Record<string, unknown>,
  key: string,
  path: string,
  spec: EnumSpec<T>,
): T | null {
  const value = field(object, key, path);
  if (value === null) return null;
  if (typeof value !== "string") fail(fieldPath(path, key), "a string");
  if (!spec.set.has(value)) {
    fail(fieldPath(path, key), `one of ${spec.expected}, got ${JSON.stringify(value)}`, "PROTOCOL_UNKNOWN_KIND");
  }
  return value as T;
}

function list<T>(value: unknown, path: string, item: (value: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) fail(path, "an array");
  const out = new Array<T>(value.length);
  for (let index = 0; index < value.length; index += 1) {
    out[index] = item(value[index], `${path}[${index}]`);
  }
  return out;
}

function optionalList<T>(
  object: Record<string, unknown>,
  key: string,
  path: string,
  item: (value: unknown, path: string) => T,
): T[] {
  const value = field(object, key, path);
  if (!Array.isArray(value)) fail(fieldPath(path, key), "an array");
  const len = value.length;
  if (len === 0) return [];
  const base = fieldPath(path, key);
  const out = new Array<T>(len);
  for (let index = 0; index < len; index += 1) {
    out[index] = item(value[index], `${base}[${index}]`);
  }
  return out;
}

function stringListField(
  object: Record<string, unknown>,
  key: string,
  path: string,
): string[] {
  const value = field(object, key, path);
  if (!Array.isArray(value)) fail(fieldPath(path, key), "an array");
  for (let index = 0; index < value.length; index += 1) {
    if (typeof value[index] !== "string") {
      fail(`${path}.${key}[${index}]`, "a string");
    }
  }
  return value as string[];
}

/* ------------------------------------------------------------------ enums ---- */

const RUN_STATUSES = makeEnum([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolledBack",
] as const);

const PROMPT_INTENTS = makeEnum(["turnStart", "queuedTurn", "steer", "promotedQueuedToSteer"] as const);
const THREAD_STATUSES = makeEnum([
  "idle",
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolledBack",
] as const);

const RUNTIME_STATES = makeEnum(["absent", "starting", "running", "waiting", "stopping", "gone"] as const);
const AGENT_KINDS = makeEnum(["pi", "dsh", "codex", "claude", "omp", "ei", "agy"] as const);
const JOB_STATUSES = makeEnum(["running", "stopping", "completed", "killed", "failed"] as const);
const TODO_STATUSES = makeEnum(["pending", "in_progress", "completed"] as const);
const DIALOG_KINDS = makeEnum(["select", "confirm", "input", "editor", "ask"] as const);
const ASK_KINDS = makeEnum(["select", "text"] as const);
const MESSAGE_ROLES = makeEnum(["user", "assistant", "system"] as const);
const CALL_STATES = makeEnum(["running", "done", "failed"] as const);
const THREAD_FILE_KINDS = makeEnum(["text", "image", "binary", "directory"] as const);
const SETUP_PHASES = makeEnum(["running", "done", "failed"] as const);
const SETUP_STAGE_STATUSES = makeEnum([
  "pending",
  "running",
  "done",
  "skipped",
  "warning",
  "failed",
] as const);
const RECEIPT_STATES = makeEnum(["received", "dispatching", "unknown", "completed", "failed"] as const);
const PATH_SOURCES = makeEnum(["inherited", "loginShell"] as const);
const RESYNC_REASONS = makeEnum(["cursorTooOld", "gapTooWide", "replayTooLarge", "storeReplaced"] as const);
const RETRIES = makeEnum(["never", "sameCommand", "newCommand"] as const);

const ERROR_CODES = makeEnum([
  "BAD_REQUEST",
  "UNKNOWN_METHOD",
  "PROTOCOL_VERSION_UNSUPPORTED",
  "UNAUTHORIZED",
  "TICKET_EXPIRED",
  "NOT_FOUND",
  "CONFLICT",
  "RUNTIME_GONE",
  "TIMEOUT",
  "OUTCOME_UNKNOWN",
  "CANCELLED",
  "CAPACITY",
  "RESYNC_REQUIRED",
  "STORE_MISMATCH",
  "UNSUPPORTED_CAPABILITY",
  "INTERNAL",
] as const);

const METHOD_ENUM = makeEnum(METHODS);

/* --------------------------------------------------------------- entities ---- */

function checkModel(value: unknown, path: string): Model {
  const object = record(value, path);
  return {
    provider: requiredString(object, "provider", path),
    id: requiredString(object, "id", path),
    name: requiredString(object, "name", path),
  };
}

/** A project, which is a checkout the daemon has been told about. */
export function checkProject(value: unknown, path = "value"): Project {
  const object = record(value, path);
  return {
    id: requiredString(object, "id", path),
    path: requiredString(object, "path", path),
    label: requiredString(object, "label", path),
  };
}

/** Where the PATH the daemon searches came from. */
export function checkPathSource(value: unknown, path = "pathSource"): PathSource {
  return enumValue(value, PATH_SOURCES, path);
}

/** Which Pi the daemon would start.
 *
 * `resolved` and `problem` are checked as a pair: a value that names a program
 * and also explains why there is none is a daemon contradicting itself, and the
 * settings dialog would have to guess which half to draw. */
export function checkPiProgram(value: unknown, path = "value"): PiProgram {
  const object = record(value, path);
  const program = {
    configured: optionalString(object, "configured", path),
    resolved: optionalString(object, "resolved", path),
    problem: optionalString(object, "problem", path),
    pathSource: enumField(object, "pathSource", path, PATH_SOURCES),
  };
  if (program.resolved === null && program.problem === null) {
    fail(path, "a reason why there is no Pi program to start");
  }
  if (program.resolved !== null && program.problem !== null) {
    fail(path, "not both a Pi program to start and a reason there is none");
  }
  return program;
}

export function checkAgentConfig(value: unknown, path = "value"): AgentConfig {
  const object = record(value, path);
  const config: AgentConfig = {
    agent: enumField(object, "agent", path, AGENT_KINDS),
    enabled: boolean(object, "enabled", path),
    binaryPath: optionalString(object, "binaryPath", path),
    resolved: optionalString(object, "resolved", path),
    problem: optionalString(object, "problem", path),
  };
  if (config.resolved === null && config.problem === null) {
    fail(path, "a reason why there is no agent program to start");
  }
  if (config.resolved !== null && config.problem !== null) {
    fail(path, "not both an agent program to start and a reason there is none");
  }
  return config;
}

export function checkAgentSettings(value: unknown, path = "value"): AgentSettings {
  const object = record(value, path);
  return {
    agents: optionalList(object, "agents", path, checkAgentConfig),
    pathSource: enumField(object, "pathSource", path, PATH_SOURCES),
  };
}

function checkRun(value: unknown, path: string): Run {
  const object = record(value, path);
  return {
    id: requiredString(object, "id", path),
    threadId: requiredString(object, "threadId", path),
    status: enumField(object, "status", path, RUN_STATUSES),
    requestedAtMs: optionalNumber(object, "requestedAtMs", path),
    startedAtMs: optionalNumber(object, "startedAtMs", path),
    completedAtMs: optionalNumber(object, "completedAtMs", path),
    outcomeUnknown: boolean(object, "outcomeUnknown", path),
  };
}

function checkLatestMessage(value: unknown, path: string): LatestMessage {
  const object = record(value, path);
  return {
    id: requiredString(object, "id", path),
    role: enumField(object, "role", path, MESSAGE_ROLES),
    text: requiredString(object, "text", path),
    atMs: optionalNumber(object, "atMs", path),
  };
}

export function checkThreadShell(value: unknown, path = "value"): ThreadShell {
  const object = record(value, path);
  const run = field(object, "run", path);
  const latest = field(object, "latestMessage", path);
  const model = field(object, "model", path);
  return {
    id: requiredString(object, "id", path),
    projectId: requiredString(object, "projectId", path),
    title: requiredString(object, "title", path),
    /* Both fields arrived after the first protocol version, so an absent one is
     * the value that build behaved as: Pi, and no permission prompts. */
    agent: defaultedEnumField(object, "agent", path, "pi", AGENT_KINDS),
    /* The ids belong to the agent — a harness host names its own permission
     * presets — so any non-empty word is a mode. The catalog that says which are
     * real comes from the daemon, and the picker only offers those. */
    workMode: defaultedString(object, "workMode", path, "fullAccess"),
    branch: optionalString(object, "branch", path),
    worktreePath: optionalString(object, "worktreePath", path),
    sessionFile: optionalString(object, "sessionFile", path),
    sessionId: optionalString(object, "sessionId", path),
    model: model === null ? null : checkModel(model, `${path}.model`),
    thinkingLevel: optionalString(object, "thinkingLevel", path),
    status: enumField(object, "status", path, THREAD_STATUSES) as ThreadStatus,
    run: run === null ? null : checkRun(run, `${path}.run`),
    latestMessage: latest === null ? null : checkLatestMessage(latest, `${path}.latestMessage`),
    messageCount: number(object, "messageCount", path),
    createdAtMs: number(object, "createdAtMs", path),
    updatedAtMs: number(object, "updatedAtMs", path),
    settledAtMs: optionalNumber(object, "settledAtMs", path),
    unsettledAtMs: optionalNumber(object, "unsettledAtMs", path),
    pinnedAtMs: optionalNumber(object, "pinnedAtMs", path),
    archivedAtMs: defaultedNumber(object, "archivedAtMs", path),
    deletedAtMs: defaultedNumber(object, "deletedAtMs", path),
    throughSeq: sequenceField(object, "throughSeq", path),
  };
}

export function checkRuntime(value: unknown, path = "value"): Runtime {
  const object = record(value, path);
  const dialog = field(object, "dialog", path);
  return {
    id: requiredString(object, "id", path),
    threadId: requiredString(object, "threadId", path),
    state: enumField(object, "state", path, RUNTIME_STATES),
    epoch: optionalString(object, "epoch", path),
    startedAtMs: optionalNumber(object, "startedAtMs", path),
    lastError: optionalString(object, "lastError", path),
    dialog: dialog === null ? null : checkDialog(dialog, `${path}.dialog`),
    throughSeq: sequenceField(object, "throughSeq", path),
  };
}

/** A question Pi is blocked on. Every kind carries the keys; the ones that do
 * not apply to a kind are `null` rather than absent, which is what lets a client
 * draw all four from one row. */
/** One choice of a `select` question: ei sends a bare label, Claude adds the
 * explanation that sits under it. */
function checkAskOption(value: unknown, path: string): AskOption {
  const object = record(value, path);
  return {
    label: requiredString(object, "label", path),
    description: defaultedOptionalString(object, "description", path),
  };
}

function checkAskQuestion(value: unknown, path: string): AskQuestion {
  const object = record(value, path);
  return {
    id: requiredString(object, "id", path),
    kind: enumField(object, "kind", path, ASK_KINDS),
    prompt: requiredString(object, "prompt", path),
    description: defaultedOptionalString(object, "description", path),
    header: defaultedOptionalString(object, "header", path),
    options: defaultedList(object, "options", path, checkAskOption),
    multiSelect: optionalBoolean(object, "multiSelect", path, false),
    freeform: optionalBoolean(object, "freeform", path, false),
    placeholder: defaultedOptionalString(object, "placeholder", path),
    prefill: defaultedOptionalString(object, "prefill", path),
    optional: optionalBoolean(object, "optional", path, false),
  };
}

export function checkDialog(value: unknown, path = "value"): Dialog {
  const object = record(value, path);
  return {
    id: requiredString(object, "id", path),
    kind: enumField(object, "kind", path, DIALOG_KINDS),
    title: optionalString(object, "title", path),
    message: optionalString(object, "message", path),
    placeholder: optionalString(object, "placeholder", path),
    prefill: optionalString(object, "prefill", path),
    options: stringListField(object, "options", path),
    questions: defaultedList(object, "questions", path, checkAskQuestion),
    timeoutMs: optionalNumber(object, "timeoutMs", path),
    askedAtMs: number(object, "askedAtMs", path),
  };
}

/** A block of a row. Pi's own spellings survive: a tool result names its call
 * `tool_call_id`, because that is what Pi sends and the daemon forwards. */
export function checkContentBlock(value: unknown, path = "value"): ContentBlock {
  const object = record(value, path);
  const type = requiredString(object, "type", path);
  switch (type) {
    case "text":
      return { type: "text", text: requiredString(object, "text", path) };
    case "image":
      /* A prompt's picture: base64 bytes and the media type that decodes them,
       * the way Pi keeps it. */
      return {
        type: "image",
        data: requiredString(object, "data", path),
        mime_type: requiredString(object, "mime_type", path),
      };
    case "file":
      return {
        type: "file",
        name: requiredString(object, "name", path),
        mime_type: requiredString(object, "mime_type", path),
        size: number(object, "size", path),
        path: requiredString(object, "path", path),
      };
    case "thinking":
      return { type: "thinking", thinking: requiredString(object, "thinking", path) };
    case "compaction":
      /* The daemon's own marker: the agent's summary as Markdown (empty when it
       * shared none), the rows it replaced and the prompt's size before it. */
      return {
        type: "compaction",
        summary: requiredString(object, "summary", path),
        items: optionalNumber(object, "items", path),
        tokensBefore: optionalNumber(object, "tokensBefore", path),
      };
    case "toolCall":
      return {
        type: "toolCall",
        id: requiredString(object, "id", path),
        name: requiredString(object, "name", path),
        arguments: field(object, "arguments", path) as JsonValue,
      };
    case "toolResult":
      return {
        type: "toolResult",
        tool_call_id: requiredString(object, "tool_call_id", path),
        tool_name: requiredString(object, "tool_name", path),
        is_error: boolean(object, "is_error", path),
        result: field(object, "result", path) as JsonValue,
      };
    default:
      fail(`${path}.type`, `a content block this protocol defines`, "PROTOCOL_UNKNOWN_KIND");
  }
}

/** A prompt is one string; an assistant row is a list of blocks. Both are real,
 * and which one arrives is Pi's choice, not something the client may assume. */
export function checkMessageContent(value: unknown, path = "value"): MessageContent {
  if (typeof value === "string") return value;
  return list(value, path, checkContentBlock);
}

export function checkMessage(value: unknown, path = "value"): Message {
  const object = record(value, path);
  return {
    id: requiredString(object, "id", path),
    threadId: requiredString(object, "threadId", path),
    runId: optionalString(object, "runId", path),
    role: enumField(object, "role", path, MESSAGE_ROLES),
    content: checkMessageContent(field(object, "content", path), `${path}.content`),
    thinking: stringListField(object, "thinking", path),
    atMs: optionalNumber(object, "atMs", path),
    intent: optionalEnumField(object, "intent", path, PROMPT_INTENTS),
    stopReason: optionalString(object, "stopReason", path),
    outputTokens: defaultedNumber(object, "outputTokens", path),
    durationMs: defaultedNumber(object, "durationMs", path),
    streaming: optionalBoolean(object, "streaming", path, false),
    throughSeq: sequenceField(object, "throughSeq", path),
  };
}

export function checkCall(value: unknown, path = "value"): Call {
  const object = record(value, path);
  const argumentsValue = field(object, "arguments", path);
  const output = field(object, "output", path);
  return {
    id: requiredString(object, "id", path),
    threadId: requiredString(object, "threadId", path),
    messageId: requiredString(object, "messageId", path),
    name: requiredString(object, "name", path),
    arguments: (argumentsValue === null ? null : record(argumentsValue, `${path}.arguments`)) as JsonValue | null,
    state: enumField(object, "state", path, CALL_STATES),
    output: output === null ? null : string(output, `${path}.output`),
    details: ("details" in object ? object.details : null) as JsonValue | null,
    startedAtMs: optionalNumber(object, "startedAtMs", path),
    endedAtMs: optionalNumber(object, "endedAtMs", path),
    throughSeq: sequenceField(object, "throughSeq", path),
  };
}

function checkQueuedPrompt(value: unknown, path: string): QueuedPrompt {
  const object = record(value, path);
  return {
    id: requiredString(object, "id", path),
    text: requiredString(object, "text", path),
    promptText: defaultedString(object, "promptText", path, ""),
    files: defaultedList(object, "files", path, checkStoredFile),
  };
}

function checkStoredFile(value: unknown, path: string): StoredFile {
  const object = record(value, path);
  return {
    name: requiredString(object, "name", path),
    mimeType: requiredString(object, "mimeType", path),
    size: number(object, "size", path),
    path: requiredString(object, "path", path),
  };
}

/** A queue, including the empty one: an absent queue and an empty queue are
 * different answers, and only one of them is a protocol error. */
/** One background job. */
export function checkJob(value: unknown, path = "value"): Job {
  const object = record(value, path);
  return {
    id: requiredString(object, "id", path),
    threadId: requiredString(object, "threadId", path),
    label: requiredString(object, "label", path),
    kind: requiredString(object, "kind", path),
    status: enumField(object, "status", path, JOB_STATUSES) as Job["status"],
    detail: optionalString(object, "detail", path),
    output: optionalString(object, "output", path),
    startedAtMs: number(object, "startedAtMs", path),
    completedAtMs: optionalNumber(object, "completedAtMs", path),
    throughSeq: sequenceField(object, "throughSeq", path),
  };
}

/** One thread's spend. Every figure may be absent: an agent that reports one and
 * not the other still has something to show. */
export function checkUsage(value: unknown, path = "value"): Usage {
  const object = record(value, path);
  return {
    threadId: requiredString(object, "threadId", path),
    contextUsed: optionalNumber(object, "contextUsed", path),
    contextSize: optionalNumber(object, "contextSize", path),
    inputTokens: optionalNumber(object, "inputTokens", path),
    outputTokens: optionalNumber(object, "outputTokens", path),
    cacheReadTokens: optionalNumber(object, "cacheReadTokens", path),
    cacheWriteTokens: optionalNumber(object, "cacheWriteTokens", path),
    throughSeq: sequenceField(object, "throughSeq", path),
  };
}

export function checkQueue(value: unknown, path = "value"): Queue {
  const object = record(value, path);
  return {
    threadId: requiredString(object, "threadId", path),
    steering: optionalList(object, "steering", path, checkQueuedPrompt),
    followUp: optionalList(object, "followUp", path, checkQueuedPrompt),
    throughSeq: sequenceField(object, "throughSeq", path),
  };
}

export function checkTodoItem(value: unknown, path = "value"): TodoItem {
  const object = record(value, path);
  return {
    content: requiredString(object, "content", path),
    status: enumField(object, "status", path, TODO_STATUSES) as TodoStatus,
  };
}

/** The whole todo list one thread currently shows; the latest snapshot wins. */
export function checkTodoList(value: unknown, path = "value"): TodoList {
  const object = record(value, path);
  return {
    threadId: requiredString(object, "threadId", path),
    items: optionalList(object, "items", path, checkTodoItem),
    throughSeq: sequenceField(object, "throughSeq", path),
  };
}

/** One stage of a worktree setup. The id stays an open string: the stages are the
 * workspace service's decision, not something the wire should have to know. */
function checkSetupStage(value: unknown, path: string): SetupStage {
  const object = record(value, path);
  return {
    id: requiredString(object, "id", path),
    status: enumField(object, "status", path, SETUP_STAGE_STATUSES),
    detail: optionalString(object, "detail", path),
  };
}

/** A worktree setup as a whole snapshot. A stage list is never a delta, so a
 * client that joined halfway through still gets the full picture. */
export function checkWorktreeSetup(value: unknown, path = "value"): WorktreeSetup {
  const object = record(value, path);
  return {
    threadId: requiredString(object, "threadId", path),
    sequence: number(object, "sequence", path),
    phase: enumField(object, "phase", path, SETUP_PHASES),
    startedAtMs: number(object, "startedAtMs", path),
    endedAtMs: optionalNumber(object, "endedAtMs", path),
    branch: requiredString(object, "branch", path),
    baseRef: requiredString(object, "baseRef", path),
    worktreePath: optionalString(object, "worktreePath", path),
    stages: list(field(object, "stages", path), `${path}.stages`, checkSetupStage),
    error: optionalString(object, "error", path),
    throughSeq: sequenceField(object, "throughSeq", path),
  };
}

/* ------------------------------------------------------------------ pages ---- */

export function checkTranscriptPage(value: unknown, path = "value"): TranscriptPage {
  const object = record(value, path);
  return {
    threadId: requiredString(object, "threadId", path),
    messages: optionalList(object, "messages", path, checkMessage),
    calls: optionalList(object, "calls", path, checkCall),
    ...(object.runs === undefined ? {} : { runs: optionalList(object, "runs", path, checkRun) }),
    nextCursor: optionalString(object, "nextCursor", path),
    throughSeq: sequenceField(object, "throughSeq", path),
    truncated: boolean(object, "truncated", path),
    totalMessages: number(object, "totalMessages", path),
  };
}

export function checkCallImage(value: unknown, path = "value"): CallImage {
  const object = record(value, path);
  return {
    threadId: requiredString(object, "threadId", path),
    ref: requiredString(object, "ref", path),
    mimeType: requiredString(object, "mimeType", path),
    bytes: number(object, "bytes", path),
    data: requiredString(object, "data", path),
  };
}

/** The bytes of one image file a reply named by path (`threads.imageFile`). */
export function checkImageFile(value: unknown, path = "value"): ImageFile {
  const object = record(value, path);
  return {
    threadId: requiredString(object, "threadId", path),
    path: requiredString(object, "path", path),
    mimeType: requiredString(object, "mimeType", path),
    bytes: number(object, "bytes", path),
    width: optionalNumber(object, "width", path),
    height: optionalNumber(object, "height", path),
    data: requiredString(object, "data", path),
  };
}

/** One file or directory preview returned by `threads.readFile`. */
export function checkThreadFile(value: unknown, path = "value"): ThreadFile {
  const object = record(value, path);
  return {
    threadId: requiredString(object, "threadId", path),
    path: requiredString(object, "path", path),
    displayPath: optionalString(object, "displayPath", path),
    kind: enumField(object, "kind", path, THREAD_FILE_KINDS) as ThreadFileKind,
    mimeType: requiredString(object, "mimeType", path),
    bytes: number(object, "bytes", path),
    truncated: boolean(object, "truncated", path),
    text: optionalString(object, "text", path),
    data: optionalString(object, "data", path),
    width: optionalNumber(object, "width", path),
    height: optionalNumber(object, "height", path),
  };
}

export function checkThreadPage(value: unknown, path = "value"): ThreadPage {
  const object = record(value, path);
  return {
    items: optionalList(object, "items", path, checkThreadShell),
    nextCursor: optionalString(object, "nextCursor", path),
    throughSeq: sequenceField(object, "throughSeq", path),
    truncated: boolean(object, "truncated", path),
    total: number(object, "total", path),
  };
}

/* ----------------------------------------------------------------- events ---- */

export function checkEventBody(value: unknown, path = "value"): EventBody {
  const object = record(value, path);
  const kind = requiredString(object, "kind", path);
  switch (kind) {
    case "threadUpsert":
      return { kind, thread: checkThreadShell(field(object, "thread", path), `${path}.thread`) };
    case "runUpsert":
      return { kind, run: checkRun(field(object, "run", path), `${path}.run`) };
    case "runtimeUpsert":
      return { kind, runtime: checkRuntime(field(object, "runtime", path), `${path}.runtime`) };
    case "messageUpsert":
      return { kind, message: checkMessage(field(object, "message", path), `${path}.message`) };
    case "callUpsert":
      return { kind, call: checkCall(field(object, "call", path), `${path}.call`) };
    case "queueReplace":
      return { kind, queue: checkQueue(field(object, "queue", path), `${path}.queue`) };
    case "usageReplace":
      return { kind, usage: checkUsage(field(object, "usage", path), `${path}.usage`) };
    case "todoReplace":
      return { kind, todos: checkTodoList(field(object, "todos", path), `${path}.todos`) };
    case "jobUpsert":
      return { kind, job: checkJob(field(object, "job", path), `${path}.job`) };
    case "jobRemove":
      return { kind, jobId: requiredString(object, "jobId", path) };
    case "messageRemove":
      return { kind, messageId: requiredString(object, "messageId", path) };
    case "interrupted":
      return {
        kind,
        runtimeId: requiredString(object, "runtimeId", path),
        runId: optionalString(object, "runId", path),
        reason: requiredString(object, "reason", path),
      };
    case "bridgeError":
      return { kind, message: requiredString(object, "message", path) };
    case "worktreeSetup":
      return { kind, setup: checkWorktreeSetup(field(object, "setup", path), `${path}.setup`) };
    default:
      fail(`${path}.kind`, `an event kind this protocol defines`, "PROTOCOL_UNKNOWN_KIND");
  }
}

export function checkThreadEvent(value: unknown, path = "value"): ThreadEvent {
  const object = record(value, path);
  return {
    seq: sequenceField(object, "seq", path),
    epoch: optionalString(object, "epoch", path),
    epochSeq: optionalSequence(object, "epochSeq", path),
    threadId: requiredString(object, "threadId", path),
    atMs: number(object, "atMs", path),
    commandId: optionalString(object, "commandId", path),
    body: checkEventBody(field(object, "body", path), `${path}.body`),
  };
}

/* ------------------------------------------------------------ subscribe ---- */

export function checkScope(value: unknown, path = "value"): Scope {
  const object = record(value, path);
  const kind = requiredString(object, "kind", path);
  if (kind === "shell") return { kind, projectId: optionalString(object, "projectId", path) };
  if (kind === "thread") return { kind, threadId: requiredString(object, "threadId", path) };
  fail(`${path}.kind`, "shell or thread", "PROTOCOL_UNKNOWN_KIND");
}

function checkStoreInfo(value: unknown, path: string): StoreInfo {
  const object = record(value, path);
  return {
    storeId: requiredString(object, "storeId", path),
    protocolVersion: number(object, "protocolVersion", path),
    daemonVersion: requiredString(object, "daemonVersion", path),
    newestSeq: sequenceField(object, "newestSeq", path),
  };
}

function checkSnapshot(value: unknown, path: string): Snapshot {
  const object = record(value, path);
  const transcript = field(object, "transcript", path);
  const queue = field(object, "queue", path);
  /* Absent on a daemon that has not heard of usage rows yet; absent and `null`
   * both mean the thread has reported nothing, which is the exact answer. */
  const usage = "usage" in object ? object["usage"] : null;
  /* Absent on a daemon that does not carry todos yet; absent and `null` both
   * mean the thread has never written a list. */
  const todos = "todos" in object && object["todos"] !== null
    ? checkTodoList(object["todos"], `${path}.todos`)
    : null;
  const runtime = field(object, "runtime", path);
  /* Absent on a daemon that does not send the listed threads' runtimes yet; an
   * absent list is the same empty answer as a daemon that has none to send. */
  const runtimes = "runtimes" in object ? optionalList(object, "runtimes", path, checkRuntime) : [];
  const setup = field(object, "setup", path);
  return {
    subscriptionId: requiredString(object, "subscriptionId", path),
    scope: checkScope(field(object, "scope", path), `${path}.scope`),
    storeId: requiredString(object, "storeId", path),
    throughSeq: sequenceField(object, "throughSeq", path),
    threads: checkThreadPage(field(object, "threads", path), `${path}.threads`),
    transcript: transcript === null ? null : checkTranscriptPage(transcript, `${path}.transcript`),
    queue: queue === null ? null : checkQueue(queue, `${path}.queue`),
    usage: usage === null ? null : checkUsage(usage, `${path}.usage`),
    todos,
    jobs: "jobs" in object ? optionalList(object, "jobs", path, checkJob) : [],
    runtime: runtime === null ? null : checkRuntime(runtime, `${path}.runtime`),
    runtimes,
    setup: setup === null ? null : checkWorktreeSetup(setup, `${path}.setup`),
  };
}

function checkReplay(value: unknown, path: string): Replay {
  const object = record(value, path);
  return {
    storeId: requiredString(object, "storeId", path),
    subscriptionId: requiredString(object, "subscriptionId", path),
    fromSeq: sequenceField(object, "fromSeq", path),
    throughSeq: sequenceField(object, "throughSeq", path),
    events: optionalList(object, "events", path, checkThreadEvent),
    truncated: boolean(object, "truncated", path),
  };
}

function checkSynchronized(value: unknown, path: string): Synchronized {
  const object = record(value, path);
  return {
    subscriptionId: requiredString(object, "subscriptionId", path),
    throughSeq: sequenceField(object, "throughSeq", path),
    storeId: requiredString(object, "storeId", path),
  };
}

function checkResyncRequired(value: unknown, path: string): ResyncRequired {
  const object = record(value, path);
  return {
    subscriptionId: requiredString(object, "subscriptionId", path),
    reason: enumField(object, "reason", path, RESYNC_REASONS) as ResyncReason,
    oldestSeq: sequenceField(object, "oldestSeq", path),
    newestSeq: sequenceField(object, "newestSeq", path),
    storeId: requiredString(object, "storeId", path),
  };
}

/* -------------------------------------------------------------- envelopes ---- */

export function checkErrorBody(value: unknown, path = "value"): ProtocolErrorBody {
  const object = record(value, path);
  return {
    code: enumField(object, "code", path, ERROR_CODES) as ErrorCode,
    message: requiredString(object, "message", path),
    retry: enumField(object, "retry", path, RETRIES) as Retry,
    details: field(object, "details", path) as JsonValue | null,
  };
}

export function checkResponse(value: unknown, path = "value"): Response {
  const object = record(value, path);
  const ok = boolean(object, "ok", path);
  const data = field(object, "data", path);
  const error = field(object, "error", path);
  if (ok && error !== null) fail(`${path}.error`, "null when ok is true");
  if (!ok && data !== null) fail(`${path}.data`, "null when ok is false");
  if (!ok && error === null) fail(`${path}.error`, "an error when ok is false");
  return {
    requestId: requiredString(object, "requestId", path),
    commandId: requiredString(object, "commandId", path),
    ok,
    data: data === null ? null : (data as JsonValue),
    error: error === null ? null : checkErrorBody(error, `${path}.error`),
  };
}

function checkHello(value: unknown, path: string): Hello {
  const object = record(value, path);
  return {
    protocolVersion: number(object, "protocolVersion", path),
    clientVersion: requiredString(object, "clientVersion", path),
    capabilities: stringListField(object, "capabilities", path),
  };
}

function checkWelcome(value: unknown, path: string): Welcome {
  const object = record(value, path);
  return {
    protocolVersion: number(object, "protocolVersion", path),
    store: checkStoreInfo(field(object, "store", path), `${path}.store`),
    capabilities: stringListField(object, "capabilities", path),
  };
}

/** Admission carries identities only; it is not the command's final response. */
export function checkSubmissionAccepted(value: unknown, path = "value"): SubmissionAccepted {
  const object = record(value, path);
  return {
    requestId: requiredString(object, "requestId", path),
    commandId: requiredString(object, "commandId", path),
    threadId: requiredString(object, "threadId", path),
    runId: requiredString(object, "runId", path),
    messageId: requiredString(object, "messageId", path),
  };
}

/** One frame off the daemon's side of the socket. */
export function checkServerFrame(value: unknown, path = "frame"): ServerFrame {
  const object = record(value, path);
  const kind = requiredString(object, "kind", path);
  switch (kind) {
    case "welcome":
      return { kind, welcome: checkWelcome(field(object, "welcome", path), `${path}.welcome`) };
    case "versionUnsupported":
      return {
        kind,
        error: checkErrorBody(field(object, "error", path), `${path}.error`),
      };
    case "accepted":
      return { kind, accepted: checkSubmissionAccepted(field(object, "accepted", path), `${path}.accepted`) };
    case "response":
      return { kind, response: checkResponse(field(object, "response", path), `${path}.response`) };
    case "snapshot":
      return { kind, snapshot: checkSnapshot(field(object, "snapshot", path), `${path}.snapshot`) };
    case "replay":
      return { kind, replay: checkReplay(field(object, "replay", path), `${path}.replay`) };
    case "synchronized":
      return {
        kind,
        synchronized: checkSynchronized(
          field(object, "synchronized", path),
          `${path}.synchronized`,
        ),
      };
    case "resyncRequired":
      return {
        kind,
        resyncRequired: checkResyncRequired(
          field(object, "resyncRequired", path),
          `${path}.resyncRequired`,
        ),
      };
    case "update":
      return { kind, update: checkUpdate(field(object, "update", path), `${path}.update`) };
    case "pong":
      return { kind, atMs: number(object, "atMs", path) };
    default:
      fail(`${path}.kind`, `a frame kind this protocol defines`, "PROTOCOL_UNKNOWN_KIND");
  }
}

/** One frame the daemon accepts from a client. */
export function checkClientFrame(value: unknown, path = "frame"): ClientFrame {
  const object = record(value, path);
  const kind = requiredString(object, "kind", path);
  switch (kind) {
    case "hello":
      return { kind, hello: checkHello(field(object, "hello", path), `${path}.hello`) };
    case "request":
      return {
        kind,
        request: checkRequest(field(object, "request", path), `${path}.request`),
      };
    case "subscribe":
      return {
        kind,
        subscribe: checkSubscribe(field(object, "subscribe", path), `${path}.subscribe`),
      };
    case "unsubscribe":
      return { kind, subscriptionId: requiredString(object, "subscriptionId", path) };
    case "ping":
      return { kind, atMs: number(object, "atMs", path) };
    default:
      fail(`${path}.kind`, `a frame kind this protocol defines`, "PROTOCOL_UNKNOWN_KIND");
  }
}

export function checkRequest(value: unknown, path = "request"): Request {
  const object = record(value, path);
  return {
    requestId: requiredString(object, "requestId", path),
    commandId: requiredString(object, "commandId", path),
    method: enumField(object, "method", path, METHOD_ENUM),
    payload: field(object, "payload", path) as JsonValue,
  };
}

export function checkSubscribe(value: unknown, path = "subscribe"): Subscribe {
  const object = record(value, path);
  return {
    storeId: optionalString(object, "storeId", path),
    subscriptionId: requiredString(object, "subscriptionId", path),
    scope: checkScope(field(object, "scope", path), `${path}.scope`),
    cursor: optionalSequence(object, "cursor", path),
  };
}

export function checkReceipt(value: unknown, path = "receipt"): CommandReceipt {
  const object = record(value, path);
  const response = field(object, "response", path);
  return {
    commandId: requiredString(object, "commandId", path),
    threadId: optionalString(object, "threadId", path),
    method: enumField(object, "method", path, METHOD_ENUM),
    state: enumField(object, "state", path, RECEIPT_STATES) as ReceiptState,
    response: response === null ? null : checkResponse(response, `${path}.response`),
    createdAtMs: number(object, "createdAtMs", path),
    updatedAtMs: number(object, "updatedAtMs", path),
  };
}

/** Text off the socket to a frame. A parse failure is reported as a violation, so
 * the caller has one kind of failure to handle. */
export function decodeServerFrame(text: string): ServerFrame {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ProtocolViolation("PROTOCOL_BAD_VALUE", "frame", `not JSON: ${error}`);
  }
  return checkServerFrame(parsed);
}

export function checkUpdate(value: unknown, path = "update"): Update {
  const object = record(value, path);
  const events = optionalList(object, "events", path, checkThreadEvent);
  const throughSeq = sequenceField(object, "throughSeq", path);
  if (events.some(event => event.seq > throughSeq)) fail(`${path}.events`, "events at or below throughSeq");
  return {
    subscriptionId: requiredString(object, "subscriptionId", path),
    storeId: requiredString(object, "storeId", path),
    throughSeq, events,
  };
}
