import type { open } from "nsh/test";

/** Opens a thread on screen, through the same device and project picker a person
 * uses.
 *
 * A thread is created by its first prompt, so the picker leaves a draft and this
 * sends one. The prompt says "New thread" because that is what the header calls a
 * thread with no name yet: the daemon renames it from the first prompt, and a test
 * that looks for the default title must not find the prompt in its place. */
export async function startLocalTestThread(app: Awaited<ReturnType<typeof open>>): Promise<void> {
  await app.press("id:sidebar-new-thread");
  await app.waitFor("id:sidebar-new-thread-environment-local", { timeout: 15000 });
  await app.press("id:sidebar-new-thread-environment-local");
  await app.waitFor("label:Search projects to start a thread in", { timeout: 15000 });
  if (app.shows("id:sidebar-new-thread-dialog >> text:nexo-nsh")) {
    await app.press("id:sidebar-new-thread-dialog >> text:nexo-nsh");
  } else {
    await app.keyboard.press("enter");
  }
  await app.waitFor("id:sidebar-new-thread-dialog", { state: "gone", timeout: 15000 });
  await app.waitFor("id:composer-input", { timeout: 15000 });
  await app.type("id:composer-input", "New thread");
  await app.keyboard.press("enter");
  /* The prompt is delivered into a turn when its row reaches the transcript, which
   * is the moment the row this made is a thread with a session. */
  await app.waitFor("id:transcript >> text:New thread", { timeout: 60000 });
  /* The draft's control says "Choose model" until an agent names one; the thread's
   * session names the model it runs. */
  await app.waitUntil(() => !app.texts().includes("Choose model"), { timeout: 60000 });
  /* The prompt runs a real turn. A test wants a thread between turns, not one the
   * agent is still thinking about, so this waits the turn out: the stop control is
   * there while the run is, and gone once it ends. */
  await app.waitFor("id:composer-stop", { timeout: 60000 });
  await app.waitUntil(() => !app.shows("id:composer-stop"), { timeout: 120000 });
  await app.wait(600);
}
