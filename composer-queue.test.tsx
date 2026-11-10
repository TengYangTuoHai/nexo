import { describe, expect, test } from "nsh/test";
import {
  clearedQueue,
  editQueued,
  promoteQueued,
  queueSnapshot,
  requeueAfterEdit,
  withoutQueued,
  visibleQueueRows,
} from "./src/composerQueue";

/* The shape Pi's 1.5.0 RPC actually sends, from a live `pi --mode rpc` session. */
const rows = () =>
  queueSnapshot(["QUEUE_GAMMA"], ["QUEUE_ALPHA", "QUEUE_BETA"]);

describe("queue mirror", () => {
  test("a snapshot keeps Pi's two queues, steering first", () => {
    expect(rows()).toEqual([
      { kind: "steering", text: "QUEUE_GAMMA", index: 0 },
      { kind: "followUp", text: "QUEUE_ALPHA", index: 0 },
      { kind: "followUp", text: "QUEUE_BETA", index: 1 },
    ]);
  });
  test("a missing list is an empty queue, not a crash", () => {
    expect(queueSnapshot(undefined, ["only"])).toEqual([
      { kind: "followUp", text: "only", index: 0 },
    ]);
  });
  test("clear_queue's answer is the text handed back to the editor", () => {
    expect(clearedQueue({ steering: ["a"], followUp: ["b", "c"] })).toEqual(["a", "b", "c"]);
    expect(clearedQueue(undefined)).toEqual([]);
  });
});

describe("queue changes", () => {
  test("removing one row leaves the others in their own queue", () => {
    expect(withoutQueued(rows(), rows()[1])).toEqual({
      steering: ["QUEUE_GAMMA"],
      followUp: ["QUEUE_BETA"],
    });
  });
  test("editing pulls the row out and hands its text to the composer", () => {
    const edit = editQueued(rows(), rows()[0]);
    expect(edit.text).toBe("QUEUE_GAMMA");
    expect(edit.rewrite).toEqual({ steering: [], followUp: ["QUEUE_ALPHA", "QUEUE_BETA"] });
  });
  test("sending now only drops that row, so the rest keeps its order", () => {
    const promoted = promoteQueued(rows(), rows()[0]);
    expect(promoted.text).toBe("QUEUE_GAMMA");
    expect(promoted.rewrite).toEqual({ steering: [], followUp: ["QUEUE_ALPHA", "QUEUE_BETA"] });
  });
  test("a cancelled edit re-queues its text in the queue it came from", () => {
    expect(requeueAfterEdit(rows(), rows()[0], "edited").steering).toEqual(["edited"]);
    expect(requeueAfterEdit(rows(), rows()[2], "edited").followUp).toEqual([
      "QUEUE_ALPHA",
      "edited",
    ]);
  });
});

describe("a long queue", () => {
  const many = () => queueSnapshot([], ["one", "two", "three", "four"]);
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
