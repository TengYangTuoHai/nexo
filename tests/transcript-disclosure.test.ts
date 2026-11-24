/** The disclosure ledgers are keyed by row id and reset with the conversation,
 * so a stale turn or call id never outlives the conversation it belonged to. */
import { expect, test } from "nsh/test";
import {
  clearTranscriptDisclosure,
  expandedTurnFolds,
  expandedUserMessages,
  expandedProcessGroups,
  expandedCalls,
  expandedThoughts,
  toggleOpen,
} from "../src/transcriptState";

test("the disclosure ledgers reset with the conversation", () => {
  toggleOpen(expandedTurnFolds, (ids) => expandedTurnFolds.set(ids), "turn:t-1");
  toggleOpen(expandedUserMessages, (ids) => expandedUserMessages.set(ids), "turn:u-1");
  toggleOpen(expandedProcessGroups, (ids) => expandedProcessGroups.set(ids), "process:t-1:0");
  toggleOpen(expandedCalls, (ids) => expandedCalls.set(ids), "call-1");
  toggleOpen(expandedThoughts, (ids) => expandedThoughts.set(ids), "thought:m-1:0");
  expect(expandedTurnFolds()).toContain("turn:t-1");
  expect(expandedThoughts()).toContain("thought:m-1:0");

  clearTranscriptDisclosure();
  expect(expandedTurnFolds()).toEqual([]);
  expect(expandedUserMessages()).toEqual([]);
  expect(expandedProcessGroups()).toEqual([]);
  expect(expandedCalls()).toEqual([]);
  expect(expandedThoughts()).toEqual([]);

  // The next conversation expands its own ledgers from an empty set.
  toggleOpen(expandedTurnFolds, (ids) => expandedTurnFolds.set(ids), "turn:t-2");
  expect(expandedTurnFolds()).toEqual(["turn:t-2"]);
});
