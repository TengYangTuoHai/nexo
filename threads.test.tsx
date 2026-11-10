import { expect, test } from "nsh/test";
import {
  applyAutoSettle,
  applyEvent,
  createThread,
  finishCall,
  flushStore,
  ingest,
  isSettled,
  isThreadWorking,
  loadStore,
  messagesOf,
  projectionCursor,
  recordAssistantMessage,
  recordUserMessage,
  renameThread,
  setActiveThread,
  settleThread,
  settledThreads,
  shellOf,
  togglePin,
  workingThreads,
} from "./src/threads";

const DAY_MS = 24 * 60 * 60 * 1000;

test("working is derived, and survives the exit grace", () => {
  const id = createThread("nexo");
  setActiveThread(id);
  const started = Date.now();

  applyEvent(1, { type: "agent_start" });
  expect(isThreadWorking(shellOf(id)!, started)).toBe(true);

  applyEvent(2, { type: "agent_settled" });
  const ended = Date.now();
  // A run that just ended still reads as working, so the row does not flicker.
  expect(isThreadWorking(shellOf(id)!, ended + 1_000)).toBe(true);
  expect(isThreadWorking(shellOf(id)!, ended + 5_000)).toBe(false);
  expect(workingThreads(ended + 5_000).map((shell) => shell.id)).not.toContain(id);
});

test("a blocked thread is not working", () => {
  const id = createThread("nexo");
  setActiveThread(id);
  applyEvent(3, { type: "agent_start" });
  applyEvent(4, { type: "extension_ui_request", id: "req-1", method: "confirm" });
  expect(isThreadWorking(shellOf(id)!, Date.now())).toBe(false);
  expect(shellOf(id)!.status).toBe("waiting");
});

test("settled is an explicit override, not a status", () => {
  const id = createThread("nexo");
  setActiveThread(id);
  applyEvent(5, { type: "agent_start" });
  applyEvent(6, { type: "agent_settled" });
  expect(isSettled(shellOf(id)!)).toBe(false);

  settleThread(id);
  expect(isSettled(shellOf(id)!)).toBe(true);
  expect(shellOf(id)!.settledAt).not.toBeNull();
  expect(settledThreads().listed.map((shell) => shell.id)).toContain(id);
  expect(workingThreads(Date.now() + 10_000).map((shell) => shell.id)).not.toContain(id);
});

test("rename trims, and rejects a blank or unchanged title", () => {
  const id = createThread("nexo", "First title");
  renameThread(id, "  Second title  ");
  expect(shellOf(id)!.title).toBe("Second title");

  /* The header commits on blur as well as on Return, so a no-op and a blank
   * both have to be refused where the title lives, not in the view. */
  renameThread(id, "   ");
  renameThread(id, "Second title");
  expect(shellOf(id)!.title).toBe("Second title");
});

test("auto-settle skips pinned and running threads", () => {
  const stale = createThread("nexo");
  const pinnedStale = createThread("nexo");
  const running = createThread("nexo");

  for (const id of [stale, pinnedStale]) {
    setActiveThread(id);
    applyEvent(7, { type: "agent_start" });
    applyEvent(8, { type: "agent_settled" });
  }
  setActiveThread(running);
  applyEvent(9, { type: "agent_start" });
  togglePin(pinnedStale);

  // Four days on: idle unpinned threads settle; pinned and running do not.
  const settled = applyAutoSettle(Date.now() + 4 * DAY_MS);
  expect(settled).toBeGreaterThanOrEqual(2);
  expect(isSettled(shellOf(stale)!)).toBe(true);
  expect(isSettled(shellOf(pinnedStale)!)).toBe(false);
  expect(isSettled(shellOf(running)!)).toBe(false);
});

test("a status update is not a blocking dialog", () => {
  const id = createThread("nexo");
  setActiveThread(id);
  applyEvent(10, { type: "agent_start" });
  applyEvent(11, { type: "extension_ui_request", id: "req-2", method: "setStatus" });
  expect(shellOf(id)!.pendingRuntimeRequest).toBeNull();
  expect(isThreadWorking(shellOf(id)!, Date.now())).toBe(true);
});

test("the snapshot's cursor makes replay a no-op", async () => {
  const id = createThread("nexo");
  setActiveThread(id);
  const before = projectionCursor();
  const first = ingest("epoch-a", { type: "agent_start" });
  const second = ingest("epoch-a", { type: "message_end", message: { role: "user", content: [] } });
  expect(first).toBe(before + 1);
  expect(second).toBe(before + 2);
  expect(projectionCursor()).toBe(second);

  await flushStore();
  const itemCount = shellOf(id)!.itemCount;
  const reloaded = await loadStore();

  // The snapshot already contains everything up to its cursor, so replaying the
  // log's events after it adds nothing.
  expect(reloaded.replayed).toBe(0);
  expect(shellOf(id)!.itemCount).toBe(itemCount);
  expect(projectionCursor()).toBe(second);
});

test("a message whose content is a plain string still folds in", () => {
  /* Pi sends `content` as blocks or as one string (docs/json.md); reading it as
   * an array alone threw and dropped the whole batch of events. */
  const id = createThread("nexo");
  setActiveThread(id);
  applyEvent(901, { type: "agent_start" });
  applyEvent(902, { type: "message_end", message: { role: "user", content: "Review this repository" } });
  applyEvent(903, {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
  });
  expect(shellOf(id)!.itemCount).toBe(2);
  expect(shellOf(id)!.latestVisibleMessage?.text).toBe("Done.");
});

test("a transcript row carries when it was sent, and how", () => {
  const id = createThread("nexo");
  setActiveThread(id);
  /* Pi's own timestamps survive the read-back, so an old turn still says when it
   * happened; a message it sends without one shows no stamp rather than a wrong one. */
  applyEvent(1001, {
    type: "response",
    command: "get_messages",
    success: true,
    data: {
      messages: [
        { role: "user", content: "one", timestamp: 1_700_000_000_000 },
        { role: "assistant", content: [{ type: "text", text: "two" }], timestamp: 1_700_000_005_000 },
        { role: "user", content: "three" },
      ],
    },
  });
  expect(messagesOf(id).map((message) => [message.role, message.text, message.at])).toEqual([
    ["user", "one", 1_700_000_000_000],
    ["assistant", "two", 1_700_000_005_000],
    ["user", "three", null],
  ]);

  /* A prompt recorded here is stamped now, and keeps the intent it went out as. */
  recordUserMessage(id, "four", "steer");
  const last = messagesOf(id)[messagesOf(id).length - 1];
  expect([last.text, last.intent]).toEqual(["four", "steer"]);
  expect(last.at! > 1_700_000_005_000).toBe(true);
  expect(messagesOf(id).map((message) => message.id)).toEqual(
    Array.from(new Set(messagesOf(id).map((message) => message.id))),
  );
});

test("a message keeps the tools it called, and how they ended", () => {
  const id = createThread("nexo");
  setActiveThread(id);
  applyEvent(3001, {
    type: "response",
    command: "get_messages",
    success: true,
    data: {
      messages: [
        { role: "user", content: "list them", timestamp: 1 },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Looking." },
            { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } },
            { type: "toolCall", id: "c2", name: "read", arguments: { path: "App.tsx" } },
          ],
          timestamp: 2,
        },
        {
          role: "toolResult",
          toolCallId: "c1",
          toolName: "bash",
          content: [{ type: "text", text: "App.tsx" }],
          isError: false,
          timestamp: 3,
        },
        /* What the model thought is part of the message that said this. */
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: " Read the tests first. " },
            { type: "text", text: "Reading." },
          ],
          timestamp: 5,
        },
        {
          role: "toolResult",
          toolCallId: "c2",
          toolName: "read",
          content: [{ type: "text", text: "boom" }],
          isError: true,
          timestamp: 4,
        },
      ],
    },
  });
  const messages = messagesOf(id);
  /* The results are not rows of their own; they only say how the calls ended and
   * what they printed. */
  expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "assistant"]);
  expect(messages[1].calls?.map((call) => [call.name, call.failed, call.running])).toEqual([
    ["bash", false, false],
    ["read", true, false],
  ]);
  expect(messages[1].calls?.[0].output).toBe("App.tsx");
  expect(messages[2].thoughts).toEqual(["Read the tests first."]);

  /* A call whose result arrives after the message was recorded is marked on it. */
  recordAssistantMessage(id, "Later.", 5, [
    { id: "c9", name: "bash", args: { command: "pwd" }, at: 5, failed: false, running: true },
  ]);
  finishCall(id, "c9", true, "/Volumes/T7-1T/dev/code/nexo-nsh");
  const last = messagesOf(id)[messagesOf(id).length - 1];
  expect(last.calls?.map((call) => [call.id, call.running, call.failed])).toEqual([
    ["c9", false, true],
  ]);
  expect(last.calls?.[0].output).toBe("/Volumes/T7-1T/dev/code/nexo-nsh");
});

test("what a tool printed is not written to disk", async () => {
  const id = createThread("nexo");
  setActiveThread(id);
  recordAssistantMessage(id, "Ran.", 1, [
    {
      id: "c1",
      name: "bash",
      args: { command: "ls" },
      at: 1,
      failed: false,
      running: false,
      output: "App.tsx".repeat(400),
    },
  ]);
  const kept = messagesOf(id)[0].calls?.[0].output;
  await flushStore();
  /* Read back what disk holds: the call is there, what it printed is not. Pi
   * hands that text back when the thread is opened again. */
  await loadStore();
  const restored = messagesOf(id)[0].calls?.[0];
  expect(kept).toContain("App.tsx");
  expect(restored?.name).toBe("bash");
  expect(restored?.output).toBeUndefined();
});
