/** A `run_code` program opens as its source, and the tools it dispatched hang
 * under the card as the same call rows a root tool has. */
import { expect, open, test } from "nsh/test";

for (const appearance of ["light", "dark"] as const) {
  test(`a program's code card nests the calls it ran in the ${appearance} appearance`, async () => {
    const app = await open("./support/code-calls-probe.tsx", {
      platform: "macos",
      width: 720,
      height: 720,
      colorScheme: appearance,
    });
    await app.waitFor("id:probe");
    await app.waitFor("id:tool-row-run-1");

    await app.press("id:tool-row-run-1");
    await app.waitFor("id:tool-card-run-1");
    await app.waitUntil(
      () => app.texts().some((text) => text.includes("const listing = await tools.bash")),
      { timeout: 10000 },
    );
    expect(app.shows("text:TypeScript")).toBe(true);

    await app.waitFor("id:tool-row-sub-bash");
    await app.waitFor("id:tool-row-sub-read");
    await app.press("id:tool-row-sub-bash");
    await app.waitFor("id:tool-card-sub-bash");
    await app.waitUntil(
      () => app.texts().some((text) => text.includes("README.md")),
      { timeout: 10000 },
    );
    await app.wait(400);
    await app.screenshot(`shots/code-calls-${appearance}.png`);
    app.dispose();
  });
}
