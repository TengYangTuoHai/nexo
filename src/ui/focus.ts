/**
 * The app's keyboard focus ring: drawn outside the control's border, in the ring
 * role, so every `ui` control shows the same focus treatment.
 */

import type { ViewStyle } from "nsh";
import { palette, withAlpha } from "../theme";

export function focusRing(): ViewStyle {
  return {
    borderColor: palette.ring,
    boxShadow: [{ x: 0, y: 0, blur: 0, spread: 2, color: withAlpha(palette.ring, 0.35) }],
  };
}
