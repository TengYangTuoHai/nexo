/** A DeepSeek Harness thread against the real daemon and the real `dsh`.
 *
 * The fake host in `crates/nexo-core` covers the protocol; this covers what a
 * fake cannot: that `dsh web` on this machine comes up, advertises its own
 * catalog, and runs a turn to its end. It needs `dsh` installed with a working
 * web profile — a turn with no usable credentials fails with the harness's own
 * message, which is what this asserts instead.
 *
 * Run it against a daemon this build started, not whichever one is already up,
 * and with the installed `dsh` instead of the scripted fixture the test wrapper
 * supplies when `DSH_BINARY` is unset:
 *
 *   DSH_BINARY="$(command -v dsh)" scripts/test.sh tests/dsh-end-to-end.test.tsx
 *
 * It leaves nothing behind: the thread is deleted through the daemon at the end,
 * and it uses a project the daemon already has, because the protocol has no way
 * to remove one.
 */
import { expect, test } from "nsh/test";
import { Bootstrap } from "nexo/native";
import { DaemonClient, ticketFromBootstrap } from "../src/daemonClient";
import type { ThreadEvent } from "../src/protocol";

test("a DeepSeek Harness thread opens, lists its models and runs a turn", async () => {
  const bootstrap = new Bootstrap();
  const paths = JSON.parse(await bootstrap.ensure()) as { stateDir?: string };
  const seen: ThreadEvent[] = [];
  const client = new DaemonClient({
    ticket: () => ticketFromBootstrap(bootstrap),
    onUpdate: (events) => seen.push(...events),
  });
  await client.start();
  console.log(`state: ${paths.stateDir ?? "(unknown)"}`);

  const info = await client.request("environment.info", {});
  const daemon = info.data as { store?: { schemaVersion?: number; daemonVersion?: string } };
  console.log(`daemon: ${JSON.stringify(daemon)}`);

  /* A project this daemon already has: registering a scratch checkout would leave
   * an empty project in the sidebar for good. */
  const listed = await client.request("projects.list", {});
  const projects = (listed.data as { projects?: { id: string; path: string }[] }).projects ?? [];
  let project = projects.find((row) => row.path !== "");
  if (project === undefined) {
    /* A scratch daemon has no project yet. `/tmp` exists on every machine this
     * runs on, and this state directory is thrown away afterwards. */
    const registered = await client.request("projects.register", {
      path: "/tmp",
      label: "dsh-e2e",
    });
    expect(registered.ok).toBe(true);
    project = registered.data as { id: string; path: string };
  }
  if (project === undefined) {
    console.log("no project to open a thread in; nothing to check");
    await client.stop();
    return;
  }

  const created = await client.request("threads.create", {
    title: "dsh end to end",
    projectId: project.id,
    workspace: project.path,
    agent: "dsh",
  });
  expect(created.ok).toBe(true);
  const threadId = (created.data as { threadId: string }).threadId;
  expect((created.data as { thread: { agent?: string } }).thread.agent).toBe("dsh");

  const models = await client.request("pi.availableModels", { threadId });
  expect(models.ok).toBe(true);
  const rows =
    (models.data as { data?: { models?: { provider: string; id: string; name: string }[] } }).data
      ?.models ?? [];
  console.log(`models: ${rows.map((row) => `${row.provider}/${row.id}`).join(", ")}`);
  expect(rows.length).toBeGreaterThan(0);

  const levels = await client.request("pi.availableThinkingLevels", { threadId });
  console.log(`levels: ${JSON.stringify(levels.data)}`);

  await client.subscribe(`dsh-${threadId}`, { kind: "thread", threadId });
  const sent = await client.request("pi.send", { threadId, text: "Reply with exactly: OK" });
  expect(sent.ok).toBe(true);

  const deadline = Date.now() + 90_000;
  let status = "";
  let refused = "";
  while (Date.now() < deadline) {
    refused = seen
      .flatMap((event) => (event.body.kind === "bridgeError" ? [event.body.message] : []))
      .join("; ");
    const shell = seen
      .flatMap((event) => (event.body.kind === "threadUpsert" ? [event.body.thread] : []))
      .filter((thread) => thread.id === threadId)
      .pop();
    status = shell?.status ?? "";
    if (["completed", "failed", "cancelled", "interrupted"].includes(status)) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const said = seen
    .flatMap((event) => (event.body.kind === "messageUpsert" ? [event.body.message] : []))
    .filter((message) => message.role === "assistant")
    .map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content)));
  console.log(`settled: ${status}; replies: ${said.join(" | ")}; refused: ${refused}`);
  expect(["completed", "failed", "cancelled", "interrupted"]).toContain(status);
  if (refused !== "") {
    /* The harness started, opened a session, and refused the turn for its own
     * reason — usually a model route with no credentials. That is the failure
     * path working end to end, and it must leave the thread failed, not running. */
    expect(status).toBe("failed");
  } else {
    expect(said.length).toBeGreaterThan(0);
  }

  /* The work mode is the host's own preset: switching it is the `/permission`
   * command, and the row follows the host's answer rather than the request. */
  const modes = await client.request("pi.availableWorkModes", { threadId });
  const offered = (modes.data as { data?: { modes?: { id: string }[] } }).data?.modes ?? [];
  expect(offered.map((mode) => mode.id)).toContain("danger-full-access");
  const switched = await client.request("threads.setWorkMode", {
    threadId,
    workMode: "danger-full-access",
  });
  expect(switched.ok).toBe(true);
  const after = await client.request("threads.list", { limit: 50 });
  const row = (after.data as { items: { id: string; workMode?: string }[] }).items.find(
    (entry) => entry.id === threadId,
  );
  expect(row?.workMode).toBe("danger-full-access");

  /* A second prompt while a turn runs goes in as steering — the one thing the
   * harness queue makes possible that an ACP session could not. */
  const steered = await client.request("pi.send", {
    threadId,
    text: "Write about two hundred words on the history of lighthouses.",
  });
  expect(steered.ok).toBe(true);
  const steer = await client.request("pi.steer", {
    threadId,
    text: "Actually reply with just: OK",
  });
  expect(steer.ok).toBe(true);
  const steerDeadline = Date.now() + 120_000;
  while (Date.now() < steerDeadline) {
    const shell = seen
      .flatMap((event) => (event.body.kind === "threadUpsert" ? [event.body.thread] : []))
      .filter((thread) => thread.id === threadId)
      .pop();
    if (["completed", "failed", "cancelled", "interrupted"].includes(shell?.status ?? "")) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const turns = seen.filter(
    (event) => event.body.kind === "messageUpsert" && event.body.message.role === "user",
  ).length;
  console.log(`user rows after steering: ${turns}`);

  await client.request("threads.delete", { threadId });
  await client.stop();
}, 180_000);
