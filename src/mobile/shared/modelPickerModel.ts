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
  onPickModel: (model: CatalogModel) => void;
  onPickLevel: (level: string) => void;
  onInspectAgent?: (agent: AgentKind) => void;
};

export function isCurrentModel(entry: CatalogModel, current: ThreadModel | null): boolean {
  if (current === null) return false;
  return entry.provider === current.provider && entry.id === current.id
    && (!("agent" in current) || current.agent === undefined || entry.agent === current.agent);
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

  /* A draft's thinking section belongs to the route in view: its current model
   * when that row is here, otherwise the first row shown. Switching to DSH's
   * rail therefore offers DSH's declared levels before a model has been picked
   * or a turn sent, and picking a level for another route picks that route too,
   * because the level belongs to it. */
  const draftRouteInView = (): CatalogModel | null => {
    if (props.hasThread) return null;
    const list = rows();
    if (list.length === 0) return null;
    if (props.current !== null) {
      const current = props.current;
      const selected = list.find((entry) => isCurrentModel(entry, current));
      if (selected !== undefined) return selected;
    }
    return list[0] ?? null;
  };

  const routeInViewIsCurrent = (): boolean => {
    if (props.hasThread) return true;
    const target = draftRouteInView();
    return target !== null && isCurrentModel(target, props.current);
  };

  const pickLevel = (level: string): void => {
    const target = draftRouteInView();
    if (target !== null && !isCurrentModel(target, props.current)) props.onPickModel(target);
    props.onPickLevel(level);
  };

  const selectRail = (next: RailKind): void => {
    rail.set(next);
    if (next !== "favorites") props.onInspectAgent?.(next);
  };

  const railFetching = (): boolean => {
    const allowed = visibleAgents();
    if (allowed.length === 0) return false;
    const active = rail();
    if (active === "favorites" || searchingAllAgents()) return catalogFetching();
    const target = allowed.includes(active) ? active : allowed[0];
    return catalogFetching(target);
  };

  const thinkingLevels = computed<{ levels: string[]; note: ThinkingNote | null }>(() => {
    if (props.hasThread) {
      const live = availableThinkingLevels();
      if (live.length > 0) return { levels: live, note: null };
      const declared = declaredLevels(props.current);
      if (declared !== null && declared.length > 0) return { levels: [], note: "loading" };
      return { levels: [], note: catalogFetching(props.agent) ? "loading" : "none" };
    }
    const route = draftRouteInView();
    const declared = declaredLevels(route ?? props.current);
    const activeRail = rail();
    const routeAgent: AgentKind | null =
      route !== null
        ? route.agent
        : activeRail === "favorites"
          ? null
          : activeRail;
    if (declared === null) return { levels: [], note: catalogFetching(routeAgent) ? "loading" : "afterFirstTurn" };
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
    if (railFetching()) return t("mobile.loadingModels");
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
    selectRail,
    railFetching,
    visibleAgents,
    searching,
    searchingAllAgents,
    offered,
    rows,
    draftRouteInView,
    routeInViewIsCurrent,
    pickLevel,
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
