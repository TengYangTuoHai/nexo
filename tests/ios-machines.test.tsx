import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

/** Keys and jump hosts, against two loopback SSH servers:
 *
 *   tests/support/ssh-server.py --home <seeded> --port 2222 --accept-any-key ...
 *   tests/support/ssh-server.py --home <seeded> --port 2223 ...
 *
 * The phone saves a key once, signs in to the machine on 2222 with it, and
 * reaches that machine through the one on 2223 as its jump host. The key is
 * generated here (WebCrypto, PKCS#8 PEM) because an iOS test cannot read the
 * checkout's files and a private key has no business in a test's source; the
 * target server accepts any key, so what is under test is the app's handling of
 * a saved key, not the key.
 */

const KEY_NAME = "Phone test key";
const TARGET = "Target";
const BASTION = "Bastion";

/** A private key for this run, as the PEM an export would carry: the header is
 * assembled from pieces so no tool mistakes the source for key material. */
async function freshKeyPem(): Promise<string> {
  type ExportableKey = Parameters<typeof crypto.subtle.exportKey>[1];
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as unknown as { privateKey: ExportableKey };
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const bytes = new Uint8Array(pkcs8);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const body = (btoa(binary).match(/.{1,64}/g) ?? []).join("\n");
  const begin = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
  const end = ["-----END", "PRIVATE", "KEY-----"].join(" ");
  return `${begin}\n${body}\n${end}\n`;
}

/** The thread list's machines button, whose count changes with the saved rows. */
function machinesButton(app: App): string | null {
  return app.texts().find((text) => text.startsWith("Machines (")) ?? null;
}

/** Opens the machines sheet, from the list's button or the empty state's. */
async function openMachinesSheet(app: App): Promise<void> {
  const button = machinesButton(app);
  if (button === null) await app.press("text:Add a machine");
  else await app.press(`text:${button}`);
  await app.waitFor("id:add-machine", { timeout: 15000 });
}

/** Removes every saved machine, dependents first: a jump host is refused while
 * another machine uses it, so a refused row is skipped until the machine after
 * it is gone. */
async function forgetEveryMachine(app: App): Promise<void> {
  for (let pass = 0; pass < 10; pass++) {
    if (app.texts().includes("No machines yet.")) return;
    let removed = false;
    for (let slot = 0; slot < 8 && !removed; slot++) {
      if (!app.shows(`id:machine-row-${slot}`)) break;
      await app.press(`id:machine-row-${slot}`);
      await app.waitFor("text:Remove machine", { timeout: 8000 });
      await app.press("text:Remove machine");
      await app.wait(500);
      if (!app.shows("text:Remove machine")) {
        removed = true;
        break;
      }
      // Refused: this one is another machine's jump host. Step out and try the
      // one after it.
      await app.press("id:sheet-back");
      await app.wait(300);
    }
    if (!removed) return;
  }
}

/** Forgets what a previous run left: its machines, then the key they signed in
 * with (which cannot be removed while one of them still names it). */
async function forgetPreviousRun(app: App): Promise<void> {
  await app.wait(900);
  await openMachinesSheet(app);
  await forgetEveryMachine(app);
  await app.press("text:SSH keys");
  await app.waitFor("text:Add a key", { timeout: 10000 });
  if (app.texts().includes(KEY_NAME)) {
    await app.press(`text:${KEY_NAME}`);
    await app.waitFor("text:Remove key", { timeout: 10000 });
    await app.press("text:Remove key");
    await app.press("text:Remove the key");
    await app.waitFor("text:Add a key", { timeout: 10000 });
  }
  await app.press("id:sheet-back");
  await app.waitFor("id:add-machine", { timeout: 10000 });
}

test("a phone keeps a key, signs in with it, and jumps through another machine", async () => {
  const key = await freshKeyPem();
  const app = await open("../App.tsx", { platform: "ios", network: "live" });
  await app.waitFor("id:thread-search", { timeout: 15000 });
  await forgetPreviousRun(app);

  // One key, saved once with a name.
  await app.press("text:SSH keys");
  await app.waitFor("text:Add a key", { timeout: 15000 });
  await app.press("text:Add a key");
  await app.waitFor("id:key-name-field", { timeout: 15000 });
  await app.type("id:key-name-field", KEY_NAME);
  await app.paste("id:key-text", { text: key });
  await app.screenshot("shots/m7-add-key.png");
  await app.press("id:save-key-body");
  await app.waitFor(`text:${KEY_NAME}`, { timeout: 15000 });
  await app.screenshot("shots/m8-keys.png");

  // Its detail shows what can be copied into authorized_keys.
  await app.press(`text:${KEY_NAME}`);
  await app.waitFor("text:Public half", { timeout: 15000 });
  expect(app.texts()).toContain("ED25519");
  await app.screenshot("shots/m9-key-detail.png");
  await app.press("id:sheet-back");
  await app.waitFor(`text:${KEY_NAME}`, { timeout: 15000 });
  await app.press("id:sheet-back");
  await app.waitFor("id:add-machine", { timeout: 15000 });

  // The machine this phone works on, signing in with that key.
  await app.press("id:add-machine");
  await app.waitFor("id:environment-host", { timeout: 15000 });
  await app.type("id:environment-name", TARGET);
  await app.type("id:environment-host", "127.0.0.1");
  await app.type("id:environment-user", "me");
  await app.clear("id:environment-port");
  await app.type("id:environment-port", "2222");
  await app.press("text:Private key");
  await app.press("id:pick-key");
  await app.waitFor(`text:${KEY_NAME}`, { timeout: 15000 });
  await app.press(`text:${KEY_NAME}`);
  await app.waitFor("text:Sign in", { timeout: 15000 });
  await app.screenshot("shots/m10-machine-with-key.png");
  await app.press("id:save-machine");
  await app.waitUntil(() => app.texts().includes("Connected"), { timeout: 45000 });

  // The bastion, saved as a machine of its own, then named as the target's jump
  // host: the target reconnects through it.
  await app.press("id:add-machine");
  await app.waitFor("id:environment-host", { timeout: 15000 });
  await app.type("id:environment-name", BASTION);
  await app.type("id:environment-host", "127.0.0.1");
  await app.type("id:environment-user", "me");
  await app.clear("id:environment-port");
  await app.type("id:environment-port", "2223");
  await app.type("id:environment-password", "nexo");
  await app.press("id:save-machine");
  await app.waitUntil(() => app.texts().filter((text) => text === "Connected").length >= 2, {
    timeout: 45000,
  });

  await app.press(`text:${TARGET}`);
  await app.waitFor("text:Remove machine", { timeout: 15000 });
  await app.press("id:pick-jump");
  await app.waitFor("text:Direct", { timeout: 15000 });
  await app.screenshot("shots/m11-jump-picker.png");
  await app.press(`text:${BASTION}`);
  await app.waitFor("text:Sign in", { timeout: 15000 });
  await app.press("id:save-machine");
  await app.waitUntil(() => app.texts().includes(`via ${BASTION}`), { timeout: 45000 });
  await app.waitUntil(() => app.texts().includes("Connected"), { timeout: 45000 });
  await app.screenshot("shots/m12-machine-through-jump.png");

  // Leave the phone as it was found.
  if (app.shows("id:sheet-back")) await app.press("id:sheet-back");
  await app.waitFor("id:add-machine", { timeout: 15000 });
  await forgetEveryMachine(app);
  await app.press("text:SSH keys");
  await app.waitFor(`text:${KEY_NAME}`, { timeout: 15000 });
  await app.press(`text:${KEY_NAME}`);
  await app.waitFor("text:Remove key", { timeout: 15000 });
  await app.press("text:Remove key");
  await app.press("text:Remove the key");
  await app.waitFor("text:Add a key", { timeout: 15000 });
  await app.press("id:sheet-back");
  await app.waitFor("id:add-machine", { timeout: 15000 });
  await app.press("text:Done");
}, 180000);
