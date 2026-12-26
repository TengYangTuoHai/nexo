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

/** The pairing link as the QR picture the settings window draws. */
export type RelayQr = {
  link: string;
  src: string;
  pixels: number;
};

/** The box the settings row has room for; the picture takes whole pixels per module. */
const RELAY_QR_BOX_PX = 260;

const status = signal<RelayStatus>(EMPTY_STATUS);
const busy = signal(false);
const error = signal<string | null>(null);
const qr = signal<RelayQr | null>(null);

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

/** The QR picture of the current pairing link, or `null` while there is none. */
export function relayQr(): RelayQr | null {
  return qr();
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
    loadRelayQr(next.pairingUrl);
  }
}

/**
 * Draws the pairing link as a QR picture for the phone to scan. A picture that
 * cannot be drawn is no failure of its own: the link stays on screen as text and
 * can still be typed, so the window keeps the code it has and says nothing.
 */
function loadRelayQr(link: string | null): void {
  if (link === null || link === "") {
    qr.set(null);
    return;
  }
  if (qr()?.link === link) return;
  const text = bootstrap.pairingQr(link, RELAY_QR_BOX_PX);
  try {
    const parsed = JSON.parse(text) as { ok?: unknown; dataUrl?: unknown; pixels?: unknown };
    qr.set(
      parsed.ok === true && typeof parsed.dataUrl === "string" && typeof parsed.pixels === "number"
        ? { link, src: parsed.dataUrl, pixels: parsed.pixels }
        : null,
    );
  } catch {
    qr.set(null);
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
    loadRelayQr(next.pairingUrl);
    return true;
  } finally {
    busy.set(false);
  }
}

/**
 * Turns the tunnel on or off. A server URL and a registration key given here are
 * saved in the same request, so the switch can dial what the person just typed
 * instead of asking for the save buttons first.
 */
export async function setRelayEnabled(
  enabled: boolean,
  serverUrl?: string,
  registrationKey?: string,
): Promise<boolean> {
  const request: RelayConfigRequest = { enabled };
  if (serverUrl !== undefined && serverUrl !== "") request.serverUrl = serverUrl;
  if (registrationKey !== undefined && registrationKey !== "") request.registrationKey = registrationKey;
  return configureRelay(request);
}

/** Saves the server address, and the registration key typed beside it in the same request. */
export async function saveRelayServer(serverUrl: string, registrationKey?: string): Promise<boolean> {
  const request: RelayConfigRequest = { serverUrl };
  if (registrationKey !== undefined && registrationKey !== "") request.registrationKey = registrationKey;
  return configureRelay(request);
}

/** Drops the saved registration key, so the relay is dialled without one again. */
export async function removeRelayKey(): Promise<boolean> {
  return configureRelay({ registrationKey: "" });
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
    loadRelayQr(next.pairingUrl);
    return true;
  } finally {
    busy.set(false);
  }
}

export async function rotateRelayCode(): Promise<boolean> {
  return configureRelay({ rotateCode: true });
}
