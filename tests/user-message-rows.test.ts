import { expect, test } from "nsh/test";
import type { ChatMessage } from "../src/threads";
import { showsSteerMarker, userMessageRows } from "../src/timeline";

function message(id: string, role: ChatMessage["role"], text: string, intent?: ChatMessage["intent"]): ChatMessage {
  return { id, role, text, at: 1, ...(intent === undefined ? {} : { intent }) };
}

test("consecutive user messages group and assistant messages break the group", () => {
  const rows = userMessageRows([
    message("u1", "user", "one"),
    message("u2", "user", "two", "steer"),
    message("a1", "assistant", "reply"),
    message("u3", "user", "three"),
  ]);

  expect(rows.map((row) => ({
    id: row.id,
    groupedWithPrevious: row.groupedWithPrevious,
    groupedWithNext: row.groupedWithNext,
    continuesSteer: row.continuesSteer,
  }))).toEqual([
    { id: "u1", groupedWithPrevious: false, groupedWithNext: true, continuesSteer: false },
    { id: "u2", groupedWithPrevious: true, groupedWithNext: false, continuesSteer: false },
    { id: "u3", groupedWithPrevious: false, groupedWithNext: false, continuesSteer: false },
  ]);
  expect(showsSteerMarker(rows[1])).toBe(true);
});

test("pending steers follow the stored rows and mark the first of a run", () => {
  const rows = userMessageRows(
    [message("u1", "user", "one")],
    [{ id: "q1", text: "steer one", files: [] }, { id: "q2", text: "steer two", files: [] }],
  );

  expect(rows.map((row) => ({
    id: row.id,
    pending: row.pending,
    groupedWithPrevious: row.groupedWithPrevious,
    groupedWithNext: row.groupedWithNext,
    continuesSteer: row.continuesSteer,
    marker: showsSteerMarker(row),
  }))).toEqual([
    { id: "u1", pending: undefined, groupedWithPrevious: false, groupedWithNext: false, continuesSteer: false, marker: false },
    { id: "pending:q1", pending: true, groupedWithPrevious: true, groupedWithNext: true, continuesSteer: false, marker: true },
    { id: "pending:q2", pending: true, groupedWithPrevious: true, groupedWithNext: false, continuesSteer: true, marker: false },
  ]);
});

test("a local submission echo follows pending steers and continues their mark", () => {
  const rows = userMessageRows(
    [],
    [{ id: "q1", text: "steer one", files: [] }],
    { id: "local-submission", text: "steer two", images: [], files: [], at: 5, intent: "steer" },
  );

  expect(rows.map((row) => ({
    id: row.id,
    pending: row.pending,
    echo: row.echo,
    continuesSteer: row.continuesSteer,
    marker: showsSteerMarker(row),
  }))).toEqual([
    { id: "pending:q1", pending: true, echo: undefined, continuesSteer: false, marker: true },
    { id: "local-submission", pending: true, echo: true, continuesSteer: true, marker: false },
  ]);
});
