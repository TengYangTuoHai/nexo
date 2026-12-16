import type { open } from "nsh/test";

type TestApp = Awaited<ReturnType<typeof open>>;

/** Opens a draft in the current project: the same device and project picker a
 * person uses, stopped before the prompt that would create the thread.
 *
 * A thread is created by its first prompt, so what the picker leaves behind is a
 * composer with no row — the state a test of that composer's choices needs. */
export async function openLocalDraft(app: TestApp): Promise<void> {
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
}

/** Opens a thread on screen, through the same device and project picker a person
 * uses.
 *
 * A thread is created by its first prompt, so the picker leaves a draft and this
 * sends one. The prompt says "New thread" because that is what the header calls a
 * thread with no name yet: the daemon renames it from the first prompt, and a test
 * that looks for the default title must not find the prompt in its place. */
export async function startLocalTestThread(app: TestApp, submit: "enter" | "button" = "enter"): Promise<void> {
  await openLocalDraft(app);
  /* Paste takes the field's focus; `type` only sets its value, so Return would
   * go to whatever the project picker left focused. */
  await app.paste("id:composer-input", { text: "New thread" });
  await app.waitUntil(() => app.value("id:composer-input") === "New thread", { timeout: 15000 });
  if (submit === "button") await app.press("id:composer-send");
  else await app.submit("id:composer-input");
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

/** Points a draft at the DeepSeek Harness agent through the model picker, closes
 * the picker, and returns to the composer with its model chosen. */
export async function pointDraftAtDsh(app: TestApp): Promise<void> {
  await app.press("id:model-control");
  await app.waitFor("id:model-picker");
  await app.press("id:model-source-dsh");
  await app.waitFor("text:Fixture Model", { timeout: 30000 });
  await app.keyboard.press("enter");
  await app.wait(700);
  if (app.shows("id:model-picker")) await app.keyboard.press("escape");
  await app.waitFor("id:model-picker", { state: "gone", timeout: 15000 });
}

/** Opens the draft's conversation picker and chooses a fresh conversation. */
export async function chooseFreshHarnessSession(app: TestApp): Promise<void> {
  await app.press("label:Start on");
  await app.waitFor("id:draft-session-dialog");
  await app.waitFor("id:draft-session-fresh", { timeout: 60000 });
  await app.press("id:draft-session-fresh");
  await app.waitFor("id:draft-session-dialog", { state: "gone", timeout: 15000 });
}
