import { expect, open, test } from "nsh/test";
import { openLocalDraft, pointDraftAtDsh } from "./support/test-new-thread";

/** A harness draft starts a new conversation by default; the removed "Start on"
 * control must not leave a redundant Start fresh button beside the workspace.
 *
 * Run with `scripts/test.sh tests/sessions-ui.test.tsx --target macos`. */
test("a harness draft has no Start fresh conversation control", async () => {
  for (const appearance of ["light", "dark"] as const) {
    const app = await open("../App.tsx", {
      platform: "macos",
      width: 1280,
      height: 820,
      network: "live",
      storage: { theme_appearance: appearance },
    });
    await app.waitFor("id:composer-input");
    await app.waitFor("id:sidebar-new-thread", { timeout: 90_000 });
    await openLocalDraft(app);
    await pointDraftAtDsh(app);
    await app.waitFor("id:permissions-control", { timeout: 30_000 });

    expect(app.shows("label:Start on")).toBe(false);
    expect(app.texts()).not.toContain("Start fresh");
    expect(app.shows("id:draft-session-dialog")).toBe(false);
    expect(app.shows("id:composer-context >> text:nexo-nsh")).toBe(false);
    expect(app.shows("id:composer-context >> label:Choose workspace")).toBe(true);
    await app.screenshot(`shots/sessions-removed-${appearance}.png`);
  }
}, 180_000);
