/** The todo panel is collapsed by default above the composer, shows a status
 * summary in its header, expands into the task list, and hides when empty. */
import { expect, open, test } from "nsh/test";

for (const appearance of ["light", "dark"] as const) {
  test(`the todo panel folds and expands above the composer in ${appearance}`, async () => {
    const app = await open("./support/todo-panel-probe.tsx", {
      platform: "macos",
      width: 720,
      height: 420,
      colorScheme: appearance,
    });
    await app.waitFor("id:probe");
    await app.waitFor("id:todo-panel");
    await app.waitFor("id:todo-panel-header");
    await app.waitUntil(
      () => app.texts().includes("To-dos") && app.texts().some((text) => text.includes("1 completed · 1 in progress · 2 pending")),
      { timeout: 10000 },
    );
    expect(app.shows("id:todo-item-0")).toBe(false);
    await app.wait(300);
    await app.screenshot(`shots/todo-panel-${appearance}-collapsed.png`);

    await app.press("id:todo-panel-header");
    await app.waitFor("id:todo-item-0");
    await app.waitUntil(
      () => app.texts().some((text) => text.includes("Read the parser"))
        && app.texts().some((text) => text.includes("Patch the fold")),
      { timeout: 10000 },
    );
    expect(app.shows("id:todo-item-3")).toBe(true);
    expect(app.shows("label:In progress")).toBe(true);
    await app.wait(300);
    await app.screenshot(`shots/todo-panel-${appearance}-expanded.png`);

    await app.press("id:todo-panel-header");
    await app.waitFor("id:todo-item-0", { state: "gone" });
    app.dispose();
  });
}
