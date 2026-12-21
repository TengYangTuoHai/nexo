/** The transcript's minimap: a quiet rail of turn strips in the left gutter,
 * with a preview card for the turn under the pointer, following T3 Code's
 * `TimelineMinimap`. The geometry and plain-text previews live in
 * `src/transcriptMinimap.ts`; this module only draws and answers the pointer. */

import { computed, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { palette, withAlpha } from "./theme";
import { EASE, MOTION, duration } from "./motion";
import { popupSurface } from "./ui/popover";
import {
  MINIMAP_MIN_ITEMS,
  MINIMAP_PERSISTENT_GUTTER,
  minimapCurrentIndex,
  minimapGutter,
  minimapHitStrip,
  minimapIndexFromPointer,
  minimapMarkIndex,
  minimapMarks,
  minimapPreview,
  minimapRailHeight,
  minimapTopPercent,
} from "./transcriptMinimap";
import type { MinimapItem, MinimapVisibleRange } from "./transcriptMinimap";

const MARK_WIDTH = 24;
const MARK_HEIGHT = 2;
const MARK_RADIUS = 999;
const MARK_SCALES = [1, 0.667, 0.417] as const;
const RESTING_SCALE = 0.333;
const MARK_ALPHA = { active: 0.6, visible: 0.55, rest: 0.25 } as const;
const PREVIEW_WIDTH = 320;
const PREVIEW_MIN_WIDTH = 160;
const PREVIEW_PADDING = 12;
const PREVIEW_GAP = 4;
const PREVIEW_LEFT_OFFSET = 32;
const PREVIEW_MARGIN = 8;

function markScale(distance: number | null): number {
  if (distance === null) return RESTING_SCALE;
  return MARK_SCALES[distance] ?? RESTING_SCALE;
}

export function TranscriptMinimap(props: {
  items: () => readonly MinimapItem[];
  viewportWidth: () => number;
  viewportHeight: () => number;
  visibleRows: () => MinimapVisibleRange | null;
  rowCount: () => number;
  onSelect: (item: MinimapItem) => void;
}) {
  const activeIndex = signal<number | null>(null);
  const hovering = signal(false);
  const cardHeight = signal(0);

  const count = computed(() => props.items().length);
  const gutter = computed(() => minimapGutter(props.viewportWidth(), false));
  const hit = computed(() => minimapHitStrip(gutter()));
  const persistent = computed(() => gutter() >= MINIMAP_PERSISTENT_GUTTER);
  const railHeight = computed(() => minimapRailHeight(count(), props.viewportHeight()));
  const top = computed(() => Math.max(PREVIEW_MARGIN, Math.floor((props.viewportHeight() - railHeight()) / 2)));
  const marks = computed(() => minimapMarks(count(), railHeight()));
  const ready = computed(() =>
    count() >= MINIMAP_MIN_ITEMS &&
    props.viewportWidth() > 0 &&
    props.viewportHeight() > 0 &&
    hit().width > 0
  );
  const currentIndex = computed(() => minimapCurrentIndex(
    props.items().map((item) => item.rowIndex),
    props.visibleRows(),
    props.rowCount(),
  ));
  const resolvedActive = computed(() => {
    const index = activeIndex();
    return index !== null && index >= 0 && index < count() ? index : null;
  });
  const activeMark = computed(() => {
    const index = resolvedActive();
    return index === null ? null : minimapMarkIndex(index, count(), marks().length);
  });
  const preview = computed(() => {
    const index = resolvedActive();
    const item = index === null ? undefined : props.items()[index];
    if (index === null || item === undefined) return null;
    return { index, item: minimapPreview(item) };
  });
  const cardLeft = computed(() => hit().left + PREVIEW_LEFT_OFFSET);
  const cardWidth = computed(() => Math.max(
    PREVIEW_MIN_WIDTH,
    Math.min(PREVIEW_WIDTH, props.viewportWidth() - cardLeft() - PREVIEW_MARGIN),
  ));
  const cardTop = computed(() => {
    const index = preview()?.index;
    const anchor = top() + (index === undefined ? 0 : (minimapTopPercent(index, count()) / 100) * railHeight());
    const height = cardHeight();
    const preferred = height > 0 ? anchor - height / 2 : anchor;
    return Math.max(PREVIEW_MARGIN, Math.min(props.viewportHeight() - height - PREVIEW_MARGIN, preferred));
  });

  const indexAt = (y: number) => minimapIndexFromPointer({
    itemCount: count(),
    railTop: 0,
    railHeight: railHeight(),
    pointerY: y,
  });
  const updateActive = (y: number) => {
    hovering.set(true);
    activeIndex.set(indexAt(y));
  };
  const selectAt = (event: { position: { y: number }; clickCount: number }) => {
    const index = event.clickCount === 0 && resolvedActive() !== null
      ? resolvedActive()
      : indexAt(event.position.y);
    const item = index === null ? undefined : props.items()[index];
    if (item !== undefined) props.onSelect(item);
  };
  const moveActive = (delta: number) => {
    const current = activeIndex();
    const base = current ?? currentIndex() ?? 0;
    activeIndex.set(Math.max(0, Math.min(count() - 1, base + delta)));
  };
  const jump = () => {
    const index = activeIndex() ?? currentIndex() ?? 0;
    const item = props.items()[index];
    if (item !== undefined) props.onSelect(item);
  };
  const label = () => {
    const item = preview()?.item ??
      (currentIndex() === null ? null : minimapPreview(props.items()[currentIndex()!]!));
    return t("transcript.minimap.jump", { text: item?.userText ?? t("transcript.minimap.userMessage") });
  };

  return (
    <If when={ready()}>
      <View
        testID="timeline-minimap"
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          zIndex: 5,
          pointerEvents: "none",
        }}
      >
        <View
          testID="timeline-minimap-rail"
          role="button"
          focusable={true}
          accessibilityLabel={label()}
          accessibilityState={{ expanded: preview() !== null }}
          onMouseEnter={(event) => updateActive(event.position.y)}
          onMouseMove={(event) => updateActive(event.position.y)}
          onMouseLeave={() => {
            hovering.set(false);
            activeIndex.set(null);
          }}
          onPress={selectAt}
          onFocus={() => {
            if (activeIndex() === null) activeIndex.set(currentIndex() ?? 0);
          }}
          onBlur={() => activeIndex.set(null)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") moveActive(1);
            else if (event.key === "ArrowUp") moveActive(-1);
            else if (event.key === "Home") activeIndex.set(0);
            else if (event.key === "End") activeIndex.set(count() - 1);
            else if (event.key === "Escape") activeIndex.set(null);
            else if (event.key === "Enter" || event.key === " ") jump();
          }}
          style={{
            position: "absolute",
            left: hit().left,
            top: top(),
            width: hit().width,
            height: railHeight(),
            opacity: persistent() || hovering() || resolvedActive() !== null ? 1 : 0,
            cursor: "pointer",
            pointerEvents: "auto",
            borderRadius: 6,
            transitionProperty: "opacity",
            transitionDuration: duration(MOTION.instant),
            transitionTimingFunction: EASE.out,
          }}
        >
          <Each of={marks()} key={(mark) => String(mark.index)}>
            {(mark) => {
              const distance = () => {
                const active = activeMark();
                return active === null ? null : Math.abs(mark().index - active);
              };
              const inView = () => {
                const current = currentIndex();
                return current !== null && current >= mark().firstItem && current <= mark().lastItem;
              };
              const tint = () => {
                if (distance() === 0) return withAlpha(palette.mutedForeground, MARK_ALPHA.active);
                if (inView()) return withAlpha(palette.foreground, MARK_ALPHA.visible);
                return withAlpha(palette.mutedForeground, MARK_ALPHA.rest);
              };
              return (
                <View
                  testID={`timeline-minimap-mark-${mark().index}`}
                  style={{
                    position: "absolute",
                    left: 0,
                    top: (mark().topPercent / 100) * railHeight() - MARK_HEIGHT / 2,
                    width: MARK_WIDTH,
                    height: MARK_HEIGHT,
                    borderRadius: MARK_RADIUS,
                    backgroundColor: tint(),
                    transformOrigin: "left center",
                    transform: `scaleX(${markScale(distance())})`,
                    pointerEvents: "none",
                    transitionProperty: "transform, background-color",
                    transitionDuration: duration(MOTION.instant),
                    transitionTimingFunction: EASE.out,
                  }}
                />
              );
            }}
          </Each>
        </View>
        <If when={preview()}>{(shown) => (
          <View
            testID="timeline-minimap-preview"
            onLayout={(event) => cardHeight.set(event.bounds.size.height)}
            style={{
              position: "absolute",
              left: cardLeft(),
              top: cardTop(),
              width: cardWidth(),
              padding: PREVIEW_PADDING,
              gap: PREVIEW_GAP,
              pointerEvents: "none",
              ...popupSurface(),
            }}
          >
            <Text
              style={{
                color: palette.foreground,
                fontSize: 14,
                fontWeight: "500",
                lineHeight: 20,
                numberOfLines: 1,
                textOverflow: "ellipsis",
              }}
            >
              {shown().item.userText ?? t("transcript.minimap.userMessage")}
            </Text>
            <If when={shown().item.assistantText}>{(assistant) => (
              <Text
                style={{
                  color: palette.mutedForeground,
                  fontSize: 14,
                  lineHeight: 20,
                  numberOfLines: 3,
                  textOverflow: "ellipsis",
                }}
              >
                {assistant()}
              </Text>
            )}</If>
          </View>
        )}</If>
      </View>
    </If>
  );
}
