/** Focused iOS model picker probe: a draft on Pi with a DSH route available in
 * the same sheet, so thinking levels can be checked before a model is chosen. */

import { mount, signal, Text, View } from "nsh";
import { IosModelPickerSheet } from "../../src/mobile/ios/ModelPickerSheet";
import { noteAvailableModels, type CatalogModel } from "../../src/modelCatalog";
import { availableWorkModes, noteWorkModes } from "../../src/permissions";
import { restoreThemeAppearance } from "../../src/theme";

const PI: CatalogModel[] = [
  { agent: "pi", provider: "pi", id: "pi-fast", name: "Pi Fast", levels: ["low", "high"] },
];
const DSH: CatalogModel[] = [
  { agent: "dsh", provider: "magpie", id: "flash", name: "DeepSeek Flash", levels: ["low", "high", "max"] },
];

noteAvailableModels("pi", { models: PI });
noteAvailableModels("dsh", { models: DSH });
noteWorkModes({ modes: [] }, "pi");
void restoreThemeAppearance();

const picked = signal<CatalogModel | null>(null);
const selected = signal<CatalogModel>(PI[0]!);
const level = signal<string | null>("high");

function Probe() {
  return (
    <View style={{ flex: 1 }}>
      {picked() !== null ? <Text testID="picked-model">{picked()!.name}</Text> : null}
      <Text testID="picked-level">{level() ?? "none"}</Text>
      <IosModelPickerSheet
        agent="pi"
        hasThread={false}
        current={selected()}
        currentLevel={level()}
        onPickModel={(model) => {
          picked.set(model);
          selected.set(model);
        }}
        onPickLevel={(pickedLevel) => level.set(pickedLevel)}
        agentPreset={() => null}
        onPickAgentPreset={() => {}}
        workMode={() => "workspace-write"}
        workOptions={availableWorkModes()}
        onPickWorkMode={() => {}}
        onClose={() => {}}
      />
    </View>
  );
}

mount(Probe);
