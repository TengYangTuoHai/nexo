import { expect, test } from "nsh/test";
import { callRow, toolVariant, transcriptRows } from "../src/timeline";

function call(overrides: Partial<Parameters<typeof callRow>[0]> = {}) {
  return {
    id: "call-1",
    name: "read_file",
    at: 1_000,
    args: { Path: "/repo/a.ts" },
    failed: false,
    running: false,
    ...overrides,
  };
}

test("Antigravity's tools land in the rows the transcript draws", () => {
  expect(toolVariant("read_file")).toBe("read");
  expect(toolVariant("view_file")).toBe("read");
  expect(toolVariant("read_url_content")).toBe("read");
  expect(toolVariant("grep_search")).toBe("search");
  expect(toolVariant("find_by_name")).toBe("search");
  expect(toolVariant("list_dir")).toBe("search");
  expect(toolVariant("search_web")).toBe("search");
  expect(toolVariant("run_command")).toBe("bash");
  expect(toolVariant("write_file")).toBe("write");
  expect(toolVariant("edit_file")).toBe("edit");
  expect(toolVariant("replace_file_content")).toBe("edit");
  expect(toolVariant("multi_replace_file_content")).toBe("edit");

  const read = callRow(call({ name: "read_file", args: { Path: "/repo/a.ts" } }));
  expect(read.variant).toBe("read");
  expect(read.path).toBe("/repo/a.ts");

  const bash = callRow(call({ name: "run_command", args: { CommandLine: "cargo test", toolSummary: "Run unit tests" } }));
  expect(bash.variant).toBe("bash");
  expect(bash.command).toBe("cargo test");
  expect(bash.label).toBe("Run unit tests");

  const search = callRow(call({ name: "search_web", args: { Query: "nexo acp" } }));
  expect(search.variant).toBe("search");
  expect(search.pattern).toBe("nexo acp");

  const edit = callRow(call({ name: "edit_file", args: { TargetFile: "/repo/b.ts", Target: "old", Replacement: "new" } }));
  expect(edit.variant).toBe("edit");
  expect(edit.path).toBe("/repo/b.ts");
  expect(edit.diff?.removed).toBe(1);
  expect(edit.diff?.added).toBe(1);

  const multiEdit = callRow(call({
    name: "edit_file",
    args: { Path: "/repo/c.ts", Edits: [{ Target: "a", Replacement: "b" }, { Target: "c", Replacement: "d\ne" }] },
  }));
  expect(multiEdit.diff?.removed).toBe(2);
  expect(multiEdit.diff?.added).toBe(3);

  const write = callRow(call({ name: "write_file", args: { Path: "/repo/d.ts", Content: "line1\nline2\n" } }));
  expect(write.variant).toBe("write");
  expect(write.diff?.added).toBe(2);
});

test("Antigravity's read_file image lifts onto the process chain below it", () => {
  const imageCall = call({
    id: "tc-read-img",
    name: "read",
    args: { path: "/repo/assets/icon.png", Path: "/repo/assets/icon.png" },
    output: "Showing binary file of type image/png (MediaResolution=high)",
    details: { images: [{ data: "AAEC", mimeType: "image/png" }] },
  });
  const row = callRow(imageCall);
  expect(row.variant).toBe("read");
  expect(row.images).toEqual([{ kind: "data", src: "data:image/png;base64,AAEC" }]);

  const rows = transcriptRows(
    [
      { id: "u1", role: "user", text: "Look at icon.png", at: 1_000 },
      {
        id: "a1",
        role: "assistant",
        text: "It is an icon.",
        at: 2_000,
        parts: [
          { kind: "thinking", text: "Reading the image" },
          { kind: "call", call: imageCall },
          { kind: "text", text: "It is an icon." },
        ],
      },
    ],
    null,
    false,
  );
  const process = rows.find((item) => item.kind === "process");
  expect(process?.kind).toBe("process");
  if (process?.kind === "process") {
    expect(process.images).toEqual([{ kind: "data", src: "data:image/png;base64,AAEC" }]);
  }
});
