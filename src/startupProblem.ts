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
  const detail = report.message ?? "The Nexo service could not be started.";
  const missingHelper = code === "HELPER_NOT_FOUND";
  return {
    title: missingHelper ? "Nexo installation is incomplete" : "Nexo could not start",
    message: missingHelper
      ? "The background service is missing or cannot run. Reinstall Nexo from a complete release archive, then reopen the app."
      : "Retry the connection. If it still fails, copy the details to diagnose the startup problem.",
    details: `${code}: ${detail}${stateDir
      ? `\nBootstrap log: ${stateDir}/bootstrap.log\nDaemon log: ${stateDir}/logs/daemon.log`
      : ""}`,
  };
}
