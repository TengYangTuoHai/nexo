import { expect, test } from "nsh/test";
import type { ChatMessage } from "../src/threads";
import { transcriptRows, visibleTranscriptRows } from "../src/timeline";
import {
  minimapCurrentIndex,
  minimapGutter,
  minimapHitStrip,
  minimapIndexFromPointer,
  minimapItems,
  minimapMarkCount,
  minimapMarkIndex,
  minimapMarks,
  minimapPreview,
  minimapPreviewText,
  minimapRailHeight,
  minimapTopPercent,
  minimapVisibleRange,
} from "../src/transcriptMinimap";

function user(id: string, text: string, at: number | null = null): ChatMessage {
  return { id, role: "user", text, at };
}

function assistant(id: string, text: string, at: number | null = null): ChatMessage {
  return { id, role: "assistant", text, at };
}

test("the minimap takes one item per user turn with the turn's final reply", () => {
  const messages: ChatMessage[] = [
    user("u1", "First prompt", 1_000),
    assistant("a1", "First answer.", 2_000),
    user("u2", "Second prompt", 3_000),
    { ...assistant("a2", "Final answer.", 5_000), thoughts: ["Checking."] },
  ];
  const rows = visibleTranscriptRows(transcriptRows(messages, null, false), []);
  const items = minimapItems(rows);

  expect(items.map((item) => ({
    id: item.id,
    userText: item.userText,
    assistantText: item.assistantText,
    rowKind: rows[item.rowIndex]?.kind,
  }))).toEqual([
    { id: "u1", userText: "First prompt", assistantText: "First answer.", rowKind: "user" },
    { id: "u2", userText: "Second prompt", assistantText: "Final answer.", rowKind: "user" },
  ]);
});

test("a minimap preview flattens Markdown to one bounded plain line", () => {
  expect(minimapPreviewText("**Bold** and `code` and [link](https://example.com)")).toBe("Bold and code and link");
  expect(minimapPreviewText("## Heading\n\n- [x] Done\n- [ ] Todo")).toBe("Heading [x] Done [ ] Todo");
  expect(minimapPreviewText("```ts\nconst a = 1;\n```")).toBe("const a = 1;");
  expect(minimapPreviewText("Line one\n\nLine two")).toBe("Line one Line two");
  expect(minimapPreviewText("")).toBeNull();
  expect(minimapPreviewText("   ")).toBeNull();
  expect(minimapPreviewText(null)).toBeNull();

  const long = "word ".repeat(600);
  expect(minimapPreviewText(long)!.length).toBeLessThanOrEqual(1500);
  const preview = minimapPreview({
    id: "u1",
    rowIndex: 0,
    userText: "**Prompt**",
    assistantText: "`Reply`",
  });
  expect(preview).toMatchObject({ userText: "Prompt", assistantText: "Reply" });
});

test("the minimap rail geometry groups marks and maps the pointer evenly", () => {
  expect(minimapGutter(1100, false)).toBe(182);
  expect(minimapGutter(840, false)).toBe(52);
  expect(minimapGutter(500, false)).toBe(24);
  expect(minimapRailHeight(2, 800)).toBe(8);
  expect(minimapRailHeight(10, 800)).toBe(72);
  expect(minimapRailHeight(100, 300)).toBe(64);
  expect(minimapTopPercent(0, 3)).toBe(0);
  expect(minimapTopPercent(1, 3)).toBe(50);
  expect(minimapTopPercent(2, 3)).toBe(100);

  expect(minimapMarkCount(10, 24)).toBe(5);
  expect(minimapMarkIndex(5, 10, 5)).toBe(2);
  expect(minimapMarks(5, 32).map((mark) => [mark.topPercent, mark.firstItem, mark.lastItem])).toEqual([
    [0, 0, 0],
    [25, 1, 1],
    [50, 2, 2],
    [75, 3, 3],
    [100, 4, 4],
  ]);
  expect(minimapIndexFromPointer({ itemCount: 3, railTop: 0, railHeight: 16, pointerY: 0 })).toBe(0);
  expect(minimapIndexFromPointer({ itemCount: 3, railTop: 0, railHeight: 16, pointerY: 8 })).toBe(1);
  expect(minimapIndexFromPointer({ itemCount: 3, railTop: 0, railHeight: 16, pointerY: 16 })).toBe(2);
  expect(minimapIndexFromPointer({ itemCount: 3, railTop: 0, railHeight: 0, pointerY: 8 })).toBeNull();

  expect(minimapHitStrip(142)).toEqual({ left: 32, width: 40 });
  expect(minimapHitStrip(52)).toEqual({ left: 32, width: 20 });
  expect(minimapHitStrip(20)).toEqual({ left: 0, width: 8 });
  expect(minimapHitStrip(0)).toEqual({ left: 0, width: 0 });

  expect(minimapCurrentIndex([0, 3, 6], { first: 0, last: 0 }, 7)).toBe(0);
  expect(minimapCurrentIndex([0, 3, 6], { first: 4, last: 5 }, 7)).toBe(1);
  expect(minimapCurrentIndex([0, 3, 6], { first: 10, last: 10 }, 11)).toBe(2);
  expect(minimapCurrentIndex([0, 3, 6], { first: 4, last: 6 }, 7)).toBe(2);
  expect(minimapCurrentIndex([0, 3, 6], { first: 1, last: 2 }, 7)).toBe(0);
  expect(minimapCurrentIndex([0, 3, 6], null, 7)).toBeNull();
  expect(minimapCurrentIndex([2, 4], { first: 0, last: 0 }, 5)).toBeNull();

  expect(minimapVisibleRange([{ index: 3, isViewable: true }, { index: 4, isViewable: true }])).toEqual({ first: 3, last: 4 });
  expect(minimapVisibleRange([{ index: 1, isViewable: false }, { index: 5, isViewable: true }])).toEqual({ first: 5, last: 5 });
  expect(minimapVisibleRange([])).toBeNull();
  expect(minimapVisibleRange([{ index: 2, isViewable: false }])).toBeNull();
});
