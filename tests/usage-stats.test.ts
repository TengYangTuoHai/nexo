/** The usage dashboard's arithmetic: cumulative records become local-day,
 * agent, model and project totals, and the fixed 26-week calendar keeps its
 * window apart from the selected period. */
import { expect, test } from "nsh/test";
import type { AgentKind } from "../src/protocol";
import {
  addLocalDays,
  aggregateUsage,
  formatShare,
  localDayKey,
  niceScale,
  pickTickIndices,
  shortDate,
  startOfLocalDay,
  USAGE_HEATMAP_WEEKS,
  usageFetchSince,
  type ScopedUsageRecord,
  type UsageRange,
} from "../src/usageStats";

const now = new Date(2026, 11, 23, 15, 30).getTime();
const today = startOfLocalDay(now);
const yesterday = addLocalDays(today, -1);

function close(actual: number, expected: number): void {
  expect(Math.abs(actual - expected)).toBeLessThan(1e-9);
}

function at(dayMs: number, hour: number, minute = 0): number {
  const date = new Date(dayMs);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute).getTime();
}

function record(
  atMs: number,
  environmentId: string,
  threadId: string,
  projectId: string,
  projectLabel: string,
  agent: AgentKind,
  modelProvider: string | null,
  modelId: string | null,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
): ScopedUsageRecord {
  return {
    atMs,
    threadId,
    projectId,
    projectLabel,
    agent,
    modelProvider,
    modelId,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    environmentId,
  };
}

const records: ScopedUsageRecord[] = [
  record(at(today, 10), "local", "t1", "p1", "Nexo", "pi", "deepseek", "dsv", 10, 20, 30, 5),
  record(at(today, 11, 30), "remote", "t2", "p1", "Nexo", "dsh", "deepseek", "dsv", 50, 10, 0, 0),
  record(at(yesterday, 9), "local", "t1", "p1", "Nexo", "pi", "deepseek", "dsv", 5, 0, 15, 0),
  record(at(addLocalDays(today, -10), 12), "local", "t3", "p2", "Atlas", "claude", "anthropic", "claude", 10, 30, 0, 0),
  record(at(addLocalDays(today, -100), 12), "local", "t4", "p2", "Atlas", "claude", "anthropic", "claude", 100, 100, 0, 0),
  record(at(addLocalDays(today, -300), 12), "local", "t5", "p3", "Sandbox", "codex", "openai", "gpt", 0, 50, 0, 0),
];

test("the selected period divides usage by local calendar days and keeps heatmap weeks separate", () => {
  const week = aggregateUsage(records, "7d", now);
  expect(week.days.length).toBe(7);
  expect(week.rangeStartMs).toBe(addLocalDays(today, -6));
  expect(week.rangeEndMs).toBe(addLocalDays(today, 1));
  expect(week.totals).toEqual({ input: 65, output: 30, cacheRead: 45, cacheWrite: 5, total: 145, records: 3 });
  expect(week.sessions).toBe(2);
  expect(week.activeDays).toBe(2);
  expect(Math.abs((week.cacheHitRate ?? 0) - 45 / 115)).toBeLessThan(1e-12);
  expect(week.peakDay?.dayKey).toBe(localDayKey(today));
  expect(week.peakDay?.total).toBe(125);
  expect(week.trend.length).toBe(7);
  expect(week.trend[6]?.total).toBe(125);
  expect(week.trend[6]?.pi).toBe(65);
  expect(week.trend[6]?.dsh).toBe(60);
  expect(week.trend[5]?.total).toBe(20);

  const month = aggregateUsage(records, "30d", now);
  expect(month.days.length).toBe(30);
  expect(month.totals.total).toBe(185);
  expect(month.totals.records).toBe(4);
  expect(month.sessions).toBe(3);
  expect(month.activeDays).toBe(3);
  expect(month.byAgent.map((row) => [row.agent, row.tokens])).toEqual([
    ["pi", 85],
    ["dsh", 60],
    ["claude", 40],
  ]);
  expect(month.byAgent[0]?.tokens).toBe(85);
  expect(month.byProject.map((row) => [row.label, row.tokens])).toEqual([
    ["Nexo", 85],
    ["Nexo", 60],
    ["Atlas", 40],
  ]);

  const quarter = aggregateUsage(records, "90d", now);
  expect(quarter.totals.total).toBe(185);

  const year = aggregateUsage(records, "1y", now);
  expect(year.days.length).toBe(365);
  expect(year.totals).toEqual({ input: 175, output: 210, cacheRead: 45, cacheWrite: 5, total: 435, records: 6 });
  expect(year.sessions).toBe(5);
  expect(year.activeDays).toBe(5);
  expect(Math.abs((year.cacheHitRate ?? 0) - 0.2)).toBeLessThan(1e-12);
  expect(year.byAgent.map((row) => [row.agent, row.tokens])).toEqual([
    ["claude", 240],
    ["pi", 85],
    ["dsh", 60],
    ["codex", 50],
  ]);
  expect(year.byProject.map((row) => [row.label, row.tokens])).toEqual([
    ["Atlas", 240],
    ["Nexo", 85],
    ["Nexo", 60],
    ["Sandbox", 50],
  ]);
  expect(year.byModel.map((row) => [row.provider, row.model, row.tokens])).toEqual([
    ["anthropic", "claude", 240],
    ["deepseek", "dsv", 145],
    ["openai", "gpt", 50],
  ]);
});

test("the token mix, shares and heatmap cells describe the same records", () => {
  const report = aggregateUsage(records, "7d", now);
  expect(report.tokens.map((segment) => [segment.key, segment.tokens])).toEqual([
    ["input", 65],
    ["cacheRead", 45],
    ["cacheWrite", 5],
    ["output", 30],
  ]);
  close(report.tokens.reduce((sum, segment) => sum + segment.share, 0), 1);

  // The heatmap keeps six months even while the cards show seven days.
  expect(report.heatmap.weeks.length).toBe(USAGE_HEATMAP_WEEKS);
  expect(report.heatmap.cells.length).toBe(USAGE_HEATMAP_WEEKS * 7);
  expect(report.heatmap.total).toBe(385);
  expect(report.heatmap.activeDays).toBe(4);
  expect(report.heatmap.peak?.tokens).toBe(200);
  expect(report.heatmap.peak?.dayKey).toBe(localDayKey(addLocalDays(today, -100)));
  const todayCell = report.heatmap.cells.find((cell) => cell.dayKey === localDayKey(today));
  expect(todayCell?.tokens).toBe(125);
  expect(todayCell?.weekday).toBe("wed");
  close(todayCell?.value ?? 0, Math.sqrt(125));
  const emptyCell = report.heatmap.cells.find((cell) => cell.dayKey === localDayKey(addLocalDays(today, -2)));
  expect(emptyCell?.tokens).toBe(0);
  expect(emptyCell?.value).toBe(0);
  // The calendar starts on a Monday and ends on a Sunday, so every column is a week.
  expect(report.heatmap.cells[0]?.weekday).toBe("mon");
  expect(report.heatmap.cells[report.heatmap.cells.length - 1]?.weekday).toBe("sun");
});

test("degenerate reports and axis helpers stay finite", () => {
  const empty = aggregateUsage([], "30d", now);
  expect(empty.totals.total).toBe(0);
  expect(empty.sessions).toBe(0);
  expect(empty.activeDays).toBe(0);
  expect(empty.cacheHitRate).toBeNull();
  expect(empty.peakDay).toBeNull();
  expect(empty.tokens.every((segment) => segment.share === 0)).toBe(true);
  expect(empty.heatmap.peak).toBeNull();
  // Records with no token growth or outside the fetched window are ignored.
  const ignored = aggregateUsage([{ ...records[0]!, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }], "7d", now);
  expect(ignored.totals.total).toBe(0);

  expect(niceScale(110, 4)).toEqual({ max: 150, ticks: [0, 50, 100, 150] });
  expect(niceScale(0, 4)).toEqual({ max: 0, ticks: [0] });
  expect(niceScale(1, 4).max).toBeGreaterThanOrEqual(1);
  expect(pickTickIndices(90, 5)).toEqual([0, 22, 45, 67, 89]);
  expect(pickTickIndices(7, 7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(pickTickIndices(5, 1)).toEqual([0]);
  expect(pickTickIndices(5, 0)).toEqual([0]);
  expect(pickTickIndices(0)).toEqual([]);

  // Future-timestamped records outside the calendar window do not inflate heatmap totals.
  const withFuture = aggregateUsage(
    [{ ...records[0]!, atMs: at(today, 25) }],
    "7d",
    now,
  );
  expect(withFuture.heatmap.total).toBe(0);
  expect(withFuture.heatmap.cells.reduce((sum, cell) => sum + cell.tokens, 0)).toBe(0);

  expect(formatShare(0.3913)).toBe("39%");
  expect(formatShare(0.099)).toBe("9.9%");
  expect(formatShare(0.0001)).toBe("<0.1%");
  expect(formatShare(1)).toBe("100%");
  expect(formatShare(0)).toBe("0%");
  expect(shortDate(at(today, 10))).toBe("12/23");

  const since = usageFetchSince(now);
  expect(since).toBeLessThanOrEqual(addLocalDays(startOfLocalDay(now), -(USAGE_HEATMAP_WEEKS * 7 - 1)));
  expect(localDayKey(since)).toBe("2025-12-24");
  for (const range of ["7d", "30d", "90d", "1y"] as UsageRange[]) {
    const report = aggregateUsage(records, range, now);
    expect(report.days.length).toBeGreaterThan(0);
    expect(report.rangeEndMs - report.rangeStartMs).toBeGreaterThan(0);
  }
});
