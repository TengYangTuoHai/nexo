/** Rich synthetic usage for the chart probe and its screenshots. Dates are
 * generated relative to today, so the heatmap and trend always have data in the
 * current period. */
import { mount, Scroll, signal, View } from "nsh";
import { SegmentedControl } from "../../src/ui";
import { palette } from "../../src/theme";
import { UsageReportView } from "../../src/usageCharts";
import type { AgentKind } from "../../src/protocol";
import {
  addLocalDays,
  type ScopedUsageRecord,
  type UsageRange,
  USAGE_RANGES,
  startOfLocalDay,
} from "../../src/usageStats";

const nowMs = Date.now();
const today = startOfLocalDay(nowMs);
const records: ScopedUsageRecord[] = [];
const agents: AgentKind[] = ["pi", "dsh", "claude", "codex", "ei", "omp", "agy"];
const models: Record<AgentKind, { provider: string; model: string }> = {
  pi: { provider: "deepseek", model: "deepseek-v4" },
  dsh: { provider: "deepseek", model: "deepseek-v4.1-flash" },
  claude: { provider: "anthropic", model: "claude-sonnet-4-6" },
  codex: { provider: "openai", model: "gpt-5.2-codex" },
  ei: { provider: "openai", model: "gpt-5.2" },
  omp: { provider: "anthropic", model: "claude-opus-4-6" },
  agy: { provider: "google", model: "gemini-3-pro" },
};
const projects = [
  { id: "nexo", label: "Nexo" },
  { id: "atlas", label: "Atlas Console" },
  { id: "sandbox", label: "Prompt lab" },
];

for (let back = 0; back < 300; back += 1) {
  const atMs = addLocalDays(today, -back) + 14 * 60 * 60 * 1000 + 20 * 60 * 1000;
  const weekday = (new Date(atMs).getDay() + 6) % 7;
  if (weekday >= 5 && back % 4 !== 0) continue;
  const base = 380_000 + ((back * 137_531) % 2_400_000) + (weekday < 2 ? 420_000 : 0);
  agents.forEach((agent, agentIndex) => {
    if ((back + agentIndex * 2) % 3 === 0) return;
    if (agent === "agy" && back % 5 !== 0) return;
    if (agent === "omp" && back % 3 !== 1) return;
    if (agent === "ei" && back % 4 !== 2) return;
    const weight = 1 + ((agentIndex + back) % 4) * 0.35;
    const tokens = Math.round((base * weight) / 10);
    const input = Math.round(tokens * 0.12);
    const cacheRead = Math.round(tokens * 0.58);
    const cacheWrite = Math.round(tokens * 0.06);
    const output = tokens - input - cacheRead - cacheWrite;
    const model = models[agent];
    const project = projects[(back + agentIndex) % projects.length]!;
    records.push({
      atMs: atMs + agentIndex * 37_000,
      threadId: agent + "-" + project.id + "-" + (back % 17),
      projectId: project.id,
      projectLabel: project.label,
      agent,
      modelProvider: model.provider,
      modelId: model.model,
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      environmentId: "local",
    });
  });
}

const range = signal<UsageRange>("90d");

function Probe() {
  return (
    <View testID="usage-probe" style={{ flex: 1, minHeight: 0, backgroundColor: palette.background }}>
      <View style={{ paddingHorizontal: 24, paddingTop: 20, width: 360 }}>
        <SegmentedControl
          testIDPrefix="usage-probe-period"
          options={USAGE_RANGES.map((id) => ({
            id,
            label: () => id,
            chosen: () => range() === id,
            onPress: () => range.set(id),
          }))}
        />
      </View>
      <Scroll testID="usage-probe-scroll" scrollsToTop={false} style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: 24, paddingTop: 16 }}>
        <UsageReportView records={() => records} range={range} now={() => nowMs} />
      </Scroll>
    </View>
  );
}

mount(Probe);
