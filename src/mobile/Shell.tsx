/**
 * Mobile shell platform dispatcher.
 *
 * Keeps Android Material 3 (`src/mobile/android/`) and iOS / iPadOS Apple HIG
 * (`src/mobile/ios/`) completely decoupled while sharing the app's business
 * state layer.
 */

import { android } from "../platform";
import { AndroidShell } from "./android/Shell";
import { IosShell } from "./ios/Shell";

export function MobileShell() {
  if (android) return <AndroidShell />;
  return <IosShell />;
}
