/**
 * The model picker: T3 Code's `ProviderModelPicker` on nsh primitives.
 *
 * It is an `Overlay` anchored to the composer's model control, which is what
 * T3 Code's popover does (`side="top" align="end"`): it opens above the control,
 * right-aligned to it, moves to the other side when the window has no room
 * there, and closes on a press outside it. Three columns in T3 Code's
 * proportions: the agent rail, the search and the model list, and the
 * thinking levels of the model on screen — the thread's session's, or, before a
 * draft has one, the levels the catalog says its route declares. Under them sits
 * the footer T3 Code puts there: the permission control, which opens its own
 * selector.
 *
 * The catalog is Pi's and lives in `src/modelCatalog.ts`; which model a thread
 * runs with lives on that thread's shell (`src/threads.ts`). The permission
 * mode is this window's until Pi can enforce one (`src/permissions.tsx`). This
 * module draws them and reports what the user aimed at — it changes nothing
 * itself. It draws both halves of the composer's model control: the open popover
 * here, and the thinking level the control carries while the popover is closed.
 */

import { Overlay, Scroll, Text, View, computed, effect, keymap, signal } from "nsh";
import { Icon, Menu } from "./ui";
import type { ScrollRef, ViewRef } from "nsh";
import { Input, HoverCard } from "nsh/base";
import { palette, withAlpha } from "./theme";
import { popupSurface } from "./ui/popover";
import { EASE, MOTION, duration } from "./motion";
import { ClosingPresence } from "./ui/presence";
import { t } from "nsh/i18n";
import type { ThreadModel } from "./threads";
import { AGENT_CHOICES, agentMark, agentName } from "./agents";
import {
  AgentPresetControl,
  AgentPresetsPopover,
  agentPresetsMenu,
  closeAgentPresetsMenu,
  type AgentPresetChoice,
} from "./agentPresets";
import type { AgentKind } from "./protocol";
import {
  availableModels,
  availableThinkingLevels,
  catalogFetching,
  catalogModels,
  catalogModelName,
  catalogProblem,
  declaredLevels,
  filterModels,
  providerLabelsShown,
  railModels,
  sourceKey,
  thinkingLevelLabel,
  type CatalogModel,
  type CatalogSource,
  type RailKind,
} from "./modelCatalog";
import { favoriteKey, isFavorite, toggleFavorite } from "./modelFavorites";
import {
  PermissionsMenuItems,
  PERMISSIONS_MENU_WIDTH,
  modeLabel,
  type PermissionMode,
  type PermissionOption,
  workModeOption,
  permissionsMenu,
} from "./permissions";

import checkIcon from "../assets/icons/check.svg";
import chevronDownIcon from "../assets/icons/chevron-down.svg";
import piMark from "../assets/pi-mark.svg";
import searchIcon from "../assets/icons/search.svg";
import starIcon from "../assets/icons/star.svg";
import starFilledIcon from "../assets/icons/star-filled.svg";

/** T3 Code's `w-[min(560px,…)]` popover: a 44pt rail, a 324pt list, a 192pt
 * thinking column. */
const POPOVER_WIDTH = 560;
const RAIL_WIDTH = 44;
const LIST_WIDTH = 324;
const THINKING_WIDTH = 192;
/** `h-11` rail entries and search row, `h-[34px]` rows, `h-10` column header. */
const RAIL_ENTRY = 44;
const SEARCH_HEIGHT = 44;
const ROW_HEIGHT = 34;
const HEADER_HEIGHT = 40;
/** `max-h-64`: the list's minimum ceiling when the rail is shorter. */
const LIST_MAX_HEIGHT = 256;
/** The three columns share one height: at least the search row plus the list
 * ceiling, or taller when the agent rail has more entries so the list fills the
 * column down to its bottom edge rather than leaving a gap below it. */
const BODY_HEIGHT = Math.max(SEARCH_HEIGHT + LIST_MAX_HEIGHT, (1 + AGENT_CHOICES.length) * RAIL_ENTRY);
/** T3 Code's footer: `py-2` around a `h-7` permissions trigger. */
const FOOTER_HEIGHT = 44;
/** `rounded-xl border`, on the popover's own `--popover` sheet. */
const RADIUS = 12;
/** The info card a hovered row floats: T3 Code's thread card's width, with room
 * for the label column and a model id that wraps. */
const INFO_WIDTH = 300;
const INFO_LABEL_WIDTH = 88;
const INFO_DELAY = 300;

/** The thinking level the composer's model control shows while the picker is
 * closed — T3 Code's `describeComposerEffort` suffix: the level's word after the
 * model's name, muted until the trigger is hot (under the pointer, or with the
 * picker open), when it takes the label's own colour. A session that has not
 * reported a level shows no word, because there is no level to name.
 *
 * `props` is read where it is used and never held in a local: a component's body
 * runs once, and only these expressions re-run when Pi answers another level. */
export function ModelEffort(props: { level: string | null; bright: boolean }) {
  return (
    <If when={props.level !== null}>
      <Text
        testID="model-effort"
        style={{
          color: props.bright ? palette.foreground : palette.mutedForeground,
          fontSize: 14,
          flexShrink: 0,
          numberOfLines: 1,
        }}
      >
        {thinkingLevelLabel(props.level ?? "")}
      </Text>
    </If>
  );
}

/** The picker's own interaction state: what is typed, which rail is in view, and
 * which row the keyboard is on. */
const query = signal("");
/** The rail in view: an agent's id, or the starred models' rail. Opening starts on
 * the thread's agent, or the agent a draft's first prompt would run. */
const railFilter = signal<RailKind | null>(null);
const highlighted = signal(0);

/** The agent a new thread would run. Opening the picker marks this agent; a
 * thread's own agent is passed in and never changes. */
const scopeAgent = signal<AgentKind>("pi");

/** What the picker is aimed at, and what it changes. */
export type ModelPickerProps = {
  /** The composer's model control, which the popover is placed against. */
  anchor: ViewRef | null;
  /** The agent the thread on screen runs, or the agent a draft's first prompt
   * would run. */
  agent: AgentKind | null;
  /** The agents enabled on the active environment, in display order. */
  enabledAgents?: () => AgentKind[];
  /** Whether a thread exists. A draft has a preferred agent but no session, so
   * its levels come from the catalog rather than from `availableThinkingLevels`. */
  hasThread: boolean;
  /** This thread's model, mirrored from the agent; null until it has named one. For
   * a draft, the model the first prompt will run. */
  current: ThreadModel | null;
  /** The agent's thinking level for it. */
  currentLevel: string | null;
  onPickModel: (model: CatalogModel) => void;
  onPickLevel: (level: string) => void;
  /** Called when the user selects an agent rail, so an unloaded or previously
   * failed catalog can be fetched immediately without closing the picker. */
  onInspectAgent?: (agent: AgentKind) => void;
  /** The composition a harness thread runs — or, for a draft, would be built with.
   * `null` for anything that is not the harness, which is when the footer has no
   * mode control to draw. */
  agentPreset: () => AgentPresetChoice | null;
  onPickAgentPreset: (preset: string) => void;
  /** This thread's work mode, as its row says. */
  workMode: () => PermissionMode;
  /** The work modes this thread's agent offers, as it named them. */
  workOptions: PermissionOption[];
  onPickWorkMode: (mode: PermissionMode) => void;
  onClose: () => void;
  closing?: () => boolean;
};

/** What the thinking column draws: the levels to offer, and, when there are none
 * to offer, which of the two reasons to say. */
type ColumnLevels = {
  levels: string[];
  note: null | "afterFirstTurn" | "none" | "loading";
};

/** The levels of the model the picker is on.
 *
 * A thread's column is its session's answer, which arrives after a switch — an
 * empty list there is "not answered yet", not a claim about the model, so the
 * column says nothing. A draft has no session, so what it can offer is what the
 * catalog says the route it would run declares: every agent names each route's
 * levels there, the harness as `reasoning.efforts` and Pi as the model's
 * `thinkingLevelMap`, so a draft offers the same levels a session would. */
function pickerLevels(
  isThread: boolean,
  current: ThreadModel | CatalogModel | null,
): ColumnLevels {
  if (isThread) return { levels: availableThinkingLevels(), note: null };
  const declared = declaredLevels(current);
  if (declared === null) {
    const agent = current !== null && "agent" in current && current.agent !== undefined ? current.agent : null;
    return { levels: [], note: catalogFetching(agent) ? "loading" : "afterFirstTurn" };
  }
  return { levels: declared, note: declared.length === 0 ? "none" : null };
}

/** The rows currently offered by the active picker (updated while open so
 * `focusModel` can place the keyboard highlight on the remembered model). */
let currentRows: () => CatalogModel[] = () => [];

/** A fresh open starts with an empty search and no rail filter, so every model the
 * agent has is reachable, and puts the cursor on the thread's own model — the one
 * the user last picked for it — rather than at the top of the list. `agent` is the
 * thread's, or the draft's preferred one. */
export function beginModelPicker(current: ThreadModel | null, agent: AgentKind): void {
  scopeAgent.set(agent);
  query.set("");
  railFilter.set(null);
  focusModel(current);
}

/** Moves the cursor to `model`'s row when the catalog has one. Opening asks Pi
 * for the catalog, so the rows a first open shows may only exist after the
 * answer; this runs again then. A model no row names leaves the cursor alone. */
export function focusModel(model: ThreadModel | null): void {
  if (model === null) return;
  const at = currentRows().findIndex((entry) => isCurrent(entry, model));
  if (at >= 0) highlighted.set(at);
}

export function ModelPicker(props: ModelPickerProps) {
  const railAgents = computed<AgentKind[]>(() => {
    const enabled = props.enabledAgents?.() ?? AGENT_CHOICES.map((choice) => choice.id);
    if (props.hasThread && props.agent !== null && !enabled.includes(props.agent)) {
      return [...enabled, props.agent];
    }
    return enabled;
  });

  const activeRail = computed<RailKind | null>(() => {
    const picked = railFilter();
    if (picked === "favorites") return "favorites";
    const allowed = railAgents();
    if (allowed.length === 0) return null;
    const candidate = picked ?? scopeAgent();
    if (allowed.includes(candidate)) return candidate;
    return allowed[0];
  });

  const offered = computed<CatalogModel[]>(() => {
    const rail = activeRail();
    if (rail === null) return [];
    if (rail === "favorites") {
      const allowed = new Set(railAgents());
      const base = availableModels().filter((model) => allowed.has(model.agent));
      return railModels(base, "favorites");
    }
    return railModels(catalogModels(rail), rail);
  });

  const rows = computed(() => filterModels(offered(), query()));
  const index = computed(() => Math.min(highlighted(), Math.max(rows().length - 1, 0)));
  currentRows = () => rows();

  const railFetching = (): boolean => {
    const rail = activeRail();
    if (rail === null || rail === "favorites") return catalogFetching();
    return catalogFetching(rail);
  };

  const emptyMessage = (): string => {
    if (!props.hasThread && railAgents().length === 0) {
      return t("model.allAgentsDisabled");
    }
    const rail = activeRail();
    if (rail !== null && rail !== "favorites") {
      const problem = catalogProblem(rail);
      if (problem !== null) return problem;
    }
    return t("model.noModelsFound");
  };

  /* The list is eight rows tall, so a thread's model — or a row the arrows move
   * to — has to be brought into view: opening remembers it by showing it. */
  let listRef: ScrollRef | null = null;
  /* The composition control's own trigger, which its selector is placed against. */
  const presetTrigger = signal<ViewRef | null>(null);
  effect(() => {
    const at = index();
    listRef?.scrollTo({ y: at * ROW_HEIGHT, animated: false });
  });

  /* A draft's thinking column follows the route on screen, not only the model
   * already chosen: before a model is picked that is the highlighted row, so
   * opening DSH's catalog offers its routes' levels immediately. Picking a level
   * for another route also picks that route, because the level belongs to it. */
  const draftRouteInView = (): CatalogModel | null =>
    props.hasThread ? null : rows()[index()] ?? null;
  const thinkingModel = (): ThreadModel | CatalogModel | null =>
    draftRouteInView() ?? props.current;
  const thinkingLevel = (): string | null => {
    const model = draftRouteInView();
    return model !== null && !isCurrent(model, props.current) ? null : props.currentLevel;
  };
  const pickLevel = (level: string): void => {
    const model = draftRouteInView();
    if (model !== null && !isCurrent(model, props.current)) props.onPickModel(model);
    props.onPickLevel(level);
  };

  /* The keystrokes the picker owns while it is open. `when: "always"` because
   * the search field has the keyboard: Return picks a row instead of submitting,
   * the arrows move the highlight instead of the caret, and mod+1…mod+9 pick a
   * row the way T3 Code's jump keys do. Re-binding when the rows change keeps a press
   * from aiming at a row the search has filtered out. Escape is left to the
   * app's own binding, which closes a menu before it aborts a run. */
  effect(() => {
    /* While the footer's permission or preset selector is open it owns arrows
     * and Return: a Return there must pick an option, not the model row behind it. */
    if (
      permissionsMenu() === "picker" ||
      agentPresetsMenu() === "picker" ||
      props.closing?.() === true
    ) {
      return;
    }
    const shown = rows();
    if (shown.length === 0) return;
    const at = index();
    const remove = keymap.bind(
      {
        up: () => highlighted.set(Math.max(at - 1, 0)),
        down: () => highlighted.set(Math.min(at + 1, shown.length - 1)),
        enter: () => props.onPickModel(shown[at]),
      },
      { when: "always" },
    );
    const jumps: Array<() => void> = [];
    for (let slot = 0; slot < Math.min(shown.length, 9); slot += 1) {
      const row = shown[slot];
      jumps.push(keymap.bind(`mod+${slot + 1}`, () => props.onPickModel(row), { when: "always" }));
    }
    return () => {
      remove();
      for (const off of jumps) off();
    };
  });

  return (
    <Overlay
      anchor={props.anchor}
      placement="top"
      align="end"
      offset={8}
      margin={16}
      closing={props.closing?.() ?? false}
      onPressOutside={props.onClose}
      testID="model-picker"
      style={{
        width: POPOVER_WIDTH,
        maxWidth: "100%",
        borderRadius: RADIUS,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.popover,
        overflow: "hidden",
        opacity: props.closing?.() === true ? 0 : 1,
        transform: props.closing?.() === true ? "scale(0.98)" : "scale(1)",
        transitionProperty: "opacity, transform",
        transitionDuration: duration(MOTION.instant),
        transitionTimingFunction: EASE.out,
      }}
    >
      <View>
        <View style={{ flexDirection: "row", alignItems: "stretch", height: BODY_HEIGHT }}>
          <Rail
            sources={() => [
              { agent: "favorites" },
              ...railAgents().map((agent) => ({ agent })),
            ]}
            marked={() => activeRail() ?? "favorites"}
            onPick={(entry) => {
              if (entry === "favorites") {
                railFilter.set(railFilter() === "favorites" ? null : "favorites");
                highlighted.set(0);
                return;
              }
              const nextRail = entry === (activeRail() ?? scopeAgent()) ? null : entry;
              railFilter.set(nextRail);
              highlighted.set(0);
              const target = nextRail ?? scopeAgent();
              props.onInspectAgent?.(target);
            }}
          />

          <View style={{ width: LIST_WIDTH, minHeight: 0 }}>
            <SearchRow />
            <If
              when={rows().length === 0}
              else={
                <Scroll
                  testID="model-list"
                  ref={(node) => {
                    listRef = node;
                  }}
                  style={{ flex: 1, minHeight: 0 }}
                >
                  <Each of={rows()} key={(model) => `${model.agent}/${model.provider}/${model.id}`}>
                    {(entry, at) => {
                      const model = entry();
                      /* A row keeps its key while the search moves it, so its place —
                       * and the jump key that place gives it — is read where the row is
                       * drawn and pressed, not captured when the key first appeared. */
                      return (
                        <ModelRow
                          model={model}
                          selected={isCurrent(model, props.current)}
                          hot={at() === index()}
                          jump={at() < 9 ? keymap.label(`mod+${at() + 1}`) : null}
                          favorite={isFavorite(model)}
                          showProvider={() => providerLabelsShown(model.agent)}
                          onToggleFavorite={() => {
                            toggleFavorite(model);
                            if (railFilter() === "favorites") highlighted.set(0);
                          }}
                          onPress={() => {
                            highlighted.set(at());
                            props.onPickModel(entry());
                          }}
                        />
                      );
                    }}
                  </Each>
                </Scroll>
              }
            >
              <View style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 }}>
                <Text style={{ color: palette.mutedForeground, fontSize: 14, textAlign: "center", numberOfLines: 3 }}>
                  {railFetching() ? t("model.loadingModels") : emptyMessage()}
                </Text>
              </View>
            </If>
          </View>

          <ThinkingColumn
            levels={() => pickerLevels(props.hasThread, thinkingModel())}
            currentLevel={thinkingLevel()}
            modelName={() => {
              const model = thinkingModel();
              const agent = model !== null && "agent" in model && model.agent !== undefined ? model.agent : scopeAgent();
              return catalogModelName(agent, model) ?? "";
            }}
            onPickLevel={pickLevel}
          />
        </View>

        {/* The footer carries the two things that are not models: the composition a
         * harness session is built from, on the left, and the permission mode on the
         * right. The permission mode is written on the row, so a draft has none to
         * show; the composition is a creation-time choice, so a draft has one — and
         * that is exactly where a person picks it. */}
        <If when={props.hasThread || props.agentPreset() !== null}>
          <PickerFooter
            presetAnchor={(node) => {
              presetTrigger.set(node);
            }}
            agent={props.agent}
            mode={props.workMode}
            options={props.workOptions}
            onPickWorkMode={props.onPickWorkMode}
            preset={props.agentPreset}
            canChangeMode={() => props.hasThread}
          />
        </If>
        <ClosingPresence when={() => agentPresetsMenu() === "picker"}>
          {(closing) => (
            <AgentPresetsPopover
              anchor={presetTrigger()}
              choice={props.agentPreset}
              onPick={props.onPickAgentPreset}
              onClose={closeAgentPresetsMenu}
              closing={closing}
            />
          )}
        </ClosingPresence>
      </View>
    </Overlay>
  );
}

/** T3 Code's `ComposerPickerFooter`, reduced to the one control the picker has to
 * carry: the permission mode, on the row under the three columns. Its label is
 * the mode rather than the word "Permissions", which is the tooltip's and the
 * selector's caption's; the chevron says it opens upward. */
function PickerFooter(props: {
  presetAnchor: (node: ViewRef) => void;
  agent: AgentKind | null;
  mode: () => PermissionMode;
  options: PermissionOption[];
  onPickWorkMode: (mode: PermissionMode) => void;
  preset: () => AgentPresetChoice | null;
  /** Whether the thread exists to carry a permission mode; a draft has no row. */
  canChangeMode: () => boolean;
}) {
  return (
    <View
      style={{
        height: FOOTER_HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 12,
        borderTopWidth: 1,
        borderTopColor: palette.border,
        backgroundColor: palette.muted,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <If when={props.preset() !== null}>
          <AgentPresetControl choice={props.preset} anchor={props.presetAnchor} testID="picker-agent-preset" />
        </If>
      </View>
      <If when={props.canChangeMode()}>
        <Menu
          open={permissionsMenu() === "picker"}
          onOpenChange={(event) => {
            if (event.open) {
              permissionsMenu.set("picker");
            } else if (permissionsMenu() === "picker") {
              permissionsMenu.set(null);
            }
          }}
          placement="top"
          align="end"
          offset={8}
          margin={16}
          style={{ width: PERMISSIONS_MENU_WIDTH, maxWidth: "100%" }}
          trigger={
            <View
              testID="picker-permissions"
              accessibilityLabel={t("permissions.prefix", { label: modeLabel(workModeOption(props.mode(), props.agent)) })}
              hoverStyle={{ backgroundColor: palette.accent }}
              style={{
                height: 28,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 8,
                borderRadius: 6,
              }}
            >
              <Icon
                src={workModeOption(props.mode(), props.agent).icon}
                size={14}
                tint={palette.mutedForeground}
                style={{ flexShrink: 0 }}
              />
              <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{modeLabel(workModeOption(props.mode(), props.agent))}</Text>
              <Icon
                src={chevronDownIcon}
                size={12}
                tint={palette.mutedForeground}
                style={{ flexShrink: 0, transform: "rotate(180deg)" }}
              />
            </View>
          }
        >
          <PermissionsMenuItems
            testID="picker-permissions-menu"
            mode={props.mode}
            options={props.options}
            onPick={props.onPickWorkMode}
          />
        </Menu>
      </If>
    </View>
  );
}

/** T3 Code's provider rail, regrouped by agent: `w-11 bg-muted/30`, 44pt
 * entries, a 3×20pt bar of `--primary` marking the catalog in view. An entry is
 * one agent, while a provider is a row's own label: a harness host's catalog is
 * one agent however many provider groups it serves. */
function Rail(props: {
  sources: () => CatalogSource[];
  marked: () => RailKind | null;
  onPick: (entry: RailKind) => void;
}) {
  return (
    <View style={{ width: RAIL_WIDTH, backgroundColor: palette.muted, borderRightWidth: 1, borderRightColor: palette.border }}>
      <Each of={props.sources()} key={(source) => sourceKey(source)}>
        {(entry) => {
          const source = entry();
          const key = sourceKey(source);
          /* The mark names the agent whose catalog the list shows. */
          const marked = () => key === props.marked();
          return (
            <View
              testID={`model-source-${key}`}
              onPress={() => props.onPick(source.agent)}
              accessibilityLabel={source.agent === "favorites" ? t("model.favorites") : agentName(source.agent)}
              hoverStyle={{ backgroundColor: palette.accent }}
              style={{
                width: RAIL_ENTRY,
                height: RAIL_ENTRY,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: marked() ? palette.accent : "transparent",
              }}
            >
              {source.agent === "favorites" ? (
                <Icon
                  src={starIcon}
                  size={20}
                  tint={palette.foreground}
                  style={{ opacity: marked() ? 1 : 0.6 }}
                />
              ) : (
                <Icon
                  src={agentMark(source.agent).src}
                  size={20}
                  /* A mark that carries its own colours says `null`, not
                   * `undefined`, or Icon's default icon tint flattens it. */
                  tint={agentMark(source.agent).tint ?? null}
                  style={{ opacity: marked() ? 1 : 0.6 }}
                />
              )}
              <If when={marked()}>
                <View
                  style={{
                    position: "absolute",
                    right: 4,
                    width: 3,
                    height: 20,
                    borderRadius: 2,
                    backgroundColor: palette.primary,
                  }}
                />
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

/** The search field: `h-11`, a 16pt muted icon, and the accent underline T3 Code
 * draws while it has the focus — which is always, while the picker is open. */
function SearchRow() {
  return (
    <View
      style={{
        height: SEARCH_HEIGHT,
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 12,
        borderBottomWidth: 1,
        borderBottomColor: palette.primary,
      }}
    >
      <Icon src={searchIcon} size={16} tint={palette.mutedForeground} style={{ flexShrink: 0 }} />
      <Input
        testID="model-search"
        /* The footer selectors take the keys that would edit this field; typing
         * into a search behind them would filter a list nobody can see. */
        readonly={permissionsMenu() === "picker" || agentPresetsMenu() === "picker"}
        value={query()}
        placeholder={t("model.search")}
        autoFocus
        autoCorrect={false}
        onChange={(e) => {
          query.set(e.value);
          highlighted.set(0);
        }}
        style={{ flex: 1, minWidth: 0, color: palette.foreground, fontSize: 14 }}
      />
    </View>
  );
}

/** One model: the agent's mark, the name, the check it carries when the thread
 * already runs on it, the provider's name when its agent's rows name more than
 * one, and the shortcut that picks it. Resting the pointer on the row floats the
 * model's whole catalog row beside it: the full name, the agent, the provider,
 * the id and the thinking levels it declares. */
function ModelRow(props: {
  model: CatalogModel;
  selected: boolean;
  hot: boolean;
  jump: string | null;
  favorite: boolean;
  /** Whether the agent's catalog names more than one provider, so the row's
   * provider distinguishes it from its neighbors. */
  showProvider: () => boolean;
  onToggleFavorite: () => void;
  onPress: () => void;
}) {
  const mark = agentMark(props.model.agent);
  return (
    <HoverCard
      placement="right"
      align="start"
      offset={8}
      margin={16}
      openDelay={INFO_DELAY}
      closeDelay={MOTION.instant}
      popupStyle={[popupSurface(), { width: INFO_WIDTH, padding: 12 }]}
      popupStartingStyle={{ opacity: 0, transform: "scale(0.98)" }}
      popupEndingStyle={{ opacity: 0, transform: "scale(0.98)" }}
      trigger={
        <View
          testID={`model-row-${props.model.agent}-${props.model.provider}-${props.model.id}`}
          onPress={props.onPress}
          hoverStyle={{ backgroundColor: palette.accent }}
          style={{
            height: ROW_HEIGHT,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 12,
            backgroundColor: props.hot ? palette.accent : "transparent",
          }}
        >
          <Icon
            src={mark.src}
            size={16}
            tint={mark.tint ?? null}
            style={{ flexShrink: 0 }}
          />
          <Text
            style={{
              flex: 1,
              minWidth: 0,
              color: props.selected ? palette.foreground : withAlpha(palette.foreground, 0.85),
              fontSize: 14,
              overflow: "hidden",
              textOverflow: "ellipsis",
              numberOfLines: 1,
            }}
          >
            {props.model.name}
          </Text>
          <If when={props.selected}>
            <Icon
              accessibilityLabel={t("model.current")}
              src={checkIcon}
              size={14}
              tint={palette.foreground}
              style={{ flexShrink: 0 }}
            />
          </If>
          <View
            testID={`model-favorite-${props.model.agent}-${props.model.provider}-${props.model.id}`}
            onPress={props.onToggleFavorite}
            focusable={true}
            accessibilityLabel={props.favorite ? t("model.removeFavorite") : t("model.addFavorite")}
            hoverStyle={{ backgroundColor: palette.accent }}
            style={{ width: 18, height: 24, alignItems: "center", justifyContent: "center", borderRadius: 4 }}
          >
            <Icon
              src={props.favorite ? starFilledIcon : starIcon}
              size={14}
              tint={props.favorite ? palette.warning : palette.mutedForeground}
              style={{ opacity: props.favorite ? 1 : 0.55 }}
            />
          </View>
          <If when={props.showProvider()}>
            <Text
              style={{
                color: palette.mutedForeground,
                fontSize: 12,
                maxWidth: 72,
                overflow: "hidden",
                textOverflow: "ellipsis",
                numberOfLines: 1,
              }}
            >
              {props.model.provider}
            </Text>
          </If>
          <If when={props.jump !== null}>
            <View style={{ backgroundColor: palette.muted, borderRadius: 6, paddingHorizontal: 5, paddingVertical: 2 }}>
              <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{props.jump}</Text>
            </View>
          </If>
        </View>
      }
    >
      <ModelInfo model={props.model} selected={props.selected} />
    </HoverCard>
  );
}

/** The full catalog row of a hovered model, in the floating card beside its row:
 * what the row's one line and the thinking column cannot say. */
function ModelInfo(props: { model: CatalogModel; selected: boolean }) {
  const mark = agentMark(props.model.agent);
  const levels = (): string => {
    if (props.model.levels === null) return t("model.levelsUnknown");
    if (props.model.levels.length === 0) return t("model.levelsNone");
    return props.model.levels.map(thinkingLevelLabel).join(" · ");
  };
  return (
    <View testID="model-info" style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon src={mark.src} size={18} tint={mark.tint ?? null} style={{ flexShrink: 0 }} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text testID="model-info-name" style={{ color: palette.foreground, fontSize: 14, fontWeight: "600" }}>
            {props.model.name}
          </Text>
          <If when={props.selected}>
            <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{t("model.current")}</Text>
          </If>
        </View>
      </View>
      <View style={{ height: 1, backgroundColor: palette.border }} />
      <View style={{ gap: 6 }}>
        <InfoField label={t("model.infoAgent")} value={agentName(props.model.agent)} />
        <InfoField label={t("model.infoProvider")} value={props.model.provider} />
        <InfoField label={t("model.infoId")} value={props.model.id} mono />
        <InfoField label={t("model.infoLevels")} value={levels()} />
      </View>
    </View>
  );
}

/** A label and its value in the model info card. */
function InfoField(props: { label: string; value: string; mono?: boolean }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <Text style={{ color: palette.mutedForeground, fontSize: 12, width: INFO_LABEL_WIDTH, flexShrink: 0 }}>
        {props.label}
      </Text>
      <Text
        style={{
          color: palette.foreground,
          fontSize: 12,
          flex: 1,
          minWidth: 0,
          fontFamily: props.mono === true ? "monospace" : undefined,
        }}
      >
        {props.value}
      </Text>
    </View>
  );
}

/** The thinking levels of the model on screen: T3 Code's docked effort column,
 * `w-48 bg-muted/30 border-l`. A thread's are its session's answer; a draft's are
 * the route's own, from the catalog. */
function ThinkingColumn(props: {
  /** The levels to offer, and why there are none when there are not: a Pi draft's
   * arrive with its first session, a harness route may declare none at all. */
  levels: () => ColumnLevels;
  currentLevel: string | null;
  modelName: () => string;
  onPickLevel: (level: string) => void;
}) {
  const note = (): string | null => {
    const { note } = props.levels();
    if (note === null) return null;
    return t(
      note === "none"
        ? "model.noLevels"
        : note === "loading"
          ? "model.loadingLevels"
          : "model.levelsAfterFirstTurn",
    );
  };
  return (
    <View
      style={{
        width: THINKING_WIDTH,
        minHeight: 0,
        backgroundColor: palette.muted,
        borderLeftWidth: 1,
        borderLeftColor: palette.border,
      }}
    >
      <View
        style={{
          height: HEADER_HEIGHT,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 12,
        }}
      >
        <Text style={{ color: palette.mutedForeground, fontSize: 14, flexShrink: 0 }}>{t("model.thinking")}</Text>
        <Text
          style={{
            color: palette.mutedForeground,
            fontSize: 12,
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            numberOfLines: 1,
          }}
        >
          {props.modelName()}
        </Text>
      </View>
      <View style={{ height: 1, flexShrink: 0, backgroundColor: palette.border }} />
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <If when={note() !== null}>
          <Text
            style={{
              color: palette.mutedForeground,
              fontSize: 12,
              paddingHorizontal: 12,
              paddingTop: 10,
              numberOfLines: 3,
            }}
          >
            {note() ?? ""}
          </Text>
        </If>
        <Each of={props.levels().levels} key={(level) => level}>
          {(entry) => {
            const level = entry();
            /* The check follows the level Pi accepted, which arrives after the
             * press: read the current level where the mark is drawn. */
            const selected = () => level === props.currentLevel;
            return (
              <View
                onPress={() => props.onPickLevel(level)}
                hoverStyle={{ backgroundColor: palette.accent }}
                style={{ height: ROW_HEIGHT, flexDirection: "row", alignItems: "center", paddingHorizontal: 12 }}
              >
                <Text style={{ color: selected() ? palette.foreground : withAlpha(palette.foreground, 0.85), fontSize: 14, flex: 1 }}>
                  {thinkingLevelLabel(level)}
                </Text>
                <If when={selected()}>
                  <Icon
                    testID={`thinking-selected-${level}`}
                    src={checkIcon}
                    size={14}
                    tint={palette.foreground}
                    style={{ flexShrink: 0 }}
                  />
                </If>
              </View>
            );
          }}
        </Each>
      </Scroll>
    </View>
  );
}

function isCurrent(model: CatalogModel, current: ThreadModel | CatalogModel | null): boolean {
  if (current === null || current.provider !== model.provider || current.id !== model.id) return false;
  /* A thread's row carries no agent — it *is* the thread's agent — while a draft's
   * remembered model does, and two agents can name the same provider and id. */
  return !("agent" in current) || current.agent === model.agent;
}
