/** A window whose only job is to read the stored session preference once and say
 * what it read: `session-preference.test.tsx` seeds the storage and checks the
 * answer, so the read that a launch makes is covered without a daemon. */
import { mount, signal, Text, View } from "nsh";
import {
  preferredModel,
  preferredThinkingLevel,
  preferredWorkMode,
  readStoredPreference,
} from "../../src/sessionPreference";
import type { AgentKind } from "../../src/protocol";

const AGENTS: AgentKind[] = ["pi", "dsh", "codex", "claude", "omp"];

function Probe() {
  const shown = signal("reading");
  void readStoredPreference().then(() => {
    const model = preferredModel();
    const modelText = model === null ? "none" : `${model.provider}/${model.id}/${model.name}`;
    const modes = AGENTS.map((agent) => `${agent}:${preferredWorkMode(agent) ?? "none"}`).join(",");
    shown.set(`${modelText}|${preferredThinkingLevel() ?? "none"}|${modes}`);
  });
  return (
    <View testID="probe">
      <Text testID="preferred">{shown()}</Text>
    </View>
  );
}

mount(Probe);
