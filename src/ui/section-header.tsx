/** A sidebar section's heading and count, optionally toggling a shelf. */

import { Text, View } from "nsh";
import { palette } from "../theme";
import { Icon } from "./icon";
import chevronDownIcon from "../../assets/icons/chevron-down.svg";

export function SectionHeader(props: { id: string; label: string; count: number; expanded?: boolean; onToggle?: () => void }) {
  return (
    <View
      testID={`sidebar-section-${props.id}`}
      onPress={props.onToggle}
      role={props.onToggle === undefined ? undefined : "button"}
      accessibilityLabel={props.label}
      accessibilityState={props.onToggle === undefined ? undefined : { expanded: props.expanded ?? false }}
      hoverStyle={props.onToggle === undefined ? undefined : { backgroundColor: palette.accent }}
      focusVisibleStyle={props.onToggle === undefined ? undefined : { borderColor: palette.ring }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 10,
        paddingVertical: 6,
        // The gap above the section sits outside the pill so the hover surface
        // wraps the label with equal padding on both sides.
        marginTop: 8,
        borderRadius: 8,
      }}
    >
      <Text style={{ color: palette.secondaryLabel, fontSize: 11, fontWeight: "700", letterSpacing: 0.6 }}>{props.label}</Text>
      <View class="flex-row items-center" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={{ color: palette.secondaryLabel, fontSize: 11 }}>{props.count}</Text>
        <If when={props.onToggle !== undefined}>
          <Icon
            src={chevronDownIcon}
            size={12}
            tint={palette.secondaryLabel}
            style={{ flexShrink: 0, rotate: props.expanded ? 0 : -90 }}
          />
        </If>
      </View>
    </View>
  );
}
