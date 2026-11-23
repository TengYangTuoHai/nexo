/** The composer's `/` list: which draft is still a command word, and what it
 * matches. No app and no daemon — the list is a pure fold of the catalog. */
import { expect, test } from "nsh/test";
import {
  availableCommands,
  clearCommands,
  commandQuery,
  completedDraft,
  filterCommands,
  noteCommands,
} from "../src/composerCommands";

test("the command list folds and filters", () => {
  clearCommands();
  noteCommands({ commands: [
    { name: "permission", description: "switch access" },
    { name: "compact", description: "compact history" },
    { name: "", description: "nameless" },
  ] });
  expect(availableCommands().map((row) => row.name)).toEqual(["permission", "compact"]);
  expect(commandQuery("/per")).toBe("per");
  expect(commandQuery("/")).toBe("");
  expect(commandQuery("/permission read-only")).toBe(null);
  expect(commandQuery("hello")).toBe(null);
  expect(filterCommands("perm").map((row) => row.name)).toEqual(["permission"]);
  expect(filterCommands("history").map((row) => row.name)).toEqual(["compact"]);
  expect(completedDraft("permission")).toBe("/permission ");
});
