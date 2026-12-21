/** The transcript minimap's row model and geometry: one item per user turn with
 * the final reply's text, the rail's marks and pointer mapping, and the plain
 * preview shown beside a hovered turn. Pure so the rules can be tested without
 * a window. */

import { CONTENT_MAX_WIDTH } from "./appModel";
import type { TranscriptRow } from "./timeline";

export const MINIMAP_MIN_ITEMS = 2;
export const MINIMAP_PERSISTENT_GUTTER = 48;
export const MINIMAP_TARGET_OFFSET = 24;
const ITEM_SPACING = 8;
const RAIL_MAX_HEIGHT_ROOM = 236;
const RAIL_BASE_HEIGHT = 64;
const MIN_MARK_SPACING = 5;
const HIT_STRIP_LEFT = 32;
const HIT_STRIP_MAX_WIDTH = 40;
const NAVIGATION_REACH = 14;
const PREVIEW_SOURCE_LIMIT = 1500;
const PREVIEW_LIMIT = 1500;

export type MinimapItem = {
  id: string;
  rowIndex: number;
  userText: string | null;
  assistantText: string | null;
};

export type MinimapMark = {
  index: number;
  topPercent: number;
  firstItem: number;
  lastItem: number;
};

/** One item for each user row, carrying the last assistant prose before the next
 * user row as that turn's reply. */
export function minimapItems(rows: readonly TranscriptRow[]): MinimapItem[] {
  const items: MinimapItem[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.kind !== "user") continue;
    items.push({
      id: row.id,
      rowIndex: index,
      userText: row.text,
      assistantText: finalAssistantText(rows, index),
    });
  }
  return items;
}

function finalAssistantText(rows: readonly TranscriptRow[], userIndex: number): string | null {
  let text: string | null = null;
  for (let index = userIndex + 1; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.kind === "user") break;
    if (row.kind === "assistant" && row.text.trim() !== "") text = row.text;
  }
  return text;
}

function safeSlice(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const code = text.charCodeAt(limit - 1);
  return code >= 0xd800 && code <= 0xdbff ? text.slice(0, limit - 1) : text.slice(0, limit);
}

function markdownPlainText(markdown: string): string {
  return markdown
    .replace(/\r\n?/g, "\n")
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/~~~[^\n]*\n?/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?[a-zA-Z][^>]*>/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s{0,3}(?:[-*+]|\d+\.)\s+/gm, "")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)([^*_\n]+)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** Markdown as one plain line for the minimap preview, bounded so a long reply
 * cannot cost the minimap more than its first source characters. */
export function minimapPreviewText(markdown: string | null): string | null {
  if (markdown === null) return null;
  const source = safeSlice(markdown, PREVIEW_SOURCE_LIMIT);
  const plain = markdownPlainText(source);
  return plain === "" ? null : safeSlice(plain, PREVIEW_LIMIT);
}

export function minimapPreview(item: MinimapItem): MinimapItem {
  return {
    ...item,
    userText: minimapPreviewText(item.userText),
    assistantText: minimapPreviewText(item.assistantText),
  };
}

/** The space between the transcript's edge and the centred message lane. */
export function minimapGutter(viewportWidth: number, compact: boolean): number {
  const padding = compact ? 12 : 24;
  const lane = Math.min(CONTENT_MAX_WIDTH, Math.max(0, viewportWidth - padding * 2));
  return Math.max(0, (viewportWidth - lane) / 2);
}

export function minimapRailHeight(itemCount: number, viewportHeight: number): number {
  const natural = Math.max(1, (itemCount - 1) * ITEM_SPACING);
  const bounded = Math.max(RAIL_BASE_HEIGHT, Math.floor(viewportHeight) - RAIL_MAX_HEIGHT_ROOM);
  return Math.min(natural, bounded);
}

export function minimapTopPercent(index: number, itemCount: number): number {
  if (itemCount <= 1) return 0;
  return (Math.max(0, Math.min(index, itemCount - 1)) / (itemCount - 1)) * 100;
}

/** Strips that fit the measured rail; past that, neighbouring turns share one. */
export function minimapMarkCount(itemCount: number, railHeight: number): number {
  if (railHeight <= 0) return itemCount;
  const capacity = Math.floor(railHeight / MIN_MARK_SPACING) + 1;
  return Math.min(itemCount, Math.max(2, capacity));
}

/** The strip nearest the turn's own position on the rail. */
export function minimapMarkIndex(itemIndex: number, itemCount: number, markCount: number): number {
  if (markCount >= itemCount) return itemIndex;
  return Math.round((itemIndex / (itemCount - 1)) * (markCount - 1));
}

export function minimapIndexFromPointer(input: {
  itemCount: number;
  railTop: number;
  railHeight: number;
  pointerY: number;
}): number | null {
  if (input.itemCount <= 0 || input.railHeight <= 0) return null;
  if (input.itemCount === 1) return 0;
  const progress = Math.max(0, Math.min(1, (input.pointerY - input.railTop) / input.railHeight));
  return Math.max(0, Math.min(input.itemCount - 1, Math.round(progress * (input.itemCount - 1))));
}

export function minimapMarks(itemCount: number, railHeight: number): MinimapMark[] {
  if (itemCount <= 0) return [];
  const count = minimapMarkCount(itemCount, railHeight);
  const bounds = Array.from({ length: count }, () => ({ firstItem: itemCount, lastItem: -1 }));
  for (let item = 0; item < itemCount; item += 1) {
    const mark = minimapMarkIndex(item, itemCount, count);
    const bound = bounds[mark]!;
    bound.firstItem = Math.min(bound.firstItem, item);
    bound.lastItem = Math.max(bound.lastItem, item);
  }
  return bounds.map((bound, index) => ({
    index,
    topPercent: minimapTopPercent(index, count),
    firstItem: bound.firstItem,
    lastItem: bound.lastItem,
  }));
}

export function minimapHitStrip(gutter: number): { left: number; width: number } {
  const side = Number.isFinite(gutter) ? Math.max(0, Math.floor(gutter)) : 0;
  if (side < HIT_STRIP_LEFT + NAVIGATION_REACH) {
    return { left: 0, width: Math.min(8, side) };
  }
  return {
    left: HIT_STRIP_LEFT,
    width: Math.min(HIT_STRIP_MAX_WIDTH, side - HIT_STRIP_LEFT),
  };
}

/** The first and last rows a list reports as viewable; `null` while nothing
 * is viewable. Reading only the token indices keeps the minimap from touching
 * a row's item. */
export type MinimapVisibleRange = {
  first: number;
  last: number;
};

export function minimapVisibleRange(
  viewableItems: readonly { index: number; isViewable: boolean }[],
): MinimapVisibleRange | null {
  let first: number | null = null;
  let last: number | null = null;
  for (const token of viewableItems) {
    if (!token.isViewable) continue;
    if (first === null || token.index < first) first = token.index;
    if (last === null || token.index > last) last = token.index;
  }
  return first === null || last === null ? null : { first, last };
}

/** The turn the minimap lights: the last one once the viewport includes the
 * transcript's final row, otherwise the turn whose start is the latest one at
 * or above the viewport's first row. A short final turn never reaches the top
 * of the viewport, so without the end rule it would stay darkened at the end
 * of the thread. */
export function minimapCurrentIndex(
  rowIndices: readonly number[],
  visibleRows: MinimapVisibleRange | null,
  rowCount: number,
): number | null {
  if (visibleRows === null || rowIndices.length === 0) return null;
  if (visibleRows.last >= rowCount - 1) return rowIndices.length - 1;
  const visibleRowIndex = visibleRows.first;
  let low = 0;
  let high = rowIndices.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (rowIndices[middle]! <= visibleRowIndex) low = middle + 1;
    else high = middle;
  }
  return low > 0 ? low - 1 : null;
}
