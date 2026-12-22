/**
 * Native iOS `pageSheet` model picker: borderless iOS search pill, soft capsule
 * agent/favorites chips, inline thinking pills with checkmarks, borderless
 * inset-grouped model list with 44pt favorite star targets, and a pinned
 * bottom footer for work mode & permissions.
 */

import { Scroll, Text, View, computed, safeAreaInsets, signal } from "nsh";
import type { JSX } from "nsh";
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
  gateWorkModePick,
  modeDescription,
  modeLabel,
  workModeOption,
  type PermissionMode,
  type PermissionOption,
} from "../../permissions";
import { palette } from "../../theme";
import { Icon } from "../../ui";
import {
  IosButton,
  IosChoiceRow,
  IosForm,
  IosLabel,
  IosLinkRow,
  IosRow,
  IosRule,
  IosSearchBar,
  IosSection,
  IosSheet,
  c,
  hapticSelection,
} from "./ui";
import checkIcon from "../../../assets/icons/check.svg";
import starIcon from "../../../assets/icons/star.svg";
import starFilledIcon from "../../../assets/icons/star-filled.svg";

type PickerPage = "models" | "presets" | "permissions";

export type IosModelPickerSheetProps = {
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
  onClose: () => void;
};

function isCurrentModel(entry: CatalogModel, current: ThreadModel | null): boolean {
  if (current === null) return false;
  return entry.provider === current.provider && entry.id === current.id
    && (!("agent" in current) || current.agent === undefined || entry.agent === current.agent);
}

export function IosModelPickerSheet(props: IosModelPickerSheetProps) {
  const insets = safeAreaInsets();
  const page = signal<PickerPage>("models");
  const query = signal("");
  const rail = signal<RailKind>(props.agent);

  const visibleAgents = (): AgentKind[] =>
    props.hasThread ? [props.agent] : AGENT_CHOICES.map((choice) => choice.id);

  const offered = computed<CatalogModel[]>(() => {
    const activeRail = rail();
    if (activeRail === "favorites") {
      const base = props.hasThread ? catalogModels(props.agent) : availableModels();
      return railModels(base, "favorites");
    }
    return railModels(catalogModels(activeRail), activeRail);
  });

  const rows = computed(() => filterModels(offered(), query()));

  /* A draft's thinking pills belong to the route in view: its current model when
   * that row is here, otherwise the first row shown. Switching to DSH therefore
   * offers its declared levels before a model has been picked or a turn sent. */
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

  const thinkingLevels = computed(() => {
    if (props.hasThread) return { levels: availableThinkingLevels(), note: null as null | "afterFirstTurn" | "none" };
    const declared = declaredLevels(draftRouteInView() ?? props.current);
    if (declared === null) {
      return {
        levels: [] as string[],
        note: (catalogFetching() ? "loading" : "afterFirstTurn") as "loading" | "afterFirstTurn",
      };
    }
    return { levels: declared, note: declared.length === 0 ? ("none" as const) : null };
  });

  const emptyMessage = (): string => {
    if (catalogFetching()) return t("mobile.loadingModels");
    if (query().trim() !== "") return t("mobile.noModelsFound");
    if (rail() === "favorites") return t("mobile.noFavoriteModels");
    const activeRail = rail();
    if (activeRail !== "favorites") {
      const problem = catalogProblem(activeRail);
      if (problem !== null && problem !== "") return problem;
    }
    return t("mobile.noCatalogModels");
  };

  const title = (): string => {
    if (page() === "presets") return t("presets.title");
    if (page() === "permissions") return t("permissions.title");
    return t("model.choose");
  };

  const subtitle = (): string | undefined => {
    if (page() !== "models" || props.current === null) return undefined;
    return props.current.name;
  };

  const presetChoice = () => props.agentPreset();
  const hasFooterSettings = () => presetChoice() !== null || (props.hasThread && props.workOptions.length > 0);

  return (
    <IosSheet
      testID="model-picker"
      title={title()}
      subtitle={subtitle()}
      left={
        page() === "models" ? null : (
          <IosButton title={t("mobile.back")} action={() => page.set("models")} testID="model-picker-back" />
        )
      }
      right={(close) => <IosButton title={t("mobile.done")} action={close} testID="model-picker-done" />}
      close={props.onClose}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
      <View style={{ flex: 1, minHeight: 0 }}>
        <If when={page() === "presets"}>
          <PresetSubpage
            choice={presetChoice}
            onPick={(id) => {
              props.onPickAgentPreset(id);
              page.set("models");
            }}
          />
        </If>

        <If when={page() === "permissions"}>
          <PermissionsSubpage
            mode={props.workMode}
            options={props.workOptions}
            onPick={(mode) => {
              props.onPickWorkMode(mode);
              page.set("models");
            }}
          />
        </If>

        <If when={page() === "models"}>
          <View style={{ flex: 1, minHeight: 0 }}>
            <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
              <IosSearchBar
                testID="model-search"
                value={query()}
                onChange={(value) => query.set(value)}
                placeholder={t("model.search")}
              />
            </View>

            <Scroll horizontal style={{ flexGrow: 0, flexShrink: 0 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
                <FilterPill
                  testID="model-source-favorites"
                  label={t("model.favorites")}
                  selected={rail() === "favorites"}
                  onPress={() => {
                    hapticSelection();
                    rail.set("favorites");
                  }}
                  icon={<Icon src={starIcon} size={14} tint={rail() === "favorites" ? c().accent : c().muted} />}
                />
                <Each of={visibleAgents()} key={(id) => id}>
                  {(agent) => {
                    const mark = agentMark(agent());
                    const active = () => rail() === agent();
                    return (
                      <FilterPill
                        testID={`model-source-${agent()}`}
                        label={agentName(agent())}
                        selected={active()}
                        onPress={() => {
                          hapticSelection();
                          rail.set(agent());
                        }}
                        icon={<Icon src={mark.src} size={14} tint={mark.tint ?? null} />}
                      />
                    );
                  }}
                </Each>
              </View>
            </Scroll>

            <Scroll keyboardShouldPersistTaps="handled" style={{ flex: 1, minHeight: 0 }}>
              <View
                style={{
                  paddingHorizontal: 16,
                  paddingBottom: Math.max(20, insets().bottom + 12),
                  gap: 18,
                  maxWidth: 640,
                  width: "100%",
                  alignSelf: "center",
                }}
              >
                {thinkingLevels().levels.length > 0 || thinkingLevels().note !== null ? (
                  <IosSection title={t("model.thinking")}>
                    {thinkingLevels().levels.length > 0 ? (
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 12 }}>
                        <Each of={thinkingLevels().levels} key={(level) => level}>
                          {(level) => {
                            const selected = () => routeInViewIsCurrent() && props.currentLevel === level();
                            return (
                              <Button
                                testID={`thinking-level-${level()}`}
                                accessibilityLabel={thinkingLevelLabel(level())}
                                selected={selected()}
                                onPress={() => {
                                  hapticSelection();
                                  pickLevel(level());
                                }}
                                activeStyle={{ opacity: 0.55 }}
                                style={{
                                  height: 36,
                                  paddingHorizontal: 14,
                                  borderRadius: 999,
                                  backgroundColor: selected() ? c().accentTint : c().fill,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 5,
                                }}
                              >
                                {selected() ? <Icon src={checkIcon} size={13} tint={c().accent} /> : null}
                                <Text
                                  style={{
                                    fontSize: 14,
                                    fontWeight: selected() ? "600" : "500",
                                    color: selected() ? c().accent : c().text,
                                  }}
                                >
                                  {thinkingLevelLabel(level())}
                                </Text>
                              </Button>
                            );
                          }}
                        </Each>
                      </View>
                    ) : (
                      <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
                        <IosLabel size={13} tone="muted">
                          {thinkingLevels().note === "none"
                            ? t("model.noLevels")
                            : thinkingLevels().note === "loading"
                              ? t("model.loadingLevels")
                              : t("model.levelsAfterFirstTurn")}
                        </IosLabel>
                      </View>
                    )}
                  </IosSection>
                ) : null}

                <IosSection title={rail() === "favorites" ? t("model.favorites") : agentName(rail() as AgentKind)}>
                  {rows().length === 0 ? (
                    <View style={{ padding: 16 }}>
                      <IosLabel size={14} tone="muted" lines={4}>
                        {emptyMessage()}
                      </IosLabel>
                    </View>
                  ) : (
                    <View testID="model-list">
                      <Each of={rows()} key={(model) => `${model.agent}/${model.provider}/${model.id}`}>
                        {(entry, at) => {
                          const model = entry();
                          const mark = agentMark(model.agent);
                          const selected = () => isCurrentModel(model, props.current);
                          const favorite = () => isFavorite(model);
                          const showProvider = () => providerLabelsShown(model.agent);
                          return (
                            <View>
                              {at() === 0 ? null : <IosRule />}
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  minHeight: 52,
                                  paddingLeft: 14,
                                  paddingRight: 4,
                                  backgroundColor: selected() ? c().accentTint : "transparent",
                                }}
                              >
                                <Button
                                  testID={`model-row-${model.agent}-${model.provider}-${model.id}`}
                                  accessibilityLabel={model.name}
                                  selected={selected()}
                                  onPress={() => {
                                    hapticSelection();
                                    props.onPickModel(entry());
                                  }}
                                  activeStyle={{ opacity: 0.5 }}
                                  style={{ flex: 1, minWidth: 0, minHeight: 52, flexDirection: "row", alignItems: "center", gap: 10 }}
                                >
                                  <Icon src={mark.src} size={18} tint={mark.tint ?? null} style={{ flexShrink: 0 }} />
                                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                    <Text
                                      style={{
                                        color: c().text,
                                        fontSize: 16,
                                        fontWeight: selected() ? "600" : "400",
                                        numberOfLines: 1,
                                        textOverflow: "ellipsis",
                                      }}
                                    >
                                      {model.name}
                                    </Text>
                                    {showProvider() ? (
                                      <Text style={{ color: c().muted, fontSize: 12, numberOfLines: 1 }}>
                                        {model.provider}
                                      </Text>
                                    ) : null}
                                  </View>
                                  {selected() ? (
                                    <Icon src={checkIcon} size={16} tint={c().accent} style={{ flexShrink: 0 }} />
                                  ) : null}
                                </Button>
                                <Button
                                  testID={`model-favorite-${model.agent}-${model.provider}-${model.id}`}
                                  accessibilityLabel={favorite() ? t("model.removeFavorite") : t("model.addFavorite")}
                                  onPress={() => {
                                    hapticSelection();
                                    toggleFavorite(model);
                                  }}
                                  activeStyle={{ opacity: 0.4 }}
                                  style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
                                >
                                  <Icon
                                    src={favorite() ? starFilledIcon : starIcon}
                                    size={16}
                                    tint={favorite() ? palette.warning : c().dim}
                                  />
                                </Button>
                              </View>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  )}
                </IosSection>
              </View>
            </Scroll>

            {hasFooterSettings() ? (
              <View
                style={{
                  borderTopWidth: 0.5,
                  borderTopColor: c().separator,
                  backgroundColor: c().card,
                  paddingBottom: Math.max(8, insets().bottom),
                }}
              >
                {presetChoice() !== null ? (
                  <IosLinkRow
                    testID="picker-agent-preset"
                    title={t("presets.title")}
                    value={presetLabel(presetChoice()?.current ?? null) || t("common.unknown")}
                    disabled={!(presetChoice()?.editable ?? false)}
                    action={() => page.set("presets")}
                  />
                ) : null}
                {presetChoice() !== null && props.hasThread && props.workOptions.length > 0 ? <IosRule /> : null}
                {props.hasThread && props.workOptions.length > 0 ? (
                  <IosLinkRow
                    testID="picker-permissions"
                    title={t("permissions.title")}
                    value={modeLabel(workModeOption(props.workMode(), props.agent))}
                    action={() => page.set("permissions")}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        </If>
      </View>
    </IosSheet>
  );
}

function FilterPill(props: {
  testID: string;
  label: string;
  selected: boolean;
  onPress: () => void;
  icon: JSX.Element;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      selected={props.selected}
      onPress={props.onPress}
      activeStyle={{ opacity: 0.6 }}
      style={{
        height: 36,
        paddingHorizontal: 14,
        borderRadius: 999,
        backgroundColor: props.selected ? c().accentTint : c().card,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
      }}
    >
      {props.icon}
      <Text
        style={{
          fontSize: 14,
          fontWeight: props.selected ? "600" : "500",
          color: props.selected ? c().accent : c().text,
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

function PresetSubpage(props: { choice: () => AgentPresetChoice | null; onPick: (preset: string) => void }) {
  const options = () => props.choice()?.options ?? [];
  const current = () => props.choice()?.current ?? null;
  return (
    <IosForm>
      <IosSection title={t("presets.title")}>
        {options().length === 0 ? (
          <View style={{ padding: 16 }}>
            <IosLabel size={14} tone="muted">
              {agentPresetsFetching() ? t("presets.loading") : (agentPresetProblem() ?? t("presets.empty"))}
            </IosLabel>
          </View>
        ) : (
          <Each of={options()} key={(preset) => preset.id}>
            {(preset, index) => {
              const item: AgentPreset = preset();
              const broken = item.broken !== null;
              return (
                <View>
                  {index() === 0 ? null : <IosRule />}
                  <IosChoiceRow
                    testID={`agent-preset-option-${item.id}`}
                    title={presetLabel(item.id)}
                    detail={item.broken ?? item.description ?? undefined}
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
      </IosSection>
    </IosForm>
  );
}

function PermissionsSubpage(props: {
  mode: () => PermissionMode;
  options: PermissionOption[];
  onPick: (mode: PermissionMode) => void;
}) {
  /* gateWorkModePick holds a DSH unconfined preset for the confirmation
   * rendered at the shell root beside this subpage; safe picks go straight through. */
  return (
    <IosForm>
      <IosSection title={t("permissions.title")}>
        <Each of={props.options} key={(option) => option.mode}>
          {(entry, index) => {
            const option = entry();
            const selected = () => option.mode === props.mode();
            return (
              <View>
                {index() === 0 ? null : <IosRule />}
                <Button
                  testID={`permission-option-${option.mode}`}
                  accessibilityLabel={modeLabel(option)}
                  selected={selected()}
                  onPress={() => {
                    hapticSelection();
                    gateWorkModePick(option, props.onPick);
                  }}
                  activeStyle={{ backgroundColor: c().fill }}
                  style={{ minHeight: 56, paddingHorizontal: 16, paddingVertical: 10, justifyContent: "center" }}
                >
                  <IosRow>
                    <Icon src={option.icon} size={18} tint={selected() ? c().accent : c().muted} style={{ flexShrink: 0 }} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <IosLabel size={16} lines={1}>
                        {modeLabel(option)}
                      </IosLabel>
                      {modeDescription(option) !== "" ? (
                        <IosLabel size={12} tone="muted" lines={2}>
                          {modeDescription(option)}
                        </IosLabel>
                      ) : null}
                    </View>
                    {selected() ? <Icon src={checkIcon} size={16} tint={c().accent} style={{ flexShrink: 0 }} /> : null}
                  </IosRow>
                </Button>
              </View>
            );
          }}
        </Each>
      </IosSection>
    </IosForm>
  );
}
