import { t } from "nsh/i18n";

/** Presentation of native bootstrap failures. The code and diagnostics stay intact
 * so a failed installation cannot be mistaken for a Pi configuration problem. */
export type StartupProblem = {
  title: string;
  message: string;
  details: string;
};

export function startupProblem(
  report: { code?: string; message?: string },
  stateDir = "",
): StartupProblem {
  const code = report.code ?? "STARTUP_FAILED";
  const detail = report.message ?? t("startup.unavailable");
  const missingHelper = code === "HELPER_NOT_FOUND";
  return {
    title: missingHelper ? t("startup.incompleteTitle") : t("startup.failedTitle"),
    message: missingHelper ? t("startup.incompleteMessage") : t("startup.failedMessage"),
    details: `${code}: ${detail}${stateDir
      ? `\nBootstrap log: ${stateDir}/bootstrap.log\nDaemon log: ${stateDir}/logs/daemon.log`
      : ""}`,
  };
}
