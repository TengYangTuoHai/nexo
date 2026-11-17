/**
 * The access permission control: T3 Code's `ComposerPermissionsSection` in a
 * popover, opened from the composer's permission chip or the model picker's
 * footer.
 *
 * The *modes* belong to the thread's agent, and the daemon reports them: Pi's are
 * T3 Code's own three (minus `auto`, a provider's review neither agent has), and a
 * DeepSeek Harness host names its permission presets — `read-only`,
 * `workspace-write`, `danger-full-access` — which bundle a sandbox mode with an
 * approval policy; omp names its four approval tiers. The *value* is the thread's
 * and lives on its row, because it decides what the daemon allows without asking: a
 * window that kept its own copy would be a second answer to the same question.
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
import { palette, withAlpha } from "./theme";
import { t } from "nsh/i18n";
import type { WorkMode } from "./protocol";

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
const KNOWN_MODES: ReadonlySet<string> = new Set(["supervised", "autoAcceptEdits", "fullAccess"]);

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
  return KNOWN_MODES.has(option.mode) ? t(`permissions.${option.mode}`) : option.label;
}

/** One line on what choosing the mode does, in the same words' source. */
export function modeDescription(option: PermissionOption): string {
  return KNOWN_MODES.has(option.mode) ? t(`permissions.${option.mode}Description`) : option.description;
}

/** The catalog the daemon last reported for the thread on screen. */
const catalog = signal<PermissionOption[]>([]);

/** The modes the current thread's agent offers, as it named them. */
export function availableWorkModes(): PermissionOption[] {
  return catalog();
}

/** Folds a `pi.availableWorkModes` answer: `{ modes: [{id, name, description}] }`. */
export function noteWorkModes(raw: unknown): void {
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

/** The selector's sheet, at T3 Code's `w-72` and on the picker's own border and
 * sheet colours. */
const WIDTH = 288;
const RADIUS = 10;
/** T3 Code's segmented control: `bg-input/40` behind the segments, `bg-input/72`
 * on the checked one. */
const TRACK = () => withAlpha(palette.input, 0.4);
const CHECKED = () => withAlpha(palette.input, 0.72);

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

/** T3 Code's section: a row of mode icons with the shown mode's name and
 * description under it. Hover or the arrow keys preview a mode before a pick;
 * the pick itself is a press or Return. */
function PermissionsSection(props: {
  mode: () => PermissionMode;
  options: PermissionOption[];
  onPick: (mode: PermissionMode) => void;
}) {
  const preview = signal<PermissionMode | null>(null);
  const modes = computed(() => props.options.map((option) => option.mode));
  const shown = computed(() => {
    const current = preview() ?? props.mode();
    return (
      props.options.find((option) => option.mode === current) ?? {
        mode: current,
        label: current,
        description: "",
        icon: lockIcon,
      }
    );
  });

  /* The same keys the model picker takes while it is open: Left and Right walk
   * the row without wrapping, as T3 Code's menu does at its ends. The handlers
   * read the signals when they run, so the bindings are made once rather than
   * remade on every preview. */
  const move = (step: number) => {
    const at = modes().indexOf(preview() ?? props.mode());
    const next = modes()[Math.min(Math.max(at + step, 0), modes().length - 1)];
    preview.set(next);
  };
  effect(() => {
    const offLeft = keymap.bind("left", () => move(-1), { when: "always" });
    const offRight = keymap.bind("right", () => move(1), { when: "always" });
    const offPick = keymap.bind("enter", () => props.onPick(preview() ?? props.mode()), { when: "always" });
    return () => {
      offLeft();
      offRight();
      offPick();
    };
  });

  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 6, gap: 6 }}>
      <Text style={{ color: palette.mutedForeground, fontSize: 12, fontWeight: "500" }}>{t("permissions.title")}</Text>
      <View
        style={{
          height: 28,
          flexDirection: "row",
          alignItems: "stretch",
          padding: 2,
          borderRadius: 8,
          backgroundColor: TRACK(),
        }}
      >
        <Each of={modes()} key={(mode) => mode}>
          {(entry) => {
            const option = props.options.find((option) => option.mode === entry());
            if (option === undefined) return null;
            const checked = () => props.mode() === option.mode;
            const hot = () => preview() === option.mode;
            return (
              <View
                testID={`permission-option-${option.mode}`}
                accessibilityLabel={modeLabel(option)}
                onPress={() => props.onPick(option.mode)}
                onMouseEnter={() => preview.set(option.mode)}
                onMouseLeave={() => preview.set(null)}
                style={{
                  flex: 1,
                  height: 24,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 6,
                  backgroundColor: checked() ? CHECKED() : hot() ? palette.accent : "transparent",
                }}
              >
                <Image
                  src={option.icon}
                  style={{
                    width: 14,
                    height: 14,
                    tintColor: checked() || hot() ? palette.foreground : palette.mutedForeground,
                  }}
                />
              </View>
            );
          }}
        </Each>
      </View>
      {/* Two lines are reserved for the description, so previewing a longer mode
       * does not move the row or the sheet. */}
      <View style={{ gap: 2 }}>
        <Text
          testID="permission-shown-label"
          style={{
            color: preview() === null || preview() === props.mode() ? palette.foreground : palette.mutedForeground,
            fontSize: 14,
          }}
        >
          {modeLabel(shown())}
        </Text>
        <Text
          testID="permission-shown-description"
          style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 16, minHeight: 32 }}
        >
          {modeDescription(shown())}
        </Text>
      </View>
    </View>
  );
}
