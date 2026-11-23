/** The prompt's one Markdown rule that nsh's parser has no switch for. */
import { describe, expect, test } from "nsh/test";
import { promptHasList, promptMarkdown } from "../src/markdownView";

describe("a prompt read with line breaks", () => {
  test("every line of prose carries a hard break", () => {
    expect(promptMarkdown("one\ntwo")).toBe("one  \ntwo  ");
  });

  test("a blank line stays blank, so it still closes the block", () => {
    expect(promptMarkdown("one\n\ntwo")).toBe("one  \n\ntwo  ");
  });

  test("a line that already breaks hard is left as it is", () => {
    expect(promptMarkdown("one  \ntwo")).toBe("one  \ntwo  ");
  });

  test("a fenced block keeps its code, without a break marker on its lines", () => {
    const text = "try this:\n\n```sh\nls -la\necho hi\n```\n\nthanks";
    const expected = "try this:  \n\n```sh\nls -la\necho hi\n```\n\nthanks  ";
    expect(promptMarkdown(text)).toBe(expected);
  });

  test("a single backtick at the start of a line is not a fence", () => {
    expect(promptMarkdown("`ls` lists the folder\nthen stop")).toBe(
      "`ls` lists the folder  \nthen stop  ",
    );
  });

  test("text with no newline is returned untouched", () => {
    expect(promptMarkdown("one line")).toBe("one line");
  });
});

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
