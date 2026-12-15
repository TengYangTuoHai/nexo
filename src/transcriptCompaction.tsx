/** The marker a context compaction leaves in the flow, following dsh's
 * compaction row: a quiet line with the event, what the agent said it replaced,
 * and the summary behind a disclosure when the agent shared one. */

import { computed, Image, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import dshApiIcon from "../assets/icons/dsh-api.svg";
import dshChevronIcon from "../assets/icons/dsh-chevron-down.svg";
import { CONTENT_MAX_WIDTH } from "./appModel";
import { MarkdownBody } from "./markdownView";
import { palette } from "./theme";
import { EASE, MOTION, duration } from "./motion";
import type { CompactionRow } from "./timeline";
import { expandedCompactions, toggleOpen } from "./transcriptState";

const ROW_HEIGHT = 24;
const GLYPH_SIZE = 14;
const FONT_SIZE = 13;
const SEPARATOR_SIZE = 2;
const SEPARATOR_MARGIN = 8;
const BODY_INDENT = 22;
const BODY_PADDING = 4;
/** What a row's hover and disclosure do: a color change and a glyph swap, at the
 * pointer-feedback tempo. */
const ROW_STATE_TRANSITION = MOTION.instant;

const rowLayout = {
  width: "100%",
  maxWidth: CONTENT_MAX_WIDTH,
  alignSelf: "center",
  paddingHorizontal: 4,
} as const;

/** The line under the title: the agent's own counts when it reported them, and
 * otherwise what the disclosure would do. */
function detailOf(row: CompactionRow): string {
  if (row.items !== null && row.tokensBefore !== null) {
    return t("transcript.compaction.completed", { items: row.items, tokens: row.tokensBefore });
  }
  if (row.tokensBefore !== null) {
    return t("transcript.compaction.tokens", { tokens: row.tokensBefore });
  }
  return row.summary === ""
    ? t("transcript.compaction.unavailable")
    : t("transcript.compaction.expand");
}


export function CompactionRowView(props: { row: () => CompactionRow }) {
  const row = () => props.row();
  const open = () => expandedCompactions().includes(row().id);
  const expandable = () => row().summary !== "";
  const hover = signal(false);
  const color = computed(() => (hover() ? palette.foreground : palette.mutedForeground));
  const title = computed(() => t("transcript.compaction.title"));
  const detail = computed(() => detailOf(row()));

  return (
    <View
      testID={`turn-compaction-${row().id}`}
      style={{
        ...rowLayout,
        paddingTop: 2,
        paddingBottom: 2,
      }}
    >
      <View
        accessibilityLabel={`${title()}, ${detail()}`}
        accessibilityState={expandable() ? { expanded: open() } : undefined}
        onPress={() => {
          if (expandable()) toggleOpen(expandedCompactions, (ids) => expandedCompactions.set(ids), row().id);
        }}
        onMouseEnter={() => hover.set(true)}
        onMouseLeave={() => {
          if (hover()) hover.set(false);
        }}
        style={{
          width: "100%",
          height: ROW_HEIGHT,
          flexDirection: "row",
          alignItems: "center",
          cursor: expandable() ? "pointer" : "default",
        }}
      >
        <View style={{ width: 16, height: 16, marginRight: 6, position: "relative", flexShrink: 0 }}>
          <Image
            src={dshApiIcon}
            style={{
              position: "absolute",
              top: 1,
              left: 1,
              width: GLYPH_SIZE,
              height: GLYPH_SIZE,
              tintColor: color(),
              opacity: hover() && expandable() ? 0 : 1,
              transitionProperty: "opacity, colors",
              transitionDuration: duration(ROW_STATE_TRANSITION),
              transitionTimingFunction: EASE.out,
            }}
          />
          <Image
            src={dshChevronIcon}
            style={{
              position: "absolute",
              top: 1,
              left: 1,
              width: GLYPH_SIZE,
              height: GLYPH_SIZE,
              tintColor: color(),
              opacity: hover() && expandable() ? 1 : 0,
              rotate: open() ? 0 : -90,
              transitionProperty: "opacity, rotate, colors",
              transitionDuration: duration(ROW_STATE_TRANSITION),
              transitionTimingFunction: EASE.inOut,
            }}
          />
        </View>
        <Text
          style={{
            flexShrink: 0,
            color: color(),
            fontSize: FONT_SIZE,
            lineHeight: ROW_HEIGHT,
            transitionProperty: "colors",
            transitionDuration: duration(ROW_STATE_TRANSITION),
            transitionTimingFunction: EASE.out,
          }}
        >
          {title()}
        </Text>
        <View
          style={{
            width: SEPARATOR_SIZE,
            height: SEPARATOR_SIZE,
            marginHorizontal: SEPARATOR_MARGIN,
            borderRadius: 1,
            backgroundColor: palette.mutedForeground,
            flexShrink: 0,
          }}
        />
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            color: color(),
            fontSize: FONT_SIZE,
            lineHeight: ROW_HEIGHT,
            numberOfLines: 1,
            textOverflow: "ellipsis",
            transitionProperty: "colors",
            transitionDuration: duration(ROW_STATE_TRANSITION),
            transitionTimingFunction: EASE.out,
          }}
        >
          {detail()}
        </Text>
      </View>
      <If when={open() && row().summary !== ""}>
        <View
          testID={`turn-compaction-summary-${row().id}`}
          style={{
            paddingTop: BODY_PADDING,
            paddingBottom: BODY_PADDING,
            paddingLeft: BODY_INDENT,
          }}
        >
          <MarkdownBody text={row().summary} testID={`turn-compaction-markdown-${row().id}`} />
        </View>
      </If>
    </View>
  );
}
