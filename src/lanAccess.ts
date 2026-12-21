/**
 * Desktop LAN access controls: mirrors the local daemon's `/api/lan/*` status
 * through `Bootstrap`, which keeps the master bearer token inside native code.
 */

import { Bootstrap } from "nexo/native";
import { signal } from "nsh";
import { t } from "nsh/i18n";

export type PairedLanClient = {
  id: string;
  name: string;
  pairedAtMs: number;
  lastSeenAtMs: number;
};

export type ActivePairingCode = {
  code: string;
  expiresAtMs: number;
};

export type LanStatus = {
  enabled: boolean;
  listening: boolean;
  port: number;
  name: string;
  addresses: string[];
  activePairingCode: ActivePairingCode | null;
  clients: PairedLanClient[];
  error: string | null;
};

const EMPTY_STATUS: LanStatus = {
  enabled: false,
  listening: false,
  port: 0,
  name: "",
  addresses: [],
  activePairingCode: null,
  clients: [],
  error: null,
};

const bootstrap = new Bootstrap();

const status = signal<LanStatus>(EMPTY_STATUS);
const busy = signal(false);
const error = signal<string | null>(null);

function parseStatus(text: string): LanStatus | null {
  try {
    const parsed = JSON.parse(text) as {
      ok?: unknown;
      message?: unknown;
      enabled?: unknown;
      listening?: unknown;
      port?: unknown;
      name?: unknown;
      addresses?: unknown;
      activePairingCode?: { code?: unknown; expiresAtMs?: unknown } | null;
      clients?: Array<{ id?: unknown; name?: unknown; pairedAtMs?: unknown; lastSeenAtMs?: unknown }>;
      error?: unknown;
    };
    if (parsed.ok !== true) {
      error.set(typeof parsed.message === "string" ? parsed.message : t("errors.lanUpdate"));
      return null;
    }
    const active =
      parsed.activePairingCode &&
      typeof parsed.activePairingCode.code === "string" &&
      typeof parsed.activePairingCode.expiresAtMs === "number"
        ? {
            code: parsed.activePairingCode.code,
            expiresAtMs: parsed.activePairingCode.expiresAtMs,
          }
        : null;
    const clients = Array.isArray(parsed.clients)
      ? parsed.clients
          .filter((c): c is { id: string; name?: unknown; pairedAtMs?: unknown; lastSeenAtMs?: unknown } => typeof c.id === "string" && c.id !== "")
          .map((c) => ({
            id: c.id,
            name: typeof c.name === "string" && c.name !== "" ? c.name : c.id,
            pairedAtMs: typeof c.pairedAtMs === "number" ? c.pairedAtMs : 0,
            lastSeenAtMs: typeof c.lastSeenAtMs === "number" ? c.lastSeenAtMs : 0,
          }))
      : [];
    return {
      enabled: parsed.enabled === true,
      listening: parsed.listening === true,
      port: typeof parsed.port === "number" ? parsed.port : 0,
      name: typeof parsed.name === "string" ? parsed.name : "",
      addresses: Array.isArray(parsed.addresses)
        ? parsed.addresses.filter((a): a is string => typeof a === "string")
        : [],
      activePairingCode: active,
      clients,
      error: typeof parsed.error === "string" ? parsed.error : null,
    };
  } catch {
    error.set(t("errors.lanRead"));
    return null;
  }
}

export function lanStatus(): LanStatus {
  return status();
}

export function lanBusy(): boolean {
  return busy();
}

export function lanError(): string | null {
  return error();
}

export async function refreshLanStatus(): Promise<void> {
  const next = parseStatus(await bootstrap.lanStatus());
  if (next !== null) {
    status.set(next);
    error.set(next.error);
  }
}

export async function setLanEnabled(enabled: boolean): Promise<void> {
  if (busy()) return;
  busy.set(true);
  error.set(null);
  try {
    const next = parseStatus(await bootstrap.lanSetEnabled(enabled));
    if (next !== null) {
      status.set(next);
      error.set(next.error);
    }
  } finally {
    busy.set(false);
  }
}

export async function createLanPairingCode(): Promise<void> {
  if (busy()) return;
  busy.set(true);
  error.set(null);
  try {
    const next = parseStatus(await bootstrap.lanCreatePairingCode());
    if (next !== null) {
      status.set(next);
      error.set(next.error);
    }
  } finally {
    busy.set(false);
  }
}

export async function revokeLanClient(clientId: string): Promise<void> {
  if (busy()) return;
  busy.set(true);
  error.set(null);
  try {
    const next = parseStatus(await bootstrap.lanRevokeClient(clientId));
    if (next !== null) {
      status.set(next);
      error.set(next.error);
    }
  } finally {
    busy.set(false);
  }
}
