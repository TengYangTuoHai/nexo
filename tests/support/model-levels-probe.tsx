/** A draft's model picker on its own: the catalog fixture names each route's
 * levels, so the thinking column's draft branch is what the test checks. */
import { mount, signal, Text, View } from "nsh";
import type { ViewRef } from "nsh";
import { ModelPicker, beginModelPicker } from "../../src/modelPicker";
import { noteAvailableModels, type CatalogModel } from "../../src/modelCatalog";
import { rememberAgent } from "../../src/sessionPreference";

const ROUTES: CatalogModel[] = [
  { agent: "dsh", provider: "magpie", id: "flash", name: "DeepSeek Flash", levels: ["low", "high", "max"] },
  { agent: "dsh", provider: "magpie", id: "plain", name: "Plain Route", levels: [] },
  /* Pi declares a reasoning model's levels as its `thinkingLevelMap`, which the
   * daemon flattens into the row before the picker ever sees it. */
  {
    agent: "pi",
    provider: "pi",
    id: "fast",
    name: "Pi Fast",
    levels: ["low", "medium", "high", "xhigh", "max"],
  },
  /* A row its agent said nothing about is the case the column's note is for. */
  { agent: "pi", provider: "pi", id: "quiet", name: "Pi Quiet", levels: null },
];
noteAvailableModels("dsh", { models: ROUTES.filter((route) => route.agent === "dsh") });
noteAvailableModels("pi", { models: ROUTES.filter((route) => route.agent === "pi") });

const chosen = signal<CatalogModel | null>(ROUTES[0]);
const level = signal<string | null>(null);
const anchor = signal<ViewRef | null>(null);
/* A draft starts on its preferred agent: the probe fixes it to the model's agent
 * so both catalog halves are reachable from the rail. */
const initial = chosen()!;
rememberAgent(initial.agent);
beginModelPicker(initial, initial.agent);

function Probe() {
  return (
    <View testID="probe">
      <Text testID="level">{level() ?? "none"}</Text>
      {chosen() === null
        ? <Text testID="route-cleared">No route</Text>
        : <Text testID="route-chosen">{chosen()?.name ?? ""}</Text>}
      <View
        testID="clear-model"
        accessibilityLabel="Clear chosen model"
        onPress={() => { chosen.set(null); level.set(null); }}
        style={{ width: 24, height: 24 }}
      />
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
        agent={chosen()?.agent ?? "dsh"}
        hasThread={false}
        current={chosen()}
        currentLevel={level()}
        onPickModel={(model) => {
          chosen.set(model);
          rememberAgent(model.agent);
          beginModelPicker(chosen(), model.agent);
        }}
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
