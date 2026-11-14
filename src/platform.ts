/** What kind of window this is, in one place.
 *
 * nsh's `platform.desktop` is its own definition of desktop behaviour (macOS,
 * Windows, Linux, a desktop browser, a terminal); a phone or a pad is the mobile
 * shell instead. Two rules follow from it and are read from here so they cannot
 * disagree:
 *
 * * the shell: `MobileShell` draws a navigation stack, a list and sheets, while
 *   `DesktopShell` draws the sidebar and the resizable panels;
 * * the daemon: a phone does not run one. It controls the machines that do, so
 *   this Mac's local environment does not exist there at all.
 */

import { platform } from "nsh";

/** Whether this window is a phone or a pad. */
export const mobile = !platform.desktop;

/** Whether this device runs a daemon of its own. */
export const localDaemon = !mobile;
