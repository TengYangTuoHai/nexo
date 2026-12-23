import { expect, test } from "nsh/test";
import { callRow, toolVariant } from "../src/timeline";

function call(overrides: Partial<Parameters<typeof callRow>[0]> = {}) {
  return {
    id: "call-1",
    name: "read_file",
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

  const bash = callRow(call({ name: "run_command", args: { CommandLine: "cargo test" } }));
  expect(bash.variant).toBe("bash");
  expect(bash.command).toBe("cargo test");

  const search = callRow(call({ name: "search_web", args: { Query: "nexo acp" } }));
  expect(search.variant).toBe("search");
  expect(search.pattern).toBe("nexo acp");

  const edit = callRow(call({ name: "edit_file", args: { TargetFile: "/repo/b.ts" } }));
  expect(edit.variant).toBe("edit");
  expect(edit.path).toBe("/repo/b.ts");
});
