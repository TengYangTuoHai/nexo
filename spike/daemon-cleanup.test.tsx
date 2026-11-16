/** Hand back the threads the live UI tests write. Their rows live in the daemon,
 * which outlives every window a test opens, and only its `threads.delete` takes
 * them away — a window would forget them and the daemon would write them back.
 * Titles are matched, never ids, so a run can only take what it named. Run with
 * `nsh test spike/daemon-cleanup.test.tsx`. */
import { expect, test } from "nsh/test";
import { Bootstrap } from "nexo/native";
import { DaemonClient, ticketFromBootstrap } from "../src/daemonClient";

/** The first words of the prompts the UI tests send. The daemon keeps a thread's
 * title truncated to about thirty characters, so a marker has to live inside
 * what survives. */
const TITLES = [
  "Two ways to check this",
  "Answer in Markdown",
  "Reply with exactly the Markdown",
  "Reply with the single word ok",
  "line 1 of a prompt long enough",
  "List the files in this folder",
  "What does this icon look like",
  "Say one short sentence about",
  "Describe how this repository",
  "Call the shell tool twice",
  "Think it through before acting",
  "Run exactly",
  "Also count them",
  "Say only:",
  "hello codex",
];

/** A thread made and never written to: a test pressed `New thread` and moved on.
 * Named exactly that by the daemon, and idle. */
const EMPTY_TITLE = "New thread";

/** A row the rename test left carrying its marker. Left behind, a second run of
 * that test finds two of them and fails on a state it made itself. */
const RENAMED_TITLE = "New thread (kept)";

type Row = { id: string; title: string; status?: string };

test("delete the threads the UI tests wrote", async () => {
  const bootstrap = new Bootstrap();
  JSON.parse(await bootstrap.ensure());
  const client = new DaemonClient({ ticket: () => ticketFromBootstrap(bootstrap) });
  await client.start();
  const doomed: Row[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 40; page++) {
    const answer = await client.request("threads.list", cursor === null ? { limit: 50 } : { limit: 50, cursor });
    expect(answer.ok).toBe(true);
    const rows = answer.data as { items: Row[]; nextCursor: string | null };
    doomed.push(
      ...rows.items.filter(
        (row) =>
          TITLES.some((title) => row.title.includes(title)) ||
          row.title === RENAMED_TITLE ||
          (row.title === EMPTY_TITLE && row.status === "idle"),
      ),
    );
    cursor = rows.nextCursor;
    if (cursor === null) break;
  }
  console.log("matched:", JSON.stringify(doomed.map((row) => row.title)));
  for (const row of doomed) {
    const gone = await client.request("threads.delete", { threadId: row.id });
    if (!gone.ok) console.log("refused:", row.title, JSON.stringify(gone.error ?? gone));
  }
  console.log("deleted:", doomed.length);
  await client.stop();
}, 120_000);
