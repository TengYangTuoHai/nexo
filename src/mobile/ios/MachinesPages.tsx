/**
 * Native iOS / iPadOS Machines, LAN Pairing, SSH Machine Editor & Jump Host pages.
 *
 * Every screen is pushed onto the native UIKit `<NavStack>` with system back
 * navigation and swipe-back gestures. Forms have a single primary action in the
 * navigation bar (no duplicate bottom submit buttons), Nearby (LAN) puts the
 * scan trigger in the section header to avoid duplicate scanning rows, and all
 * copy uses the trilingual `mobile.machinesSheet.*` / `mobile.keys.*` keys.
 */

import { Text, View, signal } from "nsh";
import type { HeaderItem } from "nsh";
import { AlertDialog, Button } from "nsh/base";
import { t } from "nsh/i18n";
import { AppSettings } from "nsh/mobile";
import { ScanArea, ScannerView } from "nsh-scanner";
import type { DetectedBarcode } from "nsh-scanner";
import {
  beginEnvironments,
  clearLanError,
  discoveredLanHosts,
  environmentBusy,
  environmentError,
  environmentSessions,
  forgetHostKey,
  lanError,
  lanScanning,
  pairLanHost,
  remoteEnvironment,
  remoteEnvironmentList,
  removeEnvironment,
  retryEnvironment,
  saveEnvironment,
  scanLan,
} from "../../environments";
import type { DiscoveredLanHost, EnvironmentSession, RemoteEnvironment } from "../../environments";
import type { PairLink } from "../../pairLink";
import { parsePairLink } from "../../pairLink";
import { clearKeysError, refreshKeys, sshKeyName, sshKeys } from "../../sshKeys";
import { palette } from "../../theme";
import { Icon, WorkingSpinner } from "../../ui";
import {
  IosBanner,
  IosButton,
  IosChoiceRow,
  IosField,
  IosForm,
  IosInfoRow,
  IosLabel,
  IosLinkRow,
  IosPage,
  IosRule,
  IosSection,
  IosSegments,
  c,
  hapticNotification,
} from "./ui";
import lockIcon from "../../../assets/icons/lock.svg";
import qrCodeIcon from "../../../assets/icons/qr-code.svg";
import refreshIcon from "../../../assets/icons/refresh.svg";
import serverIcon from "../../../assets/icons/server.svg";

/** Shared machine editor draft state across pushed iOS pages. */
const editing = signal<string | null>(null);
const name = signal("");
const host = signal("");
const port = signal("22");
const user = signal("");
const auth = signal<"password" | "key">("password");
const password = signal("");
const keyId = signal("");
const via = signal("");
const savedPassword = signal(false);
const savedKey = signal(false);

/** Shared LAN pairing draft state. */
const pairName = signal("");
const pairHost = signal("");
const pairPort = signal("");
const pairCode = signal("");
const pairFromDiscovery = signal(false);

export function beginIosMachines(): void {
  clearLanError();
  beginEnvironments();
  refreshKeys();
  void scanLan();
}

export function beginIosPair(found: DiscoveredLanHost | null): void {
  clearLanError();
  pairCode.set("");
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
export function beginIosPairLink(link: PairLink): void {
  clearLanError();
  pairName.set("");
  pairHost.set(link.host);
  pairPort.set(String(link.port));
  pairCode.set(link.code);
  pairFromDiscovery.set(false);
}

export function beginIosMachineEdit(row: RemoteEnvironment | null): void {
  clearKeysError();
  if (row === null) {
    editing.set(null);
    name.set("");
    host.set("");
    port.set("22");
    user.set("");
    auth.set("password");
    password.set("");
    keyId.set("");
    via.set("");
    savedPassword.set(false);
    savedKey.set(false);
  } else {
    editing.set(row.target);
    name.set(row.name);
    host.set(row.host ?? "");
    port.set(String(row.port ?? 22));
    user.set(row.user ?? "");
    auth.set(row.keyId !== "" || row.hasInlineKey ? "key" : "password");
    password.set("");
    keyId.set(row.keyId);
    via.set(row.via);
    savedPassword.set(row.hasPassword);
    savedKey.set(row.hasInlineKey);
  }
}

export function beginIosHttpDetail(target: string): void {
  editing.set(target);
}

export function iosSelectedMachineKeyId(): string {
  return keyId();
}

export function iosChooseMachineKey(id: string): void {
  keyId.set(id);
  auth.set("key");
  savedKey.set(false);
}

function statusOf(session: EnvironmentSession): string {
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
  if (session.status === "down") {
    return session.error === "" ? t("mobile.machinesSheet.statusNotConnected") : session.error;
  }
  return t("mobile.machinesSheet.statusOff");
}

function jumpLabel(target: string): string {
  if (target === "") return "";
  return `via ${remoteEnvironment(target)?.name || target}`;
}

function canSaveMachine(): boolean {
  if (host().trim() === "" || user().trim() === "") return false;
  const number = Number(port().trim() === "" ? "22" : port().trim());
  if (!Number.isFinite(number) || number <= 0 || number > 65535) return false;
  if (environmentBusy() !== null) return false;
  if (auth() === "password") {
    return password() !== "" || (editing() !== null && savedPassword());
  }
  return keyId() !== "" || (editing() !== null && savedKey());
}

function saveMachineNow(): boolean {
  const number = Number(port().trim() === "" ? "22" : port().trim());
  saveEnvironment(editing(), {
    name: name().trim(),
    host: host().trim(),
    port: number,
    user: user().trim(),
    password: auth() === "password" ? password() : "",
    privateKey: "",
    passphrase: "",
    keyId: auth() === "key" ? keyId() : "",
    via: via(),
  });
  return environmentError() === null;
}

function canPair(): boolean {
  if (pairHost().trim() === "" || pairCode().trim() === "") return false;
  const portNum = Number(pairPort().trim());
  if (!Number.isFinite(portNum) || portNum <= 0 || portNum > 65535) return false;
  return environmentBusy() === null;
}

export function IosMachinesPage(props: {
  onAddSsh: () => void;
  onEditSsh: (row: RemoteEnvironment) => void;
  onOpenHttp: (target: string) => void;
  onPair: (found: DiscoveredLanHost | null) => void;
  onOpenKeys: () => void;
}) {
  const nearby = () =>
    discoveredLanHosts().filter(
      (item) => !remoteEnvironmentList().some((row) => row.target === `http:${item.environmentId}`),
    );

  const openSession = (session: EnvironmentSession) => {
    const row = remoteEnvironment(session.id);
    if (row?.transport === "http") {
      props.onOpenHttp(row.target);
      return;
    }
    if (row !== null) props.onEditSsh(row);
  };

  return (
    <IosPage
      testID="machines-page"
      title={t("mobile.machines")}
      backTitle={t("mobile.machines")}
    >
      <IosForm>
        {environmentError() !== null ? <IosBanner message={environmentError() ?? ""} /> : null}

        <IosSection title={t("mobile.machines")} footer={t("mobile.machinesSheet.machinesFooter")}>
          {environmentSessions().length === 0 ? (
            <View style={{ padding: 16 }}>
              <IosLabel tone="muted" size={14}>
                {t("mobile.machinesSheet.noMachinesYet")}
              </IosLabel>
            </View>
          ) : (
            <Each of={environmentSessions()} key={(session) => session.id}>
              {(session, index) => {
                const row = () => remoteEnvironment(session().id);
                const subtitle = () =>
                  row()?.transport === "http"
                    ? `LAN · ${row()?.host ?? ""}:${row()?.port ?? ""}`
                    : jumpLabel(row()?.via ?? "");
                const statusTone = (): "accent" | "failed" | "muted" => {
                  if (session().status === "live") return "accent";
                  if (session().status === "down") return "failed";
                  return "muted";
                };
                return (
                  <View>
                    {index() === 0 ? null : <IosRule />}
                    <IosLinkRow
                      testID={`machine-row-${index()}`}
                      title={session().label}
                      subtitle={subtitle() === "" ? undefined : subtitle()}
                      value={statusOf(session())}
                      valueTone={statusTone()}
                      leading={<Icon src={serverIcon} size={18} tint={c().muted} style={{ flexShrink: 0 }} />}
                      action={() => openSession(session())}
                    />
                  </View>
                );
              }}
            </Each>
          )}
        </IosSection>

        <IosSection
          title={t("mobile.machinesSheet.nearbyLan")}
          footer={t("mobile.machinesSheet.nearbyFooter")}
          action={
            <Button
              testID="scan-lan"
              accessibilityLabel={lanScanning() ? t("mobile.machinesSheet.scanning") : t("mobile.machinesSheet.scanAgain")}
              disabled={lanScanning()}
              onPress={() => void scanLan()}
              activeStyle={{ opacity: 0.45 }}
              style={{
                minHeight: 44,
                minWidth: 44,
                paddingHorizontal: 8,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "flex-end",
                gap: 6,
                opacity: lanScanning() ? 0.55 : 1,
              }}
            >
              {lanScanning() ? (
                <WorkingSpinner size={13} tint={c().accent} />
              ) : (
                <Icon src={refreshIcon} size={14} tint={c().accent} />
              )}
              <Text style={{ color: c().accent, fontSize: 13, fontWeight: "500" }}>
                {t("mobile.machinesSheet.scanAgain")}
              </Text>
            </Button>
          }
        >
          {lanScanning() && nearby().length === 0 ? (
            <View style={{ padding: 16, flexDirection: "row", alignItems: "center", gap: 10 }}>
              <WorkingSpinner size={14} tint={c().accent} />
              <IosLabel tone="muted" size={14}>
                {t("mobile.machinesSheet.scanningLan")}
              </IosLabel>
            </View>
          ) : nearby().length === 0 ? (
            <View style={{ padding: 16 }}>
              <IosLabel tone="muted" size={14}>
                {t("mobile.machinesSheet.noNearbyHosts")}
              </IosLabel>
            </View>
          ) : (
            <Each of={nearby()} key={(item) => item.environmentId}>
              {(item, index) => (
                <View>
                  {index() === 0 ? null : <IosRule />}
                  <IosLinkRow
                    testID={`lan-host-${index()}`}
                    title={item().name}
                    subtitle={`${item().host}:${item().port}${item().version ? ` · v${item().version}` : ""}`}
                    value={t("mobile.pair")}
                    valueTone="accent"
                    action={() => props.onPair(item())}
                  />
                </View>
              )}
            </Each>
          )}
          <IosRule />
          <IosLinkRow
            testID="pair-manual"
            title={t("mobile.machinesSheet.connectWithAddress")}
            action={() => props.onPair(null)}
          />
        </IosSection>

        {lanError() !== null ? <IosBanner message={lanError() ?? ""} /> : null}

        <IosSection title={t("mobile.machinesSheet.keysSection")} footer={t("mobile.machinesSheet.keysFooter")}>
          <IosLinkRow
            testID="open-ssh-keys"
            title={t("mobile.machinesSheet.sshKeys")}
            value={`${sshKeys().length}`}
            leading={<Icon src={lockIcon} size={18} tint={c().muted} style={{ flexShrink: 0 }} />}
            action={props.onOpenKeys}
          />
        </IosSection>

        <IosButton
          testID="add-machine"
          title={t("mobile.machinesSheet.addSshMachine")}
          primary
          fullWidth
          action={props.onAddSsh}
        />
      </IosForm>
    </IosPage>
  );
}

export function IosPairHostPage(props: { onPaired: () => void; onScan: () => void }) {
  const pairNow = async () => {
    const portNum = Number(pairPort().trim());
    const ok = await pairLanHost(pairHost(), portNum, pairCode(), pairName());
    if (ok) {
      hapticNotification("success");
      props.onPaired();
    }
  };

  const iosRightItems = (): HeaderItem[] => [
    {
      key: "pair-submit",
      label: environmentBusy() !== null ? t("mobile.machinesSheet.pairing") : t("mobile.pair"),
      disabled: !canPair(),
      onPress: () => void pairNow(),
    },
  ];

  return (
    <IosPage
      testID="pair-host-page"
      title={pairFromDiscovery() ? pairName() || t("mobile.machinesSheet.pairHost") : t("mobile.machinesSheet.connectOverLan")}
      iosRightItems={iosRightItems()}
      right={
        <IosButton
          testID="pair-submit"
          title={environmentBusy() !== null ? t("mobile.machinesSheet.pairing") : t("mobile.pair")}
          disabled={!canPair()}
          action={() => void pairNow()}
        />
      }
    >
      <IosForm>
        {lanError() !== null ? <IosBanner message={lanError() ?? ""} /> : null}

        <IosSection title={t("mobile.machinesSheet.scanTitle")}>
          <IosLinkRow
            testID="pair-scan"
            title={t("mobile.machinesSheet.scanCode")}
            subtitle={t("mobile.machinesSheet.scanHint")}
            leading={<Icon src={qrCodeIcon} size={18} tint={c().accent} style={{ flexShrink: 0 }} />}
            action={props.onScan}
          />
        </IosSection>

        <IosSection title={t("mobile.machinesSheet.hostSection")} footer={t("mobile.machinesSheet.hostFooter")}>
          <IosField
            title={t("mobile.machinesSheet.name")}
            placeholder={t("mobile.machinesSheet.namePlaceholder")}
            value={pairName()}
            onChange={pairName.set}
            testID="pair-name"
          />
          <IosRule />
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <IosField
                title={t("mobile.machinesSheet.host")}
                placeholder={t("mobile.machinesSheet.hostPlaceholder")}
                value={pairHost()}
                onChange={pairHost.set}
                testID="pair-host"
                mono
              />
            </View>
            <View style={{ width: 1, height: 24, backgroundColor: c().separator }} />
            <View style={{ width: 136 }}>
              <IosField
                title={t("mobile.machinesSheet.port")}
                placeholder={t("mobile.machinesSheet.pairPortPlaceholder")}
                value={pairPort()}
                onChange={pairPort.set}
                testID="pair-port"
                number
                mono
              />
            </View>
          </View>
        </IosSection>

        <IosSection title={t("mobile.machinesSheet.pairingCodeSection")}>
          <IosField
            title={t("mobile.machinesSheet.code")}
            placeholder={t("mobile.machinesSheet.codePlaceholder")}
            value={pairCode()}
            onChange={pairCode.set}
            testID="pair-code"
            number
            mono
            onSubmit={() => {
              if (canPair()) void pairNow();
            }}
          />
        </IosSection>
      </IosForm>
    </IosPage>
  );
}

/** The camera, for the QR code `nexo-daemon pair` prints. */
export function IosPairScanPage(props: { onScanned: (link: PairLink) => void }) {
  const error = signal<string | null>(null);
  const hint = signal<string | null>(null);
  const canOpenSettings = signal(false);
  void AppSettings.available().then(canOpenSettings.set);

  const scan = (codes: DetectedBarcode[]) => {
    for (const code of codes) {
      const link = parsePairLink(code.rawValue);
      if (link !== null) {
        props.onScanned(link);
        return;
      }
    }
    hint.set(t("mobile.machinesSheet.scanInvalid"));
  };

  const message = () => {
    switch (error()) {
      case "EACCES":
        return t("mobile.machinesSheet.scanDenied");
      case "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM":
        return t("mobile.machinesSheet.scanUnavailable");
      case "EBUSY":
        return t("mobile.machinesSheet.scanBusy");
      default:
        return t("mobile.machinesSheet.scanFailed");
    }
  };

  return (
    <IosPage
      testID="pair-scan-page"
      title={t("mobile.machinesSheet.scanTitle")}
      backTitle={t("mobile.machinesSheet.pairHost")}
      backgroundColor={palette.mediaOverlayHover}
    >
      <ScannerView
        class="flex-1 items-center justify-center"
        formats={["qr_code"]}
        accessibilityLabel={t("mobile.machinesSheet.scanTitle")}
        onScan={({ codes }) => scan(codes)}
        onError={({ code }) => error.set(code)}
        onReady={() => error.set(null)}
      >
        <ScanArea class="aspect-square w-[72%] max-w-[420px]" maskStyle={{ backgroundColor: palette.scrim }}>
          <View
            style={{
              width: "100%",
              height: "100%",
              borderWidth: 2,
              borderColor: palette.mediaOverlayForeground,
              borderRadius: 18,
              pointerEvents: "none",
            }}
          />
        </ScanArea>
        <View style={{ position: "absolute", top: 16, left: 16, right: 16, alignItems: "center", pointerEvents: "none" }}>
          <View
            style={{
              backgroundColor: palette.mediaOverlay,
              borderRadius: 16,
              paddingHorizontal: 14,
              paddingVertical: 8,
            }}
          >
            <Text style={{ color: palette.mediaOverlayForeground, fontSize: 14, lineHeight: 19, textAlign: "center" }}>
              {hint() ?? t("mobile.machinesSheet.scanHint")}
            </Text>
          </View>
        </View>
        {error() !== null ? (
          <View
            style={{
              position: "absolute",
              left: 16,
              right: 16,
              bottom: 24,
              gap: 12,
              backgroundColor: palette.mediaOverlay,
              borderRadius: 16,
              padding: 16,
            }}
          >
            <Text style={{ color: palette.mediaOverlayForeground, fontSize: 15, lineHeight: 20 }}>{message()}</Text>
            {error() === "EACCES" && canOpenSettings() ? (
              <IosButton
                testID="pair-scan-settings"
                title={t("mobile.machinesSheet.openSettings")}
                primary
                fullWidth
                action={() => void AppSettings.open().catch(() => {})}
              />
            ) : null}
          </View>
        ) : null}
      </ScannerView>
    </IosPage>
  );
}

export function IosHttpMachinePage(props: { onRemoved: () => void }) {
  const row = () => remoteEnvironment(editing() ?? "");
  const session = () => environmentSessions().find((s) => s.id === editing()) ?? null;

  const reconnect = () => {
    const target = editing();
    if (target !== null) void retryEnvironment(target);
  };

  const remove = async () => {
    const target = editing();
    if (target === null) return;
    const confirm = await AlertDialog.show({
      title: t("mobile.machinesSheet.removeMachine"),
      description: row()?.name || target,
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t("mobile.machinesSheet.removeMachine"), role: "destructive", id: "remove" },
      ],
    });
    if (confirm.action !== "remove") return;
    removeEnvironment(target);
    if (environmentError() === null) props.onRemoved();
  };

  return (
    <IosPage
      testID="http-machine-page"
      title={row()?.name || editing() || t("mobile.machinesSheet.lanHost")}
    >
      <IosForm>
        <IosSection title={t("mobile.machinesSheet.lanHost")} footer={t("mobile.machinesSheet.lanDetailFooter")}>
          <IosInfoRow title={t("mobile.machinesSheet.name")} value={row()?.name || editing() || "—"} />
          <IosRule />
          <IosInfoRow title={t("mobile.machinesSheet.host")} value={`${row()?.host ?? ""}:${row()?.port ?? ""}`} mono />
          {session() !== null ? (
            <View>
              <IosRule />
              <IosInfoRow title={t("settings.about")} value={statusOf(session()!)} />
            </View>
          ) : null}
        </IosSection>

        <View style={{ gap: 12 }}>
          <IosButton
            title={t("mobile.machinesSheet.reconnect")}
            tonal
            fullWidth
            disabled={environmentBusy() !== null}
            action={reconnect}
          />
          <IosButton
            title={t("mobile.machinesSheet.removeMachine")}
            danger
            fullWidth
            disabled={environmentBusy() !== null}
            action={() => void remove()}
          />
        </View>
      </IosForm>
    </IosPage>
  );
}

export function IosMachineFormPage(props: {
  onSaved: () => void;
  onPickKey: () => void;
  onPickJump: () => void;
}) {
  const row = () => (editing() === null ? null : remoteEnvironment(editing() ?? ""));
  const chosenKey = () => {
    if (keyId() !== "") return sshKeyName(keyId());
    if (editing() !== null && savedKey()) return t("mobile.machinesSheet.savedWithMachine");
    return t("mobile.machinesSheet.chooseKey");
  };
  const jumpName = () => (via() === "" ? t("mobile.machinesSheet.direct") : remoteEnvironment(via())?.name || via());

  const reconnect = () => {
    const target = editing();
    if (target !== null) void retryEnvironment(target);
  };

  const forget = () => {
    const target = editing();
    if (target !== null) forgetHostKey(target);
  };

  const remove = async () => {
    const target = editing();
    if (target === null) return;
    const confirm = await AlertDialog.show({
      title: t("mobile.machinesSheet.removeMachine"),
      description: name() || target,
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t("mobile.machinesSheet.removeMachine"), role: "destructive", id: "remove" },
      ],
    });
    if (confirm.action !== "remove") return;
    removeEnvironment(target);
    if (environmentError() === null) props.onSaved();
  };

  const handleSave = () => {
    if (saveMachineNow()) {
      hapticNotification("success");
      props.onSaved();
    }
  };

  const iosRightItems = (): HeaderItem[] => [
    {
      key: "save-machine",
      label: t("mobile.save"),
      disabled: !canSaveMachine(),
      onPress: handleSave,
    },
  ];

  return (
    <IosPage
      testID="machine-form-page"
      title={editing() === null ? t("mobile.machinesSheet.newMachine") : name() || editing() || t("mobile.machinesSheet.machine")}
      iosRightItems={iosRightItems()}
      right={
        <IosButton
          testID="save-machine"
          title={t("mobile.save")}
          disabled={!canSaveMachine()}
          action={handleSave}
        />
      }
    >
      <IosForm>
        {environmentError() !== null ? <IosBanner message={environmentError() ?? ""} /> : null}

        <IosSection title={t("mobile.machinesSheet.machine")}>
          <IosField
            title={t("mobile.machinesSheet.name")}
            placeholder={t("mobile.machinesSheet.machineNamePlaceholder")}
            value={name()}
            onChange={name.set}
            testID="environment-name"
          />
          <IosRule />
          <IosField
            title={t("mobile.machinesSheet.host")}
            placeholder={t("mobile.machinesSheet.machineHostPlaceholder")}
            value={host()}
            onChange={host.set}
            testID="environment-host"
            mono
          />
          <IosRule />
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <IosField
                title={t("mobile.machinesSheet.user")}
                placeholder={t("mobile.machinesSheet.userPlaceholder")}
                value={user()}
                onChange={user.set}
                testID="environment-user"
                mono
              />
            </View>
            <View style={{ width: 1, height: 24, backgroundColor: c().separator }} />
            <View style={{ width: 124 }}>
              <IosField
                title={t("mobile.machinesSheet.port")}
                placeholder={t("mobile.machinesSheet.portPlaceholder")}
                value={port()}
                onChange={port.set}
                testID="environment-port"
                number
                mono
              />
            </View>
          </View>
        </IosSection>

        <IosSection title={t("mobile.machinesSheet.signIn")}>
          <View style={{ padding: 10 }}>
            <IosSegments
              options={[
                [t("mobile.machinesSheet.password"), "password"],
                [t("mobile.machinesSheet.privateKey"), "key"],
              ] as const}
              value={auth()}
              change={(value) => auth.set(value)}
            />
          </View>
          <IosRule />
          {auth() === "password" ? (
            <IosField
              title={t("mobile.machinesSheet.password")}
              placeholder={
                editing() !== null && savedPassword()
                  ? t("mobile.keys.savedPasswordPlaceholder")
                  : t("mobile.keys.passwordPlaceholder")
              }
              value={password()}
              onChange={password.set}
              testID="environment-password"
              secret
            />
          ) : (
            <View>
              <IosLinkRow
                testID="pick-key"
                title={t("mobile.machinesSheet.key")}
                value={chosenKey()}
                action={props.onPickKey}
              />
              {keyId() === "" && !(editing() !== null && savedKey()) ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
                  <IosLabel size={12} tone="muted" lines={3}>
                    {sshKeys().length === 0 ? t("mobile.keys.noKeysHint") : t("mobile.keys.pickKeyHint")}
                  </IosLabel>
                </View>
              ) : null}
            </View>
          )}
        </IosSection>

        <IosSection title={t("mobile.machinesSheet.jumpHost")} footer={t("mobile.machinesSheet.jumpHostFooter")}>
          <IosLinkRow
            testID="pick-jump"
            title={t("mobile.machinesSheet.jumpHost")}
            value={jumpName()}
            action={props.onPickJump}
          />
        </IosSection>

        {editing() !== null && (row()?.hostKey ?? "") !== "" ? (
          <IosSection title={t("mobile.machinesSheet.hostKey")} footer={t("mobile.machinesSheet.hostKeyFooter")}>
            <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 10 }}>
              <IosLabel size={11} mono lines={3} tone="muted">
                {row()?.hostKey ?? ""}
              </IosLabel>
              <IosButton title={t("mobile.machinesSheet.forgetKey")} danger action={forget} />
            </View>
          </IosSection>
        ) : null}

        {editing() !== null ? (
          <View style={{ gap: 12 }}>
            <IosButton
              title={t("mobile.machinesSheet.reconnect")}
              tonal
              fullWidth
              disabled={environmentBusy() !== null}
              action={reconnect}
            />
            <IosButton
              title={t("mobile.machinesSheet.removeMachine")}
              danger
              fullWidth
              disabled={environmentBusy() !== null}
              action={() => void remove()}
            />
          </View>
        ) : null}
      </IosForm>
    </IosPage>
  );
}

export function IosPickJumpPage(props: { onBack: () => void }) {
  const candidates = () =>
    remoteEnvironmentList().filter((row) => row.target !== editing() && row.transport !== "http");

  return (
    <IosPage
      testID="pick-jump-page"
      title={t("mobile.machinesSheet.jumpHost")}
    >
      <IosForm>
        <IosSection footer={t("mobile.machinesSheet.directFooter")}>
          <IosChoiceRow
            title={t("mobile.machinesSheet.direct")}
            detail={t("mobile.machinesSheet.noJumpHost")}
            selected={via() === ""}
            onPress={() => {
              via.set("");
              props.onBack();
            }}
          />
        </IosSection>

        <IosSection title={t("mobile.machines")}>
          {candidates().length === 0 ? (
            <View style={{ padding: 16 }}>
              <IosLabel tone="muted" size={14}>
                {t("mobile.machinesSheet.noOtherMachines")}
              </IosLabel>
            </View>
          ) : (
            <Each of={candidates()} key={(row) => row.target}>
              {(row, index) => (
                <View>
                  {index() === 0 ? null : <IosRule />}
                  <IosChoiceRow
                    title={row().name || row().target}
                    detail={row().host ?? undefined}
                    selected={via() === row().target}
                    onPress={() => {
                      via.set(row().target);
                      props.onBack();
                    }}
                  />
                </View>
              )}
            </Each>
          )}
        </IosSection>
      </IosForm>
    </IosPage>
  );
}
