/** Real daemon and window acceptance for T3's per-row context menu interaction. */
import { expect, open } from "nsh/test";
import type { App } from "nsh/test";

const row = "id:sidebar-thread-qa-001";
const editor = "id:sidebar-thread-rename";

async function choose(app: App, label: string, selector = row): Promise<void> {
  await app.waitFor("id:sidebar-thread-busy-qa-001", { state: "gone" });
  console.log("menu action:", label);
  await app.rightClick(selector);
  await app.chooseMenuItem(label);
  if (label === "Rename thread") await app.waitFor(editor);
  await app.waitFor("id:sidebar-thread-busy-qa-001", { state: "gone" });
}

async function replaceTitle(app: App, title: string, native = false): Promise<void> {
  if (native) {
    // Clear the auto-focused selection without clicking the field again. The
    // macOS driver's clear/paste focus by clicking, which collapses a selection;
    // its Cmd+A synthesis also goes through NSApplication on a locked desktop.
    await app.keyboard.press("backspace");
  } else {
    await app.clear(editor);
  }
  await app.waitUntil(() => app.value(editor) === "");
  await app.type(editor, title);
  await app.waitUntil(() => app.value(editor) === title);
}

function unchangedConversation(app: App): void {
  expect(app.shows("id:thread-title >> text:Recovery QA")).toBe(true);
  expect(app.value("id:composer-input")).toBe("Keep the current conversation draft");
}

export async function verifySidebarContextMenu(entry: string, workspace: string, checkout: string, screenshots: boolean): Promise<void> {
  const app = await open(entry, { platform: "macos", width: 1280, height: 920, network: "live" });
  await app.waitUntil(() => app.enabled("id:sidebar-new-thread"), { timeout: 15000 });
  await app.waitFor("id:sidebar-thread-qa-main");
  await app.press("id:sidebar-thread-qa-main");
  await app.waitFor("id:thread-title >> text:Recovery QA");
  await app.type("id:composer-input", "Keep the current conversation draft");

  await app.rightClick(row);
  const menu = app.menu() ?? [];
  console.log("sidebar context menu:", JSON.stringify(menu));
  expect(menu.map((item) => item.label)).toEqual([
    "Pin thread", "Settle thread", "Rename thread", "Filter by Recovery workspace",
    "Copy > Path", "Copy > Branch", "Copy > Thread ID", "Archive thread", "Delete",
  ]);
  // Both are carried by the daemon now, so both are offered. Delete asks before it
  // ends anything, which is what the end of this script answers.
  expect(menu.find((item) => item.label === "Archive thread")?.disabled).toBeFalsy();
  expect(menu.find((item) => item.label === "Delete")?.disabled).toBeFalsy();
  unchangedConversation(app);
  if (screenshots) { await app.wait(150); await app.screenshot("shots/thread-context-01-background-target.png"); }
  await app.closeMenu();
  unchangedConversation(app);

  await choose(app, "Copy > Path");
  expect(app.clipboard()).toBe(checkout);
  await choose(app, "Copy > Branch");
  expect(app.clipboard()).toBe("feature/sidebar-actions");
  await choose(app, "Copy > Thread ID");
  expect(app.clipboard()).toBe("qa-001");
  unchangedConversation(app);
  await app.rightClick("id:sidebar-thread-qa-002");
  expect((app.menu() ?? []).map((item) => item.label)).not.toContain("Copy > Branch");
  await app.chooseMenuItem("Copy > Path");
  expect(app.clipboard()).toBe(workspace);

  // Escape must not commit through the input's subsequent blur or send the draft.
  await choose(app, "Rename thread");
  expect(app.value(editor)).toBe("Older thread 001");
  await replaceTitle(app, "Cancelled title", screenshots);
  await app.keyboard.press("mod+enter");
  await app.keyboard.press("escape");
  await app.waitFor(editor, { state: "gone" });
  expect(app.shows(`${row} >> text:Older thread 001`)).toBe(true);
  unchangedConversation(app);

  await choose(app, "Rename thread");
  await replaceTitle(app, "   ", screenshots);
  await app.submit(editor);
  await app.waitFor(editor, { state: "gone" });
  expect(app.shows(`${row} >> text:Older thread 001`)).toBe(true);
  await choose(app, "Rename thread");
  await app.submit(editor);
  await app.waitFor(editor, { state: "gone" });

  await choose(app, "Rename thread");
  await replaceTitle(app, "  Sidebar title renamed  ", screenshots);
  if (screenshots) { await app.wait(150); await app.screenshot("shots/thread-context-02-rename.png"); }
  await app.submit(editor);
  await app.waitFor(`${row} >> text:Sidebar title renamed`);
  unchangedConversation(app);
  await choose(app, "Rename thread");
  await replaceTitle(app, "Sidebar blur renamed", screenshots);
  await app.type("id:composer-input", "");
  await app.waitFor(`${row} >> text:Sidebar blur renamed`);
  unchangedConversation(app);

  expect(app.shows("id:sidebar-thread-qa-other")).toBe(true);
  await choose(app, "Filter by Recovery workspace");
  await app.waitFor("id:sidebar-project-scope");
  expect(app.shows("id:sidebar-thread-qa-other")).toBe(false);
  await app.type("id:thread-search", "sidebar");
  await app.waitFor(row);
  await choose(app, "Show all projects");
  expect(app.shows("id:sidebar-project-scope")).toBe(false);
  expect(app.value("id:thread-search")).toBe("sidebar");
  // Plain arrow/delete events target the test window even on a locked desktop.
  for (let index = 0; index < 7; index++) await app.keyboard.press("right");
  for (let index = 0; index < 7; index++) await app.keyboard.press("backspace");
  await app.waitFor("id:sidebar-thread-qa-other");
  unchangedConversation(app);

  // Cmd key synthesis uses NSApplication's key window on macOS, even when locked.
  // Finish single-window keyboard checks before opening another native window.
  const second = await open(entry, { platform: "macos", width: 1280, height: 920, network: "live" });
  await second.waitUntil(() => second.enabled("id:sidebar-new-thread"), { timeout: 15000 });
  await second.waitFor("id:sidebar-thread-qa-main");
  await second.press("id:sidebar-thread-qa-main");
  await second.waitFor(`${row} >> text:Sidebar blur renamed`);
  await choose(second, "Rename thread");
  await replaceTitle(second, "Sidebar synchronized title", screenshots);
  await second.submit(editor);
  await app.waitFor(`${row} >> text:Sidebar synchronized title`);
  await second.waitFor(`${row} >> text:Sidebar synchronized title`);

  // Keep the branch filter while moving the target across shelves. This is also
  // what makes the bottom shelf reachable without scrolling 200 unrelated rows.
  await app.type("id:thread-search", "feature/sidebar-actions");
  await choose(app, "Pin thread");
  await app.waitFor(`id:sidebar-pinned >> ${row}`);
  await second.waitFor(`id:sidebar-pinned >> ${row}`);
  expect(app.count(row)).toBe(1);
  await app.rightClick(row);
  expect((app.menu() ?? []).map((item) => item.label)).toContain("Unpin thread");
  await app.closeMenu();
  if (screenshots) { await app.wait(150); await app.screenshot("shots/thread-context-03-pinned.png"); }
  unchangedConversation(app);

  await choose(app, "Settle thread");
  await app.waitFor(row, { state: "gone" });
  await app.press("id:sidebar-section-settled");
  await app.waitFor(row);
  expect(app.shows(`id:sidebar-pinned >> ${row}`)).toBe(false);
  await choose(app, "Un-settle thread");
  await app.waitFor(row);
  expect(app.shows(`id:sidebar-pinned >> ${row}`)).toBe(false);
  await choose(app, "Settle thread");
  await app.waitFor(row);
  await choose(app, "Pin thread");
  await app.waitFor(`id:sidebar-pinned >> ${row}`);
  await second.waitFor(`id:sidebar-pinned >> ${row}`);
  await choose(second, "Unpin thread");
  await app.waitUntil(() => !app.shows(`id:sidebar-pinned >> ${row}`));
  expect(app.count(row)).toBe(1);
  unchangedConversation(app);

  await choose(app, "Pin thread");
  await app.waitFor(`id:sidebar-pinned >> ${row}`);
  const reopened = await open(entry, { platform: "macos", width: 1280, height: 920, network: "live" });
  await reopened.waitUntil(() => reopened.enabled("id:sidebar-new-thread"), { timeout: 15000 });
  await reopened.waitFor(`id:sidebar-pinned >> ${row}`);
  await reopened.waitFor(`${row} >> text:Sidebar synchronized title`);
  await reopened.rightClick(row);
  expect((reopened.menu() ?? []).map((item) => item.label)).toContain("Unpin thread");
  await reopened.closeMenu();
  unchangedConversation(app);
  expect(app.value("id:thread-search")).toBe("feature/sidebar-actions");
  await reopened.press(row);
  await choose(reopened, "Settle thread");
  await reopened.waitFor("id:thread-title >> text:Recovery QA");

  // Archiving takes the row out of the shelves and into a shelf of its own, in
  // both windows, and leaves the conversation on screen alone: it says where a
  // row shows, not what its last run did. The menu then offers the way back.
  // The row is settled, so this window's Settled shelf is opened to see it — and
  // the branch filter is typed here too, because a fresh window lists all 206
  // rows and the shelf at the bottom of the list is out of view until it is short.
  await reopened.type("id:thread-search", "feature/sidebar-actions");
  await reopened.press("id:sidebar-section-settled");
  await reopened.waitFor(row);
  await reopened.rightClick(row);
  await reopened.chooseMenuItem("Archive thread");
  await reopened.waitFor(row, { state: "gone" });
  await reopened.waitFor("id:sidebar-section-archived");
  await reopened.press("id:sidebar-section-archived");
  await reopened.waitFor(row);
  await app.waitFor("id:sidebar-section-archived");
  expect(app.shows("id:sidebar-section-archived >> text:1")).toBe(true);
  await reopened.rightClick(row);
  expect((reopened.menu() ?? []).map((item) => item.label)).toContain("Unarchive thread");
  if (screenshots) { await reopened.wait(150); await reopened.screenshot("shots/thread-context-04-archived.png"); }
  await reopened.closeMenu();
  unchangedConversation(app);
  await choose(reopened, "Unarchive thread");
  await reopened.waitFor("id:sidebar-section-settled");
  await reopened.waitFor(row);
  await app.waitFor("id:sidebar-section-archived", { state: "gone" });

  // Deleting asks first, in the window that asked: the other window keeps its row
  // until the answer, and loses it once there is one.
  await reopened.rightClick(row);
  await reopened.chooseMenuItem("Delete");
  await reopened.waitFor("id:delete-thread-dialog");
  expect(app.shows("id:delete-thread-dialog")).toBe(false);
  expect(app.shows(row)).toBe(true);
  if (screenshots) { await reopened.wait(150); await reopened.screenshot("shots/thread-context-05-delete.png"); }
  await reopened.press("id:delete-thread-cancel");
  await reopened.waitFor("id:delete-thread-dialog", { state: "gone" });
  expect(app.shows(row)).toBe(true);
  await reopened.rightClick(row);
  await reopened.chooseMenuItem("Delete");
  await reopened.waitFor("id:delete-thread-dialog");
  await reopened.press("id:delete-thread-delete");
  await reopened.waitFor("id:delete-thread-dialog", { state: "gone" });
  await reopened.waitFor(row, { state: "gone" });
  await app.waitFor(row, { state: "gone" });
  unchangedConversation(app);
  console.log("sidebar context acceptance: background target, native copy submenu, inline rename/Return/blur/Escape, no-op edits, pins, settle/unsettle, project filtering, two-window updates, reopen and settle-and-advance, archive and unarchive, and delete asked then answered passed");
}
