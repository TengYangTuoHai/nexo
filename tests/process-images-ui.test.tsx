/** Pictures a tool read in a process chain are drawn under the chain, outside
 * its disclosure, and open the transcript's lightbox. */
import { expect, open, test } from "nsh/test";

for (const appearance of ["light", "dark"] as const) {
  test(`a chain's read images draw under the chain in the ${appearance} appearance`, async () => {
    const app = await open("./support/process-images-probe.tsx", {
      platform: "macos",
      width: 720,
      height: 560,
      colorScheme: appearance,
    });
    await app.waitFor("id:probe");
    await app.waitFor("id:process-images-probe-multi");
    await app.waitFor("id:process-images-probe-single");
    /* The images stand outside the group's body, so a closed group still shows them. */
    expect(app.shows("id:process-body-probe-multi")).toBe(false);
    await app.waitFor("id:process-probe-multi-read-image-0");
    await app.waitUntil(() => app.shows("id:process-probe-single-read-image-0"), { timeout: 10000 });
    await app.wait(500);
    await app.screenshot(`shots/process-images-${appearance}.png`);
    app.dispose();
  });
}

test("a read image opens the same lightbox as any transcript image", async () => {
  const app = await open("./support/process-images-probe.tsx", {
    platform: "macos",
    width: 720,
    height: 560,
    colorScheme: "light",
  });
  await app.waitFor("id:process-images-probe-multi");
  await app.waitFor("id:process-probe-multi-read-image-0");
  await app.wait(500);
  await app.press("id:process-probe-multi-read-image-0");
  await app.waitFor("id:image-lightbox", { timeout: 15000 });
  expect(app.shows("id:image-lightbox")).toBe(true);
  await app.screenshot("shots/process-images-lightbox.png");
  await app.press("id:image-lightbox-close");
  await app.waitFor("id:image-lightbox", { state: "gone", timeout: 15000 });
  app.dispose();
});
