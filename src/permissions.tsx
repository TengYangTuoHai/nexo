/**
 * The access permission control: T3 Code's `ComposerPermissionsSection` in a
 * popover, opened from the composer's permission chip or the model picker's
 * footer.
 *
 * The modes are T3 Code's, minus `auto`: that one names a provider's own review,
 * and Pi has none. Nothing enforces the choice yet either — Pi exposes no
 * permission setting and does not ask before tool calls — so the value here is
 * this window's, kept in one signal so the chip, the picker footer and the
 * selector cannot disagree. When the daemon owns a per-thread mode, its
 * projection replaces `permissionMode` and the rest of this module follows.
 *
 * Both triggers open the same popover, and a pick closes it before the mode
 * changes, so a chip that appears or goes with the new mode is never the anchor
 * the open selector is chasing.
 */

import { Image, Overlay, Text, View, effect, keymap, signal } from "nsh";
import type { ImageAsset, ViewRef } from "nsh";
import { palette, withAlpha } from "./theme";
import { t } from "nsh/i18n";

import lockIcon from "../assets/icons/lock.svg";
import penLineIcon from "../assets/icons/pen-line.svg";
import shieldOffIcon from "../assets/icons/shield-off.svg";

export type PermissionMode = "supervised" | "autoAcceptEdits" | "fullAccess";

export type PermissionOption = {
  mode: PermissionMode;
  icon: ImageAsset;
};

/** What a new thread runs with, and the mode the composer does not show a chip
 * for: T3 Code's `defaultRuntimeMode`. */
export const defaultPermissionMode: PermissionMode = "fullAccess";

/** T3 Code's `runtimeModeConfig`, in its left-to-right order. The words are the
 * UI's (`permissions.*`), read where they are shown. */
const options: Record<PermissionMode, PermissionOption> = {
  supervised: { mode: "supervised", icon: lockIcon },
  autoAcceptEdits: { mode: "autoAcceptEdits", icon: penLineIcon },
  fullAccess: { mode: "fullAccess", icon: shieldOffIcon },
};

/** What the mode is called. */
export function permissionLabel(mode: PermissionMode): string {
  return t(`permissions.${mode}`);
}

/** One line on what choosing the mode does. */
export function permissionDescription(mode: PermissionMode): string {
  return t(`permissions.${mode}Description`);
}

const permissionModes: readonly PermissionMode[] = [
  "supervised",
  "autoAcceptEdits",
  "fullAccess",
];

export function permissionOption(mode: PermissionMode): PermissionOption {
  return options[mode];
}

/** The mode this window shows. The daemon is the source of truth once a thread
 * has a mode it can enforce; until then this is the only one. */
export const permissionMode = signal<PermissionMode>(defaultPermissionMode);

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
        onPick={(mode) => {
          props.onClose();
          permissionMode.set(mode);
        }}
      />
    </Overlay>
  );
}

/** T3 Code's section: a row of mode icons with the shown mode's name and
 * description under it. Hover or the arrow keys preview a mode before a pick;
 * the pick itself is a press or Return. */
function PermissionsSection(props: { onPick: (mode: PermissionMode) => void }) {
  const preview = signal<PermissionMode | null>(null);

  /* The same keys the model picker takes while it is open: Left and Right walk
   * the row without wrapping, as T3 Code's menu does at its ends. The handlers
   * read the signals when they run, so the bindings are made once rather than
   * remade on every preview. */
  const move = (step: number) => {
    const at = permissionModes.indexOf(preview() ?? permissionMode());
    const next = permissionModes[Math.min(Math.max(at + step, 0), permissionModes.length - 1)];
    preview.set(next);
  };
  effect(() => {
    const offLeft = keymap.bind("left", () => move(-1), { when: "always" });
    const offRight = keymap.bind("right", () => move(1), { when: "always" });
    const offPick = keymap.bind("enter", () => props.onPick(preview() ?? permissionMode()), { when: "always" });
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
        <Each of={permissionModes} key={(mode) => mode}>
          {(entry) => {
            const option = permissionOption(entry());
            const label = () => permissionLabel(option.mode);
            const checked = () => permissionMode() === option.mode;
            const hot = () => preview() === option.mode;
            return (
              <View
                testID={`permission-option-${option.mode}`}
                accessibilityLabel={label()}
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
            color: preview() === null || preview() === permissionMode() ? palette.foreground : palette.mutedForeground,
            fontSize: 14,
          }}
        >
          {permissionLabel(preview() ?? permissionMode())}
        </Text>
        <Text
          testID="permission-shown-description"
          style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 16, minHeight: 32 }}
        >
          {permissionDescription(preview() ?? permissionMode())}
        </Text>
      </View>
    </View>
  );
}
