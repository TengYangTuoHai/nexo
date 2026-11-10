import { describe, expect, test } from "nsh/test";
import {
  formatPromptTime,
  formatPromptTimestampTooltip,
  formatWorkingDuration,
  shouldCollapsePrompt,
  showsSteerMarker,
  timelineRows,
  toolAction,
  workCall,
  workCallLabel,
  workGroupSummary,
  liveThoughtLine,
  thoughtLabel,
  workRow,
} from "./src/timeline";
import type { TimelineRow, TranscriptRow, WorkCall } from "./src/timeline";
import type { ChatMessage } from "./src/threads";

const MINUTE = 60_000;
const DAY = 24 * 60 * 60 * 1000;

/** `timelineRows` answers with the whole transcript — a turn, a work row, a
 * thinking row. These tests read the turns, so take them out of the union. */
function turns(rows: TranscriptRow[]): TimelineRow[] {
  return rows.filter((row) => row.kind === "message");
}

function user(id: string, text: string, at: number | null = null, intent?: ChatMessage["intent"]): ChatMessage {
  return { id, role: "user", text, at, ...(intent === undefined ? {} : { intent }) };
}

function assistant(id: string, text: string, at: number | null = null): ChatMessage {
  return { id, role: "assistant", text, at };
}

describe("rows", () => {
  test("two of our turns group; a reply between them does not", () => {
    const rows = turns(timelineRows([user("u1", "one"), user("u2", "two"), assistant("a1", "hi")], ""));
    expect(rows.map((row) => [row.groupedWithPrevious, row.groupedWithNext])).toEqual([
      [false, true],
      [true, false],
      [false, false],
    ]);

    const apart = turns(timelineRows([user("u1", "one"), assistant("a1", "hi"), user("u2", "two")], ""));
    expect(apart.map((row) => row.groupedWithNext || row.groupedWithPrevious)).toEqual([
      false,
      false,
      false,
    ]);
  });

  test("the live reply is a row of its own, and takes no fold or actions", () => {
    const rows = turns(timelineRows([user("u1", "one")], "still writ"));
    const live = rows[rows.length - 1];
    expect([live.id, live.role, live.live, live.at, live.collapsible]).toEqual([
      "streaming",
      "assistant",
      true,
      null,
      false,
    ]);
  });

  test("a steer marks its turn, and a steer right after it does not mark again", () => {
    const rows = turns(
      timelineRows(
        [user("u1", "one", 1, "steer"), user("u2", "two", 2, "steer"), user("u3", "three", 3, "queued_turn")],
        "",
      ),
    );
    expect(rows.map(showsSteerMarker)).toEqual([true, false, false]);

    /* Not grouped with the steer before it — a reply came between — so it marks again. */
    const apart = turns(
      timelineRows(
        [user("u1", "one", 1, "steer"), assistant("a1", "hi", 2), user("u2", "two", 3, "steer")],
        "",
      ),
    );
    expect(apart.filter((row) => row.role === "user").map(showsSteerMarker)).toEqual([true, true]);

    /* A prompt pulled out of the queue to steer marks too. */
    expect(showsSteerMarker(turns(timelineRows([user("u1", "one", 1, "promoted_queued_to_steer")], ""))[0])).toBe(true);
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
    const rows = turns(timelineRows([user("u1", long), assistant("a1", long)], ""));
    expect(rows.map((row) => row.collapsible)).toEqual([true, false]);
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

  test("the tooltip spells the day out, with its ordinal", () => {
    const at = new Date(2025, 10, 1, 9, 40).getTime();
    const tooltip = formatPromptTimestampTooltip(at);
    expect(tooltip).toContain(timeOf(at));
    expect(tooltip).toContain("1st");
    expect(tooltip).toMatch(/November/);
    expect(tooltip).toContain("2025");
    expect(formatPromptTimestampTooltip(new Date(2025, 10, 2, 9, 40).getTime())).toContain("2nd");
    expect(formatPromptTimestampTooltip(new Date(2025, 10, 11, 9, 40).getTime())).toContain("11th");
  });

  test("the stamp does not move while the ticker runs", () => {
    const morning = new Date(2025, 10, 10, 8, 0).getTime();
    expect(formatPromptTime(morning, now)).toBe(formatPromptTime(morning, now + MINUTE));
    expect(formatPromptTime(morning, now + DAY)).toBe(`yesterday at ${timeOf(morning)}`);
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
});

describe("the tool rows", () => {
  const call = (name: string, args: Record<string, unknown> | null = null) => ({
    id: name,
    name,
    args,
    failed: false,
    running: false,
  });

  test("Pi's tools sort into what they are", () => {
    expect(toolAction("read")).toBe("read");
    expect(toolAction("edit")).toBe("edit");
    expect(toolAction("write")).toBe("edit");
    expect(toolAction("bash")).toBe("command");
    expect(toolAction("ls")).toBe("command");
    expect(toolAction("grep")).toBe("search");
    expect(toolAction("todo")).toBe("other");
  });

  test("a call is labelled by what it was on, not what it returned", () => {
    expect(workCallLabel("bash", "command", { command: "ls -la" })).toBe("ls -la");
    expect(workCallLabel("ls", "command", { path: "src" })).toBe("ls src");
    expect(workCallLabel("read", "read", { path: "App.tsx" })).toBe("Read App.tsx");
    expect(workCallLabel("read", "read", {})).toBe("Read file");
    expect(workCallLabel("grep", "search", { pattern: "signal" })).toBe("Searched signal");
    expect(workCallLabel("todo", "other", null)).toBe("todo");
  });

  test("a group counts the kinds of call, the telling ones first", () => {
    const calls: WorkCall[] = [
      workCall(call("read", { path: "a" })),
      workCall(call("bash", { command: "ls" })),
      workCall(call("bash", { command: "pwd" })),
    ];
    /* T3 Code picks the two most telling kinds by priority, then says them in the
     * order they happened. */
    expect(workGroupSummary(calls).summary).toBe("Read 1 file and ran 2 commands");
    expect(workGroupSummary(calls).action).toBe("command");
    expect(workGroupSummary([workCall(call("read", { path: "a" }))]).summary).toBe("Read 1 file");
    expect(
      workGroupSummary([
        workCall(call("read", { path: "a" })),
        workCall(call("edit", { path: "b" })),
        workCall(call("grep", { pattern: "c" })),
      ]).summary,
    ).toBe("Read 1 file, changed 1 file, and performed 1 other action");
  });

  test("one call shows what it was on; a lone edit still counts itself", () => {
    expect(workRow("m1", [call("bash", { command: "ls" })], false).summary).toBe("ls");
    expect(workRow("m1", [call("edit", { path: "App.tsx" })], false).summary).toBe("Changed 1 file");
    expect(workRow("m1", [call("bash", { command: "ls" }), call("read", { path: "a" })], false).summary)
      .toBe("Ran 1 command and read 1 file");
  });

  test("a message's calls follow its turn", () => {
    const rows = timelineRows(
      [
        { id: "u1", role: "user", text: "List the files.", at: 1, intent: "turn_start" },
        {
          id: "a1",
          role: "assistant",
          text: "Listing them.",
          at: 2,
          calls: [call("bash", { command: "ls" })],
        },
      ],
      "",
    );
    expect(rows.map((row) => row.kind)).toEqual(["message", "message", "work"]);
    const work = rows[2];
    expect(work.kind === "work" && work.id).toBe("work:a1");
    expect(work.kind === "work" && work.summary).toBe("ls");
  });

  test("a message that only asked for tools is its work row", () => {
    const rows = timelineRows(
      [{ id: "a1", role: "assistant", text: "", at: 2, calls: [call("bash", { command: "ls" })] }],
      "",
    );
    expect(rows.map((row) => row.kind)).toEqual(["work"]);
  });
});

describe("the thinking rows", () => {
  test("what it thought is a line of its own, before what it said", () => {
    const rows = timelineRows([{ ...assistant("a1", "Two files."), thoughts: ["First the tests."] }], "");
    expect(rows.map((row) => row.kind)).toEqual(["thought", "message"]);
    expect(rows[0]).toMatchObject({ id: "thought:a1", texts: ["First the tests."] });
  });

  test("one thought says so; several are counted (T3 Code's words)", () => {
    expect(thoughtLabel(1)).toBe("Thought");
    expect(thoughtLabel(3)).toBe("Thought (\u00d73)");
  });

  test("the live line is the first sentence of the thought, without its markdown", () => {
    expect(liveThoughtLine("**Plan**\nRead the tests first. Then fix them.")).toBe("Plan");
    expect(liveThoughtLine("I should `read` the tests first. Then fix them.")).toBe(
      "I should read the tests first.",
    );
    expect(liveThoughtLine("still going")).toBe("still going");
  });
});

describe("the live run", () => {
  test("a call the run is still inside is shown once, by the live row", () => {
    const message = {
      ...assistant("a1", ""),
      calls: [
        { id: "c1", name: "bash", args: { command: "ls" }, failed: false, running: false },
        { id: "c2", name: "bash", args: { command: "pwd" }, failed: false, running: true },
      ],
    };
    const settled = timelineRows([message], "");
    expect((settled[0] as { calls: unknown[] }).calls).toHaveLength(2);

    const rows = timelineRows([message], "", new Set(["c2"]));
    expect(rows).toHaveLength(1);
    expect((rows[0] as { calls: WorkCall[] }).calls.map((call) => call.id)).toEqual(["c1"]);

    /* Every call still running: the message has no row of its own yet. */
    expect(timelineRows([message], "", new Set(["c1", "c2"]))).toEqual([]);
  });

  test("work rows sit flush against each other, and apart from a turn", () => {
    const rows = timelineRows(
      [{ ...assistant("a1", ""), thoughts: ["Thinking."], calls: [{ id: "c1", name: "bash", args: null, failed: false, running: false }] }],
      "",
    );
    expect(rows.map((row) => ("continuesWorkLog" in row ? row.continuesWorkLog : null))).toEqual([
      false,
      true,
    ]);
    const apart = timelineRows([user("u1", "go"), { ...assistant("a1", ""), calls: [{ id: "c1", name: "bash", args: null, failed: false, running: false }] }], "");
    expect(apart.map((row) => ("continuesWorkLog" in row ? row.continuesWorkLog : null))).toEqual([
      null,
      false,
    ]);
  });
});
