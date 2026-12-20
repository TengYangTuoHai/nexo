/**
 * The phone's model picker: a bottom/page sheet for choosing the agent, model,
 * thinking level, work mode (harness preset) and permission mode.
 *
 * The desktop's 3-column 560pt popover cannot fit on a phone screen, so the
 * mobile shell renders the same model catalog and controls in a touch-friendly
 * sheet with horizontal agent pills, search, inline thinking-level chips, and
 * sub-pages for agent preset and permissions.
 */

import { Scroll, Text, View, computed, safeAreaInsets, signal } from "nsh";
import type { JSX } from "nsh";
import { Button, Input } from "nsh/base";
import { t } from "nsh/i18n";
import type { AgentKind } from "../protocol";
import type { ThreadModel } from "../threads";
import { AGENT_CHOICES, agentMark, agentName } from "../agents";
import {
  agentPresetProblem,
  agentPresetsFetching,
  presetLabel,
  type AgentPreset,
  type AgentPresetChoice,
} from "../agentPresets";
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
} from "../modelCatalog";
import { isFavorite, toggleFavorite } from "../modelFavorites";
import {
  modeDescription,
  modeLabel,
  workModeOption,
  type PermissionMode,
  type PermissionOption,
} from "../permissions";
import { palette } from "../theme";
import { Icon } from "../ui";
import {
  ButtonText,
  ChoiceRow,
  Form,
  Label,
  LinkRow,
  Row,
  Rule,
  Section,
  SheetScreen,
  c,
} from "./components";
import checkIcon from "../../assets/icons/check.svg";
import searchIcon from "../../assets/icons/search.svg";
import starIcon from "../../assets/icons/star.svg";
import starFilledIcon from "../../assets/icons/star-filled.svg";
import xIcon from "../../assets/icons/x.svg";

type PickerPage = "models" | "presets" | "permissions";

export type ModelPickerSheetProps = {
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

export function ModelPickerSheet(props: ModelPickerSheetProps) {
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
    <SheetScreen
      testID="model-picker"
      title={title()}
      left={page() === "models" ? null : <ButtonText title={t("mobile.back")} action={() => page.set("models")} testID="model-picker-back" />}
      right={(close) => <ButtonText title={t("mobile.done")} action={close} testID="model-picker-done" />}
      close={props.onClose}
      onBack={page() === "models" ? undefined : () => page.set("models")}
      detents={["medium", "large"]}
      defaultDetent="large"
    >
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
          {/* Search input */}
          <View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 10 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                height: 38,
                borderRadius: 10,
                paddingHorizontal: 10,
                backgroundColor: c().card,
                borderWidth: 1,
                borderColor: c().border,
              }}
            >
              <Icon src={searchIcon} size={16} tint={c().dim} style={{ flexShrink: 0 }} />
              <Input
                testID="model-search"
                value={query()}
                onChange={(event) => query.set(event.value)}
                placeholder={t("model.search")}
                autoCorrect={false}
                style={{
                  flex: 1,
                  height: 36,
                  color: c().text,
                  placeholderColor: c().dim,
                  fontSize: 15,
                  backgroundColor: "transparent",
                  borderWidth: 0,
                  padding: 0,
                }}
              />
              {query().length > 0 ? (
                <Button accessibilityLabel={t("sidebar.clearSearch")} onPress={() => query.set("")} style={{ padding: 4 }}>
                  <Icon src={xIcon} size={14} tint={c().dim} />
                </Button>
              ) : null}
            </View>
          </View>

          {/* Horizontal agent / favorites filter strip */}
          <Scroll horizontal style={{ flexGrow: 0, flexShrink: 0 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 10 }}>
              <AgentPill
                testID="model-source-favorites"
                label={t("model.favorites")}
                selected={rail() === "favorites"}
                onPress={() => rail.set("favorites")}
                icon={<Icon src={starIcon} size={14} tint={rail() === "favorites" ? palette.onData : c().text} />}
              />
              <Each of={visibleAgents()} key={(id) => id}>
                {(agent) => {
                  const mark = agentMark(agent());
                  const active = () => rail() === agent();
                  return (
                    <AgentPill
                      testID={`model-source-${agent()}`}
                      label={agentName(agent())}
                      selected={active()}
                      onPress={() => rail.set(agent())}
                      icon={<Icon src={mark.src} size={14} tint={mark.tint ?? null} />}
                    />
                  );
                }}
              </Each>
            </View>
          </Scroll>

          <Scroll keyboardShouldPersistTaps="handled" style={{ flex: 1, minHeight: 0 }}>
            <View style={{ paddingHorizontal: 16, paddingBottom: Math.max(28, insets().bottom + 20), gap: 16 }}>
              {/* Thinking levels */}
              {thinkingLevels().levels.length > 0 || thinkingLevels().note !== null ? (
                <Section title={t("model.thinking")}>
                  {thinkingLevels().levels.length > 0 ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 12 }}>
                      <Each of={thinkingLevels().levels} key={(level) => level}>
                        {(level) => {
                          const selected = () => props.currentLevel === level();
                          return (
                            <Button
                              testID={`thinking-level-${level()}`}
                              accessibilityLabel={thinkingLevelLabel(level())}
                              selected={selected()}
                              onPress={() => props.onPickLevel(level())}
                              activeStyle={{ opacity: 0.5 }}
                              style={{
                                minHeight: 34,
                                paddingHorizontal: 12,
                                borderRadius: 9,
                                borderWidth: 1,
                                borderColor: selected() ? c().accent : c().border,
                                backgroundColor: selected() ? c().accent : palette.muted,
                                justifyContent: "center",
                                alignItems: "center",
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 13,
                                  fontWeight: selected() ? "600" : "400",
                                  color: selected() ? palette.onData : c().text,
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
                      <Label size={13} tone="muted">
                        {thinkingLevels().note === "none" ? t("model.noLevels") : t("model.levelsAfterFirstTurn")}
                      </Label>
                    </View>
                  )}
                </Section>
              ) : null}

              {/* Models list */}
              <Section title={rail() === "favorites" ? t("model.favorites") : agentName(rail() as AgentKind)}>
                {rows().length === 0 ? (
                  <View style={{ padding: 16 }}>
                    <Label size={14} tone="muted" lines={4}>
                      {emptyMessage()}
                    </Label>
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
                            {at() === 0 ? null : <Rule />}
                            <View style={{ flexDirection: "row", alignItems: "center", minHeight: 50, paddingLeft: 14, paddingRight: 8 }}>
                              <Button
                                testID={`model-row-${model.agent}-${model.provider}-${model.id}`}
                                accessibilityLabel={model.name}
                                selected={selected()}
                                onPress={() => props.onPickModel(entry())}
                                activeStyle={{ opacity: 0.5 }}
                                style={{ flex: 1, minWidth: 0, minHeight: 50, flexDirection: "row", alignItems: "center", gap: 10 }}
                              >
                                <Icon src={mark.src} size={18} tint={mark.tint ?? null} style={{ flexShrink: 0 }} />
                                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                  <Text style={{ color: c().text, fontSize: 15, fontWeight: selected() ? "600" : "400", numberOfLines: 1, textOverflow: "ellipsis" }}>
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
                                onPress={() => toggleFavorite(model)}
                                activeStyle={{ opacity: 0.4 }}
                                style={{ width: 38, height: 38, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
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
              </Section>

              {/* Agent preset & permissions */}
              {presetChoice() !== null || (props.hasThread && props.workOptions.length > 0) ? (
                <Section>
                  {presetChoice() !== null ? (
                    <LinkRow
                      testID="picker-agent-preset"
                      title={t("presets.title")}
                      value={presetLabel(presetChoice()?.current ?? null) || t("common.unknown")}
                      disabled={!(presetChoice()?.editable ?? false)}
                      action={() => page.set("presets")}
                    />
                  ) : null}
                  {presetChoice() !== null && props.hasThread && props.workOptions.length > 0 ? <Rule /> : null}
                  {props.hasThread && props.workOptions.length > 0 ? (
                    <LinkRow
                      testID="picker-permissions"
                      title={t("permissions.title")}
                      value={modeLabel(workModeOption(props.workMode()))}
                      action={() => page.set("permissions")}
                    />
                  ) : null}
                </Section>
              ) : null}
            </View>
          </Scroll>
        </View>
      )}
    </SheetScreen>
  );
}

function AgentPill(props: {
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
      activeStyle={{ opacity: 0.5 }}
      style={{
        height: 34,
        paddingHorizontal: 12,
        borderRadius: 17,
        borderWidth: 1,
        borderColor: props.selected ? c().accent : c().border,
        backgroundColor: props.selected ? c().accent : c().card,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
      }}
    >
      {props.icon}
      <Text
        style={{
          fontSize: 13,
          fontWeight: props.selected ? "600" : "500",
          color: props.selected ? palette.onData : c().text,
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
    <Form>
      <Section title={t("presets.title")}>
        {options().length === 0 ? (
          <View style={{ padding: 16 }}>
            <Label size={14} tone="muted">
              {agentPresetsFetching() ? t("presets.loading") : (agentPresetProblem() ?? t("presets.empty"))}
            </Label>
          </View>
        ) : (
          <Each of={options()} key={(preset) => preset.id}>
            {(preset, index) => {
              const item: AgentPreset = preset();
              const broken = item.broken !== null;
              return (
                <View>
                  {index() === 0 ? null : <Rule />}
                  <ChoiceRow
                    testID={`agent-preset-option-${item.id}`}
                    title={presetLabel(item.id)}
                    detail={item.broken ?? item.description ?? undefined}
                    selected={current() === item.id}
                    onPress={() => {
                      if (!broken) props.onPick(item.id);
                    }}
                  />
                </View>
              );
            }}
          </Each>
        )}
      </Section>
    </Form>
  );
}

function PermissionsSubpage(props: {
  mode: () => PermissionMode;
  options: PermissionOption[];
  onPick: (mode: PermissionMode) => void;
}) {
  return (
    <Form>
      <Section title={t("permissions.title")}>
        <Each of={props.options} key={(option) => option.mode}>
          {(entry, index) => {
            const option = entry();
            const selected = () => option.mode === props.mode();
            return (
              <View>
                {index() === 0 ? null : <Rule />}
                <Button
                  testID={`permission-option-${option.mode}`}
                  accessibilityLabel={modeLabel(option)}
                  selected={selected()}
                  onPress={() => props.onPick(option.mode)}
                  activeStyle={{ opacity: 0.5 }}
                  style={{ minHeight: 56, paddingHorizontal: 16, paddingVertical: 10, justifyContent: "center" }}
                >
                  <Row>
                    <Icon src={option.icon} size={18} tint={selected() ? c().accent : c().muted} style={{ flexShrink: 0 }} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Label size={16} lines={1}>{modeLabel(option)}</Label>
                      {modeDescription(option) !== "" ? (
                        <Label size={12} tone="muted" lines={2}>{modeDescription(option)}</Label>
                      ) : null}
                    </View>
                    {selected() ? <Icon src={checkIcon} size={16} tint={c().accent} style={{ flexShrink: 0 }} /> : null}
                  </Row>
                </Button>
              </View>
            );
          }}
        </Each>
      </Section>
    </Form>
  );
}
