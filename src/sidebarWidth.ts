import { Storage } from "nsh";

/* The sidebar's width, and the rules that bound it, follow T3 Code's
 * `apps/web/src/components/threadSidebarWidth.ts`: the same default, the same
 * floor, and a ceiling that leaves the chat lane its own minimum rather than
 * letting the sidebar swallow the window. */

/** T3 Code's `THREAD_SIDEBAR_WIDTH_STORAGE_KEY` (`chat_thread_sidebar_width`),
 * in this app's own storage. */
export const SIDEBAR_WIDTH_STORAGE_KEY = "sidebar_width";
/** T3 Code's `THREAD_SIDEBAR_DEFAULT_WIDTH`: 16rem. */
export const SIDEBAR_DEFAULT_WIDTH = 256;
/** T3 Code's `THREAD_SIDEBAR_MIN_WIDTH`: 13rem, the floor a drag cannot go under. */
export const SIDEBAR_MIN_WIDTH = 208;
/** T3 Code's `THREAD_MAIN_CONTENT_MIN_WIDTH`: 40rem, the chat lane a drag can
 * never take, however wide the window is. */
export const MAIN_MIN_WIDTH = 640;

/** T3 Code's `resolveThreadSidebarMinimumWidth`: the floor is 13rem, unless the
 * sidebar's own brand row needs more than that to stay whole. */
export function resolveSidebarMinimumWidth(brandWidth: number): number {
  return Math.max(SIDEBAR_MIN_WIDTH, Math.ceil(brandWidth));
}

/** T3 Code's `resolveThreadSidebarMaximumWidth`: the widest the sidebar gets in a
 * window this wide is what is left once the chat lane has its minimum. */
export function resolveSidebarMaximumWidth(viewportWidth: number, minimumWidth = SIDEBAR_MIN_WIDTH): number {
  return Math.max(minimumWidth, Math.floor(viewportWidth) - MAIN_MIN_WIDTH);
}

/** T3 Code's `resolveInitialThreadSidebarWidth`: a stored width is never below the
 * floor, and neither it nor the default is ever above what the window can give. */
export function resolveInitialSidebarWidth(storedWidth: number | null, viewportWidth: number): number {
  const preferred = storedWidth === null ? SIDEBAR_DEFAULT_WIDTH : Math.max(SIDEBAR_MIN_WIDTH, storedWidth);
  return Math.min(preferred, resolveSidebarMaximumWidth(viewportWidth));
}

/** The width a previous window left the sidebar at, `null` when none was kept or
 * what was kept is not a width. A storage failure reads as none: the window opens
 * at the default rather than failing to open. */
export async function readStoredSidebarWidth(): Promise<number | null> {
  try {
    const raw = await Storage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw === null) return null;
    const width = Number(raw);
    return Number.isFinite(width) ? width : null;
  } catch {
    return null;
  }
}

/** Keep the width a drag ended at, so the next window opens at it (T3 Code writes
 * the same key to localStorage as the drag commits). Losing it is not worth a
 * message: the sidebar simply starts at the default again. */
export function storeSidebarWidth(width: number): void {
  void Storage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(Math.round(width))).catch(() => {});
}
