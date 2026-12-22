import { expect, test } from "nsh/test";
import type { ChatMessage, ToolCallRow } from "../src/threads";
import {
  callRow,
  processGroupTitle,
  processTitle,
  tokenRateLabel,
  transcriptRows,
  visibleTranscriptRows,
} from "../src/timeline";
import type { LiveMessage, ProcessRow, TranscriptRun } from "../src/timeline";

function user(id: string, text: string, at: number | null = null): ChatMessage {
  return { id, role: "user", text, at };
}

function assistant(id: string, text: string, at: number | null = null): ChatMessage {
  return { id, role: "assistant", text, at };
}

function call(name: string, args: Record<string, unknown> | null = null, running = false): ToolCallRow {
  return {
    id: `${name}-${JSON.stringify(args ?? {})}`,
    name,
    args,
    at: null,
    failed: false,
    running,
  };
}

function groups(rows: ReturnType<typeof transcriptRows>): ProcessRow[] {
  return rows.filter((row): row is ProcessRow => row.kind === "process");
}

test("assistant prose stands outside a step group, and a closed turn folds it", () => {
  const rows = transcriptRows(
    [
      user("u1", "List the files.", 1_000),
      {
        ...assistant("a1", "Two files.", 4_000),
        thoughts: ["First the tests."],
        calls: [call("bash", { command: "ls" })],
      },
    ],
    null,
    false,
  );

  expect(rows.map((row) => row.kind)).toEqual(["user", "turnFold", "process", "assistant", "process", "assistantActions"]);
  expect(rows.find((row) => row.kind === "turnFold")).toMatchObject({
    id: "turn:u1",
    durationMs: 3_000,
  });
  expect(groups(rows).map((row) => row.items.map((item) => item.kind))).toEqual([
    ["thought"],
    ["call"],
  ]);
  expect(visibleTranscriptRows(rows, []).some((row) => row.kind === "process")).toBe(false);
  expect(visibleTranscriptRows(rows, ["turn:u1"]).some((row) => row.kind === "process")).toBe(true);
});

test("a running turn keeps its live group visible and titles the running call", () => {
  const rows = transcriptRows(
    [user("u1", "go", 1)],
    {
      id: "live",
      text: "",
      thoughts: ["Plan: read first."],
      calls: [call("bash", { command: "ls -la" }, true)],
    },
    true,
  );

  expect(rows.some((row) => row.kind === "turnFold")).toBe(false);
  expect(visibleTranscriptRows(rows, []).some((row) => row.kind === "process")).toBe(true);
  expect(groups(rows)[0]).toMatchObject({
    running: true,
    openTurn: true,
    activity: "commands",
    detail: "ls -la",
  });
});

test("process titles count tool kinds; the closing reply carries the measured rate", () => {
  expect(processTitle([{ kind: "commands", count: 2 }])).toBe("Ran 2 commands");
  expect(processTitle([{ kind: "commands", count: 2 }, { kind: "read", count: 1 }])).toBe(
    "Ran 2 commands and read 1 file",
  );
  expect(processGroupTitle({
    kind: "process",
    id: "p",
    turnId: "u1",
    at: 1,
    items: [{ kind: "thought", id: "t", at: 1, text: "Check the tests first.\nThen the layout." }],
    running: false,
    openTurn: false,
    activity: "thinking",
    detail: "",
    counts: [],
    seat: "fold",
    startedAt: 1,
    endedAt: 1,
  })).toBe("Check the tests first.");
  expect(tokenRateLabel(100, 10_000)).toBe("10 tok/s");
  expect(tokenRateLabel(25, 10_000)).toBe("2.5 tok/s");
  expect(tokenRateLabel(0, 10_000)).toBeNull();
});

test("a run keeps steering and process in order through text, tools, approval and completion", () => {
  const runId = "run-one";
  const command = { ...call("Bash", { command: "ls", description: "List files" }), id: "command" };
  const initial = { ...user("prompt", "Begin"), runId };
  const steer = { ...user("admitted", "Keep going"), runId, intent: "steer" as const };
  const part = { kind: "text" as const, text: "Checking files." };
  const live: LiveMessage = { id: "reply", runId, index: 1, text: part.text, parts: [part], thoughts: [], calls: [] };
  const run = (status: TranscriptRun["status"]) => ({
    latestId: runId,
    inFlight: status === "running" || status === "waiting",
    find: () => ({ status, startedAtMs: 1_000, completedAtMs: 4_000 }),
  });
  const pending = [{ id: "queue", text: "One more", files: [] }];
  const echo = { id: "local", text: "Another steer", intent: "steer" as const, runId, images: [], files: [], at: 3_000 };

  expect(transcriptRows([initial], live, run("running")).find((row) => row.id === "reply"))
    .toMatchObject({ live: true, streaming: true });
  const doing = { ...live, parts: [part, { kind: "call" as const, call: command }] };
  const waiting = transcriptRows([initial, steer], doing, run("waiting"), pending, echo);
  expect(waiting.map((row) => row.id)).toEqual(["prompt", "reply", "process:run-one:0", "admitted", "status:working", "pending:queue", "local"]);
  const opening = transcriptRows([initial], doing, run("running"), pending, { ...echo, intent: "turn_start" });
  expect(opening.slice(-3).map((row) => row.id)).toEqual(["pending:queue", "local", "status:working"]);
  expect(waiting.find((row) => row.id === "reply")).toMatchObject({ live: false, streaming: true });
  expect(waiting.find((row) => row.id === "pending:queue")).toMatchObject({ continuesSteer: true });
  expect(visibleTranscriptRows(waiting, [])).toEqual(waiting);
  const thinking = { ...live, parts: [part, { kind: "thinking" as const, text: "Now review." }] };
  expect(transcriptRows([initial], thinking, run("running")).find((row) => row.id === "reply"))
    .toMatchObject({ live: false, streaming: true });

  const finalPart = { kind: "text" as const, text: "All done." };
  const writingAgain = { ...doing, parts: [...doing.parts, finalPart] };
  expect(transcriptRows([initial, steer], writingAgain, run("running")).find((row) => row.id === "reply:text:1"))
    .toMatchObject({ live: true, streaming: true });
  const stored = { ...assistant("reply", "Checking files.All done."), runId, parts: writingAgain.parts as ChatMessage["parts"] };
  const folded = transcriptRows([initial, stored], null, run("completed"));
  expect(visibleTranscriptRows(folded, []).map((row) => row.id))
    .toEqual(["prompt", "turn:run-one", "reply:text:1", "actions:run-one"]);
  expect(folded.at(-1)).toMatchObject({ kind: "assistantActions", text: finalPart.text, alwaysVisible: true });
  const toolLast = transcriptRows([initial, { ...stored, text: part.text, parts: doing.parts as ChatMessage["parts"] }], null, run("completed"));
  expect(visibleTranscriptRows(toolLast, []).map((row) => row.id))
    .toEqual(["prompt", "turn:run-one", "reply", "actions:run-one"]);
  expect(visibleTranscriptRows(toolLast, ["turn:run-one"]).map((row) => row.id))
    .toEqual(["prompt", "turn:run-one", "reply", "process:run-one:0", "actions:run-one"]);
  const leadingSteer = transcriptRows([initial, steer, stored], null, run("completed"));
  expect(leadingSteer.find((row) => row.kind === "turnFold")).toMatchObject({ collapsible: true });
  const completed = transcriptRows([initial, stored, steer], null, run("completed"));
  expect(visibleTranscriptRows(completed, []).map((row) => row.id))
    .toEqual(["prompt", "turn:run-one", "reply", "process:run-one:0", "reply:text:1", "admitted", "actions:run-one"]);
  expect(completed.find((row) => row.kind === "turnFold")).toMatchObject({ collapsible: false });
  expect(completed.at(-1)).toMatchObject({ kind: "assistantActions", replyId: "reply:text:1", alwaysVisible: false });
  for (const [status, outcome] of [["failed", "failed"], ["interrupted", "stopped"]] as const) {
    const ended = transcriptRows([initial, stored, steer], null, run(status));
    expect(ended.find((row) => row.kind === "turnFold")).toMatchObject({ outcome });
    expect(visibleTranscriptRows(ended, [])).toEqual(ended);
  }
});

test("a completed turn folds its earlier prose and keeps only the last reply", () => {
  const prompt = user("prompt", "Review this.");
  const progress = assistant("progress", "Checking.");
  const answer = assistant("answer", "Done.");
  const prose = transcriptRows([prompt, progress, answer], null, false);
  expect(visibleTranscriptRows(prose, []).map((row) => row.id))
    .toEqual(["prompt", "turn:prompt", "answer", "actions:prompt"]);
  expect(visibleTranscriptRows(prose, ["turn:prompt"]).map((row) => row.id))
    .toEqual(["prompt", "turn:prompt", "progress", "answer", "actions:prompt"]);
  expect(prose.find((row) => row.kind === "turnFold")).toMatchObject({ collapsible: true });
  /* A turn that only answered has nothing to fold, so it takes no header. */
  const onlyAnswer = transcriptRows([prompt, answer], null, false);
  expect(onlyAnswer.some((row) => row.kind === "turnFold")).toBe(false);
  const noAnswer = transcriptRows([prompt, progress, { ...assistant("last", ""), thoughts: ["Reviewing."] }], null, false);
  expect(visibleTranscriptRows(noAnswer, []).map((row) => row.id))
    .toEqual(["prompt", "turn:prompt", "progress", "actions:prompt"]);
  expect(visibleTranscriptRows(noAnswer, ["turn:prompt"]).map((row) => row.id))
    .toEqual(["prompt", "turn:prompt", "progress", "process:prompt:0", "actions:prompt"]);
});

test("tool cards use Claude and Codex arguments and refresh when the projected call changes", () => {
  expect(callRow(call("Bash", { command: "pwd", description: "Current folder" })))
    .toMatchObject({ variant: "bash", command: "pwd", label: "Current folder" });
  expect(callRow(call("Read", { file_path: "/work/list", offset: 12 })))
    .toMatchObject({ variant: "read", path: "/work/list", offset: 12 });
  expect(callRow(call("Edit", { file_path: "/work/list", old_string: "  old", new_string: "  new" })).diff?.lines)
    .toEqual([{ kind: "remove", text: "  old" }, { kind: "add", text: "  new" }]);
  const change = call("edit", { changes: [
    { path: "/work/first.ts", kind: { type: "add" }, diff: "export {};\n" },
    { path: "/work/old.ts", kind: { type: "update", move_path: "/work/new.ts" },
      diff: "@@ -1 +1 @@\n-old\n+new\n" },
    { path: "/work/gone.ts", kind: { type: "delete" }, diff: "gone" },
  ] });
  const rendered = callRow(change);
  expect(rendered.label).toBe("/work/first.ts");
  expect(rendered.diff).toMatchObject({
    added: 2, removed: 2,
    files: [{ path: "/work/first.ts" }, { path: "/work/old.ts → /work/new.ts" }, { path: "/work/gone.ts" }],
  });
  expect(callRow(change).diff === rendered.diff).toBe(true);
  const updated = callRow({ ...change, args: { path: "/work/old.ts", oldText: "old", newText: "new\nsecond" }, output: "updated" });
  expect(updated.diff).toMatchObject({ added: 2, removed: 1 });
  expect(updated.output).toBe("updated");
  expect(callRow(call("mcp:custom", { label: "opaque" }))).toMatchObject({
    variant: "others", name: "mcp:custom", input: "{\n  \"label\": \"opaque\"\n}",
  });
});

test("an image block stands as its own row between the work and the prose", () => {
  const rows = transcriptRows(
    [
      user("u1", "go", 1_000),
      {
        ...assistant("a1", "The file is here.", 4_000),
        parts: [
          { kind: "thinking" as const, text: "Look at the images." },
          { kind: "image" as const, src: "data:image/png;base64,AAEC" },
          { kind: "text" as const, text: "The file is here." },
        ],
      },
    ],
    null,
    false,
  );

  expect(rows.map((row) => row.kind)).toEqual([
    "user", "turnFold", "process", "assistantImages", "assistant", "assistantActions",
  ]);
  const images = rows.find((row) => row.kind === "assistantImages");
  expect(images).toMatchObject({ id: "image:a1:1", images: ["data:image/png;base64,AAEC"] });
  const reply = rows.find((row) => row.kind === "assistant");
  expect(reply).toMatchObject({ id: "a1", text: "The file is here." });
  expect(visibleTranscriptRows(rows, []).map((row) => row.id))
    .toContain("image:a1:1");
});

test("a stored message without parts draws its images last", () => {
  const rows = transcriptRows(
    [
      user("u1", "go", 1_000),
      { ...assistant("a1", "Here.", 4_000), images: ["data:image/png;base64,AAEC"] },
    ],
    null,
    false,
  );

  const images = rows.find((row) => row.kind === "assistantImages");
  expect(images).toMatchObject({ images: ["data:image/png;base64,AAEC"] });
});

test("a process chain carries the pictures its tools returned", () => {
  const picture = (id: string, data: string, mimeType: string): ToolCallRow => ({
    id,
    name: "Read",
    args: { file_path: `/work/${id}.png` },
    at: 2_000,
    failed: false,
    running: false,
    details: { images: [{ data, mimeType }] },
  });
  const rows = transcriptRows(
    [
      user("u1", "look", 1_000),
      {
        ...assistant("a1", "Done.", 5_000),
        parts: [
          { kind: "thinking", text: "Open the pictures." },
          { kind: "call", call: picture("first", "aW1hZ2U=", "image/png") },
          { kind: "call", call: picture("second", "b3RoZXI=", "image/jpeg") },
          { kind: "text", text: "Done." },
        ],
      },
    ],
    null,
    false,
  );

  expect(groups(rows).map((row) => row.images)).toEqual([[
    { kind: "data", src: "data:image/png;base64,aW1hZ2U=" },
    { kind: "data", src: "data:image/jpeg;base64,b3RoZXI=" },
  ]]);
  /* A chain's pictures stay with the chain when a completed turn folds its work. */
  expect(visibleTranscriptRows(rows, []).some((row) => row.kind === "process")).toBe(false);
  expect(visibleTranscriptRows(rows, ["turn:u1"]).filter((row) => row.kind === "process")).toHaveLength(1);
});

test("a picture the daemon names is a reference the row resolves later", () => {
  const named: ToolCallRow = {
    id: "read-shot",
    name: "read_image",
    args: { file_path: "/work/shot.png" },
    at: 2_000,
    failed: false,
    running: false,
    details: {
      images: [{
        ref: "a".repeat(64) + ".bin",
        mimeType: "image/png",
        bytes: 964_321,
        width: 1784,
        height: 1376,
      }],
    },
  };
  const rows = transcriptRows(
    [
      user("u1", "what is on screen", 1_000),
      {
        ...assistant("a1", "Done.", 3_000),
        parts: [{ kind: "call", call: named }, { kind: "text", text: "Done." }],
      },
    ],
    null,
    false,
  );

  /* The row carries the reference and the header's size, not the pixels: the
   * transcript can size the box before the bytes arrive, and asks for them when
   * the row is drawn. */
  expect(groups(rows).map((row) => row.images)).toEqual([[
    {
      kind: "ref",
      ref: "a".repeat(64) + ".bin",
      mimeType: "image/png",
      bytes: 964_321,
      width: 1784,
      height: 1376,
    },
  ]]);
});
