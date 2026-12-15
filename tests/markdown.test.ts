/** What the text view's own switches cannot say: which prompt a bubble has to
 * give the full lane. The line breaks a prompt keeps are decided by the parser
 * (`preserveLineBreaks`) and measured in `tests/markdown-breaks-ui.test.tsx`. */
import { describe, expect, test } from "nsh/test";
import { promptHasList } from "../src/markdownView";

describe("a prompt a bubble cannot hug", () => {
  test("a list, in either spelling, is what the text view mis-measures", () => {
    expect(promptHasList("- one\n- two")).toBe(true);
    expect(promptHasList("1. one\n2. two")).toBe(true);
    expect(promptHasList("  * one")).toBe(true);
  });

  test("prose, headings, quotes, code and tables hug on their own", () => {
    expect(promptHasList("one\ntwo")).toBe(false);
    expect(promptHasList("## Heading\n\nA paragraph.")).toBe(false);
    expect(promptHasList("> quoted")).toBe(false);
    expect(promptHasList("```sh\nls -la\n```")).toBe(false);
    expect(promptHasList("| a | b |\n| - | - |\n| one | two |")).toBe(false);
  });

  test("a list marker inside a fenced block is code, not a list", () => {
    expect(promptHasList("```sh\n- not a list\n```")).toBe(false);
    expect(promptHasList("```sh\n- inside\n```\n\n- outside")).toBe(true);
  });

  test("a dash in the middle of a line does not open a list", () => {
    expect(promptHasList("a - b")).toBe(false);
    expect(promptHasList("-dash")).toBe(false);
  });
});
