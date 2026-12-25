/** Shared non-UI state and derivation for the iOS and Android model pickers.
 *
 * Keeps both platforms aligned on draft cross-agent search, thinking-level
 * loading states, model display naming, and empty/error messaging while each
 * sheet renders its own native chrome and interactions. */

import { computed, signal } from "nsh";
import { t } from "nsh/i18n";
import type { AgentKind } from "../../protocol";
import type { ThreadModel } from "../../threads";
import { AGENT_CHOICES, agentName } from "../../agents";
import {
  availableModels,
  availableThinkingLevels,
  catalogFetching,
  catalogModelName,
  catalogModels,
  catalogProblem,
  declaredLevels,
  filterModels,
  providerLabelsShown,
  railModels,
  type CatalogModel,
  type RailKind,
} from "../../modelCatalog";

export type PickerPage = "models" | "presets" | "permissions";
export type ThinkingNote = "afterFirstTurn" | "none" | "loading";

export type ModelPickerModelProps = {
  agent: AgentKind;
  enabledAgents?: () => AgentKind[];
  hasThread: boolean;
  current: ThreadModel | null;
};

export function isCurrentModel(entry: CatalogModel, current: ThreadModel | null): boolean {
  if (current === null) return false;
  return entry.provider === current.provider && entry.id === current.id;
}

export function modelKey(model: CatalogModel): string {
  return `${model.agent}/${model.provider}/${model.id}`;
}

export function createModelPickerModel(props: ModelPickerModelProps) {
  const page = signal<PickerPage>("models");
  const query = signal("");
  const rail = signal<RailKind>(props.agent);

  const visibleAgents = (): AgentKind[] => {
    if (props.hasThread) return [props.agent];
    return props.enabledAgents?.() ?? AGENT_CHOICES.map((choice) => choice.id);
  };

  const searching = (): boolean => query().trim() !== "";
  const searchingAllAgents = (): boolean =>
    !props.hasThread && searching() && rail() !== "favorites";

  const offered = computed<CatalogModel[]>(() => {
    const allowed = visibleAgents();
    if (allowed.length === 0) return [];
    const allowedSet = new Set(allowed);
    const activeRail = rail();
    if (activeRail === "favorites") {
      const base = props.hasThread
        ? catalogModels(props.agent)
        : availableModels().filter((model) => allowedSet.has(model.agent));
      return railModels(base, "favorites");
    }
    /* A draft's rail is a starting scope, not a hard filter: searching across
     * all enabled agents finds a model the person names even from another chip. */
    if (searchingAllAgents()) {
      return availableModels().filter((model) => allowedSet.has(model.agent));
    }
    const targetRail = allowedSet.has(activeRail) ? activeRail : allowed[0];
    return railModels(catalogModels(targetRail), targetRail);
  });

  const rows = computed(() => filterModels(offered(), query()));

  const thinkingLevels = computed<{ levels: string[]; note: ThinkingNote | null }>(() => {
    if (props.hasThread) {
      const live = availableThinkingLevels();
      if (live.length > 0) return { levels: live, note: null };
      const declared = declaredLevels(props.current);
      if (declared !== null && declared.length > 0) return { levels: [], note: "loading" };
      return { levels: [], note: catalogFetching() ? "loading" : "none" };
    }
    const declared = declaredLevels(props.current);
    if (declared === null) return { levels: [], note: "afterFirstTurn" };
    return { levels: declared, note: declared.length === 0 ? "none" : null };
  });

  const railProblem = (): string | null => {
    if (searching() || rail() === "favorites") return null;
    const active = rail();
    if (active === "favorites") return null;
    const problem = catalogProblem(active);
    return problem !== null && problem !== "" ? problem : null;
  };

  const emptyMessage = (): string => {
    if (!props.hasThread && visibleAgents().length === 0) return t("model.allAgentsDisabled");
    if (catalogFetching()) return t("mobile.loadingModels");
    if (searching()) return t("mobile.noModelsFound");
    if (rail() === "favorites") return t("mobile.noFavoriteModels");
    const problem = railProblem();
    if (problem !== null) return problem;
    return t("mobile.noCatalogModels");
  };

  const sectionTitle = (): string => {
    if (searchingAllAgents()) return t("model.searchResults");
    if (rail() === "favorites") return t("model.favorites");
    return t("model.models");
  };

  const supportingLabel = (model: CatalogModel): string | null => {
    const parts: string[] = [];
    if (!props.hasThread && (searchingAllAgents() || rail() === "favorites")) {
      parts.push(agentName(model.agent));
    }
    if (providerLabelsShown(model.agent)) parts.push(model.provider);
    return parts.length === 0 ? null : parts.join(" · ");
  };

  const currentModelLabel = (): string | null => {
    if (props.current === null) return null;
    return catalogModelName(props.hasThread ? props.agent : null, props.current) ?? props.current.name;
  };

  const title = (): string => {
    if (page() === "presets") return t("presets.title");
    if (page() === "permissions") return t("permissions.title");
    return t("model.choose");
  };

  const reset = () => {
    page.set("models");
    query.set("");
    rail.set(props.agent);
  };

  const open = () => {
    reset();
  };

  return {
    page,
    query,
    rail,
    visibleAgents,
    searching,
    searchingAllAgents,
    offered,
    rows,
    thinkingLevels,
    railProblem,
    emptyMessage,
    sectionTitle,
    supportingLabel,
    currentModelLabel,
    title,
    reset,
    open,
  };
}
