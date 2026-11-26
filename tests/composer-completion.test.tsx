/** The composer's completion list: which word is still being typed, and what it
 * matches. No app and no daemon — the rows are a fold of the agent's catalog and
 * the checkout's paths. */
import { expect, test } from "nsh/test";
import {
  availableCommands,
  clearCommands,
  completionRows,
  completionToken,
  completedDraft,
  filesFor,
  noteCommands,
  noteFiles,
} from "../src/composerCompletion";

test("the command list folds and filters", () => {
  clearCommands();
  noteCommands({ commands: [
    { name: "permission", description: "switch access" },
    { name: "compact", description: "compact history" },
    { name: "", description: "nameless" },
  ] });
  expect(availableCommands().map((row) => row.name)).toEqual(["permission", "compact"]);
  expect(availableCommands().map((row) => row.source)).toEqual([null, null]);
});

test("a word is the sigil, its query, and where it sits", () => {
  expect(completionToken("/per")).toEqual({ kind: "command", query: "per", start: 0, end: 4 });
  expect(completionToken("/")).toEqual({ kind: "command", query: "", start: 0, end: 1 });
  expect(completionToken("/permission read-only")).toBe(null);
  expect(completionToken("hello")).toBe(null);
  /* A mention sits inside a sentence; a command word is the line's first word. */
  expect(completionToken("look at @src/co")).toEqual({ kind: "file", query: "src/co", start: 8, end: 15 });
  expect(completionToken("use $pd")).toEqual({ kind: "skill", query: "pd", start: 4, end: 7 });
  expect(completionToken("see /tmp/x")).toBe(null);
  /* A caret in the middle of a longer draft completes the word before it. */
  expect(completionToken("use $pdf now", 8)).toEqual({ kind: "skill", query: "pdf", start: 4, end: 8 });
});

test("a command completes the word it was typed as", () => {
  clearCommands();
  noteCommands({ commands: [
    { name: "permission", description: "switch access" },
    { name: "skill:pdf-tools", description: "read PDFs", source: "skill" },
  ] });
  const token = completionToken("/per")!;
  const rows = completionRows(token, null);
  expect(rows.map((row) => row.label)).toEqual(["/permission"]);
  expect(rows[0].detail).toBe("switch access");
  expect(completedDraft("/per", token, rows[0])).toBe("/permission ");
});

test("$ offers the agent's skills and inserts the command that runs one", () => {
  clearCommands();
  noteCommands({ commands: [
    { name: "permission", description: "switch access" },
    { name: "skill:pdf-tools", description: "read PDFs", source: "skill" },
  ] });
  const token = completionToken("convert this $pdf")!;
  const rows = completionRows(token, null);
  expect(rows.map((row) => row.label)).toEqual(["$pdf-tools"]);
  expect(completedDraft("convert this $pdf", token, rows[0])).toBe("convert this /skill:pdf-tools ");
});

test("@ completes a checkout path, closest name first", () => {
  noteFiles("thread-1", [
    "README.md",
    "src/composerCompletion.ts",
    "src/composerView.tsx",
  ]);
  expect(filesFor("thread-1")?.map((file) => file.path)).toEqual([
    "README.md",
    "src/composerCompletion.ts",
    "src/composerView.tsx",
  ]);
  expect(filesFor("thread-2")).toBe(null);

  const token = completionToken("look at @view")!;
  const rows = completionRows(token, filesFor("thread-1"));
  expect(rows.map((row) => row.label)).toEqual(["@src/composerView.tsx"]);
  expect(rows[0].detail).toBe("");
  expect(completedDraft("look at @view", token, rows[0])).toBe("look at @src/composerView.tsx ");
});

test("a path whose own name starts with the query outranks one that contains it", () => {
  noteFiles("thread-1", ["src/old-composer.ts", "src/composer.ts"]);
  const token = completionToken("@composer")!;
  expect(completionRows(token, filesFor("thread-1")).map((row) => row.label)).toEqual([
    "@src/composer.ts",
    "@src/old-composer.ts",
  ]);
});
