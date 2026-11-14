/**
 * The access permission control: T3 Code's `ComposerPermissionsSection` in a
 * popover, opened from the composer's permission chip or the model picker's
 * footer.
 *
 * The modes are T3 Code's, minus `auto`: that one names a provider's own review,
 * and neither agent here has one. The *value* is the thread's and lives on its
 * row, because it decides what the daemon allows without asking: a window that
 * kept its own copy would be a second answer to the same question, and two
 * windows would disagree about what a running thread may do.
 *
 * This module draws the control and reports what was picked; the caller owns
 * where that is written and which modes the thread's agent can honour.
 *
 * Both triggers open the same popover, and a pick closes it before the mode
 * changes, so a chip that appears or goes with the new mode is never the anchor
 * the open selector is chasing.
 */

import { Image, Overlay, Text, View, computed, effect, keymap, signal } from "nsh";
import type { ImageAsset, ViewRef } from "nsh";
import type { WorkMode } from "./protocol";

import lockIcon from "../assets/icons/lock.svg";
import penLineIcon from "../assets/icons/pen-line.svg";
import shieldOffIcon from "../assets/icons/shield-off.svg";

/** The protocol's own word for the mode, under the name this UI has used for it. */
export type PermissionMode = WorkMode;

export type PermissionOption = {
  mode: PermissionMode;
  label: string;
  description: string;
  icon: ImageAsset;
};

/** What a thread runs with when nothing else is known: T3 Code's
 * `defaultRuntimeMode`, and the mode the composer does not show a chip for. */
export const defaultPermissionMode: PermissionMode = "fullAccess";

/** T3 Code's `runtimeModeConfig`, in its left-to-right order. */
const options: Record<PermissionMode, PermissionOption> = {
  supervised: {
    mode: "supervised",
    label: "Supervised",
    description: "Ask before commands and file changes.",
    icon: lockIcon,
  },
  autoAcceptEdits: {
    mode: "autoAcceptEdits",
    label: "Auto-accept edits",
    description: "Auto-approve edits, ask before other actions.",
    icon: penLineIcon,
  },
  fullAccess: {
    mode: "fullAccess",
    label: "Full access",
    description: "Allow commands and edits without prompts.",
    icon: shieldOffIcon,
  },
};

/** T3 Code's modes in its left-to-right order. Every mode here exists for some
 * agent; `workModesFor` (`src/agents.ts`) is which ones this thread's can honour. */
export const permissionModes: readonly PermissionMode[] = [
  "supervised",
  "autoAcceptEdits",
  "fullAccess",
];

export function permissionOption(mode: PermissionMode): PermissionOption {
  return options[mode];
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
const BORDER = "#29292b";
const SHEET = "#111";
/** `bg-input/40` behind the segments, `bg-input/72` on the checked one. */
const TRACK = "rgba(255,255,255,0.04)";
const CHECKED = "rgba(255,255,255,0.07)";
const HIGHLIGHT = "rgba(255,255,255,0.05)";
const FOREGROUND = "#f4f4f4";
const MUTED_TEXT = "#6c6c72";

/** The selector, placed against the control that opened it. `onClose` is the
 * caller's way back to its closed state; the pick closes first, then writes. */
export function PermissionsPopover(props: {
  anchor: ViewRef | null;
  onClose: () => void;
  /** What this thread runs with now, as its row says. */
  mode: () => PermissionMode;
  /** Writes the pick where the caller keeps it. */
  onPick: (mode: PermissionMode) => void;
  /** The modes this thread's agent can honour, left to right. A mode it cannot
   * act on is not offered: a choice nothing keeps is worse than no choice. */
  modes?: readonly PermissionMode[];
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
        borderColor: BORDER,
        backgroundColor: SHEET,
        overflow: "hidden",
      }}
    >
      <PermissionsSection
        mode={props.mode}
        modes={props.modes ?? permissionModes}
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
  modes: readonly PermissionMode[];
  onPick: (mode: PermissionMode) => void;
}) {
  const preview = signal<PermissionMode | null>(null);
  const shown = computed(() => permissionOption(preview() ?? props.mode()));

  /* The same keys the model picker takes while it is open: Left and Right walk
   * the row without wrapping, as T3 Code's menu does at its ends. The handlers
   * read the signals when they run, so the bindings are made once rather than
   * remade on every preview. */
  const move = (step: number) => {
    const at = props.modes.indexOf(preview() ?? props.mode());
    const next = props.modes[Math.min(Math.max(at + step, 0), props.modes.length - 1)];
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
      <Text style={{ color: MUTED_TEXT, fontSize: 12, fontWeight: "500" }}>Permissions</Text>
      <View
        style={{
          height: 28,
          flexDirection: "row",
          alignItems: "stretch",
          padding: 2,
          borderRadius: 8,
          backgroundColor: TRACK,
        }}
      >
        <Each of={props.modes} key={(mode) => mode}>
          {(entry) => {
            const option = permissionOption(entry());
            const checked = () => props.mode() === option.mode;
            const hot = () => preview() === option.mode;
            return (
              <View
                testID={`permission-option-${option.mode}`}
                accessibilityLabel={option.label}
                onPress={() => props.onPick(option.mode)}
                onMouseEnter={() => preview.set(option.mode)}
                onMouseLeave={() => preview.set(null)}
                style={{
                  flex: 1,
                  height: 24,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 6,
                  backgroundColor: checked() ? CHECKED : hot() ? HIGHLIGHT : "transparent",
                }}
              >
                <Image
                  src={option.icon}
                  style={{
                    width: 14,
                    height: 14,
                    tintColor: checked() || hot() ? FOREGROUND : MUTED_TEXT,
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
            color: preview() === null || preview() === props.mode() ? FOREGROUND : MUTED_TEXT,
            fontSize: 14,
          }}
        >
          {shown().label}
        </Text>
        <Text
          testID="permission-shown-description"
          style={{ color: MUTED_TEXT, fontSize: 12, lineHeight: 16, minHeight: 32 }}
        >
          {shown().description}
        </Text>
      </View>
    </View>
  );
}
