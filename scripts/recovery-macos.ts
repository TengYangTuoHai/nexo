/** Native acceptance body, invoked only by scripts/test-recovery-macos.py. */
import { open } from "nsh/test";

export async function verifyRecovery(entry: string): Promise<void> {
  console.log("native: opening first window");
  const first = await open(entry, { platform: "macos", width: 1280, height: 820, network: "live" });
  console.log("native: opened first window");
  await first.screenshot("shots/daemon-r3-00-connecting.png");
  await first.waitFor("text:Latest message 450", { timeout: 15000 });
  console.log("native: initial page arrived");
  await first.screenshot("shots/daemon-r3-01-latest.png");

  await first.press("text:Completed in");
  for (let attempt = 0; attempt < 16 && !first.shows("text:History message 001"); attempt += 1) {
    const history = first.texts().filter((text) => /^History message \d+$/.test(text));
    if (history.length <= 2) await first.press("text:Completed in");
    await first.scroll("id:transcript", -4000);
    await first.wait(200);
  }
  await first.waitFor("text:History message 001", { timeout: 15000 });
  await first.scroll("id:thread-sidebar", 16000);
  await first.waitFor("text:Older thread 204", { timeout: 15000 });
  await first.type("id:thread-search", "Recovery QA");
  await first.screenshot("shots/daemon-r3-02-older.png");

  const second = await open(entry, { platform: "macos", width: 1280, height: 820, network: "live" });
  await second.waitFor("text:Recovery QA", { timeout: 15000 });
  await first.rightClick("id:thread-title");
  await first.chooseMenuItem("Rename thread");
  await first.type("id:rename-input", " / Both windows");
  await first.submit("id:rename-input");
  await second.waitFor("text:Recovery QA / Both windows");
  await second.screenshot("shots/daemon-r3-03-synchronized.png");

  // The isolated fault driver kills the daemon when this screenshot lands.
  await first.screenshot("shots/daemon-r3-04-crash-daemon.png");
  await first.wait(5000);
  await second.rightClick("id:thread-title");
  await second.chooseMenuItem("Rename thread");
  await second.type("id:rename-input", " / Recovered");
  await second.submit("id:rename-input");
  await first.waitFor("text:Recovery QA / Both windows / Recovered");
  await second.screenshot("shots/daemon-r3-05-recovered.png");

  await second.type("id:composer-input", "Check Pi recovery");
  await second.submit("id:composer-input");
  await second.waitFor("id:runtime-dialog", { timeout: 15000 });
  // A fake Pi is waiting for a dialog answer. The driver kills that exact PID.
  await second.screenshot("shots/daemon-r3-06-crash-pi.png");
  await second.waitFor("id:runtime-dialog", { state: "gone", timeout: 15000 });
  await second.waitFor("id:composer-stop", { state: "gone" });
  await second.screenshot("shots/daemon-r3-07-pi-interrupted.png");
  await second.type("id:composer-input", "Resume after Pi crash");
  await second.submit("id:composer-input");
  await second.waitFor("text:hello", { timeout: 15000 });
  await second.waitFor("id:composer-stop", { state: "gone" });
  await second.screenshot("shots/daemon-r3-08-resumed.png");
  await second.press("id:sidebar-settings");
  await second.waitFor("id:settings-dialog");
  await second.screenshot("shots/daemon-r3-09-settings.png");
  await second.press("id:sidebar-settings");
  await second.waitFor("id:settings-dialog", { state: "gone" });
  await second.press("id:header-project");
  await second.waitFor("text:What should we build in Recovery workspace?", { timeout: 15000 });
  await second.type("id:composer-input", "New thread belongs to selected project");
  await second.submit("id:composer-input");
  await second.waitFor("text:hello", { timeout: 15000 });
  await second.waitFor("id:composer-stop", { state: "gone" });
  await second.screenshot("shots/daemon-r3-10-new-thread.png");
}
