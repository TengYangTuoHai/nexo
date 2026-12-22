import { expect, test } from "nsh/test";
import { messageFromProtocol } from "../src/daemonProjection";
import type { Message } from "../src/protocol";
import type { ChatMessage } from "../src/threads";
import { transcriptRows } from "../src/timeline";

function notice(id: string, text: string, at: number): ChatMessage {
  return {
    id,
    role: "system",
    text: "",
    at,
    parts: [{ kind: "notice", text }],
  };
}

test("a system notice string becomes one notice part", () => {
  const message: Message = {
    id: "n1",
    threadId: "t1",
    runId: null,
    role: "system",
    content: "Retrying model request (attempt 1/3): rate limited",
    thinking: [],
    atMs: 2_000,
    intent: null,
    stopReason: null,
    outputTokens: null,
    durationMs: null,
    streaming: false,
    throughSeq: 1,
  };
  const row = messageFromProtocol(message);
  expect(row.role).toBe("system");
  expect(row.parts).toEqual([{
    kind: "notice",
    text: "Retrying model request (attempt 1/3): rate limited",
  }]);
});

test("a notice stands in the flow as its own row between a prompt and reply", () => {
  const rows = transcriptRows(
    [
      { id: "u1", role: "user", text: "Fix the retry path.", at: 1_000 },
      notice("n1", "Retrying model request (attempt 2/5): rate limited", 2_000),
      { id: "a1", role: "assistant", text: "Done.", at: 3_000 },
    ],
    null,
    false,
  );
  expect(rows.map((row) => row.kind)).toEqual(["user", "notice", "assistant", "assistantActions"]);
  expect(rows[1]).toMatchObject({
    id: "n1",
    at: 2_000,
    text: "Retrying model request (attempt 2/5): rate limited",
  });
});
