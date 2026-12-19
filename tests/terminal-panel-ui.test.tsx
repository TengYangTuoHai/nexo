import { expect, open, test } from "nsh/test";

const wait = { timeout: 15000 };

test("the right panel runs and retains interactive terminals per thread", async () => {
  const fixture = await open("./support/terminal-panel-fixture.tsx", { platform: "macos", localeSettings: { languages: ["en-US"] }, width: 340, height: 180, network: "live" });
  try {
    await fixture.waitFor("text:Terminal fixtures ready", wait);
    const app = await open("../App.tsx", { platform: "macos", localeSettings: { languages: ["en-US"] }, width: 1280, height: 820, network: "live" });
    const first = "id:sidebar-panel >> text:Terminal QA A";
    const second = "id:sidebar-panel >> text:Terminal QA B";
    await app.waitFor(first, wait);
    await app.press(first);
    await app.keyboard.press("mod+j");
    await app.waitFor("id:terminal-empty-new", wait);
    await screenshot(app, "empty");

    await app.press("id:terminal-empty-new");
    await app.waitFor("id:terminal-screen-1", wait);
    await app.wait(600);
    await app.press("id:terminal-tab-1");
    for (const character of "echo nexoptyok") {
      await app.keyboard.press(character === " " ? "space" : character);
    }
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.texts().some((text) => text.trim() === "nexoptyok"), wait);
    await screenshot(app, "running");
    await app.drag("text:nexoptyok", { x: 42 });
    await app.chooseMenuItem("Add to chat");
    await app.waitFor("id:composer-terminal-contexts", wait);
    await screenshot(app, "context");
    await app.press("id:terminal-tab-1");

    await app.keyboard.press("mod+d");
    await app.waitFor("id:terminal-screen-2", wait);
    expect(app.shows("id:terminal-screen-1")).toBe(true);
    expect(app.shows("id:terminal-tab-2")).toBe(false);
    await screenshot(app, "side-by-side");
    await app.keyboard.press("mod+shift+d");
    await app.waitFor("id:terminal-screen-3", wait);
    expect(app.shows("id:terminal-screen-1")).toBe(true);
    await app.wait(350);
    await screenshot(app, "split");

    await app.keyboard.press("mod+n");
    await app.waitFor("id:terminal-screen-4", wait);
    expect(app.shows("id:terminal-tab-4")).toBe(true);
    expect(app.shows("id:terminal-screen-1")).toBe(false);
    await app.press("id:terminal-tab-1");
    await app.waitFor("id:terminal-screen-1", wait);

    await app.press(second);
    await app.waitFor("id:thread-terminal-panel", { ...wait, state: "gone" });
    expect(app.shows("id:composer-terminal-contexts")).toBe(false);
    await app.keyboard.press("mod+j");
    await app.waitFor("id:terminal-empty-new", wait);
    await app.press(first);
    await app.waitFor("id:terminal-screen-1", wait);
    await app.waitFor("id:composer-terminal-contexts", wait);
    await app.waitUntil(() => app.texts().some((text) => text.trim() === "nexoptyok"), wait);
    await app.keyboard.press("mod+j");
    await app.waitFor("id:thread-terminal-panel", { ...wait, state: "gone" });
    await app.keyboard.press("mod+j");
    await app.waitFor("id:terminal-close-pane-2", wait);
    await app.press("id:terminal-close-pane-2");
    await app.waitFor("id:terminal-close-confirm", wait);
    await screenshot(app, "close");
    await app.press("id:terminal-close-cancel");
    expect(app.shows("id:terminal-screen-2")).toBe(true);
    await app.press("id:terminal-close-pane-2");
    await app.press("id:terminal-close-confirm");
    await app.waitFor("id:terminal-screen-2", { ...wait, state: "gone" });
    expect(app.shows("id:terminal-screen-1")).toBe(true);
    await app.press("id:terminal-tab-1");
    await app.keyboard.press("mod+w");
    await app.waitFor("id:terminal-close-confirm", wait);
    await app.press("id:terminal-close-cancel");
    await app.type("id:composer-input", "Review this excerpt");
    await app.submit("id:composer-input");
    await app.waitFor("id:composer-terminal-contexts", { ...wait, state: "gone" });
    await fixture.press("id:check-terminal-context");
    await fixture.waitFor("text:Selected terminal output was sent", wait);
    await fixture.press("id:restart-terminal-daemon");
    await fixture.waitFor("text:Terminal fixtures restarted", wait);
    await app.waitFor("text:Process exited with code 129", wait);
    await app.waitUntil(() => app.texts().some((text) => text.trim() === "nexoptyok"), wait);
    await screenshot(app, "restored");
  } finally {
    await fixture.press("id:delete-terminal-fixtures");
    await fixture.waitFor("text:Terminal fixtures deleted", wait);
  }
}, 120_000);

async function screenshot(app: Awaited<ReturnType<typeof open>>, name: string) {
  try {
    await app.screenshot(`shots/terminal-panel-${name}.png`);
  } catch (error) {
    if (!String(error).includes("screenshot needs a real platform")) throw error;
  }
}
