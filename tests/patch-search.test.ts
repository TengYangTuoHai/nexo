import { expect, test } from "nsh/test";
import { findPatchMatches } from "../src/workspaceChangesPanel";

test("findPatchMatches locates added, deleted, and context lines across hunks", () => {
  const patch = [
    "diff --git a/src/example.ts b/src/example.ts",
    "index 1111111..2222222 100644",
    "--- a/src/example.ts",
    "+++ b/src/example.ts",
    "@@ -10,4 +10,5 @@",
    " const unchanged = true;",
    "-const oldToken = 'alpha';",
    "+const newToken = 'Alpha';",
    "+const extra = 1;",
    " const tail = false;",
  ].join("\n");

  const hits = findPatchMatches(patch, "alpha");
  expect(hits).toEqual([
    { side: "old", line: 10, path: "src/example.ts" },
    { side: "new", line: 10, path: "src/example.ts" },
  ]);

  expect(findPatchMatches(patch, "tail")).toEqual([
    { side: "new", line: 12, path: "src/example.ts" },
  ]);
  expect(findPatchMatches(patch, "   ")).toEqual([]);
});

test("findPatchMatches tracks separate paths in a multi-file patch", () => {
  const patch = [
    "diff --git a/a.txt b/a.txt",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,1 +1,1 @@",
    "-needle one",
    "+needle two",
    "diff --git a/b.txt b/b.txt",
    "--- a/b.txt",
    "+++ b/b.txt",
    "@@ -5,1 +5,1 @@",
    "-other",
    "+NEEDLE three",
  ].join("\n");

  expect(findPatchMatches(patch, "needle")).toEqual([
    { side: "old", line: 0, path: "a.txt" },
    { side: "new", line: 0, path: "a.txt" },
    { side: "new", line: 4, path: "b.txt" },
  ]);
});
