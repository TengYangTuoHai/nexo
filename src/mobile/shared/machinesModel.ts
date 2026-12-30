/** Shared SSH machine editor and LAN pairing state, validation, and actions
 * for the iOS and Android Machines pages. */

import { signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { t } from "nsh/i18n";
import {
  beginEnvironments,
  clearLanError,
  discoveredLanHosts,
  environmentBusy,
  environmentError,
  environmentSessions,
  forgetHostKey,
  pairLanHost,
  pairRelayHost,
  remoteEnvironment,
  remoteEnvironmentList,
  removeEnvironment,
  retryEnvironment,
  saveEnvironment,
  scanLan,
} from "../../environments";
import type { DiscoveredLanHost, EnvironmentSession, RemoteEnvironment } from "../../environments";
import { parsePairLink } from "../../pairLink";
import type { PairLink } from "../../pairLink";
import { clearKeysError, refreshKeys, sshKeyName, sshKeys } from "../../sshKeys";

/** Shared machine editor draft state across pushed Machines pages. */
export const editingMachine = signal<string | null>(null);
export const machineName = signal("");
export const machineHost = signal("");
export const machinePort = signal("22");
export const machineUser = signal("");
export const machineAuth = signal<"password" | "key">("password");
export const machinePassword = signal("");
export const machineKeyId = signal("");
export const machineVia = signal("");
export const machineSavedPassword = signal(false);
export const machineSavedKey = signal(false);

/** Shared LAN pairing draft state. */
export const pairName = signal("");
/** Relay base URL when the form pairs through a relay; empty for LAN pairing. */
export const pairRelayUrl = signal("");
export const pairHost = signal("");
export const pairPort = signal("");
export const pairCode = signal("");
export const pairFromDiscovery = signal(false);

export function beginMachines(): void {
  clearLanError();
  beginEnvironments();
  refreshKeys();
  void scanLan();
}

export function beginPair(found: DiscoveredLanHost | null): void {
  clearLanError();
  pairCode.set("");
  pairRelayUrl.set("");
  if (found === null) {
    pairName.set("");
    pairHost.set("");
    pairPort.set("");
    pairFromDiscovery.set(false);
  } else {
    pairName.set(found.name);
    pairHost.set(found.host);
    pairPort.set(String(found.port));
    pairFromDiscovery.set(true);
  }
}

/** A `nexo://pair` link: fill the same form a discovered host fills. */
export function beginPairLink(link: PairLink): void {
  clearLanError();
  pairName.set("");
  pairFromDiscovery.set(false);
  if (link.kind === "relay") {
    pairRelayUrl.set(link.url);
    pairHost.set("");
    pairPort.set("");
    pairCode.set(link.code);
    return;
  }
  pairRelayUrl.set("");
  pairHost.set(link.host);
  pairPort.set(String(link.port));
  pairCode.set(link.code);
}

export function beginMachineEdit(row: RemoteEnvironment | null): void {
  clearKeysError();
  if (row === null) {
    editingMachine.set(null);
    machineName.set("");
    machineHost.set("");
    machinePort.set("22");
    machineUser.set("");
    machineAuth.set("password");
    machinePassword.set("");
    machineKeyId.set("");
    machineVia.set("");
    machineSavedPassword.set(false);
    machineSavedKey.set(false);
  } else {
    editingMachine.set(row.target);
    machineName.set(row.name);
    machineHost.set(row.host ?? "");
    machinePort.set(String(row.port ?? 22));
    machineUser.set(row.user ?? "");
    machineAuth.set(row.keyId !== "" || row.hasInlineKey ? "key" : "password");
    machinePassword.set("");
    machineKeyId.set(row.keyId);
    machineVia.set(row.via);
    machineSavedPassword.set(row.hasPassword);
    machineSavedKey.set(row.hasInlineKey);
  }
}

export function beginHttpDetail(target: string): void {
  editingMachine.set(target);
}

export function selectedMachineKeyId(): string {
  return machineKeyId();
}

export function chooseMachineKey(id: string): void {
  machineKeyId.set(id);
  machineAuth.set("key");
  machineSavedKey.set(false);
}

export function statusOf(session: EnvironmentSession): string {
  if (session.status === "live") return t("mobile.machinesSheet.statusConnected");
  if (session.status === "connecting") {
    switch (session.stage) {
      case "connecting":
        return `${t("environment.stage.connecting")}…`;
      case "checking":
        return `${t("environment.stage.checking")}…`;
      case "downloading":
        return `${t("environment.stage.downloading")}…`;
      case "installing":
        return `${t("environment.stage.installing")}…`;
      case "starting":
        return `${t("environment.stage.starting")}…`;
      case "forwarding":
        return `${t("environment.stage.forwarding")}…`;
      default:
        return t("mobile.machinesSheet.statusConnecting");
    }
  }
  if (session.status === "reconnecting") {
    return session.error === "" ? t("environment.reconnecting") : session.error;
  }
  if (session.status === "down") {
    return session.error === "" ? t("mobile.machinesSheet.statusNotConnected") : session.error;
  }
  return t("mobile.machinesSheet.statusOff");
}

export function httpMachineAddress(row: RemoteEnvironment | null): string {
  if (row === null) return "";
  const host = row.host ?? "";
  if (row.transport === "relay") {
    return row.port !== undefined && row.port !== 80 && row.port !== 443 ? `${host}:${row.port}` : host;
  }
  return `${host}:${row.port ?? ""}`;
}

export function jumpLabel(target: string): string {
  if (target === "") return "";
  return t("mobile.machinesSheet.viaHost", { host: remoteEnvironment(target)?.name || target });
}

export function sessionSubtitle(session: EnvironmentSession): string {
  const row = remoteEnvironment(session.id);
  if (row?.transport === "relay") {
    return t("mobile.machinesSheet.subtitleRelay", { host: httpMachineAddress(row) });
  }
  if (row?.transport === "http") {
    return t("mobile.machinesSheet.subtitleLan", { host: httpMachineAddress(row) });
  }
  return jumpLabel(row?.via ?? "");
}

export function nearbyHosts(): DiscoveredLanHost[] {
  return discoveredLanHosts().filter(
    (item) => !remoteEnvironmentList().some((row) => row.target === `http:${item.environmentId}`),
  );
}

export function lanHostSubtitle(item: DiscoveredLanHost): string {
  return `${item.host}:${item.port}${item.version ? ` · v${item.version}` : ""}`;
}

export function openSession(
  session: EnvironmentSession,
  handlers: {
    onOpenHttp: (target: string) => void;
    onEditSsh: (row: RemoteEnvironment) => void;
  },
): void {
  const row = remoteEnvironment(session.id);
  if (row?.transport === "http" || row?.transport === "relay") {
    handlers.onOpenHttp(row.target);
    return;
  }
  if (row !== null) handlers.onEditSsh(row);
}

export function editingEnvironment(): RemoteEnvironment | null {
  const target = editingMachine();
  return target === null ? null : remoteEnvironment(target);
}

export function editingSession(): EnvironmentSession | null {
  const target = editingMachine();
  return environmentSessions().find((s) => s.id === target) ?? null;
}

export function chosenMachineKeyLabel(): string {
  if (machineKeyId() !== "") return sshKeyName(machineKeyId());
  if (editingMachine() !== null && machineSavedKey()) return t("mobile.machinesSheet.savedWithMachine");
  return t("mobile.machinesSheet.chooseKey");
}

export function missingMachineKeyHint(): string | null {
  if (machineKeyId() !== "" || (editingMachine() !== null && machineSavedKey())) return null;
  return sshKeys().length === 0 ? t("mobile.keys.noKeysHint") : t("mobile.keys.pickKeyHint");
}

export function machinePasswordPlaceholder(): string {
  return editingMachine() !== null && machineSavedPassword()
    ? t("mobile.keys.savedPasswordPlaceholder")
    : t("mobile.keys.passwordPlaceholder");
}

export function jumpHostName(): string {
  return machineVia() === ""
    ? t("mobile.machinesSheet.direct")
    : remoteEnvironment(machineVia())?.name || machineVia();
}

export function jumpHostCandidates(): RemoteEnvironment[] {
  return remoteEnvironmentList().filter(
    (row) => row.target !== editingMachine() && row.transport !== "http" && row.transport !== "relay",
  );
}

export function canSaveMachine(): boolean {
  if (machineHost().trim() === "" || machineUser().trim() === "") return false;
  const number = Number(machinePort().trim() === "" ? "22" : machinePort().trim());
  if (!Number.isFinite(number) || number <= 0 || number > 65535) return false;
  if (environmentBusy() !== null) return false;
  if (machineAuth() === "password") {
    return machinePassword() !== "" || (editingMachine() !== null && machineSavedPassword());
  }
  return machineKeyId() !== "" || (editingMachine() !== null && machineSavedKey());
}

export function saveMachineNow(onSaved?: () => void, onSuccess?: () => void): boolean {
  const number = Number(machinePort().trim() === "" ? "22" : machinePort().trim());
  saveEnvironment(editingMachine(), {
    name: machineName().trim(),
    host: machineHost().trim(),
    port: number,
    user: machineUser().trim(),
    password: machineAuth() === "password" ? machinePassword() : "",
    privateKey: "",
    passphrase: "",
    keyId: machineAuth() === "key" ? machineKeyId() : "",
    via: machineVia(),
  });
  if (environmentError() !== null) return false;
  onSuccess?.();
  onSaved?.();
  return true;
}

export function reconnectMachine(): void {
  const target = editingMachine();
  if (target !== null) void retryEnvironment(target);
}

export function forgetHostKeyNow(): void {
  const target = editingMachine();
  if (target !== null) forgetHostKey(target);
}

export async function removeMachine(onRemoved: () => void, description?: string): Promise<void> {
  const target = editingMachine();
  if (target === null) return;
  const confirm = await AlertDialog.show({
    title: t("mobile.machinesSheet.removeMachine"),
    description: description ?? (machineName() || target),
    actions: [
      { label: t("common.cancel"), role: "cancel", id: "cancel" },
      { label: t("mobile.machinesSheet.removeMachine"), role: "destructive", id: "remove" },
    ],
  });
  if (confirm.action !== "remove") return;
  removeEnvironment(target);
  if (environmentError() === null) onRemoved();
}

export function canPair(): boolean {
  const relay = pairRelayUrl().trim();
  if (relay !== "") {
    if (pairCode().trim().length < 16) return false;
    if (!/^https?:\/\//.test(relay)) return false;
    return environmentBusy() === null;
  }
  if (pairHost().trim() === "" || pairCode().trim() === "") return false;
  const portNum = Number(pairPort().trim());
  if (!Number.isFinite(portNum) || portNum <= 0 || portNum > 65535) return false;
  return environmentBusy() === null;
}

export async function pairNow(onPaired: () => void, onSuccess?: () => void): Promise<void> {
  const relay = pairRelayUrl().trim();
  const ok =
    relay !== ""
      ? await pairRelayHost(relay, pairCode(), pairName())
      : await pairLanHost(pairHost(), Number(pairPort().trim()), pairCode(), pairName());
  if (ok) {
    onSuccess?.();
    onPaired();
  }
}

export function pairPageTitle(): string {
  if (pairRelayUrl().trim() !== "") return t("mobile.machinesSheet.connectOverRelay");
  return pairFromDiscovery()
    ? pairName() || t("mobile.machinesSheet.pairHost")
    : t("mobile.machinesSheet.connectOverLan");
}

export function machineFormTitle(): string {
  return editingMachine() === null
    ? t("mobile.machinesSheet.newMachine")
    : machineName() || editingMachine() || t("mobile.machinesSheet.machine");
}

export function httpMachineTitle(): string {
  const env = editingEnvironment();
  return env?.name || editingMachine() || (
    env?.transport === "relay" ? t("mobile.machinesSheet.relayHost") : t("mobile.machinesSheet.lanHost")
  );
}

export function applyScannedPairBarcode(
  codes: readonly { readonly rawValue: string }[],
  onScanned: (link: PairLink) => void,
  onInvalid: () => void,
): void {
  for (const code of codes) {
    const link = parsePairLink(code.rawValue);
    if (link !== null) {
      onScanned(link);
      return;
    }
  }
  onInvalid();
}

export function scannerErrorMessage(code: string | null): string {
  switch (code) {
    case "EACCES":
      return t("mobile.machinesSheet.scanDenied");
    case "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM":
      return t("mobile.machinesSheet.scanUnavailable");
    case "EBUSY":
      return t("mobile.machinesSheet.scanBusy");
    default:
      return t("mobile.machinesSheet.scanFailed");
  }
}
