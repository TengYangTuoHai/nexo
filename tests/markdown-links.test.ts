import { describe, expect, test } from "nsh/test";
import { isMarkdownFileLink, parseMarkdownLink } from "../src/markdownLinks";
import {
  clampLineRange,
  fileBasename,
  fileDirectory,
  formatLineRange,
  isMarkdownFilePath,
} from "../src/filePreview";

describe("markdown link classification", () => {
  test("web, mailto and tel links stay external", () => {
    expect(parseMarkdownLink("https://example.com/docs")).toEqual({
      kind: "external",
      url: "https://example.com/docs",
    });
    expect(parseMarkdownLink("http://localhost:8080/api")).toEqual({
      kind: "external",
      url: "http://localhost:8080/api",
    });
    expect(parseMarkdownLink("mailto:dev@example.com")).toEqual({
      kind: "external",
      url: "mailto:dev@example.com",
    });
    expect(parseMarkdownLink("tel:+1234567890")).toEqual({
      kind: "external",
      url: "tel:+1234567890",
    });
  });

  test("anchors, unsafe schemes, protocol-relative URLs and malformed file URIs are ignored", () => {
    expect(parseMarkdownLink("")).toEqual({ kind: "ignore" });
    expect(parseMarkdownLink("#heading-one")).toEqual({ kind: "ignore" });
    expect(parseMarkdownLink("javascript:alert(1)")).toEqual({ kind: "ignore" });
    expect(parseMarkdownLink("data:text/plain;base64,SGk=")).toEqual({ kind: "ignore" });
    expect(parseMarkdownLink("//cdn.example.com/app.js")).toEqual({ kind: "ignore" });
    expect(parseMarkdownLink("file://remote-host/etc/passwd")).toEqual({ kind: "ignore" });
    expect(parseMarkdownLink("file:///bad/%E0%A4%A")).toEqual({ kind: "ignore" });
    expect(parseMarkdownLink("vscode://file/tmp/a.ts")).toEqual({ kind: "ignore" });
    expect(isMarkdownFileLink("https://example.com")).toBe(false);
  });

  test("file:// URIs decode percent escapes, Windows drives and line fragments", () => {
    expect(parseMarkdownLink("file:///Volumes/dev/src/app.ts#L10-L20")).toEqual({
      kind: "file",
      path: "/Volumes/dev/src/app.ts",
      line: 10,
      endLine: 20,
      column: null,
    });
    expect(parseMarkdownLink("file:///Users/dev/my%20notes.md#L12C4")).toEqual({
      kind: "file",
      path: "/Users/dev/my notes.md",
      line: 12,
      endLine: null,
      column: 4,
    });
    expect(parseMarkdownLink("file://localhost/tmp/file.rs#L5-8")).toEqual({
      kind: "file",
      path: "/tmp/file.rs",
      line: 5,
      endLine: 8,
      column: null,
    });
    expect(parseMarkdownLink("file:///C:/Users/dev/App.tsx#L42")).toEqual({
      kind: "file",
      path: "C:/Users/dev/App.tsx",
      line: 42,
      endLine: null,
      column: null,
    });
    expect(parseMarkdownLink("file:///tmp/app.ts:15:3")).toEqual({
      kind: "file",
      path: "/tmp/app.ts",
      line: 15,
      endLine: null,
      column: 3,
    });
  });

  test("relative, absolute, home and Windows paths parse optional line suffixes", () => {
    expect(parseMarkdownLink("src/markdownView.tsx")).toEqual({
      kind: "file",
      path: "src/markdownView.tsx",
      line: null,
      endLine: null,
      column: null,
    });
    expect(parseMarkdownLink("./src/app.ts#L18-L24")).toEqual({
      kind: "file",
      path: "./src/app.ts",
      line: 18,
      endLine: 24,
      column: null,
    });
    expect(parseMarkdownLink("README.md:10")).toEqual({
      kind: "file",
      path: "README.md",
      line: 10,
      endLine: null,
      column: null,
    });
    expect(parseMarkdownLink("Makefile:42:5")).toEqual({
      kind: "file",
      path: "Makefile",
      line: 42,
      endLine: null,
      column: 5,
    });
    expect(parseMarkdownLink("src/app.ts:10-20")).toEqual({
      kind: "file",
      path: "src/app.ts",
      line: 10,
      endLine: 20,
      column: null,
    });
    expect(parseMarkdownLink("~/notes/plan.md#L3")).toEqual({
      kind: "file",
      path: "~/notes/plan.md",
      line: 3,
      endLine: null,
      column: null,
    });
    expect(parseMarkdownLink("C:/repo/main.rs:8")).toEqual({
      kind: "file",
      path: "C:/repo/main.rs",
      line: 8,
      endLine: null,
      column: null,
    });
    expect(parseMarkdownLink("C:\\repo\\main.rs")).toEqual({
      kind: "file",
      path: "C:\\repo\\main.rs",
      line: null,
      endLine: null,
      column: null,
    });
    expect(isMarkdownFileLink("src/markdownView.tsx#L10")).toBe(true);
  });

  test("relative links resolve against baseDir while absolute and home paths stay intact", () => {
    expect(parseMarkdownLink("./arch.md#L4", "/repo/docs")).toEqual({
      kind: "file",
      path: "/repo/docs/./arch.md",
      line: 4,
      endLine: null,
      column: null,
    });
    expect(parseMarkdownLink("/etc/hosts", "/repo/docs")).toEqual({
      kind: "file",
      path: "/etc/hosts",
      line: null,
      endLine: null,
      column: null,
    });
    expect(parseMarkdownLink("~/notes.md", "/repo/docs")).toEqual({
      kind: "file",
      path: "~/notes.md",
      line: null,
      endLine: null,
      column: null,
    });
  });
});

describe("file preview path and line helpers", () => {
  test("clamps 1-based line ranges into 0-based file bounds", () => {
    const text = "one\ntwo\nthree\nfour";
    expect(clampLineRange(text, { line: 2, endLine: 4, column: 3 })).toEqual({
      startLine: 1,
      endLine: 3,
      column: 2,
    });
    expect(clampLineRange(text, { line: 99, endLine: 120, column: null })).toEqual({
      startLine: 3,
      endLine: 3,
      column: 0,
    });
    expect(clampLineRange(text, { line: null, endLine: null, column: null })).toBeNull();
  });

  test("formats line targets and detects file path metadata", () => {
    expect(formatLineRange({ line: 10, endLine: 20, column: null })).toBe("L10–L20");
    expect(formatLineRange({ line: 10, endLine: null, column: 4 })).toBe("L10:4");
    expect(formatLineRange({ line: 10, endLine: null, column: null })).toBe("L10");
    expect(formatLineRange({ line: null, endLine: null, column: null })).toBe("");
    expect(fileBasename("/repo/src/markdownView.tsx")).toBe("markdownView.tsx");
    expect(fileDirectory("/repo/src/markdownView.tsx")).toBe("/repo/src");
    expect(isMarkdownFilePath("/repo/DESIGN.md")).toBe(true);
    expect(isMarkdownFilePath("/repo/App.tsx")).toBe(false);
  });
});
