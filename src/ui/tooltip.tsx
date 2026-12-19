/**
 * The app's tooltip: a styled wrapper over `nsh/base`'s `Tooltip`.
 *
 * `nsh` ignores plain text passed to `tooltip` (and warns in 0.10.1+); every
 * hint goes through this component so the bubble shares the app's popover look,
 * motion and reduced-motion behavior.
 */

import { Text } from "nsh";
import type { JSX } from "nsh";
import { Tooltip as BaseTooltip } from "nsh/base";
import type { Align, Placement } from "nsh/base";
import { palette, withAlpha } from "../theme";
import { EASE, MOTION, SCALE, duration } from "../motion";

/** Styled tooltip bubble for an element's `tooltip` prop. */
export function Tooltip(props: {
  text?: string;
  placement?: Placement;
  align?: Align;
  offset?: number;
  delay?: number;
  children?: JSX.Element;
}) {
  return (
    <BaseTooltip
      placement={props.placement ?? "top"}
      align={props.align ?? "center"}
      offset={props.offset ?? 6}
      delay={props.delay}
      startingStyle={{ opacity: 0, transform: `scale(${SCALE.press})` }}
      endingStyle={{ opacity: 0, transform: `scale(${SCALE.press})` }}
      style={{
        maxWidth: 320,
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderRadius: 6,
        backgroundColor: palette.popover,
        borderWidth: 1,
        borderColor: palette.border,
        boxShadow: [
          { x: 0, y: 4, blur: 12, color: withAlpha(palette.shadow, 0.45) },
          { x: 0, y: 1, blur: 2, color: withAlpha(palette.shadow, 0.3) },
        ],
        transitionProperty: "opacity, transform",
        transitionDuration: duration(MOTION.instant),
        transitionTimingFunction: EASE.out,
      }}
    >
      {props.children ?? (
        <Text style={{ color: palette.foreground, fontSize: 12, lineHeight: 16 }}>
          {props.text ?? ""}
        </Text>
      )}
    </BaseTooltip>
  );
}

/** Builds a tooltip element for a plain string, or `undefined` when empty. */
export function tip(text: string | undefined, placement?: Placement): JSX.Element | undefined {
  if (!text) return undefined;
  return <Tooltip text={text} placement={placement} />;
}
