/** A running and a finished step-process group on their own, so an opened
 * body's first position can be measured and screenshotted without a daemon,
 * a thread, or a model reply. The thoughts are long enough to outgrow the
 * 400pt body, so the body has a live end to rest at. */
import { mount, View } from "nsh";
import { palette } from "../../src/theme";
import { StepProcessGroup } from "../../src/transcriptProcess";
import type { ProcessRow } from "../../src/timeline";

const THOUGHT = Array.from(
  { length: 24 },
  (_, index) => `Step ${index + 1}: read the next part of the workspace before answering.`,
);

function group(id: string, running: boolean): ProcessRow {
  return {
    kind: "process",
    id,
    turnId: id,
    at: null,
    items: THOUGHT.map((text, index) => ({ kind: "thought" as const, id: `${id}-t${index}`, at: null, text })),
    running,
    openTurn: false,
    activity: "thinking",
    detail: "",
    counts: [],
    seat: "fold",
    startedAt: null,
    endedAt: null,
  };
}

function Probe() {
  return (
    <View testID="probe" style={{ width: 640, padding: 24, backgroundColor: palette.background, gap: 12 }}>
      <StepProcessGroup row={() => group("run", true)} />
      <StepProcessGroup row={() => group("done", false)} />
    </View>
  );
}

mount(Probe);
