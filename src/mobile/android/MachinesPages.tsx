/**
 * Android Material 3 Machines, LAN Pairing, SSH Editor & Jump Host pages.
 *
 * Every screen here is a real navigation-stack page with Material 3 outlined
 * text fields, tonal sections, native predictive back, single clear primary
 * actions, and no duplicate scanning rows or double headers.
 */

import { Text, View, signal } from "nsh";
import { AlertDialog } from "nsh/base";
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
import { m3, palette } from "../../theme";
import { Icon, WorkingSpinner } from "../../ui";
import {
  M3Banner,
  M3Button,
  M3ChoiceItem,
  M3Divider,
  M3IconButton,
  M3InfoRow,
  M3ListItem,
  M3Page,
  M3ScrollForm,
  M3Section,
  M3SegmentedButton,
  M3Text,
  M3TextField,
} from "./ui";
import lockIcon from "../../../assets/icons/lock.svg";
import qrCodeIcon from "../../../assets/icons/qr-code.svg";
import refreshIcon from "../../../assets/icons/refresh.svg";
import serverIcon from "../../../assets/icons/server.svg";

/** Shared machine editor draft state across pushed Android pages. */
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

export function beginAndroidMachines(): void {
  clearLanError();
  beginEnvironments();
  refreshKeys();
  void scanLan();
}

export function beginAndroidPair(found: DiscoveredLanHost | null): void {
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
export function beginAndroidPairLink(link: PairLink): void {
  clearLanError();
  pairName.set("");
  pairHost.set(link.host);
  pairPort.set(String(link.port));
  pairCode.set(link.code);
  pairFromDiscovery.set(false);
}

export function beginAndroidMachineEdit(row: RemoteEnvironment | null): void {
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

export function beginAndroidHttpDetail(target: string): void {
  editing.set(target);
}

export function androidSelectedMachineKeyId(): string {
  return keyId();
}

export function androidChooseMachineKey(id: string): void {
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

export function AndroidMachinesPage(props: {
  onBack: () => void;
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
    <M3Page
      testID="machines-page"
      title={t("mobile.machines")}
      onBack={props.onBack}
    >
      <M3ScrollForm>
        {environmentError() !== null ? (
          <M3Banner tone="error" message={environmentError() ?? ""} />
        ) : null}

        <M3Section title={t("mobile.machines")} footer={t("mobile.machinesSheet.machinesFooter")}>
          {environmentSessions().length === 0 ? (
            <View style={{ padding: 16 }}>
              <M3Text color={m3.onSurfaceVariant}>{t("mobile.machinesSheet.noMachinesYet")}</M3Text>
            </View>
          ) : (
            <Each of={environmentSessions()} key={(session) => session.id}>
              {(session, index) => {
                const row = () => remoteEnvironment(session().id);
                const subtitle = () =>
                  row()?.transport === "http"
                    ? `LAN · ${row()?.host ?? ""}:${row()?.port ?? ""}`
                    : jumpLabel(row()?.via ?? "");
                const statusColor = () => {
                  if (session().status === "live") return palette.success;
                  if (session().status === "down") return m3.error;
                  return m3.onSurfaceVariant;
                };
                return (
                  <View>
                    {index() === 0 ? null : <M3Divider />}
                    <M3ListItem
                      testID={`machine-row-${index()}`}
                      headline={session().label}
                      supportingText={subtitle() === "" ? undefined : subtitle()}
                      leading={
                        <View
                          style={{
                            width: 40,
                            height: 40,
                            borderRadius: 12,
                            backgroundColor: m3.surfaceContainerHigh,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Icon src={serverIcon} size={20} tint={m3.onSurfaceVariant} />
                        </View>
                      }
                      trailing={
                        <Text
                          style={{
                            color: statusColor(),
                            fontSize: 12,
                            fontWeight: "600",
                            maxWidth: 120,
                            textAlign: "right",
                            numberOfLines: 2,
                          }}
                        >
                          {statusOf(session())}
                        </Text>
                      }
                      onPress={() => openSession(session())}
                    />
                  </View>
                );
              }}
            </Each>
          )}
        </M3Section>

        <M3Section
          title={t("mobile.machinesSheet.nearbyLan")}
          footer={t("mobile.machinesSheet.nearbyFooter")}
          action={
            <M3IconButton
              testID="scan-lan"
              label={lanScanning() ? t("mobile.machinesSheet.scanning") : t("mobile.machinesSheet.scanAgain")}
              icon={refreshIcon}
              size={18}
              disabled={lanScanning()}
              onPress={() => void scanLan()}
            />
          }
        >
          {lanScanning() && nearby().length === 0 ? (
            <View style={{ padding: 16, flexDirection: "row", alignItems: "center", gap: 12 }}>
              <WorkingSpinner size={16} tint={m3.primary} />
              <M3Text color={m3.onSurfaceVariant}>{t("mobile.machinesSheet.scanningLan")}</M3Text>
            </View>
          ) : nearby().length === 0 ? (
            <View style={{ padding: 16 }}>
              <M3Text color={m3.onSurfaceVariant}>{t("mobile.machinesSheet.noNearbyHosts")}</M3Text>
            </View>
          ) : (
            <Each of={nearby()} key={(item) => item.environmentId}>
              {(item, index) => (
                <View>
                  {index() === 0 ? null : <M3Divider />}
                  <M3ListItem
                    testID={`lan-host-${index()}`}
                    headline={item().name}
                    supportingText={`${item().host}:${item().port}${item().version ? ` · v${item().version}` : ""}`}
                    trailing={
                      <View
                        style={{
                          paddingHorizontal: 12,
                          height: 30,
                          borderRadius: 15,
                          backgroundColor: m3.primaryContainer,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Text style={{ color: m3.onPrimaryContainer, fontSize: 12, fontWeight: "600" }}>
                          {t("mobile.pair")}
                        </Text>
                      </View>
                    }
                    onPress={() => props.onPair(item())}
                  />
                </View>
              )}
            </Each>
          )}
          <M3Divider />
          <M3ListItem
            testID="pair-manual"
            headline={t("mobile.machinesSheet.connectWithAddress")}
            onPress={() => props.onPair(null)}
          />
        </M3Section>

        {lanError() !== null ? <M3Banner tone="error" message={lanError() ?? ""} /> : null}

        <M3Section title={t("mobile.machinesSheet.keysSection")} footer={t("mobile.machinesSheet.keysFooter")}>
          <M3ListItem
            testID="open-ssh-keys"
            headline={t("mobile.machinesSheet.sshKeys")}
            leading={<Icon src={lockIcon} size={20} tint={m3.onSurfaceVariant} />}
            trailing={
              <M3Text color={m3.onSurfaceVariant} weight="600">
                {`${sshKeys().length}`}
              </M3Text>
            }
            onPress={props.onOpenKeys}
          />
        </M3Section>

        <M3Button
          testID="add-machine"
          title={t("mobile.machinesSheet.addSshMachine")}
          variant="filled"
          fullWidth
          onPress={props.onAddSsh}
        />
      </M3ScrollForm>
    </M3Page>
  );
}

export function AndroidPairHostPage(props: { onBack: () => void; onPaired: () => void; onScan: () => void }) {
  const pairNow = async () => {
    const portNum = Number(pairPort().trim());
    const ok = await pairLanHost(pairHost(), portNum, pairCode(), pairName());
    if (ok) props.onPaired();
  };

  return (
    <M3Page
      testID="pair-host-page"
      title={pairFromDiscovery() ? pairName() || t("mobile.machinesSheet.pairHost") : t("mobile.machinesSheet.connectOverLan")}
      onBack={props.onBack}
    >
      <M3ScrollForm>
        {lanError() !== null ? <M3Banner tone="error" message={lanError() ?? ""} /> : null}

        <M3Section title={t("mobile.machinesSheet.scanTitle")}>
          <M3ListItem
            testID="pair-scan"
            headline={t("mobile.machinesSheet.scanCode")}
            supportingText={t("mobile.machinesSheet.scanHint")}
            leading={<Icon src={qrCodeIcon} size={22} tint={m3.primary} />}
            onPress={props.onScan}
          />
        </M3Section>

        <M3Section title={t("mobile.machinesSheet.hostSection")} footer={t("mobile.machinesSheet.hostFooter")}>
          <View style={{ padding: 16, gap: 14 }}>
            <M3TextField
              testID="pair-name"
              label={t("mobile.machinesSheet.name")}
              placeholder={t("mobile.machinesSheet.namePlaceholder")}
              value={pairName()}
              onChange={pairName.set}
            />
            <View style={{ flexDirection: "row", gap: 12 }}>
              <M3TextField
                testID="pair-host"
                label={t("mobile.machinesSheet.host")}
                placeholder={t("mobile.machinesSheet.hostPlaceholder")}
                value={pairHost()}
                onChange={pairHost.set}
                mono
                style={{ flex: 1, minWidth: 0 }}
              />
              <M3TextField
                testID="pair-port"
                label={t("mobile.machinesSheet.port")}
                placeholder={t("mobile.machinesSheet.pairPortPlaceholder")}
                value={pairPort()}
                onChange={pairPort.set}
                number
                mono
                style={{ width: 112 }}
              />
            </View>
          </View>
        </M3Section>

        <M3Section title={t("mobile.machinesSheet.pairingCodeSection")}>
          <View style={{ padding: 16 }}>
            <M3TextField
              testID="pair-code"
              label={t("mobile.machinesSheet.code")}
              placeholder={t("mobile.machinesSheet.codePlaceholder")}
              value={pairCode()}
              onChange={pairCode.set}
              number
              mono
              onSubmit={() => {
                if (canPair()) void pairNow();
              }}
            />
          </View>
        </M3Section>

        <M3Button
          testID="pair-submit"
          title={environmentBusy() !== null ? t("mobile.machinesSheet.pairing") : t("mobile.machinesSheet.pairHost")}
          variant="filled"
          fullWidth
          disabled={!canPair()}
          onPress={() => void pairNow()}
        />
      </M3ScrollForm>
    </M3Page>
  );
}

/** The camera, for the QR code `nexo-daemon pair` prints. */
export function AndroidPairScanPage(props: { onScanned: (link: PairLink) => void; onBack: () => void }) {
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
    <M3Page testID="pair-scan-page" title={t("mobile.machinesSheet.scanTitle")} onBack={props.onBack}>
      <View style={{ flex: 1, minHeight: 0, backgroundColor: palette.mediaOverlayHover }}>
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
              <M3Text color={palette.mediaOverlayForeground} style={{ textAlign: "center", lineHeight: 19 }}>
                {hint() ?? t("mobile.machinesSheet.scanHint")}
              </M3Text>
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
              <M3Text color={palette.mediaOverlayForeground} style={{ fontSize: 15, lineHeight: 20 }}>
                {message()}
              </M3Text>
              {error() === "EACCES" && canOpenSettings() ? (
                <M3Button
                  testID="pair-scan-settings"
                  title={t("mobile.machinesSheet.openSettings")}
                  variant="filled"
                  fullWidth
                  onPress={() => void AppSettings.open().catch(() => {})}
                />
              ) : null}
            </View>
          ) : null}
        </ScannerView>
      </View>
    </M3Page>
  );
}

export function AndroidHttpMachinePage(props: { onBack: () => void; onRemoved: () => void }) {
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
    <M3Page
      testID="http-machine-page"
      title={row()?.name || editing() || t("mobile.machinesSheet.lanHost")}
      onBack={props.onBack}
    >
      <M3ScrollForm>
        <M3Section title={t("mobile.machinesSheet.lanHost")} footer={t("mobile.machinesSheet.lanDetailFooter")}>
          <M3InfoRow label={t("mobile.machinesSheet.name")} value={row()?.name || editing() || "—"} />
          <M3Divider />
          <M3InfoRow label={t("mobile.machinesSheet.host")} value={`${row()?.host ?? ""}:${row()?.port ?? ""}`} mono />
          {session() !== null ? (
            <View>
              <M3Divider />
              <M3InfoRow label={t("settings.about")} value={statusOf(session()!)} />
            </View>
          ) : null}
        </M3Section>

        <View style={{ gap: 12 }}>
          <M3Button
            title={t("mobile.machinesSheet.reconnect")}
            variant="tonal"
            fullWidth
            disabled={environmentBusy() !== null}
            onPress={reconnect}
          />
          <M3Button
            title={t("mobile.machinesSheet.removeMachine")}
            variant="danger"
            fullWidth
            disabled={environmentBusy() !== null}
            onPress={() => void remove()}
          />
        </View>
      </M3ScrollForm>
    </M3Page>
  );
}

export function AndroidMachineFormPage(props: {
  onBack: () => void;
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

  return (
    <M3Page
      testID="machine-form-page"
      title={editing() === null ? t("mobile.machinesSheet.newMachine") : name() || editing() || t("mobile.machinesSheet.machine")}
      onBack={props.onBack}
      actions={
        <View style={{ paddingRight: 8 }}>
          <M3Button
            testID="save-machine"
            title={t("mobile.save")}
            variant="filled"
            compact
            disabled={!canSaveMachine()}
            onPress={() => {
              if (saveMachineNow()) props.onSaved();
            }}
          />
        </View>
      }
    >
      <M3ScrollForm>
        {environmentError() !== null ? (
          <M3Banner tone="error" message={environmentError() ?? ""} />
        ) : null}

        <M3Section title={t("mobile.machinesSheet.machine")}>
          <View style={{ padding: 16, gap: 14 }}>
            <M3TextField
              testID="environment-name"
              label={t("mobile.machinesSheet.name")}
              placeholder={t("mobile.machinesSheet.machineNamePlaceholder")}
              value={name()}
              onChange={name.set}
            />
            <M3TextField
              testID="environment-host"
              label={t("mobile.machinesSheet.host")}
              placeholder={t("mobile.machinesSheet.machineHostPlaceholder")}
              value={host()}
              onChange={host.set}
              mono
            />
            <View style={{ flexDirection: "row", gap: 12 }}>
              <M3TextField
                testID="environment-user"
                label={t("mobile.machinesSheet.user")}
                placeholder={t("mobile.machinesSheet.userPlaceholder")}
                value={user()}
                onChange={user.set}
                mono
                style={{ flex: 1, minWidth: 0 }}
              />
              <M3TextField
                testID="environment-port"
                label={t("mobile.machinesSheet.port")}
                placeholder={t("mobile.machinesSheet.portPlaceholder")}
                value={port()}
                onChange={port.set}
                number
                mono
                style={{ width: 96 }}
              />
            </View>
          </View>
        </M3Section>

        <M3Section title={t("mobile.machinesSheet.signIn")}>
          <View style={{ padding: 16, gap: 14 }}>
            <M3SegmentedButton
              options={[
                [t("mobile.machinesSheet.password"), "password"],
                [t("mobile.machinesSheet.privateKey"), "key"],
              ] as const}
              value={auth()}
              onChange={(value) => auth.set(value)}
            />
            {auth() === "password" ? (
              <M3TextField
                testID="environment-password"
                label={t("mobile.machinesSheet.password")}
                placeholder={
                  editing() !== null && savedPassword()
                    ? t("mobile.keys.savedPasswordPlaceholder")
                    : t("mobile.keys.passwordPlaceholder")
                }
                value={password()}
                onChange={password.set}
                secret
              />
            ) : (
              <View style={{ gap: 8 }}>
                <M3ListItem
                  testID="pick-key"
                  headline={t("mobile.machinesSheet.key")}
                  supportingText={chosenKey()}
                  onPress={props.onPickKey}
                  style={{ borderRadius: 12, backgroundColor: m3.surfaceContainerHigh }}
                />
                {keyId() === "" && !(editing() !== null && savedKey()) ? (
                  <M3Text size={12} color={m3.onSurfaceVariant} style={{ paddingHorizontal: 4 }}>
                    {sshKeys().length === 0 ? t("mobile.keys.noKeysHint") : t("mobile.keys.pickKeyHint")}
                  </M3Text>
                ) : null}
              </View>
            )}
          </View>
        </M3Section>

        <M3Section title={t("mobile.machinesSheet.jumpHost")} footer={t("mobile.machinesSheet.jumpHostFooter")}>
          <M3ListItem
            testID="pick-jump"
            headline={t("mobile.machinesSheet.jumpHost")}
            supportingText={jumpName()}
            onPress={props.onPickJump}
          />
        </M3Section>

        {editing() !== null && (row()?.hostKey ?? "") !== "" ? (
          <M3Section title={t("mobile.machinesSheet.hostKey")} footer={t("mobile.machinesSheet.hostKeyFooter")}>
            <View style={{ padding: 16, gap: 12 }}>
              <M3Text size={12} mono color={m3.onSurfaceVariant} lines={3}>
                {row()?.hostKey ?? ""}
              </M3Text>
              <M3Button title={t("mobile.machinesSheet.forgetKey")} variant="danger" onPress={forget} />
            </View>
          </M3Section>
        ) : null}

        {editing() !== null ? (
          <View style={{ gap: 12 }}>
            <M3Button
              title={t("mobile.machinesSheet.reconnect")}
              variant="tonal"
              fullWidth
              disabled={environmentBusy() !== null}
              onPress={reconnect}
            />
            <M3Button
              title={t("mobile.machinesSheet.removeMachine")}
              variant="danger"
              fullWidth
              disabled={environmentBusy() !== null}
              onPress={() => void remove()}
            />
          </View>
        ) : null}
      </M3ScrollForm>
    </M3Page>
  );
}

export function AndroidPickJumpPage(props: { onBack: () => void }) {
  const candidates = () =>
    remoteEnvironmentList().filter((row) => row.target !== editing() && row.transport !== "http");

  return (
    <M3Page
      testID="pick-jump-page"
      title={t("mobile.machinesSheet.jumpHost")}
      onBack={props.onBack}
    >
      <M3ScrollForm>
        <M3Section footer={t("mobile.machinesSheet.directFooter")}>
          <M3ChoiceItem
            headline={t("mobile.machinesSheet.noJumpHost")}
            selected={via() === ""}
            onPress={() => {
              via.set("");
              props.onBack();
            }}
          />
        </M3Section>

        <M3Section title={t("mobile.machines")}>
          {candidates().length === 0 ? (
            <View style={{ padding: 16 }}>
              <M3Text color={m3.onSurfaceVariant}>{t("mobile.machinesSheet.noOtherMachines")}</M3Text>
            </View>
          ) : (
            <Each of={candidates()} key={(row) => row.target}>
              {(row, index) => (
                <View>
                  {index() === 0 ? null : <M3Divider />}
                  <M3ChoiceItem
                    headline={row().name || row().target}
                    supportingText={row().host ?? undefined}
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
        </M3Section>
      </M3ScrollForm>
    </M3Page>
  );
}
