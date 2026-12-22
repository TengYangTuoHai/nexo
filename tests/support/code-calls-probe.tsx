/** Throwaway probe: one PTC program's process chain, with the sub-calls it
 * dispatched, so the code card can be checked and screenshotted without a
 * daemon, a thread, or an agent. */
import { mount, View } from "nsh";
import { palette } from "../../src/theme";
import { StepProcessGroup } from "../../src/transcriptProcess";
import type { ChatMessage, ToolCallRow } from "../../src/threads";
import { transcriptRows } from "../../src/timeline";
import type { ProcessRow } from "../../src/timeline";

const SOURCE = [
  "const listing = await tools.bash({ command: 'ls -1' });",
  "const notes = await tools.read({ file_path: '/work/notes.md' });",
  "return { listing, notes };",
].join("\n");

const ROOT: ToolCallRow = {
  id: "run-1",
  name: "run_code",
  args: {
    code: SOURCE,
    description: "Execute a program in `TypeScript` that lists the workspace and reads its notes",
  },
  at: 2,
  failed: false,
  running: false,
  output: "Listed 2 files and read notes.md.",
  details: {
    subCalls: [
      {
        id: "sub-bash",
        parentId: "run-1",
        name: "bash",
        arguments: { command: "ls -1" },
        state: "done",
        output: "README.md\nnotes.md\n",
        startedAtMs: 3,
        endedAtMs: 4,
      },
      {
        id: "sub-read",
        parentId: "run-1",
        name: "read",
        arguments: { file_path: "/work/notes.md" },
        state: "done",
        output: "# Notes\nThe build runs with make test.",
        startedAtMs: 4,
        endedAtMs: 5,
      },
    ],
  },
};

const MESSAGE: ChatMessage = {
  id: "a-1",
  role: "assistant",
  text: "",
  at: 2,
  calls: [ROOT],
};

const PROCESS = transcriptRows([MESSAGE], null, false)
  .find((row): row is ProcessRow => row.kind === "process")!;

function Probe() {
  return (
    <View
      testID="probe"
      style={{ width: 720, padding: 24, backgroundColor: palette.background }}
    >
      <StepProcessGroup row={() => PROCESS} />
    </View>
  );
}

mount(Probe);
