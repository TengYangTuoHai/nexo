/** Reads the hidden-model list once and shows what the pickers would offer, with
 * the switches the Settings drawer presses: one row, the whole list, and invert. */
import { mount, signal, Text, View } from "nsh";
import {
  hiddenModels,
  hiddenModelKey,
  invertModelsHidden,
  readStoredModelVisibility,
  setModelHidden,
  setModelsHidden,
  visibleModels,
} from "../../src/modelVisibility";

const CATALOG = [
  { agent: "pi" as const, provider: "openai", id: "gpt-5", name: "GPT-5", levels: null },
  { agent: "pi" as const, provider: "anthropic", id: "claude-4", name: "Claude 4", levels: null },
  { agent: "dsh" as const, provider: "openai", id: "gpt-5", name: "GPT-5", levels: null },
];

function Probe() {
  const ready = signal(false);
  void readStoredModelVisibility().then(() => ready.set(true));
  const summary = () =>
    `${hiddenModels().map(hiddenModelKey).join(",") || "none"}|${
      visibleModels(CATALOG).map((model) => `${model.agent}/${model.provider}/${model.id}`).join(",") || "none"
    }`;
  return (
    <View testID="probe">
      <If when={ready()}>
        <Text testID="summary">{summary()}</Text>
      </If>
      <View testID="hide-pi-gpt5" role="button" accessibilityLabel="hide pi gpt5" onPress={() => setModelHidden(CATALOG[0], true)}>
        <Text>hide pi gpt5</Text>
      </View>
      <View testID="show-pi-gpt5" role="button" accessibilityLabel="show pi gpt5" onPress={() => setModelHidden(CATALOG[0], false)}>
        <Text>show pi gpt5</Text>
      </View>
      <View testID="hide-all" role="button" accessibilityLabel="hide all" onPress={() => setModelsHidden(CATALOG, true)}>
        <Text>hide all</Text>
      </View>
      <View testID="show-all" role="button" accessibilityLabel="show all" onPress={() => setModelsHidden(CATALOG, false)}>
        <Text>show all</Text>
      </View>
      <View testID="invert" role="button" accessibilityLabel="invert" onPress={() => invertModelsHidden(CATALOG)}>
        <Text>invert</Text>
      </View>
    </View>
  );
}

mount(Probe);
