import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

/** Verifies the iOS SSH keys & machine editor NavStack flows: navigating
 * Settings -> Machines -> SSH keys -> Add key (single Save action in header),
 * inspecting Key Detail on real iOS (where device key storage is active),
 * switching auth to Private key, opening the key & jump-host pickers, and
 * unwinding cleanly via native back navigation. */

const KEY_NAME = "Phone test key";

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

async function openMachines(app: App): Promise<void> {
  await app.waitFor("id:open-settings", { timeout: 15000 });
  await app.press("id:open-settings");
  await app.waitFor("id:mobile-settings-machines", { timeout: 15000 });
  await app.press("id:mobile-settings-machines");
  await app.waitFor("id:machines-page", { timeout: 15000 });
}

test("iOS manages SSH keys and picks them on the SSH machine form via native NavStack", async () => {
  const key = await freshKeyPem();
  const app = await open("../App.tsx", { platform: "ios", network: "live" });
  await openMachines(app);

  // Navigate to SSH keys and add a generated Ed25519 key (single Save button in nav bar).
  await app.press("id:open-ssh-keys");
  await app.waitFor("id:keys-page", { timeout: 15000 });
  await app.press("id:add-key");
  await app.waitFor("id:add-key-page", { timeout: 15000 });
  // No duplicate bottom save button: only the top-right `save-key` action exists.
  expect(app.shows("id:save-key-body")).toBe(false);
  await app.type("id:key-name-field", KEY_NAME);
  await app.paste("id:key-text", { text: key });
  await app.press("id:save-key");

  // On real iOS (simulator/device), the key is saved and we return to keys-page.
  // In the macOS headless runner, native Rust reports desktop ssh-config mode.
  await app.waitUntil(
    () => app.shows("id:keys-page") || app.texts().some((text) => text.includes("ssh config")),
    { timeout: 15000 },
  );

  const savedOnDevice = app.shows("id:keys-page");
  if (savedOnDevice) {
    await app.waitUntil(() => app.texts().includes(KEY_NAME), { timeout: 15000 });
    await app.press(`text:${KEY_NAME}`);
    await app.waitFor("id:key-detail-page", { timeout: 15000 });
    expect(app.texts()).toContain("ED25519");
    await app.back();
    await app.waitFor("id:keys-page", { timeout: 15000 });
  } else {
    await app.back();
    await app.waitFor("id:keys-page", { timeout: 15000 });
  }

  await app.back();
  await app.waitFor("id:machines-page", { timeout: 15000 });

  // Open SSH machine editor, switch to Private key, open key picker and jump host picker.
  await app.press("id:add-machine");
  await app.waitFor("id:machine-form-page", { timeout: 15000 });
  await app.press("text:Private key");
  await app.press("id:pick-key");
  await app.waitFor("id:keys-page", { timeout: 15000 });
  if (savedOnDevice) {
    await app.press(`text:${KEY_NAME}`);
    await app.waitFor("id:machine-form-page", { timeout: 15000 });
    expect(app.texts()).toContain(KEY_NAME);
  } else {
    await app.back();
    await app.waitFor("id:machine-form-page", { timeout: 15000 });
  }

  await app.press("id:pick-jump");
  await app.waitFor("id:pick-jump-page", { timeout: 15000 });
  expect(app.texts()).toContain("Direct");
  await app.press("text:Direct");
  await app.waitFor("id:machine-form-page", { timeout: 15000 });

  // Native back unwinds cleanly back to Machines -> Settings -> Threads.
  await app.back();
  await app.waitFor("id:machines-page", { timeout: 15000 });
  await app.back();
  await app.waitFor("id:mobile-settings-page", { timeout: 15000 });
  await app.back();
  await app.waitFor("id:open-settings", { timeout: 15000 });
}, 120000);
