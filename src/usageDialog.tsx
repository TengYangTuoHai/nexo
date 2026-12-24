/**
 * The Usage dialog: owns what is read, the period picked and the loading, empty
 * and partial-failure states. The charts live in usageCharts.tsx and the
 * arithmetic in usageStats.ts.
 */

import { cleanup, computed, Scroll, signal, Text, View, windowSize } from "nsh";
import { t } from "nsh/i18n";
import { mobile } from "./platform";
import { palette, withAlpha } from "./theme";
import { Button, Dialog, Icon, IconButton, SegmentedControl, WorkingSpinner } from "./ui";
import { UsageReportView } from "./usageCharts";
import { readUsageAcrossEnvironments, type UsageFailure } from "./usageData";
import {
  aggregateUsage,
  isUsageRange,
  USAGE_RANGES,
  type ScopedUsageRecord,
  type UsageRange,
} from "./usageStats";
import chartIcon from "../assets/icons/chart.svg";
import closeIcon from "../assets/icons/x.svg";
import refreshIcon from "../assets/icons/refresh.svg";

const DIALOG_WIDTH = 1040;
const DIALOG_HEIGHT = 780;

/** Whether the Usage dialog is shown in this window. */
export const usageOpen = signal(false);

export function openUsage(): void {
  usageOpen.set(true);
}

export function closeUsage(): void {
  usageOpen.set(false);
}

function FailureNotice(props: { failures: () => readonly UsageFailure[] }) {
  return (
    <View
      testID="usage-partial"
      style={{
        borderWidth: 1,
        borderColor: withAlpha(palette.warning, 0.45),
        backgroundColor: palette.muted,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 9,
        gap: 3,
      }}
    >
      <Text style={{ color: palette.foreground, fontSize: 12, fontWeight: "600" }}>
        {t("usageStats.partialTitle")}
      </Text>
      <View style={{ gap: 2 }}>
        <Each of={props.failures()} key={(failure) => failure.environmentId + ":" + failure.kind}>
          {(item) => {
            const failure = item();
            return (
              <Text testID={"usage-failure-" + (failure.environmentId || "unknown")} style={{ color: palette.mutedForeground, fontSize: 11.5, lineHeight: 16 }}>
                {failure.label === "" ? failure.message : failure.label + ": " + failure.message}
              </Text>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

function LoadingState() {
  return (
    <View testID="usage-loading" style={{ alignItems: "center", justifyContent: "center", paddingVertical: 72, gap: 12 }}>
      <WorkingSpinner size={22} tint={palette.mutedForeground} testID="usage-loading-spinner" />
      <Text style={{ color: palette.mutedForeground, fontSize: 13 }}>{t("usageStats.loading")}</Text>
    </View>
  );
}

function EmptyState(props: {
  testID: string;
  title: string;
  description: string;
  retry?: () => void;
}) {
  return (
    <View testID={props.testID} style={{ alignItems: "center", justifyContent: "center", paddingVertical: 62, paddingHorizontal: 24, gap: 9 }}>
      <View style={{ width: 46, height: 46, borderRadius: 14, backgroundColor: palette.muted, alignItems: "center", justifyContent: "center" }}>
        <Icon src={chartIcon} size={22} tint={palette.iconMuted} />
      </View>
      <Text style={{ color: palette.foreground, fontSize: 16, fontWeight: "600", letterSpacing: -0.2, textAlign: "center" }}>{props.title}</Text>
      <Text style={{ color: palette.mutedForeground, fontSize: 12.5, lineHeight: 18, textAlign: "center", maxWidth: 380 }}>{props.description}</Text>
      <If when={props.retry !== undefined}>
        <View style={{ paddingTop: 4 }}>
          <Button label={t("usageStats.retry")} variant="secondary" size="sm" onPress={props.retry} testID="usage-retry" />
        </View>
      </If>
    </View>
  );
}

export function UsageDialog() {
  const range = signal<UsageRange>("90d");
  const records = signal<ScopedUsageRecord[] | null>(null);
  const failures = signal<UsageFailure[]>([]);
  const busy = signal(false);
  const now = signal(Date.now());
  let generation = 0;

  async function refresh() {
    const current = ++generation;
    busy.set(true);
    try {
      const result = await readUsageAcrossEnvironments(Date.now());
      if (current !== generation) return;
      records.set(result.records);
      failures.set(result.failures);
      now.set(result.readAt);
    } catch (error) {
      if (current !== generation) return;
      records.set(records() ?? []);
      failures.set([{
        environmentId: "",
        label: "",
        kind: "failed",
        message: error instanceof Error ? error.message : String(error),
      }]);
      now.set(Date.now());
    } finally {
      if (current === generation) busy.set(false);
    }
  }

  const report = computed(() => {
    const rows = records();
    return rows === null ? null : aggregateUsage(rows, range(), now());
  });
  const total = () => report()?.totals.total ?? 0;
  const loaded = () => records() !== null;
  const noHistory = () => (records()?.length ?? 0) === 0;
  const unavailable = () => loaded() && noHistory() && failures().length > 0;

  const periodLabel = (id: UsageRange) => {
    if (id === "7d") return t("usageStats.period.7d");
    if (id === "30d") return t("usageStats.period.30d");
    if (id === "90d") return t("usageStats.period.90d");
    return t("usageStats.period.1y");
  };
  const periodOptions = USAGE_RANGES.map((id) => ({
    id,
    label: () => periodLabel(id),
    chosen: () => range() === id,
    onPress: () => {
      if (isUsageRange(id)) range.set(id);
    },
  }));

  const dialogHeight = () => Math.min(DIALOG_HEIGHT, Math.max(320, windowSize().height - 64));
  const dialogTop = () => Math.max(16, Math.round((windowSize().height - dialogHeight()) / 2));
  const touch = () => windowSize().width < 620;

  const emptyTitle = () => {
    if (unavailable()) return t("usageStats.unavailableTitle");
    return noHistory() ? t("usageStats.emptyTitle") : t("usageStats.emptyPeriodTitle");
  };
  const emptyBody = () => {
    if (unavailable()) return t("usageStats.unavailableBody");
    return noHistory() ? t("usageStats.emptyBody") : t("usageStats.emptyPeriodBody");
  };

  let openRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  const clearOpenRefreshTimer = () => {
    if (openRefreshTimer !== null) {
      clearTimeout(openRefreshTimer);
      openRefreshTimer = null;
    }
  };
  cleanup(clearOpenRefreshTimer);

  return (
    <Dialog
      testID="usage-dialog"
      animation="none"
      accessibilityLabel={t("usageStats.title")}
      closeOnEscape={mobile}
      onOpen={() => {
        // The dialog reports opening from the render cycle; start the read on
        // the next task so its state writes are not part of that graph run.
        clearOpenRefreshTimer();
        openRefreshTimer = setTimeout(() => {
          openRefreshTimer = null;
          if (usageOpen() && !busy()) void refresh();
        }, 0);
      }}
      onOpenChange={(event) => {
        if (!event.open) {
          clearOpenRefreshTimer();
          closeUsage();
        }
      }}
      backdropTestID="usage-backdrop"
      backdropStyle={{ backgroundColor: palette.scrim }}
      style={{
        position: "absolute",
        top: touch() ? 0 : dialogTop(),
        alignSelf: "center",
        width: touch() ? "100%" : DIALOG_WIDTH,
        maxWidth: touch() ? "100%" : "94%",
        height: touch() ? "100%" : dialogHeight(),
        borderRadius: touch() ? 0 : 16,
        borderWidth: touch() ? 0 : 1,
        borderColor: palette.border,
        backgroundColor: palette.background,
        overflow: "hidden",
        boxShadow: [
          { x: 0, y: 18, blur: 48, color: withAlpha(palette.shadow, 0.55) },
          { x: 0, y: 2, blur: 6, color: withAlpha(palette.shadow, 0.35) },
        ],
      }}
    >
      <View style={{ flex: 1, minHeight: 0 }}>
        <View
          testID="usage-header"
          style={{
            flexShrink: 0,
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            columnGap: 14,
            rowGap: 10,
            paddingHorizontal: 22,
            paddingVertical: 14,
            borderBottomWidth: 1,
            borderBottomColor: palette.border,
            backgroundColor: palette.background,
          }}
        >
          <View style={{ flexGrow: 1, flexBasis: 200, minWidth: 170, flexDirection: "row", alignItems: "center", gap: 11 }}>
            <View style={{ width: 36, height: 36, borderRadius: 11, backgroundColor: palette.muted, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <Icon src={chartIcon} size={19} tint={palette.foreground} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text testID="usage-title" style={{ color: palette.foreground, fontSize: 19, fontWeight: "600", letterSpacing: -0.35, numberOfLines: 1 }}>
                {t("usageStats.title")}
              </Text>
              <Text style={{ color: palette.mutedForeground, fontSize: 12, numberOfLines: 1 }}>{t("usageStats.subtitle")}</Text>
            </View>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0, flexWrap: "wrap" }}>
            <View style={{ width: 276, maxWidth: "100%" }}>
              <SegmentedControl options={periodOptions} testIDPrefix="usage-period" large={touch()} />
            </View>
            <IconButton
              src={refreshIcon}
              label={busy() ? t("usageStats.refreshing") : t("usageStats.refresh")}
              testID="usage-refresh"
              large={touch()}
              disabled={busy()}
              onPress={() => {
                if (!busy()) void refresh();
              }}
            />
            <IconButton src={closeIcon} label={t("usageStats.close")} testID="usage-close" large={touch()} onPress={closeUsage} />
          </View>
        </View>

        <Scroll
          testID="usage-scroll"
          scrollsToTop={false}
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{ paddingHorizontal: 24, paddingTop: 20, paddingBottom: 28, gap: 14 }}
        >
          <If when={failures().length > 0}>
            <FailureNotice failures={failures} />
          </If>
          <If when={!loaded()}>
            <LoadingState />
          </If>
          <If when={loaded() && total() > 0}>
            <UsageReportView records={() => records() ?? []} range={range} now={now} />
          </If>
          <If when={loaded() && total() === 0}>
            <EmptyState
              testID="usage-empty"
              title={emptyTitle()}
              description={emptyBody()}
              retry={failures().length > 0 && !busy() ? () => { void refresh(); } : undefined}
            />
          </If>
        </Scroll>
      </View>
    </Dialog>
  );
}
