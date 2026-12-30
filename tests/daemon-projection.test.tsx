/**
 * T6b: the GUI's copy of the daemon's projection.
 *
 * No socket here. The protocol entities are built by hand — and, for two cases,
 * taken from the fixtures the Rust side generates — and handed to the projection
 * the way `daemonClient` would hand them over. What is under test is the mapping
 * from a protocol row to the fields the sidebar and transcript read, and which
 * shelf a thread lands in once the daemon, not the GUI, owns the run.
 */
import { describe, expect, test } from "nsh/test";
import { PROTOCOL_FIXTURES } from "../src/protocolFixtures";
import { checkServerFrame, checkThreadShell } from "../src/protocolCheck";
import { transcriptRows, visibleTranscriptRows } from "../src/timeline";
import {
  applyEvent,
  applySnapshot,
  applyTranscriptPage,
  clearProjection,
  onShellChange,
  projectedMessagePaging,
  projectedActive,
  projectedMessages,
  projectedRun,
  projectedPinned,
  projectedSettled,
  projectedShell,
  projectedThreadIds,
  projectedWorking,
  projectedSetup,
  projectedQueue,
  projectedQueueRevision,
  projectedStreaming,
  projectedUsage,
  shellFromProtocol,
} from "../src/daemonProjection";
import type {
  Call,
  Dialog,
  EventBody,
  Message,
  Queue,
  Run,
  Runtime,
  Snapshot,
  ThreadEvent,
  ThreadShell,
  TranscriptPage,
  WorktreeSetup,
} from "../src/protocol";

const T0 = 1_700_000_000_000;
const SECOND = 1_000;
// Fixture transitions obey the same increasing store sequence as the wire.
let nextSequence = 1_000;

test("older pages cannot overwrite live rows, resurrect tombstones, or clear the streaming row", () => {
  clearProjection();
  const latest = messageRow({ id: "latest", streaming: true, content: "Draft", throughSeq: 10 });
  const initial = threadSnapshot(threadRow({ throughSeq: 10 }), {
    ...transcriptPage("t-1", [latest]), throughSeq: 10, nextCursor: "older", truncated: true,
  }, 10);
  applySnapshot(initial);
  const paging = projectedMessagePaging("t-1");
  applyEvent(event({ kind: "messageUpsert", message: { ...latest, content: "New draft", throughSeq: 11 } }, 11));
  applyEvent(event({ kind: "messageRemove", messageId: "removed" }, 12));
  applyTranscriptPage({
    ...transcriptPage("t-1", [
      messageRow({ id: "old", content: "History", throughSeq: 5 }),
      messageRow({ id: "removed", content: "Deleted", throughSeq: 6 }),
      latest,
    ]), throughSeq: 10,
  }, "older", paging.generation);
  expect(projectedMessages("t-1").map(row => row.text)).toEqual(["History"]);
  expect(projectedStreaming("t-1")!.text).toBe("New draft");

  // Replacing a snapshot invalidates pages in flight, then allows the same older
  // rows to be loaded again even though their entity revisions did not change.
  const replacement = { ...initial, throughSeq: 12, transcript: {
    ...initial.transcript!, messages: [{ ...latest, content: "New draft", throughSeq: 11 }], throughSeq: 12,
  } };
  applySnapshot(replacement);
  const oldPage = { ...transcriptPage("t-1", [messageRow({ id: "old", content: "History", throughSeq: 5 })]), throughSeq: 12 };
  applyTranscriptPage(oldPage, "older", paging.generation);
  expect(projectedMessages("t-1").length).toBe(0);
  applyTranscriptPage(oldPage, "older", projectedMessagePaging("t-1").generation);
  expect(projectedMessages("t-1").map(row => row.text)).toEqual(["History"]);
});

test("a compaction row projects as a system marker, not a message", () => {
  clearProjection();
  const marker = messageRow({
    id: "c-1",
    role: "system",
    runId: null,
    content: [{
      type: "compaction",
      summary: "Earlier steps were summarised.",
      items: 12,
      tokensBefore: 48_210,
    }],
    intent: null,
    atMs: T0 + 3 * SECOND,
    throughSeq: 20,
  });
  applySnapshot(threadSnapshot(
    threadRow({ throughSeq: 20 }),
    { ...transcriptPage("t-1", [messageRow(), marker]), throughSeq: 20 },
    20,
  ));

  const messages = projectedMessages("t-1");
  expect(messages.map((message) => message.role)).toEqual(["user", "system"]);
  expect(messages[1]!.parts).toEqual([{
    kind: "compaction",
    compaction: { summary: "Earlier steps were summarised.", items: 12, tokensBefore: 48_210 },
  }]);

  const rows = transcriptRows(messages, null, false);
  expect(rows.map((row) => row.kind)).toEqual(["user", "compaction"]);
});

test("the projections are stable references while the content is unchanged", () => {
  clearProjection();
  applySnapshot(threadSnapshot(threadRow({ throughSeq: 10 }), {
    ...transcriptPage("t-1", [
      messageRow({ id: "m-1", throughSeq: 10 }),
      messageRow({ id: "m-2", streaming: true, content: "draft", throughSeq: 11 }),
    ]), throughSeq: 11,
  }, 10));
  const messages = projectedMessages("t-1");
  const live = projectedStreaming("t-1");
  const shell = projectedShell("t-1");
  const queue = projectedQueue("t-1");
  expect(projectedMessages("t-1")).toBe(messages);
  expect(projectedStreaming("t-1")).toBe(live);
  expect(projectedShell("t-1")).toBe(shell);
  expect(projectedQueue("t-1")).toBe(queue);

  // A token in the live message: the finished view keeps its array, the live view is rebuilt.
  applyEvent(event({ kind: "messageUpsert", message: messageRow({ id: "m-2", streaming: true, content: "draft token", throughSeq: 12 }) }, 12));
  expect(projectedMessages("t-1")).toBe(messages);
  expect(projectedStreaming("t-1")).not.toBe(live);

  // A finished message arriving changes the finished view.
  applyEvent(event({ kind: "messageUpsert", message: messageRow({ id: "m-1", content: "updated", throughSeq: 13 }) }, 13));
  expect(projectedMessages("t-1")).not.toBe(messages);
});

test("the shell feed retains a finished run after a new run becomes current", () => {
  clearProjection();
  const first: Run = {
    id: "first", threadId: "t-1", status: "running", requestedAtMs: T0,
    startedAtMs: T0, completedAtMs: null, outcomeUnknown: false,
  };
  applySnapshot(threadSnapshot(threadRow({ run: first, throughSeq: 10 }), {
    ...transcriptPage("t-1", [messageRow({ id: "reply", runId: first.id, throughSeq: 10 })]),
    throughSeq: 10, runs: [first],
  }, 10));
  const finished = { ...first, status: "completed" as const, completedAtMs: T0 + 1_000 };
  applyEvent(event({ kind: "threadUpsert", thread: threadRow({ run: finished, throughSeq: 12 }) }, 12));
  applyEvent(event({ kind: "runUpsert", run: finished }, 11));
  applyEvent(event({
    kind: "threadUpsert",
    thread: threadRow({ run: { ...first, id: "second" }, throughSeq: 13 }),
  }, 13));
  expect(projectedRun("t-1", "first")).toMatchObject({ status: "completed", completedAtMs: T0 + 1_000 });
});

test("a completed answer keeps adjacent Markdown blocks together after a tool", () => {
  clearProjection();
  const run = runRow({ status: "completed" });
  const reply = messageRow({ role: "assistant", intent: null, runId: run.id, content: [
    { type: "text", text: "Checking." },
    { type: "toolCall", id: "read", name: "Read", arguments: {} },
    { type: "text", text: "Files **" },
    { type: "text", text: "listed**." },
  ] });
  applySnapshot(threadSnapshot(threadRow({ run }), transcriptPage("t-1", [reply])));
  const rows = transcriptRows(projectedMessages("t-1"), null, { latestId: run.id, inFlight: false, find: () => run });
  const visible = visibleTranscriptRows(rows, []);
  expect(visible.map((row) => row.kind)).toEqual(["turnFold", "assistant", "assistantActions"]);
  expect(visible[1]).toMatchObject({ text: "Files **listed**." });
  expect(visible[2]).toMatchObject({ text: "Files **listed**.", alwaysVisible: true });
  expect(visibleTranscriptRows(rows, [`turn:${run.id}`]).map((row) => row.kind))
    .toEqual(["turnFold", "assistant", "process", "assistant", "assistantActions"]);
});

test("a deleted thread leaves the projection, and nothing older puts it back", () => {
  clearProjection();
  applySnapshot(shellSnapshot([threadRow({ throughSeq: 10 })], 10));
  expect(projectedShell("t-1")).not.toBeNull();

  // The daemon's delete commits the same row with `deletedAtMs` set: the log keeps
  // saying what the thread was, and the row stops being one you can act on.
  applyEvent(event({ kind: "threadUpsert", thread: { ...threadRow({ throughSeq: 11 }), deletedAtMs: T0 } }, 11));
  expect(projectedShell("t-1")).toBeNull();
  expect(projectedThreadIds()).not.toContain("t-1");

  // A row update from before the delete — an event replayed late, or a page that
  // was already on its way — arrives with a lower sequence and is refused. The
  // retired thread keeps its shell version key for exactly this.
  applyEvent(event({ kind: "threadUpsert", thread: threadRow({ throughSeq: 9 }) }, 9));
  expect(projectedShell("t-1")).toBeNull();

  // A thread scope is that thread's whole story, so a snapshot that names one and
  // carries no row is the daemon's answer that the thread is gone.
  applySnapshot(threadSnapshot(threadRow({ throughSeq: 12 }), transcriptPage("t-1", []), 12));
  expect(projectedShell("t-1")).not.toBeNull();
  applySnapshot({ ...threadSnapshot(threadRow({ throughSeq: 13 }), transcriptPage("t-1", []), 13), threads: {
    items: [], nextCursor: null, throughSeq: 13, truncated: false, total: 0,
  } });
  expect(projectedShell("t-1")).toBeNull();
});

function threadRow(overrides: Partial<ThreadShell> = {}): ThreadShell {
  return {
    id: "t-1",
    projectId: "p-1",
    title: "A thread",
    agent: "pi",
    workMode: "fullAccess",
    branch: "main",
    worktreePath: null,
    sessionFile: null,
    sessionId: null,
    model: null,
    thinkingLevel: null,
    status: "idle",
    run: null,
    latestMessage: null,
    messageCount: 0,
    createdAtMs: T0 - 60_000,
    updatedAtMs: T0,
    settledAtMs: null,
    unsettledAtMs: null,
    pinnedAtMs: null,
    archivedAtMs: null,
    deletedAtMs: null,
    throughSeq: ++nextSequence,
    ...overrides,
  };
}

function runRow(overrides: Partial<Run> = {}): Run {
  return {
    id: "run-1",
    threadId: "t-1",
    status: "running",
    requestedAtMs: T0,
    startedAtMs: T0 + 400,
    completedAtMs: null,
    outcomeUnknown: false,
    ...overrides,
  };
}

function messageRow(overrides: Partial<Message> = {}): Message {
  const row: Message = {
    id: "m-1",
    threadId: "t-1",
    runId: "run-1",
    role: "user",
    content: "List the files, then stop.",
    thinking: [],
    atMs: T0,
    intent: "turnStart",
    stopReason: null,
    streaming: false,
    outputTokens: null,
    durationMs: null,
    throughSeq: 2,
  };
  return Object.assign(row, overrides);
}

function callRow(overrides: Partial<Call> = {}): Call {
  return {
    id: "call-1",
    threadId: "t-1",
    messageId: "m-2",
    name: "bash",
    arguments: { command: "ls" },
    state: "running",
    output: null,
    details: null,
    startedAtMs: T0 + SECOND,
    endedAtMs: null,
    throughSeq: 3,
    ...overrides,
  };
}

function event(body: EventBody, seq = ++nextSequence, threadId = "t-1"): ThreadEvent {
  return { seq, epoch: null, epochSeq: null, threadId, atMs: T0, commandId: null, body };
}

function dialogRow(overrides: Partial<Dialog> = {}): Dialog {
  return {
    id: "dlg-1",
    kind: "confirm",
    title: "Allow this?",
    message: "Pi wants to write outside the checkout.",
    placeholder: null,
    prefill: null,
    options: [],
    questions: [],
    timeoutMs: 10_000,
    askedAtMs: T0 + 500,
    ...overrides,
  };
}

function runtimeRow(overrides: Partial<Runtime> = {}): Runtime {
  return {
    id: "rt-1",
    threadId: "t-1",
    state: "running",
    epoch: "4211-1700000000000",
    startedAtMs: T0,
    lastError: null,
    dialog: null,
    throughSeq: 3,
    ...overrides,
  };
}

function transcriptPage(threadId: string, messages: Message[], calls: Call[] = []): TranscriptPage {
  return {
    threadId,
    messages,
    calls,
    nextCursor: null,
    throughSeq: 12,
    truncated: false,
    totalMessages: messages.length,
  };
}

function setupRow(overrides: Partial<WorktreeSetup> = {}): WorktreeSetup {
  return {
    threadId: "t-1",
    sequence: 1,
    phase: "running",
    startedAtMs: T0,
    endedAtMs: null,
    branch: "nexo/fix-login",
    baseRef: "main",
    worktreePath: null,
    stages: [
      { id: "fetch", status: "skipped", detail: null },
      { id: "checkout", status: "running", detail: null },
      { id: "agent", status: "pending", detail: null },
    ],
    error: null,
    throughSeq: 4,
    ...overrides,
  };
}

function queueRow(overrides: Partial<Queue> = {}): Queue {
  return {
    threadId: "t-1",
    steering: [{ id: "q-1", text: "Also count them.", promptText: "", files: [] }],
    followUp: [{ id: "q-2", text: "Then write a summary.", promptText: "", files: [] }],
    throughSeq: 9,
    ...overrides,
  };
}

/** A shell subscription's answer: rows only, never a transcript. */
function shellSnapshot(items: ThreadShell[], throughSeq = ++nextSequence): Snapshot {
  return {
    subscriptionId: "s-shell",
    scope: { kind: "shell", projectId: null },
    storeId: "store-7f3a2c",
    throughSeq,
    threads: { items, nextCursor: null, throughSeq, truncated: false, total: items.length },
    transcript: null,
    queue: null,
    runtime: null,
    runtimes: [],
    usage: null,
    todos: null,
    jobs: [],
    setup: null,
  };
}

/** A thread subscription's answer: the row plus its whole transcript. */
function threadSnapshot(shell: ThreadShell, transcript: TranscriptPage, throughSeq = ++nextSequence): Snapshot {
  return {
    subscriptionId: "s-thread",
    scope: { kind: "thread", threadId: shell.id },
    storeId: "store-7f3a2c",
    throughSeq,
    threads: { items: [shell], nextCursor: null, throughSeq, truncated: false, total: 1 },
    transcript,
    queue: null,
    runtime: null,
    runtimes: [],
    usage: null,
    todos: null,
    jobs: [],
    setup: null,
  };
}

describe("the daemon projection fills the sidebar", () => {
  test("a shell snapshot's rows become sidebar rows, field by field", () => {
    clearProjection();
    const frame = checkServerFrame(PROTOCOL_FIXTURES["frame-snapshot-shell"]);
    expect(frame.kind).toBe("snapshot");
    if (frame.kind !== "snapshot") return;
    applySnapshot(frame.snapshot);

    expect(projectedThreadIds()).toEqual(["t-1", "t-2"]);

    const running = projectedShell("t-1")!;
    expect(running.title).toBe("List the files in this folder");
    expect(running.project).toBe("p-1");
    expect(running.model).toEqual({ provider: "codex", id: "gpt-6-luna", name: "GPT-6-Luna" });
    expect(running.itemCount).toBe(2);
    expect(running.activityRunStatus).toBe("running");
    expect(running.latestRunId).toBe("run-1");
    expect(running.latestRunRequestedAt).toBe(new Date(T0).toISOString());
    expect(running.latestVisibleMessage).toEqual({
      role: "assistant",
      text: "Listing them now.",
      updatedAt: new Date(T0 + 1200).toISOString(),
    });

    /* The settled shelf is the daemon's answer, not a local override: a row with
     * a settle timestamp is settled, and one without is not. */
    const interrupted = projectedShell("t-2")!;
    expect(interrupted.settledOverride).toBe("settled");
    expect(interrupted.worktreePath).toContain("daemon-transport");
    expect(projectedSettled().listed.map((shell) => shell.id)).toEqual(["t-2"]);
    expect(projectedSettled().olderCount).toBe(0);
  });

  test("a thread snapshot carries its transcript, blocks split the way the UI wants", () => {
    clearProjection();
    const frame = checkServerFrame(PROTOCOL_FIXTURES["frame-snapshot-thread"]);
    expect(frame.kind).toBe("snapshot");
    if (frame.kind !== "snapshot") return;
    applySnapshot(frame.snapshot);

    const rows = projectedMessages("t-1");
    expect(rows.map((row) => row.role)).toEqual(["user", "assistant"]);
    /* Prose only: the thinking block and the tool call are their own parts of the
     * row, so they must not be folded into the text. */
    expect(rows[1].text).toBe("Listing them now.");
    expect(rows[1].thoughts).toEqual(["The user wants a listing; one shell call is enough."]);
    expect(rows[1].calls).toEqual([
      {
        id: "toolu_01AbCdEf",
        name: "bash",
        args: { command: "ls" },
        at: T0 + 1300,
        failed: false,
        running: false,
        output: "AGENTS.md\nApp.tsx\nCargo.toml\nREADME.md\nsrc\n",
      },
    ]);
    expect(rows[0].intent).toBe("turn_start");
  });

  test("finalized thoughts come from content blocks, with the legacy field as fallback", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow()]));
    applyEvent(
      event({
        kind: "messageUpsert",
        message: messageRow({
          id: "m-2",
          role: "assistant",
          content: [
            { type: "thinking", thinking: "From content." },
            { type: "text", text: "Reply." },
          ],
          thinking: [],
        }),
      }),
    );
    applyEvent(
      event({
        kind: "messageUpsert",
        message: messageRow({
          id: "m-3",
          role: "assistant",
          content: [{ type: "text", text: "Legacy." }],
          thinking: ["From top level."],
        }),
      }),
    );

    const rows = projectedMessages("t-1");
    expect(rows[0].thoughts).toEqual(["From content."]);
    expect(rows[1].thoughts).toEqual(["From top level."]);
  });

  test("a shell snapshot does not empty the transcript of the thread on screen", () => {
    clearProjection();
    applySnapshot(
      threadSnapshot(threadRow(), transcriptPage("t-1", [messageRow(), messageRow({ id: "m-2", role: "assistant", content: "Done." })])),
    );
    expect(projectedMessages("t-1").length).toBe(2);

    /* The sidebar refreshes while the thread stays open. The shell scope lists
     * rows and says nothing about a transcript, so the transcript survives. */
    applySnapshot(shellSnapshot([threadRow({ title: "Renamed" })]));
    expect(projectedShell("t-1")!.title).toBe("Renamed");
    expect(projectedMessages("t-1").length).toBe(2);
  });

  test("a complete shell list drops rows the daemon no longer has; a cut page does not", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow(), threadRow({ id: "t-2" })]));
    expect(projectedThreadIds()).toEqual(["t-1", "t-2"]);

    applySnapshot(shellSnapshot([threadRow()]));
    expect(projectedThreadIds()).toEqual(["t-1"]);

    applySnapshot(shellSnapshot([threadRow(), threadRow({ id: "t-2" })]));
    const cut = shellSnapshot([threadRow()]);
    cut.threads.nextCursor = "t-1;12";
    cut.threads.truncated = true;
    applySnapshot(cut);
    expect(projectedThreadIds()).toEqual(["t-1", "t-2"]);
  });
});

describe("the daemon projection follows live events", () => {
  test("a run that ends leaves the working list only after the grace", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow({ status: "running", run: runRow() })]));
    expect(projectedWorking(T0 + SECOND).map((shell) => shell.id)).toEqual(["t-1"]);

    applyEvent(
      event({
        kind: "threadUpsert",
        thread: threadRow({
          status: "completed",
          run: runRow({ status: "completed", completedAtMs: T0 + SECOND }),
        }),
      }),
    );
    // Still working a moment later, so the row does not flicker out of Working.
    expect(projectedWorking(T0 + SECOND + 1_000).map((shell) => shell.id)).toEqual(["t-1"]);
    expect(projectedWorking(T0 + SECOND + 5_000).map((shell) => shell.id)).toEqual([]);
    expect(projectedActive(T0 + SECOND + 5_000).map((shell) => shell.id)).toEqual(["t-1"]);
  });

  test("a run Pi has accepted but not started is already working", () => {
    // The daemon mints a `queued` run the moment a prompt is accepted, and only
    // moves it to `running` at Pi's `agent_start`. A client that read `queued` as
    // idle would drop the thread out of Working for that whole gap and have to keep
    // its own optimistic busy signal to cover it — a second source of truth for a
    // question the row already answers.
    clearProjection();
    applySnapshot(
      shellSnapshot([
        threadRow({
          status: "queued",
          run: runRow({ status: "queued", startedAtMs: null }),
        }),
      ]),
    );
    expect(projectedShell("t-1")!.activityRunStatus).toBe("queued");
    expect(projectedWorking(T0).map((shell) => shell.id)).toEqual(["t-1"]);
    expect(projectedActive(T0).map((shell) => shell.id)).toEqual([]);
    /* Not started, so no exit grace has begun either. */
    expect(projectedShell("t-1")!.runEndedAt).toBeNull();

    applyEvent(event({ kind: "runUpsert", run: runRow({ status: "running" }) }));
    expect(projectedShell("t-1")!.activityRunStatus).toBe("running");
    expect(projectedWorking(T0).map((shell) => shell.id)).toEqual(["t-1"]);
  });

  test("a run blocked on the user is not working, and a bare run event keeps that", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow({ status: "waiting", run: runRow({ status: "waiting" }) })]));
    expect(projectedWorking(T0).map((shell) => shell.id)).toEqual([]);
    expect(projectedActive(T0).map((shell) => shell.id)).toEqual(["t-1"]);
    /* `waiting` is paused, not over: it must not start the exit grace either. */
    expect(projectedShell("t-1")!.runEndedAt).toBeNull();

    applyEvent(event({ kind: "runUpsert", run: runRow({ status: "running", completedAtMs: null }) }));
    expect(projectedShell("t-1")!.activityRunStatus).toBe("running");
    expect(projectedWorking(T0).map((shell) => shell.id)).toEqual(["t-1"]);

    applyEvent(
      event({ kind: "runUpsert", run: runRow({ status: "interrupted", completedAtMs: T0 + 2 * SECOND }) }),
    );
    expect(projectedShell("t-1")!.activityRunStatus).toBeNull();
    expect(projectedShell("t-1")!.runEndedAt).toBe(new Date(T0 + 2 * SECOND).toISOString());
  });

  test("a call that arrives before its message is kept, then attached", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow()]));
    applyEvent(event({ kind: "callUpsert", call: callRow() }));
    expect(projectedMessages("t-1")).toEqual([]);

    applyEvent(event({ kind: "messageUpsert", message: messageRow({ id: "m-2", role: "assistant", content: "Looking." }) }));
    const beforeRows = projectedMessages("t-1");
    const beforeMessage = beforeRows[0];
    expect(beforeRows.length).toBe(1);
    expect(beforeMessage.calls?.map((call) => [call.id, call.running])).toEqual([["call-1", true]]);

    applyEvent(event({ kind: "callUpsert", call: callRow({ state: "done", output: "App.tsx\n" }) }));
    const afterRows = projectedMessages("t-1");
    expect(afterRows).not.toBe(beforeRows);
    expect(afterRows[0]).not.toBe(beforeMessage);
    expect(afterRows[0].calls).toEqual([
      {
        id: "call-1",
        name: "bash",
        args: { command: "ls" },
        at: T0 + SECOND,
        failed: false,
        running: false,
        output: "App.tsx\n",
      },
    ]);
  });

  test("a messageRemove finds its thread through the event, not the message id", () => {
    clearProjection();
    applySnapshot(
      shellSnapshot([threadRow(), threadRow({ id: "t-2" })]),
    );
    applyEvent(event({ kind: "messageUpsert", message: messageRow({ threadId: "t-2" }) }, 4, "t-2"));
    expect(projectedMessages("t-2").length).toBe(1);
    expect(projectedMessages("t-1").length).toBe(0);

    applyEvent(event({ kind: "messageRemove", messageId: "m-1" }, 5, "t-2"));
    expect(projectedMessages("t-2")).toEqual([]);
  });

  test("a thread snapshot replaces a transcript instead of adding to it", () => {
    clearProjection();
    applySnapshot(threadSnapshot(threadRow(), transcriptPage("t-1", [messageRow()])));
    expect(projectedMessages("t-1").map((row) => row.id)).toEqual(["m-1"]);

    applySnapshot(
      threadSnapshot(threadRow(), transcriptPage("t-1", [messageRow({ id: "m-9" })])),
    );
    expect(projectedMessages("t-1").map((row) => row.id)).toEqual(["m-9"]);
  });

  test("pins come from the row, and a settled thread stays out of Working", () => {
    clearProjection();
    applySnapshot(
      shellSnapshot([
        threadRow({ pinnedAtMs: T0, status: "running", run: runRow() }),
        threadRow({ id: "t-2", settledAtMs: T0, run: runRow({ status: "completed", completedAtMs: T0 }) }),
      ]),
    );
    expect(projectedPinned().map((shell) => shell.id)).toEqual(["t-1"]);
    expect(projectedSettled().listed.map((shell) => shell.id)).toEqual(["t-2"]);
    /* The settled row's run only just ended, so the grace would otherwise put it
     * in Working: the shelf is what keeps it out. */
    expect(projectedWorking(T0).map((shell) => shell.id)).toEqual(["t-1"]);
  });

  test("a thread's model is its row's, and another thread keeps its own", () => {
    clearProjection();
    applySnapshot(
      shellSnapshot([
        threadRow({ model: { provider: "codex", id: "one", name: "One" }, thinkingLevel: "high" }),
        threadRow({ id: "t-2" }),
      ]),
    );
    expect(projectedShell("t-1")!.model).toEqual({ provider: "codex", id: "one", name: "One" });
    expect(projectedShell("t-1")!.thinkingLevel).toBe("high");
    /* A thread that has never been asked has no model, rather than inheriting the
     * one on screen — the daemon reads it off each thread's own process. */
    expect(projectedShell("t-2")!.model).toBeNull();
    expect(projectedShell("t-2")!.thinkingLevel).toBeNull();

    /* A switch is a new row, not an event to fold: the daemon re-reads the process
     * and publishes what it says now. */
    applyEvent(
      event({
        kind: "threadUpsert",
        thread: threadRow({ model: { provider: "anthropic", id: "two", name: "Two" }, thinkingLevel: "low" }),
      }),
    );
    expect(projectedShell("t-1")!.model).toEqual({ provider: "anthropic", id: "two", name: "Two" });
    expect(projectedShell("t-1")!.thinkingLevel).toBe("low");
    expect(projectedShell("t-2")!.model).toBeNull();
  });

  test("clearProjection empties it, so a store swap cannot leave rows behind", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow()]));
    clearProjection();
    expect(projectedThreadIds()).toEqual([]);
    expect(projectedShell("t-1")).toBeNull();
  });
});

describe("what a thread has spent", () => {
  test("the snapshot and its updates both reach the row", () => {
    clearProjection();
    applySnapshot(
      threadSnapshot(threadRow(), transcriptPage("t-1", [])),
      "local",
    );
    /* A thread whose agent has reported nothing has no usage at all, which is not
     * the same claim as having spent none. */
    expect(projectedUsage("t-1")).toBeNull();

    applyEvent(
      {
        seq: nextSequence + 1,
        epoch: null,
        epochSeq: null,
        threadId: "t-1",
        atMs: T0,
        commandId: null,
        body: {
          kind: "usageReplace",
          usage: {
            threadId: "t-1",
            contextUsed: 12_400,
            contextSize: 200_000,
            inputTokens: 9_100,
            outputTokens: 1_250,
            cacheReadTokens: 31_000,
            cacheWriteTokens: 0,
            throughSeq: nextSequence + 1,
          },
        },
      },
      true,
      "local",
    );
    expect(projectedUsage("t-1")).toMatchObject({
      contextUsed: 12_400,
      contextSize: 200_000,
      outputTokens: 1_250,
    });
  });
});

describe("the mapping keeps its vocabulary honest", () => {
  test("a snapshot from before jobs still parses as an empty roster", () => {
    const { jobs: _jobs, usage: _usage, ...older } = {
      ...shellSnapshot([threadRow()]),
      usage: null,
      jobs: [],
    } as Record<string, unknown>;
    const checked = checkServerFrame({ kind: "snapshot", snapshot: older }) as {
      snapshot: { jobs: unknown[] };
    };
    expect(checked.snapshot.jobs).toEqual([]);
  });

  test("the row's agent and work mode survive the frame check", () => {
    // Both fields arrived after the first protocol version, and the checker
    // rebuilds every row it validates: a field it does not know about is a field
    // the window never sees, which is how a harness thread once read as Pi with
    // no mode at all.
    const checked = checkServerFrame({
      kind: "update",
      update: {
        subscriptionId: "s-1",
        storeId: "store-1",
        throughSeq: 2,
        events: [
          {
            seq: 1,
            epoch: null,
            epochSeq: null,
            threadId: "t-1",
            atMs: T0,
            commandId: null,
            body: {
              kind: "threadUpsert",
              thread: threadRow({ agent: "dsh", workMode: "supervised" }),
            },
          },
        ],
      },
    });
    const update = (checked as { update: { events: { body: { thread: ThreadShell } }[] } }).update;
    expect(update.events[0].body.thread.agent).toBe("dsh");
    expect(update.events[0].body.thread.workMode).toBe("supervised");

    // A daemon written before the fields existed still parses, as what it was:
    // the keys are absent, not empty.
    const { agent: _agent, workMode: _workMode, ...legacyRow } = threadRow();
    const legacy = shellFromProtocol(checkThreadShell(legacyRow));
    expect(legacy.agent).toBe("pi");
    expect(legacy.workMode).toBe("fullAccess");
  });

  test("the protocol's camelCase status and intent reach the app's own words", () => {
    const shell = shellFromProtocol(
      threadRow({ status: "rolledBack", run: runRow({ status: "rolledBack", completedAtMs: T0 }) }),
    );
    expect(shell.status).toBe("rolled_back");
    expect(shell.runEndedAt).toBe(new Date(T0).toISOString());

    clearProjection();
    applySnapshot(
      threadSnapshot(
        threadRow(),
        transcriptPage("t-1", [
          messageRow({ id: "m-3", intent: "promotedQueuedToSteer" }),
          messageRow({ id: "m-4", intent: "steer" }),
          messageRow({ id: "m-5", intent: null }),
        ]),
      ),
    );
    expect(projectedMessages("t-1").map((row) => row.intent)).toEqual([
      "promoted_queued_to_steer",
      "steer",
      undefined,
    ]);
  });
});

describe("the projection carries a worktree setup", () => {
  test("a thread that never made a checkout has no setup to show", () => {
    clearProjection();
    applySnapshot(threadSnapshot(threadRow(), transcriptPage("t-1", [])));
    expect(projectedSetup("t-1")).toBeNull();
  });

  test("a stage change replaces the whole snapshot, not a stage", () => {
    clearProjection();
    applyEvent({
      ...event({ kind: "worktreeSetup", setup: setupRow() }, 4),
    });
    const running = projectedSetup("t-1")!;
    expect(running.phase).toBe("running");
    expect(running.stages.map((stage) => stage.status)).toEqual(["skipped", "running", "pending"]);
    expect(running.worktreePath).toBeNull();

    applyEvent({
      ...event(
        {
          kind: "worktreeSetup",
          setup: setupRow({
            phase: "done",
            endedAtMs: T0 + 2 * SECOND,
            worktreePath: "/wt/fix-login",
            stages: [
              { id: "fetch", status: "skipped", detail: null },
              { id: "checkout", status: "done", detail: null },
              { id: "agent", status: "done", detail: null },
            ],
            throughSeq: 6,
          }),
        },
        6,
      ),
    });
    const done = projectedSetup("t-1")!;
    expect(done.phase).toBe("done");
    expect(done.worktreePath).toBe("/wt/fix-login");
    expect(done.stages.map((stage) => stage.status)).toEqual(["skipped", "done", "done"]);
  });

  test("a snapshot answers the setup question, including when the answer is none", () => {
    clearProjection();
    applyEvent({ ...event({ kind: "worktreeSetup", setup: setupRow() }, 4) });
    expect(projectedSetup("t-1")).not.toBeNull();

    // A subscription that opens on a thread with no setup must clear what an
    // earlier one left behind, or the card would keep drawing a finished checkout.
    applySnapshot(threadSnapshot(threadRow(), transcriptPage("t-1", [])));
    expect(projectedSetup("t-1")).toBeNull();

    applySnapshot({
      ...threadSnapshot(threadRow(), transcriptPage("t-1", [])),
      setup: setupRow({ phase: "failed", error: "git had nothing to branch from" }),
    });
    const failed = projectedSetup("t-1")!;
    expect(failed.phase).toBe("failed");
    expect(failed.error).toBe("git had nothing to branch from");
  });

  test("the fixture the daemon actually sends decodes into a setup", () => {
    clearProjection();
    const frame = checkServerFrame(PROTOCOL_FIXTURES["frame-event-worktree-setup"]);
    expect(frame.kind).toBe("update");
    if (frame.kind !== "update") return;
    frame.update.events.forEach(event => applyEvent(event));
    const setup = projectedSetup("t-1")!;
    expect(setup.sequence).toBe(3);
    expect(setup.stages.map((stage) => stage.id)).toEqual(["fetch", "checkout", "agent"]);
    expect(setup.stages[0].detail).toBe("fatal: couldn't find remote ref main");
  });
});

describe("a question Pi asked reaches the sidebar row", () => {
  test("a runtime event with a dialog makes the thread read as waiting on a person", () => {
    clearProjection();
    applyEvent(event({ kind: "threadUpsert", thread: threadRow({ status: "running", run: runRow() }) }));
    expect(projectedShell("t-1")!.pendingRuntimeRequest).toBeNull();
    expect(projectedWorking(Date.now()).map((shell) => shell.id)).toEqual(["t-1"]);

    applyEvent(
      event(
        {
          kind: "runtimeUpsert",
          runtime: runtimeRow({
            state: "waiting",
            dialog: dialogRow({ kind: "select", title: "Allow dangerous command?", options: ["Allow", "Block"] }),
          }),
        },
        2,
      ),
    );

    const waiting = projectedShell("t-1")!;
    const pending = waiting.pendingRuntimeRequest!;
    expect(pending.id).toBe("dlg-1");
    expect(pending.kind).toBe("select");
    expect(pending.title).toBe("Allow dangerous command?");
    expect(pending.options).toEqual(["Allow", "Block"]);
    expect(pending.createdAt).toBe(new Date(T0 + 500).toISOString());
    // The run is still going, so a spinner would be a lie about who is holding it.
    expect(projectedWorking(Date.now())).toEqual([]);
  });

  test("the answer clears the question and the thread is working again", () => {
    clearProjection();
    applyEvent(event({ kind: "threadUpsert", thread: threadRow({ status: "waiting", run: runRow({ status: "waiting" }) }) }));
    applyEvent(event({ kind: "runtimeUpsert", runtime: runtimeRow({ state: "waiting", dialog: dialogRow() }) }, 1));
    expect(projectedShell("t-1")!.pendingRuntimeRequest).not.toBeNull();
    expect(projectedWorking(Date.now())).toEqual([]);

    // The same row, question gone: Pi resolved it, or another client answered it.
    applyEvent(event({ kind: "runtimeUpsert", runtime: runtimeRow({ state: "running", dialog: null }) }, 2));
    expect(projectedShell("t-1")!.pendingRuntimeRequest).toBeNull();

    // The run resumes on its own event, and only then is the thread working again.
    applyEvent(event({ kind: "threadUpsert", thread: threadRow({ status: "running", run: runRow() }) }));
    expect(projectedWorking(Date.now()).map((shell) => shell.id)).toEqual(["t-1"]);
  });

  test("a thread snapshot carries the question a reconnect missed", () => {
    clearProjection();
    applySnapshot({
      ...threadSnapshot(threadRow({ status: "waiting", run: runRow({ status: "waiting" }) }), transcriptPage("t-1", [])),
      runtime: runtimeRow({ state: "waiting", dialog: dialogRow({ kind: "confirm", message: "Delete the branch?" }) }),
    });

    const pending = projectedShell("t-1")!.pendingRuntimeRequest!;
    expect(pending.kind).toBe("confirm");
    expect(pending.message).toBe("Delete the branch?");
    // Pi's own deadline, so the UI can say it will decide on its own.
    expect(pending.expiresAt).toBe(new Date(T0 + 500 + 10_000).toISOString());

    // A snapshot of the same thread with no question is an answer: the question
    // died with the process that asked it.
    applySnapshot({
      ...threadSnapshot(threadRow({ status: "waiting" }), transcriptPage("t-1", [])),
      runtime: runtimeRow({ state: "gone", dialog: null }),
    });
    expect(projectedShell("t-1")!.pendingRuntimeRequest).toBeNull();
  });

  test("a shell snapshot carries the question of a thread it lists", () => {
    clearProjection();
    applySnapshot({
      ...shellSnapshot(
        [threadRow({ status: "waiting", run: runRow({ status: "waiting" }) })],
        30,
      ),
      runtimes: [runtimeRow({ state: "waiting", dialog: dialogRow({ kind: "confirm", title: "Run it?" }) })],
    });
    const pending = projectedShell("t-1")!.pendingRuntimeRequest!;
    expect(pending.id).toBe("dlg-1");
    expect(pending.title).toBe("Run it?");
    // The sidebar never opened this thread, yet the row knows a person holds it.
    expect(projectedWorking(Date.now())).toEqual([]);
    expect(projectedActive(Date.now()).map((shell) => shell.id)).toEqual(["t-1"]);

    // Answering it arrives as a live runtime row and clears the question.
    applyEvent(
      event({ kind: "runtimeUpsert", runtime: runtimeRow({ state: "running", dialog: null, throughSeq: 31 }) }, 31),
    );
    expect(projectedShell("t-1")!.pendingRuntimeRequest).toBeNull();

    // A fresh shell snapshot with the same row and a new question replaces what
    // the window held, and one without a runtime row clears it.
    applySnapshot({
      ...shellSnapshot([threadRow({ throughSeq: 32 })], 32),
      runtimes: [runtimeRow({ state: "waiting", dialog: dialogRow(), throughSeq: 32 })],
    });
    expect(projectedShell("t-1")!.pendingRuntimeRequest?.id).toBe("dlg-1");
    applySnapshot({ ...shellSnapshot([threadRow({ throughSeq: 33 })], 33), runtimes: [] });
    expect(projectedShell("t-1")!.pendingRuntimeRequest).toBeNull();
  });

  test("a runtime row for a thread outside the list is not conjured into it", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow()], 30));
    applyEvent(
      event({ kind: "runtimeUpsert", runtime: runtimeRow({ threadId: "t-not-listed", throughSeq: 31 }) }, 31, "t-not-listed"),
    );
    expect(projectedThreadIds()).toEqual(["t-1"]);
  });

  test("the fixture the daemon actually sends decodes into a question", () => {
    clearProjection();
    // A live runtime row arrives for a thread the window already holds; the
    // fixture carries that one event, so seed the row a snapshot would have.
    applyEvent(event({ kind: "threadUpsert", thread: threadRow({ throughSeq: 1 }) }, 1));
    const frame = checkServerFrame(PROTOCOL_FIXTURES["frame-event-runtime-dialog"]);
    expect(frame.kind).toBe("update");
    if (frame.kind !== "update") return;
    frame.update.events.forEach(event => applyEvent(event));
    const pending = projectedShell("t-1")!.pendingRuntimeRequest!;
    expect(pending.id).toBe("8f14e45f-2f6c-4b1a-9d2e-6c1a0b7d3e55");
    expect(pending.kind).toBe("select");
    expect(pending.title).toBe("Allow dangerous command?");
    expect(pending.options).toEqual(["Allow", "Block"]);
    expect(pending.expiresAt).toBe(new Date(T0 + 8_000 + 10_000).toISOString());
  });
});

describe("the projection carries a thread's queue", () => {
  test("a thread snapshot's queue becomes the composer's rows", () => {
    clearProjection();
    const frame = checkServerFrame(PROTOCOL_FIXTURES["frame-snapshot-thread"]);
    expect(frame.kind).toBe("snapshot");
    if (frame.kind !== "snapshot") return;
    applySnapshot(frame.snapshot);

    // Steering first, then follow-up, each carrying the daemon's item id and its
    // position — the id is what "Send now" addresses a row by, the index what a
    // whole-queue replacement is written by.
    expect(projectedQueue("t-1")).toEqual([
      { id: "q-1", kind: "steering", text: "Also count them.", promptText: "Also count them.", files: [], index: 0 },
      { id: "q-2", kind: "followUp", text: "Then write a summary.", promptText: "Then write a summary.", files: [], index: 0 },
    ]);
    expect(projectedQueueRevision("t-1")).toBe(9);
  });

  test("a queue event replaces the whole mirror, not one item", () => {
    clearProjection();
    applyEvent(event({ kind: "queueReplace", queue: queueRow() }, 9));
    expect(projectedQueue("t-1").map((item) => item.text)).toEqual([
      "Also count them.",
      "Then write a summary.",
    ]);

    // Pi reports both lists in full, so the newest one is the whole answer.
    applyEvent(
      event(
        {
          kind: "queueReplace",
          queue: queueRow({
            steering: [],
            followUp: [{ id: "q-3", text: "Then summarize.", promptText: "", files: [] }],
            throughSeq: 12,
          }),
        },
        12,
      ),
    );
    expect(projectedQueue("t-1")).toEqual([
      { id: "q-3", kind: "followUp", text: "Then summarize.", promptText: "", files: [], index: 0 },
    ]);
    expect(projectedQueueRevision("t-1")).toBe(12);
  });

  test("an emptied queue is an answer, not a missing one", () => {
    clearProjection();
    applyEvent(event({ kind: "queueReplace", queue: queueRow() }, 9));
    expect(projectedQueue("t-1")).not.toEqual([]);

    const frame = checkServerFrame(PROTOCOL_FIXTURES["frame-event-queue-empty"]);
    expect(frame.kind).toBe("update");
    if (frame.kind !== "update") return;
    frame.update.events.forEach(event => applyEvent(event));
    expect(projectedQueue("t-1")).toEqual([]);
    // Esc can put the prompts back in the draft, so the revision still moves.
    expect(projectedQueueRevision("t-1")).toBe(14);
  });

  test("a thread with no queue reads as empty, and a snapshot clears a stale one", () => {
    clearProjection();
    // Never asked about: empty, and a revision of zero that no replacement can
    // accidentally match.
    expect(projectedQueue("t-1")).toEqual([]);
    expect(projectedQueueRevision("t-1")).toBe(0);

    applyEvent(event({ kind: "queueReplace", queue: queueRow() }, 9));
    // Reopening the subscription on a thread that has queued nothing must clear
    // what an earlier one left behind, or the composer keeps drawing stale rows.
    applySnapshot(threadSnapshot(threadRow(), transcriptPage("t-1", [])));
    expect(projectedQueue("t-1")).toEqual([]);
    expect(projectedQueueRevision("t-1")).toBe(0);
  });

  test("one thread's queue does not move another's", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow(), threadRow({ id: "t-2", title: "Another" })]));
    applyEvent(event({ kind: "queueReplace", queue: queueRow({ threadId: "t-2" }) }, 9, "t-2"));

    expect(projectedQueue("t-2").map((item) => item.text)).toEqual([
      "Also count them.",
      "Then write a summary.",
    ]);
    expect(projectedQueue("t-1")).toEqual([]);
    expect(projectedQueueRevision("t-1")).toBe(0);
  });
});

describe("the row still being written is the live row", () => {
  test("the row Pi is still writing is not a stored row, and its parts are the live row's", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow()]));
    applyEvent(
      event({
        kind: "messageUpsert",
        message: messageRow({
          id: "m-2",
          role: "assistant",
          content: [
            { type: "thinking", thinking: "One shell call is enough.\nThen I report." },
            { type: "text", text: "Listing" },
            { type: "thinking", thinking: "It also wants the count." },
          ],
          thinking: ["One shell call is enough.\nThen I report."],
          streaming: true,
        }),
      }),
    );
    applyEvent(event({ kind: "callUpsert", call: callRow({ messageId: "m-2" }) }));

    // Not a turn yet: no timestamp, no actions, and its text can still grow.
    expect(projectedMessages("t-1")).toEqual([]);
    const live = projectedStreaming("t-1")!;
    expect(live.id).toBe("m-2");
    expect(live.text).toBe("Listing");
    // The thought being written now is the last thinking block, not the first one:
    // the thinking row says what it is thinking about at this moment.
    expect(live.thought).toBe("It also wants the count.");
    expect(live.calls.map((call) => [call.id, call.running])).toEqual([["call-1", true]]);
  });

  test("the same row published finished becomes a stored row and the live row goes", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow()]));
    applyEvent(
      event({
        kind: "messageUpsert",
        message: messageRow({
          id: "m-2",
          role: "assistant",
          content: [{ type: "text", text: "Listing" }],
          streaming: true,
        }),
      }),
    );
    expect(projectedStreaming("t-1")!.text).toBe("Listing");

    // The daemon publishes the same id with the flag off; the client does not have
    // to infer the end of a turn from a timestamp or from a second event.
    applyEvent(
      event({
        kind: "messageUpsert",
        message: messageRow({
          id: "m-2",
          role: "assistant",
          content: [{ type: "text", text: "Listing them now." }],
          atMs: T0 + SECOND,
          stopReason: "stop",
          streaming: false,
        }),
      }),
    );
    expect(projectedStreaming("t-1")).toBeNull();
    expect(projectedMessages("t-1").map((row) => [row.id, row.text])).toEqual([
      ["m-2", "Listing them now."],
    ]);
  });

  test("prose after a thought ends the thinking row without ending the turn", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow()]));
    applyEvent(
      event({
        kind: "messageUpsert",
        message: messageRow({
          id: "m-2",
          role: "assistant",
          content: [{ type: "thinking", thinking: "Checking the layout." }],
          streaming: true,
        }),
      }),
    );
    expect(projectedStreaming("t-1")!.thought).toBe("Checking the layout.");
    expect(projectedStreaming("t-1")!.thoughts).toEqual(["Checking the layout."]);

    applyEvent(
      event({
        kind: "messageUpsert",
        message: messageRow({
          id: "m-2",
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Checking the layout." },
            { type: "text", text: "Six." },
          ],
          streaming: true,
        }),
      }),
    );
    const live = projectedStreaming("t-1")!;
    expect(live.text).toBe("Six.");
    // The thought is still part of the row, but it is no longer what is moving.
    expect(live.thought).toBeNull();
    // Every block written so far travels with the row, in order: the finished
    // thoughts draw their own rows alongside the prose.
    expect(live.thoughts).toEqual(["Checking the layout."]);
  });

  test("the live row keeps prose and calls in the order they arrived", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow()]));
    applyEvent(
      event({
        kind: "messageUpsert",
        message: messageRow({
          id: "m-2",
          role: "assistant",
          content: [
            { type: "text", text: "Checking." },
            { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" } },
            { type: "text", text: "Done." },
          ],
          streaming: true,
        }),
      }),
    );
    applyEvent(event({ kind: "callUpsert", call: callRow({ messageId: "m-2" }) }));

    const live = projectedStreaming("t-1")!;
    expect(live.parts.map((part) => part.kind)).toEqual(["text", "call", "text"]);
    expect(live.parts[1]).toMatchObject({ kind: "call", call: { id: "call-1", running: true } });
  });

  test("a reconnect mid-run finds the row still being written, and a drop lets it go", () => {
    clearProjection();
    // A thread snapshot is the whole transcript, so a row the daemon is still
    // writing arrives here too — and has to stay live rather than be drawn as a
    // finished reply.
    applySnapshot(
      threadSnapshot(
        threadRow(),
        transcriptPage("t-1", [
          messageRow(),
          messageRow({
            id: "m-2",
            role: "assistant",
            content: [{ type: "text", text: "Half a se" }],
            streaming: true,
          }),
        ]),
      ),
    );
    expect(projectedMessages("t-1").map((row) => row.id)).toEqual(["m-1"]);
    expect(projectedStreaming("t-1")!.text).toBe("Half a se");

    // The daemon drops a draft that never got a reply to stand on it. The live row
    // has to go with it, or a half sentence stays on screen forever.
    applyEvent(event({ kind: "messageRemove", messageId: "m-2" }));
    expect(projectedStreaming("t-1")).toBeNull();
    expect(projectedMessages("t-1").map((row) => row.id)).toEqual(["m-1"]);
  });
});

describe("two environments in one window", () => {
  test("one daemon's complete shell list only retires its own rows", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow({ id: "a", title: "A", throughSeq: 5 })], 10), "env-a");
    applySnapshot(shellSnapshot([threadRow({ id: "b", title: "B", throughSeq: 15 })], 20), "env-b");
    expect(projectedShell("a")!.environmentId).toBe("env-a");
    expect(projectedShell("b")!.environmentId).toBe("env-b");
    // Both daemons used "p-1" for their project. Their UI keys must differ.
    expect(projectedShell("a")!.project === projectedShell("b")!.project).toBe(false);

    // A complete list from env-a that has no rows is env-a's answer, not env-b's.
    applySnapshot(shellSnapshot([], 30), "env-a");
    expect(projectedShell("a")).toBeNull();
    expect(projectedShell("b")!.title).toBe("B");

    // Clearing one environment leaves the other environment's rows alone.
    clearProjection("env-b");
    expect(projectedThreadIds()).toEqual([]);
  });

  test("an event keeps the environment its daemon sent it from", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow({ id: "a", throughSeq: 5 })], 10), "env-a");
    applyEvent(
      event(
        { kind: "messageUpsert", message: messageRow({ id: "m-a", threadId: "a", content: "from a" }) },
        11,
        "a",
      ),
      true,
      "env-a",
    );
    expect(projectedMessages("a").map((row) => row.text)).toEqual(["from a"]);

    // A second daemon can list another thread; it stays tagged with that daemon.
    applySnapshot(shellSnapshot([threadRow({ id: "b", throughSeq: 15 })], 20), "env-b");
    expect(projectedShell("b")!.environmentId).toBe("env-b");
  });

  test("a duplicated thread ID cannot overwrite another environment's row", () => {
    clearProjection();
    applySnapshot(shellSnapshot([threadRow({ id: "same", title: "first", throughSeq: 5 })], 10), "env-a");
    let rejected = false;
    try {
      applySnapshot(shellSnapshot([threadRow({ id: "same", title: "second", throughSeq: 5 })], 10), "env-b");
    } catch {
      rejected = true;
    }
    expect(rejected).toBe(true);
    expect(projectedShell("same")!.title).toBe("first");
    expect(projectedShell("same")!.environmentId).toBe("env-a");
  });
});

describe("a shell change reports the row after each change", () => {
  test("an arrival, a finished run, and the question Pi then asked", () => {
    clearProjection();
    const seen: Array<[string, string | null]> = [];
    const stop = onShellChange((_environmentId, shell) => {
      seen.push([shell.status, shell.pendingRuntimeRequest?.id ?? null]);
    });
    applySnapshot(shellSnapshot([threadRow()]));
    applyEvent(event({ kind: "runUpsert", run: runRow() }));
    applyEvent(event({ kind: "runUpsert", run: runRow({ status: "completed", completedAtMs: T0 + SECOND }) }));
    applyEvent(event({ kind: "runUpsert", run: runRow({ status: "waiting" }) }));
    applyEvent(event({ kind: "runtimeUpsert", runtime: runtimeRow({ state: "waiting", dialog: dialogRow() }) }));
    stop();
    applyEvent(event({ kind: "runUpsert", run: runRow({ status: "running" }) }));

    expect(seen).toEqual([
      ["idle", null],
      ["running", null],
      ["completed", null],
      ["waiting", null],
      // The question lives on the runtime row; the merged row is what is reported.
      ["waiting", "dlg-1"],
    ]);
  });
});
