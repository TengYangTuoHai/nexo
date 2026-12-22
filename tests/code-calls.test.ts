import { expect, test } from "nsh/test";
import type { ChatMessage, ToolCallRow } from "../src/threads";
import { callRow, toolVariant, transcriptRows } from "../src/timeline";
import type { ProcessRow } from "../src/timeline";

const SOURCE = "const files = await tools.bash({ command: 'ls' });\nreturn files;";

function runCode(overrides: Partial<ToolCallRow> = {}): ToolCallRow {
  return {
    id: "run-1",
    name: "run_code",
    args: {
      code: SOURCE,
      description: "Execute a program in `TypeScript` that lists files",
    },
    at: 1,
    failed: false,
    running: false,
    details: {
      subCalls: [
        {
          id: "run-1:ptc:1",
          parentId: "run-1",
          name: "bash",
          arguments: { command: "ls" },
          state: "done",
          output: "a.txt",
          startedAtMs: 2,
          endedAtMs: 3,
        },
        {
          id: "run-1:ptc:2",
          parentId: "run-1",
          name: "read",
          arguments: { file_path: "/repo/a.txt" },
          state: "done",
          output: "hello",
          startedAtMs: 3,
          endedAtMs: 4,
        },
        {
          id: "run-1:ptc:3",
          parentId: "run-1:ptc:2",
          name: "grep",
          arguments: { pattern: "hello" },
          state: "running",
          startedAtMs: 4,
        },
      ],
    },
    ...overrides,
  };
}

test("a run_code call is a code row whose body is its program", () => {
  expect(toolVariant("run_code")).toBe("code");
  expect(toolVariant("cua_run_code")).toBe("code");
  const row = callRow(runCode());
  expect(row.variant).toBe("code");
  expect(row.code).toBe(SOURCE);
  expect(row.input).toBe(SOURCE);
  expect(row.language).toBe("TypeScript");
  expect(row.label).toBe("Execute a program in `TypeScript` that lists files");
});

test("a program's sub-calls nest under it in dispatch order", () => {
  const row = callRow(runCode());
  const calls = row.subcalls ?? [];
  expect(calls.map((call) => call.variant)).toEqual(["bash", "read"]);
  expect(calls[0]?.label).toBe("ls");
  expect(calls[1]?.path).toBe("/repo/a.txt");
  // A nested program keeps its own child under it rather than flattening.
  expect(calls[1]?.subcalls?.map((call) => call.name)).toEqual(["grep"]);
  expect(calls[1]?.subcalls?.[0]?.running).toBe(true);
});

test("a program and what it ran both count in the process title", () => {
  const message: ChatMessage = {
    id: "a-1",
    role: "assistant",
    text: "",
    at: 1,
    calls: [runCode()],
  };
  const rows = transcriptRows([message], null, false);
  const group = rows.find((row): row is ProcessRow => row.kind === "process");
  expect(group?.counts).toEqual([
    { kind: "code", count: 1 },
    { kind: "commands", count: 1 },
    { kind: "read", count: 1 },
    { kind: "search", count: 1 },
  ]);
});
