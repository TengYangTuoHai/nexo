/**
 * T6a: does nsh's own WebSocket client actually reach the local daemon?
 *
 * Everything above the socket — the protocol types, the decoder, the daemon — is
 * already tested against each other. What has never been exercised is the middle:
 * nsh's `websocket.connect` under `capabilities.network`, the ticket bought by the
 * native bootstrap, and what a live subscription looks like from inside the VM.
 * Those are the assumptions T6b builds on, so they get their own test.
 *
 * It runs only against a throwaway state directory:
 *
 * ```text
 * NEXO_STATE_DIR=/tmp/nexo-t6-… NEXO_HELPER_PATH=…/target/debug/nexo-daemon \
 *   nsh test daemon-client.test.tsx
 * ```
 *
 * Without that environment the block reports as skipped, so the app's own
 * `nsh test` run stays clean and nothing here can touch the real `~/.nexo`.
 */
import { describe, expect, test } from "nsh/test";
import { connect } from "websocket";
import { Bootstrap } from "nexo/native";
import { DaemonClient, ticketFromBootstrap } from "../src/daemonClient";
import type { ConnectionState } from "../src/daemonClient";
import type { ThreadEvent, Welcome } from "../src/protocol";

const bootstrap = new Bootstrap();
const paths = JSON.parse(bootstrap.paths()) as { stateDir: string; helper: string | null };

/** A state directory outside this spike is the real one: skip rather than run. */
const configured = paths.stateDir.includes("nexo-t6") && paths.helper !== null;
const suite = configured ? describe : describe.skip;

type Report = { ok: boolean; launched?: boolean; daemon?: { daemonInstanceId?: string } };

/** One daemon for the whole block: starting it is the slow part. */
let started: Report | null = null;

async function daemon(): Promise<Report> {
  if (started === null) {
    started = JSON.parse(await bootstrap.ensure()) as Report;
    expect(started.ok).toBe(true);
  }
  return started as Report;
}

/** Connects and checks the greeting, which every case below depends on. */
async function liveClient(): Promise<DaemonClient> {
  const client = new DaemonClient({ ticket: () => ticketFromBootstrap(bootstrap) });
  const welcome: Welcome = await client.start();
  expect(welcome.protocolVersion).toBe(2);
  expect(welcome.store.storeId.length).toBeGreaterThan(0);
  expect(welcome.store.protocolVersion).toBe(2);
  return client;
}

suite("the GUI's daemon client", () => {
  test("the native bootstrap trades its token for a ticket the script can use", async () => {
    await daemon();
    const ticket = await ticketFromBootstrap(bootstrap);
    expect(ticket.endpoint.startsWith("127.0.0.1:")).toBe(true);
    expect(ticket.ticket.length).toBeGreaterThan(8);
  });

  test("a ticket buys exactly one handshake", async () => {
    await daemon();
    const ticket = await ticketFromBootstrap(bootstrap);
    const first = new DaemonClient({ ticket: async () => ticket });
    await first.start();
    await first.stop();

    const second = new DaemonClient({ ticket: async () => ticket });
    let refused = "";
    await second.start().catch((error: unknown) => {
      refused = error instanceof Error ? error.message : String(error);
    });
    expect(refused.length).toBeGreaterThan(0);
  });

  test("the daemon answers its own ping over the same socket", async () => {
    const client = await liveClient();
    const pong = await client.request("environment.ping", {});
    expect(pong.ok).toBe(true);
    await client.stop();
  });

  test("a request gets its answer, and an unimplemented method gets a protocol error", async () => {
    const client = await liveClient();
    const listed = await client.request("threads.list", {});
    expect(listed.ok).toBe(true);
    const items = (listed.data as { items: unknown[] }).items;
    expect(Array.isArray(items)).toBe(true);

    const refused = await client.request("threads.archive", { threadId: "t-none" });
    expect(refused.ok).toBe(false);
    expect(refused.error?.code).toBe("UNSUPPORTED_CAPABILITY");
    expect(refused.error?.message).toContain("not implemented");
    await client.stop();
  });

  test("a subscription is live only after snapshot and synchronized", async () => {
    const seen: ThreadEvent[] = [];
    const client = new DaemonClient({
      ticket: () => ticketFromBootstrap(bootstrap),
      onEvent: (event) => seen.push(event),
    });
    await client.start();

    await client.subscribe("s-shell", { kind: "shell", projectId: null });
    const afterSetup = seen.length;

    /* A thread created over the same socket must reach the subscription with no
     * second subscribe: that is the whole subscription model working end to end. */
    const created = await client.request("threads.create", { title: "T6a probe" });
    expect(created.ok).toBe(true);

    const arrived = await waitFor(() => seen.length > afterSetup, 3_000);
    expect(arrived).toBe(true);
    const thread = seen[seen.length - 1];
    expect(thread.body.kind).toBe("threadUpsert");
    expect((thread.body as { title?: string }).title).toBeUndefined();
    await client.stop();
  });

  test("stopping the client leaves it down, not half-open", async () => {
    const client = await liveClient();
    expect(client.connectionState).toBe("live");
    await client.stop();
    expect(client.connectionState).toBe("down");
  });
});

/** Polls until `ready` is true, so a live event has a fair chance to arrive. */
async function waitFor(ready: () => boolean, limitMs: number): Promise<boolean> {
  const until = Date.now() + limitMs;
  while (Date.now() < until) {
    if (ready()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return ready();
}

/*
 * nsh stops pulling from the network once 8 messages wait unread. That pause must
 * not cost the app anything: whatever arrived while the VM was not looking has to
 * still be readable, in order, when it looks again. The daemon's own overflow path
 * (a subscription whose queue fills) is covered by its Rust tests; what is checked
 * here is the seam — a paused reader that resumes and finds the whole transcript
 * waiting, on a socket that still works.
 */
suite("a reader that stops reading", () => {
  test("resumes with everything it did not read, on a socket that still works", async () => {
    await daemon();
    const ticket = await ticketFromBootstrap(bootstrap);
    const slow = await connect(`ws://${ticket.endpoint}/ws?ticket=${encodeURIComponent(ticket.ticket)}`);
    await slow.write(JSON.stringify({
      kind: "hello",
      hello: { protocolVersion: 2, clientVersion: "slow-probe", capabilities: [] },
    }));
    await slow.read();
    await slow.write(JSON.stringify({
      kind: "subscribe",
      subscribe: { subscriptionId: "s-slow", scope: { kind: "shell", projectId: null }, cursor: null },
    }));
    await slow.read(); // the snapshot; nothing after it is read for a while

    /* A second, well-behaved client makes work the paused one will not take. */
    const busy = await liveClient();
    const created = await busy.request("threads.create", { title: "the last one" });
    expect(created.ok).toBe(true);
    const threadId = (created.data as { threadId?: string }).threadId ?? "";
    for (let index = 0; index < 39; index += 1) {
      await busy.request("threads.create", { title: `pressure ${index}` });
    }
    /* A rename of the first thread guarantees a frame to stop the read loop on,
     * so the probe never waits on a message that will not come. */
    await busy.request("threads.rename", { threadId, title: "the last one, renamed" });

    const frames: string[] = [];
    for (let index = 0; index < 200; index += 1) {
      const message = await slow.read();
      if (message === null) break;
      if (typeof message !== "string") continue;
      frames.push(message);
      if (message.includes("the last one, renamed")) break;
    }

    const upserts = frames.filter((frame) => frame.includes("threadUpsert")).length;
    expect(upserts).toBeGreaterThanOrEqual(40);

    // Still a working socket after the pause, not a drained corpse.
    await slow.write(JSON.stringify({ kind: "ping", atMs: 1700000000000 }));
    const pong = await slow.read();
    expect(typeof pong === "string" && pong.includes("pong")).toBe(true);

    await slow.close().catch(() => undefined);
    await busy.stop();
  });
});
