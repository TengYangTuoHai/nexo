// Seeds only the isolated project-grouping UI test store.
import { expect, test } from "nsh/test";
import { Bootstrap } from "nexo/native";
import { DaemonClient, ticketFromBootstrap } from "../src/daemonClient";

test("seed two repository checkouts for the grouping UI", async () => {
  const bootstrap = new Bootstrap();
  const paths = JSON.parse(bootstrap.paths()) as { stateDir: string; helper: string | null };
  if (!paths.stateDir.includes("nexo-project-picker-test") || !paths.helper) throw new Error("An isolated project-picker store is required");
  const started = JSON.parse(await bootstrap.ensure()) as { ok: boolean };
  expect(started.ok).toBe(true);
  const client = new DaemonClient({ ticket: () => ticketFromBootstrap(bootstrap) });
  await client.start();
  try {
    for (const name of ["repo-a", "repo-b"]) {
      const path = `${paths.stateDir}/${name}`;
      const registered = await client.request("projects.register", { path });
      expect(registered.ok).toBe(true);
      const project = registered.data as { id: string; path: string };
      const created = await client.request("threads.create", { title: name, projectId: project.id, workspace: project.path });
      expect(created.ok).toBe(true);
    }
  } finally {
    await client.stop();
  }
});
