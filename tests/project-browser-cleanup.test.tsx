// Cleanup for add-project-ui.test.tsx. Only runs against its isolated test store.
import { describe, expect, test } from "nsh/test";
import { Bootstrap } from "nexo/native";
import { DaemonClient, ticketFromBootstrap } from "../src/daemonClient";

const bootstrap = new Bootstrap();
const paths = JSON.parse(bootstrap.paths()) as { stateDir: string; helper: string | null };
const suite = paths.stateDir.includes("nexo-project-picker-test") && paths.helper !== null ? describe : describe.skip;

suite("isolated project browser cleanup", () => {
 test("delete project browser test threads", async () => {
  const client = new DaemonClient({ ticket: () => ticketFromBootstrap(bootstrap) });
  await client.start();
  try {
    let cursor: string | null = null;
    do {
      const response = await client.request("threads.list", cursor === null ? { limit: 50 } : { limit: 50, cursor });
      expect(response.ok).toBe(true);
      const page = response.data as { items: { id: string }[]; nextCursor: string | null };
      for (const row of page.items) {
        const deleted = await client.request("threads.delete", { threadId: row.id });
        expect(deleted.ok).toBe(true);
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
  } finally {
    await client.stop();
  }
 });
});
