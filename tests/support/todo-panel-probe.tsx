/** Throwaway probe: the composer's todo dock over a faux input card, with the
 * empty-list case beside it so the hidden state is exercised too. */
import { mount, View } from "nsh";
import { applyEvent } from "../../src/daemonProjection";
import { palette } from "../../src/theme";
import type { TodoItem } from "../../src/protocol";
import { setActiveThread } from "../../src/threads";
import { TodoPanel } from "../../src/todoPanel";

const TODOS: TodoItem[] = [
  { content: "Read the parser", status: "completed" },
  { content: "Patch the fold", status: "in_progress" },
  { content: "Run the tests", status: "pending" },
  { content: "Update the docs and changelog with the new event coverage", status: "pending" },
];

const THREAD = "todo-probe";
setActiveThread(THREAD);
applyEvent({
  seq: 1,
  epoch: null,
  epochSeq: null,
  threadId: THREAD,
  atMs: 1_700_000_000_000,
  commandId: null,
  body: {
    kind: "todoReplace",
    todos: { threadId: THREAD, items: TODOS, throughSeq: 1 },
  },
});

function Probe() {
  return (
    <View
      testID="probe"
      style={{ width: 720, padding: 24, gap: 8, backgroundColor: palette.background }}
    >
      <TodoPanel />
      <TodoPanel todos={() => []} />
      <View
        testID="probe-composer-card"
        style={{
          height: 92,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: palette.border,
          backgroundColor: palette.card,
        }}
      />
    </View>
  );
}

mount(Probe);
