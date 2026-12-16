/**
 * The composition a harness session is built from — `standard`, `ptc`, `minimal`, …
 *
 * A preset is not a permission: it decides which plugins (and so which tools) the
 * session is composed of. `ptc`, for instance, runs tools through `run_code`
 * programs instead of calling them one by one, so the same prompt can produce a
 * different transcript under a different preset.
 *
 * The roster belongs to the harness host and the selection to its session: the
 * daemon reports both (`pi.availableAgentPresets`), and the host only accepts a
 * recomposition before a session has started its first turn. Which is why the
 * control is drawn from the answer rather than remembered here: a window's copy
 * would disagree with the session the moment another one changed it.
 */

import { Overlay, Text, View, computed, effect, keymap, signal } from "nsh";
import { Icon } from "./ui";
import type { ViewRef } from "nsh";
import { palette } from "./theme";
import { EASE, MOTION, duration } from "./motion";
import { t } from "nsh/i18n";
import type { TranslationKey } from "nsh/i18n";

import checkIcon from "../assets/icons/check.svg";
import chevronDownIcon from "../assets/icons/chevron-down.svg";

/** One composition the host can build, as its roster describes it. */
export type AgentPreset = {
  id: string;
  name: string;
  description: string | null;
  /** Whether a session that names no preset composes this one. */
  isDefault: boolean;
  /** Why it cannot compose a session, when the host says. */
  broken: string | null;
};

/** What the picker's footer draws: the composition this thread runs or will run,
 * the ones the host can build, and whether changing it would still take. */
export type AgentPresetChoice = {
  current: string | null;
  options: AgentPreset[];
  /** A session that has started its first turn keeps its composition. */
  editable: boolean;
};

/** The harness host's roster, as it last answered. */
const catalog = signal<AgentPreset[]>([]);
/** The composition the session on screen was built from, once the host said. */
const selected = signal<string | null>(null);
/** Why the host could not name its presets, when it could not. */
const problem = signal<string | null>(null);
/** The roster is being asked for: an empty list then means loading, not none. */
const fetching = signal(false);

export function availableAgentPresets(): AgentPreset[] {
  return catalog();
}

export function selectedAgentPreset(): string | null {
  return selected();
}

export function agentPresetProblem(): string | null {
  return problem();
}

export function agentPresetsFetching(): boolean {
  return fetching();
}

/** The composition a session that names none would get, as the roster marks it. */
export function defaultAgentPreset(): string | null {
  return catalog().find((preset) => preset.isDefault)?.id ?? null;
}

export function presetById(id: string | null): AgentPreset | null {
  return id === null ? null : catalog().find((preset) => preset.id === id) ?? null;
}

/** The ids this profile ships, in the casing a person reads them in. A host that
 * publishes a name wins over this; one that does not (this one) still gets a word
 * rather than a lowercase id. */
const KNOWN_IDS: Record<string, string> = {
  standard: "Standard",
  ptc: "PTC",
  minimal: "Minimal",
  cordis: "Cordis",
};

/** What a preset is called: the host's own name, then this build's word for an id it
 * knows, then the id itself. */
export function presetLabel(id: string | null): string {
  if (id === null || id === "") return "";
  const preset = presetById(id);
  if (preset !== null && preset.name !== preset.id) return preset.name;
  return KNOWN_IDS[id] ?? id;
}

/** The shipped compositions publish a name, not a description: the host's own
 * clients localize their copy, and so does this one. A composition a person
 * authored owns its description, and that wins. */
const KNOWN_DESCRIPTION_KEYS: Record<string, TranslationKey> = {
  standard: "presets.standardDescription",
  ptc: "presets.ptcDescription",
  minimal: "presets.minimalDescription",
  cordis: "presets.cordisDescription",
};

function presetDescription(preset: AgentPreset): string | null {
  if (preset.description !== null) return preset.description;
  const key = KNOWN_DESCRIPTION_KEYS[preset.id];
  return key === undefined ? null : t(key);
}

/** Folds a `pi.availableAgentPresets` answer: `{ presets, selected, problem }`. */
export function noteAgentPresets(raw: unknown): void {
  fetching.set(false);
  if (typeof raw !== "object" || raw === null) return;
  const answer = raw as { presets?: unknown; selected?: unknown; problem?: unknown };
  const rows = answer.presets;
  const parsed: AgentPreset[] = [];
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (typeof row !== "object" || row === null) continue;
      const entry = row as {
        id?: unknown;
        name?: unknown;
        description?: unknown;
        isDefault?: unknown;
        broken?: unknown;
      };
      if (typeof entry.id !== "string" || entry.id === "") continue;
      parsed.push({
        id: entry.id,
        name: typeof entry.name === "string" && entry.name !== "" ? entry.name : entry.id,
        description: typeof entry.description === "string" && entry.description !== "" ? entry.description : null,
        isDefault: entry.isDefault === true,
        broken: typeof entry.broken === "string" && entry.broken !== "" ? entry.broken : null,
      });
    }
  }
  catalog.set(parsed);
  selected.set(typeof answer.selected === "string" && answer.selected !== "" ? answer.selected : null);
  problem.set(typeof answer.problem === "string" && answer.problem !== "" ? answer.problem : null);
}

/** Drops what one session reported, so another thread cannot show it. */
export function clearAgentPresets(): void {
  catalog.set([]);
  selected.set(null);
  problem.set(null);
  fetching.set(false);
}

/** A roster request is on its way; the footer says so instead of "none". */
export function beginAgentPresetsRead(): void {
  fetching.set(true);
}

/** The request failed rather than answering: the reason is what the selector says. */
export function failAgentPresets(reason: string): void {
  fetching.set(false);
  catalog.set([]);
  selected.set(null);
  problem.set(reason);
}

/** Which trigger has the selector open, or none. */
export const agentPresetsMenu = signal<string | null>(null);

export function closeAgentPresetsMenu(): void {
  agentPresetsMenu.set(null);
}

/** The footer control: the composition this thread runs, opening the host's roster.
 * A session past its first turn keeps what it has, so the control says that rather
 * than pretending a change would take. */
export function AgentPresetControl(props: {
  choice: () => AgentPresetChoice | null;
  anchor: (node: ViewRef) => void;
  testID?: string;
}) {
  return (
    <View
      ref={props.anchor}
      testID={props.testID ?? "agent-preset"}
      accessibilityLabel={t("presets.choose")}
      onPress={() => {
        const choice = props.choice();
        if (choice === null || !choice.editable) return;
        agentPresetsMenu.set(agentPresetsMenu() === "picker" ? null : "picker");
      }}
      hoverStyle={{ backgroundColor: props.choice()?.editable ? palette.accent : "transparent" }}
      style={{
        height: 28,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 8,
        borderRadius: 6,
      }}
    >
      <Text
        testID="agent-preset-label"
        style={{
          color: props.choice()?.editable ? palette.foreground : palette.mutedForeground,
          fontSize: 12,
          maxWidth: 140,
          overflow: "hidden",
          textOverflow: "ellipsis",
          numberOfLines: 1,
        }}
      >
        {presetLabel(props.choice()?.current ?? null) || t("presets.title")}
      </Text>
      <If when={props.choice()?.editable}>
        <Icon
          src={chevronDownIcon}
          size={12}
          tint={palette.mutedForeground}
          style={{ flexShrink: 0, transform: "rotate(180deg)" }}
        />
      </If>
    </View>
  );
}

const WIDTH = 288;
const RADIUS = 10;

/** The host's roster, placed against the footer control. A pick closes the sheet
 * before it changes anything, so the control it was anchored to is never chasing a
 * value that moved with it. */
export function AgentPresetsPopover(props: {
  anchor: ViewRef | null;
  choice: () => AgentPresetChoice | null;
  onPick: (preset: string) => void;
  onClose: () => void;
  closing?: () => boolean;
}) {
  return (
    <Overlay
      anchor={props.anchor}
      placement="top"
      align="start"
      offset={8}
      margin={16}
      closing={props.closing?.() ?? false}
      onPressOutside={props.onClose}
      testID="agent-presets-menu"
      style={{
        width: WIDTH,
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
      <PresetRows
        closing={props.closing}
        choice={props.choice}
        onPick={(preset) => {
          props.onClose();
          props.onPick(preset);
        }}
      />
    </Overlay>
  );
}

function PresetRows(props: { choice: () => AgentPresetChoice | null; onPick: (preset: string) => void; closing?: () => boolean }) {
  const options = computed(() => props.choice()?.options ?? []);
  const current = computed(() => props.choice()?.current ?? null);
  /** The row the keys are on. A fresh open starts on the composition the session
   * runs, as the model picker starts on the thread's model; a roster that arrives
   * after the open leaves the cursor at the top until it has rows. */
  const highlighted = signal<number | null>(null);
  const at = computed(() => {
    const shown = options();
    const fallback = shown.findIndex((preset) => preset.id === current());
    const row = highlighted() ?? (fallback >= 0 ? fallback : 0);
    return Math.min(row, Math.max(shown.length - 1, 0));
  });

  /* The same keys the picker takes while it is open: the arrows move, Return
   * picks. A composition the host marked broken is shown with its reason but is
   * not a pick; the handlers read the row when they run. */
  effect(() => {
    if (props.closing?.() === true) return;
    const shown = options();
    if (shown.length === 0) return;
    const offUp = keymap.bind("up", () => highlighted.set(Math.max(at() - 1, 0)), { when: "always" });
    const offDown = keymap.bind("down", () => highlighted.set(Math.min(at() + 1, shown.length - 1)), {
      when: "always",
    });
    const offPick = keymap.bind(
      "enter",
      () => {
        const preset = shown[at()];
        if (preset.broken === null) props.onPick(preset.id);
      },
      { when: "always" },
    );
    return () => {
      offUp();
      offDown();
      offPick();
    };
  });

  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 6, gap: 2 }}>
      <Text style={{ color: palette.mutedForeground, fontSize: 12, fontWeight: "500", paddingHorizontal: 8, paddingBottom: 4 }}>
        {t("presets.title")}
      </Text>
      <If when={options().length === 0}>
        <Text style={{ color: palette.mutedForeground, fontSize: 12, paddingHorizontal: 8, paddingVertical: 6 }}>
          {agentPresetsFetching() ? t("presets.loading") : (agentPresetProblem() ?? t("presets.empty"))}
        </Text>
      </If>
      <Each of={options()} key={(preset) => preset.id}>
        {(entry, index) => {
          const preset = entry();
          const chosen = () => preset.id === current();
          const broken = preset.broken !== null;
          /** The host's reason owns the second line: it is why the row cannot be
           * picked, which the description would otherwise hide. */
          const note = () => preset.broken ?? presetDescription(preset);
          return (
            <View
              testID={`agent-preset-option-${preset.id}`}
              accessibilityLabel={presetLabel(preset.id)}
              onPress={() => {
                if (!broken) props.onPick(preset.id);
              }}
              onMouseEnter={() => highlighted.set(index())}
              hoverStyle={{ backgroundColor: broken ? "transparent" : palette.accent }}
              style={{
                minHeight: 34,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderRadius: 6,
                backgroundColor: at() === index() ? palette.accent : "transparent",
              }}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text
                  style={{
                    color: broken ? palette.mutedForeground : palette.foreground,
                    fontSize: 14,
                    numberOfLines: 1,
                  }}
                >
                  {presetLabel(preset.id)}
                </Text>
                <If when={note() !== null}>
                  <Text
                    testID={`agent-preset-description-${preset.id}`}
                    style={{ color: palette.mutedForeground, fontSize: 12, numberOfLines: 2 }}
                  >
                    {note() ?? ""}
                  </Text>
                </If>
              </View>
              <If when={chosen()}>
                <Icon
                  accessibilityLabel={t("presets.current")}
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
    </View>
  );
}
