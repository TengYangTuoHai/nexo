/**
 * Styled tab strip over `nsh/base`'s `Tabs` and `Tab`.
 *
 * Uses `Tabs`'s native sliding indicator (`spring_move`, instant under reduced
 * motion) for the active pill, WAI-ARIA tablist keyboard navigation (Left/Right,
 * Home/End), theme roles from `palette`, and motion tokens from `motion.ts`.
 */

import { Scroll, Text } from "nsh";
import type { ImageAsset, JSX } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { EASE, MOTION, SCALE, duration, motionAllowed } from "../motion";
import { palette } from "../theme";
import { focusRing } from "./focus";
import { Icon } from "./icon";
import { tip } from "./tooltip";

/** Horizontal scrolling tab list with a single native sliding pill indicator. */
export function PanelTabs(props: {
  accessibilityLabel: string;
  children: JSX.Element;
}) {
  return (
    <Scroll
      horizontal
      scrollbar={false}
      fadingEdgeLength={12}
      style={{ flex: 1, minWidth: 0 }}
      contentStyle={{ flexDirection: "row", alignItems: "center", paddingVertical: 4, paddingHorizontal: 2 }}
    >
      <Tabs
        orientation="horizontal"
        accessibilityLabel={props.accessibilityLabel}
        desktop={{ windowDrag: false }}
        indicatorStyle={{
          top: 0,
          bottom: 0,
          borderRadius: 8,
          backgroundColor: palette.codeHeader,
        }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 2,
        }}
      >
        {props.children}
      </Tabs>
    </Scroll>
  );
}

/** One compact panel tab inside `PanelTabs`. */
export function PanelTab(props: {
  testID?: string;
  icon: ImageAsset;
  label: string;
  tooltip?: string;
  maxLabelWidth?: number;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Tab
      testID={props.testID}
      selected={props.selected}
      accessibilityLabel={props.label}
      tooltip={tip(props.tooltip)}
      desktop={{ windowDrag: false }}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: props.selected ? "transparent" : palette.accent }}
      activeStyle={{
        transform: motionAllowed() ? `scale(${SCALE.press})` : undefined,
        opacity: 0.9,
      }}
      focusVisibleStyle={focusRing()}
      style={{
        height: 28,
        paddingHorizontal: 8,
        borderRadius: 8,
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        flexShrink: 0,
        transitionProperty: "background-color, transform, opacity",
        transitionDuration: duration(MOTION.instant),
        transitionTimingFunction: EASE.settle,
      }}
    >
      <Icon
        src={props.icon}
        size={14}
        tint={props.selected ? palette.foreground : palette.iconMuted}
      />
      <Text
        style={{
          color: props.selected ? palette.foreground : palette.mutedForeground,
          fontSize: 12.5,
          fontWeight: props.selected ? "600" : "500",
          letterSpacing: -0.1,
          numberOfLines: 1,
          ...(props.maxLabelWidth === undefined
            ? {}
            : { maxWidth: props.maxLabelWidth, textOverflow: "ellipsis-middle" }),
        }}
      >
        {props.label}
      </Text>
    </Tab>
  );
}
