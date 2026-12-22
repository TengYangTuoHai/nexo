/** Focused Android Material 3 model picker probe: a draft with two agents'
 * catalogs, so the test can check cross-agent search and pick-to-close without
 * touching a live daemon. */

import { mount, signal, Text, View } from "nsh";
import { AndroidModelPickerSheet } from "../../src/mobile/android/ModelPickerSheet";
import { noteAvailableModels, type CatalogModel } from "../../src/modelCatalog";
import { availableWorkModes, noteWorkModes } from "../../src/permissions";
import { m3, restoreThemeAppearance } from "../../src/theme";

const PI: CatalogModel[] = [
  { agent: "pi", provider: "pi", id: "pi-fast", name: "Pi Fast", levels: ["low", "high"] },
];

const CLAUDE: CatalogModel[] = [
  { agent: "claude", provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet", levels: ["low", "medium", "high"] },
];

const DSH: CatalogModel[] = [
  { agent: "dsh", provider: "magpie", id: "flash", name: "DeepSeek Flash", levels: ["low", "high", "max"] },
];

noteAvailableModels("pi", { models: PI });
noteAvailableModels("claude", { models: CLAUDE });
noteAvailableModels("dsh", { models: DSH });
noteWorkModes(
  {
    modes: [
      { id: "supervised", name: "Supervised", description: "Ask before commands and edits." },
      { id: "autoAcceptEdits", name: "Auto-accept edits", description: "Auto-approve edits." },
      { id: "fullAccess", name: "Full access", description: "Run without asking." },
    ],
  },
  "pi",
);
void restoreThemeAppearance();

const sheetOpen = signal(true);
const picked = signal<CatalogModel | null>(null);
const selected = signal<CatalogModel | null>(PI[0]);
const level = signal<string | null>("high");
const mode = signal("autoAcceptEdits");

function Probe() {
  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: m3.surface }}>
      {picked() !== null ? (
        <Text testID="picked-model" style={{ color: m3.onSurface }}>
          {picked()?.name ?? ""}
        </Text>
      ) : null}
      <Text testID="picked-mode" style={{ color: m3.onSurface }}>
        {mode()}
      </Text>
      <Text testID="picked-level" style={{ color: m3.onSurface }}>
        {level() ?? "none"}
      </Text>
      {sheetOpen() ? (
        <AndroidModelPickerSheet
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
          workMode={() => mode()}
          workOptions={availableWorkModes()}
          onPickWorkMode={(pickedMode) => mode.set(pickedMode)}
          onRetryWorkModes={() => {}}
          onClose={() => sheetOpen.set(false)}
        />
      ) : null}
    </View>
  );
}

mount(Probe);
