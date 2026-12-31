/** Assistant process rows, following dsh's step-process language: one 24pt
 * disclosure for thinking or a tool call, a group header for several of them,
 * and a fold over a completed turn. The row model lives in `timeline.ts`; this
 * module only draws it. */

import {
  computed,
  createAnimatedValue,
  Easing,
  effect,
  Scroll,
  signal,
  Text,
  View,
} from "nsh";
import type { ImageAsset, JSX, ScrollRef } from "nsh";
import { t } from "nsh/i18n";
import botIcon from "../assets/icons/bot.svg";
import checkIcon from "../assets/icons/check.svg";
import circleAlertIcon from "../assets/icons/circle-alert.svg";
import dshApiIcon from "../assets/icons/dsh-api.svg";
import ellipsisIcon from "../assets/icons/ellipsis.svg";
import minusIcon from "../assets/icons/minus.svg";
import { Icon, WorkingSpinner } from "./ui";
import dshBrowseIcon from "../assets/icons/dsh-browse.svg";
import dshChevronIcon from "../assets/icons/dsh-chevron-down.svg";
import dshCodeIcon from "../assets/icons/dsh-code.svg";
import dshEditIcon from "../assets/icons/dsh-edit.svg";
import dshSearchIcon from "../assets/icons/dsh-search.svg";
import dshSparkleIcon from "../assets/icons/dsh-sparkle.svg";
import dshThinkIcon from "../assets/icons/dsh-think.svg";
import {
  activeEnvironmentId,
  connection,
  CONTENT_MAX_WIDTH,
  now,
  runningThoughtId,
  runStartedAt,
} from "./appModel";
import { activeThreadId } from "./threads";
import {
  callImageFailure,
  callImageKey,
  callImageSource,
  ensureCallImage,
  retryCallImage,
} from "./callImages";
import { palette, withAlpha } from "./theme";
import { EASE, MOTION, duration, loops } from "./motion";
import {
  firstLine,
  formatRunDuration,
  formatWorkingDuration,
  isSubagentRunning,
  latestCompletedParagraphFirstLine,
  processGroupTitle,
  reasoningText,
} from "./timeline";
import type {
  CallDiff,
  CallRow,
  ProcessActivity,
  ProcessRow,
  SubagentStatus,
  SubagentStep,
  ThoughtRow,
  ToolImage,
  ToolVariant,
  TurnFoldRow,
} from "./timeline";
import { MessageImage } from "./transcriptImages";
import {
  expandedCalls,
  expandedProcessGroups,
  expandedThoughts,
  expandedTurnFolds,
  toggleOpen,
} from "./transcriptState";

const WORKING_LINE_HEIGHT = 24;
const WORKING_PADDING_TOP = 4;
const WORKING_PADDING_BOTTOM = 8;
const WORK_LINE_HEIGHT = 24;
const WORK_GAP = 6;
const DISCLOSURE_GLYPH = 14;
const THINK_FONT_SIZE = 13;
const THINK_SUMMARY_LINE_HEIGHT = 20;
const THINK_BODY_FONT_SIZE = 13;
const THINK_BODY_LINE_HEIGHT = 20;
const THINK_BODY_MAX_HEIGHT = 384;
const THINK_DOT_SIZE = 2;
const THINK_DOT_MARGIN = 8;
const THINK_FADE_WIDTH = 48;
const THINK_BODY_INDENT = 24;
const THINK_SWEEP_MS = 1500;
/* A mask, not a paint: a mask-image gradient's channels say how much of the layer
 * below shows through, so black here is a shape, not a color, and a theme has no
 * say in it. The same is true of the group body's fade below. */
const THINK_SWEEP_MASK =
  "linear-gradient(105deg, rgba(0,0,0,0) 0%, rgba(0,0,0,1) 40%, rgba(0,0,0,1) 60%, rgba(0,0,0,0) 100%)";
const SHIMMER_BAND = 72;
const SHIMMER_MS = 2200;
const SHIMMER_MASK =
  "linear-gradient(to right," +
  " rgba(0,0,0,0) 0," +
  " rgba(0,0,0,0.12) 10.8," +
  " rgba(0,0,0,0.55) 25.2," +
  " rgba(0,0,0,1) 36," +
  " rgba(0,0,0,0.55) 46.8," +
  " rgba(0,0,0,0.12) 61.2," +
  " rgba(0,0,0,0) 72," +
  " rgba(0,0,0,0) 100%)";
const GROUP_TITLE_FONT_SIZE = 14;
const GROUP_LEADING_BOX = 16;
const GROUP_BODY_MAX_HEIGHT = 400;
const GROUP_BODY_FADE = 24;
const GROUP_BODY_GAP = 4;
const GROUP_HEADER_OPEN_PADDING = 8;
const PROCESS_FLOW_GAP = 4;
const TURN_FOLD_HEIGHT = 33;
const TURN_FOLD_GAP = 16;
const CARD_INDENT = 4;
const CARD_FONT_SIZE = 11;
const CARD_LINE_HEIGHT = 19;
const TERMINAL_LINE_HEIGHT = 18;
const TERMINAL_OUTPUT_MAX_HEIGHT = 224;
const CODE_MAX_HEIGHT = 320;
const DIFF_LINE_HEIGHT = 19;
const IO_LINE_HEIGHT = 16;
const SEARCH_LINE_HEIGHT = 22;
const DIFF_MAX_LINES = 9;
const READ_MAX_LINES = 8;
const SEARCH_MAX_LINES = 8;
const PROMPT_FONT_SIZE = 14;
const PROMPT_LINE_HEIGHT = 22.75;

const processRowLayout = {
  width: "100%",
  maxWidth: CONTENT_MAX_WIDTH,
  alignSelf: "center",
  paddingHorizontal: 4,
} as const;

const messageForeground = () => withAlpha(palette.foreground, 0.9);
const thinkFade = () => `linear-gradient(to right, ${withAlpha(palette.background, 0)}, ${palette.background})`;

const ACTIVITY_ICONS: Record<ProcessActivity | "thinking", ImageAsset> = {
  thinking: dshThinkIcon,
  read: dshBrowseIcon,
  search: dshSearchIcon,
  write: dshEditIcon,
  edit: dshEditIcon,
  commands: dshApiIcon,
  code: dshCodeIcon,
  subagent: botIcon,
  tools: dshSparkleIcon,
};

const TOOL_ICONS: Record<ToolVariant, ImageAsset> = {
  read: dshBrowseIcon,
  search: dshSearchIcon,
  bash: dshApiIcon,
  write: dshEditIcon,
  edit: dshEditIcon,
  code: dshCodeIcon,
  subagent: botIcon,
  others: dshSparkleIcon,
};

const liveTitle = (activity: ProcessActivity | "thinking") => t(`transcript.live.${activity}`);
const toolTitle = (variant: ToolVariant) => t(`transcript.tool.${variant}`);

function workingLabel(): string {
  const started = runStartedAt();
  return started === null
    ? t("transcript.working")
    : t("transcript.workingFor", { duration: formatWorkingDuration(now() - started) });
}

export function WorkingRow() {
  return (
    <View style={{
      ...processRowLayout,
      borderBottomWidth: 1,
      borderBottomColor: palette.border,
      paddingTop: WORKING_PADDING_TOP,
      paddingBottom: WORKING_PADDING_BOTTOM,
      marginBottom: 8,
    }}>
      <View style={{
        height: WORKING_LINE_HEIGHT,
        flexDirection: "row",
        alignItems: "baseline",
        gap: 8,
        overflow: "hidden",
      }}>
        <LiveLabel label={workingLabel()} testId="working-row" />
      </View>
    </View>
  );
}

/** One collapsed reasoning line, opened to the whole thought. */
export function ThinkRow(props: { row: () => ThoughtRow; running: boolean }) {
  const row = () => props.row();
  const running = () => props.running;
  const open = () => expandedThoughts().includes(row().id);
  const text = computed(() => reasoningText(row().text));
  const hidden = computed(() => text() !== row().text && text().trim() === "");
  const summary = computed(() => {
    const line = running() ? latestCompletedParagraphFirstLine(text()) : firstLine(text());
    return line.replaceAll("**", "");
  });
  const preview = computed(() => !open() && summary() !== "");
  const hover = signal(false);
  const label = computed(() => (hover() ? palette.foreground : palette.mutedForeground));
  let bodyRef: ScrollRef | null = null;
  /* True from the moment the body is opened until the layout that opens it
   * has put it at its end. Only the layouts after that are new lines arriving
   * while it is open, which animate into view. */
  let opening = false;

  const line = (color: string, dotColor: string, testId: string | undefined) => (
    <View style={{ flexDirection: "row", alignItems: "center", width: "100%", minWidth: 0 }}>
      <Text
        style={{
          color,
          fontSize: THINK_FONT_SIZE,
          lineHeight: WORK_LINE_HEIGHT,
          fontWeight: "400",
          flexShrink: 0,
          transitionProperty: "colors",
          transitionDuration: duration(MOTION.instant),
          transitionTimingFunction: EASE.out,
        }}
      >
        {t("transcript.think")}
      </Text>
      <If when={preview()}>
        <View
          style={{
            width: THINK_DOT_SIZE,
            height: THINK_DOT_SIZE,
            borderRadius: 1,
            marginLeft: THINK_DOT_MARGIN,
            marginRight: THINK_DOT_MARGIN,
            flexShrink: 0,
            backgroundColor: dotColor,
          }}
        />
        <View style={{ flex: 1, minWidth: 0, position: "relative" }}>
          <Text
            testID={testId}
            style={{
              color,
              fontSize: THINK_FONT_SIZE,
              lineHeight: THINK_SUMMARY_LINE_HEIGHT,
              numberOfLines: 1,
              textOverflow: running() ? "clip" : "ellipsis",
              transitionProperty: "colors",
              transitionDuration: duration(MOTION.instant),
              transitionTimingFunction: EASE.out,
            }}
          >
            {summary()}
          </Text>
          <If when={running()}>
            <View
              style={{
                position: "absolute",
                right: 0,
                top: 0,
                bottom: 0,
                width: THINK_FADE_WIDTH,
                backgroundImage: thinkFade(),
              }}
            />
          </If>
        </View>
      </If>
    </View>
  );

  return (
    <If when={!hidden()}>
      <View
        testID={running() ? "thinking-row" : `think-row-${row().id}`}
        accessibilityLabel={t("transcript.think")}
        accessibilityState={{ expanded: open() }}
        onPress={() => toggleOpen(expandedThoughts, (ids) => expandedThoughts.set(ids), row().id)}
        onMouseEnter={() => hover.set(true)}
        onMouseLeave={() => {
          if (hover()) hover.set(false);
        }}
        style={{ width: "100%", flexDirection: "column", cursor: "pointer" }}
      >
        <View
          style={{
            height: WORK_LINE_HEIGHT,
            flexDirection: "row",
            alignItems: "center",
            gap: WORK_GAP,
            overflow: "hidden",
          }}
        >
          <DisclosureLeading
            icon={dshThinkIcon}
            glyph={DISCLOSURE_GLYPH}
            open={open}
            hover={hover}
            color={label()}
          />
          <If when={running()}>
            <ThinkSweep
              base={() => line(label(), palette.secondaryLabel, `think-summary-${row().id}`)}
              copy={() => line(palette.foreground, palette.foreground, undefined)}
            />
          </If>
          <If when={!running()}>
            <View style={{ flex: 1, minWidth: 0 }}>{line(label(), palette.secondaryLabel, `think-summary-${row().id}`)}</View>
          </If>
        </View>
        <If when={open()}>
          <Scroll
            testID={`think-scroll-${row().id}`}
            scrollsToTop={false}
            ref={(node) => {
              bodyRef = node;
              opening = node !== null;
              // Open at the end, without a scroll: the newest reasoning is what a
              // thought is read from, whether it is still being written or done.
              // The lines that arrive while it is open scroll it, as they land.
              if (node !== null) node.scrollToEnd({ animated: false });
            }}
            style={{
              maxHeight: THINK_BODY_MAX_HEIGHT,
              paddingLeft: THINK_BODY_INDENT,
              paddingTop: 4,
              paddingBottom: 4,
              minWidth: 0,
            }}
          >
            <Text
              testID={`think-details-${row().id}`}
              style={{ color: messageForeground(), fontSize: THINK_BODY_FONT_SIZE, lineHeight: THINK_BODY_LINE_HEIGHT }}
              onLayout={() => {
                const opened = opening;
                opening = false;
                if (!running() || bodyRef === null) return;
                bodyRef.scrollToEnd({ animated: !opened });
              }}
            >
              {text()}
            </Text>
          </Scroll>
        </If>
        <If when={open()}>
          <Text
            testID={`think-collapse-${row().id}`}
            onPress={() => toggleOpen(expandedThoughts, (ids) => expandedThoughts.set(ids), row().id)}
            style={{
              marginLeft: THINK_BODY_INDENT,
              marginTop: 2,
              color: palette.mutedForeground,
              fontSize: 12,
              lineHeight: 18,
              cursor: "pointer",
            }}
          >
            {t("transcript.showLess")}
          </Text>
        </If>
      </View>
    </If>
  );
}

/** A bright copy of one line swept across its muted original. Under reduced
 * motion the sweep overlay is not mounted and the loop never starts, so the
 * base line reads uniformly at rest (`DESIGN.md`). */
function ThinkSweep(props: { base: () => JSX.Element; copy: () => JSX.Element }) {
  const slide = createAnimatedValue(0);
  const measuredWidth = signal(0);
  effect(() => {
    const width = measuredWidth();
    if (!loops() || width <= 0) {
      void slide.stop();
      return;
    }
    void slide.keyframes([-width, width], {
      duration: THINK_SWEEP_MS,
      easing: Easing.linear,
      iterations: "infinite",
    });
    return () => void slide.stop();
  });
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <View
        style={{ position: "relative", width: "100%", overflow: "hidden" }}
        onLayout={(event) => {
          const width = event.bounds.size.width;
          if (width > 0 && width !== measuredWidth()) measuredWidth.set(width);
        }}
      >
        {props.base()}
        <If when={loops()}>
          <View
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: 0,
              right: 0,
              overflow: "hidden",
              maskImage: THINK_SWEEP_MASK,
              transform: [{ translateX: slide }],
            }}
          >
            <View style={{ width: "100%", transform: [{ translateX: slide.mul(-1) }] }}>{props.copy()}</View>
          </View>
        </If>
      </View>
    </View>
  );
}

function DisclosureLeading(props: {
  icon: ImageAsset;
  glyph: number;
  open: () => boolean;
  hover: () => boolean;
  color: string;
}) {
  const shown = () => props.open() || props.hover();
  return (
    <View
      style={{
        width: GROUP_LEADING_BOX,
        height: GROUP_LEADING_BOX,
        flexShrink: 0,
        position: "relative",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Icon
        src={props.icon}
        size={props.glyph}
        tint={props.color}
        style={{
          position: "absolute",
          top: 1,
          left: 1,
          opacity: shown() ? 0 : 1,
          transitionProperty: "opacity, colors",
          transitionDuration: duration(MOTION.instant),
          transitionTimingFunction: EASE.out,
        }}
      />
      <Icon
        src={dshChevronIcon}
        size={14}
        tint={props.color}
        style={{
          position: "absolute",
          top: 1,
          left: 1,
          opacity: shown() ? 1 : 0,
          rotate: props.open() ? 180 : 0,
          transitionProperty: "opacity, colors",
          transitionDuration: duration(MOTION.instant),
          transitionTimingFunction: EASE.out,
        }}
      />
    </View>
  );
}

/** A dsh step-process group. A single member draws directly; several sit under
 * one collapsing header whose title is live while the turn runs. */
export function StepProcessGroup(props: { row: () => ProcessRow }) {
  const row = () => props.row();
  const single = computed(() => (row().items.length === 1 ? row().items[0]! : null));
  const flow = () => ({
    ...processRowLayout,
    flexDirection: "column" as const,
    // A closed turn's fold row owns the gap below its line, so a fold-seat
    // group starts flush with that line instead of adding its own.
    marginTop: row().running || row().seat === "reply" ? PROCESS_FLOW_GAP : 0,
    marginBottom: GROUP_BODY_GAP,
  });
  let bodyRef: ScrollRef | null = null;
  /* True from the moment the body is opened until the layout that opens it
   * has put it at its end. Only the layouts after that are new steps arriving
   * while it is open, which animate into view. */
  let opening = false;
  const open = () => expandedProcessGroups().includes(row().id);
  const hover = signal(false);
  const color = computed(() => (hover() ? palette.foreground : palette.mutedForeground));
  const activity = computed<ProcessActivity | "thinking">(
    () => (row().running ? row().activity : row().counts[0]?.kind ?? "thinking"),
  );
  const title = computed(() => {
    if (!row().running) return processGroupTitle(row());
    const label = liveTitle(row().activity);
    return row().detail === "" ? label : `${label} · ${row().detail}`;
  });
  const thinkingOnly = computed(() => !row().running && row().counts.length === 0);
  const bodyHeight = signal(0);
  const canUp = signal(false);
  const canDown = signal(false);
  const mask = computed(() => {
    if (!canUp() && !canDown()) return undefined;
    const height = bodyHeight();
    /* A mask gradient's channels are coverage: black is the shape's ink here and
     * carries no color meaning, which is why a theme has no say in it. */
    const clear = "transparent";
    const solid = "black";
    const top = canUp() ? `${clear} 0, ${solid} ${GROUP_BODY_FADE}` : `${solid} 0`;
    const bottom = canDown()
      ? `${solid} ${Math.max(GROUP_BODY_FADE, height - GROUP_BODY_FADE)}, ${clear} ${height}`
      : `${solid} ${height}`;
    return `linear-gradient(to bottom, ${top}, ${bottom})`;
  });

  const titleLine = (tint: string, testId: string | undefined) => (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text
        testID={testId}
        style={{
          color: tint,
          fontSize: GROUP_TITLE_FONT_SIZE,
          lineHeight: WORK_LINE_HEIGHT,
          numberOfLines: 1,
          textOverflow: "ellipsis",
        }}
      >
        {title()}
      </Text>
    </View>
  );

  return (
    <>
      <If when={single() !== null}>
        <View style={flow()}>
          <GroupItem item={() => single()!} labelOnly />
          <ProcessImages row={row} />
        </View>
      </If>
      <If when={single() === null}>
        <View
          style={flow()}
          onMouseEnter={() => hover.set(true)}
          onMouseLeave={() => {
            if (hover()) hover.set(false);
          }}
        >
          <View
            testID={`process-group-${row().id}`}
            accessibilityLabel={thinkingOnly() ? t("transcript.think") : title()}
            accessibilityState={{ expanded: open() }}
            onPress={() => toggleOpen(expandedProcessGroups, (ids) => expandedProcessGroups.set(ids), row().id)}
            style={{
              width: "100%",
              flexDirection: "row",
              alignItems: "center",
              gap: WORK_GAP,
              paddingBottom: open() ? GROUP_HEADER_OPEN_PADDING : 0,
              cursor: "pointer",
            }}
          >
            <DisclosureLeading
              icon={ACTIVITY_ICONS[activity()]}
              glyph={DISCLOSURE_GLYPH}
              open={open}
              hover={hover}
              color={color()}
            />
            <If when={row().running}>
              <ThinkSweep
                base={() => titleLine(color(), `process-title-${row().id}`)}
                copy={() => titleLine(palette.foreground, undefined)}
              />
            </If>
            <If when={!row().running}>{titleLine(color(), `process-title-${row().id}`)}</If>
          </View>
          <If when={open()}>
            <Scroll
              testID={`process-body-${row().id}`}
              scrollsToTop={false}
              ref={(node) => {
                bodyRef = node;
                opening = node !== null;
                // Open at the end, without a scroll: the newest step is what a
                // chain is read from, whether it is still running or done. The
                // steps that arrive while it is open scroll it, as they land.
                if (node !== null) node.scrollToEnd({ animated: false });
              }}
              style={{
                marginTop: 4,
                maxHeight: GROUP_BODY_MAX_HEIGHT,
                gap: GROUP_BODY_GAP,
                maskImage: mask(),
              }}
              onLayout={(event) => bodyHeight.set(event.bounds.size.height)}
              onScroll={(event) => {
                canUp.set(event.offset.y > 1);
                canDown.set(event.offset.y < event.contentSize.height - event.size.height - 1);
              }}
            >
              <Each of={row().items} key={(item) => item.id}>
                {(item) => (
                  <View
                    onLayout={() => {
                      const opened = opening;
                      opening = false;
                      if (!row().running || bodyRef === null) return;
                      bodyRef.scrollToEnd({ animated: !opened });
                    }}
                  >
                    <GroupItem item={item} />
                  </View>
                )}
              </Each>
            </Scroll>
          </If>
          <ProcessImages row={row} />
        </View>
      </If>
    </>
  );
}

/** One picture a tool result carried, in the form the daemon sent it.
 *
 * An inline picture is drawn as it is. A referenced one is fetched the first time
 * its row is drawn — the bytes are on the daemon beside the thread, and asking for
 * them here is what keeps them out of every frame that lists the call. The box is
 * sized from the header the daemon read, so the picture does not resize the row
 * under the reader when it lands. */
function CallImage(props: { image: () => ToolImage; index: number; compact: boolean; prefix: string }) {
  const image = () => props.image();
  const threadId = () => activeThreadId();
  const environment = () => activeEnvironmentId();
  const key = () => {
    const current = image();
    const thread = threadId();
    return current.kind === "ref" && thread !== null
      ? callImageKey(environment(), thread, current.ref)
      : null;
  };
  effect(() => {
    const current = image();
    const thread = threadId();
    // Reading the connection too is what retries the pictures of a thread that
    // was opened while its daemon was still connecting.
    const ready = connection();
    if (current.kind !== "ref" || thread === null || ready === "disconnected") return;
    ensureCallImage(callImageKey(environment(), thread, current.ref), environment(), thread, current.ref);
  });
  const source = () => {
    const current = image();
    if (current.kind === "data") return current.src;
    const cacheKey = key();
    return cacheKey === null ? null : callImageSource(cacheKey);
  };
  const failure = () => {
    const cacheKey = key();
    return cacheKey === null ? null : callImageFailure(cacheKey);
  };
  const expected = () => {
    const current = image();
    return current.kind === "ref" && current.width !== undefined && current.height !== undefined
      ? { width: current.width, height: current.height }
      : undefined;
  };
  return (
    <MessageImage
      src={source()}
      index={props.index}
      compact={props.compact}
      prefix={props.prefix}
      expected={expected()}
      failed={failure() !== null}
      onRetry={() => {
        const cacheKey = key();
        const current = image();
        const thread = threadId();
        if (cacheKey === null || current.kind !== "ref" || thread === null) return;
        retryCallImage(cacheKey);
        if (connection() !== "disconnected") {
          ensureCallImage(cacheKey, environment(), thread, current.ref);
        }
      }}
    />
  );
}

/** The pictures a chain's tools read, drawn below the chain rather than inside
 * each tool's card, so they stay in reach while the chain's steps are closed. */
function ProcessImages(props: { row: () => ProcessRow }) {
  const row = () => props.row();
  const images = () => row().images ?? [];
  return (
    <If when={images().length > 0}>
      <View
        testID={`process-images-${row().id}`}
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "flex-start",
          gap: 8,
          paddingTop: 6,
          paddingBottom: 2,
        }}
      >
        <Each of={images()} key={(_, index) => String(index)}>
          {(image, index) => (
            <CallImage
              image={image}
              index={index()}
              compact={images().length > 1}
              prefix={`process-${row().id}-read`}
            />
          )}
        </Each>
      </View>
    </If>
  );
}

function GroupItem(props: { item: () => ThoughtRow | CallRow; labelOnly?: boolean }) {
  const isThought = computed(() => props.item().kind === "thought");
  return (
    <>
      <If when={isThought()}>
        <ThinkRow
          row={() => props.item() as ThoughtRow}
          running={runningThoughtId() === props.item().id}
        />
      </If>
      <If when={!isThought()}>
        <ToolRowView call={() => props.item() as CallRow} labelOnly={props.labelOnly} />
      </If>
    </>
  );
}

/** The fold a closed turn puts above its process rows. */
export function TurnFoldRowView(props: { row: () => TurnFoldRow }) {
  const row = () => props.row();
  const open = () => expandedTurnFolds().includes(row().id);
  const hover = signal(false);
  const color = computed(() => (hover() ? palette.foreground : palette.mutedForeground));
  const outcome = () => row().outcome;
  const title = () => {
    const terminal = outcome();
    if (terminal !== undefined) return t(`transcript.${terminal}`);
    const duration = row().durationMs;
    return duration === null
      ? t("transcript.completed")
      : [t("transcript.completedInPrefix"), formatRunDuration(duration), t("transcript.completedInSuffix")]
        .filter((part) => part !== "")
        .join(" ");
  };
  return (
    <View
      testID={`turn-fold-${row().turnId}`}
      accessibilityLabel={title()}
      accessibilityState={row().collapsible ? { expanded: open() } : undefined}
      onPress={() => {
        if (row().collapsible) toggleOpen(expandedTurnFolds, (ids) => expandedTurnFolds.set(ids), row().id);
      }}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => {
        if (hover()) hover.set(false);
      }}
      style={{
        ...processRowLayout,
        flexDirection: "row",
        alignItems: "center",
        height: TURN_FOLD_HEIGHT,
        gap: 4,
        borderBottomWidth: 0.5,
        borderBottomColor: palette.border,
        marginTop: TURN_FOLD_GAP,
        marginBottom: TURN_FOLD_GAP,
        cursor: row().collapsible ? "pointer" : "default",
      }}
    >
      <Text
        style={{
          color: color(),
          fontSize: GROUP_TITLE_FONT_SIZE,
          lineHeight: WORK_LINE_HEIGHT,
          flexShrink: 0,
          transitionProperty: "colors",
          transitionDuration: duration(MOTION.instant),
          transitionTimingFunction: EASE.out,
        }}
      >
        {row().durationMs === null ? title() : t("transcript.completedInPrefix")}
      </Text>
      <If when={row().durationMs}>{(duration) => (
        <Text
          style={{
            color: color(),
            fontFamily: "monospace",
            fontVariant: ["tabular-nums"],
            fontSize: GROUP_TITLE_FONT_SIZE,
            lineHeight: WORK_LINE_HEIGHT,
            flexShrink: 0,
          }}
        >
          {formatRunDuration(duration())}
        </Text>
      )}</If>
      <If when={row().durationMs}>{() => (
        <Text
          style={{
            color: color(),
            fontSize: GROUP_TITLE_FONT_SIZE,
            lineHeight: WORK_LINE_HEIGHT,
            flexShrink: 0,
          }}
        >
          {t("transcript.completedInSuffix")}
        </Text>
      )}</If>
      <If when={row().collapsible}>
        <Icon
          src={dshChevronIcon}
          size={14}
          tint={color()}
          style={{
            flexShrink: 0,
            rotate: open() ? 180 : 0,
            transitionProperty: "colors",
            transitionDuration: duration(MOTION.instant),
            transitionTimingFunction: EASE.out,
          }}
        />
      </If>
    </View>
  );
}

/** A tool call as a dsh tool row, opened to the card for its kind. */
export function ToolRowView(props: { call: () => CallRow; labelOnly?: boolean }) {
  const call = () => props.call();
  const open = () => expandedCalls().includes(call().id);
  const hover = signal(false);
  const color = computed(() => (hover() ? palette.foreground : palette.mutedForeground));
  const active = computed(() =>
    call().variant === "subagent" ? isSubagentRunning(call()) : call().running,
  );
  const summary = computed(() => {
    const output = call().output;
    return call().failed && output !== undefined ? firstLine(output) : call().label;
  });
  const subagentDuration = computed(() => {
    const current = call();
    if (current.variant !== "subagent") return "";
    const started = current.startedAtMs ?? current.at;
    if (started === null || started === undefined) return "";
    if (active()) return formatWorkingDuration(Math.max(0, now() - started));
    const ended = current.endedAtMs;
    if (ended === null || ended === undefined || ended < started) return "";
    return formatRunDuration(ended - started);
  });
  const subagentCallCount = computed(() =>
    call().variant === "subagent" ? (call().subcalls?.length ?? 0) : 0,
  );
  const diff = () => call().diff;
  const labelOnly = () => props.labelOnly === true;

  const headerGroup = (testId: string | undefined, copy: boolean) => (
    <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" }}>
      <Text
        style={{
          color: copy ? palette.foreground : color(),
          fontSize: THINK_FONT_SIZE,
          lineHeight: WORK_LINE_HEIGHT,
          flexShrink: 0,
          transitionProperty: "colors",
          transitionDuration: duration(MOTION.instant),
          transitionTimingFunction: EASE.out,
        }}
      >
        {toolTitle(call().variant)}
      </Text>
      <If when={summary() !== ""}>
        <View
          style={{
            width: THINK_DOT_SIZE,
            height: THINK_DOT_SIZE,
            borderRadius: 1,
            marginLeft: THINK_DOT_MARGIN,
            marginRight: THINK_DOT_MARGIN,
            flexShrink: 0,
            backgroundColor: palette.mutedForeground,
          }}
        />
        <Text
          testID={testId}
          style={{
            color: call().failed ? palette.error : copy ? palette.foreground : color(),
            fontSize: THINK_FONT_SIZE,
            lineHeight: WORK_LINE_HEIGHT,
            flex: 1,
            minWidth: 0,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {summary()}
        </Text>
      </If>
    </View>
  );
  const singleHeader = (testId: string | undefined, copy: boolean) => (
    <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" }}>
      <Text
        testID={testId}
        style={{
          color: call().failed ? palette.error : copy ? palette.foreground : color(),
          fontSize: THINK_FONT_SIZE,
          lineHeight: WORK_LINE_HEIGHT,
          flex: 1,
          minWidth: 0,
          numberOfLines: 1,
          textOverflow: "ellipsis",
        }}
      >
        {summary()}
      </Text>
    </View>
  );

  return (
    <View
      testID={`tool-row-${call().id}`}
      accessibilityLabel={toolTitle(call().variant)}
      accessibilityState={{ expanded: open() }}
      onPress={() => toggleOpen(expandedCalls, (ids) => expandedCalls.set(ids), call().id)}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => {
        if (hover()) hover.set(false);
      }}
      style={{ width: "100%", flexDirection: "column", cursor: "pointer" }}
    >
      <View style={{ height: WORK_LINE_HEIGHT, flexDirection: "row", alignItems: "center", gap: WORK_GAP, overflow: "hidden" }}>
        <DisclosureLeading
          icon={TOOL_ICONS[call().variant]}
          glyph={14}
          open={open}
          hover={hover}
          color={color()}
        />
        <If when={active()}>
          <ThinkSweep
            base={() => labelOnly()
              ? singleHeader(`tool-summary-${call().id}`, false)
              : headerGroup(`tool-summary-${call().id}`, false)}
            copy={() => labelOnly()
              ? singleHeader(undefined, true)
              : headerGroup(undefined, true)}
          />
        </If>
        <If when={!active()}>
          {labelOnly()
            ? singleHeader(`tool-summary-${call().id}`, false)
            : headerGroup(`tool-summary-${call().id}`, false)}
        </If>
        <If when={call().variant === "subagent" && (subagentCallCount() > 0 || subagentDuration() !== "")}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginLeft: 8, flexShrink: 0 }}>
            <If when={subagentCallCount() > 0}>
              <Text
                style={{
                  color: palette.mutedForeground,
                  fontSize: 11,
                  lineHeight: WORK_LINE_HEIGHT,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {subagentCallCount() === 1
                  ? t("subagent.toolCalls.one", { count: 1 })
                  : t("subagent.toolCalls.many", { count: subagentCallCount() })}
              </Text>
            </If>
            <If when={subagentDuration() !== ""}>
              <Text
                testID={`tool-subagent-duration-${call().id}`}
                style={{
                  color: active() ? palette.primary : palette.mutedForeground,
                  fontFamily: "monospace",
                  fontVariant: ["tabular-nums"],
                  fontSize: 11,
                  lineHeight: WORK_LINE_HEIGHT,
                }}
              >
                {subagentDuration()}
              </Text>
            </If>
          </View>
        </If>
        <If when={(diff()?.added ?? 0) + (diff()?.removed ?? 0) > 0}>
          <View style={{ flexDirection: "row", marginLeft: 10, flexShrink: 0 }}>
            <Text
              testID={`tool-diffstat-${call().id}`}
              style={{
                color: palette.success,
                fontFamily: "monospace",
                fontSize: 11,
                lineHeight: WORK_LINE_HEIGHT,
              }}
            >
              +{diff()?.added ?? 0}
            </Text>
            <Text
              style={{
                color: palette.error,
                fontFamily: "monospace",
                fontSize: 11,
                lineHeight: WORK_LINE_HEIGHT,
                marginLeft: 4,
              }}
            >
              -{diff()?.removed ?? 0}
            </Text>
          </View>
        </If>
      </View>
      <If when={open()}>
        <ToolCard call={call} />
      </If>
    </View>
  );
}

function ToolCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  const variant = () => {
    const row = call();
    if (row.variant === "subagent") return "subagent";
    if ((row.images?.length ?? 0) > 0) return "io";
    if (row.variant === "code" && row.code !== undefined) return "code";
    if (row.variant === "bash" && row.command !== undefined) return "terminal";
    if (row.diff !== undefined) return "diff";
    if (row.variant === "read" && row.path !== undefined) return "read";
    if (row.variant === "search" && row.pattern !== undefined) return "search";
    return "io";
  };
  return (
    <Each of={[variant()]} key={(kind) => kind}>
      {(kind) => {
        switch (kind()) {
          case "subagent": return <SubagentCard call={call} />;
          case "code": return <CodeCard call={call} />;
          case "terminal": return <TerminalCard call={call} />;
          case "diff": return <DiffCard call={call} />;
          case "read": return <ReadCard call={call} />;
          case "search": return <SearchCard call={call} />;
          default: return <IoCard call={call} />;
        }
      }}
    </Each>
  );
}

function cardSurface() {
  return {
    marginLeft: CARD_INDENT,
    marginRight: 0,
    marginTop: 4,
    marginBottom: 4,
    backgroundColor: palette.codeBackground,
    borderRadius: 16,
    overflow: "hidden" as const,
  };
}

function subagentStatusColor(status: SubagentStatus): string {
  switch (status) {
    case "running": return palette.primary;
    case "completed": return palette.success;
    case "failed": return palette.error;
    case "cancelled": return palette.mutedForeground;
  }
}

function subagentStatusLabel(status: SubagentStatus): string {
  return t(`subagent.status.${status}`);
}

/** A dedicated card for a delegated subagent: role, type/model/effort metadata,
 * live status and elapsed duration, delegated prompt, nested tool calls,
 * step trace and output. Images stay owned by `ProcessImages` below the chain. */
function SubagentCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  const meta = () => call().subagentMeta;
  const status = computed<SubagentStatus>(() => {
    const m = meta();
    if (m !== undefined) return m.status;
    if (call().running) return "running";
    return call().failed ? "failed" : "completed";
  });
  const active = computed(() => status() === "running");
  const title = computed(() => meta()?.role || call().label || t("transcript.subagent"));
  const subtitle = computed(() => {
    const m = meta();
    if (m === undefined) return "";
    const parts: string[] = [];
    if (m.kind) parts.push(m.kind);
    if (m.model) parts.push(m.model);
    if (m.effort) parts.push(m.effort);
    if (m.background) parts.push(t("subagent.background"));
    return parts.join(" · ");
  });
  const elapsed = computed(() => {
    const current = call();
    const started = current.startedAtMs ?? current.at;
    if (started === null || started === undefined) return "";
    if (active()) return formatWorkingDuration(Math.max(0, now() - started));
    const ended = current.endedAtMs;
    if (ended === null || ended === undefined || ended < started) return "";
    return formatRunDuration(ended - started);
  });
  const prompt = computed(() => {
    const text = meta()?.prompt?.trim() ?? "";
    if (text === "" || text === title().trim()) return "";
    return text;
  });
  const activity = computed(() => (active() ? (meta()?.activity?.trim() ?? "") : ""));
  const subcalls = () => call().subcalls ?? [];
  const steps = () => call().subagent ?? [];
  const hasImages = () => (call().images?.length ?? 0) > 0;
  const hasOutput = () => call().output !== undefined && call().output !== "";
  const showOutput = computed(() =>
    hasOutput() || (!hasImages() && subcalls().length === 0 && steps().length === 0),
  );

  return (
    <View
      testID={`tool-card-${call().id}`}
      style={{ ...cardSurface(), borderWidth: 0.5, borderColor: palette.border, flexDirection: "column" }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingVertical: 8,
          paddingHorizontal: 12,
          backgroundColor: palette.codeHeader,
        }}
      >
        <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <If when={active()}>
            <WorkingSpinner size={12} tint={palette.primary} />
          </If>
          <If when={status() === "completed"}>
            <Icon src={checkIcon} size={13} tint={palette.success} />
          </If>
          <If when={status() === "failed"}>
            <Icon src={circleAlertIcon} size={13} tint={palette.error} />
          </If>
          <If when={status() === "cancelled"}>
            <Icon src={minusIcon} size={13} tint={palette.mutedForeground} />
          </If>
        </View>
        <View style={{ flex: 1, minWidth: 0, flexDirection: "column", gap: 1 }}>
          <Text
            testID={`tool-subagent-role-${call().id}`}
            style={{
              color: palette.foreground,
              fontSize: 12,
              lineHeight: 16,
              fontWeight: "600",
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {title()}
          </Text>
          <If when={subtitle() !== ""}>
            <Text
              testID={`tool-subagent-meta-${call().id}`}
              style={{
                color: palette.mutedForeground,
                fontSize: 11,
                lineHeight: 15,
                numberOfLines: 1,
                textOverflow: "ellipsis",
              }}
            >
              {subtitle()}
            </Text>
          </If>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <If when={elapsed() !== ""}>
            <Text
              style={{
                color: palette.mutedForeground,
                fontFamily: "monospace",
                fontVariant: ["tabular-nums"],
                fontSize: CARD_FONT_SIZE,
                lineHeight: IO_LINE_HEIGHT,
              }}
            >
              {elapsed()}
            </Text>
          </If>
          <View
            style={{
              backgroundColor: palette.codeBackground,
              borderRadius: 999,
              paddingHorizontal: 8,
              paddingVertical: 1,
            }}
          >
            <Text
              testID={`tool-subagent-status-${call().id}`}
              style={{
                color: subagentStatusColor(status()),
                fontSize: 11,
                lineHeight: IO_LINE_HEIGHT,
                fontWeight: "500",
              }}
            >
              {subagentStatusLabel(status())}
            </Text>
          </View>
        </View>
      </View>

      <If when={activity() !== ""}>
        <View style={{ height: 0.5, backgroundColor: palette.border }} />
        <View style={{ paddingHorizontal: 12, paddingVertical: 6, flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text
            testID={`tool-subagent-activity-${call().id}`}
            style={{
              color: palette.mutedForeground,
              fontSize: 11,
              lineHeight: 16,
              flex: 1,
              minWidth: 0,
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {activity()}
          </Text>
        </View>
      </If>

      <If when={prompt() !== ""}>
        <View style={{ height: 0.5, backgroundColor: palette.border }} />
        <View style={{ flexDirection: "row", gap: 12, paddingHorizontal: 12, paddingVertical: 9, alignItems: "flex-start" }}>
          <Text
            style={{
              color: palette.mutedForeground,
              fontSize: CARD_FONT_SIZE,
              lineHeight: 17,
              fontWeight: "600",
              flexShrink: 0,
            }}
          >
            {t("subagent.prompt")}
          </Text>
          <Scroll scrollsToTop={false} style={{ flex: 1, minWidth: 0, maxHeight: 110 }}>
            <Text
              testID={`tool-subagent-prompt-${call().id}`}
              style={{
                color: palette.secondaryLabel,
                fontSize: 12,
                lineHeight: 17,
              }}
            >
              {prompt()}
            </Text>
          </Scroll>
        </View>
      </If>

      <If when={subcalls().length > 0}>
        <View style={{ height: 0.5, backgroundColor: palette.border }} />
        <View testID={`tool-subagent-calls-${call().id}`} style={{ paddingHorizontal: 8, paddingVertical: 6, gap: 2 }}>
          <Text
            style={{
              color: palette.mutedForeground,
              fontSize: 11,
              fontWeight: "600",
              paddingHorizontal: 4,
              paddingBottom: 2,
              fontVariant: ["tabular-nums"],
            }}
          >
            {subcalls().length === 1
              ? t("subagent.toolCalls.one", { count: 1 })
              : t("subagent.toolCalls.many", { count: subcalls().length })}
          </Text>
          <Each of={subcalls()} key={(sub) => sub.id}>
            {(sub) => <ToolRowView call={sub} />}
          </Each>
        </View>
      </If>

      <If when={steps().length > 0}>
        <View style={{ height: 0.5, backgroundColor: palette.border }} />
        <View
          testID={`tool-subagent-${call().id}`}
          style={{ paddingHorizontal: 12, paddingVertical: 9, gap: 4 }}
        >
          <Text style={{ color: palette.mutedForeground, fontSize: 11, fontWeight: "600" }}>
            {t("transcript.subagent")}
          </Text>
          <Scroll scrollsToTop={false} style={{ maxHeight: 160 }}>
            <View style={{ gap: 3 }}>
              <Each of={steps()} key={(_, index) => String(index)}>
                {(step, index) => (
                  <Text
                    testID={`tool-subagent-step-${call().id}-${index()}`}
                    style={{
                      color: subagentStepIsCall(step()) ? palette.foreground : palette.mutedForeground,
                      fontFamily: subagentStepIsCall(step()) ? "monospace" : undefined,
                      fontSize: CARD_FONT_SIZE,
                      lineHeight: IO_LINE_HEIGHT,
                    }}
                  >
                    {subagentStepText(step())}
                  </Text>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>

      <If when={showOutput()}>
        <View style={{ height: 0.5, backgroundColor: palette.border }} />
        <View style={{ flexDirection: "row", gap: 14, padding: 12, alignItems: "flex-start" }}>
          <Text
            style={{
              color: palette.mutedForeground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: IO_LINE_HEIGHT,
              flexShrink: 0,
            }}
          >
            OUT
          </Text>
          <Scroll scrollsToTop={false} style={{ flex: 1, minWidth: 0, maxHeight: 160 }}>
            <Text
              testID={`tool-subagent-output-${call().id}`}
              style={{
                color: status() === "failed" ? palette.error : palette.foreground,
                fontFamily: "monospace",
                fontSize: CARD_FONT_SIZE,
                lineHeight: IO_LINE_HEIGHT,
              }}
            >
              {call().output ?? (active() ? t("transcript.running") : t("transcript.noOutput"))}
            </Text>
          </Scroll>
        </View>
      </If>
    </View>
  );
}

/** A `run_code` program: the source it ran, what it printed, and the tools it
 * dispatched under it. A sub-call is the same row as any other call, so opening
 * one opens its own card rather than a second kind of summary. */
function CodeCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  const subcalls = () => call().subcalls ?? [];
  const hasOutput = () => (call().output !== undefined && call().output !== "")
    || call().failed
    || call().running;
  return (
    <View testID={`tool-card-${call().id}`} style={{ ...cardSurface(), borderWidth: 0.5, borderColor: palette.border }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingVertical: 8,
          paddingHorizontal: 12,
          backgroundColor: palette.codeHeader,
        }}
      >
        <Text
          style={{
            color: palette.mutedForeground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: IO_LINE_HEIGHT,
          }}
        >
          {call().language ?? t("transcript.program")}
        </Text>
        <If when={call().failed}>
          <Text
            style={{
              color: palette.error,
              backgroundColor: palette.codeBackground,
              borderRadius: 999,
              paddingHorizontal: 8,
              fontSize: 12,
              lineHeight: IO_LINE_HEIGHT,
              flexShrink: 0,
            }}
          >
            {t("transcript.failed")}
          </Text>
        </If>
      </View>
      <Scroll scrollsToTop={false} style={{ maxHeight: CODE_MAX_HEIGHT, padding: 12 }}>
        <Text
          style={{
            color: palette.foreground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: CARD_LINE_HEIGHT,
          }}
        >
          {call().code}
        </Text>
      </Scroll>
      <If when={hasOutput()}>
        <View style={{ height: 0.5, backgroundColor: palette.border }} />
        <View style={{ flexDirection: "row", gap: 14, padding: 12, alignItems: "flex-start" }}>
          <Text
            style={{
              color: palette.mutedForeground,
              fontFamily: "monospace",
              fontSize: CARD_FONT_SIZE,
              lineHeight: IO_LINE_HEIGHT,
              flexShrink: 0,
            }}
          >
            OUT
          </Text>
          <Scroll scrollsToTop={false} style={{ flex: 1, minWidth: 0, maxHeight: 150 }}>
            <Text
              style={{
                color: call().failed ? palette.error : palette.foreground,
                fontFamily: "monospace",
                fontSize: CARD_FONT_SIZE,
                lineHeight: IO_LINE_HEIGHT,
              }}
            >
              {call().output ?? (call().running ? t("transcript.running") : t("transcript.noOutput"))}
            </Text>
          </Scroll>
        </View>
      </If>
      <If when={subcalls().length > 0}>
        <View style={{ height: 0.5, backgroundColor: palette.border }} />
        <View style={{ paddingHorizontal: 8, paddingVertical: 6, gap: 2 }}>
          <Each of={subcalls()} key={(sub) => sub.id}>
            {(sub) => <ToolRowView call={sub} />}
          </Each>
        </View>
      </If>
    </View>
  );
}

function TerminalCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  return (
    <View testID={`tool-card-${call().id}`} style={{ ...cardSurface(), borderWidth: 0.5, borderColor: palette.border }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 12,
          paddingTop: 9,
          paddingBottom: 9,
          paddingLeft: 30,
          paddingRight: 14,
          borderBottomWidth: 0.5,
          borderBottomColor: palette.border,
        }}
      >
        <Text
          style={{
            position: "absolute",
            left: 12,
            top: 9,
            color: palette.mutedForeground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: TERMINAL_LINE_HEIGHT,
          }}
        >
          $
        </Text>
        <Text
          style={{
            color: palette.foreground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: TERMINAL_LINE_HEIGHT,
            flex: 1,
            minWidth: 0,
          }}
        >
          {call().command}
        </Text>
        <If when={call().failed}>
          <Text
            style={{
              color: palette.error,
              backgroundColor: palette.codeHeader,
              borderRadius: 999,
              paddingHorizontal: 8,
              fontSize: 12,
              lineHeight: TERMINAL_LINE_HEIGHT,
              flexShrink: 0,
            }}
          >
            {t("transcript.failed")}
          </Text>
        </If>
      </View>
      <Scroll scrollsToTop={false} style={{ maxHeight: TERMINAL_OUTPUT_MAX_HEIGHT, padding: 12, paddingLeft: 30 }}>
        <Text
          style={{
            color: call().output === undefined ? palette.mutedForeground : palette.foreground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: TERMINAL_LINE_HEIGHT,
          }}
        >
          {call().output ?? t("transcript.noOutput")}
        </Text>
      </Scroll>
    </View>
  );
}

function DiffCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  const files = () => {
    const diff = call().diff;
    return diff?.files ?? (diff ? [{ path: call().path, lines: diff.lines }] : []);
  };
  return (
    <View testID={`tool-card-${call().id}`} style={cardSurface()}>
      <Each of={files()} key="index">
        {(file) => <DiffContents path={file().path} lines={file().lines} />}
      </Each>
      <If when={call().failed && call().output}>
        <Text style={{ color: palette.error, padding: 12 }}>{call().output}</Text>
      </If>
    </View>
  );
}

function DiffContents(props: { path?: string; lines: CallDiff["lines"] }) {
  const expanded = signal(false);
  const shown = computed(() => {
    const lines = props.lines;
    if (expanded() || lines.length <= DIFF_MAX_LINES) return { lines, hidden: 0 };
    const head = Math.ceil(DIFF_MAX_LINES / 2);
    const tail = DIFF_MAX_LINES - head;
    return {
      lines: [
        ...lines.slice(0, head),
        { kind: "gap" as const, text: "" },
        ...lines.slice(lines.length - tail),
      ],
      hidden: lines.length - DIFF_MAX_LINES,
    };
  });
  return (
    <View>
      <If when={props.path !== undefined}>
        <Text
          style={{
            color: palette.mutedForeground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: 18,
            paddingVertical: 8,
            paddingLeft: 22,
            paddingRight: 18,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.path}
        </Text>
      </If>
      <Each of={shown().lines} key={(line, index) => `${line.kind}-${index}`}>
        {(line) => {
          const kind = () => line().kind;
          return (
            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                minHeight: DIFF_LINE_HEIGHT,
                paddingLeft: kind() === "context" || kind() === "gap" ? 22 : 19,
                paddingRight: 22,
                borderLeftWidth: kind() === "add" || kind() === "remove" ? 3 : 0,
                borderLeftColor:
                  kind() === "add" ? palette.success : kind() === "remove" ? palette.error : "transparent",
                backgroundColor:
                  kind() === "add"
                    ? palette.diffAdditionSurface
                    : kind() === "remove"
                      ? palette.diffDeletionSurface
                      : "transparent",
              }}
            >
              <If
                when={kind() === "gap"}
                else={
                  <Text
                    style={{
                      color:
                        kind() === "add"
                          ? palette.success
                          : kind() === "remove"
                            ? palette.error
                            : palette.foreground,
                      fontFamily: "monospace",
                      fontSize: CARD_FONT_SIZE,
                      lineHeight: DIFF_LINE_HEIGHT,
                    }}
                  >
                    {kind() === "add" ? "+ " : kind() === "remove" ? "- " : "  "}
                    {line().text}
                  </Text>
                }
              >
                <Icon src={ellipsisIcon} size={12} tint={palette.mutedForeground} style={{ marginTop: 3 }} />
              </If>
            </View>
          );
        }}
      </Each>
      <If when={shown().hidden > 0}>
        <View onPress={() => expanded.set(true)} style={{ paddingVertical: 2, paddingLeft: 22, cursor: "pointer" }}>
          <Text style={{ color: palette.mutedForeground, fontFamily: "monospace", fontSize: CARD_FONT_SIZE, lineHeight: DIFF_LINE_HEIGHT }}>
            {shown().hidden === 1
              ? t("transcript.moreLines.one", { count: shown().hidden })
              : t("transcript.moreLines.many", { count: shown().hidden })}
          </Text>
        </View>
      </If>
    </View>
  );
}

function ReadCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  const offset = () => call().offset ?? 1;
  const expanded = signal(false);
  const lines = computed(() => (call().output ?? "").split("\n"));
  const shown = computed(() => {
    const all = lines();
    const start = offset();
    if (expanded() || all.length <= READ_MAX_LINES) {
      return {
        entries: all.map((text, index) => ({ text, lineNumber: start + index as number | null })),
        hidden: 0,
      };
    }
    const head = Math.ceil(READ_MAX_LINES / 2);
    const tail = READ_MAX_LINES - head;
    const tailStart = all.length - tail;
    return {
      entries: [
        ...all.slice(0, head).map((text, index) => ({ text, lineNumber: start + index as number | null })),
        { text: "", lineNumber: null },
        ...all.slice(tailStart).map((text, index) => ({ text, lineNumber: start + tailStart + index as number | null })),
      ],
      hidden: all.length - READ_MAX_LINES,
    };
  });
  const lastNumber = () => offset() + lines().length - 1;
  const gutterWidth = () => Math.max(3, String(lastNumber()).length) * 7;
  return (
    <View testID={`tool-card-${call().id}`} style={cardSurface()}>
      <View style={{ flexDirection: "row", gap: 12, paddingVertical: 8, paddingLeft: 22, paddingRight: 18 }}>
        <Text
          style={{
            color: palette.mutedForeground,
            fontFamily: "monospace",
            fontSize: CARD_FONT_SIZE,
            lineHeight: 18,
            flex: 1,
            minWidth: 0,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {call().path}
        </Text>
        <If when={shown().hidden > 0}>
          <Text style={{ color: palette.mutedForeground, fontFamily: "monospace", fontSize: CARD_FONT_SIZE, lineHeight: 18, flexShrink: 0 }}>
            {t("transcript.showingLines", { shown: READ_MAX_LINES, total: lines().length })}
          </Text>
        </If>
      </View>
      <Each of={shown().entries} key={(entry) => (entry.lineNumber === null ? "gap" : String(entry.lineNumber))}>
        {(entry) => (
          <View style={{ flexDirection: "row", minHeight: CARD_LINE_HEIGHT, paddingLeft: 22, paddingRight: 22 }}>
            <If
              when={entry().lineNumber === null}
              else={
                <Text
                  style={{
                    color: palette.mutedForeground,
                    fontFamily: "monospace",
                    fontSize: CARD_FONT_SIZE,
                    lineHeight: CARD_LINE_HEIGHT,
                    width: gutterWidth(),
                    marginRight: 12,
                    textAlign: "right",
                    flexShrink: 0,
                  }}
                >
                  {String(entry().lineNumber ?? "")}
                </Text>
              }
            >
              <View style={{ width: gutterWidth(), marginRight: 12, alignItems: "flex-end", flexShrink: 0 }}>
                <Icon src={ellipsisIcon} size={12} tint={palette.mutedForeground} style={{ marginTop: Math.max(0, (CARD_LINE_HEIGHT - 12) / 2) }} />
              </View>
            </If>
            <Text
              style={{
                color: palette.foreground,
                fontFamily: "monospace",
                fontSize: CARD_FONT_SIZE,
                lineHeight: CARD_LINE_HEIGHT,
                flex: 1,
                minWidth: 0,
              }}
            >
              {entry().text}
            </Text>
          </View>
        )}
      </Each>
      <If when={shown().hidden > 0}>
        <View
          onPress={() => expanded.set(true)}
          style={{ paddingVertical: 2, paddingLeft: 22 + gutterWidth() + 12, cursor: "pointer" }}
        >
          <Text style={{ color: palette.mutedForeground, fontFamily: "monospace", fontSize: CARD_FONT_SIZE, lineHeight: CARD_LINE_HEIGHT }}>
            {shown().hidden === 1
              ? t("transcript.moreLines.one", { count: shown().hidden })
              : t("transcript.moreLines.many", { count: shown().hidden })}
          </Text>
        </View>
      </If>
    </View>
  );
}

function SearchCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  const expanded = signal(false);
  const lines = computed(() => {
    const output = call().output;
    return output === undefined || output === "" ? [] : output.split("\n");
  });
  const shown = computed(() => {
    const all = lines();
    if (expanded() || all.length <= SEARCH_MAX_LINES) return { lines: all.map((text) => ({ text, gap: false })), hidden: 0 };
    const head = Math.ceil(SEARCH_MAX_LINES / 2);
    const tail = SEARCH_MAX_LINES - head;
    return {
      lines: [
        ...all.slice(0, head).map((text) => ({ text, gap: false })),
        { text: "", gap: true },
        ...all.slice(all.length - tail).map((text) => ({ text, gap: false })),
      ],
      hidden: all.length - SEARCH_MAX_LINES,
    };
  });
  return (
    <View testID={`tool-card-${call().id}`} style={cardSurface()}>
      <View style={{ flexDirection: "row", gap: 12, paddingVertical: 9, paddingHorizontal: 14, backgroundColor: palette.codeHeader }}>
        <Text
          style={{
            color: palette.foreground,
            fontSize: THINK_FONT_SIZE,
            lineHeight: THINK_SUMMARY_LINE_HEIGHT,
            flex: 1,
            minWidth: 0,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {`${call().pattern} · ${lines().length === 1
            ? t("transcript.lineCount.one", { count: lines().length })
            : t("transcript.lineCount.many", { count: lines().length })}`}
        </Text>
      </View>
      <Each of={shown().lines} key={(line, index) => (line.gap ? "gap" : index)}>
        {(line) => (
          <If
            when={line().gap}
            else={
              <Text
                style={{
                  color: palette.foreground,
                  fontFamily: "monospace",
                  fontSize: CARD_FONT_SIZE,
                  lineHeight: SEARCH_LINE_HEIGHT,
                  paddingLeft: 14,
                  paddingRight: 14,
                }}
              >
                {line().text}
              </Text>
            }
          >
            <View style={{ paddingLeft: 14, paddingRight: 14, paddingVertical: Math.max(0, (SEARCH_LINE_HEIGHT - 12) / 2) }}>
              <Icon src={ellipsisIcon} size={12} tint={palette.mutedForeground} />
            </View>
          </If>
        )}
      </Each>
      <If when={shown().hidden > 0}>
        <View onPress={() => expanded.set(true)} style={{ paddingVertical: 2, paddingLeft: 14, cursor: "pointer" }}>
          <Text style={{ color: palette.mutedForeground, fontFamily: "monospace", fontSize: CARD_FONT_SIZE, lineHeight: SEARCH_LINE_HEIGHT }}>
            {shown().hidden === 1
              ? t("transcript.moreLines.one", { count: shown().hidden })
              : t("transcript.moreLines.many", { count: shown().hidden })}
          </Text>
        </View>
      </If>
    </View>
  );
}

function subagentStepIsCall(step: SubagentStep): boolean {
  return step.kind === "call";
}

function subagentStepText(step: SubagentStep): string {
  if (step.kind === "text") return step.text;
  return step.text === null ? step.name : `${step.name} · ${step.text}`;
}

function IoCard(props: { call: () => CallRow }) {
  const call = () => props.call();
  const hasImages = () => (call().images?.length ?? 0) > 0;
  const hasOutput = () => call().output !== undefined && call().output !== "";
  return (
    <View
      testID={`tool-card-${call().id}`}
      style={{ ...cardSurface(), borderWidth: 0.5, borderColor: palette.border, flexDirection: "column" }}
    >
      <If when={call().input !== ""}>
        <View style={{ flexDirection: "row", gap: 14, padding: 12, alignItems: "flex-start" }}>
          <Text style={{ color: palette.mutedForeground, fontFamily: "monospace", fontSize: CARD_FONT_SIZE, lineHeight: IO_LINE_HEIGHT, flexShrink: 0 }}>
            IN
          </Text>
          <Scroll scrollsToTop={false} style={{ flex: 1, minWidth: 0, maxHeight: 150 }}>
            <Text style={{ color: palette.foreground, fontFamily: "monospace", fontSize: CARD_FONT_SIZE, lineHeight: IO_LINE_HEIGHT }}>
              {call().input}
            </Text>
          </Scroll>
        </View>
        <View style={{ height: 0.5, backgroundColor: palette.border }} />
      </If>
      <If when={call().subagent !== undefined && call().subagent!.length > 0}>
        <View
          testID={`tool-subagent-${call().id}`}
          style={{ paddingHorizontal: 12, paddingVertical: 10, gap: 4 }}
        >
          <Text style={{ color: palette.mutedForeground, fontSize: 11, fontWeight: "600" }}>
            {t("transcript.subagent")}
          </Text>
          <Scroll scrollsToTop={false} style={{ maxHeight: 150 }}>
            <View style={{ gap: 3 }}>
              <Each of={call().subagent!} key={(_, index) => String(index)}>
                {(step, index) => (
                  <Text
                    testID={`tool-subagent-step-${call().id}-${index()}`}
                    style={{
                      color: subagentStepIsCall(step()) ? palette.foreground : palette.mutedForeground,
                      fontFamily: subagentStepIsCall(step()) ? "monospace" : undefined,
                      fontSize: CARD_FONT_SIZE,
                      lineHeight: IO_LINE_HEIGHT,
                    }}
                  >
                    {subagentStepText(step())}
                  </Text>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>
      <If when={call().detail !== undefined}>
        <View style={{ paddingHorizontal: 12, paddingTop: 10 }}>
          <Text style={{ color: palette.primary, fontSize: CARD_FONT_SIZE, lineHeight: IO_LINE_HEIGHT }}>{call().detail}</Text>
        </View>
      </If>
      {/* A tool result's pictures are drawn once, under the process chain by
          `ProcessImages`, so an open card never repeats the same grid. */}
      <If when={hasOutput() || !hasImages()}>
        <View style={{ flexDirection: "row", gap: 14, padding: 12, alignItems: "flex-start" }}>
          <Text style={{ color: palette.mutedForeground, fontFamily: "monospace", fontSize: CARD_FONT_SIZE, lineHeight: IO_LINE_HEIGHT, flexShrink: 0 }}>
            OUT
          </Text>
          <Scroll scrollsToTop={false} style={{ flex: 1, minWidth: 0, maxHeight: 150 }}>
            <Text
              style={{
                color: call().failed ? palette.error : palette.foreground,
                fontFamily: "monospace",
                fontSize: CARD_FONT_SIZE,
                lineHeight: IO_LINE_HEIGHT,
              }}
            >
              {call().output ?? (call().running ? t("transcript.running") : t("transcript.noOutput"))}
            </Text>
          </Scroll>
        </View>
      </If>
    </View>
  );
}

function LiveLabel(props: { label: string; testId: string }) {
  const slide = createAnimatedValue(0);
  const measuredWidth = signal(0);
  effect(() => {
    const width = measuredWidth();
    if (!loops() || width <= 0) {
      void slide.stop();
      return;
    }
    void slide.keyframes([0, width + SHIMMER_BAND], {
      duration: SHIMMER_MS,
      easing: Easing.linear,
      iterations: "infinite",
    });
    return () => void slide.stop();
  });
  return (
    <View
      style={{ position: "relative", flexShrink: 1, minWidth: 0, overflow: "hidden" }}
      onLayout={(event) => {
        const width = event.bounds.size.width;
        if (width > 0 && width !== measuredWidth()) measuredWidth.set(width);
      }}
    >
      <Text
        testID={props.testId}
        style={{
          color: palette.secondaryLabel,
          fontSize: PROMPT_FONT_SIZE,
          lineHeight: PROMPT_LINE_HEIGHT,
          numberOfLines: 1,
          textOverflow: "ellipsis",
        }}
      >
        {props.label}
      </Text>
      <If when={loops()}>
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: -SHIMMER_BAND,
            right: -SHIMMER_BAND,
            maskImage: SHIMMER_MASK,
            transform: [{ translateX: slide }],
          }}
        >
          <View
            style={{
              marginLeft: SHIMMER_BAND,
              transform: [{ translateX: slide.mul(-1) }],
            }}
          >
            <Text
              style={{
                color: messageForeground(),
                fontSize: PROMPT_FONT_SIZE,
                lineHeight: PROMPT_LINE_HEIGHT,
                numberOfLines: 1,
                textOverflow: "ellipsis",
              }}
            >
              {props.label}
            </Text>
          </View>
        </View>
      </If>
    </View>
  );
}
