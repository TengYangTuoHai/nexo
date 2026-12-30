// The protocol contract, read by the side that has to consume it.
//
// The fixtures here are generated from the Rust types (`cargo run -p
// nexo-protocol-types`), so this file is where "Rust and TypeScript agree on the
// same batch" is actually checked: the values arrive as `unknown`, and the client's
// own decoder has to accept the good ones and refuse the bad ones.

import { describe, expect, test } from "nsh/test";
import {
  PROTOCOL_BAD_FIXTURES,
  PROTOCOL_FIXTURES,
  PROTOCOL_METHOD_NAMES,
} from "../src/protocolFixtures";
import {
  MAX_SAFE_SEQ,
  METHODS,
  ProtocolViolation,
  checkCall,
  checkClientFrame,
  checkDialog,
  checkErrorBody,
  checkMessage,
  checkProject,
  checkQueue,
  checkReceipt,
  checkRequest,
  checkResponse,
  checkRuntime,
  checkServerFrame,
  checkSubscribe,
  checkThreadEvent,
  checkThreadPage,
  checkTodoList,
  checkTranscriptPage,
  checkWorktreeSetup,
  checkPiProgram,
  checkAgentSettings,
  decodeServerFrame,
  sequence,
} from "../src/protocolCheck";

/** Which decoder each fixture is meant for. A new fixture with no entry here
 * fails, which is the point: both sides have to be told about a new shape. */
const decoders: Record<string, (value: unknown) => unknown> = {
  hello: (value) => checkClientFrame({ kind: "hello", hello: value }),
  welcome: (value) => checkServerFrame({ kind: "welcome", welcome: value }),
  "request-send": checkRequest,
  "response-ok": checkResponse,
  "response-error-runtime-gone": checkResponse,
  "response-error-unknown-method": checkResponse,
  "frame-hello": checkClientFrame,
  "frame-subscribe-thread": checkClientFrame,
  "frame-subscribe-shell": checkClientFrame,
  "frame-request": checkClientFrame,
  "frame-welcome": checkServerFrame,
  "frame-response-ok": checkServerFrame,
  "frame-accepted": checkServerFrame,
  "frame-response-error": checkServerFrame,
  "frame-version-unsupported": checkServerFrame,
  "frame-snapshot-thread": checkServerFrame,
  "frame-snapshot-shell": checkServerFrame,
  "frame-replay": checkServerFrame,
  "frame-synchronized": checkServerFrame,
  "frame-resync-required": checkServerFrame,
  "frame-event-message-upsert": checkServerFrame,
  "frame-event-interrupted": checkServerFrame,
  "frame-event-bridge-error": checkServerFrame,
  "frame-event-queue-empty": checkServerFrame,
  "frame-event-worktree-setup": checkServerFrame,
  "frame-event-runtime-dialog": checkServerFrame,
  "message-string-content": checkMessage,
  "message-array-content": checkMessage,
  "message-tool-result": checkMessage,
  "message-with-image": checkMessage,
  "message-compaction": checkMessage,
  "call-running": checkCall,
  "call-result": checkCall,
  "call-failed": checkCall,
  "queue-two-rows": checkQueue,
  "queue-empty": checkQueue,
  "worktree-setup-running": checkWorktreeSetup,
  "todo-list": checkTodoList,
  "runtime-running": (value) => checkThreadEvent(asEvent(value)),
  "runtime-gone": (value) => checkThreadEvent(asEvent(value)),
  "runtime-waiting-dialog": (value) =>
    checkThreadEvent(asEvent(value)),
  "thread-shell": (value) => checkThreadPage({ items: [value], nextCursor: null, throughSeq: 12, truncated: false, total: 1 }),
  "thread-shell-worktree": (value) => checkThreadPage({ items: [value], nextCursor: null, throughSeq: 4, truncated: false, total: 1 }),
  "transcript-page": checkTranscriptPage,
  "transcript-page-empty": checkTranscriptPage,
  "transcript-page-truncated": checkTranscriptPage,
  "thread-page": checkThreadPage,
  project: checkProject,
  "pi-program-named": checkPiProgram,
  "pi-program-searched": checkPiProgram,
  "agent-settings": checkAgentSettings,
  "receipt-completed": checkReceipt,
  "receipt-unknown": checkReceipt,
  "event-interrupted": checkThreadEvent,
  "event-worktree-setup": checkThreadEvent,
  "event-todo-replace": checkThreadEvent,
};

/** A runtime is carried inside an event, so wrap it the way the wire does. */
function asEvent(runtime: unknown) {
  const body = runtime as Record<string, unknown>;
  return {
    seq: 10,
    epoch: body.epoch as string | null,
    epochSeq: null,
    threadId: body.threadId as string,
    atMs: 1700000000000,
    commandId: null,
    body: { kind: "runtimeUpsert", runtime },
  };
}

function violation(run: () => unknown): ProtocolViolation | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    if (error instanceof ProtocolViolation) return error;
    throw error;
  }
}

describe("the shared fixture batch", () => {
  test("every fixture has a decoder on this side", () => {
    const unhandled = Object.keys(PROTOCOL_FIXTURES).filter((name) => !decoders[name]);
    expect(unhandled).toEqual([]);
  });

  test("every valid fixture decodes", () => {
    for (const [name, value] of Object.entries(PROTOCOL_FIXTURES)) {
      const failure = violation(() => decoders[name](value));
      expect(failure).toBeUndefined();
      if (failure) throw new Error(`${name}: ${failure.message}`);
    }
  });

  test("the method table is the one the Rust side generated", () => {
    expect([...METHODS]).toEqual(PROTOCOL_METHOD_NAMES);
    expect(METHODS.length).toBe(82);
  });
});

test("accepted requires every submission identity before reaching an observer", () => {
  const accepted = { requestId: "request", commandId: "command", threadId: "thread", runId: "run", messageId: "message" };
  expect(checkServerFrame({ kind: "accepted", accepted })).toEqual({ kind: "accepted", accepted });
  for (const key of Object.keys(accepted)) {
    const missing: Record<string, unknown> = { ...accepted };
    delete missing[key];
    expect(violation(() => checkServerFrame({ kind: "accepted", accepted: missing }))?.path).toBe(`frame.accepted.${key}`);
    expect(violation(() => checkServerFrame({ kind: "accepted", accepted: { ...accepted, [key]: 17 } }))?.path).toBe(`frame.accepted.${key}`);
  }
});

describe("what the decoded values have to be", () => {
  test("a prompt's body is one string, not a list", () => {
    const message = checkMessage(PROTOCOL_FIXTURES["message-string-content"]);
    expect(typeof message.content).toBe("string");
    expect(message.intent).toBe("turnStart");
    expect(message.throughSeq).toBe(10);
  });

  test("an assistant row is a list of blocks, thinking and a tool call inside it", () => {
    const message = checkMessage(PROTOCOL_FIXTURES["message-array-content"]);
    if (typeof message.content === "string") throw new Error("expected blocks");
    expect(message.content.map((block) => block.type)).toEqual([
      "thinking",
      "text",
      "toolCall",
    ]);
    const call = message.content[2];
    if (call.type !== "toolCall") throw new Error("expected a tool call block");
    expect(call.name).toBe("bash");
    expect(call.id).toBe("toolu_01AbCdEf");
    expect(call.arguments).toEqual({ command: "ls" });
  });

  test("a tool result keeps Pi's own field names", () => {
    const message = checkMessage(PROTOCOL_FIXTURES["message-tool-result"]);
    if (typeof message.content === "string") throw new Error("expected blocks");
    const result = message.content[0];
    if (result.type !== "toolResult") throw new Error("expected a tool result block");
    expect(result.type).toBe("toolResult");
    expect(result.tool_call_id).toBe("toolu_01AbCdEf");
    expect(result.is_error).toBe(false);
  });

  test("a prompt's pictures come through as the blocks Pi keeps", () => {
    const message = checkMessage(PROTOCOL_FIXTURES["message-with-image"]);
    if (typeof message.content === "string") throw new Error("expected blocks");
    expect(message.content.map((block) => block.type)).toEqual(["text", "image"]);
    const image = message.content[1];
    if (image.type !== "image") throw new Error("expected an image block");
    expect(image.data).toBe("AAEC");
    expect(image.mime_type).toBe("image/png");
  });

  test("a row says whether it is still being written", () => {
    // A client cannot derive this from stopReason: a row Pi ended after a tool
    // call carries one, and a row the daemon closed because the run settled
    // carries none, yet both are finished.
    const replay = checkServerFrame(PROTOCOL_FIXTURES["frame-replay"]);
    if (replay.kind !== "replay") throw new Error("expected a replay");
    const streaming = replay.replay.events.map((event) =>
      event.body.kind === "messageUpsert" ? event.body.message.streaming : null,
    );
    expect(streaming).toEqual([null, true, false]);

    const finished = checkMessage(PROTOCOL_FIXTURES["message-array-content"]);
    expect(finished.stopReason).toBe("toolUse");
    expect(finished.streaming).toBe(false);
  });

  test("a finished reply's rate may be present, and an older row's may be absent", () => {
    const finished = checkMessage(PROTOCOL_FIXTURES["message-array-content"]);
    expect([finished.outputTokens, finished.durationMs]).toEqual([154, 5_588]);

    /* An event written before the fields existed still has to decode: the Rust
     * side defaults both to null, and so does the client. */
    const legacy: Record<string, unknown> = { ...(PROTOCOL_FIXTURES["message-array-content"] as Record<string, unknown>) };
    delete legacy.outputTokens;
    delete legacy.durationMs;
    const decoded = checkMessage(legacy);
    expect([decoded.outputTokens, decoded.durationMs]).toEqual([null, null]);
  });

  test("an empty queue is an answer, not an absence", () => {
    const queue = checkQueue(PROTOCOL_FIXTURES["queue-empty"]);
    expect(queue.steering).toEqual([]);
    expect(queue.followUp).toEqual([]);
    expect(queue.throughSeq).toBe(14);
  });

  test("a call and its result are the same entity, later", () => {
    const running = checkCall(PROTOCOL_FIXTURES["call-running"]);
    const done = checkCall(PROTOCOL_FIXTURES["call-result"]);
    expect(done.id).toBe(running.id);
    expect(running.state).toBe("running");
    expect(done.state).toBe("done");
    expect(done.throughSeq).toBeGreaterThan(running.throughSeq);
    expect(checkCall(PROTOCOL_FIXTURES["call-failed"]).state).toBe("failed");
  });

  test("a failure names a code and says whether to resend", () => {
    const frame = checkServerFrame(PROTOCOL_FIXTURES["frame-response-error"]);
    if (frame.kind !== "response") throw new Error("expected a response");
    expect(frame.response.ok).toBe(false);
    expect(frame.response.data).toBeNull();
    expect(frame.response.error?.code).toBe("RUNTIME_GONE");
    expect(frame.response.error?.retry).toBe("newCommand");
  });

  test("a snapshot carries whole entities and the position it reflects", () => {
    const frame = checkServerFrame(PROTOCOL_FIXTURES["frame-snapshot-thread"]);
    if (frame.kind !== "snapshot") throw new Error("expected a snapshot");
    const snapshot = frame.snapshot;
    expect(snapshot.scope.kind).toBe("thread");
    expect(snapshot.throughSeq).toBe(12);
    expect(snapshot.transcript?.messages.length).toBe(2);
    expect(snapshot.transcript?.calls.length).toBe(1);
    expect(snapshot.queue?.steering.length).toBe(1);
    expect(snapshot.runtime?.state).toBe("running");
  });

  test("a shell snapshot has no transcript, and a page says where it ends", () => {
    const frame = checkServerFrame(PROTOCOL_FIXTURES["frame-snapshot-shell"]);
    if (frame.kind !== "snapshot") throw new Error("expected a snapshot");
    expect(frame.snapshot.transcript).toBeNull();
    expect(frame.snapshot.threads.items.length).toBe(2);
    expect(frame.snapshot.threads.total).toBe(2);
  });

  test("resume replays from the cursor to the snapshot, then says synchronized", () => {
    const replay = checkServerFrame(PROTOCOL_FIXTURES["frame-replay"]);
    const sync = checkServerFrame(PROTOCOL_FIXTURES["frame-synchronized"]);
    if (replay.kind !== "replay" || sync.kind !== "synchronized") {
      throw new Error("expected replay and synchronized");
    }
    expect(replay.replay.fromSeq).toBe(10);
    expect(replay.replay.events.length).toBe(3);
    expect(replay.replay.truncated).toBe(false);
    expect(replay.replay.throughSeq).toBe(sync.synchronized.throughSeq);
  });

  test("a too-wide gap is a resync, not a partial history", () => {
    const frame = checkServerFrame(PROTOCOL_FIXTURES["frame-resync-required"]);
    if (frame.kind !== "resyncRequired") throw new Error("expected resyncRequired");
    expect(frame.resyncRequired.reason).toBe("replayTooLarge");
    expect(frame.resyncRequired.oldestSeq).toBeLessThanOrEqual(frame.resyncRequired.newestSeq);
  });

  test("an action whose outcome is unknown is remembered as unknown", () => {
    const receipt = checkReceipt(PROTOCOL_FIXTURES["receipt-unknown"]);
    expect(receipt.state).toBe("unknown");
    expect(receipt.response).toBeNull();
    expect(checkReceipt(PROTOCOL_FIXTURES["receipt-completed"]).response?.ok).toBe(true);
  });

  test("a version this daemon does not serve is refused before anything else", () => {
    const frame = checkServerFrame(PROTOCOL_FIXTURES["frame-version-unsupported"]);
    if (frame.kind !== "versionUnsupported") throw new Error("expected versionUnsupported");
    expect(frame.error.code).toBe("PROTOCOL_VERSION_UNSUPPORTED");
    expect(frame.error.retry).toBe("never");
    expect(frame.error.details).toMatchObject({ requestedProtocol: 1, servedProtocols: [2] });
  });

  test("an interrupted run arrives as an event with a reason a person can read", () => {
    const event = checkThreadEvent(PROTOCOL_FIXTURES["event-interrupted"]);
    expect(event.body.kind).toBe("interrupted");
    expect(event.seq).toBe(20);
    expect(event.epoch).toBeNull();
  });
});

describe("what the decoder refuses", () => {
  test("every invalid fixture is refused", () => {
    const decodersForBad: Record<string, (value: unknown) => unknown> = {
      "seq-past-safe": (value) => sequence((value as { seq: unknown }).seq, "seq"),
      "seq-negative": (value) => sequence((value as { seq: unknown }).seq, "seq"),
      "seq-fractional": (value) => sequence((value as { seq: unknown }).seq, "seq"),
      "unknown-frame-kind": checkServerFrame,
      "unknown-event-kind": checkThreadEvent,
      "unknown-method-name": checkRequest,
      "missing-required-field": checkResponse,
      "unknown-error-code": checkErrorBody,
      "message-without-content": checkMessage,
      "runtime-dialog-unknown-kind": checkRuntime,
      "pi-program-unknown-path-source": checkPiProgram,
      "agent-settings-unknown-agent": checkAgentSettings,
    };
    for (const [name, value] of Object.entries(PROTOCOL_BAD_FIXTURES)) {
      const decoder = decodersForBad[name];
      expect(decoder).toBeDefined();
      expect(violation(() => decoder(value))).toBeTruthy();
    }
  });

  test("a sequence JavaScript cannot hold exactly is refused", () => {
    expect(sequence(MAX_SAFE_SEQ, "seq")).toBe(MAX_SAFE_SEQ);
    expect(sequence(0, "seq")).toBe(0);
    for (const bad of [MAX_SAFE_SEQ + 1, -1, 1.5, Number.NaN, "12", null, undefined]) {
      expect(violation(() => sequence(bad, "seq"))?.code).toBe("PROTOCOL_SEQ_OUT_OF_RANGE");
    }
  });

  test("a sequence past the safe range is refused wherever it sits", () => {
    const snapshot = JSON.parse(JSON.stringify(PROTOCOL_FIXTURES["frame-snapshot-thread"]));
    snapshot.snapshot.throughSeq = MAX_SAFE_SEQ + 1;
    expect(violation(() => checkServerFrame(snapshot))?.code).toBe("PROTOCOL_SEQ_OUT_OF_RANGE");

    const event = JSON.parse(JSON.stringify(PROTOCOL_FIXTURES["frame-event-message-upsert"]));
    event.update.events[0].body.message.throughSeq = -1;
    expect(violation(() => checkServerFrame(event))?.code).toBe("PROTOCOL_SEQ_OUT_OF_RANGE");
  });

  test("an unknown kind is refused rather than skipped", () => {
    expect(violation(() => checkServerFrame({ kind: "telepathy" }))?.code).toBe(
      "PROTOCOL_UNKNOWN_KIND",
    );
    const event = JSON.parse(JSON.stringify(PROTOCOL_FIXTURES["frame-event-message-upsert"]));
    event.update.events[0].body.kind = "mindRead";
    expect(violation(() => checkServerFrame(event))?.code).toBe("PROTOCOL_UNKNOWN_KIND");
  });

  test("an unknown method is refused by name", () => {
    const failure = violation(() =>
      checkRequest({ requestId: "r-1", commandId: "c-1", method: "pi.sends", payload: {} }),
    );
    expect(failure?.code).toBe("PROTOCOL_UNKNOWN_KIND");
    expect(failure?.message).toContain("pi.sends");
  });

  test("a Pi program answer has to say either what runs or why nothing does", () => {
    const named = checkPiProgram(PROTOCOL_FIXTURES["pi-program-named"]);
    expect(named.configured).toBe(named.resolved);
    expect(named.pathSource).toBe("loginShell");

    // No setting and a found `pi` is the common case, and it is not a problem.
    const searched = checkPiProgram(PROTOCOL_FIXTURES["pi-program-searched"]);
    expect(searched.configured).toBeNull();
    expect(searched.problem).toBeNull();

    const silent = JSON.parse(JSON.stringify(PROTOCOL_FIXTURES["pi-program-searched"]));
    silent.resolved = null;
    expect(violation(() => checkPiProgram(silent))?.code).toBe("PROTOCOL_BAD_VALUE");

    const contradictory = JSON.parse(JSON.stringify(PROTOCOL_FIXTURES["pi-program-named"]));
    contradictory.problem = "no pi program was found";
    expect(violation(() => checkPiProgram(contradictory))?.code).toBe("PROTOCOL_BAD_VALUE");
  });

  test("a streaming flag that is not a boolean is refused", () => {
    const message = JSON.parse(JSON.stringify(PROTOCOL_FIXTURES["message-string-content"]));
    message.streaming = "yes";
    expect(violation(() => checkMessage(message))?.code).toBe("PROTOCOL_BAD_VALUE");

    // An event written before the field existed still has to be replayable, which
    // is what the Rust side's `serde(default)` means: no key reads as finished.
    delete message.streaming;
    expect(checkMessage(message).streaming).toBe(false);
  });

  test("a missing key is refused, a null is not", () => {
    const message = JSON.parse(JSON.stringify(PROTOCOL_FIXTURES["message-string-content"]));
    expect(checkMessage(message).stopReason).toBeNull();
    delete message.stopReason;
    expect(violation(() => checkMessage(message))).toBeTruthy();
  });

  test("a response that answers both ways is refused", () => {
    expect(
      violation(() =>
        checkResponse({ requestId: "r-1", commandId: "c-1", ok: true, data: { a: 1 }, error: null }),
      ),
    ).toBeUndefined();
    expect(
      violation(() =>
        checkResponse({
          requestId: "r-1",
          commandId: "c-1",
          ok: true,
          data: null,
          error: { code: "INTERNAL", message: "?", retry: "never", details: null },
        }),
      ),
    ).toBeTruthy();
  });

  test("text off a socket decodes, and text that is not JSON is a violation", () => {
    const frame = decodeServerFrame(JSON.stringify(PROTOCOL_FIXTURES["frame-synchronized"]));
    expect(frame.kind).toBe("synchronized");
    expect(violation(() => decodeServerFrame("not json"))).toBeTruthy();
  });

  test("a subscribe with no cursor asks for a snapshot only", () => {
    const subscribe = checkSubscribe({
      subscriptionId: "s-1",
      storeId: null,
      scope: { kind: "thread", threadId: "t-1" },
      cursor: null,
    });
    expect(subscribe.cursor).toBeNull();
    expect(
      violation(() => checkSubscribe({ subscriptionId: "s-1", scope: { kind: "thread", threadId: "t-1" } })),
    ).toBeTruthy();
  });

  test("omitted serde(default) fields from older protocol-v1 daemons default cleanly", () => {
    const queue = checkQueue({
      threadId: "t-1",
      steering: [],
      followUp: [{ id: "q-1", text: "older prompt" }],
      throughSeq: 1,
    });
    expect(queue.followUp[0]).toEqual({ id: "q-1", text: "older prompt", promptText: "", files: [] });

    const call = checkCall({
      id: "c-1",
      threadId: "t-1",
      messageId: "m-1",
      name: "read",
      arguments: null,
      state: "done",
      output: "ok",
      startedAtMs: 1,
      endedAtMs: 2,
      throughSeq: 1,
    });
    expect(call.details).toBeNull();

    const dialog = checkDialog({
      id: "d-1",
      kind: "confirm",
      title: "Approve",
      message: null,
      placeholder: null,
      prefill: null,
      options: [],
      timeoutMs: null,
      askedAtMs: 1,
    });
    expect(dialog.questions).toEqual([]);
  });
});
