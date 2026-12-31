import { expect, test } from "nsh/test";
import type { ChatMessage } from "../src/threads";
import {
  callRow,
  collectThreadSubagents,
  isSubagentRunning,
  processGroupTitle,
  toolVariant,
  transcriptRows,
} from "../src/timeline";
import type { ProcessRow } from "../src/timeline";

test("toolVariant recognizes subagent tools across all seven agents", () => {
  expect(toolVariant("Task")).toBe("subagent");
  expect(toolVariant("Agent")).toBe("subagent");
  expect(toolVariant("invoke_subagent")).toBe("subagent");
  expect(toolVariant("subagent")).toBe("subagent");
  expect(toolVariant("spawn_agent")).toBe("subagent");
  expect(toolVariant("delegate_task")).toBe("subagent");
  expect(toolVariant("custom_tool", { subagent_type: "Explore", prompt: "Inspect" })).toBe("subagent");
  expect(toolVariant("review_workflow", null, { subagent: { role: "Audit", status: "running" } })).toBe("subagent");
  expect(toolVariant("bash", { command: "ls" })).toBe("bash");
});

test("background subagents stay running after their spawn call completes", () => {
  const runningBg = callRow({
    id: "spawn-1",
    name: "spawn_agent",
    args: { task: "Check build" },
    failed: false,
    running: false,
    at: 1000,
    endedAtMs: 1100,
    details: {
      subagent: {
        id: "agent-1",
        role: "Build checker",
        kind: "subagent",
        model: "deepseek-chat",
        status: "running",
        background: true,
        activity: "Running cargo test",
      },
    },
  });
  expect(runningBg.variant).toBe("subagent");
  expect(runningBg.label).toBe("Build checker");
  expect(runningBg.subagentMeta?.background).toBe(true);
  expect(runningBg.subagentMeta?.model).toBe("deepseek-chat");
  expect(runningBg.subagentMeta?.activity).toBe("Running cargo test");
  expect(isSubagentRunning(runningBg)).toBe(true);

  const settled = callRow({
    id: "spawn-1",
    name: "spawn_agent",
    args: { task: "Check build" },
    failed: false,
    running: false,
    at: 1000,
    endedAtMs: 5000,
    details: {
      subagent: {
        id: "agent-1",
        role: "Build checker",
        status: "completed",
      },
    },
  });
  expect(isSubagentRunning(settled)).toBe(false);
  expect(settled.subagentMeta?.status).toBe("completed");
  expect(settled.startedAtMs).toBe(1000);
  expect(settled.endedAtMs).toBe(5000);
});

test("collectThreadSubagents merges stored messages and live draft without duplicates", () => {
  const stored: ChatMessage[] = [
    {
      id: "m-1",
      role: "assistant",
      text: "",
      at: 100,
      calls: [
        {
          id: "c-bash",
          name: "bash",
          args: { command: "ls" },
          at: 100,
          failed: false,
          running: false,
        },
        {
          id: "c-sub-1",
          name: "Task",
          args: { description: "First worker" },
          at: 110,
          failed: false,
          running: true,
          details: { subagent: { role: "First worker", status: "running" } },
        },
      ],
    },
  ];
  const live = {
    id: "m-live",
    text: "",
    thoughts: [],
    calls: [
      {
        id: "c-sub-1",
        name: "Task",
        args: { description: "First worker" },
        at: 110,
        failed: false,
        running: false,
        details: { subagent: { role: "First worker", status: "completed" } },
      },
      {
        id: "c-sub-2",
        name: "Agent",
        args: { description: "Second worker" },
        at: 200,
        failed: false,
        running: true,
        details: { subagent: { role: "Second worker", status: "running" } },
      },
    ],
  };

  const found = collectThreadSubagents(stored, live);
  expect(found.map((call) => call.id)).toEqual(["c-sub-1", "c-sub-2"]);
  expect(isSubagentRunning(found[0]!)).toBe(false);
  expect(isSubagentRunning(found[1]!)).toBe(true);
});

test("subagent inner subcalls do not inflate the parent process group counts", () => {
  const messages: ChatMessage[] = [
    {
      id: "m-1",
      role: "assistant",
      text: "Done.",
      at: 1000,
      parts: [
        {
          kind: "call",
          call: {
            id: "task-1",
            name: "Task",
            args: { description: "Explore repo" },
            at: 1000,
            failed: false,
            running: false,
            details: {
              subagent: { role: "Explore repo", status: "completed" },
              subCalls: [
                { id: "inner-1", parentId: "task-1", name: "read", arguments: { path: "a.ts" }, state: "done" },
                { id: "inner-2", parentId: "task-1", name: "grep", arguments: { pattern: "x" }, state: "done" },
              ],
            },
          },
        },
        { kind: "text", text: "Done." },
      ],
    },
  ];
  const process = transcriptRows(messages, null, false)
    .find((row): row is ProcessRow => row.kind === "process")!;
  expect(process.counts).toEqual([{ kind: "subagent", count: 1 }]);
  expect(processGroupTitle(process)).toBe("Ran 1 subagent");
});
