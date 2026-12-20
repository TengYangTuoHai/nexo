/**
 * Android Material 3 Model Picker bottom sheet.
 *
 * Uses M3SearchBar, horizontal M3FilterChips for Favorites & Agents, M3
 * thinking-level chips, ripple list rows with favorite star icon buttons, and
 * clean in-sheet subpages for Work mode and Permissions.
 */

import { Scroll, Text, View, computed, safeAreaInsets, signal } from "nsh";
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
  modeDescription,
  modeLabel,
  workModeOption,
  type PermissionMode,
  type PermissionOption,
} from "../../permissions";
import { m3, palette } from "../../theme";
import { Icon } from "../../ui";
import {
  M3ChoiceItem,
  M3Divider,
  M3FilterChip,
  M3IconButton,
  M3ListItem,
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
  onClose: () => void;
};

function isCurrentModel(entry: CatalogModel, current: ThreadModel | null): boolean {
  if (current === null) return false;
  return entry.provider === current.provider && entry.id === current.id;
}

export function AndroidModelPickerSheet(props: AndroidModelPickerSheetProps) {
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

  const thinkingLevels = computed(() => {
    if (props.hasThread) return { levels: availableThinkingLevels(), note: null as null | "afterFirstTurn" | "none" };
    const declared = declaredLevels(props.current);
    if (declared === null) return { levels: [] as string[], note: "afterFirstTurn" as const };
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

  const presetChoice = () => props.agentPreset();

  return (
    <M3Sheet
      testID="model-picker"
      title={title()}
      onBack={page() === "models" ? undefined : () => page.set("models")}
      close={props.onClose}
      detents={["medium", "large"]}
      defaultDetent="large"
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
            page.set("models");
          }}
        />
      ) : (
        <View style={{ flex: 1, minHeight: 0 }}>
          <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
            <M3SearchBar
              testID="model-search"
              value={query()}
              onChange={(value) => query.set(value)}
              placeholder={t("model.search")}
            />
          </View>

          <Scroll horizontal style={{ flexGrow: 0, flexShrink: 0 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
              <M3FilterChip
                testID="model-source-favorites"
                label={t("model.favorites")}
                selected={rail() === "favorites"}
                onPress={() => rail.set("favorites")}
                icon={<Icon src={starIcon} size={15} tint={rail() === "favorites" ? m3.onSecondaryContainer : m3.onSurfaceVariant} />}
              />
              <Each of={visibleAgents()} key={(id) => id}>
                {(agent) => {
                  const mark = agentMark(agent());
                  const active = () => rail() === agent();
                  return (
                    <M3FilterChip
                      testID={`model-source-${agent()}`}
                      label={agentName(agent())}
                      selected={active()}
                      onPress={() => rail.set(agent())}
                      icon={<Icon src={mark.src} size={15} tint={mark.tint ?? null} />}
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
                paddingBottom: Math.max(28, insets().bottom + 20),
                gap: 16,
                maxWidth: 680,
                width: "100%",
                alignSelf: "center",
              }}
            >
              {thinkingLevels().levels.length > 0 || thinkingLevels().note !== null ? (
                <M3Section title={t("model.thinking")}>
                  {thinkingLevels().levels.length > 0 ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 14 }}>
                      <Each of={thinkingLevels().levels} key={(level) => level}>
                        {(level) => {
                          const selected = () => props.currentLevel === level();
                          return (
                            <M3FilterChip
                              testID={`thinking-level-${level()}`}
                              label={thinkingLevelLabel(level())}
                              selected={selected()}
                              onPress={() => props.onPickLevel(level())}
                            />
                          );
                        }}
                      </Each>
                    </View>
                  ) : (
                    <View style={{ padding: 16 }}>
                      <M3Text size={13} color={m3.onSurfaceVariant}>
                        {thinkingLevels().note === "none" ? t("model.noLevels") : t("model.levelsAfterFirstTurn")}
                      </M3Text>
                    </View>
                  )}
                </M3Section>
              ) : null}

              <M3Section title={rail() === "favorites" ? t("model.favorites") : agentName(rail() as AgentKind)}>
                {rows().length === 0 ? (
                  <View style={{ padding: 16 }}>
                    <M3Text color={m3.onSurfaceVariant} lines={4}>
                      {emptyMessage()}
                    </M3Text>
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
                            {at() === 0 ? null : <M3Divider />}
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                minHeight: 56,
                                paddingLeft: 4,
                                paddingRight: 4,
                                backgroundColor: selected() ? m3.secondaryContainer : "transparent",
                              }}
                            >
                              <Button
                                testID={`model-row-${model.agent}-${model.provider}-${model.id}`}
                                accessibilityLabel={model.name}
                                selected={selected()}
                                onPress={() => props.onPickModel(entry())}
                                android={{ ripple: m3Ripple(false) }}
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  minHeight: 56,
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
                                  {showProvider() ? (
                                    <Text
                                      style={{
                                        color: selected() ? m3.onSecondaryContainer : m3.onSurfaceVariant,
                                        fontSize: 12,
                                        numberOfLines: 1,
                                      }}
                                    >
                                      {model.provider}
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

              {presetChoice() !== null || (props.hasThread && props.workOptions.length > 0) ? (
                <M3Section>
                  {presetChoice() !== null ? (
                    <M3ListItem
                      testID="picker-agent-preset"
                      headline={t("presets.title")}
                      supportingText={presetLabel(presetChoice()?.current ?? null) || t("common.unknown")}
                      disabled={!(presetChoice()?.editable ?? false)}
                      onPress={() => page.set("presets")}
                    />
                  ) : null}
                  {presetChoice() !== null && props.hasThread && props.workOptions.length > 0 ? <M3Divider /> : null}
                  {props.hasThread && props.workOptions.length > 0 ? (
                    <M3ListItem
                      testID="picker-permissions"
                      headline={t("permissions.title")}
                      supportingText={modeLabel(workModeOption(props.workMode()))}
                      onPress={() => page.set("permissions")}
                    />
                  ) : null}
                </M3Section>
              ) : null}
            </View>
          </Scroll>
        </View>
      )}
      </View>
    </M3Sheet>
  );
}

function PresetSubpage(props: { choice: () => AgentPresetChoice | null; onPick: (preset: string) => void }) {
  const options = () => props.choice()?.options ?? [];
  const current = () => props.choice()?.current ?? null;
  return (
    <M3ScrollForm>
      <M3Section title={t("presets.title")}>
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
}) {
  return (
    <M3ScrollForm>
      <M3Section title={t("permissions.title")}>
        <Each of={props.options} key={(option) => option.mode}>
          {(entry, index) => {
            const option = entry();
            const selected = () => option.mode === props.mode();
            return (
              <View>
                {index() === 0 ? null : <M3Divider />}
                <M3ChoiceItem
                  testID={`permission-option-${option.mode}`}
                  headline={modeLabel(option)}
                  supportingText={modeDescription(option) || undefined}
                  leading={
                    <Icon
                      src={option.icon}
                      size={20}
                      tint={selected() ? m3.primary : m3.onSurfaceVariant}
                    />
                  }
                  selected={selected()}
                  onPress={() => props.onPick(option.mode)}
                />
              </View>
            );
          }}
        </Each>
      </M3Section>
    </M3ScrollForm>
  );
}
