import { expect, test } from "nsh/test";
import type { ChatMessage, ToolCallRow } from "../src/threads";
import {
  processGroupTitle,
  processTitle,
  tokenRateLabel,
  transcriptRows,
  visibleTranscriptRows,
} from "../src/timeline";
import type { ProcessRow } from "../src/timeline";

function user(id: string, text: string, at: number | null = null): ChatMessage {
  return { id, role: "user", text, at };
}

function assistant(id: string, text: string, at: number | null = null): ChatMessage {
  return { id, role: "assistant", text, at };
}

function call(name: string, args: Record<string, unknown> | null = null, running = false): ToolCallRow {
  return {
    id: `${name}-${JSON.stringify(args ?? {})}`,
    name,
    args,
    at: null,
    failed: false,
    running,
  };
}

function groups(rows: ReturnType<typeof transcriptRows>): ProcessRow[] {
  return rows.filter((row): row is ProcessRow => row.kind === "process");
}

test("assistant prose stands outside a step group, and a closed turn folds it", () => {
  const rows = transcriptRows(
    [
      user("u1", "List the files.", 1_000),
      {
        ...assistant("a1", "Two files.", 4_000),
        thoughts: ["First the tests."],
        calls: [call("bash", { command: "ls" })],
      },
    ],
    null,
    false,
  );

  expect(rows.map((row) => row.kind)).toEqual(["user", "turnFold", "process", "assistant", "process"]);
  expect(rows.find((row) => row.kind === "turnFold")).toMatchObject({
    id: "turn:u1",
    durationMs: 3_000,
  });
  expect(groups(rows).map((row) => row.items.map((item) => item.kind))).toEqual([
    ["thought"],
    ["call"],
  ]);
  expect(visibleTranscriptRows(rows, []).some((row) => row.kind === "process")).toBe(false);
  expect(visibleTranscriptRows(rows, ["turn:u1"]).some((row) => row.kind === "process")).toBe(true);
});

test("a running turn keeps its live group visible and titles the running call", () => {
  const rows = transcriptRows(
    [user("u1", "go", 1)],
    {
      id: "live",
      text: "",
      thoughts: ["Plan: read first."],
      calls: [call("bash", { command: "ls -la" }, true)],
    },
    true,
  );

  expect(rows.some((row) => row.kind === "turnFold")).toBe(false);
  expect(visibleTranscriptRows(rows, []).some((row) => row.kind === "process")).toBe(true);
  expect(groups(rows)[0]).toMatchObject({
    running: true,
    openTurn: true,
    activity: "commands",
    detail: "ls -la",
  });
});

test("process titles count tool kinds; the closing reply carries the measured rate", () => {
  expect(processTitle([{ kind: "commands", count: 2 }])).toBe("Ran 2 commands");
  expect(processTitle([{ kind: "commands", count: 2 }, { kind: "read", count: 1 }])).toBe(
    "Ran 2 commands and read 1 file",
  );
  expect(processGroupTitle({
    kind: "process",
    id: "p",
    turnId: "u1",
    at: 1,
    items: [{ kind: "thought", id: "t", at: 1, text: "Check the tests first.\nThen the layout." }],
    running: false,
    openTurn: false,
    activity: "thinking",
    detail: "",
    counts: [],
    seat: "fold",
    startedAt: 1,
    endedAt: 1,
  })).toBe("Check the tests first.");
  expect(tokenRateLabel(100, 10_000)).toBe("10 tok/s");
  expect(tokenRateLabel(25, 10_000)).toBe("2.5 tok/s");
  expect(tokenRateLabel(0, 10_000)).toBeNull();
});
