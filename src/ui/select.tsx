/**
 * The app's dropdown selector: the styled wrapper over `nsh/base`'s `Select`.
 */

import { signal, Text, View } from "nsh";
import type { ViewStyle } from "nsh";
import { Select as BaseSelect } from "nsh/base";
import type { SelectEntry, SelectItem } from "nsh/base";
import { palette } from "../theme";
import { EASE, MOTION, SCALE, duration } from "../motion";
import { Icon } from "./icon";
import { focusRing } from "./focus";
import { popupSurface } from "./popover";
import checkIcon from "../../assets/icons/check.svg";
import chevronDownIcon from "../../assets/icons/chevron-down.svg";

export type { SelectItem };

export interface SelectProps {
  testID?: string;
  items: ReadonlyArray<SelectItem>;
  value: string | null;
  placeholder?: string;
  disabled?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  searchAccessibilityLabel?: string;
  searchTestID?: string;
  accessibilityLabel: string;
  size?: "sm" | "md";
  minWidth?: number;
  fullWidth?: boolean;
  cover?: boolean;
  emptyText?: string;
  onChange: (value: string | null) => void;
}

const SIZES = {
  sm: { height: 28, fontSize: 12.5, paddingHorizontal: 10, borderRadius: 7 },
  md: { height: 32, fontSize: 13, paddingHorizontal: 11, borderRadius: 8 },
} as const;

function triggerStyle(
  size: "sm" | "md",
  isOpen: boolean,
  fullWidth: boolean,
  minWidth: number,
  disabled: boolean,
): ViewStyle {
  const dims = SIZES[size];
  return {
    height: dims.height,
    paddingHorizontal: dims.paddingHorizontal,
    borderRadius: dims.borderRadius,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderWidth: 1,
    borderColor: isOpen ? palette.input : palette.border,
    backgroundColor: isOpen ? palette.accent : palette.card,
    cursor: disabled ? "default" : "pointer",
    transitionProperty: "background-color, border-color, transform, opacity",
    transitionDuration: duration(MOTION.instant),
    transitionTimingFunction: EASE.settle,
    ...(fullWidth ? { width: "100%", minWidth: 0 } : { minWidth }),
  };
}

/** A single-choice dropdown button over `nsh/base`'s `Select`. */
export function Select(props: SelectProps) {
  const open = signal(false);

  const selectedTitle = (): string | null => {
    const value = props.value;
    if (value === null) return null;
    const found = props.items.find((item) => item.value === value);
    return found ? found.title : null;
  };

  return (
    <BaseSelect
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      items={[...props.items]}
      value={props.value}
      placeholder={props.placeholder}
      disabled={props.disabled}
      searchable={props.searchable}
      searchPlaceholder={props.searchPlaceholder}
      searchAccessibilityLabel={props.searchAccessibilityLabel}
      searchTestID={props.searchTestID}
      placement="bottom"
      align="start"
      offset={4}
      cover={props.cover ?? false}
      style={props.fullWidth === true ? { flex: 1, minWidth: 0 } : undefined}
      onOpenChange={(event) => open.set(event.open)}
      onChange={(event) => props.onChange(event.value)}
      popupStyle={[
        popupSurface(),
        {
          padding: 4,
          borderRadius: 10,
          maxHeight: 260,
        },
      ]}
      popupStartingStyle={{ opacity: 0, transform: "scale(0.97) translateY(-3px)" }}
      popupEndingStyle={{ opacity: 0, transform: "scale(0.97) translateY(-3px)" }}
      listStyle={{ gap: 1 }}
      searchStyle={{
        height: 28,
        paddingHorizontal: 8,
        marginBottom: 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.muted,
        color: palette.foreground,
        placeholderColor: palette.placeholder,
        fontSize: 12.5,
      }}
      itemClass="group flex-row items-center gap-2 rounded-md px-2 py-1.5 focus:bg-accent disabled:opacity-45"
      itemStyle={{ cursor: "pointer" }}
      renderItem={(entry: SelectEntry) => (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
          <View
            class="w-3.5 items-center justify-center opacity-0 group-selected:opacity-100"
            style={{ width: 14, flexShrink: 0, alignItems: "center", justifyContent: "center" }}
          >
            <Icon src={checkIcon} size={13} tint={palette.primary} />
          </View>
          <Text
            class="group-selected:font-medium"
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 12.5,
              color: palette.foreground,
              numberOfLines: 1,
            }}
          >
            {entry.title}
          </Text>
        </View>
      )}
      empty={
        props.emptyText !== undefined && props.emptyText !== "" ? (
          <Text
            style={{
              fontSize: 12,
              color: palette.mutedForeground,
              textAlign: "center",
              paddingVertical: 10,
              paddingHorizontal: 8,
            }}
          >
            {props.emptyText}
          </Text>
        ) : undefined
      }
      trigger={
        <View
          testID={props.testID ? `${props.testID}-trigger` : undefined}
          hoverStyle={{ backgroundColor: palette.accent, borderColor: palette.input }}
          activeStyle={{ transform: `scale(${SCALE.press})`, opacity: 0.92 }}
          focusVisibleStyle={focusRing()}
          disabledStyle={{ opacity: 0.45 }}
          style={triggerStyle(
            props.size ?? "sm",
            open(),
            props.fullWidth === true,
            props.minWidth ?? 148,
            props.disabled === true,
          )}
        >
          <Text
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: SIZES[props.size ?? "sm"].fontSize,
              fontWeight: selectedTitle() !== null ? "500" : "400",
              color: selectedTitle() !== null ? palette.foreground : palette.mutedForeground,
              numberOfLines: 1,
            }}
          >
            {selectedTitle() ?? props.placeholder ?? ""}
          </Text>
          <Icon src={chevronDownIcon} size={13} tint={palette.iconMuted} style={{ flexShrink: 0 }} />
        </View>
      }
    />
  );
}
