/**
 * Desktop shell layout constants, panel visibility/sizing, shelf disclosure,
 * popover anchors, and hover signals.
 *
 * Pure leaf over `nsh`, `nsh/desktop`, `motion`, and `sidebarWidth`.
 */

import { computed, LayoutAnimation, signal, windowSize } from "nsh";
import type { ViewRef } from "nsh";
import { titleBar } from "nsh/desktop";
import { MOTION, duration } from "../motion";
import {
  readStoredSidebarWidth,
  resolveInitialSidebarWidth,
  resolveSidebarMaximumWidth,
  resolveSidebarMinimumWidth,
} from "../sidebarWidth";

/** The app draws its own title bar, so the system's bar goes away; the window
 * controls stay in the area `titleBar()` reports. T3 Code's `--workspace-topbar-
 * height` is 52pt, and its sidebar header and chat header share it. macOS answers
 * a request above 44pt with its regular chrome — 66pt tall, 40pt for a shorter
 * one — so 52 is not a height this window can have; the bars take what AppKit
 * actually gives them, from one constant, which keeps them on the same line. */
export const BAR_HEIGHT = 66;
/** The bar's height at the platform's actual value, which the window's request for
 * a bar of `BAR_HEIGHT` can round. */
export const barHeight = () => titleBar().height || BAR_HEIGHT;
/** T3 Code's `--workspace-gutter` at `sm` and up: 1.25rem, the header's padding. */
export const GUTTER = 20;
/** T3 Code's `--thread-details-panel-width`: 17.5rem. */
export const DETAILS_WIDTH = 280;

/* The editor's box, from T3 Code's `max-h-52 min-h-[calc(2lh+8px)] leading-relaxed`
 * at its 14px prompt size: 4px of padding either side, two lines at rest. */
export const EDITOR_LINE_HEIGHT = 22.75;
export const MIN_EDITOR_HEIGHT = 2 * EDITOR_LINE_HEIGHT + 8;
export const MAX_EDITOR_HEIGHT = 208;
/* T3 Code's `--chat-content-max-width`: 46rem of conversation and composer. */
export const CONTENT_MAX_WIDTH = 736;
/** T3 Code's `px-6`: the lane keeps this much off the chat area's edges when it has
 * to narrow. */
export const LANE_MIN_INSET = 24;

/** An open shelf's rows scroll inside this box, so a long shelf cannot take the
 * thread list's room: the shelves share 45% of the sidebar, one shelf at most this. */
export const SHELF_ROWS_MIN = 120;
export const SHELF_ROWS_MAX = 320;

export let projectFilterControl: ViewRef | null = null;
export function setProjectFilterControl(node: ViewRef | null): void {
  projectFilterControl = node;
}
/** The view the shell last drew for it; popovers anchor to it. */
export function projectFilterControlView(): ViewRef | null {
  return projectFilterControl;
}

/** The model picker popover's anchor ref. The ref is a plain variable, not a
 * signal: it arrives during layout, and setting a signal then would re-render
 * the view that carries it. */
export let modelControl: ViewRef | null = null;
export function setModelControl(node: ViewRef | null): void {
  modelControl = node;
}
/** The view the shell last drew for it; popovers anchor to it. */
export function modelControlView(): ViewRef | null {
  return modelControl;
}

/** Whether the pointer is over the model control. T3 Code brightens the trigger's
 * effort word with the trigger itself (`group-hover/model-trigger:text-foreground`),
 * and nsh's native hover style reaches one view, not its children, so the trigger
 * reports the pointer and the word follows it. */
export const modelControlHover = signal(false);
/** T3 Code reveals the title's chevron only while the pointer is over the title. */
export const titleHover = signal(false);

export const sidebarOpen = signal(true);
/** The width the user drags the sidebar to, and the widest this window can give it:
 * T3 Code's `sidebarWidth` and `resolveThreadSidebarMaximumWidth`, read again as the
 * window is resized. The panel keeps wanting this width while a narrow window makes
 * it shrink, and takes it back when there is room — T3 Code's clamped CSS variable
 * does the same. */
export const sidebarWidth = signal(resolveInitialSidebarWidth(null, windowSize().width));
/** T3 Code's `brandWidth`: what the sidebar's brand row needs to stay whole, read
 * off the probe the root draws. Zero until the first layout. */
export const sidebarBrandWidth = signal(0);
/** T3 Code's `sidebarMinimumWidth` and `sidebarMaximumWidth`: the floor is 13rem or
 * the brand row, whichever is wider, and the ceiling is what the window leaves the
 * chat lane over that floor. */
export const sidebarMinWidth = computed(() => resolveSidebarMinimumWidth(sidebarBrandWidth()));
export const sidebarMaxWidth = computed(() => resolveSidebarMaximumWidth(windowSize().width, sidebarMinWidth()));
/** The sidebar's own height: the open shelves' shared scroll budget is a share of it. */
export const sidebarHeight = signal(0);
/** T3 Code's thread details panel, opened from the header's panel controls. */
export const detailsOpen = signal(false);

/** Pinned and Active start open and can be folded by hand. T3 keeps the remaining
 * shelves bottom-anchored: the Working shelf opens itself while it has tasks; Settled
 * and Archived stay collapsed until you open them. The user's own close of the Working
 * shelf is final for this launch: a task landing must not reopen it. */
export const pinnedShelfOpen = signal(true);
export const activeShelfOpen = signal(true);
export const workingShelfUserClosed = signal(false);
export const settledShelfOpen = signal(false);
export const archivedShelfOpen = signal(false);

/* The width a previous window left behind, once per launch: reading it is a step
 * off the render path, and a window that opens before it lands only ever starts at
 * the default. */
void readStoredSidebarWidth().then((stored) => {
  if (stored === null) return;
  sidebarWidth.set(resolveInitialSidebarWidth(stored, windowSize().width));
});

/** Slide the sidebar in and out, animating the frames the next commit moves. */
export function toggleSidebar() {
  LayoutAnimation.configureNext({
    duration: duration(MOTION.base),
    update: { type: "easeInEaseOut" },
    create: { type: "easeOut", property: "opacity" },
    delete: { type: "easeIn", property: "opacity" },
  });
  sidebarOpen.set(!sidebarOpen());
}

/** The same slide for the details panel. */
export function toggleDetails() {
  LayoutAnimation.configureNext({
    duration: duration(MOTION.base),
    update: { type: "easeInEaseOut" },
    create: { type: "easeOut", property: "opacity" },
    delete: { type: "easeIn", property: "opacity" },
  });
  detailsOpen.set(!detailsOpen());
}
