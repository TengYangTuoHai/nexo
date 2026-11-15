import type { open } from "nsh/test";

/** Start a local test session through the same device and project picker as the UI. */
export async function startLocalTestThread(app: Awaited<ReturnType<typeof open>>): Promise<void> {
  await app.press("id:sidebar-new-thread");
  await app.waitFor("id:sidebar-new-thread-environment-local", { timeout: 15000 });
  await app.press("id:sidebar-new-thread-environment-local");
  /* The agent step comes between the device and the project; these tests are
   * about what comes after it, so they take the first agent offered. */
  await app.waitFor("id:sidebar-new-thread-agent-pi", { timeout: 15000 });
  await app.press("id:sidebar-new-thread-agent-pi");
  await app.waitFor("label:Search projects to start a thread in");
  if (app.shows("id:sidebar-new-thread-dialog >> text:nexo-nsh")) {
    await app.press("id:sidebar-new-thread-dialog >> text:nexo-nsh");
  } else {
    await app.keyboard.press("enter");
  }
  await app.waitFor("id:sidebar-new-thread-dialog", { state: "gone", timeout: 15000 });
}
