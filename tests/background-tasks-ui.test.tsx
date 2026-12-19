import { expect, open, test } from "nsh/test";

/** The background-tasks control in the header: absent with no live work, a
 * counted badge when there is some, and a panel the press opens under it with
 * each job's status, log and action.
 *
 * Run with `nsh test background-tasks-ui.test.tsx --target macos --display 2`. */

test("background tasks sit in the header with a count badge and open a panel", async () => {
  const app = await open("./support/background-tasks-probe.tsx", { platform: "macos", width: 1000, height: 720 });
  await app.waitFor("id:probe");

  /* Nothing to show before a job exists. */
  expect(app.shows("id:background-jobs")).toBe(false);
  expect(app.shows("id:background-jobs-panel")).toBe(false);

  /* A running job brings the control in with its count; the panel stays closed
   * until the person presses it. */
  await app.press("id:probe-add-job");
  await app.waitFor("id:background-jobs");
  expect(app.shows("id:background-jobs-count")).toBe(true);
  expect(app.accessibility("id:background-jobs")?.label).toBe("Background tasks (1)");
  expect(app.shows("id:background-jobs-panel")).toBe(false);

  await app.press("id:background-jobs");
  await app.waitFor("id:background-jobs-panel");
  await app.waitFor("id:background-job-task-1");
  expect(app.texts().some((text) => text.includes("npm run dev"))).toBe(true);
  expect(app.texts().some((text) => text.includes("running") && text.includes("compiling"))).toBe(true);
  await app.wait(200);
  await app.screenshot("shots/background-tasks-1-panel.png");

  /* The status line opens the job's log under it. */
  await app.press("id:background-job-toggle-task-1");
  await app.waitFor("id:background-job-log-task-1");
  expect(app.texts().some((text) => text.includes("line one") && text.includes("line two"))).toBe(true);
  await app.wait(200);
  await app.screenshot("shots/background-tasks-2-log.png");

  /* A press outside closes the panel, and a second job updates the count. */
  await app.press("id:probe-add-job");
  await app.waitUntil(() => app.accessibility("id:background-jobs")?.label === "Background tasks (2)");
  expect(app.shows("id:background-jobs-panel")).toBe(false);

  /* Pressing the badge again shows both live jobs. */
  await app.press("id:background-jobs");
  await app.waitFor("id:background-jobs-panel");
  await app.waitFor("id:background-job-task-1");
  await app.waitFor("id:background-job-task-2");
  await app.screenshot("shots/background-tasks-3-two.png");

  /* Once the jobs settle the control and its panel go. */
  await app.press("id:probe-settle-jobs");
  await app.waitFor("id:background-jobs", { state: "gone" });
  expect(app.shows("id:background-jobs-panel")).toBe(false);
});
