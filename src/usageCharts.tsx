/**
 * The usage dashboard's charts and cards. Every number comes from one
 * aggregateUsage() report; this file only decides how to draw it.
 *
 * Charts are NSH Plot marks: a donut for the token mix, a calendar heatmap for
 * daily rhythm, stacked bars for usage over time, and ranked share bars for the
 * details a chart would make hard to read. Hover and keyboard tooltips are the
 * plot's own, styled with the app's popover role.
 */

import { computed, Scroll, signal, Text, View } from "nsh";
import type { TextStyle, ViewStyle } from "nsh";
import { Bar, Cell, Grid, Pie, Plot, PlotAxis } from "nsh/base/plot";
import { t } from "nsh/i18n";
import { agentName } from "./agents";
import { compactTokens } from "./composerStats";
import { EASE_NATIVE, MOTION, duration } from "./motion";
import { palette, withAlpha } from "./theme";
import { Surface } from "./ui";
import type { AgentKind } from "./protocol";
import {
  type ScopedUsageRecord,
  type UsageHeatCell,
  type UsageRange,
  type UsageReport,
  type UsageTokenSegment,
  aggregateUsage,
  formatShare,
  niceScale,
  pickTickIndices,
  shortDate,
  USAGE_AGENT_ORDER,
  USAGE_HEATMAP_WEEKS,
  type UsageTokenKey,
  type UsageTrendRow,
} from "./usageStats";

const HEAT_STEP = 17;
const HEAT_AXIS_WIDTH = 34;

type ReportProps = { report: () => UsageReport };

const TOKEN_FILL_CLASS: Record<UsageTokenKey, string> = {
  input: "fill-chart-1",
  cacheRead: "fill-chart-2",
  cacheWrite: "fill-chart-3",
  output: "fill-chart-4",
};

function agentColor(agent: AgentKind): string {
  switch (agent) {
    case "pi": return palette.chart1;
    case "ei": return palette.chart6;
    case "dsh": return palette.chart4;
    case "codex": return palette.chart5;
    case "claude": return palette.chart3;
    case "omp": return palette.chart7;
    case "agy": return palette.chart2;
    default: return palette.chart1;
  }
}

function tokenColor(key: UsageTokenKey): string {
  switch (key) {
    case "input": return palette.chart1;
    case "cacheRead": return palette.chart2;
    case "cacheWrite": return palette.chart3;
    case "output": return palette.chart4;
    default: return palette.chart1;
  }
}

function tokenFillClass(key: UsageTokenKey): string {
  return TOKEN_FILL_CLASS[key];
}

function tokenLabel(key: UsageTokenKey): string {
  switch (key) {
    case "input": return t("usageStats.input");
    case "cacheRead": return t("usageStats.cacheRead");
    case "cacheWrite": return t("usageStats.cacheWrite");
    case "output": return t("usageStats.output");
  }
}

function weekdayLabel(weekday: string): string {
  switch (weekday) {
    case "mon": return t("usageStats.weekday.mon");
    case "tue": return t("usageStats.weekday.tue");
    case "wed": return t("usageStats.weekday.wed");
    case "thu": return t("usageStats.weekday.thu");
    case "fri": return t("usageStats.weekday.fri");
    case "sat": return t("usageStats.weekday.sat");
    default: return t("usageStats.weekday.sun");
  }
}

function tabular(): TextStyle {
  return { fontVariant: ["tabular-nums"] };
}

function chartMotion() {
  return {
    enter: { duration: duration(MOTION.instant), easing: EASE_NATIVE.out },
    exit: { duration: duration(MOTION.instant), easing: EASE_NATIVE.out },
    update: { duration: duration(MOTION.fast), easing: EASE_NATIVE.out },
  };
}

function tooltipStyle(): ViewStyle {
  return {
    backgroundColor: palette.popover,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 3,
    minWidth: 120,
    boxShadow: [{ x: 0, y: 6, blur: 16, color: withAlpha(palette.shadow, 0.32) }],
  };
}

function cardTitleStyle(): TextStyle {
  return {
    color: palette.foreground,
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: -0.15,
  };
}

function mutedTextStyle(): TextStyle {
  return { color: palette.mutedForeground, fontSize: 11.5 };
}

/* ------------------------------------------------------------------ overview ---- */

function MiniStat(props: { testID?: string; label: string; value: () => string }) {
  return (
    <View style={{ flexGrow: 1, flexBasis: 78, minWidth: 72, gap: 2 }}>
      <Text testID={props.testID} style={{ color: palette.foreground, fontSize: 16, fontWeight: "600", letterSpacing: -0.2, ...tabular() }}>
        {props.value()}
      </Text>
      <Text style={{ color: palette.mutedForeground, fontSize: 11, numberOfLines: 1 }}>{props.label}</Text>
    </View>
  );
}

function OverviewCard(props: ReportProps) {
  const tokens = () => compactTokens(props.report().totals.total);
  const cacheHit = () => {
    const rate = props.report().cacheHitRate;
    return rate === null ? t("usageStats.notAvailable") : formatShare(rate);
  };
  return (
    <Surface testID="usage-overview" style={{ flex: 1, padding: 18, gap: 16, justifyContent: "space-between" }}>
      <View style={{ gap: 5 }}>
        <Text style={{ color: palette.mutedForeground, fontSize: 12, fontWeight: "500" }}>{t("usageStats.totalTokens")}</Text>
        <Text
          testID="usage-total-value"
          accessibilityLabel={t("usageStats.totalA11y", { tokens: tokens() })}
          style={{ color: palette.foreground, fontSize: 34, fontWeight: "600", letterSpacing: -1.1, lineHeight: 40, ...tabular() }}
        >
          {tokens()}
        </Text>
        <Text testID="usage-range-summary" style={{ color: palette.mutedForeground, fontSize: 12 }}>
          {t("usageStats.rangeSummary", { from: shortDate(props.report().rangeStartMs), to: shortDate(props.report().rangeEndMs - 1) })}
        </Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 14, rowGap: 12 }}>
        <MiniStat testID="usage-sessions" label={t("usageStats.threads")} value={() => String(props.report().sessions)} />
        <MiniStat testID="usage-active-days" label={t("usageStats.activeDays")} value={() => String(props.report().activeDays)} />
        <MiniStat testID="usage-updates" label={t("usageStats.updates")} value={() => String(props.report().totals.records)} />
        <MiniStat testID="usage-cache-hit" label={t("usageStats.cacheHit")} value={cacheHit} />
      </View>
    </Surface>
  );
}

/* ----------------------------------------------------------------- token pie ---- */

function TokenTooltip(props: ReportProps & { hovered: () => UsageTokenKey | null }) {
  const segment = () => {
    const key = props.hovered();
    return key === null ? null : props.report().tokens.find((entry) => entry.key === key) ?? null;
  };
  return (
    <View testID="usage-token-tooltip" style={tooltipStyle()}>
      <If when={segment() !== null}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: tokenColor(segment()!.key) }} />
          <Text style={{ color: palette.foreground, fontSize: 12, fontWeight: "600" }}>{tokenLabel(segment()!.key)}</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 16 }}>
          <Text style={{ color: palette.foreground, fontSize: 12.5, fontWeight: "500", ...tabular() }}>{compactTokens(segment()!.tokens)}</Text>
          <Text style={{ color: palette.mutedForeground, fontSize: 11.5, ...tabular() }}>{formatShare(segment()!.share)}</Text>
        </View>
      </If>
    </View>
  );
}

function TokenMixCard(props: ReportProps) {
  const hovered = signal<UsageTokenKey | null>(null);
  const slices = computed(() => props.report().tokens.filter((segment) => segment.tokens > 0));
  const hoveredSegment = () => {
    const key = hovered();
    return key === null ? null : props.report().tokens.find((entry) => entry.key === key) ?? null;
  };
  const centerValue = () => compactTokens(hoveredSegment()?.tokens ?? props.report().totals.total);
  const centerLabel = () => hoveredSegment() === null ? t("usageStats.totalShort") : tokenLabel(hoveredSegment()!.key);
  const centerCaption = () => hoveredSegment() === null ? t("usageStats.tokens") : formatShare(hoveredSegment()!.share);
  const a11y = () => t("usageStats.tokenMixA11y", {
    mix: props.report().tokens
      .filter((segment) => segment.tokens > 0)
      .map((segment) => tokenLabel(segment.key) + " " + formatShare(segment.share))
      .join(", "),
  });
  return (
    <Surface testID="usage-token-mix" style={{ flex: 1, padding: 18, gap: 12, justifyContent: "space-between" }}>
      <Text style={cardTitleStyle()}>{t("usageStats.tokenMix")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "center", columnGap: 22, rowGap: 12 }}>
        <View testID="usage-pie" style={{ width: 168, height: 168, flexShrink: 0 }}>
          <Plot
            testID="usage-token-plot"
            data={slices()}
            accessibilityLabel={a11y()}
            accessibilityValue={{ text: hoveredSegment() === null ? null : tokenLabel(hoveredSegment()!.key) + ", " + formatShare(hoveredSegment()!.share) }}
            motion={chartMotion()}
            onHoverChange={({ index }) => hovered.set(index === null ? null : slices()[index]?.key ?? null)}
            tooltipPlacement="pointer"
            tooltipOffset={10}
            tooltipContent={<TokenTooltip report={props.report} hovered={hovered} />}
            style={{ width: "100%", height: "100%" }}
          >
            <Pie value="tokens" innerRadius="64%" padAngle={0.028} sliceClass={(row: UsageTokenSegment) => tokenFillClass(row.key)} hoverLift={4} hoverDim={0.45} />
          </Plot>
          <View style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center", gap: 1, pointerEvents: "none" }}>
            <Text style={{ color: palette.mutedForeground, fontSize: 10.5, numberOfLines: 1 }}>{centerLabel()}</Text>
            <Text testID="usage-donut-center" style={{ color: palette.foreground, fontSize: 19, fontWeight: "600", letterSpacing: -0.4, ...tabular() }}>{centerValue()}</Text>
            <Text style={{ color: palette.mutedForeground, fontSize: 10.5, ...tabular() }}>{centerCaption()}</Text>
          </View>
        </View>
        <View style={{ flexGrow: 1, flexBasis: 142, minWidth: 142, maxWidth: 230, gap: 9 }}>
          <Each of={props.report().tokens} key={(segment) => segment.key}>
            {(item) => {
              const segment = item();
              return (
                <View
                  testID={"usage-token-legend-" + segment.key}
                  style={{ flexDirection: "row", alignItems: "center", gap: 7, opacity: hovered() === null || hovered() === segment.key ? 1 : 0.5 }}
                >
                  <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: tokenColor(segment.key), flexShrink: 0 }} />
                  <Text style={{ flex: 1, minWidth: 0, color: palette.foreground, fontSize: 12, numberOfLines: 1 }}>{tokenLabel(segment.key)}</Text>
                  <Text style={{ width: 44, textAlign: "right", color: palette.mutedForeground, fontSize: 11.5, ...tabular() }}>{formatShare(segment.share)}</Text>
                  <Text style={{ width: 46, textAlign: "right", color: palette.foreground, fontSize: 12, fontWeight: "500", ...tabular() }}>{compactTokens(segment.tokens)}</Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>
    </Surface>
  );
}

/* ------------------------------------------------------------------ heatmap ---- */

function HeatTooltip(props: ReportProps & { hovered: () => number | null }) {
  const cell = (): UsageHeatCell | null => {
    const index = props.hovered();
    return index === null ? null : props.report().heatmap.cells[index] ?? null;
  };
  return (
    <View testID="usage-heatmap-tooltip" style={tooltipStyle()}>
      <If when={cell() !== null}>
        <Text style={{ color: palette.foreground, fontSize: 12, fontWeight: "600" }}>{new Date(cell()!.atMs).toLocaleDateString()}</Text>
        <Text testID="usage-heatmap-tooltip-value" style={{ color: palette.mutedForeground, fontSize: 11.5, ...tabular() }}>
          {t("usageStats.tokensCount", { tokens: compactTokens(cell()!.tokens) })}
        </Text>
      </If>
    </View>
  );
}

function HeatmapCard(props: ReportProps & { width: () => number }) {
  const hovered = signal<number | null>(null);
  const hoveredCell = (): UsageHeatCell | null => {
    const index = hovered();
    return index === null ? null : props.report().heatmap.cells[index] ?? null;
  };
  const rows = computed(() => props.report().heatmap.cells.map((cell) => ({
    week: cell.week,
    weekday: weekdayLabel(cell.weekday),
    value: cell.value,
  })));
  /* Use the width the report has, not the window's: a 520pt window's stacked
   * card fits 26 smaller cells, while a phone keeps full cells in the sideways
   * scroll rather than shrinking them below a readable size. */
  const step = () => {
    const weeks = props.report().heatmap.weeks.length;
    if (weeks === 0 || props.width() < 470) return HEAT_STEP;
    return Math.max(10, Math.min(HEAT_STEP, Math.floor((props.width() - 36 - HEAT_AXIS_WIDTH - 2) / weeks)));
  };
  const plotWidth = () => props.report().heatmap.weeks.length * step() + 2;
  const plotHeight = () => 7 * step() + 4;
  const totalWidth = () => plotWidth() + HEAT_AXIS_WIDTH;
  const peak = () => props.report().heatmap.peak;
  const heatmap = () => props.report().heatmap;
  const a11y = () => t("usageStats.heatA11y", {
    weeks: String(USAGE_HEATMAP_WEEKS),
    tokens: compactTokens(heatmap().total),
    active: String(heatmap().activeDays),
  });
  return (
    <Surface testID="usage-heatmap-card" style={{ padding: 18, gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
        <Text style={cardTitleStyle()}>{t("usageStats.heatmapTitle")}</Text>
        <Text style={mutedTextStyle()}>{t("usageStats.lastWeeks", { count: USAGE_HEATMAP_WEEKS })}</Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 28, rowGap: 14 }}>
        <Scroll horizontal scrollsToTop={false} style={{ flexGrow: 0, flexShrink: 0, maxWidth: "100%" }}>
          <View testID="usage-heatmap" style={{ width: totalWidth(), height: plotHeight() + 4 }}>
            <Plot
              testID="usage-heatmap-plot"
              data={rows()}
              xScale={{ type: "band", paddingInner: 0.14, paddingOuter: 0.02 }}
              yScale={{ type: "band", paddingInner: 0.14, paddingOuter: 0.02 }}
              colorScale={{ type: "sequential", domain: [0, Math.sqrt(Math.max(1, heatmap().max))], range: [palette.chartEmpty, palette.chart1] }}
              accessibilityLabel={a11y()}
              accessibilityValue={{
                text: hoveredCell() === null ? null : new Date(hoveredCell()!.atMs).toLocaleDateString() + ", " + t("usageStats.tokensCount", { tokens: compactTokens(hoveredCell()!.tokens) }),
              }}
              motion={chartMotion()}
              onHoverChange={({ index }) => hovered.set(index)}
              tooltipPlacement="pointer"
              tooltipOffset={10}
              tooltipContent={<HeatTooltip report={props.report} hovered={hovered} />}
              style={{ width: plotWidth(), height: plotHeight(), marginLeft: HEAT_AXIS_WIDTH }}
            >
              <Cell x="week" y="weekday" value="value" cornerRadii={3} inactiveOpacity={0.5} hoverCellClass="rounded-sm outline-2 outline-foreground" />
              <PlotAxis placement="left" labelClass="pr-2 text-xs text-muted-foreground" />
            </Plot>
          </View>
        </Scroll>
        <View style={{ flexGrow: 1, flexBasis: 174, minWidth: 160, gap: 11, justifyContent: "center" }}>
          <View style={{ gap: 2 }}>
            <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{t("usageStats.peakDay")}</Text>
            <View style={{ flexDirection: "row", alignItems: "baseline", gap: 7 }}>
              <Text testID="usage-peak-day-tokens" style={{ color: palette.foreground, fontSize: 16, fontWeight: "600", ...tabular() }}>
                {peak() === null ? t("usageStats.notAvailable") : compactTokens(peak()!.tokens)}
              </Text>
              <Text style={{ color: palette.mutedForeground, fontSize: 11.5 }}>{peak() === null ? "" : shortDate(peak()!.atMs)}</Text>
            </View>
          </View>
          <View style={{ gap: 2 }}>
            <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{t("usageStats.heatActiveDays")}</Text>
            <Text testID="usage-heat-active-days" style={{ color: palette.foreground, fontSize: 14, fontWeight: "500", ...tabular() }}>
              {t("usageStats.ofDays", { active: heatmap().activeDays, total: USAGE_HEATMAP_WEEKS * 7 })}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <Text style={{ color: palette.mutedForeground, fontSize: 10.5 }}>{t("usageStats.less")}</Text>
            <View style={{ width: 84, height: 8, borderRadius: 4, backgroundImage: "linear-gradient(to right, " + palette.chartEmpty + ", " + palette.chart1 + ")" }} />
            <Text style={{ color: palette.mutedForeground, fontSize: 10.5 }}>{t("usageStats.more")}</Text>
          </View>
        </View>
      </View>
    </Surface>
  );
}

/* --------------------------------------------------------------------- trend ---- */

function TrendTooltip(props: ReportProps & { hovered: () => number | null }) {
  const row = (): UsageTrendRow | null => {
    const index = props.hovered();
    return index === null ? null : props.report().trend[index] ?? null;
  };
  const activeAgents = computed(() => {
    const current = row();
    return current === null ? [] : USAGE_AGENT_ORDER.filter((agent) => current[agent] > 0);
  });
  return (
    <View testID="usage-trend-tooltip" style={tooltipStyle()}>
      <If when={row() !== null}>
        <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 18, marginBottom: 2 }}>
          <Text style={{ color: palette.foreground, fontSize: 12, fontWeight: "600" }}>{new Date(row()!.atMs).toLocaleDateString()}</Text>
          <Text style={{ color: palette.foreground, fontSize: 12, fontWeight: "600", ...tabular() }}>{compactTokens(row()!.total)}</Text>
        </View>
        <Each of={activeAgents()} key={(agent) => agent}>
          {(item) => {
            const agent = item();
            return (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: agentColor(agent), flexShrink: 0 }} />
                <Text style={{ flex: 1, minWidth: 0, color: palette.mutedForeground, fontSize: 11.5 }}>{agentName(agent)}</Text>
                <Text style={{ color: palette.foreground, fontSize: 11.5, ...tabular() }}>{compactTokens(row()![agent])}</Text>
              </View>
            );
          }}
        </Each>
      </If>
    </View>
  );
}

function TrendCard(props: ReportProps) {
  const hovered = signal<number | null>(null);
  const hoveredDay = (): UsageTrendRow | null => {
    const index = hovered();
    return index === null ? null : props.report().trend[index] ?? null;
  };
  const scale = computed(() => niceScale(Math.max(0, ...props.report().trend.map((day) => day.total)), 4));
  const xTicks = computed(() => pickTickIndices(props.report().trend.length, props.report().range === "7d" ? 7 : 5));
  const a11y = () => t("usageStats.trendA11y", {
    range: String(props.report().days.length),
    tokens: compactTokens(props.report().totals.total),
  });
  return (
    <Surface testID="usage-trend-card" style={{ flex: 1, padding: 18, gap: 10, minWidth: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
        <Text style={cardTitleStyle()}>{t("usageStats.trendTitle")}</Text>
        <Text style={mutedTextStyle()}>{t("usageStats.trendHint")}</Text>
      </View>
      <Plot
        testID="usage-trend-plot"
        data={props.report().trend}
        xScale={{ type: "band", paddingInner: 0.24, paddingOuter: 0.04, maxBandWidth: 38 }}
        yScale={{ type: "linear", domain: [0, Math.max(1, scale().max)] }}
        accessibilityLabel={a11y()}
        accessibilityValue={{
          text: hoveredDay() === null ? null : new Date(hoveredDay()!.atMs).toLocaleDateString() + ", " + t("usageStats.tokensCount", { tokens: compactTokens(hoveredDay()!.total) }),
        }}
        motion={chartMotion()}
        onHoverChange={({ index }) => hovered.set(index)}
        tooltipPlacement="pointer"
        tooltipOffset={10}
        tooltipContent={<TrendTooltip report={props.report} hovered={hovered} />}
        style={{ height: 206, marginLeft: 42, marginBottom: 26 }}
      >
        <Grid y={scale().ticks} class="stroke-border" />
        <Bar value={(day: UsageTrendRow) => day.pi} stack="usage" class="fill-chart-1" cornerRadii={2} inactiveOpacity={0.55} />
        <Bar value={(day: UsageTrendRow) => day.ei} stack="usage" class="fill-chart-6" cornerRadii={2} inactiveOpacity={0.55} />
        <Bar value={(day: UsageTrendRow) => day.dsh} stack="usage" class="fill-chart-4" cornerRadii={2} inactiveOpacity={0.55} />
        <Bar value={(day: UsageTrendRow) => day.codex} stack="usage" class="fill-chart-5" cornerRadii={2} inactiveOpacity={0.55} />
        <Bar value={(day: UsageTrendRow) => day.claude} stack="usage" class="fill-chart-3" cornerRadii={2} inactiveOpacity={0.55} />
        <Bar value={(day: UsageTrendRow) => day.omp} stack="usage" class="fill-chart-7" cornerRadii={2} inactiveOpacity={0.55} />
        <Bar value={(day: UsageTrendRow) => day.agy} stack="usage" class="fill-chart-2" cornerRadii={2} inactiveOpacity={0.55} />
        <PlotAxis
          placement="left"
          tickValues={scale().ticks}
          format={(value) => compactTokens(value)}
          labelClass="pr-2 text-xs text-muted-foreground"
        />
        <PlotAxis
          placement="bottom"
          tickValues={xTicks()}
          format={(index) => shortDate(props.report().trend[Math.round(index)]?.atMs ?? 0)}
          labelClass="pt-2 text-xs text-muted-foreground"
        />
      </Plot>
    </Surface>
  );
}

/* ------------------------------------------------------------- ranked shares ---- */

type RankedRow = {
  key: string;
  testID: string;
  label: string;
  sublabel: string;
  tokens: number;
  share: number;
  color: string;
};

function ShareBar(props: { share: number; color: string }) {
  const fill = () => Math.max(0.0001, Math.min(1, props.share));
  return (
    <View style={{ height: 4, borderRadius: 2, flexDirection: "row", overflow: "hidden", backgroundColor: palette.muted }}>
      <View style={{ flex: fill(), borderRadius: 2, backgroundColor: props.color }} />
      <View style={{ flex: 1 - fill() }} />
    </View>
  );
}

function RankedCard(props: {
  testID: string;
  title: string;
  hint?: string;
  rows: () => readonly RankedRow[];
  more?: () => number;
}) {
  return (
    <Surface testID={props.testID} style={{ flex: 1, padding: 18, gap: 14, minWidth: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
        <Text style={cardTitleStyle()}>{props.title}</Text>
        <If when={props.hint !== undefined && props.hint !== ""}>
          <Text style={mutedTextStyle()}>{props.hint ?? ""}</Text>
        </If>
      </View>
      <If when={props.rows().length === 0}>
        <Text style={{ color: palette.mutedForeground, fontSize: 12 }}>{t("usageStats.noData")}</Text>
      </If>
      <View style={{ gap: 12 }}>
        <Each of={props.rows()} key={(row) => row.key}>
          {(item) => {
            const row = item();
            return (
              <View testID={row.testID} style={{ gap: 5 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                    <Text style={{ color: palette.foreground, fontSize: 12.5, fontWeight: "500", numberOfLines: 1 }}>{row.label}</Text>
                    <If when={row.sublabel !== ""}>
                      <Text style={{ color: palette.mutedForeground, fontSize: 10.5, numberOfLines: 1 }}>{row.sublabel}</Text>
                    </If>
                  </View>
                  <Text style={{ color: palette.mutedForeground, fontSize: 11.5, ...tabular() }}>{formatShare(row.share)}</Text>
                  <Text style={{ width: 52, textAlign: "right", color: palette.foreground, fontSize: 12.5, fontWeight: "500", ...tabular() }}>{compactTokens(row.tokens)}</Text>
                </View>
                <ShareBar share={row.share} color={row.color} />
              </View>
            );
          }}
        </Each>
      </View>
      <If when={(props.more?.() ?? 0) > 0}>
        <Text style={{ color: palette.mutedForeground, fontSize: 11 }}>{t("usageStats.moreItems", { count: props.more?.() ?? 0 })}</Text>
      </If>
    </Surface>
  );
}

function AgentShareCard(props: ReportProps) {
  const rows = computed<RankedRow[]>(() => props.report().byAgent.map((row) => ({
    key: row.agent,
    testID: "usage-agent-row-" + row.agent,
    label: agentName(row.agent),
    sublabel: t("usageStats.threadsCount", { count: row.sessions }),
    tokens: row.tokens,
    share: row.share,
    color: agentColor(row.agent),
  })));
  return (
    <Surface testID="usage-agents-card" style={{ flex: 1, padding: 18, gap: 14, minWidth: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
        <Text style={cardTitleStyle()}>{t("usageStats.byAgent")}</Text>
        <Text style={mutedTextStyle()}>{t("usageStats.byAgentHint")}</Text>
      </View>
      <View style={{ gap: 12 }}>
        <Each of={rows()} key={(row) => row.key}>
          {(item) => {
            const row = item();
            return (
              <View testID={row.testID} style={{ gap: 5 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: row.color, flexShrink: 0 }} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: palette.foreground, fontSize: 12.5, numberOfLines: 1 }}>{row.label}</Text>
                      <Text style={{ color: palette.mutedForeground, fontSize: 10.5, numberOfLines: 1 }}>{row.sublabel}</Text>
                    </View>
                  </View>
                  <Text style={{ color: palette.mutedForeground, fontSize: 11.5, ...tabular() }}>{formatShare(row.share)}</Text>
                  <Text style={{ width: 52, textAlign: "right", color: palette.foreground, fontSize: 12.5, fontWeight: "500", ...tabular() }}>{compactTokens(row.tokens)}</Text>
                </View>
                <ShareBar share={row.share} color={row.color} />
              </View>
            );
          }}
        </Each>
      </View>
    </Surface>
  );
}

function ModelShareCard(props: ReportProps) {
  const rows = computed<RankedRow[]>(() => props.report().byModel.slice(0, 8).map((row, index) => ({
    key: (row.provider ?? "") + ":" + (row.model ?? ""),
    testID: "usage-model-row-" + index,
    label: row.model ?? t("usageStats.unknownModel"),
    sublabel: row.provider ?? "",
    tokens: row.tokens,
    share: row.share,
    color: palette.primary,
  })));
  const more = () => Math.max(0, props.report().byModel.length - 8);
  return (
    <RankedCard
      testID="usage-models-card"
      title={t("usageStats.topModels")}
      hint={t("usageStats.byTokens")}
      rows={rows}
      more={more}
    />
  );
}

function ProjectShareCard(props: ReportProps) {
  const rows = computed<RankedRow[]>(() => props.report().byProject.slice(0, 8).map((row, index) => ({
    key: row.key,
    testID: "usage-project-row-" + index,
    label: row.label,
    sublabel: "",
    tokens: row.tokens,
    share: row.share,
    color: palette.primary,
  })));
  const more = () => Math.max(0, props.report().byProject.length - 8);
  return (
    <RankedCard
      testID="usage-projects-card"
      title={t("usageStats.topProjects")}
      hint={t("usageStats.byTokens")}
      rows={rows}
      more={more}
    />
  );
}

/* --------------------------------------------------------------------- report ---- */

export function UsageReportView(props: {
  records: () => readonly ScopedUsageRecord[];
  range: () => UsageRange;
  now: () => number;
}) {
  const width = signal(0);
  const report = computed(() => aggregateUsage(props.records(), props.range(), props.now()));
  const wide = () => width() >= 840;
  const cell = (grow: number) => ({
    flex: wide() ? grow : undefined,
    width: wide() ? undefined : ("100%" as const),
    minWidth: 0,
  });
  return (
    <View
      testID="usage-report"
      onLayout={(event) => width.set(event.bounds.size.width)}
      style={{ width: "100%", gap: 16 }}
    >
      <View style={{ flexDirection: wide() ? "row" : "column", alignItems: "stretch", gap: 16 }}>
        <View style={cell(1)}><OverviewCard report={report} /></View>
        <View style={cell(1.08)}><TokenMixCard report={report} /></View>
      </View>
      <HeatmapCard report={report} width={width} />
      <View style={{ flexDirection: wide() ? "row" : "column", alignItems: "stretch", gap: 16 }}>
        <View style={cell(1.55)}><TrendCard report={report} /></View>
        <View style={cell(1)}><AgentShareCard report={report} /></View>
      </View>
      <View style={{ flexDirection: wide() ? "row" : "column", alignItems: "stretch", gap: 16 }}>
        <View style={cell(1)}><ModelShareCard report={report} /></View>
        <View style={cell(1)}><ProjectShareCard report={report} /></View>
      </View>
      <Text testID="usage-footnote" style={{ color: palette.mutedForeground, fontSize: 11, lineHeight: 16 }}>
        {t("usageStats.footnote")}
      </Text>
    </View>
  );
}
