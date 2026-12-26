/**
 * Desktop relay tunnel controls: mirrors the local daemon's `/api/relay/*`
 * status through `Bootstrap`, which keeps the master bearer token inside native
 * code. The connect code and pairing link are shown here so the user can pair a
 * phone through the configured relay server instead of a LAN address.
 */

import { Bootstrap } from "nexo/native";
import { signal } from "nsh";
import { t } from "nsh/i18n";

export type RelayState = "stopped" | "connecting" | "connected" | "error" | "replaced";

export type RelayStatus = {
  enabled: boolean;
  serverUrl: string;
  state: RelayState;
  lastError: string | null;
  connectedAtMs: number | null;
  connectCode: string;
  pairingUrl: string | null;
  name: string;
  environmentId: string;
  registrationKeySet: boolean;
};

const EMPTY_STATUS: RelayStatus = {
  enabled: false,
  serverUrl: "",
  state: "stopped",
  lastError: null,
  connectedAtMs: null,
  connectCode: "",
  pairingUrl: null,
  name: "",
  environmentId: "",
  registrationKeySet: false,
};

const bootstrap = new Bootstrap();

const status = signal<RelayStatus>(EMPTY_STATUS);
const busy = signal(false);
const error = signal<string | null>(null);

export type RelayConfigRequest = {
  enabled?: boolean;
  serverUrl?: string;
  registrationKey?: string;
  rotateCode?: boolean;
};

const RELAY_STATES: ReadonlyArray<RelayState> = ["stopped", "connecting", "connected", "error", "replaced"];

function parseStatus(text: string): RelayStatus | null {
  try {
    const parsed = JSON.parse(text) as {
      ok?: unknown;
      message?: unknown;
      enabled?: unknown;
      serverUrl?: unknown;
      state?: unknown;
      lastError?: unknown;
      connectedAtMs?: unknown;
      connectCode?: unknown;
      pairingUrl?: unknown;
      name?: unknown;
      environmentId?: unknown;
      registrationKeySet?: unknown;
    };
    if (parsed.ok !== true) {
      error.set(typeof parsed.message === "string" ? parsed.message : t("errors.relayUpdate"));
      return null;
    }
    const state = typeof parsed.state === "string" && (RELAY_STATES as ReadonlyArray<string>).includes(parsed.state)
      ? (parsed.state as RelayState)
      : "stopped";
    return {
      enabled: parsed.enabled === true,
      serverUrl: typeof parsed.serverUrl === "string" ? parsed.serverUrl : "",
      state,
      lastError: typeof parsed.lastError === "string" && parsed.lastError !== "" ? parsed.lastError : null,
      connectedAtMs: typeof parsed.connectedAtMs === "number" ? parsed.connectedAtMs : null,
      connectCode: typeof parsed.connectCode === "string" ? parsed.connectCode : "",
      pairingUrl: typeof parsed.pairingUrl === "string" && parsed.pairingUrl !== "" ? parsed.pairingUrl : null,
      name: typeof parsed.name === "string" ? parsed.name : "",
      environmentId: typeof parsed.environmentId === "string" ? parsed.environmentId : "",
      registrationKeySet: parsed.registrationKeySet === true,
    };
  } catch {
    error.set(t("errors.relayRead"));
    return null;
  }
}

export function relayStatus(): RelayStatus {
  return status();
}

export function relayBusy(): boolean {
  return busy();
}

export function relayError(): string | null {
  return error();
}

export async function refreshRelayStatus(): Promise<void> {
  const next = parseStatus(await bootstrap.relayStatus());
  if (next !== null) {
    status.set(next);
    error.set(next.lastError);
  }
}

export async function configureRelay(request: RelayConfigRequest): Promise<boolean> {
  if (busy()) return false;
  busy.set(true);
  error.set(null);
  try {
    const next = parseStatus(await bootstrap.relayConfigure(JSON.stringify(request)));
    if (next === null) return false;
    status.set(next);
    error.set(next.lastError);
    return true;
  } finally {
    busy.set(false);
  }
}

export async function setRelayEnabled(enabled: boolean): Promise<boolean> {
  return configureRelay({ enabled });
}

export async function saveRelayServer(serverUrl: string): Promise<boolean> {
  return configureRelay({ serverUrl });
}

/** Imports the self-hosted relay server and registration key from Alma on this computer. */
export async function importAlmaRelay(): Promise<boolean> {
  if (busy()) return false;
  busy.set(true);
  error.set(null);
  try {
    const next = parseStatus(await bootstrap.relayImportAlma());
    if (next === null) return false;
    status.set(next);
    error.set(next.lastError);
    return true;
  } finally {
    busy.set(false);
  }
}

export async function rotateRelayCode(): Promise<boolean> {
  return configureRelay({ rotateCode: true });
}
