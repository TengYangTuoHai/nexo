import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

/** The phone app against a machine: the loopback SSH server in `tests/support/ssh-server.py`
 * stands in for one, and the daemon behind it serves the sidebar fixture's rows. */

/** The machine this walk saves, as the row names it. */
const MACHINE = ["me", "127.0.0.1:2222"].join("@");

async function startEmpty(app: App) {
  await app.wait(800);
  if (app.texts().includes("Connect a machine")) return;
  // A machine saved by an earlier run: forget it so the walk starts from the
  // state a new phone is in.
  await app.press("text:Machines (1)");
  await app.waitFor("text:Done");
  await app.press(`text:${MACHINE}`);
  await app.waitFor("text:Remove machine", { timeout: 15000 });
  await app.press("text:Remove machine");
  await app.waitFor("text:Done");
  await app.press("text:Done");
  await app.wait(400);
}

test("a phone adds a machine over SSH and reads its threads", async () => {
  const app = await open("../App.tsx", { platform: "ios", network: "live" });
  await app.waitFor("id:thread-search", { timeout: 15000 });
  await startEmpty(app);
  expect(app.texts()).toContain("Connect a machine");
  await app.screenshot("shots/m1-threads.png");

  await app.press("text:Add a machine");
  await app.waitFor("id:add-machine", { timeout: 15000 });
  await app.screenshot("shots/m2-machines-empty.png");
  await app.press("id:add-machine");
  await app.waitFor("id:environment-host", { timeout: 15000 });
  await app.type("id:environment-host", "127.0.0.1");
  await app.type("id:environment-user", "me");
  await app.clear("id:environment-port");
  await app.type("id:environment-port", "2222");
  await app.type("id:environment-password", "nexo");
  await app.screenshot("shots/m3-machine-form.png");

  await app.press("id:save-machine");
  await app.waitUntil(() => app.texts().includes("Connected"), { timeout: 40000 });
  await app.screenshot("shots/m4-machine-connected.png");

  await app.press("text:Done");
  await app.waitUntil(() => app.texts().includes("Plan the sidebar hover"), { timeout: 30000 });
  await app.wait(600);
  await app.screenshot("shots/m5-thread-list.png");

  await app.press("text:Plan the sidebar hover");
  await app.wait(1200);
  await app.screenshot("shots/m6-thread.png");
}, 120000);
