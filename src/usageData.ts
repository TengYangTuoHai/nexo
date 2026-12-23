/**
 * Gathers the usage history held by every live environment's daemon.
 *
 * A window sees one machine directly and others over forwards, but usage lives
 * with the daemon that saw the turns. Each environment is asked separately so one
 * unreachable or older daemon cannot hide the others, and the failure is carried
 * back as words for the page rather than thrown away.
 */

import { t } from "nsh/i18n";
import { commandsForEnvironment, environmentSessions, LOCAL_ENVIRONMENT } from "./environments";
import type { ScopedUsageRecord } from "./usageStats";
import { usageFetchSince } from "./usageStats";

export type UsageFailure = {
  environmentId: string;
  label: string;
  kind: "failed" | "unsupported";
  message: string;
};

export type UsageRead = {
  records: ScopedUsageRecord[];
  failures: UsageFailure[];
  readAt: number;
};

export async function readUsageAcrossEnvironments(now = Date.now()): Promise<UsageRead> {
  const sinceMs = usageFetchSince(now);
  const live = environmentSessions().filter((session) => session.status === "live");
  const records: ScopedUsageRecord[] = [];
  const failures: UsageFailure[] = [];

  await Promise.all(live.map(async (session) => {
    const label = session.id === LOCAL_ENVIRONMENT ? t("environment.thisMac") : session.label;
    const daemon = commandsForEnvironment(session.id);
    if (daemon === null) {
      failures.push({
        environmentId: session.id,
        label,
        kind: "failed",
        message: t("environment.isDisconnected"),
      });
      return;
    }
    if (!daemon.supportsUsageHistory()) {
      failures.push({
        environmentId: session.id,
        label,
        kind: "unsupported",
        message: t("usageStats.updateDaemon"),
      });
      return;
    }
    try {
      const rows = await daemon.listUsage(sinceMs);
      for (const row of rows) records.push({ ...row, environmentId: session.id });
    } catch (error) {
      failures.push({
        environmentId: session.id,
        label,
        kind: "failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }));

  records.sort((left, right) => left.atMs - right.atMs);
  failures.sort((left, right) => left.label.localeCompare(right.label));
  return { records, failures, readAt: Date.now() };
}
