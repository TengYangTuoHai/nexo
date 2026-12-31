/**
 * The GUI's calls to the daemon, and what a call can come back as.
 *
 * `daemonClient` owns the socket and `daemonProjection` owns what the daemon says
 * is true; this file is the third piece — the actions. It is deliberately thin:
 * one method per protocol call, a payload built from its arguments, an answer
 * read back through the same checkers that read a frame. The reason it exists at
 * all is the part that is not thin: what a command can do when it fails.
 *
 * Three things are decided here rather than at each call site:
 *
 *   - **A refusal keeps the daemon's words.** The daemon answers a queue conflict,
 *     a missing checkout and "not implemented yet" with different codes and
 *     different `retry` values, and the UI has to be able to tell them apart —
 *     a conflict carries the queue that won, an unimplemented action has to read
 *     as unimplemented rather than as a generic failure.
 *   - **No answer is not the same as a failure.** A request that times out may
 *     have reached Pi. Those are marked `outcomeUnknown`, so a caller re-reads the
 *     thread instead of sending the action again, which is what the daemon's
 *     receipt rules assume.
 *   - **An answer that does not match the protocol is refused here.** A daemon
 *     that changed a shape fails with a named code instead of handing `undefined`
 *     to a click handler three layers away.
 *
 * What is *not* here: the three `subscribe.*` frames (they are frames, not
 * requests — the daemon refuses them as requests on purpose), and the methods the
 * GUI has no use for. `pi.getMessages`, `pi.newSession`, `pi.switchSession` and
 * `pi.setSessionName` are the interesting omissions: with the daemon owning the
 * runtime, a thread's process is started where its row says it runs, its session
 * is resumed from the row, and its title is passed along by `threads.rename`. A
 * client that called these would be doing the daemon's job from the outside.
 */

import type { DaemonClient, RequestOptions } from "./daemonClient";
import { DaemonOutcomeUnknown, DaemonUnsupportedCapability } from "./daemonClient";
import {
  checkAgentSettings,
  checkPiProgram,
  checkProject,
  checkThreadShell,
  checkThreadPage,
  checkCallImage,
  checkImageFile,
  checkThreadFile,
  checkTranscriptPage,
} from "./protocolCheck";
import type {
  AgentKind,
  AgentSettings,
  CallImage,
  ImageFile,
  ThreadFile,
  JsonValue,
  WorkMode,
  MessageSearchHit,
  Method,
  Model,
  SubmissionAccepted,
  PiProgram,
  Project,
  ProjectScript,
  ProjectScripts,
  PromptImage,
  PromptFile,
  ScriptResult,
  SearchMessage,
  StoredFile,
  Response,
  Retry,
  Scope,
  ThreadShell,
  ThreadPage,
  TranscriptPage,
  UsageRecord,
} from "./protocol";
export type { MessageSearchHit, ProjectScript, ProjectScripts, SearchMessage };
import type { QueueRewriteItem } from "./composerQueue";

/** The part of a connection a command needs. `DaemonClient` satisfies it; a test
 * can answer frames without a socket. */
export type CommandTransport = Pick<DaemonClient, "request" | "subscribe" | "unsubscribe"> &
  Partial<Pick<DaemonClient, "supports">>;

export type TerminalAxis = "horizontal" | "vertical";
export type TerminalSession = {
  id: string;
  tabId: string;
  axis: TerminalAxis;
  number: number;
  cwd: string;
  exitCode: number | null;
};
export type TerminalPage = {
  cursor: number;
  data: string;
  size: { cols: number; rows: number } | null;
  reset: boolean;
  caughtUp: boolean;
  exitCode: number | null;
};

/** A command that did not produce the answer it asked for.
 *
 * `code` is the daemon's protocol code, or one of two local ones: `NOT_CONNECTED`
 * (the request never left this window) and `BAD_ANSWER` (the daemon answered, but
 * not with what protocol 1 says). `retry` is the daemon's own advice and is
 * `newCommand` for both local codes: a fresh attempt is a fresh action. */
export class DaemonFailure extends Error {
  readonly method: Method;
  readonly code: string;
  readonly retry: Retry;
  readonly details: JsonValue | null;
  /** The daemon may have carried the action out. Only a request that never got an
   * answer can leave this in doubt, and the doubt changes what a client may do:
   * re-read, never re-send. */
  readonly outcomeUnknown: boolean;

  constructor(
    method: Method,
    code: string,
    message: string,
    retry: Retry,
    details: JsonValue | null = null,
    outcomeUnknown = false,
  ) {
    super(message);
    this.name = "DaemonFailure";
    this.method = method;
    this.code = code;
    this.retry = retry;
    this.details = details;
    this.outcomeUnknown = method === "threads.submit" && details !== null && typeof details === "object"
      && !Array.isArray(details) && typeof details.outcomeUnknown === "boolean"
      ? details.outcomeUnknown : outcomeUnknown;
  }

  /** A refusal the daemon answered. Its message is meant for a person, so the UI
   * shows it rather than inventing its own. */
  static refused(method: Method, response: Response): DaemonFailure {
    const failure = response.error;
    return new DaemonFailure(
      method,
      failure ? failure.code : "INTERNAL",
      failure ? failure.message : `the daemon refused ${method}`,
      failure ? failure.retry : "never",
      failure ? failure.details : null,
      failure?.code === "OUTCOME_UNKNOWN" || failure?.code === "TIMEOUT",
    );
  }

  /** The request went out and nothing answered it. */
  static unknown(method: Method, detail: string, commandId = ""): DaemonFailure {
    return new DaemonFailure(
      method,
      "OUTCOME_UNKNOWN",
      `the daemon did not answer ${method}, so it is not known whether it acted: ${detail}`,
      "never",
      { commandId },
      true,
    );
  }

  /** The request never reached the daemon. */
  static notSent(method: Method, detail: string): DaemonFailure {
    return new DaemonFailure(
      method,
      "NOT_CONNECTED",
      `the daemon could not be asked to ${method}: ${detail}`,
      "newCommand",
    );
  }

  /** The connected daemon did not advertise the capability required by `method`. */
  static unsupported(method: Method, message: string): DaemonFailure {
    return new DaemonFailure(method, "UNSUPPORTED_CAPABILITY", message, "never");
  }

  /** An answer whose shape protocol 1 does not describe. */
  static badAnswer(method: Method, detail: string): DaemonFailure {
    return new DaemonFailure(
      method,
      "BAD_ANSWER",
      `the daemon answered ${method} with something this build cannot read: ${detail}`,
      "newCommand",
    );
  }
}

/* ------------------------------------------------------------------ answers ---- */

/** What Pi said about where a prompt went. `null` when Pi said nothing, which is
 * how a Pi build without the field reads rather than a guess. */
export type SendAnswer = { threadId: string; disposition: string | null };
export type SubmitAnswer = SendAnswer & { runId: string; messageId: string };
export type SubmitFailureDetails = Pick<SubmitAnswer, "threadId" | "runId" | "messageId"> & {
  promptDispatched: boolean | null;
  outcomeUnknown: boolean;
};
/** Only complete, typed daemon identities can associate a failed submission with
 * a stored turn. Missing dispatch knowledge never authorizes restoring a prompt. */
export function submissionFailureDetails(error: unknown): SubmitFailureDetails | null {
  if (!(error instanceof DaemonFailure) || error.method !== "threads.submit") return null;
  const details = error.details;
  if (details === null || typeof details !== "object" || Array.isArray(details)
      || typeof details.threadId !== "string" || typeof details.runId !== "string"
      || typeof details.messageId !== "string") return null;
  return {
    threadId: details.threadId, runId: details.runId, messageId: details.messageId,
    promptDispatched: typeof details.promptDispatched === "boolean" ? details.promptDispatched : null,
    outcomeUnknown: error.outcomeUnknown,
  };
}
export type SubmitInput = {
  threadId?: string;
  title?: string;
  projectId?: string;
  agent?: AgentKind;
  workspace?: string;
  sessionId?: string;
  sessionFile?: string;
  agentPreset?: string;
  text: string;
  images?: readonly PromptImage[];
  files?: readonly PromptFile[];
  /** Files the daemon already wrote for a queue item being promoted. */
  storedFiles?: readonly StoredFile[];
  initialSession?: { model?: Model | null; thinkingLevel?: string | null };
  /** The mode a new thread starts on. An existing thread changes it with
   * `threads.setWorkMode`, so this field is refused there. */
  initialWorkMode?: WorkMode;
  worktree?: { workspace: string; branch: string; baseRef: string; startFromOrigin: boolean };
};
export type ThreadAnswer = { threadId: string };
export type AbortAnswer = { threadId: string; aborted: boolean };
/** The prompts Pi dropped, in the order it would have run them. The texts are the
 * point: Esc puts them back in the composer, and a daemon that answered "cleared"
 * would lose words only Pi was holding. */
export type ClearQueueAnswer = { threadId: string; cleared: string[] };
export type DialogAnswer = { threadId: string; dialogId: string };
export type CreateAnswer = { threadId: string; thread: ThreadShell | null };
export type RenameAnswer = { threadId: string; piNotified: boolean };
/** The queue Pi ended up holding, and how many prompts had to be re-sent to get
 * there. A rewrite that stopped halfway says so by the queue it returns. */
export type ReplaceQueueAnswer = {
  threadId: string;
  queue: { steering: string[]; followUp: string[] };
  resent: number;
};
export type WorktreeAnswer = { threadId: string; worktreePath: string };
export type WorkspaceChangeKind = "staged" | "unstaged" | "untracked";
export type WorkspaceChange = {
  path: string;
  kind: WorkspaceChangeKind;
  added: number | null;
  removed: number | null;
};
export type WorkspaceChanges = { isGitRepo: boolean; files: WorkspaceChange[]; truncated: boolean };
export type WorkspaceFiles = { isGitRepo: boolean; files: string[]; truncated: boolean };
export type WorkspaceChangePatch = { text: string; truncated: boolean };
export type ProjectScriptResult = ScriptResult;
export type GitDeliveryStatus = { head: string; branch: string | null; remote: string | null; upstream: string | null };
export type GitPullRequest = { number: number; title: string; state: string; isDraft: boolean; url: string; mergeStateStatus: string | null };
export type RemoveWorktreeAnswer = { threadId: string; removedPath: string };
/** A thread pointed at a checkout that already exists. `branch` is Git's answer
 * for that checkout, and null when it is detached. */
export type AttachWorktreeAnswer = {
  threadId: string;
  worktreePath: string;
  branch: string | null;
};
/** Pi's own answer to a read of its session — a model list, a level list. Its
 * shape is Pi's, not the protocol's, so it is handed over as JSON and read by
 * `src/modelCatalog.ts`, which already knows what Pi sends. */
export type PiDataAnswer = { threadId: string; data: JsonValue | null };
/** What one agent offers where a prompt would run, asked before that thread
 * exists. `data` holds the rows `src/modelCatalog.ts` reads, and the agent's own
 * problem when it could not answer at all. */
export type CatalogAnswer = { data: JsonValue | null };
export type BranchesAnswer = { branches: string[] };
export type ProjectsAnswer = { projects: Project[] };
/** What a project delete answered: the project the daemon removed. */
export type ProjectDeleteAnswer = { projectId: string };

/** The repository the daemon sees for one directory. Its shape is the workspace
 * service's, not the wire's — `workspace.probe` answers with whatever git said —
 * so it is checked here rather than trusted. */
export type WorkspaceProbe = {
  isGitRepo: boolean;
  repoRoot: string;
  branch: string | null;
  hasOrigin: boolean;
  worktreesDir: string;
  worktrees: Array<{ path: string; branch: string | null }>;
};

/* ------------------------------------------------------------------ the calls ---- */

export class DaemonCommands {
  constructor(private readonly transport: CommandTransport) {}

  supportsTerminal(): boolean {
    return this.transport.supports?.("terminal") === true;
  }

  /** Whether this daemon answers the usage history read. Older daemons close a
   * socket when a method is unknown, so callers check this before asking. */
  supportsUsageHistory(): boolean {
    return this.transport.supports?.("usageHistory") === true;
  }

  /** Whether this daemon answers multi-agent configuration reads and writes.
   * Older daemons close a socket when a method is unknown, so callers check
   * this before asking. */
  supportsAgentSettings(): boolean {
    return this.transport.supports === undefined ? true : this.transport.supports("agentSettings");
  }

  /** The token-usage increases recorded by this daemon, optionally within a
   * daemon-time range. A read: it writes no receipt and changes nothing. */
  listUsage(sinceMs?: number, untilMs?: number): Promise<UsageRecord[]> {
    const payload: JsonValue = {};
    if (sinceMs !== undefined) payload.sinceMs = sinceMs;
    if (untilMs !== undefined) payload.untilMs = untilMs;
    return this.call("usage.list", payload, (value) => {
      const answer = object(value, "usage history");
      if (!Array.isArray(answer.records)) throw new Error("records to be an array");
      return answer.records.map(readUsageRecord);
    });
  }

  listTerminals(threadId: string): Promise<TerminalSession[]> {
    return this.call("terminal.list", { threadId }, (value) => {
      const sessions = object(value, "terminal list").sessions;
      if (!Array.isArray(sessions)) throw new Error("expected terminal sessions");
      return sessions.map(readTerminal);
    });
  }

  openTerminal(threadId: string, terminalId: string, tabId: string | null, axis: TerminalAxis): Promise<TerminalSession> {
    return this.call("terminal.open", { threadId, terminalId, tabId, axis }, readTerminal);
  }

  readTerminal(threadId: string, terminalId: string, cursor: number | null): Promise<TerminalPage> {
    return this.call("terminal.read", { threadId, terminalId, cursor }, readTerminalPage);
  }

  writeTerminal(threadId: string, terminalId: string, data: string): Promise<void> {
    return this.call("terminal.write", { threadId, terminalId, data }, () => undefined);
  }

  resizeTerminal(threadId: string, terminalId: string, cols: number, rows: number): Promise<void> {
    return this.call("terminal.resize", { threadId, terminalId, cols, rows }, () => undefined);
  }

  closeTerminal(threadId: string, terminalId: string): Promise<void> {
    return this.call("terminal.close", { threadId, terminalId }, () => undefined);
  }

  /** Subscribes one scope on this environment's daemon. Subscriptions are frames
   * rather than commands, but a window still needs them per environment: the
   * registry hands the GUI one commands object and this is its socket's other half. */
  subscribe(id: string, scope: Scope): Promise<void> {
    return this.transport.subscribe(id, scope);
  }

  /** Cancels a subscription on this environment's daemon. */
  unsubscribe(id: string): void {
    this.transport.unsubscribe(id);
  }

  /** The daemon admits the turn before preparing its checkout, runtime and initial
   * session options. Progress never resolves this promise; receipts stay authoritative. */
  submit(input: SubmitInput, onAccepted?: (accepted: SubmissionAccepted) => void, commandId?: string): Promise<SubmitAnswer> {
    const { images, files, storedFiles, initialSession, ...fields } = input;
    const payload: JsonValue = { ...fields };
    if (images && images.length > 0) {
      payload.images = images.map((image) => ({ data: image.data, mimeType: image.mimeType }));
    }
    if (files && files.length > 0) {
      payload.files = files.map((file) => ({ name: file.name, mimeType: file.mimeType, data: file.data }));
    }
    if (storedFiles && storedFiles.length > 0) {
      payload.storedFiles = storedFiles.map((file) => ({
        name: file.name, mimeType: file.mimeType, size: file.size, path: file.path,
      }));
    }
    if (initialSession) {
      payload.initialSession = {
        ...(initialSession.model === undefined ? {} : { model: initialSession.model === null ? null : { ...initialSession.model } }),
        ...(initialSession.thinkingLevel === undefined ? {} : { thinkingLevel: initialSession.thinkingLevel }),
      };
    }
    return this.call("threads.submit", payload, readSubmit, { commandId, timeoutMs: SUBMISSION_ANSWER_MS, onAccepted });
  }

  /* ---------------------------------------------------------------- pi ---- */

  /** Sends a prompt as a new turn. The daemon records the user's own copy before
   * it asks Pi, so the transcript does not wait on a subprocess. */
  send(threadId: string, text: string, images: readonly PromptImage[] = [], files: readonly PromptFile[] = []): Promise<SendAnswer> {
    return this.agentCall("pi.send", promptPayload(threadId, text, images, files), readSend);
  }

  /** Delivers a prompt into the running turn. */
  steer(threadId: string, text: string, images: readonly PromptImage[] = [], files: readonly PromptFile[] = []): Promise<SendAnswer> {
    return this.agentCall("pi.steer", promptPayload(threadId, text, images, files), readSend);
  }

  /** Queues a prompt for after the whole run. */
  followUp(threadId: string, text: string, images: readonly PromptImage[] = [], files: readonly PromptFile[] = []): Promise<SendAnswer> {
    return this.agentCall("pi.followUp", promptPayload(threadId, text, images, files), readSend);
  }

  /** Promotes one queued prompt to steering by its daemon-side id.
   *
   * This is one daemon action, not two client calls: it clears and re-sends in an
   * order that cannot duplicate a prompt that already landed, and it reports the
   * queue Pi actually holds when a re-send fails. */
  queueSteer(threadId: string, itemId: string): Promise<ReplaceQueueAnswer> {
    return this.call("pi.queueSteer", { threadId, itemId }, readReplaceQueue);
  }

  /** Stops the running turn. */
  abort(threadId: string): Promise<AbortAnswer> {
    return this.call("pi.abort", { threadId }, readAbort);
  }

  /** Empties the queue and hands the texts back. */
  clearQueue(threadId: string): Promise<ClearQueueAnswer> {
    return this.call("pi.clearQueue", { threadId }, readClearQueue);
  }

  /** Answers the question a thread's Pi process is blocked on.
   *
   * The answer's *shape* is the daemon's decision: it knows whether Pi asked a
   * confirm or a select, so a caller says whether it was cancelled and what text
   * it typed, and cannot send a value where Pi wanted a yes/no. */
  answerDialog(
    threadId: string,
    dialogId: string,
    answer: { cancelled?: boolean; confirmed?: boolean; value?: string; answers?: { id: string; answer: string }[] } = {},
  ): Promise<DialogAnswer> {
    return this.call("pi.answerDialog", { threadId, dialogId, ...answer }, readDialog);
  }

  /** Points the thread's session at one of Pi's models. The daemon re-reads the
   * session's state afterwards, so the thread row follows Pi's answer. */
  setModel(threadId: string, provider: string, modelId: string): Promise<ThreadAnswer> {
    return this.agentCall("pi.setModel", { threadId, provider, modelId }, readThread);
  }

  /** Sets the session's thinking level. Pi answers with success alone, so a
   * caller that wants the level back on the row follows this with `refreshState`. */
  setThinkingLevel(threadId: string, level: string): Promise<ThreadAnswer> {
    return this.agentCall("pi.setThinkingLevel", { threadId, level }, readThread);
  }

  /** Asks the thread's process for its current state again. Refused when no
   * process is running — which is an answer, not a failure. */
  refreshState(threadId: string): Promise<ThreadAnswer> {
    return this.call("pi.refreshState", { threadId }, readThread);
  }

  /** Pi's configured models.
   *
   * Unlike `refreshState`, this brings the thread's process up when it is idle:
   * the catalog has no other source, so refusing to start a process would leave
   * the picker with nothing to show rather than with an answer. */
  availableModels(threadId: string): Promise<PiDataAnswer> {
    return this.agentCall("pi.availableModels", { threadId }, readPiData);
  }

  /** The models an agent offers in a checkout, for a composer whose thread does not
   * exist yet. The daemon asks the agent itself: Pi in one short-lived process that
   * opens no session, the harness through its resident host's catalog. */
  catalog(agent: AgentKind, workspace: string): Promise<CatalogAnswer> {
    return this.agentCall("pi.availableModels", { agent, workspace }, readCatalog);
  }

  /** What the daemon last heard an agent offer, without asking it again. A harness
   * has one — its host is a process that may not be up — and an empty answer means
   * nothing was kept yet, not that the agent offers nothing. */
  cachedCatalog(agent: AgentKind): Promise<CatalogAnswer> {
    return this.call("pi.availableModels", { agent, cacheOnly: true }, readCatalog);
  }

  /** The thinking levels the current model supports. The levels belong to the
   * model this thread's session runs with, so this thread's process is asked. */
  availableThinkingLevels(threadId: string): Promise<PiDataAnswer> {
    return this.agentCall("pi.availableThinkingLevels", { threadId }, readPiData);
  }

  /** The work modes this thread's agent offers, and the one the thread runs. The
   * ids belong to the agent: a harness host names its own permission presets.
   * The daemon answers from its own state, but it answers through the runtime
   * table, and a retirement of some other thread can hold that table for a
   * while — so this takes the slow bound like the other catalog reads. */
  availableWorkModes(threadId: string | null, agent?: AgentKind): Promise<CatalogAnswer> {
    return this.agentCall(
      "pi.availableWorkModes",
      threadId === null ? { agent: agent ?? "pi" } : { threadId },
      readCatalog,
    );
  }

  /** The compositions a harness session can be built from, and the one this thread
   * was. Without a thread — a composer whose row does not exist yet — the host's
   * roster is the answer, which is why `threadId` is optional and the result carries
   * no thread. */
  availableAgentPresets(threadId?: string): Promise<CatalogAnswer> {
    return this.agentCall(
      "pi.availableAgentPresets",
      threadId === undefined ? {} : { threadId },
      readCatalog,
    );
  }

  /** Composes a harness session from one of those ids. The host only accepts it
   * before the session's first turn, and says so itself. */
  setAgentPreset(threadId: string, preset: string): Promise<CatalogAnswer & { threadId: string }> {
    return this.call("pi.setAgentPreset", { threadId, preset }, readPresetChange);
  }

  /** Branches the thread's conversation into a new thread, in the same checkout and
   * with the same agent. The daemon creates the row and starts it on the branch. */
  forkSession(threadId: string): Promise<{ threadId: string; sourceThreadId: string }> {
    return this.agentCall("pi.forkSession", { threadId }, readFork);
  }

  /** More of one background job's output than its row carries. A read: the panel may
   * ask again. */
  jobOutput(threadId: string, jobId: string): Promise<{ output: string | null }> {
    return this.call("pi.jobOutput", { threadId, jobId }, readJobOutput);
  }

  /** Writes a line to a running background job's stdin. The job's own roster
   * reports the state after the write, so the row follows it. */
  jobInput(threadId: string, jobId: string, input: string, close = false): Promise<ThreadAnswer> {
    return this.call("pi.jobInput", { threadId, jobId, input, close }, readThread);
  }

  /** Stops one of the thread's background jobs. The row follows the agent's own
   * roster, which is what reports the settled status. */
  killJob(threadId: string, jobId: string): Promise<ThreadAnswer> {
    return this.call("pi.killJob", { threadId, jobId }, readThread);
  }

  /** The credentials the environment's harness host needs, and which are set. No
   * method here returns a value. */
  harnessCredentials(): Promise<HarnessCredentialsAnswer> {
    return this.agentCall("pi.harnessCredentials", {}, readHarnessCredentials);
  }

  setHarnessCredential(reference: string, value: string): Promise<{ reference: string }> {
    return this.agentCall("pi.setHarnessCredential", { reference, value }, readCredential);
  }

  clearHarnessCredential(reference: string): Promise<{ reference: string }> {
    return this.agentCall("pi.clearHarnessCredential", { reference }, readCredential);
  }

  /** The conversations the environment's harness host already holds, so a thread
   * can resume one instead of starting over. Host-wide: no thread is named, which
   * is why it has a reader of its own. */
  availableSessions(): Promise<SessionsAnswer> {
    return this.agentCall("pi.availableSessions", {}, readSessions);
  }

  /** The slash commands this thread's agent offers, for the composer's `/` list. */
  availableCommands(threadId: string): Promise<PiDataAnswer> {
    return this.call("pi.availableCommands", { threadId }, readPiData);
  }

  /* ------------------------------------------------------------ threads ---- */

  /** Opens a thread. A workspace starts its process there; a prompt is sent only
   * once that process is up, which is the daemon's ordering, not the caller's. */
  createThread(input: {
    title: string;
    projectId?: string;
    workspace?: string;
    /** Which agent runs the thread. The daemon reads an absent field as Pi. */
    agent?: AgentKind;
    /** A stored conversation to start on: a Pi session file, or a harness id. */
    sessionFile?: string;
    sessionId?: string;
    /** The composition a fresh harness session is built from (`standard`, `ptc`, …).
     * Only the call that opens the session reads it; a stored conversation keeps
     * the composition its own log records. */
    agentPreset?: string;
    prompt?: string;
  }): Promise<CreateAnswer> {
    return this.agentCall("threads.create", input, readCreate);
  }

  /** Sets how much this thread may do without asking. The daemon tells the agent
   * first and writes the row second, so a refusal leaves both unchanged. */
  setWorkMode(threadId: string, workMode: WorkMode): Promise<ThreadAnswer> {
    return this.call("threads.setWorkMode", { threadId, workMode }, readThread);
  }

  renameThread(threadId: string, title: string): Promise<RenameAnswer> {
    return this.call("threads.rename", { threadId, title }, readRename);
  }

  settleThread(threadId: string): Promise<ThreadAnswer> {
    return this.call("threads.settle", { threadId }, readThread);
  }

  unsettleThread(threadId: string): Promise<ThreadAnswer> {
    return this.call("threads.unsettle", { threadId }, readThread);
  }

  /** Sets the desired pin state; callers that omit it retain the protocol's toggle. */
  pinThread(threadId: string, pinned?: boolean): Promise<ThreadAnswer> {
    return this.call("threads.pin", { threadId, ...(pinned === undefined ? {} : { pinned }) }, readThread);
  }

  /** Moves a thread out of the sidebar's list. Reversible — `unarchiveThread` is
   * the way back, which is the whole difference from deleting one. */
  archiveThread(threadId: string): Promise<ThreadAnswer> {
    return this.call("threads.archive", { threadId }, readThread);
  }

  unarchiveThread(threadId: string): Promise<ThreadAnswer> {
    return this.call("threads.unarchive", { threadId }, readThread);
  }

  /** Ends a thread. There is no undo: the daemon keeps the row only so the log
   * that names it stays readable, and every read that offers an action on it
   * stops answering. The checkout is left where it is — removing that is
   * `removeWorktree`'s decision, with its own "last thread on this path" rule. */
  deleteThread(threadId: string): Promise<ThreadAnswer> {
    return this.call("threads.delete", { threadId }, readThread);
  }

  /** Makes Pi's queue hold exactly these prompts.
   *
   * `expectedQueueRevision` is the `throughSeq` of the queue the caller read. It
   * is what lets two windows edit one queue: if the daemon has moved on, this
   * request is built on a queue that no longer exists, and the refusal carries
   * the queue that won. */
  replaceQueue(
    threadId: string,
    steering: readonly (string | QueueRewriteItem)[],
    followUp: readonly (string | QueueRewriteItem)[],
    expectedQueueRevision?: number,
  ): Promise<ReplaceQueueAnswer> {
    return this.call(
      "threads.replaceQueue",
      {
        threadId,
        steering: queuePayload(steering),
        followUp: queuePayload(followUp),
        ...(expectedQueueRevision === undefined ? {} : { expectedQueueRevision }),
      },
      readReplaceQueue,
    );
  }

  /** A page of thread rows. */
  listThreads(input: { cursor?: string; limit?: number; projectId?: string } = {}): Promise<ThreadPage> {
    return this.call("threads.list", input, checkThreadPage);
  }

  /** A page of one thread's transcript. The thread subscription's snapshot
   * already carries the first page; this is what reads back past it. */
  listMessages(
    threadId: string,
    input: { cursor?: string; limit?: number } = {},
  ): Promise<TranscriptPage> {
    return this.call("threads.messages", { threadId, ...input }, checkTranscriptPage);
  }

  /** The bytes behind one image a tool call reported.
   *
   * A row names its picture instead of carrying it, so a transcript page stays a
   * page. This is asked when the row is drawn, and again after a reconnect; the
   * answer is the same image a content-addressed reference names. */
  callImage(threadId: string, ref: string): Promise<CallImage> {
    return this.call("threads.image", { threadId, ref }, checkCallImage);
  }

  /** The bytes of one image file a reply named by path.
   *
   * A reply that points at a screenshot on this machine writes its path, and the
   * window cannot read a local file (local media loads only under
   * `capabilities.fs.read`, which this app does not ask for). The daemon reads it
   * and answers in the shape `callImage` already has, so both draw from a `data:`
   * URI. A relative path is resolved by the daemon against the thread's workspace. */
  imageFile(threadId: string, path: string): Promise<ImageFile> {
    return this.call("threads.imageFile", { threadId, path }, checkImageFile);
  }

  /** One file or directory a Markdown link named, read by the daemon for in-app
   * preview. Relative paths resolve against the thread's workspace and `~/`
   * expands on the daemon's host. */
  readFile(threadId: string, path: string): Promise<ThreadFile> {
    return this.call("threads.readFile", { threadId, path }, checkThreadFile);
  }

  /* ----------------------------------------------------------- projects ---- */

  /** Says which checkout a project is. The daemon refuses a path that does not
   * exist, so a thread can never be created that has nowhere to run. */
  registerProject(input: { path: string; label?: string; projectId?: string }): Promise<Project> {
    return this.call("projects.register", input, (value) => checkProject(value, "answer"));
  }

  listProjects(): Promise<ProjectsAnswer> {
    return this.call("projects.list", {}, readProjects);
  }

  /** Deletes one project and every thread that runs in it. The checkout is not
   * touched: the daemon never removes files. */
  deleteProject(projectId: string): Promise<ProjectDeleteAnswer> {
    return this.call("projects.delete", { projectId }, readProjectDelete);
  }

  /** A repository key derived by the project's own daemon, or null for a local folder. */
  projectRepository(projectId: string): Promise<string | null> {
    return this.call("projects.repository", { projectId }, (value) => {
      const key = object(value, "a repository identity").repositoryKey;
      if (key === null || typeof key === "string") return key;
      throw new Error("repositoryKey must be a string or null");
    });
  }

  /* -------------------------------------------------------- environment ---- */

  /** Which Pi the daemon would start for a new thread.
   *
   * Read rather than remembered: the setting is the daemon's, and the answer also
   * says what it would actually exec and why, if nothing, so the settings dialog
   * shows one truth instead of the path this window happens to have. */
  piProgram(): Promise<PiProgram> {
    return this.call("environment.piProgram", {}, (value) => checkPiProgram(value, "answer"));
  }

  /** Names the Pi program the daemon starts, or clears the setting with null.
   *
   * The answer is the same shape as a read, which is what the panel wants: a path
   * the daemon accepted still has to be resolved, and a resolved path is how the
   * user learns the setting took effect. */
  setPiProgram(program: string | null): Promise<PiProgram> {
    return this.call("environment.setPiProgram", { program }, (value) =>
      checkPiProgram(value, "answer"),
    );
  }

  /** Reads every adapted agent's enabled state, configured binary path, and
   * resolved executable on this daemon. */
  agentSettings(): Promise<AgentSettings> {
    return this.call("environment.agents", {}, (value) => checkAgentSettings(value, "answer"));
  }

  /** Updates one adapted agent's enabled flag and/or configured binary path.
   * Omitted fields remain unchanged; `binaryPath: null` clears a custom path. */
  setAgent(
    agent: AgentKind,
    patch: { enabled?: boolean; binaryPath?: string | null },
  ): Promise<AgentSettings> {
    const payload: Record<string, JsonValue> = { agent };
    if (patch.enabled !== undefined) payload.enabled = patch.enabled;
    if (patch.binaryPath !== undefined) payload.binaryPath = patch.binaryPath;
    return this.call("environment.setAgent", payload, (value) =>
      checkAgentSettings(value, "answer"),
    );
  }

  /* ---------------------------------------------------------- workspace ---- */

  /** Lists directories on this environment for the project picker. An empty path starts at home. */
  browseProjects(path: string): Promise<{ path: string; entries: string[] }> {
    return this.call("projects.browse", { path }, (value) => {
      const answer = object(value, "a directory listing");
      return { path: text(answer, "path"), entries: texts(answer, "entries") };
    });
  }

  /** The repository one directory belongs to: root, branch, remote, checkouts. */
  probeWorkspace(workspace: string): Promise<WorkspaceProbe> {
    return this.call("workspace.probe", { workspace }, readProbe);
  }

  /** Local branch names, for the base-branch picker. */
  branches(workspace: string): Promise<BranchesAnswer> {
    return this.call("workspace.branches", { workspace }, readBranches);
  }

  workspaceChanges(threadId: string): Promise<WorkspaceChanges> {
    return this.call("workspace.changes", { threadId }, readWorkspaceChanges, { timeoutMs: WORKSPACE_CHANGES_ANSWER_MS });
  }

  /** Every path the thread's checkout carries, for the composer's `@` list. */
  workspaceFiles(threadId: string): Promise<WorkspaceFiles> {
    return this.call("workspace.files", { threadId }, (value) => {
      const answer = object(value, "workspace files");
      return { isGitRepo: flag(answer, "isGitRepo"), files: texts(answer, "files"), truncated: flag(answer, "truncated") };
    }, { timeoutMs: WORKSPACE_CHANGES_ANSWER_MS });
  }

  workspaceChangePatch(threadId: string, file: WorkspaceChange): Promise<WorkspaceChangePatch> {
    return this.call("workspace.changePatch", { threadId, kind: file.kind, path: file.path }, (value) => {
      const answer = object(value, "a workspace change patch");
      return { text: text(answer, "text"), truncated: flag(answer, "truncated") };
    }, { timeoutMs: WORKSPACE_CHANGES_ANSWER_MS });
  }

  gitDeliveryStatus(threadId: string): Promise<GitDeliveryStatus> {
    return this.call("workspace.deliveryStatus", { threadId }, (value) => {
      const answer = object(value, "Git delivery status");
      return {
        head: text(answer, "head"), branch: optionalText(answer, "branch"), remote: optionalText(answer, "remote"),
        upstream: optionalText(answer, "upstream"),
      };
    });
  }

  commitWorkspace(threadId: string, files: string[], message: string, status: GitDeliveryStatus): Promise<{ head: string; output: string }> {
    return this.call("workspace.commit", { threadId, files, message, head: status.head, branch: status.branch }, (value) => {
      const answer = object(value, "a Git commit result");
      return { head: text(answer, "head"), output: text(answer, "output") };
    }, { timeoutMs: 70_000 });
  }

  pushWorkspace(threadId: string, status: GitDeliveryStatus): Promise<string> {
    return this.call("workspace.push", { threadId, head: status.head, branch: status.branch, remote: status.remote }, (value) => {
      return text(object(value, "a Git push result"), "output");
    }, { timeoutMs: 85_000 });
  }

  workspacePullRequest(threadId: string, branch: string): Promise<GitPullRequest | null> {
    return this.call("workspace.pullRequest", { threadId, branch }, (value) => {
      const raw = object(value, "GitHub pull request status").pullRequest;
      if (raw === null) return null;
      const answer = object(raw, "a GitHub pull request");
      const number = unsignedIntegerOrNull(answer.number);
      const url = text(answer, "url");
      if (number === null || !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/.test(url)) {
        throw new Error("invalid pull request identity");
      }
      return {
        number, url, title: text(answer, "title"), state: text(answer, "state"),
        isDraft: flag(answer, "isDraft"), mergeStateStatus: optionalText(answer, "mergeStateStatus"),
      };
    }, { timeoutMs: 22_000 });
  }

  projectScripts(threadId: string): Promise<ProjectScripts> {
    return this.call("projects.scripts", { threadId }, readProjectScripts);
  }

  searchMessages(query: string): Promise<MessageSearchHit[]> {
    return this.call("threads.searchMessages", { query }, (value) => {
      const answer = object(value, "message search results");
      if (!Array.isArray(answer.hits)) throw new Error("hits to be an array");
      return answer.hits.map((entry) => {
        const hit = object(entry, "a message search result");
        return {
          threadId: text(hit, "threadId"), messageId: text(hit, "messageId"), title: text(hit, "title"),
          project: text(hit, "project"), atMs: unsignedIntegerOrNull(hit.atMs), snippet: text(hit, "snippet"),
        };
      });
    }, { timeoutMs: 8_000 });
  }

  searchMessage(threadId: string, messageId: string): Promise<SearchMessage> {
    return this.call("threads.searchMessage", { threadId, messageId }, (value) => {
      const answer = object(value, "a searched message");
      const role = answer.role;
      if (role !== "user" && role !== "assistant") throw new Error("invalid message role");
      return {
        role, body: text(answer, "body"), atMs: unsignedIntegerOrNull(answer.atMs), truncated: flag(answer, "truncated"),
      };
    }, { timeoutMs: 8_000 });
  }

  saveProjectScripts(threadId: string, config: ProjectScripts): Promise<ProjectScripts> {
    return this.call("projects.saveScripts", { threadId, config }, readProjectScripts);
  }

  runProjectScript(threadId: string, name: string, revision: number): Promise<ProjectScriptResult> {
    return this.call("workspace.runScript", { threadId, name, revision }, (value) => {
      const answer = object(value, "a project script result");
      return {
        exitCode: unsignedIntegerOrNull(answer.exitCode),
        output: text(answer, "output"),
        truncated: flag(answer, "truncated"),
      };
    }, { timeoutMs: 105_000 });
  }

  /** Makes a managed checkout for a thread and starts its process there.
   *
   * The daemon waits for the checkout — its own bound is two minutes — so this
   * call gets a longer answer window than the default rather than reporting an
   * unknown outcome while the daemon is still working correctly. The progress the
   * user watches does not come from this answer: it arrives as `worktreeSetup`
   * snapshots on the thread's subscription, which is also what a caller should
   * act on. */
  createWorktree(input: {
    threadId: string;
    workspace: string;
    branch: string;
    baseRef?: string;
    /** Start the checkout at the base branch's remote tip. Left out, the daemon
     * reads it as yes; a repository with no remote skips the fetch either way, and
     * the setup's stage list says which happened. */
    startFromOrigin?: boolean;
    /** The composition the harness session is built from, when this checkout is
     * what starts it. */
    agentPreset?: string;
    prompt?: string;
  }): Promise<WorktreeAnswer> {
    return this.call(
      "workspace.createWorktree",
      input,
      readWorktree,
      { timeoutMs: 225_000 },
    );
  }

  /** Deletes one managed checkout and takes the thread's row off it. The daemon
   * checks both questions that decide what gets deleted: that the path really is
   * this thread's checkout, and that no other thread is on it. */
  removeWorktree(
    threadId: string,
    workspace: string,
    path: string,
  ): Promise<RemoveWorktreeAnswer> {
    return this.call("workspace.removeWorktree", { threadId, workspace, path }, readRemoveWorktree);
  }

  /** Points a thread at a checkout that already exists — one another thread made,
   * or one the user made — and starts its process there.
   *
   * Creating a checkout is not the only way to want to work in one, so this is the
   * other half of T3 Code's reuse choice. The daemon checks the path against the
   * repository's own `git worktree list` and reads the branch off that checkout, so
   * a caller cannot name a directory the thread has no claim on, or a branch the
   * checkout is not on. */
  attachWorktree(
    threadId: string,
    workspace: string,
    path: string,
  ): Promise<AttachWorktreeAnswer> {
    return this.call("workspace.attachWorktree", { threadId, workspace, path }, readAttachWorktree);
  }

  /* ------------------------------------------------------------- shared ---- */

  /** One request: send it, read the answer, and turn anything else into a
   * `DaemonFailure` that says which kind of "else" it was. */
  /** One command that may have to bring an agent up before it can answer: a thread
   * with no live process is started where its row says it runs. The only difference
   * from `call` is the bound. */
  private async agentCall<T>(
    method: Method,
    payload: JsonValue,
    read: (value: unknown) => T,
  ): Promise<T> {
    return this.call(method, payload, read, { timeoutMs: SLOW_WORK_ANSWER_MS });
  }

  private async call<T>(
    method: Method,
    payload: JsonValue,
    read: (value: unknown) => T,
    options: RequestOptions = {},
  ): Promise<T> {
    let response: Response;
    try {
      response = await this.transport.request(method, payload, options);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (error instanceof DaemonOutcomeUnknown) {
        throw DaemonFailure.unknown(method, detail, error.commandId);
      }
      if (error instanceof DaemonUnsupportedCapability) {
        throw DaemonFailure.unsupported(method, detail);
      }
      throw DaemonFailure.notSent(method, detail);
    }
    if (!response.ok) throw DaemonFailure.refused(method, response);
    try {
      return read(response.data);
    } catch (error) {
      throw DaemonFailure.badAnswer(method, error instanceof Error ? error.message : String(error));
    }
  }
}

/** The daemon's own bounds on the slowest things it does, plus the socket's share:
 * two minutes for a checkout, ninety seconds for bringing an agent up
 * (`READY_TIMEOUT` in `dshweb::host`). A client that used the default 30 s here would
 * give up on a daemon that is still right — and a prompt's caller would be told its
 * outcome is unknown over a start that is still arriving. */
const SLOW_WORK_ANSWER_MS = 150_000;
/** One submission can prepare a checkout, boot an agent and configure it in order. */
const SUBMISSION_ANSWER_MS = 360_000;
const WORKSPACE_CHANGES_ANSWER_MS = 12_000;

/** The payload of a `pi.send`, `pi.steer` or `pi.followUp`.
 *
 * The images are left out when there are none: a prompt with nothing attached is
 * the common case, and a field the daemon reads as "no images" either way has no
 * reason to ride on every frame. */
function promptPayload(
  threadId: string,
  text: string,
  images: readonly PromptImage[],
  files: readonly PromptFile[] = [],
): JsonValue {
  if (images.length === 0 && files.length === 0) return { threadId, text };
  return {
    threadId,
    text,
    ...(images.length === 0 ? {} : { images: images.map((image) => ({ data: image.data, mimeType: image.mimeType })) }),
    ...(files.length === 0 ? {} : { files: files.map((file) => ({ name: file.name, mimeType: file.mimeType, data: file.data })) }),
  };
}

function queuePayload(
  items: readonly (string | QueueRewriteItem)[],
): string[] | Array<{
  text: string;
  promptText: string;
  files: Array<{ name: string; mimeType: string; size: number; path: string }>;
}> {
  return items.every((item) => typeof item === "string")
    ? [...items] as string[]
    : items.map((item) => typeof item === "string"
      ? { text: item, promptText: "", files: [] }
      : {
        text: item.text,
        promptText: item.promptText,
        files: item.files.map((file) => ({
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          path: file.path,
        })),
      });
}

/* ------------------------------------------------------------------ readers ---- */

/** The answer's envelope: every method below answers with an object, and `null`
 * data is not one. */
function object(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`expected ${what}`);
  }
  return value as Record<string, unknown>;
}

function exitCode(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("expected a terminal exit code");
  }
  return value;
}

function readTerminal(value: unknown): TerminalSession {
  const row = object(value, "terminal session");
  const { id, tabId, axis, number, cwd } = row;
  if (typeof id !== "string" || typeof tabId !== "string" ||
      (axis !== "horizontal" && axis !== "vertical") ||
      typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 ||
      typeof cwd !== "string") throw new Error("invalid terminal session");
  return { id, tabId, axis, number, cwd, exitCode: exitCode(row.exitCode) };
}

function readTerminalPage(value: unknown): TerminalPage {
  const row = object(value, "terminal output");
  const { cursor, data, reset, caughtUp } = row;
  if (typeof cursor !== "number" || !Number.isSafeInteger(cursor) || cursor < 0 ||
      typeof data !== "string" || typeof reset !== "boolean" || typeof caughtUp !== "boolean") {
    throw new Error("invalid terminal output");
  }
  let size: TerminalPage["size"] = null;
  if (row.size !== undefined) {
    const { cols, rows } = object(row.size, "terminal size");
    if (typeof cols !== "number" || !Number.isInteger(cols) || cols < 1 || cols > 512 ||
        typeof rows !== "number" || !Number.isInteger(rows) || rows < 1 || rows > 512) {
      throw new Error("invalid terminal size");
    }
    size = { cols, rows };
  }
  return { cursor, data, size, reset, caughtUp, exitCode: exitCode(row.exitCode) };
}

function text(object: Record<string, unknown>, key: string): string {
  const value = object[key];
  if (typeof value !== "string") throw new Error(`${key} to be a string`);
  return value;
}

function optionalText(object: Record<string, unknown>, key: string): string | null {
  const value = object[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error(`${key} to be a string or null`);
  return value;
}

function flag(object: Record<string, unknown>, key: string): boolean {
  const value = object[key];
  if (typeof value !== "boolean") throw new Error(`${key} to be a boolean`);
  return value;
}

function texts(object: Record<string, unknown>, key: string): string[] {
  const value = object[key];
  if (!Array.isArray(value)) throw new Error(`${key} to be an array of strings`);
  return value.map((entry) => {
    if (typeof entry !== "string") throw new Error(`${key} to be an array of strings`);
    return entry;
  });
}

function whole(object: Record<string, unknown>, key: string): number {
  const value = object[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${key} to be a whole number`);
  }
  return value;
}

function readSubmit(value: unknown): SubmitAnswer {
  const answer = object(value, "a submission answer");
  return { ...readSend(value), runId: text(answer, "runId"), messageId: text(answer, "messageId") };
}

function readSend(value: unknown): SendAnswer {
  const answer = object(value, "a send answer");
  return { threadId: text(answer, "threadId"), disposition: optionalText(answer, "disposition") };
}

function readThread(value: unknown): ThreadAnswer {
  const answer = object(value, "a thread answer");
  return { threadId: text(answer, "threadId") };
}

function readAbort(value: unknown): AbortAnswer {
  const answer = object(value, "an abort answer");
  return { threadId: text(answer, "threadId"), aborted: flag(answer, "aborted") };
}

function readClearQueue(value: unknown): ClearQueueAnswer {
  const answer = object(value, "a clear-queue answer");
  return { threadId: text(answer, "threadId"), cleared: texts(answer, "cleared") };
}

function readDialog(value: unknown): DialogAnswer {
  const answer = object(value, "a dialog answer");
  return { threadId: text(answer, "threadId"), dialogId: text(answer, "dialogId") };
}

function readCreate(value: unknown): CreateAnswer {
  const answer = object(value, "a create answer");
  const thread = answer.thread;
  return {
    threadId: text(answer, "threadId"),
    thread:
      thread === null || thread === undefined
        ? null
        : checkThreadShell(thread, "answer.thread"),
  };
}

function readRename(value: unknown): RenameAnswer {
  const answer = object(value, "a rename answer");
  return { threadId: text(answer, "threadId"), piNotified: flag(answer, "piNotified") };
}

function readReplaceQueue(value: unknown): ReplaceQueueAnswer {
  const answer = object(value, "a queue answer");
  const queue = object(answer.queue, "a queue");
  return {
    threadId: text(answer, "threadId"),
    queue: { steering: texts(queue, "steering"), followUp: texts(queue, "followUp") },
    resent: whole(answer, "resent"),
  };
}

function readWorktree(value: unknown): WorktreeAnswer {
  const answer = object(value, "a worktree answer");
  return { threadId: text(answer, "threadId"), worktreePath: text(answer, "worktreePath") };
}

function readRemoveWorktree(value: unknown): RemoveWorktreeAnswer {
  const answer = object(value, "a remove-worktree answer");
  return { threadId: text(answer, "threadId"), removedPath: text(answer, "removedPath") };
}

function readAttachWorktree(value: unknown): AttachWorktreeAnswer {
  const answer = object(value, "an attach-worktree answer");
  return {
    threadId: text(answer, "threadId"),
    worktreePath: text(answer, "worktreePath"),
    branch: optionalText(answer, "branch"),
  };
}

/** One stored conversation, as the harness host lists it. */
export type StoredSession = {
  sessionId: string;
  title: string;
  cwd: string;
  updatedAtMs: number | null;
};

export type SessionsAnswer = {
  sessions: StoredSession[];
  /** Why the host could not be asked, when it could not. */
  problem: string | null;
};

export type HarnessCredential = {
  reference: string;
  provider: string;
  configured: boolean;
  source: string | null;
  writable: boolean;
};

export type HarnessCredentialsAnswer = {
  credentials: HarnessCredential[];
  problem: string | null;
};

function readHarnessCredentials(value: unknown): HarnessCredentialsAnswer {
  const answer = object(value, "a credentials answer");
  const data = object(answer.data, "credentials");
  const list = data.credentials;
  const credentials: HarnessCredential[] = [];
  if (Array.isArray(list)) {
    for (const row of list) {
      const entry = row as {
        reference?: unknown;
        provider?: unknown;
        configured?: unknown;
        source?: unknown;
        writable?: unknown;
      };
      if (typeof entry.reference !== "string" || entry.reference === "") continue;
      credentials.push({
        reference: entry.reference,
        provider: typeof entry.provider === "string" ? entry.provider : "",
        configured: entry.configured === true,
        source: typeof entry.source === "string" ? entry.source : null,
        writable: entry.writable === true,
      });
    }
  }
  return {
    credentials,
    problem: typeof data.problem === "string" && data.problem !== "" ? data.problem : null,
  };
}

function readFork(value: unknown): { threadId: string; sourceThreadId: string } {
  const answer = object(value, "a fork answer");
  return { threadId: text(answer, "threadId"), sourceThreadId: text(answer, "sourceThreadId") };
}

function readJobOutput(value: unknown): { output: string | null } {
  const answer = object(value, "a job output answer");
  const output = answer.output;
  return { output: typeof output === "string" ? output : null };
}

function readCredential(value: unknown): { reference: string } {
  const answer = object(value, "a credential answer");
  return { reference: text(answer, "reference") };
}

function readSessions(value: unknown): SessionsAnswer {
  const answer = object(value, "a sessions answer");
  const data = object(answer.data, "sessions");
  const list = data.sessions;
  const sessions: StoredSession[] = [];
  if (Array.isArray(list)) {
    for (const row of list) {
      const entry = row as { sessionId?: unknown; title?: unknown; cwd?: unknown; updatedAtMs?: unknown };
      if (typeof entry.sessionId !== "string" || entry.sessionId === "") continue;
      sessions.push({
        sessionId: entry.sessionId,
        title: typeof entry.title === "string" && entry.title !== "" ? entry.title : entry.sessionId,
        cwd: typeof entry.cwd === "string" ? entry.cwd : "",
        updatedAtMs: typeof entry.updatedAtMs === "number" ? entry.updatedAtMs : null,
      });
    }
  }
  return {
    sessions,
    problem: typeof data.problem === "string" && data.problem !== "" ? data.problem : null,
  };
}

function readPiData(value: unknown): PiDataAnswer {
  const answer = object(value, "a Pi data answer");
  const data = answer.data;
  return {
    threadId: text(answer, "threadId"),
    data: data === undefined ? null : (data as JsonValue),
  };
}

/** The preset a change settled on, as the host resolved it. */
function readPresetChange(value: unknown): CatalogAnswer & { threadId: string } {
  const answer = object(value, "a preset change");
  return {
    threadId: text(answer, "threadId"),
    data: answer.data === undefined ? null : (answer.data as JsonValue),
  };
}

/** A catalog answer carries no thread: it is the answer for a model picker whose
 * thread does not exist yet. */
function readCatalog(value: unknown): CatalogAnswer {
  const answer = object(value, "a catalog answer");
  return { data: answer.data === undefined ? null : (answer.data as JsonValue) };
}

function readBranches(value: unknown): BranchesAnswer {
  return { branches: texts(object(value, "a branch list"), "branches") };
}

const USAGE_AGENTS: readonly AgentKind[] = ["pi", "dsh", "codex", "claude", "omp", "ei", "agy"];

function readUsageRecord(value: unknown): UsageRecord {
  const row = object(value, "a usage record");
  const agent = row.agent;
  if (typeof agent !== "string" || !USAGE_AGENTS.includes(agent as AgentKind)) {
    throw new Error("a usage record's agent to be a known agent");
  }
  return {
    atMs: whole(row, "atMs"),
    threadId: text(row, "threadId"),
    projectId: text(row, "projectId"),
    projectLabel: text(row, "projectLabel"),
    agent: agent as AgentKind,
    modelProvider: optionalText(row, "modelProvider"),
    modelId: optionalText(row, "modelId"),
    inputTokens: whole(row, "inputTokens"),
    outputTokens: whole(row, "outputTokens"),
    cacheReadTokens: whole(row, "cacheReadTokens"),
    cacheWriteTokens: whole(row, "cacheWriteTokens"),
  };
}

function readWorkspaceChanges(value: unknown): WorkspaceChanges {
  const answer = object(value, "workspace changes");
  if (!Array.isArray(answer.files)) throw new Error("files to be an array");
  return {
    isGitRepo: flag(answer, "isGitRepo"),
    truncated: flag(answer, "truncated"),
    files: answer.files.map((entry) => {
      const file = object(entry, "a changed file");
      const kind = file.kind;
      if (kind !== "staged" && kind !== "unstaged" && kind !== "untracked") {
        throw new Error("invalid workspace change kind");
      }
      return { path: text(file, "path"), kind, added: unsignedIntegerOrNull(file.added), removed: unsignedIntegerOrNull(file.removed) };
    }),
  };
}

function unsignedIntegerOrNull(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  throw new Error("expected a non-negative integer or null");
}

function readProjectScripts(value: unknown): ProjectScripts {
  const answer = object(value, "project scripts");
  const revision = unsignedIntegerOrNull(answer.revision);
  if (revision === null || !Array.isArray(answer.scripts)) throw new Error("invalid project script configuration");
  return {
    revision, setup: optionalText(answer, "setup"),
    scripts: answer.scripts.map((value) => {
      const script = object(value, "a project script");
      return { name: text(script, "name"), command: text(script, "command") };
    }),
  };
}

function readProjectDelete(value: unknown): ProjectDeleteAnswer {
  const answer = object(value, "a project delete answer");
  return { projectId: text(answer, "projectId") };
}

function readProjects(value: unknown): ProjectsAnswer {
  const answer = object(value, "a project list");
  const projects = answer.projects;
  if (!Array.isArray(projects)) throw new Error("projects to be an array");
  return {
    projects: projects.map((entry, index) => checkProject(entry, `answer.projects[${index}]`)),
  };
}

function readProbe(value: unknown): WorkspaceProbe {
  const probe = object(value, "a workspace probe");
  const worktrees = probe.worktrees;
  if (!Array.isArray(worktrees)) throw new Error("worktrees to be an array");
  return {
    isGitRepo: flag(probe, "isGitRepo"),
    repoRoot: text(probe, "repoRoot"),
    branch: optionalText(probe, "branch"),
    hasOrigin: flag(probe, "hasOrigin"),
    worktreesDir: text(probe, "worktreesDir"),
    worktrees: worktrees.map((entry) => {
      const row = object(entry, "a worktree row");
      return { path: text(row, "path"), branch: optionalText(row, "branch") };
    }),
  };
}
