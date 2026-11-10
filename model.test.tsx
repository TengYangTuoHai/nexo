import { describe, expect, test } from "nsh/test";
import {
  availableModels,
  availableThinkingLevels,
  filterModels,
  modelProviders,
  noteAvailableModels,
  noteThinkingLevels,
  thinkingLevelLabel,
} from "./src/modelCatalog";

describe("Pi's model catalog", () => {
  test("the catalog is what Pi listed, in Pi's order", () => {
    noteAvailableModels({
      models: [
        { id: "b", name: "Beta", provider: "beta" },
        { id: "a", name: "Alpha", provider: "alpha" },
        { id: "no-provider", name: "No provider" },
        "not a model",
      ],
    });
    expect(availableModels().map((model) => model.name)).toEqual(["Beta", "Alpha"]);
    expect(modelProviders(availableModels())).toEqual(["beta", "alpha"]);
  });

  test("every search token has to match somewhere in the model", () => {
    const models = availableModels();
    expect(filterModels(models, "beta").map((model) => model.name)).toEqual(["Beta"]);
    expect(filterModels(models, "alp one")).toEqual([]);
    expect(filterModels(models, "alpha")).toEqual([{ provider: "alpha", id: "a", name: "Alpha" }]);
    expect(filterModels(models, "  ")).toHaveLength(2);
  });

  test("the thinking levels are Pi's, in Pi's words", () => {
    noteThinkingLevels({ levels: ["low", "medium", "high", "xhigh", "max"] });
    expect(availableThinkingLevels()).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(thinkingLevelLabel("xhigh")).toBe("Extra High");
    expect(thinkingLevelLabel("off")).toBe("Off");
  });
});
