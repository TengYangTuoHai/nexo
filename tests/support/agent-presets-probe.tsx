/** The work-mode control and its roster, on their own: the picker's footer and the
 * sheet it opens, without a daemon or a host. The host's shape is the fixture, so
 * the fold is what the test checks; the picker's wiring to it is covered by the
 * real window in `tests/draft-thread-ui.test.tsx`. */
import { mount, signal, Text, View } from "nsh";
import type { ViewRef } from "nsh";
import {
  AgentPresetControl,
  AgentPresetsPopover,
  agentPresetsMenu,
  closeAgentPresetsMenu,
  presetLabel,
  type AgentPresetChoice,
} from "../../src/agentPresets";

const OPTIONS = [
  { id: "standard", name: "standard", description: null, isDefault: true, broken: null },
  { id: "ptc", name: "ptc", description: "Tools as run_code programs", isDefault: false, broken: null },
  { id: "minimal", name: "minimal", description: null, isDefault: false, broken: null },
  { id: "broken-one", name: "Broken", description: "A composition the host cannot build", isDefault: false, broken: "no runtime" },
];

function Probe() {
  const choice = signal<AgentPresetChoice | null>({ current: "standard", options: OPTIONS, editable: true });
  const picked = signal("");
  const trigger = signal<ViewRef | null>(null);
  return <View>
    <Text testID="picked">{picked()}</Text>
    <View testID="anchor" style={{ width: 200, height: 40, marginTop: 200 }}>
      <AgentPresetControl choice={() => choice()} anchor={(node) => trigger.set(node)} />
    </View>
    <If when={agentPresetsMenu() === "picker"}>
      <AgentPresetsPopover
        anchor={trigger()}
        choice={() => choice()}
        onPick={(preset) => {
          picked.set(preset);
          const current = choice();
          if (current !== null) choice.set({ ...current, current: preset });
        }}
        onClose={closeAgentPresetsMenu}
      />
    </If>
  </View>;
}

mount(Probe);

export const ids = OPTIONS.map((option) => option.id);
export const ptcLabel = presetLabel("ptc");
