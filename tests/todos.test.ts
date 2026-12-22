import { expect, test } from "nsh/test";
import { applyEvent, projectedTodos } from "../src/daemonProjection";
import type { ThreadEvent, TodoItem } from "../src/protocol";

test("a todoReplace event replaces the thread's projected todo list", () => {
  const threadId = "todo-thread";
  const items: TodoItem[] = [
    { content: "Read the parser", status: "completed" },
    { content: "Patch the fold", status: "in_progress" },
    { content: "Run the tests", status: "pending" },
  ];
  const event: ThreadEvent = {
    seq: 1,
    epoch: null,
    epochSeq: null,
    threadId,
    atMs: 1_700_000_000_000,
    commandId: null,
    body: {
      kind: "todoReplace",
      todos: { threadId, items, throughSeq: 1 },
    },
  };
  applyEvent(event);
  expect(projectedTodos(threadId)).toEqual(items);

  applyEvent({
    ...event,
    seq: 2,
    body: { kind: "todoReplace", todos: { threadId, items: [items[2]!], throughSeq: 2 } },
  });
  expect(projectedTodos(threadId)).toEqual([items[2]]);
});
