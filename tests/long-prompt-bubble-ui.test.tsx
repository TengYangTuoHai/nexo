/** A tall user bubble must not let the next row draw over it: nsh's text view
 * wraps a long unbreakable token only against a definite width, so the bubble's
 * stack needs one for the row's height to reach the rows below. */
import { expect, open, test } from "nsh/test";

test("a wrapped user prompt keeps the next row below its bubble and actions", async () => {
  const app = await open("./support/long-prompt-bubble-probe.tsx", { platform: "macos", width: 1200, height: 800 });
  await app.waitFor("id:turn-bubble-long");
  await app.wait(400);

  const bubble = app.layout("id:turn-bubble-long");
  const actions = app.layout("id:turn-actions-long");
  const next = app.layout("id:next-row");
  expect(bubble).not.toBeNull();
  expect(actions).not.toBeNull();
  expect(next).not.toBeNull();

  const bubbleBottom = bubble!.y + bubble!.height;
  const actionsBottom = actions!.y + actions!.height;
  expect(actionsBottom).toBeGreaterThan(bubbleBottom);
  expect(next!.y).toBeGreaterThanOrEqual(actionsBottom);
  expect(next!.y).toBeGreaterThan(bubble!.y + bubble!.height);
  app.dispose();
});
