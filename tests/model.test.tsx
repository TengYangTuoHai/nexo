import { describe, expect, test } from "nsh/test";
import { effect, signal } from "nsh";
import {
  availableModels,
  availableThinkingLevels,
  catalogFetching,
  catalogModels,
  catalogProblem,
  catalogSources,
  clearCatalogFetching,
  declaredLevels,
  filterModels,
  noteAvailableModels,
  noteCachedModels,
  providerLabelsShown,
  setCatalogFetching,
  noteThinkingLevels,
  clearThinkingLevels,
  resetCatalogs,
  thinkingLevelsEpoch,
  sourceKey,
  thinkingLevelLabel,
} from "../src/modelCatalog";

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
    /* The rail groups by agent: two providers of one agent are one entry. */
    expect(catalogSources(availableModels()).map(sourceKey)).toEqual(["pi"]);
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
      { agent: "pi", provider: "alpha", id: "a", name: "Alpha", levels: null },
    ]);
    expect(filterModels(models, "  ")).toHaveLength(2);
  });

  test("the thinking levels are the agent's, in its words", () => {
    noteThinkingLevels({ levels: ["low", "medium", "high", "xhigh", "max"] });
    expect(availableThinkingLevels()).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(thinkingLevelLabel("xhigh")).toBe("Extra High");
    expect(thinkingLevelLabel("off")).toBe("Off");
  });

  test("a harness host's provider groups are one agent's entry, not one each", () => {
    noteAvailableModels("dsh", {
      models: [
        { id: "chat", provider: "deepseek-account", name: "Chat" },
        { id: "flash", provider: "tokenflox", name: "Flash" },
        { id: "grok", provider: "magpie", name: "Grok" },
      ],
    });
    /* Six routes over four upstreams are still the one harness a person picks. */
    expect(catalogSources(catalogModels("dsh")).map(sourceKey)).toEqual(["dsh"]);
    /* A draft's rail offers the agents, in the order their models first appear. */
    expect(catalogSources(catalogModels(null)).map(sourceKey)).toEqual(["pi", "dsh"]);
  });

  test("a provider label is drawn only when its agent's rows name more than one", () => {
    noteAvailableModels("claude", {
      models: [
        { id: "sonnet", provider: "claude", name: "Sonnet" },
        { id: "opus", provider: "claude", name: "Opus" },
      ],
    });
    noteAvailableModels("codex", {
      models: [{ id: "gpt", provider: "codex", name: "GPT" }],
    });
    noteAvailableModels("dsh", {
      models: [{ id: "flash", provider: "magpie", name: "Flash" }],
    });
    noteAvailableModels("pi", {
      models: [
        { id: "one", provider: "alpha", name: "One" },
        { id: "two", provider: "beta", name: "Two" },
      ],
    });
    /* One provider across a rail says nothing the agent mark does not. */
    expect(providerLabelsShown("claude")).toBe(false);
    expect(providerLabelsShown("codex")).toBe(false);
    expect(providerLabelsShown("dsh")).toBe(false);
    /* Pi names two providers, so its rows keep the word. */
    expect(providerLabelsShown("pi")).toBe(true);
  });
});

describe("The levels a route declares", () => {
  test("the rows carry each route's levels, whichever agent named them", () => {
    noteAvailableModels("dsh", {
      models: [
        { id: "flash", provider: "magpie", name: "Flash", levels: ["low", "high", "max"] },
        { id: "plain", provider: "magpie", name: "Plain", levels: [] },
        { id: "bare", provider: "magpie", name: "Bare" },
      ],
    });
    /* Pi's `thinkingLevelMap` arrives flattened the same way, which is what lets a
     * draft offer a Pi model's levels before any session runs it. */
    noteAvailableModels("pi", {
      models: [{ id: "fast", provider: "pi", name: "Fast", levels: ["low", "high", "max"] }],
    });
    const dsh = catalogModels("dsh");
    expect(dsh[0].levels).toEqual(["low", "high", "max"]);
    /* A route that declares no levels is a route with none to offer — not an
     * answer still to come. */
    expect(dsh[1].levels).toEqual([]);
    /* A row its agent said nothing about leaves the question to a session. */
    expect(dsh[2].levels).toBe(null);
    expect(catalogModels("pi")[0].levels).toEqual(["low", "high", "max"]);
    expect(declaredLevels({ provider: "pi", id: "fast", agent: "pi" })).toEqual([
      "low",
      "high",
      "max",
    ]);
  });

  test("a draft reads the row, or the copy it remembered before the catalog arrived", () => {
    expect(declaredLevels({ provider: "magpie", id: "flash", agent: "dsh" })).toEqual([
      "low",
      "high",
      "max",
    ]);
    /* The remembered model carries the levels it was picked with, so a picker that
     * opens before the catalog answers still offers them. */
    expect(declaredLevels({ provider: "gone", id: "x", agent: "dsh", levels: ["low"] })).toEqual(["low"]);
    /* Neither: only a session could say. */
    expect(declaredLevels({ provider: "gone", id: "x", agent: "dsh" })).toBe(null);
    expect(declaredLevels(null)).toBe(null);
  });
});

describe("The rows a daemon kept from its last read", () => {
  test("a cached answer fills the rows and leaves the question open", () => {
    setCatalogFetching("dsh", true);
    noteCachedModels("dsh", {
      models: [{ id: "flash", provider: "magpie", name: "Flash", levels: ["low", "high"] }],
    });
    expect(catalogModels("dsh").map((model) => model.name)).toEqual(["Flash"]);
    expect(catalogModels("dsh")[0].levels).toEqual(["low", "high"]);
    /* A cache is not the agent's answer: the live read it is waiting for still is,
     * so the list keeps reading as loading and nothing claims a problem. */
    expect(catalogFetching()).toBe(true);
    expect(catalogProblem("dsh")).toBe(null);
  });

  test("a cache that kept nothing leaves the rows it could not replace", () => {
    noteAvailableModels("dsh", {
      models: [{ id: "kept", provider: "magpie", name: "Kept" }],
    });
    noteCachedModels("dsh", { models: [] });
    expect(catalogModels("dsh").map((model) => model.name)).toEqual(["Kept"]);
    expect(catalogFetching()).toBe(false);
  });
});

describe("A catalog belongs to the machine that answered it", () => {
  test("another machine's rows and problems are not this one's head start", () => {
    noteAvailableModels("pi", { models: [{ id: "fake-model", provider: "fake", name: "Fake Model" }] });
    noteAvailableModels("omp", { problem: "omp is not installed" });
    setCatalogFetching("codex", true);

    resetCatalogs();

    /* Nothing of the machine that is gone is left to offer: its rows name models
     * this one may not run, and its problem would blame this one for not having an
     * agent it may have. */
    expect(availableModels()).toEqual([]);
    expect(catalogProblem("omp")).toBe(null);
    /* The read in flight belongs to the new machine, which the reset does not
     * settle: the list still says it is loading. */
    expect(catalogFetching()).toBe(true);
  });
});

test("a thinking-levels answer from before a switch is dropped", () => {
  clearThinkingLevels();
  const stale = thinkingLevelsEpoch();
  noteThinkingLevels({ levels: ["low", "medium"] }, stale);
  expect(availableThinkingLevels()).toEqual(["low", "medium"]);

  // Switching threads or models clears the column and advances the epoch.
  clearThinkingLevels();
  noteThinkingLevels({ levels: ["high"] }, stale);
  expect(availableThinkingLevels()).toEqual([]);
  noteThinkingLevels({ levels: ["high"] });
  expect(availableThinkingLevels()).toEqual(["high"]);
});

describe("Per-agent catalog fetching state", () => {
  test("catalogFetching can be checked per agent without letting one slow agent mask another", () => {
    clearCatalogFetching();
    setCatalogFetching("agy", true);
    expect(catalogFetching()).toBe(true);
    expect(catalogFetching("agy")).toBe(true);
    expect(catalogFetching("pi")).toBe(false);

    setCatalogFetching("agy", false);
    expect(catalogFetching()).toBe(false);
    expect(catalogFetching("agy")).toBe(false);
  });

  test("updating fetching state inside an effect does not subscribe that effect to fetching()", () => {
    clearCatalogFetching();
    const trigger = signal(0);
    let active = true;
    let runs = 0;
    effect(() => {
      trigger();
      if (!active) return;
      runs += 1;
      setCatalogFetching("pi", true);
    });
    expect(runs).toBe(1);
    setCatalogFetching("pi", false);
    expect(runs).toBe(1);
    active = false;
    clearCatalogFetching();
  });
});
