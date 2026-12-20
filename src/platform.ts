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

/** Whether this window is an iPhone or iPad (iOS and Mac Catalyst). */
export const ios = platform.os === "ios";

/** Whether this window is an Android phone, foldable or tablet. */
export const android = platform.os === "android";

/** Whether shortcuts follow Apple's conventions: Command is the primary
 * modifier, and Control stays free for the terminal's own keys. Elsewhere
 * Control is the primary modifier and the terminal consumes Ctrl+letter,
 * so shortcuts that must work while a terminal has focus use Ctrl+Shift. */
export const apple = platform.os === "macos";

/** Whether a pointer stays where it was put, so a control can appear under it.
 *
 * The desktop's hover reveals — a message row's actions, a disclosure's glyph — are
 * made only where that holds. A finger leaves no state behind it: a control shown
 * only while the pointer rests there is one the person can neither find nor keep, and
 * a tap that has to land on something invisible is worse than the same control always
 * drawn. Mac Catalyst is the exception inside the mobile idiom: it runs the iOS
 * backend with the Mac's pointer, so hover is real there. */
export const pointerHover = platform.desktop || platform.catalyst;
