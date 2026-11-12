/** Lists what the daemon holds, so a cleanup can be judged before it runs. */
import { expect, test } from "nsh/test";
import { Bootstrap } from "nexo/native";
import { DaemonClient, ticketFromBootstrap } from "../src/daemonClient";

test("list the threads", async () => {
  const bootstrap = new Bootstrap();
  JSON.parse(await bootstrap.ensure());
  const client = new DaemonClient({ ticket: () => ticketFromBootstrap(bootstrap) });
  await client.start();
  let cursor: string | null = null;
  for (let page = 0; page < 40; page++) {
    const answer = await client.request("threads.list", cursor === null ? { limit: 50 } : { limit: 50, cursor });
    expect(answer.ok).toBe(true);
    const rows = answer.data as {
      items: { id: string; title: string; workspace?: { name?: string } }[];
      nextCursor: string | null;
    };
    for (const row of rows.items) console.log(`${row.id}  ${row.workspace?.name ?? "?"}  ${row.title}`);
    cursor = rows.nextCursor;
    if (cursor === null) break;
  }
  await client.stop();
}, 120_000);
