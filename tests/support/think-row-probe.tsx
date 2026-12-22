/** Throwaway probe: the transcript's Think row on its own, still being written,
 * so an opened body's scroll position can be measured and screenshotted without
 * a daemon, a thread, or a model reply. */
import { mount, signal, Text, View } from "nsh";
import { ThinkRow } from "../../src/transcriptProcess";

/** A thought longer than the 384pt body: sixty lines at this width outgrow it. */
const THOUGHT = Array.from(
  { length: 60 },
  (_, index) => `Step ${index + 1}: read the next part of the workspace before answering.`,
);

function Probe() {
  const written = signal(40);
  return (
    <View testID="probe" style={{ width: 640, padding: 24, backgroundColor: "#000000", gap: 12 }}>
      <ThinkRow
        row={() => ({ kind: "thought", id: "probe", at: null, text: THOUGHT.slice(0, written()).join("\n\n") })}
        running={true}
      />
      <ThinkRow
        row={() => ({ kind: "thought", id: "done", at: null, text: THOUGHT.slice(0, 40).join("\n\n") })}
        running={false}
      />
      <Text
        testID="probe-more"
        onPress={() => written.set(written() + 8)}
        style={{ color: "#888888", fontSize: 12, cursor: "pointer" }}
      >
        write more
      </Text>
    </View>
  );
}

mount(Probe);
