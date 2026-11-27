import { expect, test } from "nsh/test";
import type { ChatMessage } from "../src/threads";
import { transcriptRows, visibleTranscriptRows } from "../src/timeline";
import type { CompactionRow } from "../src/timeline";

function user(id: string, text: string, at: number | null = null): ChatMessage {
  return { id, role: "user", text, at };
}

function assistant(id: string, text: string, at: number | null = null): ChatMessage {
  return { id, role: "assistant", text, at };
}

function compaction(
  id: string,
  data: { summary?: string; items?: number | null; tokensBefore?: number | null },
  at: number | null = null,
): ChatMessage {
  return {
    id,
    role: "system",
    text: "",
    at,
    parts: [{
      kind: "compaction",
      compaction: {
        summary: data.summary ?? "",
        items: data.items ?? null,
        tokensBefore: data.tokensBefore ?? null,
      },
    }],
  };
}

test("a compaction is a marker row in the flow, not a turn", () => {
  const rows = transcriptRows(
    [
      user("u1", "List the files.", 1_000),
      compaction("c1", { summary: "The thread listed the checkout.", items: 12, tokensBefore: 48_210 }, 2_000),
      assistant("a1", "Done.", 3_000),
    ],
    null,
    false,
  );

  expect(rows.map((row) => row.kind)).toEqual(["user", "compaction", "assistant", "assistantActions"]);
  expect(rows[1]).toMatchObject({
    id: "c1",
    at: 2_000,
    summary: "The thread listed the checkout.",
    items: 12,
    tokensBefore: 48_210,
  });
});

test("an agent that reports no summary still leaves a marker", () => {
  const rows = transcriptRows(
    [user("u1", "Keep going.", 1_000), compaction("c1", {}, 2_000)],
    null,
    false,
  );

  const marker = rows.find((row): row is CompactionRow => row.kind === "compaction");
  expect(marker).toMatchObject({ summary: "", items: null, tokensBefore: null });
});

test("a compaction stays visible when the turn's process folds", () => {
  const rows = transcriptRows(
    [
      user("u1", "List the files.", 1_000),
      {
        ...assistant("a1", "Two files.", 4_000),
        thoughts: ["First the shell."],
      },
      compaction("c1", { summary: "Earlier steps were summarised.", tokensBefore: 9_000 }, 5_000),
      assistant("a2", "Continuing.", 6_000),
    ],
    null,
    false,
  );

  const visible = visibleTranscriptRows(rows, []);
  expect(visible.some((row) => row.kind === "process")).toBe(false);
  expect(visible.some((row) => row.kind === "compaction")).toBe(true);
});
