/** The usage dashboard's chart states, rendered from a deterministic fixture
 * without a daemon so the heatmap and every series are populated. */
import { expect, open, test } from "nsh/test";
for (const appearance of ["light", "dark"] as const) {
  test("the usage report draws its charts in " + appearance, async () => {
    const app = await open("./support/usage-probe.tsx", {
      platform: "macos",
      width: 1120,
      height: 1040,
      colorScheme: appearance,
    });
    await app.waitFor("id:usage-report", { timeout: 30000 });
    expect(app.shows("id:usage-total-value")).toBe(true);
    expect(app.shows("id:usage-pie")).toBe(true);
    expect(app.shows("id:usage-heatmap")).toBe(true);
    expect(app.shows("id:usage-trend-card")).toBe(true);
    expect(app.shows("id:usage-agents-card")).toBe(true);
    expect(app.shows("id:usage-models-card")).toBe(true);
    expect(app.shows("id:usage-projects-card")).toBe(true);
    expect((app.accessibility("id:usage-token-plot")?.label ?? "").includes("Token mix")).toBe(true);
    expect((app.accessibility("id:usage-heatmap-plot")?.label ?? "").includes("Daily activity")).toBe(true);
    expect((app.accessibility("id:usage-trend-plot")?.label ?? "").includes("Daily tokens by agent")).toBe(true);
    await app.wait(600);
    await app.screenshot("shots/usage-report-" + appearance + ".png");

    await app.hover("id:usage-heatmap-plot");
    await app.wait(250);
    await app.screenshot("shots/usage-report-" + appearance + "-heat-hover.png");
    await app.hover("id:usage-trend-plot");
    await app.wait(250);
    await app.screenshot("shots/usage-report-" + appearance + "-trend-hover.png");

    const readText = (selector: string) => app.texts(selector).join(" ");
    const total90d = readText("id:usage-total-value");
    const legend90d = readText("id:usage-token-legend-input");
    const model90d = readText("id:usage-model-row-0");
    const project90d = readText("id:usage-project-row-0");
    await app.press("id:usage-probe-period-7d");
    await app.wait(250);
    expect(app.viewStyle("id:usage-probe-period-7d")?.backgroundColor).toBeTruthy();
    expect(app.viewStyle("id:usage-probe-period-90d")?.backgroundColor).toBeFalsy();
    expect(readText("id:usage-total-value")).not.toBe(total90d);
    expect(readText("id:usage-token-legend-input")).not.toBe(legend90d);
    expect(readText("id:usage-model-row-0")).not.toBe(model90d);
    expect(readText("id:usage-project-row-0")).not.toBe(project90d);
    await app.press("id:usage-probe-period-1y");
    await app.wait(250);

    await app.scroll("id:usage-probe-scroll", 760);
    await app.wait(350);
    await app.screenshot("shots/usage-report-" + appearance + "-bottom.png");
  }, 60000);
}

test("switching periods updates token mix legend, agents, models and projects", async () => {
  const app = await open("./support/usage-probe.tsx", {
    platform: "macos",
    width: 1120,
    height: 1040,
    colorScheme: "light",
  });
  await app.waitFor("id:usage-report", { timeout: 30000 });
  const readText = (selector: string) => app.texts(selector).join(" ");
  const total90d = readText("id:usage-total-value");
  const legend90d = readText("id:usage-token-legend-input");
  const agent90d = readText("id:usage-agent-row-codex");
  const model90d = readText("id:usage-model-row-0");
  const project90d = readText("id:usage-project-row-0");

  await app.press("id:usage-probe-period-7d");
  await app.wait(250);
  expect(readText("id:usage-total-value")).not.toBe(total90d);
  expect(readText("id:usage-token-legend-input")).not.toBe(legend90d);
  expect(readText("id:usage-agent-row-codex")).not.toBe(agent90d);
  expect(readText("id:usage-model-row-0")).not.toBe(model90d);
  expect(readText("id:usage-project-row-0")).not.toBe(project90d);
}, 60000);

test("the usage report stacks its cards in a narrow window", async () => {
  const app = await open("./support/usage-probe.tsx", {
    platform: "macos",
    width: 520,
    height: 900,
    colorScheme: "light",
  });
  await app.waitFor("id:usage-report", { timeout: 30000 });
  const overview = app.layout("id:usage-overview");
  const mix = app.layout("id:usage-token-mix");
  if (overview === null || mix === null) throw new Error("the first two cards are not laid out");
  expect(mix.y).toBeGreaterThanOrEqual(overview.y + overview.height - 1);
  expect(Math.abs(mix.x - overview.x)).toBeLessThanOrEqual(1);
  await app.wait(300);
  await app.screenshot("shots/usage-report-narrow-light.png");
}, 60000);

test("the usage report remains readable with reduced motion", async () => {
  const app = await open("./support/usage-probe.tsx", {
    platform: "macos",
    width: 1120,
    height: 1040,
    reducedMotion: true,
  });
  await app.waitFor("id:usage-report", { timeout: 30000 });
  await app.press("id:usage-probe-period-7d");
  await app.wait(150);
  expect(app.shows("id:usage-trend-card")).toBe(true);
  await app.press("id:usage-probe-period-1y");
  await app.wait(150);
  expect(app.shows("id:usage-trend-card")).toBe(true);
  await app.screenshot("shots/usage-report-reduced-motion.png");
}, 60000);

test("the sidebar opens Usage, a Pi turn becomes history, and the controls work", async () => {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 860,
    network: "live",
    colorScheme: "light",
  });
  await app.waitFor("id:composer-input");
  await app.wait(900);

  await app.press("id:sidebar-usage");
  await app.waitFor("id:usage-dialog", { timeout: 20000 });
  await app.waitFor("id:usage-empty", { timeout: 20000 });
  expect(app.shows("id:usage-report")).toBe(false);
  expect(app.texts()).toContain("No usage recorded yet");
  await app.screenshot("shots/usage-dialog-empty-light.png");
  await app.keyboard.press("escape");
  await app.waitFor("id:usage-dialog", { state: "gone" });

  await app.type("id:composer-input", "count my tokens");
  await app.keyboard.press("enter");
  await app.waitFor("id:transcript >> text:Scripted reply", { timeout: 60000 });
  await app.waitUntil(() => app.shows("id:composer-stop") === false, { timeout: 30000 });
  await app.wait(500);

  await app.press("id:sidebar-usage");
  await app.waitFor("id:usage-report", { timeout: 30000 });
  expect(app.shows("id:usage-pie")).toBe(true);
  expect(app.shows("id:usage-heatmap")).toBe(true);
  expect(app.shows("id:usage-trend-card")).toBe(true);
  expect(app.shows("id:usage-agents-card")).toBe(true);
  expect(app.texts()).toContain("110");
  await app.wait(500);
  await app.screenshot("shots/usage-dialog-filled-light.png");

  await app.press("id:usage-period-30d");
  await app.wait(200);
  expect(app.texts()).toContain("110");
  await app.press("id:usage-period-7d");
  await app.wait(200);
  expect(app.texts()).toContain("110");
  await app.press("id:usage-period-1y");
  await app.wait(200);
  expect(app.texts()).toContain("110");

  await app.press("id:usage-refresh");
  await app.wait(400);
  expect(app.shows("id:usage-report")).toBe(true);

  await app.press("id:usage-close");
  await app.waitFor("id:usage-dialog", { state: "gone" });
});
