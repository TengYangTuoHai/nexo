/** A draft's model picker over catalogs that differ only in their providers: Pi
 * names two providers, while Claude Code, Codex and the harness name one across
 * every row. The test checks which rows carry a provider label. */
import { mount, signal, Text, View } from "nsh";
import type { ViewRef } from "nsh";
import { ModelPicker, beginModelPicker } from "../../src/modelPicker";
import { noteAvailableModels, type CatalogModel } from "../../src/modelCatalog";

const CLAUDE: CatalogModel[] = [
  { agent: "claude", provider: "claude", id: "sonnet", name: "Sonnet", levels: ["low", "high"] },
  { agent: "claude", provider: "claude", id: "opus", name: "Opus", levels: ["low", "high"] },
];
const CODEX: CatalogModel[] = [
  { agent: "codex", provider: "codex", id: "one", name: "GPT One", levels: [] },
  { agent: "codex", provider: "codex", id: "two", name: "GPT Two", levels: [] },
];
const DSH: CatalogModel[] = [
  { agent: "dsh", provider: "magpie", id: "flash", name: "DeepSeek Flash", levels: ["low", "high"] },
  { agent: "dsh", provider: "magpie", id: "plain", name: "Plain Route", levels: [] },
];
const PI: CatalogModel[] = [
  { agent: "pi", provider: "alpha", id: "a", name: "Pi One", levels: [] },
  { agent: "pi", provider: "beta", id: "b", name: "Pi Two", levels: [] },
];

noteAvailableModels("claude", { models: CLAUDE });
noteAvailableModels("codex", { models: CODEX });
noteAvailableModels("dsh", { models: DSH });
noteAvailableModels("pi", { models: PI });

const chosen = signal<CatalogModel>(CLAUDE[0]);
const level = signal<string | null>(null);
const anchor = signal<ViewRef | null>(null);
beginModelPicker(chosen(), "claude");

function Probe() {
  return (
    <View testID="probe">
      <Text testID="level">{level() ?? "none"}</Text>
      <View style={{ width: 240, height: 40, marginTop: 380, marginLeft: 620 }}>
        <View
          ref={(node) => {
            anchor.set(node);
          }}
          style={{ width: 240, height: 40 }}
        />
      </View>
      <ModelPicker
        anchor={anchor()}
        agent="claude"
        hasThread={false}
        current={chosen()}
        currentLevel={level()}
        onPickModel={(model) => chosen.set(model)}
        onPickLevel={(picked) => level.set(picked)}
        agentPreset={() => null}
        onPickAgentPreset={() => {}}
        workMode={() => "workspace-write"}
        workOptions={[]}
        onPickWorkMode={() => {}}
        onClose={() => {}}
      />
    </View>
  );
}

mount(Probe);
