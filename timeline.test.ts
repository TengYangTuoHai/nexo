import { describe, expect, test } from "nsh/test";
import {
  callRow,
  firstLine,
  foldedPrompt,
  formatPromptTime,
  formatPromptTimestampTooltip,
  formatRunDuration,
  formatWorkingDuration,
  latestCompletedParagraphFirstLine,
  processGroupTitle,
  processTitle,
  reasoningText,
  shouldCollapsePrompt,
  showsSteerMarker,
  thoughtPreview,
  timelineRows,
  tokenRateLabel,
  toolVariant,
  visibleTranscriptRows,
} from "./src/timeline";
import type { CallRow, ProcessRow, TimelineRow, TranscriptRow } from "./src/timeline";
import type { ChatMessage } from "./src/threads";

const MINUTE = 60_000;
const DAY = 24 * 60 * 60 * 1000;

/** `timelineRows` answers with turns, groups and folds. These tests read one
 * shape at a time, so take it out of the union. */
function turns(rows: TranscriptRow[]): TimelineRow[] {
  return rows.filter((row) => row.kind === "message");
}

function groups(rows: TranscriptRow[]): ProcessRow[] {
  return rows.filter((row) => row.kind === "process");
}

function user(id: string, text: string, at: number | null = null, intent?: ChatMessage["intent"]): ChatMessage {
  return { id, role: "user", text, at, ...(intent === undefined ? {} : { intent }) };
}

function assistant(id: string, text: string, at: number | null = null): ChatMessage {
  return { id, role: "assistant", text, at };
}

const call = (name: string, args: Record<string, unknown> | null = null) => ({
  id: `${name}-${JSON.stringify(args ?? {})}`,
  name,
  args,
  failed: false,
  running: false,
});

describe("rows", () => {
  test("two of our turns group; a reply between them does not", () => {
    const rows = turns(timelineRows([user("u1", "one"), user("u2", "two"), assistant("a1", "hi")], null, false));
    expect(rows.map((row) => [row.groupedWithPrevious, row.groupedWithNext])).toEqual([
      [false, true],
      [true, false],
      [false, false],
    ]);

    const apart = turns(timelineRows([user("u1", "one"), assistant("a1", "hi"), user("u2", "two")], null, false));
    expect(apart.map((row) => row.groupedWithNext || row.groupedWithPrevious)).toEqual([
      false,
      false,
      false,
    ]);
  });

  test("the live reply is a row of its own, and takes no fold or actions", () => {
    const rows = turns(timelineRows([user("u1", "one")], { id: "live", text: "still writ", thoughts: [], calls: [] }, true));
    const live = rows[rows.length - 1];
    expect([live.id, live.role, live.live, live.at, live.collapsible, live.showsMeta]).toEqual([
      "live",
      "assistant",
      true,
      null,
      false,
      false,
    ]);
  });

  test("the reply keeps its row when its message settles", () => {
    /* One message, one row, from the first token to the stored turn: the row is the
     * message's own id both ways, so the list updates the row a reader is watching
     * instead of building another where it stood. */
    const streaming = turns(
      timelineRows([user("u1", "one")], { id: "a1", text: "still writ", thoughts: [], calls: [] }, true),
    );
    const settled = turns(timelineRows([user("u1", "one"), assistant("a1", "still writ")], null, false));
    expect(streaming.map((row) => row.id)).toEqual(settled.map((row) => row.id));
    expect([streaming[1].live, settled[1].live]).toEqual([true, false]);
  });

  test("a finished reply carries the rate Pi measured", () => {
    /* Pi counts each response's output and times it; the row carries both, and
     * the meta line states their quotient only once the response is over. */
    const rows = turns(
      timelineRows(
        [
          user("u1", "go", 1),
          { ...assistant("a1", "Done.", 2), outputTokens: 154, durationMs: 5_588 },
        ],
        null,
        false,
      ),
    );
    expect(rows.find((row) => row.role === "assistant")).toMatchObject({
      outputTokens: 154,
      durationMs: 5_588,
    });

    /* A reply Pi is still writing has no clock of its own yet. */
    const running = turns(
      timelineRows([user("u1", "go", 1)], { id: "live", text: "still writ", thoughts: [], calls: [] }, true),
    );
    expect(running[running.length - 1]?.outputTokens).toBeUndefined();
  });

  test("the rate reads one decimal below ten per second, whole numbers above", () => {
    expect(tokenRateLabel(100, 10_000)).toBe("10 tok/s");
    expect(tokenRateLabel(25, 10_000)).toBe("2.5 tok/s");
    expect(tokenRateLabel(1_234, 10_000)).toBe("123 tok/s");
    /* No count, no clock, or a zero on either side is not a rate. */
    expect(tokenRateLabel(0, 10_000)).toBeNull();
    expect(tokenRateLabel(100, 0)).toBeNull();
    expect(tokenRateLabel(null, 10_000)).toBeNull();
    expect(tokenRateLabel(100, null)).toBeNull();
  });

  test("only the reply that ended a response carries its actions", () => {
    /* Two messages of one answer: the copy and the stamp sit under the second. */
    const rows = turns(
      timelineRows([user("u1", "go", 1), assistant("a1", "Reading the file.", 2), assistant("a2", "Done.", 3)], null, false),
    );
    expect(rows.map((row) => [row.role, row.showsMeta])).toEqual([
      ["user", false],
      ["assistant", false],
      ["assistant", true],
    ]);

    /* Still being written: no actions anywhere yet. */
    const running = turns(timelineRows([user("u1", "go", 1), assistant("a1", "Reading the file.", 2)], null, true));
    expect(running.map((row) => row.showsMeta)).toEqual([false, false]);

    /* The next prompt closes the first turn, which keeps the actions it showed. */
    const next = turns(
      timelineRows(
        [user("u1", "go", 1), assistant("a1", "Done.", 2), user("u2", "again", 3), assistant("a2", "Done again.", 4)],
        null,
        false,
      ),
    );
    expect(next.filter((row) => row.role === "assistant").map((row) => row.showsMeta)).toEqual([true, true]);
  });

  test("a steer marks its turn, and a steer right after it does not mark again", () => {
    const rows = turns(
      timelineRows(
        [user("u1", "one", 1, "steer"), user("u2", "two", 2, "steer"), user("u3", "three", 3, "queued_turn")],
        null,
        false,
      ),
    );
    expect(rows.map(showsSteerMarker)).toEqual([true, false, false]);

    /* Not grouped with the steer before it — a reply came between — so it marks again. */
    const apart = turns(
      timelineRows(
        [user("u1", "one", 1, "steer"), assistant("a1", "hi", 2), user("u2", "two", 3, "steer")],
        null,
        false,
      ),
    );
    expect(apart.filter((row) => row.role === "user").map(showsSteerMarker)).toEqual([true, true]);

    /* A prompt pulled out of the queue to steer marks too. */
    expect(showsSteerMarker(turns(timelineRows([user("u1", "one", 1, "promoted_queued_to_steer")], null, false))[0])).toBe(true);
  });

  test("a prompt Pi is holding for the turn is a row after the reply it steers", () => {
    /* The words are the user's the moment Pi has them, so they take their place in
     * the flow the turn was already writing, and they mark the run as steered. */
    const rows = turns(
      timelineRows(
        [user("u1", "one", 1), assistant("a1", "hi", 2)],
        { id: "live", text: "still writing", thoughts: [], calls: [] },
        true,
        [{ id: "q-s0", text: "this way instead" }],
      ),
    );
    expect(rows.map((row) => row.text)).toEqual(["one", "hi", "still writing", "this way instead"]);
    const steer = rows[rows.length - 1]!;
    expect(steer.role).toBe("user");
    expect(steer.intent).toBe("steer");
    expect(steer.id).toBe("queue:q-s0");
    expect(showsSteerMarker(steer)).toBe(true);

    /* Two of them are two rows in the order Pi holds them, and the second one does
     * not mark the run again. */
    const pair = turns(
      timelineRows(
        [user("u1", "one", 1), assistant("a1", "hi", 2)],
        null,
        true,
        [
          { id: "q-s0", text: "first steer" },
          { id: "q-s1", text: "second steer" },
        ],
      ),
    );
    expect(pair.filter((row) => row.role === "user").map((row) => [row.text, showsSteerMarker(row)])).toEqual([
      ["one", false],
      ["first steer", true],
      ["second steer", false],
    ]);
    expect(pair.filter((row) => row.role === "user").map((row) => [row.groupedWithPrevious, row.groupedWithNext])).toEqual([
      [false, false],
      [false, true],
      [true, false],
    ]);
  });
});

describe("the fold", () => {
  test("600 characters and eight lines are the ceiling, as T3 Code's", () => {
    expect(shouldCollapsePrompt("x".repeat(600))).toBe(false);
    expect(shouldCollapsePrompt("x".repeat(601))).toBe(true);
    expect(shouldCollapsePrompt(Array(8).fill("line").join("\n"))).toBe(false);
    expect(shouldCollapsePrompt(Array(9).fill("line").join("\n"))).toBe(true);
    expect(shouldCollapsePrompt("   \n\n ")).toBe(false);
  });

  test("a markdown link counts as its label, not its target", () => {
    const target = "b".repeat(900);
    /* The target never reaches the reader, so a link with a short label is short. */
    expect(shouldCollapsePrompt(`[keep](${target})`)).toBe(false);
    expect(shouldCollapsePrompt(`[${"a".repeat(601)}](${target})`)).toBe(true);
  });

  test("only a prompt folds", () => {
    const long = "x".repeat(900);
    const rows = turns(timelineRows([user("u1", long), assistant("a1", long)], null, false));
    expect(rows.map((row) => row.collapsible)).toEqual([true, false]);
  });

  test("a folded prompt keeps its first eight lines", () => {
    const lines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
    expect(foldedPrompt(lines.join("\n"))).toBe(lines.slice(0, 8).join("\n"));
    /* Shorter than the fold, and it is shown whole. */
    expect(foldedPrompt("one\ntwo")).toBe("one\ntwo");
  });
});

describe("the step-process group", () => {
  test("thinking and calls join one group; the reply stands outside it", () => {
    const rows = timelineRows(
      [
        user("u1", "List the files.", 1),
        {
          ...assistant("a1", "Two files.", 4),
          thoughts: ["First the tests."],
          calls: [call("bash", { command: "ls" })],
        },
      ],
      null,
      false,
    );
    /* The thought joins the run, the prose closes it, the call opens a new one —
     * DSH's assistant-step. The closed turn's fold sits above its first group. */
    expect(rows.map((row) => row.kind)).toEqual(["message", "turnFold", "process", "message", "process"]);
    expect(groups(rows)[0]!.items.map((item) => item.kind)).toEqual(["thought"]);
    expect(groups(rows)[1]!.items.map((item) => item.kind)).toEqual(["call"]);
  });

  test("a message that only asked for tools is one group, no prose row", () => {
    const rows = timelineRows(
      [user("u1", "go", 1), { ...assistant("a1", "", 2), calls: [call("bash", { command: "ls" })] }],
      null,
      false,
    );
    expect(rows.map((row) => row.kind)).toEqual(["message", "turnFold", "process"]);
  });

  test("a new reasoning item starts a new group, and calls after it stay there", () => {
    const rows = timelineRows(
      [
        user("u1", "go", 1),
        { ...assistant("a1", "", 2), thoughts: ["First."], calls: [call("bash", { command: "ls" })] },
        { ...assistant("a2", "", 3), calls: [call("read", { path: "a" })] },
        { ...assistant("a3", "", 4), thoughts: ["Second."] },
        { ...assistant("a4", "Done.", 5) },
      ],
      null,
      false,
    );
    const found = groups(rows);
    expect(found.map((group) => group.items.map((item) => item.kind))).toEqual([
      ["thought", "call", "call"],
      ["thought"],
    ]);
    expect(processGroupTitle(found[1]!)).toBe("Second.");
  });

  test("a closed turn's groups sit behind one fold row, stamped with its duration", () => {
    const rows = timelineRows(
      [
        user("u1", "go", 1_000),
        { ...assistant("a1", "", 2_000), calls: [call("bash", { command: "ls" })] },
        { ...assistant("a2", "Done.", 13_000) },
      ],
      null,
      false,
    );
    const fold = rows.find((row) => row.kind === "turnFold");
    expect(fold).toMatchObject({ id: "turn:u1", turnId: "u1", durationMs: 12_000 });
    expect(groups(rows).map((group) => group.id)).toEqual(["process:u1:0"]);
    expect(groups(rows)[0]!.running).toBe(false);
  });

  test("every closed turn starts folded", () => {
    const rows = timelineRows(
      [
        user("u1", "go", 1_000),
        { ...assistant("a1", "", 2_000), calls: [call("bash", { command: "ls" })] },
        user("u2", "again", 20_000),
        { ...assistant("a2", "", 21_000), calls: [call("bash", { command: "pwd" })] },
      ],
      null,
      false,
    );
    const folds = rows.filter((row) => row.kind === "turnFold");
    expect(folds.map((row) => row.turnId)).toEqual(["u1", "u2"]);
  });

  test("a closed turn's groups wait for its fold to open", () => {
    const rows = timelineRows(
      [
        user("u1", "go", 1_000),
        { ...assistant("a1", "", 2_000), calls: [call("bash", { command: "ls" })] },
      ],
      null,
      false,
    );
    expect(visibleTranscriptRows(rows, []).some((row) => row.kind === "process")).toBe(false);
    expect(visibleTranscriptRows(rows, ["turn:u1"]).some((row) => row.kind === "process")).toBe(true);
  });

  test("a running turn gets no fold, and its groups title live", () => {
    const rows = timelineRows(
      [user("u1", "go", 1), { ...assistant("a1", "", 2), calls: [{ id: "c1", name: "bash", args: { command: "ls -la" }, failed: false, running: true }] }],
      null,
      true,
    );
    expect(rows.some((row) => row.kind === "turnFold")).toBe(false);
    expect(visibleTranscriptRows(rows, []).some((row) => row.kind === "process")).toBe(true);
    const group = groups(rows)[0]!;
    expect(group.running).toBe(true);
    expect(group.activity).toBe("commands");
    expect(group.detail).toBe("ls -la");
  });

  test("a running turn keeps the groups of steps that already settled", () => {
    /* The first step ended when the reply after it began, but the turn is still
     * running: there is no fold row to open, so its group has to stay on screen
     * rather than wait for the turn to close. */
    const rows = timelineRows(
      [
        user("u1", "go", 1),
        { ...assistant("a1", "", 2), thoughts: ["First."], calls: [call("bash", { command: "ls" })] },
        assistant("a2", "Working on it.", 3),
      ],
      null,
      true,
    );
    const group = groups(rows)[0]!;
    expect(group.running).toBe(false);
    expect(group.openTurn).toBe(true);
  });

  test("prose on either side of a call keeps its place", () => {
    const message: ChatMessage = {
      id: "a1",
      role: "assistant",
      text: "Before.After.",
      at: 2,
      parts: [
        { kind: "text", text: "Before." },
        {
          kind: "call",
          call: { id: "c1", name: "bash", args: { command: "ls" }, at: 2, failed: false, running: false },
        },
        { kind: "text", text: "After." },
      ],
    };
    const rows = timelineRows([user("u1", "go", 1), message], null, false);
    expect(rows.map((row) => (row.kind === "message" ? row.text : row.kind))).toEqual([
      "go",
      "turnFold",
      "Before.",
      "process",
      "After.",
    ]);
    expect(groups(rows)[0]!.items.map((item) => item.id)).toEqual(["c1"]);
  });

  test("the live row keeps its blocks in the order they arrived", () => {
    const rows = timelineRows(
      [user("u1", "go", 1)],
      {
        id: "live",
        text: "Before.After.",
        parts: [
          { kind: "text", text: "Before." },
          {
            kind: "call",
            call: { id: "c1", name: "bash", args: { command: "ls" }, at: null, failed: false, running: true },
          },
          { kind: "text", text: "After." },
        ],
        thoughts: [],
        calls: [{ id: "c1", name: "bash", args: { command: "ls" }, failed: false, running: true }],
      },
      true,
    );
    expect(rows.map((row) => (row.kind === "message" ? [row.id, row.text] : row.kind))).toEqual([
      ["u1", "go"],
      ["live", "Before."],
      "process",
      ["live:text:1", "After."],
    ]);
    const group = groups(rows)[0]!;
    expect(group.running).toBe(true);
    expect(group.openTurn).toBe(true);
  });

  test("the live activity is the running call, else the thought being written", () => {
    const rows = timelineRows(
      [user("u1", "go", 1)],
      { id: "live", text: "", thoughts: ["Plan: read first.\nand then act"], calls: [] },
      true,
    );
    const group = groups(rows)[0]!;
    expect(group.activity).toBe("thinking");
    /* The streaming preview: the first line of the last paragraph whose first
     * line has completed — nothing until a line is finished. */
    expect(group.detail).toBe("Plan: read first.");
  });

  test("the closed group counts its kinds, most called first", () => {
    const rows = timelineRows(
      [
        user("u1", "go", 1),
        {
          ...assistant("a1", "", 2),
          calls: [
            call("read", { path: "a" }),
            call("bash", { command: "ls" }),
            call("bash", { command: "pwd" }),
            call("grep", { pattern: "x" }),
          ],
        },
      ],
      null,
      false,
    );
    expect(groups(rows)[0]!.counts).toEqual([
      { kind: "commands", count: 2 },
      { kind: "read", count: 1 },
      { kind: "search", count: 1 },
    ]);
  });

  test("the live reply joins the turn's groups, keeping its ids", () => {
    const rows = timelineRows(
      [user("u1", "go", 1)],
      { id: "live", text: "", thoughts: ["Hmm."], calls: [{ id: "c1", name: "read", args: { path: "a" }, failed: false, running: true }] },
      true,
    );
    const group = groups(rows)[0]!;
    expect(group.items.map((item) => item.id)).toEqual(["thought:live:0", "c1"]);
    expect(group.running).toBe(true);
  });

  test("a live reasoning item starts its own group after a settled one", () => {
    const rows = timelineRows(
      [user("u1", "go", 1), { ...assistant("a1", "", 2), thoughts: ["First."], calls: [call("bash", { command: "ls" })] }],
      { id: "live", text: "", thoughts: ["Second."], calls: [] },
      true,
    );
    const found = groups(rows);
    expect(found.map((group) => group.items.map((item) => item.kind))).toEqual([
      ["thought", "call"],
      ["thought"],
    ]);
    expect(found[1]!.running).toBe(true);
  });

  test("the closed title says the top two kinds, then counts the rest", () => {
    /* The counts arrive ranked; the title says them in that order. */
    expect(processTitle([{ kind: "commands", count: 2 }])).toBe("Ran 2 commands");
    expect(processTitle([{ kind: "commands", count: 2 }, { kind: "read", count: 1 }])).toBe(
      "Ran 2 commands and read 1 file",
    );
    expect(
      processTitle([
        { kind: "commands", count: 3 },
        { kind: "read", count: 2 },
        { kind: "search", count: 1 },
      ]),
    ).toBe("Ran 3 commands, read 2 files, and performed 1 other action");
    expect(
      processTitle([
        { kind: "commands", count: 3 },
        { kind: "read", count: 2 },
        { kind: "search", count: 1 },
        { kind: "edit", count: 1 },
      ]),
    ).toBe("Ran 3 commands, read 2 files, and performed 2 other actions");
    expect(processTitle([])).toBe("Analysis completed");
  });

  test("a group that only thought is titled by the thought", () => {
    const rows = timelineRows(
      [user("u1", "go", 1), { ...assistant("a1", "Done.", 2), thoughts: ["Check the tests first.\nThen the layout."] }],
      null,
      false,
    );
    const group = groups(rows)[0]!;
    /* T3 Code's lone reasoning row: its own text, on one line. */
    expect(processGroupTitle(group)).toBe("Check the tests first.");

    /* Thinking beside calls keeps the counted title: the group is the work, not
     * the thought. Prose splits the run, so the message says nothing itself. */
    const mixed = groups(
      timelineRows(
        [user("u1", "go", 1), { ...assistant("a1", "", 2), thoughts: ["Look first."], calls: [call("read", { path: "a" })] }],
        null,
        false,
      ),
    )[0]!;
    expect(processGroupTitle(mixed)).toBe("Read 1 file");

    /* A block that was only a signature envelope has nothing to say. */
    const envelope = groups(
      timelineRows(
        [user("u1", "go", 1), { ...assistant("a1", "Done.", 2), thoughts: ["<signature>abc</signature>"] }],
        null,
        false,
      ),
    )[0]!;
    expect(processGroupTitle(envelope)).toBe("Analysis completed");

    /* One thought is drawn by its own row; several are counted like T3 Code. */
    expect(thoughtPreview("**Plan:** read first\nmore")).toBe("Plan: read first");
    const several = groups(
      timelineRows(
        [user("u1", "go", 1), { ...assistant("a1", "Done.", 2), thoughts: ["First.", "Second."] }],
        null,
        false,
      ),
    )[0]!;
    expect(processGroupTitle(several)).toBe("Thoughts ×2");
  });
  test("a group sits under the fold when it opens its turn, under the reply it followed", () => {
    const opening = timelineRows(
      [user("u1", "go", 1), { ...assistant("a1", "", 2), thoughts: ["Look first."] }],
      null,
      false,
    );
    expect(groups(opening).map((group) => group.seat)).toEqual(["fold"]);

    const afterReply = timelineRows(
      [
        user("u1", "go", 1),
        assistant("a1", "Reading the file.", 2),
        { ...assistant("a2", "", 3), calls: [call("read", { path: "a" })] },
      ],
      null,
      false,
    );
    expect(groups(afterReply).map((group) => group.seat)).toEqual(["reply"]);
  });
});

describe("the tool rows", () => {
  test("Pi's tools sort into DSH's row variants", () => {
    expect(toolVariant("read")).toBe("read");
    expect(toolVariant("grep")).toBe("search");
    expect(toolVariant("find")).toBe("search");
    expect(toolVariant("bash")).toBe("bash");
    expect(toolVariant("write")).toBe("write");
    expect(toolVariant("edit")).toBe("edit");
    /* `ls` is unclassified in DSH too: a tool call like any other. */
    expect(toolVariant("ls")).toBe("others");
    expect(toolVariant("todo")).toBe("others");
  });

  test("a call is labelled by what it was on, not what it returned", () => {
    /* DSH's SUMMARY_KEYS: the description leads for a command, a bare path for
     * file tools, the pattern for search, the wire name for anything else. */
    expect(callRow({ ...call("bash", { command: "ls -la", description: "List files" }) }).label).toBe("List files");
    expect(callRow({ ...call("bash", { command: "ls -la" }) }).label).toBe("ls -la");
    expect(callRow({ ...call("read", { path: "App.tsx" }) }).label).toBe("App.tsx");
    expect(callRow({ ...call("grep", { pattern: "signal" }) }).label).toBe("signal");
    expect(callRow({ ...call("ls", { path: "src" }) }).label).toBe("ls · src");
    expect(callRow({ ...call("todo", null) }).label).toBe("todo");
  });

  test("an edit's diff is read off its arguments, context kept around the hunk", () => {
    const row = callRow({
      ...call("edit", {
        path: "App.tsx",
        edits: [{ oldText: "keep\nold line\nkeep2", newText: "keep\nnew line\nkeep2" }],
      }),
    });
    expect(row.diff).toMatchObject({ added: 1, removed: 1 });
    /* Three lines of context are kept on each side of the hunk, as DSH's does. */
    expect(row.diff!.lines.map((line) => line.kind)).toEqual(["context", "remove", "add", "context"]);
    expect(row.path).toBe("App.tsx");
  });

  test("a write counts every line it wrote as an add", () => {
    const row = callRow({ ...call("write", { path: "a.txt", content: "one\ntwo" }) });
    expect(row.diff).toMatchObject({ added: 2, removed: 0 });
  });

  test("the generic card gets the arguments as IN text", () => {
    const row = callRow({ ...call("ls", { path: "src" }) });
    expect(row.input).toBe('{\n  "path": "src"\n}');
  });
});

describe("the thinking rows", () => {
  test("the settled preview is the block's first line", () => {
    expect(firstLine("One\nTwo")).toBe("One");
    expect(firstLine("One")).toBe("One");
  });

  test("the streaming preview advances with completed paragraphs", () => {
    /* Nothing to show until the first line itself is finished. */
    expect(latestCompletedParagraphFirstLine("still going")).toBe("");
    expect(latestCompletedParagraphFirstLine("First line\nstream")).toBe("First line");
    /* The latest paragraph whose first line completed, not the first one. */
    expect(latestCompletedParagraphFirstLine("First line\nmore\n\nSecond line\nstream")).toBe(
      "Second line",
    );
  });

  test("a signature envelope is not shown, and a partial one shows nothing", () => {
    expect(reasoningText("<signature>abc</signature>\nreal thought")).toBe("real thought");
    expect(reasoningText("<signa")).toBe("");
    expect(reasoningText("<signature>abc</signature>")).toBe("");
    expect(reasoningText("plain")).toBe("plain");
  });
});

describe("the working timer", () => {
  test("counts whole seconds, then only the parts that are not zero", () => {
    expect(formatWorkingDuration(0)).toBe("0s");
    expect(formatWorkingDuration(9_900)).toBe("9s");
    expect(formatWorkingDuration(59_999)).toBe("59s");
    expect(formatWorkingDuration(60_000)).toBe("1m");
    expect(formatWorkingDuration(125_000)).toBe("2m 5s");
    expect(formatWorkingDuration(3_600_000)).toBe("1h");
    expect(formatWorkingDuration(3_849_000)).toBe("1h 4m 9s");
  });

  test("a run that has not been going any time still reads 0s", () => {
    expect(formatWorkingDuration(-5_000)).toBe("0s");
    expect(formatWorkingDuration(Number.NaN)).toBe("0s");
  });

  test("a closed turn's duration always says the seconds, DSH's way", () => {
    expect(formatRunDuration(12_000)).toBe("12s");
    expect(formatRunDuration(90_000)).toBe("1m 30s");
    expect(formatRunDuration(60_000)).toBe("1m 0s");
    expect(formatRunDuration(3_665_000)).toBe("1h 1m 5s");
    expect(formatRunDuration(-1)).toBe("0s");
  });
});

describe("the timestamp", () => {
  /* The clock is fixed so the day-awareness rules are checked, not the machine's date. */
  const now = new Date(2025, 10, 10, 12, 0, 0).getTime();
  const timeOf = (at: number) =>
    new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(at));
  const dayOf = (at: number, withYear = false) =>
    new Intl.DateTimeFormat(undefined, {
      month: "numeric",
      day: "numeric",
      ...(withYear ? { year: "numeric" } : {}),
    }).format(new Date(at));

  test("today shows the time alone", () => {
    expect(formatPromptTime(new Date(2025, 10, 10, 9, 40).getTime(), now)).toBe(timeOf(new Date(2025, 10, 10, 9, 40).getTime()));
  });

  test("yesterday says so, and an older day leads with its date", () => {
    const yesterday = new Date(2025, 10, 9, 9, 40).getTime();
    expect(formatPromptTime(yesterday, now)).toBe(`yesterday at ${timeOf(yesterday)}`);

    const older = new Date(2025, 4, 4, 9, 40).getTime();
    expect(formatPromptTime(older, now)).toBe(`${dayOf(older)} ${timeOf(older)}`);

    /* A different year carries it too, so the date still means something. */
    const lastYear = new Date(2024, 4, 4, 9, 40).getTime();
    expect(formatPromptTime(lastYear, now)).toBe(`${dayOf(lastYear, true)} ${timeOf(lastYear)}`);
  });

  test("a row whose source gave no time shows none", () => {
    expect(formatPromptTime(null, now)).toBe("");
    expect(formatPromptTimestampTooltip(null)).toBe("");
  });

  test("the tooltip spells the day out", () => {
    const at = new Date(2025, 10, 1, 9, 40).getTime();
    const tooltip = formatPromptTimestampTooltip(at);
    expect(tooltip).toContain(timeOf(at));
    /* The day and its month are Intl's, in the order the app's language writes
     * dates; an English ordinal suffix belongs to English grammar alone. */
    expect(tooltip).toContain(
      new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" }).format(new Date(at)),
    );
    expect(tooltip).toContain("2025");
  });

  test("the stamp does not move while the ticker runs", () => {
    const morning = new Date(2025, 10, 10, 8, 0).getTime();
    expect(formatPromptTime(morning, now)).toBe(formatPromptTime(morning, now + MINUTE));
    expect(formatPromptTime(morning, now + DAY)).toBe(`yesterday at ${timeOf(morning)}`);
  });
});
