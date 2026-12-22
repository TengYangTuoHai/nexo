/** Retry, plan, todo and goal notices draw as quiet lines in the flow. */
import { expect, open, test } from "nsh/test";

for (const appearance of ["light", "dark"] as const) {
  test(`daemon notices draw in the ${appearance} appearance`, async () => {
    const app = await open("./support/notices-probe.tsx", {
      platform: "macos",
      width: 720,
      height: 480,
      colorScheme: appearance,
    });
    await app.waitFor("id:probe");
    await app.waitFor("id:system-notice-retry");
    await app.waitFor("id:system-notice-plan");
    await app.waitFor("id:system-notice-goal");
    await app.waitUntil(
      () => app.texts().some((text) => text.includes("Retrying model request (attempt 2/5)")),
      { timeout: 10000 },
    );
    expect(app.texts().some((text) => text.includes("Goal: Ship the DSH event coverage"))).toBe(true);
    await app.wait(300);
    await app.screenshot(`shots/notices-${appearance}.png`);
    app.dispose();
  });
}
