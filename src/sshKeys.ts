/** The named SSH keys this device keeps.
 *
 * A machine used to carry its own copy of a private key, so a key that opens
 * several machines was pasted several times. Here a key is named once and
 * machines point at it by id; the key screen may see its type, fingerprint and
 * public line, never its private text — the native side keeps that
 * (`crates/nexo-core/src/ssh_keys.rs`).
 *
 * This module mirrors that list for the UI. It owns nothing of its own: every
 * add or delete goes to the native side first, and the list it returns is what
 * the screens draw.
 */

import { RemoteEnvironments } from "nexo/native";
import { signal } from "nsh";

/** One saved key, as the key screen draws it. */
export type SshKey = {
  id: string;
  name: string;
  /** `ED25519`, `ECDSA P-256`, `RSA` … */
  type: string;
  /** `SHA256:…` of the public half. */
  fingerprint: string;
  /** The `authorized_keys` line. */
  publicKey: string;
  addedAtMs: number;
};

type KeyAnswer = {
  ok?: boolean;
  code?: string;
  message?: string;
  id?: string;
  keys?: unknown[];
};

const native = new RemoteEnvironments();

const keys = signal<SshKey[]>([]);
const busy = signal<string | null>(null);
const error = signal<string | null>(null);

function parse(text: string): KeyAnswer {
  try {
    return JSON.parse(text) as KeyAnswer;
  } catch {
    return { ok: false, code: "BAD_ANSWER", message: text };
  }
}

function keyOf(row: unknown): SshKey | null {
  if (typeof row !== "object" || row === null) return null;
  const entry = row as Record<string, unknown>;
  if (typeof entry.id !== "string" || entry.id === "") return null;
  const text = (field: string) => (typeof entry[field] === "string" ? (entry[field] as string) : "");
  return {
    id: entry.id,
    name: text("name"),
    type: text("type"),
    fingerprint: text("fingerprint"),
    publicKey: text("publicKey"),
    addedAtMs: typeof entry.addedAtMs === "number" ? entry.addedAtMs : 0,
  };
}

/** The saved keys, as the key screen lists them. */
export function sshKeys(): SshKey[] {
  return keys();
}

/** One key by id, or `null` when it is not saved. */
export function sshKey(id: string | null | undefined): SshKey | null {
  if (id === null || id === undefined || id === "") return null;
  return keys().find((key) => key.id === id) ?? null;
}

/** What a machine's key row says: the key's name, or that it is gone. */
export function sshKeyName(id: string | null | undefined): string {
  if (id === null || id === undefined || id === "") return "";
  return sshKey(id)?.name ?? "Missing key";
}

/** Whether an add or delete is in flight, so a button cannot be pressed twice. */
export function keysBusy(): string | null {
  return busy();
}

/** The native refusal, kept until the next attempt. */
export function keysError(): string | null {
  return error();
}

/** The refusal was read, or the draft that caused it is being edited away. */
export function clearKeysError(): void {
  error.set(null);
}

function apply(answer: KeyAnswer, fallback: string): boolean {
  if (!answer.ok) {
    error.set(answer.message ?? fallback);
    return false;
  }
  const rows = (answer.keys ?? [])
    .map(keyOf)
    .filter((key): key is SshKey => key !== null);
  keys.set(rows);
  return true;
}

/** Re-reads the saved keys. Cheap: one small file, and only the add form's
 * refusal is cleared when the screen is opened again. */
export function refreshKeys(): void {
  apply(parse(native.keys()), "Could not read the keys on this device.");
}

/** Saves one key and returns its id, so the screen that added it can select it;
 * `null` when the key was refused, with the reason in [`keysError`]. */
export function saveKey(draft: { name: string; privateKey: string; passphrase: string }): string | null {
  if (busy() !== null) return null;
  busy.set(draft.name.trim() === "" ? "key" : draft.name.trim());
  error.set(null);
  const answer = parse(native.addKey(JSON.stringify(draft)));
  busy.set(null);
  if (!apply(answer, "That key could not be saved.")) return null;
  return typeof answer.id === "string" && answer.id !== "" ? answer.id : null;
}

/** Renames one key. An empty name keeps the one the key already had. */
export function renameKey(id: string, name: string): boolean {
  if (busy() !== null || name.trim() === "") return false;
  const answer = parse(native.renameKey(id, name.trim()));
  return apply(answer, "That key could not be renamed.");
}

/** Forgets one key. Refused while a machine signs in with it, which is the
 * native side's rule; the reason lands in [`keysError`]. */
export function deleteKey(id: string): boolean {
  if (busy() !== null) return false;
  busy.set(id);
  error.set(null);
  const answer = parse(native.removeKey(id));
  busy.set(null);
  return apply(answer, "That key could not be removed.");
}
