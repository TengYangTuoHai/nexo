/** Focused UI test + light/dark visual check for SubagentCard and SubagentDock. */
import { expect, open, test } from "nsh/test";

for (const appearance of ["light", "dark"] as const) {
  test(`subagent card and running dock render and interact cleanly in ${appearance}`, async () => {
    const app = await open("./support/subagent-probe.tsx", {
      platform: "macos",
      width: 780,
      height: 740,
      colorScheme: appearance,
    });
    await app.waitFor("id:probe");

    // Dock capsule shows the running subagent count and latest activity preview.
    await app.waitFor("id:subagent-dock");
    await app.waitFor("id:subagent-dock-header");
    await app.waitUntil(
      () => app.texts().some((text) => text.includes("1 subagent working"))
        && app.texts().some((text) => text.includes("Codebase Researcher")),
      { timeout: 10000 },
    );
    expect(app.shows("id:subagent-dock-list")).toBe(false);

    // Open the process group and expand both the running and completed subagent cards.
    await app.press("id:process-group-process:m-1:0");
    await app.waitFor("id:tool-row-sub-running");
    await app.waitFor("id:tool-row-sub-done");
    await app.press("id:tool-row-sub-running");
    await app.waitFor("id:tool-card-sub-running");
    await app.waitFor("id:tool-subagent-role-sub-running");
    await app.waitFor("id:tool-subagent-calls-sub-running");
    await app.waitFor("id:tool-row-sub-running:grep");
    await app.waitFor("id:tool-row-sub-running:read");

    // Expand a nested tool call inside the running subagent card.
    await app.press("id:tool-row-sub-running:grep");
    await app.waitFor("id:tool-card-sub-running:grep");
    await app.waitUntil(
      () => app.texts().some((text) => text.includes("subagent_status_changed")),
      { timeout: 10000 },
    );
    await app.wait(300);
    await app.screenshot(`shots/subagent-${appearance}-card-and-capsule.png`);

    // Collapse the running card and open the completed card to inspect steps + output.
    await app.press("id:tool-row-sub-running");
    await app.press("id:tool-row-sub-done");
    await app.waitFor("id:tool-card-sub-done");
    await app.waitFor("id:tool-subagent-sub-done");
    await app.waitFor("id:tool-subagent-output-sub-done");
    await app.wait(200);
    await app.screenshot(`shots/subagent-${appearance}-completed-card.png`);

    // Expand the SubagentDock panel and inspect the running entry inline.
    await app.press("id:subagent-dock-header");
    await app.waitFor("id:subagent-dock-list");
    await app.waitFor("id:subagent-dock-row-sub-running");
    await app.waitFor("id:subagent-dock-row-sub-done");
    await app.press("id:subagent-dock-toggle-sub-running");
    await app.waitFor("id:subagent-dock-detail-sub-running");
    await app.wait(300);
    await app.screenshot(`shots/subagent-${appearance}-dock-expanded.png`);

    // Pressing "Show in conversation" closes the dock and emits the jump request.
    await app.press("id:subagent-dock-jump-sub-done");
    await app.waitFor("id:subagent-dock-list", { state: "gone" });
    await app.waitUntil(
      () => app.texts().includes("jump:sub-done"),
      { timeout: 10000 },
    );

    app.dispose();
  });
}
