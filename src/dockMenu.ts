/** The items the app's Dock icon shows on macOS: the actions a person reaches
 * for before switching back to the window. */
import type { MenuItem } from "nsh/desktop";

export function dockMenuItems(
  labels: { newThread: string; settings: string },
  actions: { newThread: () => void; openSettings: () => void },
): MenuItem[] {
  return [
    { label: labels.newThread, onSelect: actions.newThread },
    { label: labels.settings, onSelect: actions.openSettings },
  ];
}
