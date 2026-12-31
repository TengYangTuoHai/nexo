/**
 * T6c: the GUI's calls to the daemon, over a transport the test answers by hand.
 *
 * No daemon and no network here. What is under test is the part the call sites
 * depend on and cannot re-derive themselves: what a command does when the daemon
 * refuses, when it never answers, and when it answers with something protocol 1
 * does not describe. A call site that had to make those three decisions would
 * make them three different ways.
 *
 * One case goes through the real `DaemonClient` over a fake socket, because the
 * distinction between "no answer" and "the request never left" is the client's to
 * make, not this file's to assume.
 */
import { describe, expect, test } from "nsh/test";
import { DaemonCommands, DaemonFailure, submissionFailureDetails } from "../src/daemonCommands";
import { DaemonClient, DaemonTimeout } from "../src/daemonClient";
import type { RequestOptions } from "../src/daemonClient";
import type { ErrorCode, JsonValue, Method, Response, Retry } from "../src/protocol";

/** The transport the commands are given: it records what was asked and answers
 * with whatever the test decided the daemon would say. */
class FakeTransport {
  readonly sent: Array<{ method: Method; payload: JsonValue; options: RequestOptions }> = [];
  private answer: (method: Method) => Response | Promise<Response> = () => ok({});
  private failure: Error | null = null;

  /** Subscriptions are frames, not commands; a command test never sends one. */
  subscribe(): Promise<void> { return Promise.resolve(); }
  unsubscribe(): void {}

  /** What the next call of `method` answers with. */
  replies(data: JsonValue): void {
    this.answer = () => ok(data);
  }

  repliesMethod(handler: (method: Method) => Response): void {
    this.answer = handler;
  }

  /** The daemon answered with a protocol error. */
  refuses(
    code: ErrorCode,
    message: string,
    retry: Retry = "never",
    details: JsonValue | null = null,
  ): void {
    this.answer = (method) => ({
      requestId: "r", commandId: "c",
      ok: false,
      data: null,
      error: { code, message, retry, details },
    });
  }

  /** The request could not be sent: the socket is gone. */
  fails(why: string): void {
    this.failure = new Error(why);
  }

  /** The request went out and nothing answered it — the client's own timer. */
  neverAnswers(detail: string): void {
    this.failure = new DaemonTimeout(detail);
  }

  async request(
    method: Method,
    payload: JsonValue,
    options: RequestOptions = {},
  ): Promise<Response> {
    this.sent.push({ method, payload, options });
    if (this.failure !== null) throw this.failure;
    return this.answer(method);
  }

  /** The one request that was sent. */
  only(): { method: Method; payload: JsonValue; options: RequestOptions } {
    if (this.sent.length !== 1) throw new Error(`${this.sent.length} requests were sent`);
    return this.sent[0];
  }
}

function ok(data: JsonValue): Response {
  return { requestId: "r", commandId: "c", ok: true, data, error: null };
}

/** Runs one call and returns the failure it raised. */
async function failureOf(call: () => Promise<unknown>): Promise<DaemonFailure> {
  try {
    await call();
  } catch (error) {
    if (error instanceof DaemonFailure) return error;
    throw new Error(`not a DaemonFailure: ${String(error)}`);
  }
  throw new Error("the call succeeded");
}

test("repository identity reads the registered project's canonical key", async () => {
  const transport = new FakeTransport();
  transport.replies({ repositoryKey: "github.com/team/repo" });
  expect(await new DaemonCommands(transport).projectRepository("p-1")).toBe("github.com/team/repo");
  expect(transport.only().payload).toEqual({ projectId: "p-1" });
  const invalid = new FakeTransport();
  invalid.replies({ repositoryKey: 42 });
  expect((await failureOf(() => new DaemonCommands(invalid).projectRepository("p-1"))).code).toBe("BAD_ANSWER");
});

test("a project delete sends the project id and reads the answer back", async () => {
  const transport = new FakeTransport();
  transport.replies({ projectId: "p-1" });
  expect(await new DaemonCommands(transport).deleteProject("p-1")).toEqual({ projectId: "p-1" });
  expect(transport.only().payload).toEqual({ projectId: "p-1" });
  const invalid = new FakeTransport();
  invalid.replies({});
  expect((await failureOf(() => new DaemonCommands(invalid).deleteProject("p-1"))).code).toBe("BAD_ANSWER");
});

test("workspace changes use the daemon's thread id and read one selected patch", async () => {
  const summary = new FakeTransport();
  const file = { path: "src/a.ts", kind: "unstaged", added: 3, removed: 1 } as const;
  summary.replies({ isGitRepo: true, files: [file], truncated: false });
  const answer = await new DaemonCommands(summary).workspaceChanges("t-1");
  expect(answer.files).toEqual([file]);
  expect(summary.only().payload).toEqual({ threadId: "t-1" });

  const patch = new FakeTransport();
  patch.replies({ text: "+code", truncated: false });
  expect(await new DaemonCommands(patch).workspaceChangePatch("t-1", answer.files[0])).toEqual({ text: "+code", truncated: false });
  expect(patch.only().payload).toEqual({ threadId: "t-1", path: "src/a.ts", kind: "unstaged" });

  const invalid = new FakeTransport();
  invalid.replies({ isGitRepo: true, files: [{ ...file, added: -1 }], truncated: false });
  expect((await failureOf(() => new DaemonCommands(invalid).workspaceChanges("t-1"))).code).toBe("BAD_ANSWER");
});

test("delivery carries reviewed refs and exact selected file names", async () => {
  const transport = new FakeTransport();
  const status = { head: "reviewed", branch: "feature/test", remote: "origin", upstream: null };
  const files = [" [path with spaces]\t.md "];
  transport.repliesMethod((method) => method === "workspace.commit" ? ok({ head: "committed", output: "committed files" }) : ok({ output: "pushed" }));
  const commands = new DaemonCommands(transport);
  const commit = await commands.commitWorkspace("t-1", files, "Save change", status);
  await commands.pushWorkspace("t-1", { ...status, head: commit.head });
  expect(transport.sent.map(({ method, payload }) => ({ method, payload }))).toEqual([
    { method: "workspace.commit", payload: { threadId: "t-1", files, message: "Save change", head: "reviewed", branch: "feature/test" } },
    { method: "workspace.push", payload: { threadId: "t-1", head: "committed", branch: "feature/test", remote: "origin" } },
  ]);

  transport.replies({ pullRequest: { number: 27, title: "Review patch", state: "OPEN", isDraft: false, url: "https://github.com.example.test/team/repo/pull/27" } });
  expect((await failureOf(() => commands.workspacePullRequest("t-1", "feature/test"))).code).toBe("BAD_ANSWER");
});

test("terminal reads preserve resize frames and accept older pages with no dimensions", async () => {
  const transport = new FakeTransport();
  const commands = new DaemonCommands(transport);
  const page = { cursor: 41, data: "", reset: false, caughtUp: false, exitCode: null };
  const size = { cols: 50, rows: 23 };
  transport.replies({ ...page, size });
  expect(await commands.readTerminal("t-1", "term-1", 40)).toEqual({ ...page, size });
  expect(transport.only().payload).toEqual({ threadId: "t-1", terminalId: "term-1", cursor: 40 });
  transport.replies(page);
  expect((await commands.readTerminal("t-1", "term-1", null)).size).toBeNull();
  transport.replies({ ...page, size: { cols: 0, rows: 23 } });
  expect((await failureOf(() => commands.readTerminal("t-1", "term-1", 40))).code).toBe("BAD_ANSWER");
});

test("a command that may start an agent gets the daemon's own bound", async () => {
  /* A thread with no live process is started before it can answer, and a harness
   * host composes its plugin tree before it listens: 90 s in the daemon against the
   * socket's 30 s default. The client would otherwise report an unknown outcome
   * over a start that is still arriving, and a prompt's caller would re-send it. */
  const prompts = new FakeTransport();
  prompts.replies({ threadId: "t-1", disposition: "turnStart" });
  await new DaemonCommands(prompts).send("t-1", "hello");
  expect(prompts.only().options.timeoutMs).toBeGreaterThan(120_000);
  expect(prompts.only().payload).toEqual({ threadId: "t-1", text: "hello" });

  const catalog = new FakeTransport();
  catalog.replies({ models: [] });
  await new DaemonCommands(catalog).catalog("dsh", "/repo");
  expect(catalog.only().options.timeoutMs).toBeGreaterThan(120_000);

  /* Work modes are answered from the daemon's own state, but through the
   * runtime table, and a retirement of some other thread can hold that table
   * for a while — so this takes the slow bound too, or the picker reports a
   * timeout over a daemon that is still right. */
  const modes = new FakeTransport();
  modes.replies({ threadId: "t-1", data: { modes: [] } });
  await new DaemonCommands(modes).availableWorkModes("t-1");
  expect(modes.only().options.timeoutMs).toBeGreaterThan(120_000);

  const draftModes = new FakeTransport();
  draftModes.replies({ data: { modes: [] } });
  await new DaemonCommands(draftModes).availableWorkModes(null, "codex");
  expect(draftModes.only().payload).toEqual({ agent: "codex" });
});

test("pin actions send explicit intent while existing toggle callers keep their payload", async () => {
  for (const pinned of [true, false, undefined]) {
    const transport = new FakeTransport();
    transport.replies({ threadId: "background-thread" });
    await new DaemonCommands(transport).pinThread("background-thread", pinned);
    expect(transport.only().method).toBe("threads.pin");
    expect(transport.only().payload).toEqual({ threadId: "background-thread", ...(pinned === undefined ? {} : { pinned }) });
  }
});

describe("the daemon's refusals reach the caller as itself", () => {
  test("a queue conflict keeps its code, its retry advice and the queue that won", async () => {
    const transport = new FakeTransport();
    transport.refuses("CONFLICT", "that queue has changed since it was read", "newCommand", {
      queue: { steering: ["someone else's prompt"], followUp: [] },
      revision: 77,
    });
    const commands = new DaemonCommands(transport);

    const failure = await failureOf(() => commands.replaceQueue("t-1", ["mine"], [], 71));
    expect(failure.code).toBe("CONFLICT");
    expect(failure.retry).toBe("newCommand");
    expect(failure.outcomeUnknown).toBe(false);
    /* The queue the daemon attached is what the UI should show, so it has to
     * survive the trip — a caller that lost it would redraw the queue it asked
     * for, which is the lie the guard exists to prevent. */
    expect(failure.details).toEqual({
      queue: { steering: ["someone else's prompt"], followUp: [] },
      revision: 77,
    });
    expect(failure.message).toBe("that queue has changed since it was read");
  });

  test("an action this build does not carry out says so in the daemon's words", async () => {
    const transport = new FakeTransport();
    transport.refuses("UNSUPPORTED_CAPABILITY", "archiving a thread is not implemented yet");
    const commands = new DaemonCommands(transport);

    const failure = await failureOf(() => commands.refreshState("t-1"));
    /* The message is written for a person, so the UI shows it rather than
     * wrapping it in a generic failure. `threads.archive` is the method in that
     * state; the GUI has no call site for it yet, so the shape is checked through
     * another method that can answer the same way. */
    expect(failure.code).toBe("UNSUPPORTED_CAPABILITY");
    expect(failure.message).toBe("archiving a thread is not implemented yet");
    expect(failure.retry).toBe("never");
  });

  test("a thread with no running process is a refusal the caller can act on", async () => {
    const transport = new FakeTransport();
    transport.refuses("RUNTIME_GONE", "that thread has no running Pi process yet", "newCommand");
    const commands = new DaemonCommands(transport);

    const failure = await failureOf(() => commands.availableModels("t-1"));
    expect(failure.code).toBe("RUNTIME_GONE");
    expect(failure.retry).toBe("newCommand");
    expect(failure.outcomeUnknown).toBe(false);
  });

  test("a request that never got an answer is an unknown outcome, not a failure", async () => {
    /* The client's own timeout type is what marks this: only that one leaves the
     * outcome in doubt. */
    const transport = new FakeTransport();
    transport.neverAnswers("no answer within 20 ms");
    const commands = new DaemonCommands(transport);

    const failure = await failureOf(() => commands.send("t-1", "did this reach Pi?"));
    expect(failure.code).toBe("OUTCOME_UNKNOWN");
    expect(failure.outcomeUnknown).toBe(true);
    expect(failure.retry).toBe("never");

    /* The same call over a socket that broke: the request did not go out, so a
     * fresh one is safe. */
    const broken = new FakeTransport();
    broken.fails("the daemon connection closed");
    const down = await failureOf(() => new DaemonCommands(broken).send("t-1", "hello"));
    expect(down.code).toBe("NOT_CONNECTED");
    expect(down.outcomeUnknown).toBe(false);
  });

  test("an answer this build cannot read is named, not passed through", async () => {
    const transport = new FakeTransport();
    transport.replies({ threadId: "t-1" });
    const commands = new DaemonCommands(transport);

    /* `pi.abort` answers with whether Pi stopped; an answer without it is a
     * protocol disagreement, and a caller handed `undefined` would read it as
     * "not aborted". */
    const failure = await failureOf(() => commands.abort("t-1"));
    expect(failure.code).toBe("BAD_ANSWER");
    expect(failure.message).toContain("aborted to be a boolean");
  });
})

describe("the calls send what the daemon's method table asks for", () => {
  test("a prompt is sent as the thread and the text, nothing else", async () => {
    const transport = new FakeTransport();
    transport.replies({ threadId: "t-1", disposition: "queued" });
    const commands = new DaemonCommands(transport);

    const answer = await commands.send("t-1", "list the files");
    expect(transport.only()).toEqual({
      method: "pi.send",
      payload: { threadId: "t-1", text: "list the files" },
      /* A send may have to start the thread's process first, so it carries the
       * agent's bound rather than the socket's default. */
      options: { timeoutMs: 150_000 },
    });
    expect(answer).toEqual({ threadId: "t-1", disposition: "queued" });
  });

  test("a Pi build that says nothing about disposition reads as unknown", async () => {
    const transport = new FakeTransport();
    transport.replies({ threadId: "t-1" });
    const answer = await new DaemonCommands(transport).steer("t-1", "also count them");
    expect(answer.disposition).toBe(null);
  });

  test("a queue edit carries the revision it was written from, when it has one", async () => {
    const transport = new FakeTransport();
    transport.replies({
      threadId: "t-1",
      queue: { steering: ["one"], followUp: ["two"] },
      resent: 2,
    });
    const commands = new DaemonCommands(transport);

    await commands.replaceQueue("t-1", ["one"], ["two"], 41);
    expect(transport.only().payload).toEqual({
      threadId: "t-1",
      steering: ["one"],
      followUp: ["two"],
      expectedQueueRevision: 41,
    });

    /* Without a revision the key is absent rather than null: the daemon reads an
     * absent key as "do not guard", and a null as a malformed number. */
    await commands.replaceQueue("t-1", [], []);
    expect(transport.sent[1].payload).toEqual({ threadId: "t-1", steering: [], followUp: [] });
  });

  test("an empty queue is a real answer, not a missing one", async () => {
    const transport = new FakeTransport();
    transport.replies({ threadId: "t-1", queue: { steering: [], followUp: [] }, resent: 0 });
    const answer = await new DaemonCommands(transport).replaceQueue("t-1", [], [], 9);
    expect(answer).toEqual({
      threadId: "t-1",
      queue: { steering: [], followUp: [] },
      resent: 0,
    });
  });

  test("Esc's clear hands back the prompts, so the composer can put them back", async () => {
    const transport = new FakeTransport();
    transport.replies({ threadId: "t-1", cleared: ["first", "second"] });
    const answer = await new DaemonCommands(transport).clearQueue("t-1");
    expect(answer.cleared).toEqual(["first", "second"]);
    expect(transport.only().method).toBe("pi.clearQueue");
  });

  test("answering a question passes the answer through without reshaping it", async () => {
    const transport = new FakeTransport();
    transport.repliesMethod((method) =>
      ok({ threadId: "t-1", dialogId: "dlg-1" }),
    );
    const commands = new DaemonCommands(transport);

    await commands.answerDialog("t-1", "dlg-1", { value: "yes, the short one" });
    await commands.answerDialog("t-1", "dlg-1", { cancelled: true });
    expect(transport.sent[0].payload).toEqual({
      threadId: "t-1",
      dialogId: "dlg-1",
      value: "yes, the short one",
    });
    expect(transport.sent[1].payload).toEqual({ threadId: "t-1", dialogId: "dlg-1", cancelled: true });
    expect(transport.sent[0].method).toBe("pi.answerDialog");
  });

  test("a worktree checkout waits longer than the default answer window", async () => {
    const transport = new FakeTransport();
    transport.replies({ threadId: "t-1", worktreePath: "/tmp/wt" });
    const commands = new DaemonCommands(transport);

    const answer = await commands.createWorktree({
      threadId: "t-1",
      workspace: "/repo",
      branch: "nexo/feature",
      baseRef: "main",
      startFromOrigin: false,
      prompt: "start here",
    });
    const sent = transport.only();
    /* The daemon bounds its own wait at two minutes. A client that gave up at the
     * default 30 s would report an unknown outcome over a checkout that is
     * arriving, and the caller would retry an action that is already running. */
    expect(sent.options.timeoutMs).toBeGreaterThan(120_000);

    expect(sent.payload).toEqual({
      threadId: "t-1",
      workspace: "/repo",
      branch: "nexo/feature",
      baseRef: "main",
      startFromOrigin: false,
      prompt: "start here",
    });
    expect(answer.worktreePath).toBe("/tmp/wt");
  });

  test("an existing checkout is attached by path, and its branch comes back", async () => {
    const transport = new FakeTransport();
    transport.replies({ threadId: "t-2", worktreePath: "/tmp/wt", branch: "feature/login" });
    const commands = new DaemonCommands(transport);

    const answer = await commands.attachWorktree("t-2", "/repo", "/tmp/wt");
    const sent = transport.only();
    /* The daemon answers "is this a checkout of that repo" from git, so the client
     * names the repo and the path and asserts nothing about the branch. */
    expect(sent.method).toBe("workspace.attachWorktree");
    expect(sent.payload).toEqual({ threadId: "t-2", workspace: "/repo", path: "/tmp/wt" });
    expect(answer).toEqual({
      threadId: "t-2",
      worktreePath: "/tmp/wt",
      branch: "feature/login",
    });

    const detached = new FakeTransport();
    detached.replies({ threadId: "t-2", worktreePath: "/tmp/wt", branch: null });
    expect((await new DaemonCommands(detached).attachWorktree("t-2", "/repo", "/tmp/wt")).branch).toBeNull();
  });

  test("a thread's own actions address it by id", async () => {
    const transport = new FakeTransport();
    transport.repliesMethod((method) =>
      ok(method === "threads.rename" ? { threadId: "t-1", piNotified: false } : { threadId: "t-1" }),
    );
    const commands = new DaemonCommands(transport);

    await commands.renameThread("t-1", "Renamed");
    await commands.settleThread("t-1");
    await commands.unsettleThread("t-1");
    await commands.pinThread("t-1");
    expect(transport.sent.map((entry) => entry.method)).toEqual([
      "threads.rename",
      "threads.settle",
      "threads.unsettle",
      "threads.pin",
    ]);
    /* The daemon tells the client whether Pi heard the new title; that is an
     * answer, not something to infer from a later row. */
    expect(transport.sent[0].payload).toEqual({ threadId: "t-1", title: "Renamed" });
  });

  test("a pin of a thread the daemon does not have is a refusal", async () => {
    const transport = new FakeTransport();
    transport.refuses("NOT_FOUND", "no thread t-gone", "never");
    const failure = await failureOf(() => new DaemonCommands(transport).pinThread("t-gone"));
    expect(failure.code).toBe("NOT_FOUND");
  });

  test("the model catalog is Pi's answer, handed over as it arrived", async () => {
    const transport = new FakeTransport();
    transport.replies({
      threadId: "t-1",
      data: { models: [{ id: "fake", provider: "fake", name: "Fake" }] },
    });
    const answer = await new DaemonCommands(transport).availableModels("t-1");
    /* The shape inside `data` is Pi's, not the wire's; `src/modelCatalog.ts` reads
     * it, so the command layer must not reshape it on the way past. */
    expect(answer.data).toEqual({ models: [{ id: "fake", provider: "fake", name: "Fake" }] });
  });

  test("a probe is checked, because its shape is the workspace service's", async () => {
    const transport = new FakeTransport();
    transport.replies({
      isGitRepo: true,
      repoRoot: "/repo",
      branch: "main",
      hasOrigin: false,
      worktreesDir: "/repo/.nexo/worktrees",
      worktrees: [{ path: "/repo/wt", branch: null }],
    });
    const probe = await new DaemonCommands(transport).probeWorkspace("/repo");
    expect(probe.worktrees).toEqual([{ path: "/repo/wt", branch: null }]);

    const broken = new FakeTransport();
    broken.replies({ isGitRepo: true, repoRoot: "/repo" });
    const failure = await failureOf(() => new DaemonCommands(broken).probeWorkspace("/repo"));
    expect(failure.code).toBe("BAD_ANSWER");
  });

  test("a page of threads is read by the protocol's own checker", async () => {
    const transport = new FakeTransport();
    transport.replies({
      items: [],
      nextCursor: null,
      throughSeq: 12,
      truncated: false,
      total: 0,
    });
    const page = await new DaemonCommands(transport).listThreads({ limit: 50 });
    expect(page.total).toBe(0);
    expect(transport.only().payload).toEqual({ limit: 50 });

    /* A sequence JavaScript cannot hold exactly is a protocol error, not a
     * rounding — the same rule the frame decoder applies. */
    const unsafe = new FakeTransport();
    unsafe.replies({ items: [], nextCursor: null, throughSeq: 2 ** 53, truncated: false, total: 0 });
    const failure = await failureOf(() => new DaemonCommands(unsafe).listThreads());
    expect(failure.code).toBe("BAD_ANSWER");
  });

  test("a created thread arrives as its row", async () => {
    const transport = new FakeTransport();
    transport.replies({ threadId: "t-9", thread: null });
    const answer = await new DaemonCommands(transport).createThread({
      title: "A thread",
      workspace: "/repo",
    });
    expect(answer.threadId).toBe("t-9");
    /* The daemon has not written the row yet in this answer; `null` is that case,
     * and the subscription's event is what fills it in. */
    expect(answer.thread).toBe(null);
    expect(transport.only().payload).toEqual({ title: "A thread", workspace: "/repo" });
  });
})

describe("pictures a tool reported", () => {
  test("a reference is asked for by thread and name, and answered in one frame", async () => {
    const transport = new FakeTransport();
    const image = {
      threadId: "t-1",
      ref: "a".repeat(64) + ".bin",
      mimeType: "image/png",
      bytes: 3,
      data: "AAEC",
    };
    transport.replies(image);
    const answer = await new DaemonCommands(transport).callImage("t-1", image.ref);
    expect(answer).toEqual(image);
    expect(transport.only().method).toBe("threads.image");
    expect(transport.only().payload).toEqual({ threadId: "t-1", ref: image.ref });
  });

  test("an answer that is not an image is refused rather than drawn empty", async () => {
    const transport = new FakeTransport();
    transport.replies({ threadId: "t-1", ref: "a".repeat(64) + ".bin", mimeType: "image/png" });
    const failure = await failureOf(() => new DaemonCommands(transport).callImage("t-1", "a".repeat(64) + ".bin"));
    expect(failure.code).toBe("BAD_ANSWER");
  });

  test("a path a reply named is asked for as written, and answered with its bytes", async () => {
    const transport = new FakeTransport();
    const image = {
      threadId: "t-1",
      path: "/work/shots/a.png",
      mimeType: "image/png",
      bytes: 3,
      width: 120,
      height: 60,
      data: "AAEC",
    };
    transport.replies(image);
    const answer = await new DaemonCommands(transport).imageFile("t-1", "./shots/a.png");
    expect(answer).toEqual(image);
    expect(transport.only().method).toBe("threads.imageFile");
    /* The daemon resolves a relative destination against the thread's workspace,
     * so the client sends it as the reply wrote it. */
    expect(transport.only().payload).toEqual({ threadId: "t-1", path: "./shots/a.png" });
  });

  test("a path answer with no file path is refused rather than drawn empty", async () => {
    const transport = new FakeTransport();
    transport.replies({
      threadId: "t-1", mimeType: "image/png", bytes: 3, width: null, height: null, data: "AAEC",
    });
    const failure = await failureOf(() => new DaemonCommands(transport).imageFile("t-1", "a.png"));
    expect(failure.code).toBe("BAD_ANSWER");
  });

  test("a clicked markdown file link asks the daemon to read the file as written", async () => {
    const transport = new FakeTransport();
    const file = {
      threadId: "t-1",
      path: "/work/src/app.ts",
      displayPath: "src/app.ts",
      kind: "text" as const,
      mimeType: "text/plain",
      bytes: 18,
      truncated: false,
      text: "export const x = 1;",
      data: null,
      width: null,
      height: null,
    };
    transport.replies(file);
    const answer = await new DaemonCommands(transport).readFile("t-1", "src/app.ts");
    expect(answer).toEqual(file);
    expect(transport.only().method).toBe("threads.readFile");
    expect(transport.only().payload).toEqual({ threadId: "t-1", path: "src/app.ts" });
  });

  test("a file preview answer with an unknown kind is refused", async () => {
    const transport = new FakeTransport();
    transport.replies({
      threadId: "t-1",
      path: "/work/src/app.ts",
      displayPath: "src/app.ts",
      kind: "socket",
      mimeType: "text/plain",
      bytes: 0,
      truncated: false,
      text: null,
      data: null,
      width: null,
      height: null,
    });
    const failure = await failureOf(() => new DaemonCommands(transport).readFile("t-1", "src/app.ts"));
    expect(failure.code).toBe("BAD_ANSWER");
  });
});

describe("the timeout decision is the client's, not this file's", () => {
  test("a request the daemon never answers is reported as unknown over a real client", async () => {
    /* The real `DaemonClient`, with a socket that answers the handshake and then
     * says nothing. This is the one case a fake transport cannot check: which
     * error type the client raises when its own timer fires. */
    const socket = new SilentSocket();
    const client = new DaemonClient({
      ticket: async () => ({ endpoint: "127.0.0.1:1", ticket: "t" }),
      open: async () => socket as never,
      requestTimeoutMs: 20,
    });
    const opened = client.start();
    await flush();
    socket.give({
      kind: "welcome",
      welcome: { protocolVersion: 2, store: STORE, capabilities: [] },
    });
    await opened;

    const commands = new DaemonCommands(client);
    const failure = await failureOf(() => commands.abort("t-1"));
    expect(failure.code).toBe("OUTCOME_UNKNOWN");
    expect(failure.outcomeUnknown).toBe(true);
    await client.stop();
  });
})

describe("one submission for every agent", () => {
  for (const agent of ["pi", "dsh"] as const) {
    test(`${agent} draft submits input and initial options in one long-lived command`, async () => {
      const transport = new FakeTransport();
      transport.replies({ threadId: "t", runId: "run", messageId: "m", disposition: "queued" });
      const commands = new DaemonCommands(transport);
      const onAccepted = () => undefined;
      const input = {
        title: "new task", projectId: "p", agent, workspace: "/repo", text: "hello",
        images: [{ data: "AA==", mimeType: "image/png" }],
        initialSession: { model: { provider: "provider", id: "model", name: "Friendly model" }, thinkingLevel: "high" },
        initialWorkMode: "workspace-write",
        worktree: { workspace: "/repo", branch: "task", baseRef: "HEAD", startFromOrigin: false },
      };
      expect(await commands.submit(input, onAccepted)).toEqual({ threadId: "t", runId: "run", messageId: "m", disposition: "queued" });
      expect(transport.only().method).toBe("threads.submit");
      expect(transport.only().payload).toEqual(input);
      expect(transport.only().options.onAccepted).toBe(onAccepted);
      expect((transport.only().options.timeoutMs ?? 0) >= 300_000).toBe(true);
    });
  }

  test("an existing thread's next turn carries no implicit initial session changes", async () => {
    const transport = new FakeTransport();
    transport.replies({ threadId: "t", runId: "run", messageId: "m", disposition: null });
    await new DaemonCommands(transport).submit({ threadId: "t", text: "next" });
    expect(transport.only().payload).toEqual({ threadId: "t", text: "next" });
  });

  test("a final answer without durable identities is refused", async () => {
    const transport = new FakeTransport();
    transport.replies({ threadId: "t", disposition: "queued" });
    const failure = await failureOf(() => new DaemonCommands(transport).submit({ text: "hello" }));
    expect(failure.code).toBe("BAD_ANSWER");
  });

  test("dispatch knowledge takes priority over a generic timeout code", () => {
    const details = { threadId: "t", runId: "run", messageId: "m", promptDispatched: false, outcomeUnknown: false };
    const known = DaemonFailure.refused("threads.submit", {
      requestId: "r", commandId: "c", ok: false, data: null,
      error: { code: "TIMEOUT", message: "startup timed out", retry: "newCommand", details },
    });
    expect(known.outcomeUnknown).toBe(false);
    expect(submissionFailureDetails(known)).toEqual(details);
    const unknown = new DaemonFailure("threads.submit", "RUNTIME_GONE", "lost", "never", { ...details, outcomeUnknown: true });
    expect(submissionFailureDetails(unknown)?.outcomeUnknown).toBe(true);
    const missingDispatchKnowledge = new DaemonFailure("threads.submit", "INTERNAL", "bad metadata", "never", {
      threadId: "t", runId: "run", messageId: "m", promptDispatched: "false",
    });
    expect(submissionFailureDetails(missingDispatchKnowledge)?.promptDispatched).toBeNull();
    expect(submissionFailureDetails(DaemonFailure.unknown("threads.submit", "lost", "command"))).toBeNull();
  });
});

const STORE = {
  storeId: "s-1",
  protocolVersion: 2,
  daemonVersion: "0.1.0",
  newestSeq: 3,
};

/** A socket that reads the hello and then goes quiet. */
class SilentSocket {
  private waiting: ((value: string | null) => void)[] = [];
  private queue: string[] = [];
  closed = false;

  write(): Promise<void> {
    return Promise.resolve();
  }

  read(): Promise<string | null> {
    const next = this.queue.shift();
    if (next !== undefined) return Promise.resolve(next);
    if (this.closed) return Promise.resolve(null);
    return new Promise<string | null>((resolve) => this.waiting.push(resolve));
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }

  get closeCode(): number | null {
    return this.closed ? 1000 : null;
  }

  get closeReason(): string | null {
    return this.closed ? "test" : null;
  }

  dispose(): void {
    this.closed = true;
  }

  give(frame: Record<string, unknown>): void {
    this.queue.push(JSON.stringify(frame));
    const waiting = this.waiting.shift();
    if (waiting) waiting(this.queue.shift() ?? null);
  }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}
