/** Shared SSH Keys state, validation, clipboard copy timer, and actions for
 * the iOS and Android Keys pages. */

import { Clipboard, Picker, signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { t } from "nsh/i18n";
import {
  clearKeysError,
  deleteKey,
  keysBusy,
  renameKey,
  saveKey,
  sshKey,
} from "../../sshKeys";
import type { SshKey } from "../../sshKeys";
import { remoteEnvironmentList } from "../../environments";

export const selectedKeyId = signal<string | null>(null);
export const keyNameDraft = signal("");
export const publicKeyCopied = signal(false);

let copiedTimer: ReturnType<typeof setTimeout> | null = null;

export function clearCopiedTimer(): void {
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer);
    copiedTimer = null;
  }
}

export const keySource = signal<"paste" | "file">("paste");
export const newKeyName = signal("");
export const newKeyText = signal("");
export const newKeyPassphrase = signal("");
export const newKeyFileName = signal<string | null>(null);
export const newKeyFileError = signal<string | null>(null);
export const newKeyRevealed = signal(false);
export const newKeyPicking = signal(false);

export function openKeyDetail(id: string): void {
  const key = sshKey(id);
  selectedKeyId.set(id);
  keyNameDraft.set(key?.name ?? "");
  clearCopiedTimer();
  publicKeyCopied.set(false);
  clearKeysError();
}

export function beginNewKey(): void {
  keySource.set("paste");
  newKeyName.set("");
  newKeyText.set("");
  newKeyPassphrase.set("");
  newKeyFileName.set(null);
  newKeyFileError.set(null);
  newKeyRevealed.set(false);
  clearKeysError();
}

export function keySubtitle(key: SshKey): string {
  const print = key.fingerprint.length > 18 ? `${key.fingerprint.slice(0, 18)}…` : key.fingerprint;
  return [key.type, print].filter((part) => part !== "").join(" · ");
}

export function selectedKey(): SshKey | null {
  return sshKey(selectedKeyId());
}

export function selectedKeyUsedBy(): string[] {
  const id = selectedKeyId();
  if (id === null) return [];
  return remoteEnvironmentList()
    .filter((row) => row.keyId === id)
    .map((row) => row.name || row.target);
}

export function rememberSelectedKeyName(): void {
  const id = selectedKeyId();
  if (id !== null) renameKey(id, keyNameDraft());
}

export function copySelectedPublicKey(onCopied?: () => void): void {
  const publicKey = selectedKey()?.publicKey ?? "";
  if (publicKey === "") return;
  void Clipboard.writeText(publicKey).then((result) => {
    if (result === "failed") return;
    onCopied?.();
    clearCopiedTimer();
    publicKeyCopied.set(true);
    copiedTimer = setTimeout(() => {
      copiedTimer = null;
      publicKeyCopied.set(false);
    }, 1800);
  });
}

export async function removeSelectedKey(onRemoved: () => void): Promise<void> {
  const id = selectedKeyId();
  if (id === null) return;
  const confirm = await AlertDialog.show({
    title: t("mobile.keys.removeKeyTitle"),
    description: t("mobile.keys.removeKeyBody"),
    actions: [
      { label: t("common.cancel"), role: "cancel", id: "cancel" },
      { label: t("mobile.keys.removeKey"), role: "destructive", id: "remove" },
    ],
  });
  if (confirm.action !== "remove") return;
  if (deleteKey(id)) onRemoved();
}

export function canSaveNewKey(): boolean {
  return newKeyText().trim() !== "" && keysBusy() === null;
}

export async function chooseNewKeyFile(): Promise<void> {
  newKeyPicking.set(true);
  newKeyFileError.set(null);
  try {
    const picked = await Picker.pickFiles({ multiple: false });
    const file = picked[0]?.file;
    if (file === undefined) return;
    if (file === null) {
      newKeyFileError.set(t("mobile.keys.fileTooLarge", { name: picked[0].name }));
      return;
    }
    const text = await file.text();
    newKeyText.set(text);
    newKeyFileName.set(file.name);
    if (newKeyName().trim() === "") newKeyName.set(file.name);
  } catch (failure: unknown) {
    newKeyFileError.set(failure instanceof Error ? failure.message : String(failure));
  } finally {
    newKeyPicking.set(false);
  }
}

export function saveNewKey(onSaved: (id: string) => void, onSuccess?: () => void): void {
  const id = saveKey({
    name: newKeyName(),
    privateKey: newKeyText(),
    passphrase: newKeyPassphrase(),
  });
  if (id !== null) {
    onSuccess?.();
    onSaved(id);
  }
}
