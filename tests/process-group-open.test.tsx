/** A step-process body opens at its end: the newest step is what a chain is
 * read from, whether it is still running or finished. Headless, so the
 * position is checked without a screenshot. Run with
 * `./scripts/test.sh tests/process-group-open.test.tsx`. */
import { expect, open, test } from "nsh/test";

/** How far short of the box's end the last line may rest: the body's own gap
 * and the list's rounding, not a gap a reader sees. */
const END_SLACK = 12;

for (const [id, running] of [["run", true], ["done", false]] as const) {
  test(`a ${running ? "running" : "finished"} chain opens at its end`, async () => {
    const app = await open("./support/process-group-scroll-probe.tsx", { platform: "macos", width: 720, height: 640 });
    await app.waitFor("id:probe");
    expect(app.shows(`id:process-body-${id}`)).toBe(false);

    await app.press(`id:process-group-${id}`);
    await app.waitFor(`id:process-body-${id}`);

    const body = app.layout(`id:process-body-${id}`);
    const first = app.layout(`id:think-row-${id}-t0`);
    const last = app.layout(`id:think-row-${id}-t23`);
    if (body === null || first === null || last === null) throw new Error("the opened body is not laid out");

    // The newest step shows: the first step begins above the box, the last ends with it.
    expect(first.clipped).toBe(true);
    expect(first.y).toBeLessThan(body.y);
    expect(Math.abs(body.y + body.height - (last.y + last.height))).toBeLessThanOrEqual(END_SLACK);
  });
}
