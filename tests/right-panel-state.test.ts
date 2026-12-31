import { beforeEach, describe, expect, test } from "nsh/test";
import {
  activeRightPanelTab,
  closeRightPanel,
  dismissRightPanelFileTab,
  isRightPanelOpen,
  keepRightPanelWidth,
  openRightPanelTab,
  resetRightPanelState,
  RIGHT_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  rightPanelWidth,
  toggleRightPanelTab,
} from "../src/rightPanelState";

const THREAD_A = JSON.stringify(["local", "thread-a"]);
const THREAD_B = JSON.stringify(["local", "thread-b"]);

describe("unified right panel state", () => {
  beforeEach(() => {
    resetRightPanelState();
  });

  test("starts closed with no thread or before opening", () => {
    expect(activeRightPanelTab(null, false)).toBeNull();
    expect(isRightPanelOpen(null, true)).toBe(false);
    expect(activeRightPanelTab(THREAD_A, false)).toBeNull();
    expect(isRightPanelOpen(THREAD_A, false)).toBe(false);
  });

  test("keeps open state and active tab isolated per thread", () => {
    toggleRightPanelTab(THREAD_A, "terminal");
    expect(activeRightPanelTab(THREAD_A, false)).toBe("terminal");
    expect(activeRightPanelTab(THREAD_B, false)).toBeNull();

    toggleRightPanelTab(THREAD_B, "changes");
    expect(activeRightPanelTab(THREAD_A, false)).toBe("terminal");
    expect(activeRightPanelTab(THREAD_B, false)).toBe("changes");

    openRightPanelTab(THREAD_A, "scripts");
    expect(activeRightPanelTab(THREAD_A, false)).toBe("scripts");
    expect(activeRightPanelTab(THREAD_B, false)).toBe("changes");
  });

  test("header toggles switch between tabs and collapse when pressing the active tab", () => {
    toggleRightPanelTab(THREAD_A, "changes");
    expect(activeRightPanelTab(THREAD_A, false)).toBe("changes");

    toggleRightPanelTab(THREAD_A, "terminal");
    expect(activeRightPanelTab(THREAD_A, false)).toBe("terminal");

    toggleRightPanelTab(THREAD_A, "terminal");
    expect(activeRightPanelTab(THREAD_A, false)).toBeNull();
  });

  test("contextual file tab remembers whether to return to a prior tab or close", () => {
    // Opening a file while panel was closed: dismissing closes the panel.
    openRightPanelTab(THREAD_A, "file", true);
    expect(activeRightPanelTab(THREAD_A, true)).toBe("file");
    dismissRightPanelFileTab(THREAD_A);
    expect(activeRightPanelTab(THREAD_A, false)).toBeNull();

    // Opening a file while Terminal was open: dismissing returns to Terminal.
    openRightPanelTab(THREAD_A, "terminal");
    openRightPanelTab(THREAD_A, "file", true);
    expect(activeRightPanelTab(THREAD_A, true)).toBe("file");
    // Clicking another file link keeps Terminal as the return target.
    openRightPanelTab(THREAD_A, "file", true);
    dismissRightPanelFileTab(THREAD_A);
    expect(activeRightPanelTab(THREAD_A, false)).toBe("terminal");
  });

  test("falls back cleanly when file preview target disappears externally", () => {
    openRightPanelTab(THREAD_A, "changes");
    openRightPanelTab(THREAD_A, "file", true);
    expect(activeRightPanelTab(THREAD_A, false)).toBe("changes");

    openRightPanelTab(THREAD_B, "file", true);
    expect(activeRightPanelTab(THREAD_B, false)).toBeNull();
  });

  test("dismissing file tab while viewing another tab leaves the active tab open", () => {
    openRightPanelTab(THREAD_A, "file", true);
    openRightPanelTab(THREAD_A, "scripts", true);
    expect(activeRightPanelTab(THREAD_A, true)).toBe("scripts");

    dismissRightPanelFileTab(THREAD_A);
    expect(activeRightPanelTab(THREAD_A, false)).toBe("scripts");
  });

  test("closing the right sidebar reports whether the file tab was active", () => {
    openRightPanelTab(THREAD_A, "terminal");
    expect(closeRightPanel(THREAD_A, false)).toBe(false);
    expect(activeRightPanelTab(THREAD_A, false)).toBeNull();

    openRightPanelTab(THREAD_A, "file", true);
    expect(closeRightPanel(THREAD_A, true)).toBe(true);
    expect(activeRightPanelTab(THREAD_A, false)).toBeNull();
  });

  test("clamps persisted panel width to the minimum", () => {
    expect(rightPanelWidth()).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
    keepRightPanelWidth(120);
    expect(rightPanelWidth()).toBe(RIGHT_PANEL_MIN_WIDTH);
    keepRightPanelWidth(512.4);
    expect(rightPanelWidth()).toBe(512);
  });
});
