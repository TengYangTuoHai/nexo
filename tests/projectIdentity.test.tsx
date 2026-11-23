import { expect, test } from "nsh/test";
import { projectMark } from "../src/projectIdentity";

/** T3 Code's `deriveProjectIdentity`, as the sidebar row draws it. */

test("the monogram is the name's own two letters", () => {
  /* The first letter, then the first letter of the last word. */
  expect(projectMark("Recovery workspace").monogram).toBe("RW");
  /* Two words of one letter each, and a name whose second word is the file-ish
   * tail, both read the same way. */
  expect(projectMark("nexo-nsh").monogram).toBe("NN");
  /* One word: its first and last letters, as T3 Code does. */
  expect(projectMark("nexo").monogram).toBe("NO");
  /* A digit beats the last word (`projectMonogram`'s order). */
  expect(projectMark("web3 studio").monogram).toBe("W3");
  /* Nothing to read: the mark T3 Code falls back to, so a row is never empty. */
  expect(projectMark("   ").monogram).toBe("PR");
  expect(projectMark("").monogram).toBe("PR");
});

test("a project keeps the colour its name hashes to", () => {
  const mark = projectMark("Recovery workspace");
  /* The same project in both windows: the name, not a stored field, decides. */
  expect(projectMark("Recovery workspace")).toEqual(mark);
  expect(projectMark("  recovery WORKSPACE  ")).toEqual(mark);
  /* A different name is a different colour often enough to tell rows apart. */
  expect(projectMark("aquarium").color).not.toBe(mark.color);
  /* The tile is the letters' own colour at 14%, so one colour drives both. */
  expect(mark.color.startsWith("#")).toBe(true);
  expect(mark.tint.startsWith("rgba(")).toBe(true);
  expect(mark.tint.endsWith(", 0.14)")).toBe(true);
  expect(mark.tint.slice("rgba(".length, -", 0.14)".length).split(", ").length).toBe(3);
});
