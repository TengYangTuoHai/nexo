/** The two appearances of an opened step-process body: both rest at their end,
 * whether the chain is running or done, and never scroll through their steps to
 * get there. Run with
 * `scripts/test.sh tests/process-group-open-ui.test.tsx --target macos`. */
import { expect, open, test } from "nsh/test";

test("an opened chain rests at its end in light and dark", async () => {
  for (const appearance of ["light", "dark"] as const) {
    for (const id of ["run", "done"] as const) {
      const app = await open("./support/process-group-scroll-probe.tsx", {
        platform: "macos",
        width: 720,
        height: 640,
        colorScheme: appearance,
      });
      await app.waitFor("id:probe");
      await app.press(`id:process-group-${id}`);
      await app.waitFor(`id:process-body-${id}`);

      const body = app.layout(`id:process-body-${id}`);
      const first = app.layout(`id:think-row-${id}-t0`);
      const last = app.layout(`id:think-row-${id}-t23`);
      if (body === null || first === null || last === null) throw new Error("the opened body is not laid out");
      expect(first.clipped).toBe(true);
      expect(first.y).toBeLessThan(body.y);
      expect(Math.abs(body.y + body.height - (last.y + last.height))).toBeLessThanOrEqual(12);

      await app.screenshot(`shots/process-group-open-${id}-${appearance}.png`);
      app.dispose();
    }
  }
});
