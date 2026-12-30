import { describe, expect, test } from "nsh/test";
import {
  editQueued,
  followUpRows,
  pendingSteerRows,
  promoteQueued,
  queueSnapshot,
  requeueAfterEdit,
  withoutQueued,
  visibleQueueRows,
} from "../src/composerQueue";

/* The shape the daemon's queue row carries: an id and a text per item. */
const rows = () =>
  queueSnapshot(
    [{ id: "q1", text: "QUEUE_GAMMA" }],
    [
      { id: "q2", text: "QUEUE_ALPHA" },
      { id: "q3", text: "QUEUE_BETA" },
    ],
  );

describe("queue mirror", () => {
  test("a snapshot keeps Pi's two queues, steering first", () => {
    expect(rows()).toEqual([
      { id: "q1", kind: "steering", text: "QUEUE_GAMMA", promptText: "QUEUE_GAMMA", files: [], index: 0 },
      { id: "q2", kind: "followUp", text: "QUEUE_ALPHA", promptText: "QUEUE_ALPHA", files: [], index: 0 },
      { id: "q3", kind: "followUp", text: "QUEUE_BETA", promptText: "QUEUE_BETA", files: [], index: 1 },
    ]);
  });
  test("a missing list is an empty queue, not a crash", () => {
    expect(queueSnapshot(undefined, [{ id: "q1", text: "only" }])).toEqual([
      { id: "q1", kind: "followUp", text: "only", promptText: "only", files: [], index: 0 },
    ]);
  });
  test("a row keeps the id its change is addressed by", () => {
    /* "Send now" asks for one item. A position is something another window may
     * already have shifted, so the id has to survive the mapping. */
    expect(rows()[1].id).toBe("q2");
  });
});

describe("queue changes", () => {
  test("removing one row leaves the others in their own queue", () => {
    expect(withoutQueued(rows(), rows()[1])).toEqual({
      steering: [{ text: "QUEUE_GAMMA", promptText: "QUEUE_GAMMA", files: [] }],
      followUp: [{ text: "QUEUE_BETA", promptText: "QUEUE_BETA", files: [] }],
    });
  });
  test("editing pulls the row out and hands its text to the composer", () => {
    const edit = editQueued(rows(), rows()[0]);
    expect(edit.text).toBe("QUEUE_GAMMA");
    expect(edit.rewrite).toEqual({
      steering: [],
      followUp: [
        { text: "QUEUE_ALPHA", promptText: "QUEUE_ALPHA", files: [] },
        { text: "QUEUE_BETA", promptText: "QUEUE_BETA", files: [] },
      ],
    });
  });
  test("sending now only drops that row, so the rest keeps its order", () => {
    const promoted = promoteQueued(rows(), rows()[0]);
    expect(promoted.text).toBe("QUEUE_GAMMA");
    expect(promoted.rewrite).toEqual({
      steering: [],
      followUp: [
        { text: "QUEUE_ALPHA", promptText: "QUEUE_ALPHA", files: [] },
        { text: "QUEUE_BETA", promptText: "QUEUE_BETA", files: [] },
      ],
    });
  });
  test("a cancelled edit re-queues its text in the queue it came from", () => {
    // The edited row keeps its promptText and files only when the re-queued text
    // is the same one Pi already saw.
    expect(requeueAfterEdit(rows(), rows()[0], "edited").steering).toEqual([
      { text: "edited", promptText: "", files: [] },
    ]);
    expect(requeueAfterEdit(rows(), rows()[2], "edited").followUp).toEqual([
      { text: "QUEUE_ALPHA", promptText: "QUEUE_ALPHA", files: [] },
      { text: "edited", promptText: "", files: [] },
    ]);
  });
  test("cancelling an edit against the post-removal queue does not delete the shifted next prompt", () => {
    // Begin editing q2 ("QUEUE_ALPHA", index 0): daemon removes q2 so q3
    // ("QUEUE_BETA") shifts down to index 0.
    const edited = rows()[1];
    const afterRemoval = queueSnapshot(
      [{ id: "q1", text: "QUEUE_GAMMA" }],
      [{ id: "q3", text: "QUEUE_BETA" }],
    );
    expect(requeueAfterEdit(afterRemoval, edited, "QUEUE_ALPHA").followUp).toEqual([
      { text: "QUEUE_BETA", promptText: "QUEUE_BETA", files: [] },
      { text: "QUEUE_ALPHA", promptText: "QUEUE_ALPHA", files: [] },
    ]);
  });
});

describe("where a queued prompt shows", () => {
  test("a steering prompt is a transcript row, so the card leaves it out", () => {
    /* Its words are the user's the moment Pi takes them, and Pi holds a steer until
     * the turn reaches its next step: a card would be the only place it showed up
     * until then, which is exactly the wait the transcript does not have. */
    expect(pendingSteerRows(rows())).toEqual([{ id: "q1", text: "QUEUE_GAMMA", files: [] }]);
    expect(followUpRows(rows()).map((row) => row.text)).toEqual(["QUEUE_ALPHA", "QUEUE_BETA"]);
  });
  test("a follow-up waits for the whole turn, so it has no row yet", () => {
    expect(pendingSteerRows(queueSnapshot([], [{ id: "q1", text: "later" }]))).toEqual([]);
    expect(followUpRows(rows()).every((row) => row.kind === "followUp")).toBe(true);
  });
});

describe("a long queue", () => {
  const many = () =>
    queueSnapshot([], ["one", "two", "three", "four"].map((text, at) => ({ id: `q${at}`, text })));
  test("three rows show as they are", () => {
    expect(visibleQueueRows(rows(), false).length).toBe(3);
  });
  test("more than three collapse to two until opened", () => {
    expect(visibleQueueRows(many(), false).map((row) => row.text)).toEqual(["one", "two"]);
    expect(visibleQueueRows(many(), true).map((row) => row.text)).toEqual([
      "one",
      "two",
      "three",
      "four",
    ]);
  });
});
