/** Throwaway probe: exercises both the transcript's SubagentCard (running,
 * completed, failed, nested tool calls, steps, prompt, output) and the
 * composer's SubagentDock capsule + expandable inspector in light and dark. */
import { mount, signal, Text, View } from "nsh";
import { palette } from "../../src/theme";
import { SubagentDock } from "../../src/subagentDock";
import { StepProcessGroup } from "../../src/transcriptProcess";
import { transcriptJumpRequest } from "../../src/transcriptState";
import type { ChatMessage, ToolCallRow } from "../../src/threads";
import { collectThreadSubagents, transcriptRows } from "../../src/timeline";
import type { ProcessRow } from "../../src/timeline";

const NOW = Date.now();

const RUNNING_SUBAGENT: ToolCallRow = {
  id: "sub-running",
  name: "Task",
  args: {
    description: "Codebase Researcher",
    subagent_type: "research",
    prompt: "Audit all 7 agent translators and verify canonical subagent details merging.",
  },
  at: NOW - 14_000,
  failed: false,
  running: false, // Background launch already returned while child keeps working
  details: {
    subagent: {
      id: "conv-research-1",
      role: "Codebase Researcher",
      kind: "research",
      model: "claude-sonnet-4",
      effort: "medium",
      status: "running",
      background: true,
      prompt: "Audit all 7 agent translators and verify canonical subagent details merging.",
      activity: "Reading crates/nexo-core/src/agy/subagents.rs",
    },
    subCalls: [
      {
        id: "sub-running:grep",
        parentId: "sub-running",
        name: "grep_search",
        arguments: { query: "subagent_status_changed" },
        state: "done",
        output: "crates/nexo-core/src/ei.rs:342: \"subagent_status_changed\" => {",
        startedAtMs: NOW - 12_000,
        endedAtMs: NOW - 10_500,
      },
      {
        id: "sub-running:read",
        parentId: "sub-running",
        name: "read_file",
        arguments: { path: "crates/nexo-core/src/agy/subagents.rs" },
        state: "running",
        startedAtMs: NOW - 4_000,
      },
    ],
  },
};

const DONE_SUBAGENT: ToolCallRow = {
  id: "sub-done",
  name: "spawn_agent",
  args: {
    description: "Test Runner",
    prompt: "Run unit tests for every translator.",
  },
  at: NOW - 48_000,
  endedAtMs: NOW - 35_000,
  failed: false,
  running: false,
  output: "All 334 unit tests passed with zero warnings.",
  details: {
    subagent: {
      id: "agent-test-2",
      role: "Test Runner",
      kind: "codex",
      model: "gpt-5.4",
      status: "completed",
      prompt: "Run unit tests for every translator.",
      steps: [
        { kind: "text", text: "Executed cargo test across all 7 translator modules." },
        { kind: "call", name: "Bash", text: "cargo test -p nexo-core --lib" },
      ],
    },
  },
};

const MESSAGES: ChatMessage[] = [
  {
    id: "m-1",
    role: "assistant",
    text: "",
    at: NOW - 50_000,
    calls: [RUNNING_SUBAGENT, DONE_SUBAGENT],
  },
];

const PROCESS = transcriptRows(MESSAGES, null, true)
  .find((row): row is ProcessRow => row.kind === "process")!;

const SUBAGENTS = collectThreadSubagents(MESSAGES, null);
const settledOnly = signal(false);

function Probe() {
  const dockCalls = () => (settledOnly() ? SUBAGENTS.filter((call) => call.id === "sub-done") : SUBAGENTS);
  return (
    <View
      testID="probe"
      style={{
        width: 780,
        minHeight: 740,
        padding: 24,
        gap: 12,
        justifyContent: "space-between",
        backgroundColor: palette.background,
      }}
    >
      <View style={{ gap: 8 }}>
        <StepProcessGroup row={() => PROCESS} />
        <Text testID="probe-jump-target" style={{ color: palette.mutedForeground, fontSize: 11 }}>
          {`jump:${transcriptJumpRequest()?.callId ?? "none"}`}
        </Text>
      </View>
      <View style={{ gap: 0 }}>
        <SubagentDock calls={dockCalls} />
        <View
          testID="probe-composer-card"
          style={{
            height: 76,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: palette.border,
            backgroundColor: palette.card,
          }}
        />
      </View>
    </View>
  );
}

mount(Probe);
