import { expect, open, test } from "nsh/test";

/** Choosing a project is not creating a thread.
 *
 * The picker ends at the project; the composer it opens is a draft, and the row is
 * written by the first prompt. The draft's model control is the other half: the agent
 * and the model it would run are chosen there, before any thread exists.
 *
 * Run with `nsh test draft-thread-ui.test.tsx --target macos --display 2`. */

test("a project opens a draft; the model picker chooses its agent before the row exists", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1280, height: 820, network: "live" });
  await app.waitUntil(() => app.enabled("id:sidebar-new-thread"), { timeout: 20000 });

  await app.press("id:sidebar-new-thread");
    await app.waitFor("id:sidebar-new-thread-environment-local", { timeout: 20000 });
    await app.press("id:sidebar-new-thread-environment-local");
  /* No agent step: the project is the last thing the picker asks. */
  await app.waitFor("label:Search projects to start a thread in", { timeout: 20000 });
  expect(app.shows("id:sidebar-new-thread-agent-pi")).toBe(false);
  await app.keyboard.press("enter");
  await app.waitFor("id:sidebar-new-thread-dialog", { state: "gone", timeout: 20000 });

  /* A draft: the composer is there, and no sidebar row was written — the header
   * names the thread it would become, and that is the only "New thread" on screen. */
  await app.waitFor("id:composer-input");
  expect(app.shows("id:model-control")).toBe(true);
  expect(app.texts()).toContain("Choose model");
  expect(app.count("text:New thread")).toBe(1);
  await app.screenshot("shots/draft-thread-composer.png");

  /* The control opens the picker without a thread, because the agent is one of the
   * things it chooses: the rows arrive from the daemon's threadless catalog. */
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("⌘")), { timeout: 40000 });
  /* A Pi draft has no composition to choose: the footer's work mode is the
   * harness's, and appears once a harness model is picked. */
  expect(app.shows("id:picker-agent-preset")).toBe(false);
  await app.screenshot("shots/draft-thread-model-picker.png");

  /* A pick is remembered as what the first prompt would run; nothing is written to
   * the daemon for it. */
  await app.press("text:⌘1");
  await app.waitUntil(() => !app.texts().includes("Choose model"), { timeout: 10000 });
  await app.waitUntil(() => (app.storage().session_preference ?? "").includes("provider"), { timeout: 10000 });
  expect(app.count("text:New thread")).toBe(1);

  await app.keyboard.press("escape");
  await app.waitFor("id:model-picker", { state: "gone" });
  await app.screenshot("shots/draft-thread-chosen.png");
});

test("typing in a new-thread draft shows it at the top of the sidebar", async () => {
  for (const appearance of ["light", "dark"] as const) {
    const app = await open("../App.tsx", {
      platform: "macos",
      width: 1280,
      height: 820,
      network: "live",
      storage: { theme_appearance: appearance },
    });
    await app.waitUntil(() => app.enabled("id:sidebar-new-thread"), { timeout: 20000 });
    await app.waitFor("id:composer-input");

    /* An empty new-thread composer writes no draft row in the sidebar. */
    expect(app.shows("id:sidebar-draft-row")).toBe(false);

    /* Typing a message pins the draft row at the top of the sidebar. */
    await app.type("id:composer-input", "帮我把");
    await app.waitFor("id:sidebar-draft-row");
    expect(app.shows("id:sidebar-draft-row >> text:帮我把")).toBe(true);
    await app.screenshot(`shots/sidebar-draft-${appearance}.png`);

    /* Clearing the message removes the draft row again. */
    await app.clear("id:composer-input");
    await app.waitFor("id:sidebar-draft-row", { state: "gone" });
  }
});
