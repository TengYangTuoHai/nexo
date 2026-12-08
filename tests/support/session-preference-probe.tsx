/** A window whose only job is to read the stored session preference once and say
 * what it read: `session-preference.test.tsx` seeds the storage and checks the
 * answer, so the read that a launch makes is covered without a daemon.
 *
 * It asks for two machines, because a model is what one machine's agent was
 * configured with: the one the window runs on, and a saved one. */
import { mount, signal, Text, View } from "nsh";
import {
  preferredAgent,
  preferredModel,
  preferredThinkingLevel,
  preferredWorkMode,
  readStoredPreference,
} from "../../src/sessionPreference";
import type { AgentKind } from "../../src/protocol";

/** The machine a window launches on, and a saved machine it also controls. */
const THIS_MACHINE = "local";
const OTHER_MACHINE = "server-a";

const AGENTS: AgentKind[] = ["pi", "dsh", "codex", "claude", "omp", "ei"];

/** One machine's pick, as the probe reports it. */
function pick(environment: string): string {
  const model = preferredModel(environment);
  const modelText = model === null ? "none" : `${model.provider}/${model.id}/${model.name}`;
  return `${modelText}|${preferredThinkingLevel(environment) ?? "none"}`;
}

function Probe() {
  const shown = signal("reading");
  void readStoredPreference(THIS_MACHINE).then(() => {
    const modes = AGENTS.map((agent) => `${agent}:${preferredWorkMode(agent) ?? "none"}`).join(",");
    /* The agent a new thread runs is the agent of that machine's model, or the
     * window's own choice where the machine has none. */
    const agents = `${preferredAgent(THIS_MACHINE)}/${preferredAgent(OTHER_MACHINE)}`;
    shown.set(`${pick(THIS_MACHINE)}|${pick(OTHER_MACHINE)}|${agents}|${modes}`);
  });
  return (
    <View testID="probe">
      <Text testID="preferred">{shown()}</Text>
    </View>
  );
}

mount(Probe);
