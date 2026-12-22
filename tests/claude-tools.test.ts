import { expect, test } from "nsh/test";
import { callRow, toolVariant } from "../src/timeline";

function call(overrides: Partial<Parameters<typeof callRow>[0]> = {}) {
  return {
    id: "call-1",
    name: "Read",
    args: { file_path: "/repo/a.ts" },
    failed: false,
    running: false,
    ...overrides,
  };
}

test("Claude's tools land in the rows the transcript draws", () => {
  expect(toolVariant("NotebookEdit")).toBe("edit");
  expect(toolVariant("WebSearch")).toBe("search");
  expect(toolVariant("WebFetch")).toBe("read");
  /* DeepSeek Harness names its image-reading tool `read_image`. */
  expect(toolVariant("read_image")).toBe("read");

  const notebook = callRow(
    call({ name: "NotebookEdit", args: { notebook_path: "/repo/notes.ipynb" } }),
  );
  expect(notebook.variant).toBe("edit");
  expect(notebook.path).toBe("/repo/notes.ipynb");

  const search = callRow(call({ name: "WebSearch", args: { query: "claude tools" } }));
  expect(search.variant).toBe("search");
  expect(search.pattern).toBe("claude tools");

  const fetch = callRow(call({ name: "WebFetch", args: { url: "https://example.com" } }));
  expect(fetch.variant).toBe("read");
  expect(fetch.path).toBe("https://example.com");

  const image = callRow(call({ name: "read_image", args: { file_path: "/repo/cat.png" } }));
  expect(image.variant).toBe("read");
  expect(image.path).toBe("/repo/cat.png");
});

test("a call carries the images and subagent steps its result reported", () => {
  const row = callRow(
    call({
      details: {
        images: [{ data: "aGVsbG8=", mimeType: "image/png" }],
        subagent: {
          steps: [
            { kind: "text", text: "Reading the files." },
            { kind: "call", name: "Grep", text: "needle" },
          ],
        },
      },
    }),
  );
  expect(row.images).toEqual(["data:image/png;base64,aGVsbG8="]);
  expect(row.subagent).toEqual([
    { kind: "text", text: "Reading the files." },
    { kind: "call", name: "Grep", text: "needle" },
  ]);
});
