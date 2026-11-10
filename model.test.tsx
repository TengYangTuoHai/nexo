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
import { createThread, ingest, setActiveThread, shellOf } from "./src/threads";

describe("the model a thread runs with", () => {
  test("Pi's answer lands on the thread on screen, and stays with it", () => {
    const first = createThread("nexo");
    ingest("e1", {
      type: "response",
      command: "get_state",
      success: true,
      data: { model: { id: "one", name: "One", provider: "alpha" }, thinkingLevel: "high" },
    });
    expect(shellOf(first)!.model).toEqual({ provider: "alpha", id: "one", name: "One" });
    expect(shellOf(first)!.thinkingLevel).toBe("high");

    /* A new thread is a new session: it has no model until Pi names one, and the
     * first thread keeps its own. */
    const second = createThread("nexo");
    expect(shellOf(second)!.model).toBeNull();
    expect(shellOf(second)!.thinkingLevel).toBeNull();
    expect(shellOf(first)!.model?.name).toBe("One");

    setActiveThread(first);
    expect(shellOf(first)!.model?.name).toBe("One");
  });

  test("a model Pi switched to is read from the answer itself", () => {
    const id = createThread("nexo");
    ingest("e1", {
      type: "response",
      command: "set_model",
      success: true,
      data: { id: "two", name: "Two", provider: "beta" },
    });
    expect(shellOf(id)!.model).toEqual({ provider: "beta", id: "two", name: "Two" });
  });

  test("an answer without a model leaves the thread's own alone", () => {
    const id = createThread("nexo");
    ingest("e1", {
      type: "response",
      command: "get_state",
      success: true,
      data: { model: { id: "three", name: "Three", provider: "gamma" }, thinkingLevel: "low" },
    });
    ingest("e1", { type: "response", command: "get_state", success: true, data: {} });
    expect(shellOf(id)!.model?.name).toBe("Three");
    expect(shellOf(id)!.thinkingLevel).toBe("low");
  });
});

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
