/**
 * Android Material 3 Model Picker bottom sheet.
 *
 * Uses M3SearchBar, horizontal M3FilterChips for Favorites & Agents, M3
 * thinking-level chips, ripple list rows with favorite star icon buttons, and
 * clean in-sheet subpages for Work mode and Permissions. The sheet sizes to a
 * shared 680dp content column on tablets, pins Work mode / Permissions in its
 * footer, searches across agents for drafts, and reveals the selected model and
 * agent chip when it opens.
 */

import { Scroll, Text, View, computed, effect, safeAreaInsets, signal } from "nsh";
import type { SheetDetent, ViewRef } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import type { AgentKind } from "../../protocol";
import type { ThreadModel } from "../../threads";
import { AGENT_CHOICES, agentMark, agentName } from "../../agents";
import {
  agentPresetProblem,
  agentPresetsFetching,
  presetLabel,
  type AgentPreset,
  type AgentPresetChoice,
} from "../../agentPresets";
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
  thinkingLevelLabel,
  type CatalogModel,
  type RailKind,
} from "../../modelCatalog";
import { isFavorite, toggleFavorite } from "../../modelFavorites";
import {
  PermissionChoiceList,
  modeLabel,
  workModeOption,
  workModesFetching,
  type PermissionMode,
  type PermissionOption,
} from "../../permissions";
import { m3, palette } from "../../theme";
import { Icon, WorkingSpinner } from "../../ui";
import {
  M3Banner,
  M3ChoiceItem,
  M3Divider,
  M3FilterChip,
  M3IconButton,
  M3ScrollForm,
  M3SearchBar,
  M3Section,
  M3Sheet,
  M3Text,
  m3Ripple,
} from "./ui";
import checkIcon from "../../../assets/icons/check.svg";
import starIcon from "../../../assets/icons/star.svg";
import starFilledIcon from "../../../assets/icons/star-filled.svg";

type PickerPage = "models" | "presets" | "permissions";
type ThinkingNote = "afterFirstTurn" | "none" | "loading";

export type AndroidModelPickerSheetProps = {
  agent: AgentKind;
  hasThread: boolean;
  current: ThreadModel | null;
  currentLevel: string | null;
  onPickModel: (model: CatalogModel) => void;
  onPickLevel: (level: string) => void;
  agentPreset: () => AgentPresetChoice | null;
  onPickAgentPreset: (preset: string) => void;
  workMode: () => PermissionMode;
  workOptions: PermissionOption[];
  onPickWorkMode: (mode: PermissionMode) => void;
  onRetryWorkModes?: () => void;
  onClose: () => void;
};

function isCurrentModel(entry: CatalogModel, current: ThreadModel | null): boolean {
  if (current === null) return false;
  return entry.provider === current.provider && entry.id === current.id
    && (!("agent" in current) || current.agent === undefined || entry.agent === current.agent);
}

function modelKey(model: CatalogModel): string {
  return `${model.agent}/${model.provider}/${model.id}`;
}

export function AndroidModelPickerSheet(props: AndroidModelPickerSheetProps) {
  const insets = safeAreaInsets();
  const page = signal<PickerPage>("models");
  const query = signal("");
  const rail = signal<RailKind>(props.agent);

  const initialModelsDetent = (): SheetDetent =>
    props.hasThread || props.agent === "dsh" || props.agentPreset() !== null ? "large" : "medium";
  const modelsDetent = signal<SheetDetent>(initialModelsDetent());
  const permissionsDetent = signal<SheetDetent>("medium");
  const activeDetent = (): SheetDetent => (page() === "permissions" ? permissionsDetent() : modelsDetent());
  const onDetentChange = (event: { detent: SheetDetent }) => {
    if (page() === "permissions") permissionsDetent.set(event.detent);
    else modelsDetent.set(event.detent);
  };

  const railRefs = new Map<RailKind, ViewRef>();
  let revealedModelKey: string | null = null;
  let dismissSheet: () => void = () => props.onClose();
  const bindSheetClose = (close: () => void) => {
    dismissSheet = close;
  };

  const registerRail = (key: RailKind, node: ViewRef | null) => {
    if (node === null) return;
    railRefs.set(key, node);
    if (rail() === key) node.reveal({ horizontal: "nearest", vertical: "nearest", animated: false });
  };

  /* Follow the selected agent chip as the rail changes or a subpage returns. */
  effect(() => {
    if (page() !== "models") return;
    const active = rail();
    railRefs.get(active)?.reveal({ horizontal: "center", vertical: "nearest", animated: false });
  });

  /* A new rail or query is a new list; let the selected row reveal itself in it. */
  effect(() => {
    rail();
    query();
    revealedModelKey = null;
  });

  const visibleAgents = (): AgentKind[] =>
    props.hasThread ? [props.agent] : AGENT_CHOICES.map((choice) => choice.id);

  const searching = (): boolean => query().trim() !== "";
  const searchingAllAgents = (): boolean =>
    !props.hasThread && searching() && rail() !== "favorites";

  const offered = computed<CatalogModel[]>(() => {
    const activeRail = rail();
    if (activeRail === "favorites") {
      const base = props.hasThread ? catalogModels(props.agent) : availableModels();
      return railModels(base, "favorites");
    }
    /* A draft's rail is a starting scope, not a hard filter: searching across
     * all agents finds a model the person names even from another chip. */
    if (searchingAllAgents()) return availableModels();
    return railModels(catalogModels(activeRail), activeRail);
  });

  const rows = computed(() => filterModels(offered(), query()));

  /* What the draft's thinking section is offering: its current route when that
   * row is in view, otherwise the first route the list shows. Before any model
   * is picked, switching to DSH's rail therefore offers DSH's declared levels
   * instead of claiming they arrive with the first message. */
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
    const target = draftRouteInView();
    return target !== null && isCurrentModel(target, props.current);
  };

  const pickLevel = (level: string): void => {
    const target = draftRouteInView();
    if (target !== null && !isCurrentModel(target, props.current)) props.onPickModel(target);
    props.onPickLevel(level);
  };

  const thinkingLevels = computed<{ levels: string[]; note: ThinkingNote | null }>(() => {
    if (props.hasThread) {
      const live = availableThinkingLevels();
      if (live.length > 0) return { levels: live, note: null };
      const declared = declaredLevels(props.current);
      if (declared !== null && declared.length > 0) return { levels: [], note: "loading" };
      return { levels: [], note: catalogFetching() ? "loading" : "none" };
    }
    const declared = declaredLevels(draftRouteInView() ?? props.current);
    if (declared === null) return { levels: [], note: catalogFetching() ? "loading" : "afterFirstTurn" };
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

  const sheetSubtitle = (): string | undefined => {
    if (page() === "permissions") {
      return t("permissions.current", { label: modeLabel(workModeOption(props.workMode(), props.agent)) });
    }
    if (page() !== "models") return undefined;
    const name = currentModelLabel();
    return name === null ? undefined : `${t("model.current")} · ${name}`;
  };

  const title = (): string => {
    if (page() === "presets") return t("presets.title");
    if (page() === "permissions") return t("permissions.title");
    return t("model.choose");
  };

  const permissionFooterValue = (): string => {
    if (props.workOptions.length === 0 && workModesFetching()) return t("permissions.loading");
    return modeLabel(workModeOption(props.workMode(), props.agent));
  };

  const presetChoice = () => props.agentPreset();

  return (
    <M3Sheet
      testID="model-picker"
      title={title()}
      subtitle={sheetSubtitle()}
      onBack={page() === "models" ? undefined : () => page.set("models")}
      close={props.onClose}
      bindClose={bindSheetClose}
      detents={["medium", "large"]}
      detent={activeDetent()}
      onDetentChange={onDetentChange}
      maxContentWidth={680}
      footer={
        page() === "models" ? (
          <View
            style={{
              borderTopWidth: 1,
              borderTopColor: m3.outlineVariant,
              backgroundColor: m3.surfaceContainerLow,
            }}
          >
            <View
              style={{
                width: "100%",
                maxWidth: 680,
                alignSelf: "center",
                paddingBottom: Math.max(8, insets().bottom + 4),
              }}
            >
              {presetChoice() !== null ? (
                <PickerFooterAction
                  testID="picker-agent-preset"
                  headline={t("presets.title")}
                  value={presetLabel(presetChoice()?.current ?? null) || t("common.unknown")}
                  disabled={!(presetChoice()?.editable ?? false)}
                  onPress={() => page.set("presets")}
                />
              ) : null}
              {presetChoice() !== null ? <M3Divider /> : null}
              <PickerFooterAction
                testID="picker-permissions"
                headline={t("permissions.title")}
                value={permissionFooterValue()}
                onPress={() => {
                  permissionsDetent.set("medium");
                  page.set("permissions");
                }}
              />
            </View>
          </View>
        ) : undefined
      }
    >
      <View style={{ flex: 1, minHeight: 0 }}>
        {page() === "presets" ? (
          <PresetSubpage
            choice={presetChoice}
            onPick={(id) => {
              props.onPickAgentPreset(id);
              page.set("models");
            }}
          />
        ) : page() === "permissions" ? (
          <PermissionsSubpage
            mode={props.workMode}
            options={props.workOptions}
            onPick={(mode) => {
              props.onPickWorkMode(mode);
              dismissSheet();
            }}
            onRetry={props.onRetryWorkModes}
          />
        ) : (
          <View style={{ flex: 1, minHeight: 0 }}>
            <View style={{ paddingHorizontal: 16, paddingBottom: 4 }}>
              <M3SearchBar
                testID="model-search"
                value={query()}
                onChange={(value) => query.set(value)}
                placeholder={t("model.search")}
              />
            </View>

            <Scroll horizontal style={{ flexGrow: 0, flexShrink: 0 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingHorizontal: 16,
                  paddingBottom: 4,
                }}
              >
                <View ref={(node) => registerRail("favorites", node)}>
                  <M3FilterChip
                    testID="model-source-favorites"
                    label={t("model.favorites")}
                    selected={rail() === "favorites"}
                    onPress={() => rail.set("favorites")}
                    icon={<Icon src={starIcon} size={15} tint={rail() === "favorites" ? m3.onSecondaryContainer : m3.onSurfaceVariant} />}
                  />
                </View>
                <Each of={visibleAgents()} key={(id) => id}>
                  {(agent) => {
                    const mark = agentMark(agent());
                    const active = () => rail() === agent();
                    return (
                      <View ref={(node) => registerRail(agent(), node)}>
                        <M3FilterChip
                          testID={`model-source-${agent()}`}
                          label={agentName(agent())}
                          selected={active()}
                          onPress={() => rail.set(agent())}
                          icon={<Icon src={mark.src} size={15} tint={mark.tint ?? null} />}
                        />
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>

            <Scroll keyboardShouldPersistTaps="handled" style={{ flex: 1, minHeight: 0 }}>
              <View
                style={{
                  paddingHorizontal: 16,
                  paddingBottom: Math.max(24, insets().bottom + 16),
                  gap: 16,
                  width: "100%",
                  alignSelf: "center",
                }}
              >
                <M3Section title={t("model.thinking")} surface="container">
                  {thinkingLevels().levels.length > 0 ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, padding: 10 }}>
                      <Each of={thinkingLevels().levels} key={(level) => level}>
                        {(level) => {
                          const selected = () => routeInViewIsCurrent() && props.currentLevel === level();
                          return (
                            <M3FilterChip
                              testID={`thinking-level-${level()}`}
                              label={thinkingLevelLabel(level())}
                              selected={selected()}
                              onPress={() => pickLevel(level())}
                            />
                          );
                        }}
                      </Each>
                    </View>
                  ) : (
                    <View
                      style={{
                        minHeight: 64,
                        paddingHorizontal: 16,
                        justifyContent: "center",
                      }}
                    >
                      {thinkingLevels().note === "loading" ? (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <WorkingSpinner size={14} tint={m3.primary} />
                          <M3Text size={13} color={m3.onSurfaceVariant}>
                            {t("model.loadingLevels")}
                          </M3Text>
                        </View>
                      ) : (
                        <M3Text size={13} color={m3.onSurfaceVariant}>
                          {thinkingLevels().note === "none" ? t("model.noLevels") : t("model.levelsAfterFirstTurn")}
                        </M3Text>
                      )}
                    </View>
                  )}
                </M3Section>

                <M3Section title={sectionTitle()} surface="container">
                  {rows().length === 0 ? (
                    railProblem() !== null ? (
                      <View style={{ padding: 12 }}>
                        <M3Banner tone="error" message={railProblem() ?? ""} />
                      </View>
                    ) : (
                      <View
                        style={{
                          padding: 20,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 10,
                        }}
                      >
                        {catalogFetching() ? <WorkingSpinner size={16} tint={m3.primary} /> : null}
                        <M3Text size={14} color={m3.onSurfaceVariant} lines={4} style={{ flexShrink: 1, textAlign: "center" }}>
                          {emptyMessage()}
                        </M3Text>
                      </View>
                    )
                  ) : (
                    <View testID="model-list">
                      <Each of={rows()} key={(model) => modelKey(model)}>
                        {(entry, at) => {
                          const model = entry();
                          const mark = agentMark(model.agent);
                          const selected = () => isCurrentModel(model, props.current);
                          const favorite = () => isFavorite(model);
                          const supporting = () => supportingLabel(model);
                          const rowHeight = () => (supporting() === null ? 56 : 64);
                          const key = modelKey(model);
                          return (
                            <View
                              ref={
                                selected()
                                  ? (node) => {
                                      if (revealedModelKey === key) return;
                                      revealedModelKey = key;
                                      node.reveal({ vertical: "center", horizontal: "nearest", animated: false });
                                    }
                                  : undefined
                              }
                            >
                              {at() === 0 ? null : <M3Divider />}
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  minHeight: rowHeight(),
                                  paddingLeft: 4,
                                  paddingRight: 4,
                                  backgroundColor: selected() ? m3.secondaryContainer : "transparent",
                                }}
                              >
                                <Button
                                  testID={`model-row-${model.agent}-${model.provider}-${model.id}`}
                                  accessibilityLabel={model.name}
                                  selected={selected()}
                                  onPress={() => {
                                    props.onPickModel(entry());
                                    dismissSheet();
                                  }}
                                  android={{ ripple: m3Ripple(false) }}
                                  style={{
                                    flex: 1,
                                    minWidth: 0,
                                    minHeight: rowHeight(),
                                    paddingLeft: 12,
                                    paddingRight: 8,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 12,
                                  }}
                                >
                                  <Icon src={mark.src} size={20} tint={mark.tint ?? null} style={{ flexShrink: 0 }} />
                                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                    <Text
                                      style={{
                                        color: selected() ? m3.onSecondaryContainer : m3.onSurface,
                                        fontSize: 15,
                                        fontWeight: selected() ? "600" : "400",
                                        numberOfLines: 1,
                                        textOverflow: "ellipsis",
                                      }}
                                    >
                                      {model.name}
                                    </Text>
                                    {supporting() !== null ? (
                                      <Text
                                        style={{
                                          color: selected() ? m3.onSecondaryContainer : m3.onSurfaceVariant,
                                          fontSize: 12,
                                          numberOfLines: 1,
                                          textOverflow: "ellipsis",
                                        }}
                                      >
                                        {supporting() ?? ""}
                                      </Text>
                                    ) : null}
                                  </View>
                                  {selected() ? (
                                    <Icon src={checkIcon} size={18} tint={m3.primary} style={{ flexShrink: 0 }} />
                                  ) : null}
                                </Button>
                                <M3IconButton
                                  testID={`model-favorite-${model.agent}-${model.provider}-${model.id}`}
                                  label={favorite() ? t("model.removeFavorite") : t("model.addFavorite")}
                                  icon={favorite() ? starFilledIcon : starIcon}
                                  size={18}
                                  selected={favorite()}
                                  tint={favorite() ? palette.warning : m3.onSurfaceVariant}
                                  onPress={() => toggleFavorite(model)}
                                />
                              </View>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  )}
                </M3Section>
              </View>
            </Scroll>
          </View>
        )}
      </View>
    </M3Sheet>
  );
}

function PickerFooterAction(props: {
  testID: string;
  headline: string;
  value: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.headline}
      disabled={props.disabled}
      onPress={props.onPress}
      android={{ ripple: m3Ripple(false) }}
      style={{
        minHeight: 48,
        paddingHorizontal: 16,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        opacity: props.disabled ? 0.38 : 1,
      }}
    >
      <Text style={{ color: m3.onSurface, fontSize: 14, fontWeight: "500", flexShrink: 0 }}>
        {props.headline}
      </Text>
      <Text
        style={{
          color: m3.onSurfaceVariant,
          fontSize: 13,
          flex: 1,
          textAlign: "right",
          numberOfLines: 1,
          textOverflow: "ellipsis",
        }}
      >
        {props.value}
      </Text>
    </Button>
  );
}

function PresetSubpage(props: { choice: () => AgentPresetChoice | null; onPick: (preset: string) => void }) {
  const options = () => props.choice()?.options ?? [];
  const current = () => props.choice()?.current ?? null;
  return (
    <M3ScrollForm>
      <M3Section title={t("presets.title")} surface="container">
        {options().length === 0 ? (
          <View style={{ padding: 16 }}>
            <M3Text color={m3.onSurfaceVariant}>
              {agentPresetsFetching() ? t("presets.loading") : (agentPresetProblem() ?? t("presets.empty"))}
            </M3Text>
          </View>
        ) : (
          <Each of={options()} key={(preset) => preset.id}>
            {(preset, index) => {
              const item: AgentPreset = preset();
              const broken = item.broken !== null;
              return (
                <View>
                  {index() === 0 ? null : <M3Divider />}
                  <M3ChoiceItem
                    testID={`agent-preset-option-${item.id}`}
                    headline={presetLabel(item.id)}
                    supportingText={item.broken ?? item.description ?? undefined}
                    selected={current() === item.id}
                    disabled={broken}
                    onPress={() => {
                      if (!broken) props.onPick(item.id);
                    }}
                  />
                </View>
              );
            }}
          </Each>
        )}
      </M3Section>
    </M3ScrollForm>
  );
}

function PermissionsSubpage(props: {
  mode: () => PermissionMode;
  options: PermissionOption[];
  onPick: (mode: PermissionMode) => void;
  onRetry?: () => void;
}) {
  /* PermissionChoiceList gates DSH's unconfined presets itself; the
   * confirmation is rendered at the shell root, so it survives this subpage. */
  return (
    <M3ScrollForm>
      <PermissionChoiceList
        testID="permissions-list"
        mode={props.mode}
        options={props.options}
        onPick={props.onPick}
        onRetry={props.onRetry}
      />
    </M3ScrollForm>
  );
}
