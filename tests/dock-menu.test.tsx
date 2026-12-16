import { expect, test } from "nsh/test";
import { dockMenuItems } from "../src/dockMenu";

test("the Dock menu offers new thread and settings", () => {
  const called: string[] = [];
  const items = dockMenuItems(
    { newThread: "New thread", settings: "Settings" },
    {
      newThread: () => called.push("newThread"),
      openSettings: () => called.push("openSettings"),
    },
  );
  expect(items.map((item) => ("label" in item ? item.label : ""))).toEqual(["New thread", "Settings"]);
  for (const item of items) {
    if ("onSelect" in item) item.onSelect?.();
  }
  expect(called).toEqual(["newThread", "openSettings"]);
});
