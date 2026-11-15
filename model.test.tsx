import { describe, expect, test } from "nsh/test";
import {
  availableModels,
  availableThinkingLevels,
  catalogModels,
  catalogProblem,
  catalogSources,
  filterModels,
  noteAvailableModels,
  noteThinkingLevels,
  sourceKey,
  thinkingLevelLabel,
} from "./src/modelCatalog";

describe("The agents' model catalogs", () => {
  test("a catalog is what the agent listed, in its own order", () => {
    noteAvailableModels("pi", {
      models: [
        { id: "b", name: "Beta", provider: "beta" },
        { id: "a", name: "Alpha", provider: "alpha" },
        { id: "no-provider", name: "No provider" },
        "not a model",
      ],
    });
    expect(availableModels().map((model) => model.name)).toEqual(["Beta", "Alpha"]);
    expect(catalogSources(availableModels()).map(sourceKey)).toEqual(["pi:beta", "pi:alpha"]);
  });

  test("another agent's answer does not replace the first one's", () => {
    noteAvailableModels("dsh", {
      models: [{ id: "deepseek-flash", name: "DeepSeek Flash", provider: "tokenflox" }],
    });
    expect(catalogModels("pi").map((model) => model.name)).toEqual(["Beta", "Alpha"]);
    expect(catalogModels("dsh").map((model) => model.name)).toEqual(["DeepSeek Flash"]);
    /* A draft's picker offers both; a thread's offers its own agent's only. */
    expect(catalogModels(null).map((model) => model.agent)).toEqual(["pi", "pi", "dsh"]);
  });

  test("an agent that could not answer keeps its own words", () => {
    noteAvailableModels("dsh", { models: [], problem: "the harness has no profile" });
    expect(catalogModels("dsh")).toEqual([]);
    expect(catalogProblem("dsh")).toBe("the harness has no profile");
    noteAvailableModels("dsh", { models: [{ id: "m", provider: "p", name: "M" }] });
    expect(catalogProblem("dsh")).toBe(null);
  });

  test("every search token has to match somewhere in the model", () => {
    const models = catalogModels("pi");
    expect(filterModels(models, "beta").map((model) => model.name)).toEqual(["Beta"]);
    expect(filterModels(models, "alp one")).toEqual([]);
    expect(filterModels(models, "alpha")).toEqual([
      { agent: "pi", provider: "alpha", id: "a", name: "Alpha" },
    ]);
    expect(filterModels(models, "  ")).toHaveLength(2);
  });

  test("the thinking levels are the agent's, in its words", () => {
    noteThinkingLevels({ levels: ["low", "medium", "high", "xhigh", "max"] });
    expect(availableThinkingLevels()).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(thinkingLevelLabel("xhigh")).toBe("Extra High");
    expect(thinkingLevelLabel("off")).toBe("Off");
  });
});
