// Seeds the isolated state directory the projects page UI test removes from.
import { expect, test } from "nsh/test";
import { Bootstrap } from "nexo/native";
import { DaemonClient, ticketFromBootstrap } from "../src/daemonClient";

test("seed an added project for the settings projects UI", async () => {
  const bootstrap = new Bootstrap();
  const paths = JSON.parse(bootstrap.paths()) as { stateDir: string; helper: string | null };
  if (!paths.helper) throw new Error("an isolated state directory with a daemon is required");
  const started = JSON.parse(await bootstrap.ensure()) as { ok: boolean };
  expect(started.ok).toBe(true);
  const client = new DaemonClient({ ticket: () => ticketFromBootstrap(bootstrap) });
  await client.start();
  try {
    // A known id, so the UI test can address the row without reading the daemon.
    const registered = await client.request("projects.register", { path: paths.stateDir, projectId: "settings-projects-ui" });
    expect(registered.ok).toBe(true);
  } finally {
    await client.stop();
  }
});
