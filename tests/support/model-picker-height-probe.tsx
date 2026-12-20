/** A draft's model picker over catalogs of different lengths: many models on
 * Antigravity (matching the screenshot where the rail is taller than the old
 * 256pt list ceiling), two models on Claude Code, and an empty rail. The test
 * checks that the picker keeps one height and the model list fills its column
 * down to the bottom edge. */
import { mount, signal, View } from "nsh";
import type { ViewRef } from "nsh";
import { ModelPicker, beginModelPicker } from "../../src/modelPicker";
import { noteAvailableModels, type CatalogModel } from "../../src/modelCatalog";
import { palette, restoreThemeAppearance } from "../../src/theme";

const AGY: CatalogModel[] = [
  { agent: "agy", provider: "google", id: "gemini-alpha", name: "Gemini Alpha", levels: ["low", "medium", "high", "xhigh"] },
  { agent: "agy", provider: "google", id: "gemini-neon", name: "Gemini Neon", levels: ["low", "medium", "high", "xhigh"] },
  { agent: "agy", provider: "google", id: "gemini-carbon", name: "Gemini Carbon", levels: ["low", "medium", "high", "xhigh"] },
  { agent: "agy", provider: "google", id: "gemini-helium", name: "Gemini Helium", levels: ["low", "medium", "high", "xhigh"] },
  { agent: "agy", provider: "google", id: "gemini-hydrogen", name: "Gemini Hydrogen", levels: ["low", "medium", "high", "xhigh"] },
  { agent: "agy", provider: "google", id: "orch-neon", name: "Orchestrator (Neon)", levels: ["low", "medium", "high"] },
  { agent: "agy", provider: "google", id: "orch-carbon", name: "Orchestrator (Carbon)", levels: ["low", "medium", "high"] },
  { agent: "agy", provider: "google", id: "claude-opus", name: "Claude Opus 5.5", levels: ["low", "high"] },
  { agent: "agy", provider: "google", id: "claude-sonnet", name: "Claude Sonnet 5.5", levels: ["low", "high"] },
  { agent: "agy", provider: "google", id: "gemini-extra-1", name: "Gemini Extra 1", levels: ["low", "high"] },
  { agent: "agy", provider: "google", id: "gemini-extra-2", name: "Gemini Extra 2", levels: ["low", "high"] },
  { agent: "agy", provider: "google", id: "gemini-extra-3", name: "Gemini Extra 3", levels: ["low", "high"] },
];

const CLAUDE: CatalogModel[] = [
  { agent: "claude", provider: "claude", id: "sonnet", name: "Sonnet", levels: ["low", "high"] },
  { agent: "claude", provider: "claude", id: "opus", name: "Opus", levels: ["low", "high"] },
];

noteAvailableModels("agy", { models: AGY });
noteAvailableModels("claude", { models: CLAUDE });

const chosen = signal<CatalogModel>(AGY[3]);
const level = signal<string | null>("high");
const anchor = signal<ViewRef | null>(null);
void restoreThemeAppearance();
beginModelPicker(chosen(), "agy");

function Probe() {
  return (
    <View testID="probe" style={{ flex: 1, backgroundColor: palette.background }}>
      <View style={{ width: 240, height: 40, marginTop: 460, marginLeft: 560 }}>
        <View
          ref={(node) => {
            anchor.set(node);
          }}
          style={{ width: 240, height: 40 }}
        />
      </View>
      <ModelPicker
        anchor={anchor()}
        agent="agy"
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
