/**
 * The access permission control: the thread's work modes in a menu, opened from
 * the composer's permission chip or the model picker's footer.
 *
 * The menu draws the agent's catalog as rows — the mode's mark, its name and
 * what choosing it does — the way the composition menu draws its own list, and
 * the check marks the mode the thread runs.
 *
 * The *modes* belong to the thread's agent, and the daemon reports them: Pi's are
 * T3 Code's own three (minus `auto`, a provider's review neither agent has), and a
 * DeepSeek Harness host names its permission presets — `read-only`,
 * `workspace-write`, `danger-full-access` — which bundle a sandbox mode with an
 * approval policy; omp names its four approval tiers. The *value* is the thread's
 * and lives on its row, because it decides what the daemon allows without asking:
 * `sessionPreference` only carries the last pick into a new thread's first
 * submission, rather than keeping a second copy of a live thread's answer.
 *
 * This module draws the control and reports what was picked; the caller owns where
 * that is written and which modes the thread's agent offers.
 *
 * Both triggers open the same popover, and a pick closes it before the mode
 * changes, so a chip that appears or goes with the new mode is never the anchor
 * the open selector is chasing.
 */

import { Image, Overlay, Text, View, computed, effect, keymap, signal } from "nsh";
import type { ImageAsset, ViewRef } from "nsh";
import { palette } from "./theme";
import { t } from "nsh/i18n";
import type { TranslationKey } from "nsh/i18n";
import type { AgentKind, WorkMode } from "./protocol";

import checkIcon from "../assets/icons/check.svg";
import lockIcon from "../assets/icons/lock.svg";
import penLineIcon from "../assets/icons/pen-line.svg";
import shieldOffIcon from "../assets/icons/shield-off.svg";

/** The protocol's own word for the mode, under the name this UI has used for it. */
export type PermissionMode = WorkMode;

/** One selectable mode, as the daemon described it plus the mark this UI draws. */
export type PermissionOption = {
  mode: PermissionMode;
  label: string;
  description: string;
  icon: ImageAsset;
};

/** What a thread runs with when nothing else is known: T3 Code's
 * `defaultRuntimeMode`, and the mode the composer does not show a chip for. */
export const defaultPermissionMode: PermissionMode = "fullAccess";

/** What a fresh thread of this agent starts with, matching the daemon's shipped
 * catalog. A draft has no row to ask, so its control still needs a true label. */
export function defaultWorkModeFor(agent: AgentKind): PermissionMode {
  if (agent === "dsh" || agent === "codex") return "workspace-write";
  if (agent === "claude") return "default";
  if (agent === "omp") return "write";
  return defaultPermissionMode;
}

/** The marks a mode is drawn with.
 *
 * The label and the description come from the agent — a harness host defines its
 * own presets — but a glyph cannot: this table names the ids it knows and falls
 * back to the padlock for the rest, which is never misleading about *when* a mode
 * asks. */
const ICONS: Record<string, ImageAsset> = {
  supervised: lockIcon,
  autoAcceptEdits: penLineIcon,
  fullAccess: shieldOffIcon,
  "read-only": lockIcon,
  "workspace-write": penLineIcon,
  "danger-full-access": shieldOffIcon,
  // Claude Code's permission modes. The catalog's names are shown as the agent
  // reported them; only the glyph is this side's.
  default: lockIcon,
  acceptEdits: penLineIcon,
  plan: lockIcon,
  dontAsk: lockIcon,
  auto: penLineIcon,
  bypassPermissions: shieldOffIcon,
};

/** The ids whose words are this UI's own, as their glyphs are. A harness names
 * its presets itself and those names are shown as the agent reported them. */
const KNOWN_MODES: Record<string, { label: TranslationKey; description: TranslationKey }> = {
  supervised: { label: "permissions.supervised", description: "permissions.supervisedDescription" },
  autoAcceptEdits: {
    label: "permissions.autoAcceptEdits",
    description: "permissions.autoAcceptEditsDescription",
  },
  fullAccess: { label: "permissions.fullAccess", description: "permissions.fullAccessDescription" },
};

/** One mode row from the daemon's catalog. */
export type WorkModeRow = { id: string; name: string; description: string | null };

/** The daemon's rows as the selector draws them, in the order the agent listed. */
export function permissionOptionsFrom(rows: WorkModeRow[]): PermissionOption[] {
  return rows.map((row) => ({
    mode: row.id,
    label: row.name,
    description: row.description ?? "",
    icon: ICONS[row.id] ?? lockIcon,
  }));
}

/** The option for one mode id, when the catalog has it. */
export function permissionOptionIn(
  options: PermissionOption[],
  mode: PermissionMode,
): PermissionOption | null {
  return options.find((option) => option.mode === mode) ?? null;
}

/** What a mode is called. Read where it is shown — a language picked in settings
 * reaches the chip and the selector, and a mode the app has no words for keeps the
 * agent's own name. */
export function modeLabel(option: PermissionOption): string {
  const known = KNOWN_MODES[option.mode];
  return known === undefined ? option.label : t(known.label);
}

/** One line on what choosing the mode does, in the same words' source. */
export function modeDescription(option: PermissionOption): string {
  const known = KNOWN_MODES[option.mode];
  return known === undefined ? option.description : t(known.description);
}

/** The catalog the daemon last reported for the thread on screen. */
const catalog = signal<PermissionOption[]>([]);
/** The agent that catalog belongs to. A draft reusing the same agent's answer
 * avoids a second request whose late re-render can interrupt typing. */
const catalogAgent = signal<AgentKind | null>(null);

/** The modes the current thread's agent offers, as it named them. */
export function availableWorkModes(): PermissionOption[] {
  return catalog();
}

/** Which agent the loaded catalog belongs to. */
export function workModeCatalogAgent(): AgentKind | null {
  return catalogAgent();
}

/** Folds a `pi.availableWorkModes` answer: `{ modes: [{id, name, description}] }`. */
export function noteWorkModes(raw: unknown, agent: AgentKind): void {
  if (typeof raw !== "object" || raw === null) return;
  const rows = (raw as { modes?: unknown }).modes;
  if (!Array.isArray(rows)) return;
  const parsed: WorkModeRow[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const entry = row as { id?: unknown; name?: unknown; description?: unknown };
    if (typeof entry.id !== "string" || entry.id === "") continue;
    parsed.push({
      id: entry.id,
      name: typeof entry.name === "string" && entry.name !== "" ? entry.name : entry.id,
      description: typeof entry.description === "string" ? entry.description : null,
    });
  }
  catalog.set(permissionOptionsFrom(parsed));
  catalogAgent.set(agent);
}

/** One mode as the control draws it, falling back to its id before the catalog
 * has arrived — a mode is a claim about the thread, not about this window. */
export function workModeOption(mode: PermissionMode): PermissionOption {
  return (
    permissionOptionIn(availableWorkModes(), mode) ?? {
      mode,
      label: mode,
      description: "",
      icon: lockIcon,
    }
  );
}

/** Which trigger has the selector open, or none. One at a time, so two menus
 * cannot be on screen pointing at different controls. */
export type PermissionsMenuTarget = "composer" | "picker" | null;

export const permissionsMenu = signal<PermissionsMenuTarget>(null);

export function closePermissionsMenu(): void {
  permissionsMenu.set(null);
}

/** The selector's sheet, the width the app's other menus use. */
const WIDTH = 288;
const RADIUS = 10;

/** The selector, placed against the control that opened it. `onClose` is the
 * caller's way back to its closed state; the pick closes first, then writes. */
export function PermissionsPopover(props: {
  anchor: ViewRef | null;
  onClose: () => void;
  /** What this thread runs with now, as its row says. */
  mode: () => PermissionMode;
  /** Writes the pick where the caller keeps it. */
  onPick: (mode: PermissionMode) => void;
  /** The modes this thread's agent offers, left to right, as it named them. */
  options: PermissionOption[];
  testID?: string;
}) {
  return (
    <Overlay
      anchor={props.anchor}
      placement="top"
      align="end"
      offset={8}
      margin={16}
      onPressOutside={props.onClose}
      testID={props.testID ?? "permissions-menu"}
      style={{
        width: WIDTH,
        maxWidth: "100%",
        borderRadius: RADIUS,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.popover,
        overflow: "hidden",
      }}
    >
      <PermissionsSection
        mode={props.mode}
        options={props.options}
        onPick={(mode) => {
          props.onClose();
          props.onPick(mode);
        }}
      />
    </Overlay>
  );
}

/** The modes as the app's other menus draw their rows: the mode's mark, its name
 * and what choosing it means, and a check on the one the thread runs. The keys
 * walk the rows and Return takes the highlighted one; a press takes its own row. */
function PermissionsSection(props: {
  mode: () => PermissionMode;
  options: PermissionOption[];
  onPick: (mode: PermissionMode) => void;
}) {
  /* The row the keys are on. A fresh open starts on the mode the thread runs, so
   * the arrows move from there; a catalog that arrives after the open leaves the
   * cursor at the top until it has rows to point at. */
  const highlighted = signal<number | null>(null);
  const at = computed(() => {
    const options = props.options;
    const index = highlighted();
    if (index !== null) return Math.min(index, Math.max(options.length - 1, 0));
    const current = options.findIndex((option) => option.mode === props.mode());
    return current >= 0 ? current : 0;
  });

  /* The same keys the picker and the composition menu take: Up and Down walk the
   * rows without wrapping, Return picks the highlighted one. The handlers read
   * the computed row when they run, so pressing after the catalog fills still
   * aims at the row on screen. */
  effect(() => {
    const shown = props.options;
    if (shown.length === 0) return;
    const offUp = keymap.bind("up", () => highlighted.set(Math.max(at() - 1, 0)), { when: "always" });
    const offDown = keymap.bind("down", () => highlighted.set(Math.min(at() + 1, shown.length - 1)), {
      when: "always",
    });
    const offPick = keymap.bind("enter", () => props.onPick(shown[at()].mode), { when: "always" });
    return () => {
      offUp();
      offDown();
      offPick();
    };
  });

  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 6, gap: 2 }}>
      <Text
        style={{
          color: palette.mutedForeground,
          fontSize: 12,
          fontWeight: "500",
          paddingHorizontal: 8,
          paddingBottom: 4,
        }}
      >
        {t("permissions.title")}
      </Text>
      <Each of={props.options} key={(option) => option.mode}>
        {(entry, index) => {
          const option = entry();
          const checked = () => option.mode === props.mode();
          const hot = () => at() === index();
          return (
            <View
              testID={`permission-option-${option.mode}`}
              accessibilityLabel={modeLabel(option)}
              onPress={() => props.onPick(option.mode)}
              onMouseEnter={() => highlighted.set(index())}
              hoverStyle={{ backgroundColor: palette.accent }}
              style={{
                minHeight: 34,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderRadius: 6,
                backgroundColor: hot() ? palette.accent : "transparent",
              }}
            >
              <Image
                src={option.icon}
                style={{
                  width: 14,
                  height: 14,
                  flexShrink: 0,
                  tintColor: checked() || hot() ? palette.foreground : palette.mutedForeground,
                }}
              />
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text style={{ color: palette.foreground, fontSize: 14, numberOfLines: 1 }}>
                  {modeLabel(option)}
                </Text>
                <If when={modeDescription(option) !== ""}>
                  <Text style={{ color: palette.mutedForeground, fontSize: 12, numberOfLines: 2 }}>
                    {modeDescription(option)}
                  </Text>
                </If>
              </View>
              <If when={checked()}>
                <Image
                  accessibilityLabel={t("presets.current")}
                  src={checkIcon}
                  style={{ width: 14, height: 14, flexShrink: 0, tintColor: palette.foreground }}
                />
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
