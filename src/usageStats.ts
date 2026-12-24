/**
 * The usage dashboard's arithmetic, with no renderer, daemon or storage in it.
 *
 * A record is one positive increase of a thread's meter, so summing records is
 * summing spend: the daemon already removed repeated cumulative snapshots and
 * splits per model. Days are the viewer's local calendar days, built with local
 * Date arithmetic rather than dividing timestamps by 24 hours, so a DST change
 * neither drops nor doubles a day.
 */

import type { AgentKind, UsageRecord } from "./protocol";

export type UsageRange = "7d" | "30d" | "90d" | "1y";

export const USAGE_RANGES: readonly UsageRange[] = ["7d", "30d", "90d", "1y"];

/** Calendar days shown for each period, including today. */
export const USAGE_RANGE_DAYS: Record<UsageRange, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
  "1y": 365,
};

/** How many weeks the activity calendar shows, independent of the selected period. */
export const USAGE_HEATMAP_WEEKS = 26;

/** The order every agent series and legend uses, so the same agent keeps the same color. */
export const USAGE_AGENT_ORDER: readonly AgentKind[] = ["pi", "ei", "dsh", "codex", "claude", "omp", "agy"];

export const USAGE_WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type UsageWeekday = (typeof USAGE_WEEKDAYS)[number];

export type ScopedUsageRecord = UsageRecord & { environmentId: string };

export type UsageTokenKey = "input" | "cacheRead" | "cacheWrite" | "output";
export const USAGE_TOKEN_KEYS: readonly UsageTokenKey[] = ["input", "cacheRead", "cacheWrite", "output"];

export type UsageDay = {
  dayKey: string;
  atMs: number;
  total: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  records: number;
  byAgent: Record<AgentKind, number>;
};

export type UsageTrendRow = UsageDay & Record<AgentKind, number>;

export type UsageTokenSegment = {
  key: UsageTokenKey;
  tokens: number;
  share: number;
};

export type UsageAgentTotal = {
  agent: AgentKind;
  tokens: number;
  share: number;
  records: number;
  sessions: number;
};

export type UsageModelTotal = {
  key: string;
  provider: string | null;
  model: string | null;
  tokens: number;
  share: number;
  records: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
};

export type UsageProjectTotal = {
  key: string;
  projectId: string;
  environmentId: string;
  label: string;
  tokens: number;
  share: number;
  records: number;
};

export type UsageHeatCell = {
  week: string;
  weekIndex: number;
  weekday: UsageWeekday;
  weekdayIndex: number;
  dayKey: string;
  atMs: number;
  tokens: number;
  /** sqrt(tokens), so a low day stays visible beside a peak day on the color ramp. */
  value: number;
};

export type UsageHeatmap = {
  weeks: { key: string; atMs: number }[];
  cells: UsageHeatCell[];
  startMs: number;
  endMs: number;
  total: number;
  max: number;
  peak: { dayKey: string; atMs: number; tokens: number } | null;
  activeDays: number;
};

export type UsageReport = {
  range: UsageRange;
  days: UsageDay[];
  trend: UsageTrendRow[];
  totals: {
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    total: number;
    records: number;
  };
  sessions: number;
  activeDays: number;
  cacheHitRate: number | null;
  peakDay: UsageDay | null;
  tokens: UsageTokenSegment[];
  byAgent: UsageAgentTotal[];
  byModel: UsageModelTotal[];
  byProject: UsageProjectTotal[];
  heatmap: UsageHeatmap;
  rangeStartMs: number;
  rangeEndMs: number;
};

export function isUsageRange(value: string | null | undefined): value is UsageRange {
  return value === "7d" || value === "30d" || value === "90d" || value === "1y";
}

function pad2(value: number): string {
  return value < 10 ? "0" + value : String(value);
}

/** Local calendar date as YYYY-MM-DD; deliberately not toISOString(), which is UTC. */
export function localDayKey(ms: number): string {
  const date = new Date(ms);
  return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
}

export function startOfLocalDay(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Adds calendar days in local time, preserving the clock time across DST where possible. */
export function addLocalDays(ms: number, days: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}

/** Monday is 0, Sunday is 6 in the calendar heatmap. */
export function mondayWeekday(ms: number): number {
  return (new Date(ms).getDay() + 6) % 7;
}

export function startOfLocalWeek(ms: number): number {
  return addLocalDays(startOfLocalDay(ms), -mondayWeekday(ms));
}

/** Short numeric label "M/D" used on axes and small captions; language-neutral. */
export function shortDate(ms: number): string {
  const date = new Date(ms);
  return date.getMonth() + 1 + "/" + date.getDate();
}

/** The earliest record any dashboard period or the fixed activity calendar can show. */
export function usageFetchSince(now: number): number {
  const days = Math.max(USAGE_RANGE_DAYS["1y"], USAGE_HEATMAP_WEEKS * 7);
  return addLocalDays(startOfLocalDay(now), -(days - 1));
}

function emptyAgentCounts(): Record<AgentKind, number> {
  return { pi: 0, ei: 0, dsh: 0, codex: 0, claude: 0, omp: 0, agy: 0 };
}

function emptyDay(atMs: number): UsageDay {
  return {
    dayKey: localDayKey(atMs),
    atMs,
    total: 0,
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    records: 0,
    byAgent: emptyAgentCounts(),
  };
}

export function aggregateUsage(
  input: readonly ScopedUsageRecord[],
  range: UsageRange,
  now: number,
): UsageReport {
  const today = startOfLocalDay(now);
  const dayCount = USAGE_RANGE_DAYS[range];
  const rangeStartMs = addLocalDays(today, -(dayCount - 1));
  const rangeEndMs = addLocalDays(today, 1);

  // Build every day in the window first, so the trend has a slot for a quiet day.
  const days: UsageDay[] = [];
  const dayIndex = new Map<string, number>();
  for (let index = 0; index < dayCount; index += 1) {
    const atMs = addLocalDays(rangeStartMs, index);
    dayIndex.set(localDayKey(atMs), index);
    days.push(emptyDay(atMs));
  }

  const sessions = new Set<string>();
  const agentSessions = new Map<AgentKind, Set<string>>();
  const agentRecords = new Map<AgentKind, number>();
  const modelMap = new Map<string, UsageModelTotal>();
  const projectMap = new Map<string, UsageProjectTotal>();
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let totalRecords = 0;

  const heatStartMs = addLocalDays(startOfLocalWeek(today), -(USAGE_HEATMAP_WEEKS - 1) * 7);
  const heatMap = new Map<string, number>();
  let heatTotal = 0;

  for (const record of input) {
    const tokens = record.inputTokens + record.outputTokens + record.cacheReadTokens + record.cacheWriteTokens;
    if (!(tokens > 0) || !Number.isFinite(record.atMs)) continue;

    if (record.atMs >= heatStartMs && record.atMs < rangeEndMs) {
      const key = localDayKey(record.atMs);
      heatMap.set(key, (heatMap.get(key) ?? 0) + tokens);
      heatTotal += tokens;
    }

    if (record.atMs < rangeStartMs || record.atMs >= rangeEndMs) continue;
    const index = dayIndex.get(localDayKey(record.atMs));
    if (index === undefined) continue;
    const day = days[index]!;
    day.total += tokens;
    day.input += record.inputTokens;
    day.cacheRead += record.cacheReadTokens;
    day.cacheWrite += record.cacheWriteTokens;
    day.output += record.outputTokens;
    day.records += 1;
    day.byAgent[record.agent] = (day.byAgent[record.agent] ?? 0) + tokens;

    inputTokens += record.inputTokens;
    cacheReadTokens += record.cacheReadTokens;
    cacheWriteTokens += record.cacheWriteTokens;
    outputTokens += record.outputTokens;
    totalRecords += 1;

    const sessionKey = record.environmentId + "\u0000" + record.threadId;
    sessions.add(sessionKey);
    let agentSet = agentSessions.get(record.agent);
    if (agentSet === undefined) {
      agentSet = new Set<string>();
      agentSessions.set(record.agent, agentSet);
    }
    agentSet.add(sessionKey);
    agentRecords.set(record.agent, (agentRecords.get(record.agent) ?? 0) + 1);

    const provider = record.modelProvider?.trim() || null;
    const model = record.modelId?.trim() || null;
    const modelKey = (provider ?? "") + "\u0000" + (model ?? "");
    let modelRow = modelMap.get(modelKey);
    if (modelRow === undefined) {
      modelRow = {
        key: modelKey,
        provider,
        model,
        tokens: 0,
        share: 0,
        records: 0,
        input: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
      };
      modelMap.set(modelKey, modelRow);
    }
    modelRow.tokens += tokens;
    modelRow.records += 1;
    modelRow.input += record.inputTokens;
    modelRow.cacheRead += record.cacheReadTokens;
    modelRow.cacheWrite += record.cacheWriteTokens;
    modelRow.output += record.outputTokens;

    const projectKey = record.environmentId + "\u0000" + record.projectId;
    let projectRow = projectMap.get(projectKey);
    if (projectRow === undefined) {
      projectRow = {
        key: projectKey,
        projectId: record.projectId,
        environmentId: record.environmentId,
        label: record.projectLabel.trim() || record.projectId,
        tokens: 0,
        share: 0,
        records: 0,
      };
      projectMap.set(projectKey, projectRow);
    }
    projectRow.tokens += tokens;
    projectRow.records += 1;
  }

  const totalTokens = inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens;
  const share = (tokens: number) => (totalTokens > 0 ? tokens / totalTokens : 0);

  const tokens: UsageTokenSegment[] = [
    { key: "input", tokens: inputTokens, share: share(inputTokens) },
    { key: "cacheRead", tokens: cacheReadTokens, share: share(cacheReadTokens) },
    { key: "cacheWrite", tokens: cacheWriteTokens, share: share(cacheWriteTokens) },
    { key: "output", tokens: outputTokens, share: share(outputTokens) },
  ];

  const byAgent: UsageAgentTotal[] = USAGE_AGENT_ORDER
    .map((agent) => {
      const agentTotal = days.reduce((sum, day) => sum + day.byAgent[agent], 0);
      return {
        agent,
        tokens: agentTotal,
        share: share(agentTotal),
        records: agentRecords.get(agent) ?? 0,
        sessions: agentSessions.get(agent)?.size ?? 0,
      };
    })
    .filter((row) => row.tokens > 0)
    .sort((left, right) => right.tokens - left.tokens);

  const byModel = Array.from(modelMap.values())
    .map((row) => ({ ...row, share: share(row.tokens) }))
    .sort((left, right) => right.tokens - left.tokens || right.records - left.records);
  const byProject = Array.from(projectMap.values())
    .map((row) => ({ ...row, share: share(row.tokens) }))
    .sort((left, right) => right.tokens - left.tokens || right.records - left.records);

  const trend: UsageTrendRow[] = days.map((day) => ({ ...day, ...day.byAgent }));

  let activeDays = 0;
  let peakDay: UsageDay | null = null;
  for (const day of days) {
    if (day.total > 0) activeDays += 1;
    if (peakDay === null || day.total > peakDay.total) peakDay = day;
  }
  if (peakDay !== null && peakDay.total === 0) peakDay = null;

  const billedInput = inputTokens + cacheReadTokens + cacheWriteTokens;
  const cacheHitRate = billedInput > 0 ? Math.min(1, cacheReadTokens / billedInput) : null;

  // The fixed 26-week calendar: every weekday of every week is a row, including
  // leading/trailing days outside the fetched range, so the axis never reorders.
  const weeks: { key: string; atMs: number }[] = [];
  const cells: UsageHeatCell[] = [];
  let heatMax = 0;
  let heatPeak: UsageHeatmap["peak"] = null;
  let heatActiveDays = 0;
  for (let weekIndex = 0; weekIndex < USAGE_HEATMAP_WEEKS; weekIndex += 1) {
    const weekStart = addLocalDays(heatStartMs, weekIndex * 7);
    const weekKey = "w" + weekIndex;
    weeks.push({ key: weekKey, atMs: weekStart });
    for (let weekdayIndex = 0; weekdayIndex < 7; weekdayIndex += 1) {
      const atMs = addLocalDays(weekStart, weekdayIndex);
      const dayKey = localDayKey(atMs);
      const tokensForDay = heatMap.get(dayKey) ?? 0;
      if (tokensForDay > 0) heatActiveDays += 1;
      if (tokensForDay > heatMax) {
        heatMax = tokensForDay;
        heatPeak = { dayKey, atMs, tokens: tokensForDay };
      }
      cells.push({
        week: weekKey,
        weekIndex,
        weekday: USAGE_WEEKDAYS[weekdayIndex]!,
        weekdayIndex,
        dayKey,
        atMs,
        tokens: tokensForDay,
        value: Math.sqrt(tokensForDay),
      });
    }
  }
  const heatmap: UsageHeatmap = {
    weeks,
    cells,
    startMs: heatStartMs,
    endMs: addLocalDays(heatStartMs, USAGE_HEATMAP_WEEKS * 7),
    total: heatTotal,
    max: heatMax,
    peak: heatPeak,
    activeDays: heatActiveDays,
  };

  return {
    range,
    days,
    trend,
    totals: {
      input: inputTokens,
      cacheRead: cacheReadTokens,
      cacheWrite: cacheWriteTokens,
      output: outputTokens,
      total: totalTokens,
      records: totalRecords,
    },
    sessions: sessions.size,
    activeDays,
    cacheHitRate,
    peakDay,
    tokens,
    byAgent,
    byModel,
    byProject,
    heatmap,
    rangeStartMs,
    rangeEndMs,
  };
}

/** Round y-axis steps for a linear chart, at most about count steps. */
export function niceScale(peak: number, count = 4): { max: number; ticks: number[] } {
  if (!Number.isFinite(peak) || peak <= 0) return { max: 0, ticks: [0] };
  const rawStep = peak / Math.max(1, count);
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const step = (normalized > 5 ? 10 : normalized > 2 ? 5 : normalized > 1 ? 2 : 1) * magnitude;
  const max = Math.ceil(peak / step) * step;
  const ticks: number[] = [];
  for (let index = 0; ; index += 1) {
    const value = index * step;
    if (value > max + step * 1e-6) break;
    ticks.push(Number(value.toPrecision(12)));
    if (ticks.length > 32) break;
  }
  return { max, ticks };
}

/** Indices of at most maxTicks points spread from first to last, always including both ends. */
export function pickTickIndices(length: number, maxTicks = 5): number[] {
  if (length <= 0) return [];
  if (maxTicks <= 1) return [0];
  if (length <= maxTicks) return Array.from({ length }, (_, index) => index);
  const picked = new Set<number>();
  for (let step = 0; step < maxTicks; step += 1) {
    picked.add(Math.round((step * (length - 1)) / (maxTicks - 1)));
  }
  return Array.from(picked).sort((left, right) => left - right);
}

export function formatShare(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return "0%";
  const percent = share * 100;
  if (percent >= 99.95) return "100%";
  if (percent < 0.1) return "<0.1%";
  return (percent >= 10 ? percent.toFixed(0) : percent.toFixed(1)) + "%";
}
