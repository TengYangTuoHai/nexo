import { expect, test } from "nsh/test";
import {
  MAIN_MIN_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MIN_WIDTH,
  resolveInitialSidebarWidth,
  resolveSidebarMaximumWidth,
  resolveSidebarMinimumWidth,
} from "../src/sidebarWidth";

test("the sidebar keeps T3 Code's default, floor and chat-lane minimum", () => {
  expect([SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH, MAIN_MIN_WIDTH]).toEqual([256, 208, 640]);
});

test("the floor is 13rem, or the brand row when it needs more than that", () => {
  expect(resolveSidebarMinimumWidth(0)).toBe(SIDEBAR_MIN_WIDTH);
  expect(resolveSidebarMinimumWidth(180)).toBe(SIDEBAR_MIN_WIDTH);
  expect(resolveSidebarMinimumWidth(318.5)).toBe(319);
});

test("the ceiling is what the window leaves once the chat lane has its minimum", () => {
  expect(resolveSidebarMaximumWidth(1280)).toBe(640);
  expect(resolveSidebarMaximumWidth(900)).toBe(260);
  /* A window too narrow for both floors still leaves the sidebar its own. */
  expect(resolveSidebarMaximumWidth(800)).toBe(SIDEBAR_MIN_WIDTH);
  /* …and the wider of the two floors once the brand row has raised it. */
  expect(resolveSidebarMaximumWidth(800, 319)).toBe(319);
});

test("a stored width is raised to the floor and cut to the window it opens in", () => {
  expect(resolveInitialSidebarWidth(null, 1280)).toBe(SIDEBAR_DEFAULT_WIDTH);
  expect(resolveInitialSidebarWidth(400, 1280)).toBe(400);
  expect(resolveInitialSidebarWidth(120, 1280)).toBe(SIDEBAR_MIN_WIDTH);
  expect(resolveInitialSidebarWidth(900, 1000)).toBe(360);
  expect(resolveInitialSidebarWidth(900, 800)).toBe(SIDEBAR_MIN_WIDTH);
});
