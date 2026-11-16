/** A draft's model picker on its own: the catalog fixture names each harness
 * route's efforts, so the thinking column's draft branch is what the test checks.
 * A Pi row names none — Pi answers per session — which is the case the note is
 * still for. */
import { mount, signal, Text, View } from "nsh";
import type { ViewRef } from "nsh";
import { ModelPicker, beginModelPicker } from "../src/modelPicker";
import { noteAvailableModels, type CatalogModel } from "../src/modelCatalog";

const ROUTES: CatalogModel[] = [
  { agent: "dsh", provider: "magpie", id: "flash", name: "DeepSeek Flash", levels: ["low", "high", "max"] },
  { agent: "dsh", provider: "magpie", id: "plain", name: "Plain Route", levels: [] },
  { agent: "pi", provider: "pi", id: "fast", name: "Pi Fast", levels: null },
];
noteAvailableModels("dsh", { models: ROUTES.filter((route) => route.agent === "dsh") });
noteAvailableModels("pi", { models: ROUTES.filter((route) => route.agent === "pi") });

const chosen = signal<CatalogModel>(ROUTES[0]);
const level = signal<string | null>(null);
const anchor = signal<ViewRef | null>(null);
/* A draft: no agent is fixed yet, so the picker offers every agent's models. */
beginModelPicker(chosen(), null);

function Probe() {
  return (
    <View testID="probe">
      <Text testID="level">{level() ?? "none"}</Text>
      <View style={{ width: 240, height: 40, marginTop: 380 }}>
        <View
          ref={(node) => {
            anchor.set(node);
          }}
          style={{ width: 240, height: 40 }}
        />
      </View>
      <ModelPicker
        anchor={anchor()}
        agent={null}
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
